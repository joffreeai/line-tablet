import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LineError } from './errors.js';
import { pidAlive } from './sendlog.js';

// Machine-local state that is not a log: the UI lock (one command drives LINE at a time)
// and the input lease (when we last posted a click or key). Timestamps only, no chat data.

// On macOS and Windows every user has a temporary folder. Linux has one for all, where another user could be first to
// make this one, and then change what is in it.
export function stateDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const parent = platform === 'linux' ? env.XDG_STATE_HOME || path.join(home, '.local/state') : os.tmpdir();
  return env.LINE_TABLET_STATE_DIR || path.join(parent, 'line-tablet');
}

export const UI_LOCK_STALE_MS = 10 * 60 * 1000;

// Who holds the lock: { pid, command, at }. Null when nobody does, and {} when it does not say.
function holderOf(lock) {
  let text;
  try {
    text = fs.readFileSync(lock, 'utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

// Removes a lock that was left behind. One command at a time does that, and looks again first: otherwise two that wait
// for it could both remove a lock, the second one that which the first has just taken.
function removeStale(lock, isStale) {
  const turn = `${lock}.removing`;
  try {
    fs.mkdirSync(turn);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const since = fs.statSync(turn, { throwIfNoEntry: false })?.mtimeMs;
    if (Date.now() - since > 60_000) fs.rmSync(turn, { recursive: true, force: true }); // whoever made it was killed
    return;
  }
  try {
    const holder = holderOf(lock);
    if (holder && isStale(holder)) fs.rmSync(lock, { force: true });
  } finally {
    fs.rmSync(turn, { recursive: true, force: true });
  }
}

export function acquireUiLock({ dir = stateDir(), command, staleMs = UI_LOCK_STALE_MS, isAlive = pidAlive } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'ui.lock');
  const isStale = (holder) => !isAlive(holder.pid) || Date.now() - holder.at > staleMs;
  const isMine = () => holderOf(file)?.pid === process.pid;
  // Written beside it and then put in its place, so that nobody reads half of it.
  const own = `${file}.${process.pid}`;
  const write = () => fs.writeFileSync(own, JSON.stringify({ pid: process.pid, command, at: Date.now() }), { mode: 0o600 });
  for (let attempt = 0; attempt < 2; attempt++) {
    write();
    try {
      fs.linkSync(own, file); // only when there is none
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const holder = holderOf(file);
      if (holder && !isStale(holder)) {
        throw new LineError('BUSY', `${holder.command} (pid ${holder.pid}) is driving LINE`, { holder });
      }
      if (holder) removeStale(file, isStale);
      continue;
    } finally {
      fs.rmSync(own, { force: true });
    }
    return {
      // A step that may take long (an upload) says that it is still at it: a lock older than
      // `staleMs` counts as left behind.
      refresh() {
        if (!isMine()) return;
        write();
        fs.renameSync(own, file);
      },
      release() {
        if (isMine()) fs.rmSync(file, { force: true });
      },
    };
  }
  throw new LineError('BUSY', 'could not take the LINE lock');
}

export function readLease(dir = stateDir()) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'lease.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function writeLease(lease, dir = stateDir()) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'lease.json'), JSON.stringify(lease), { mode: 0o600 });
}
