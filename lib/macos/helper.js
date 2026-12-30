import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LineError } from '../errors.js';

// Builds native/line-ax.swift on first use (cached by source hash) and calls it.
// Every call passes its arguments as JSON on stdin, so message text never shows in `ps`.

const SOURCE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../native/line-ax.swift');

export function cacheDir() {
  return path.join(os.homedir(), 'Library', 'Caches', 'line-desktop');
}

export function helperPath({ build = true } = {}) {
  if (process.env.LINE_DESKTOP_HELPER) return process.env.LINE_DESKTOP_HELPER;
  const hash = createHash('sha256').update(fs.readFileSync(SOURCE)).digest('hex').slice(0, 16);
  const bin = path.join(cacheDir(), `line-ax-${hash}`);
  if (!fs.existsSync(bin)) {
    if (!build) return null;
    buildHelper(bin);
  }
  return bin;
}

export function buildHelper(bin) {
  if (process.platform !== 'darwin') throw new LineError('UNSUPPORTED_PLATFORM', 'the helper builds on macOS only');
  const dir = path.dirname(bin);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${bin}.tmp-${process.pid}`;
  const r = spawnSync('/usr/bin/xcrun', ['swiftc', '-O', '-o', tmp, SOURCE], { encoding: 'utf8', timeout: 300_000 });
  if (r.status !== 0) {
    fs.rmSync(tmp, { force: true });
    const tail = `${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().split('\n').slice(-8).join('\n');
    throw new LineError('HELPER_BUILD_FAILED', 'swiftc could not build native/line-ax.swift', { stderr: tail });
  }
  fs.renameSync(tmp, bin);
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith('line-ax-') && path.join(dir, f) !== bin && !f.includes('.tmp-')) fs.rmSync(path.join(dir, f), { force: true });
  }
  return bin;
}

export function createHelper({ bin = null, timeoutMs = 20_000 } = {}) {
  let resolved = bin;
  return function call(command, args = {}, { timeout = timeoutMs } = {}) {
    resolved = resolved ?? helperPath();
    const r = spawnSync(resolved, [command, '-'], {
      input: JSON.stringify(args),
      encoding: 'utf8',
      timeout,
      maxBuffer: 128 * 1024 * 1024,
    });
    if (r.error?.code === 'ETIMEDOUT') throw new LineError('TIMEOUT', `line-ax ${command} timed out after ${timeout} ms`);
    if (r.error) throw new LineError('HELPER_FAILED', `line-ax ${command}: ${r.error.message}`);
    const line = (r.stdout ?? '').trim().split('\n').pop() ?? '';
    let out;
    try {
      out = JSON.parse(line);
    } catch {
      throw new LineError('HELPER_FAILED', `line-ax ${command} printed no JSON`, {
        status: r.status,
        signal: r.signal,
        stderr: (r.stderr ?? '').slice(-500),
      });
    }
    if (!out.ok) {
      const { ok, code, message, ...details } = out;
      throw new LineError(code ?? 'HELPER_FAILED', message ?? `line-ax ${command} failed`, Object.keys(details).length ? details : undefined);
    }
    return out;
  };
}
