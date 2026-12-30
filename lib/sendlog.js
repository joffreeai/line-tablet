import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LineError } from './errors.js';
import { loadNow } from './load.js';

// The send log makes every send idempotent. Each attempt appends JSON lines to
// <log-dir>/line-sends.jsonl:
//   started     the attempt began; nothing irreversible has happened yet
//   failed      it stopped before anything irreversible; the key may be retried
//   committing  written right before the irreversible step (Enter, Open, Send, Add)
//   sent        the send was confirmed
//   uncertain   the irreversible step ran (or may have) but could not be confirmed
//   resolved    a person checked an uncertain send: outcome "sent" or "not-sent"
// A key whose last record is committing or uncertain is never retried automatically.
// An attempt's records also carry how busy the Mac was (`load`, lib/load.js), so a slow run
// can be told apart from a run on a busy Mac.

export const LOG_FILE = 'line-sends.jsonl';
export const HALT_FILE = 'line-halt.json';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function argsHash(args) {
  return createHash('sha256').update(canonical(args)).digest('hex');
}

export function readRecords(dir) {
  const file = path.join(dir, LOG_FILE);
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      out.push({ status: 'corrupt', raw: line.slice(0, 200) });
    }
  }
  return out;
}

export function appendRecord(dir, record) {
  const file = path.join(dir, LOG_FILE);
  const line = `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`;
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.writeSync(fd, line);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// The state of one key: new, sent, retryable, uncertain or in-progress.
export function keyState(records, key, { isAlive = pidAlive } = {}) {
  const mine = records.filter((r) => r.key === key);
  if (mine.length === 0) return { status: 'new', attempts: 0 };
  const hash = mine[0].hash;
  const last = mine[mine.length - 1];
  const attempts = mine.filter((r) => r.status === 'started').length;
  let status;
  switch (last.status) {
    case 'sent':
      status = 'sent';
      break;
    case 'resolved':
      status = last.outcome === 'sent' ? 'sent' : 'retryable';
      break;
    case 'failed':
      status = 'retryable';
      break;
    case 'started':
      // Nothing irreversible had happened yet; a dead writer just crashed early.
      status = isAlive(last.pid) ? 'in-progress' : 'retryable';
      break;
    default:
      status = 'uncertain';
  }
  return { status, hash, attempts, last };
}

// What to do with a new attempt: "proceed" or "duplicate"; otherwise it throws.
export function decide(state, hash) {
  if (state.status === 'new') return 'proceed';
  if (state.hash !== hash) {
    throw new LineError('IDEMPOTENCY_CONFLICT', 'this key was used before with other arguments', {
      firstAt: state.last?.at,
    });
  }
  switch (state.status) {
    case 'sent':
      return 'duplicate';
    case 'retryable':
      return 'proceed';
    case 'in-progress':
      throw new LineError('BUSY', 'another process is sending with this key', { pid: state.last?.pid });
    default:
      throw new LineError('UNCERTAIN_PREVIOUS', 'an earlier attempt with this key may have sent', {
        key: state.last?.key,
        lastStatus: state.last?.status,
        at: state.last?.at,
      });
  }
}

// One attempt at one key: records each phase, and turns an exception into
// "failed" (before commit) or "uncertain" (after commit).
export class SendAttempt {
  constructor(dir, { key, command, hash, target, summary, load = null }) {
    this.dir = dir;
    this.base = { key, command, hash, target };
    this.summary = summary;
    this.load = load;
    this.committed = false;
    this.closed = false;
  }

  // { load } for a record, or nothing when the load cannot be read.
  loadField() {
    const load = loadNow(this.load);
    return load ? { load } : {};
  }

  start(attempt) {
    appendRecord(this.dir, { ...this.base, status: 'started', attempt, pid: process.pid, ...this.summary, ...this.loadField() });
  }

  commit(step) {
    this.committed = true;
    appendRecord(this.dir, { ...this.base, status: 'committing', step, ...this.loadField() });
  }

  // The irreversible step is known not to have happened (the helper refused before posting).
  rollback() {
    this.committed = false;
  }

  sent(detail) {
    this.closed = true;
    appendRecord(this.dir, { ...this.base, status: 'sent', ...(detail ? { detail } : {}), ...this.loadField() });
  }

  // Record the end of an attempt that threw; returns the status written.
  fail(err) {
    if (this.closed) return null;
    this.closed = true;
    const status = this.committed ? 'uncertain' : 'failed';
    appendRecord(this.dir, {
      ...this.base,
      status,
      error: { code: err?.code ?? 'INTERNAL', message: String(err?.message ?? err) },
      ...this.loadField(),
    });
    return status;
  }
}

export function readHalt(dir) {
  const file = path.join(dir, HALT_FILE);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { code: 'UNKNOWN', message: 'unreadable halt file' };
  }
}

export function writeHalt(dir, halt) {
  fs.writeFileSync(path.join(dir, HALT_FILE), `${JSON.stringify({ at: new Date().toISOString(), ...halt }, null, 2)}\n`, {
    mode: 0o600,
  });
}

export function clearHalt(dir) {
  const had = readHalt(dir);
  fs.rmSync(path.join(dir, HALT_FILE), { force: true });
  return had;
}

export function checkHalt(dir) {
  const halt = readHalt(dir);
  if (halt) throw new LineError('HALTED', `stopped earlier on ${halt.code}: ${halt.message}`, { halt });
}
