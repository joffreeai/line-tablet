import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guardCommand } from '../lib/commands/guard.js';
import { loadNow, parseMeminfo, parseSwapUsage, systemLoad } from '../lib/load.js';
import { SendAttempt, readRecords } from '../lib/sendlog.js';
import { FAKE_LOAD, FakeUI, makeCtx, tempDir } from './helpers/fake-ui.js';

// How busy the Mac is goes into guard's output and every send-log record, so a slow run can be
// told apart from a run on a busy Mac. It never refuses anything and never throws.

test('parseSwapUsage reads macOS sysctl vm.swapusage', () => {
  assert.deepEqual(parseSwapUsage('total = 2048.00M  used = 1830.25M  free = 217.75M  (encrypted)'), { usedMB: 1830, totalMB: 2048 });
  assert.deepEqual(parseSwapUsage('total = 4.00G  used = 512.00M  free = 3584.00M'), { usedMB: 512, totalMB: 4096 });
  assert.equal(parseSwapUsage(''), null);
  assert.equal(parseSwapUsage(undefined), null);
});

test('parseMeminfo reads Linux swap (kB)', () => {
  assert.deepEqual(parseMeminfo('MemTotal:  16000000 kB\nSwapTotal:  2097152 kB\nSwapFree:   1048576 kB\n'), { usedMB: 1024, totalMB: 2048 });
  assert.equal(parseMeminfo('MemTotal: 1 kB\n'), null);
});

test('systemLoad: load averages, cores, the 1-minute average per core and swap', () => {
  const runs = [];
  const run = (cmd, args) => {
    runs.push([cmd, ...args]);
    return { status: 0, stdout: 'total = 2048.00M  used = 1830.25M  free = 217.75M  (encrypted)\n' };
  };
  const mac = systemLoad({ platform: 'darwin', loadavg: () => [21.837, 18.2, 15.071], cores: () => 8, run });
  assert.deepEqual(mac, { avg: [21.84, 18.2, 15.07], cores: 8, perCore: 2.73, swap: { usedMB: 1830, totalMB: 2048 } });
  assert.deepEqual(runs, [['/usr/sbin/sysctl', '-n', 'vm.swapusage']]);
  const linux = systemLoad({ platform: 'linux', loadavg: () => [0.5, 0.4, 0.3], cores: () => 4, readFile: () => 'SwapTotal: 0 kB\nSwapFree: 0 kB\n' });
  assert.deepEqual(linux.swap, { usedMB: 0, totalMB: 0 });
  // Swap that cannot be read is null; the rest still comes.
  const noSwap = systemLoad({ platform: 'darwin', loadavg: () => [1, 1, 1], cores: () => 8, run: () => ({ status: 1, stdout: '' }) });
  assert.equal(noSwap.swap, null);
  assert.equal(noSwap.perCore, 0.13);
  const throwing = systemLoad({ platform: 'darwin', loadavg: () => [1, 1, 1], cores: () => 8, run: () => { throw new Error('spawn failed'); } });
  assert.equal(throwing.swap, null);
  // Nothing readable at all: null, never an exception.
  assert.equal(systemLoad({ loadavg: () => { throw new Error('no loadavg'); } }), null);
});

test('systemLoad on this machine has three averages and a core count', () => {
  const load = systemLoad();
  assert.equal(load.avg.length, 3);
  assert.ok(load.cores >= 1);
});

test('loadNow: a broken reading is null, never an exception', () => {
  assert.equal(loadNow(undefined), null);
  assert.equal(loadNow(() => { throw new Error('broken'); }), null);
  assert.deepEqual(loadNow(() => FAKE_LOAD), FAKE_LOAD);
});

test('guard reports the load, and still decides on the probe alone', () => {
  const out = guardCommand(makeCtx(new FakeUI()), {});
  assert.equal(out.ok, true);
  assert.deepEqual(out.load, FAKE_LOAD);
  // A very busy Mac is no reason to refuse.
  const busy = guardCommand(makeCtx(new FakeUI(), { load: () => ({ ...FAKE_LOAD, avg: [80, 70, 60], perCore: 10 }) }), {});
  assert.equal(busy.ok, true);
  assert.equal(guardCommand(makeCtx(new FakeUI(), { load: undefined }), {}).load, null);
});

test('every record of a send attempt carries the load; none when it cannot be read', () => {
  const dir = tempDir('log');
  let n = 0;
  const a = new SendAttempt(dir, { key: 'k', command: 'send-files', hash: 'h', target: 'chat:Keep Memo', summary: { via: 'drop' }, load: () => ({ ...FAKE_LOAD, avg: [n++, 0, 0] }) });
  a.start(1);
  a.commit('send');
  a.sent({ files: ['quote.pdf'] });
  const recs = readRecords(dir);
  assert.deepEqual(recs.map((r) => r.status), ['started', 'committing', 'sent']);
  assert.deepEqual(recs.map((r) => r.load.avg[0]), [0, 1, 2]);
  assert.equal(recs[0].via, 'drop');

  const dir2 = tempDir('log');
  const b = new SendAttempt(dir2, { key: 'k', command: 'send-text', hash: 'h', target: 'chat:A', load: () => { throw new Error('broken'); } });
  b.start(1);
  b.fail(new Error('x'));
  assert.deepEqual(readRecords(dir2).map((r) => 'load' in r), [false, false]);
});
