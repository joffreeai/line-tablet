import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LineError } from '../errors.js';
import { parseLines } from '../panel.js';

// Runs native/panel.applescript (System Events) for LINE's file panels. Every call has a short
// timeout: osascript is killed when it runs out, so a stuck panel cannot hang a command.

export const PANEL_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../native/panel.applescript');

export function osascriptError(command, stderr) {
  const s = String(stderr ?? '').trim();
  const details = { stderr: s.slice(-300) };
  if (/-1743|not (authori[sz]ed|permitted) to send apple ?events/i.test(s)) {
    return new LineError('NOAUTOMATION', 'this app may not control System Events', details);
  }
  if (/-1719|-25211|assistive access/i.test(s)) {
    return new LineError('NOPERM', 'System Events has no accessibility access for this app', details);
  }
  return new LineError('PANEL_SCRIPT_FAILED', `System Events (${command}) failed`, details);
}

// With `trace` (a file; LINE_DESKTOP_TRACE), each call adds one line: the command, how long it
// took and how it ended. No arguments and no output, so no names.
function traceTo(file, rec) {
  if (!file) return;
  try {
    fs.appendFileSync(file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  } catch {
    // a trace never stops a command
  }
}

export function createPanelScript({ run = spawnSync, script = PANEL_SCRIPT, timeoutMs = 10_000, trace = process.env.LINE_DESKTOP_TRACE, clock = Date.now } = {}) {
  return function panel(command, args = [], { timeout = timeoutMs } = {}) {
    const started = clock();
    const r = run('/usr/bin/osascript', [script, command, ...args.map(String)], { encoding: 'utf8', timeout });
    const end = (code) => traceTo(trace, { at: new Date(started).toISOString(), cmd: command, ms: clock() - started, code });
    if (r.error?.code === 'ETIMEDOUT') {
      end('TIMEOUT');
      throw new LineError('TIMEOUT', `System Events (${command}) did not answer in ${timeout} ms`);
    }
    if (r.error) {
      end('HELPER_FAILED');
      throw new LineError('HELPER_FAILED', `osascript ${command}: ${r.error.message}`);
    }
    if (r.status !== 0) {
      const e = osascriptError(command, r.stderr);
      end(e.code);
      throw e;
    }
    end('ok');
    return parseLines(r.stdout);
  };
}
