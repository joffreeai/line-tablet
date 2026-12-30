import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

// How busy the Mac is: the load averages (1, 5 and 15 minutes), the number of cores, and how
// much swap is in use. For the logs only, so a slow run can be told apart from a run on a busy
// Mac (one in tests had a load average near 22 on 8 cores, and its swap nearly full).
// Never a reason to refuse, and it never throws: what cannot be read is null.

const round = (n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : null);
const MB = { K: 1 / 1024, M: 1, G: 1024, T: 1024 * 1024 };

// macOS `sysctl -n vm.swapusage`: "total = 2048.00M  used = 1536.25M  free = 511.75M  (encrypted)".
export function parseSwapUsage(text) {
  const value = (name) => {
    const m = String(text ?? '').match(new RegExp(`\\b${name}\\s*=\\s*([\\d.]+)\\s*([KMGT])`, 'i'));
    return m ? Number(m[1]) * MB[m[2].toUpperCase()] : null;
  };
  const total = value('total');
  const used = value('used');
  if (total === null || used === null) return null;
  return { usedMB: Math.round(used), totalMB: Math.round(total) };
}

// Linux /proc/meminfo (CI): SwapTotal and SwapFree, in kB.
export function parseMeminfo(text) {
  const kb = (name) => {
    const m = String(text ?? '').match(new RegExp(`^${name}:\\s*(\\d+)\\s*kB`, 'mi'));
    return m ? Number(m[1]) : null;
  };
  const total = kb('SwapTotal');
  const free = kb('SwapFree');
  if (total === null || free === null) return null;
  return { usedMB: Math.round((total - free) / 1024), totalMB: Math.round(total / 1024) };
}

function readSwap({ platform, run, readFile }) {
  try {
    if (platform === 'darwin') {
      const r = run('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 2000 });
      return r?.status === 0 ? parseSwapUsage(r.stdout) : null;
    }
    if (platform === 'linux') return parseMeminfo(readFile('/proc/meminfo', 'utf8'));
  } catch {
    // swap is a nice-to-have
  }
  return null;
}

// { avg: [1 min, 5 min, 15 min], cores, perCore (the 1-minute average per core), swap: { usedMB,
// totalMB } or null }, or null when nothing could be read. Everything is injectable for tests.
export function systemLoad({
  platform = process.platform,
  loadavg = () => os.loadavg(),
  cores = () => os.availableParallelism?.() ?? os.cpus().length,
  run = spawnSync,
  readFile = fs.readFileSync,
} = {}) {
  try {
    const avg = loadavg().map(round);
    const n = cores();
    return { avg, cores: n, perCore: n > 0 && avg[0] !== null ? round(avg[0] / n) : null, swap: readSwap({ platform, run, readFile }) };
  } catch {
    return null;
  }
}

// The load as `ctx.load` reports it, or null: a broken reading never stops a command.
export function loadNow(load) {
  if (typeof load !== 'function') return null;
  try {
    return load() ?? null;
  } catch {
    return null;
  }
}
