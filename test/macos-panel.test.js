import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { test } from 'node:test';
import { LineError } from '../lib/errors.js';
import { PANEL_SCRIPT, createPanelScript } from '../lib/macos/panel.js';
import { LINE_BUNDLE, MacUI, PANEL_BUNDLE } from '../lib/macos/ui.js';
import { fakeClock } from './helpers/fake-ui.js';

// The adapter's file-panel methods with a scripted helper and a scripted System Events script:
// which calls go where, with which time limits. Nothing here talks to macOS.

function makeUI({ helper = {}, se = {} } = {}) {
  const calls = [];
  const h = (command, args = {}, opts = {}) => {
    calls.push(['h', command, args, opts]);
    if (helper[command]) return helper[command](args, opts);
    if (command === 'click') return { ok: true, postedAt: 1 };
    throw new Error(`unexpected helper call: ${command}`);
  };
  const panelScript = (command, args = [], opts = {}) => {
    calls.push(['se', command, args, opts]);
    if (se[command]) return se[command](args, opts);
    throw new Error(`unexpected System Events call: ${command}`);
  };
  const clock = fakeClock();
  const ui = new MacUI({ helper: h, panelScript, run: () => ({ status: 0 }), sleep: clock.sleep, now: clock.now });
  ui.linePid = 777;
  return { ui, calls, clicks: () => calls.filter((c) => c[0] === 'h' && c[1] === 'click').map((c) => c[2]) };
}

const throwing = (code) => () => {
  throw new LineError(code, code);
};

test('createPanelScript: osascript with the script, the command and its arguments; lines come back parsed', () => {
  const runs = [];
  const run = (cmd, args, o) => {
    runs.push([cmd, args, o]);
    return { status: 0, stdout: 'open\t1\nlist\t1\n', stderr: '' };
  };
  const se = createPanelScript({ run, script: '/repo/native/panel.applescript', timeoutMs: 1234 });
  assert.deepEqual(se('row', [3, 'a b.pdf']), [['open', '1'], ['list', '1']]);
  assert.deepEqual(runs[0][0], '/usr/bin/osascript');
  assert.deepEqual(runs[0][1], ['/repo/native/panel.applescript', 'row', '3', 'a b.pdf']);
  assert.equal(runs[0][2].timeout, 1234);
  se('describe', [], { timeout: 9000 });
  assert.equal(runs[1][2].timeout, 9000);
  // Short by default.
  const plain = [];
  createPanelScript({ run: (c, a, o) => (plain.push(o), { status: 0, stdout: '' }), script: 'x' })('state');
  assert.ok(plain[0].timeout <= 10_000);
});

test('panel.applescript: exactly the commands the adapter uses, none that move a panel, every one under a timeout', () => {
  const script = fs.readFileSync(PANEL_SCRIPT, 'utf8');
  const commands = [...script.matchAll(/if cmd is "([a-z-]+)" then/g)].map((m) => m[1]).sort();
  assert.deepEqual(commands, ['button', 'describe', 'find', 'press', 'row', 'scan', 'selected', 'set-name', 'state', 'where']);
  const adapter = fs.readFileSync(new URL('../lib/macos/ui.js', import.meta.url), 'utf8');
  const used = [...new Set([...adapter.matchAll(/this\.se\('([a-z-]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(used, commands);
  assert.equal(/^on (folderChoose|folderItems|folderOf|sidebarOf|expandOf)\(/m.test(script), false);
  assert.match(script, /with timeout of \d+ seconds\n\t\tset sh to my findSheet\(\)/);
});

test('createPanelScript: a hung osascript is TIMEOUT; no automation, no accessibility, or another failure', () => {
  const se = (r) => createPanelScript({ run: () => r, script: 'x' });
  assert.throws(() => se({ error: { code: 'ETIMEDOUT' } })('state'), { code: 'TIMEOUT' });
  assert.throws(() => se({ error: { code: 'ENOENT', message: 'spawn failed' } })('state'), { code: 'HELPER_FAILED' });
  assert.throws(() => se({ status: 1, stderr: 'Not authorized to send Apple events to System Events. (-1743)' })('state'), { code: 'NOAUTOMATION' });
  assert.throws(() => se({ status: 1, stderr: 'osascript is not allowed assistive access. (-25211)' })('state'), { code: 'NOPERM' });
  assert.throws(() => se({ status: 1, stderr: 'some other error' })('state'), (e) => {
    assert.equal(e.code, 'PANEL_SCRIPT_FAILED');
    assert.equal(e.details.stderr, 'some other error');
    return true;
  });
});

test('panelOpen: the helper looks with a short time budget; slow or hung, System Events answers instead', () => {
  const fast = makeUI({ helper: { 'panel-state': () => ({ ok: true, open: true, sheet: true }) } });
  assert.equal(fast.ui.panelOpen(), true);
  const [, , args, opts] = fast.calls.find((c) => c[1] === 'panel-state');
  assert.ok(args.budget <= 2);
  assert.ok(opts.timeout <= 5000);
  assert.equal(fast.calls.filter((c) => c[0] === 'se').length, 0);

  const slow = makeUI({ helper: { 'panel-state': throwing('PANEL_SLOW') }, se: { state: () => [['open', '1'], ['list', '1']] } });
  assert.equal(slow.ui.panelOpen(), true);
  const hung = makeUI({ helper: { 'panel-state': throwing('TIMEOUT') }, se: { state: () => [['open', '0']] } });
  assert.equal(hung.ui.panelOpen(), false);
  const noperm = makeUI({ helper: { 'panel-state': throwing('NOPERM') } });
  assert.throws(() => noperm.ui.panelOpen(), { code: 'NOPERM' });
});

test('panelPress: Cancel through System Events; Open or Save with a mouse click on the button, on LINE or its panel only', () => {
  const button = [['button', '1', 'Open', '800', '760', '80', '24', '1']];
  const { ui, calls, clicks } = makeUI({ se: { press: () => [['pressed', '1']], button: () => button } });
  assert.deepEqual(ui.panelPress('cancel'), { pressed: 'cancel' });
  assert.deepEqual(calls.find((c) => c[1] === 'press')[2], ['cancel']);
  assert.deepEqual(ui.panelPress('default'), { pressed: 'Open' });
  const [click] = clicks();
  assert.deepEqual([click.x, click.y], [840, 772]);
  assert.deepEqual(click.requireBundleIds, [LINE_BUNDLE, PANEL_BUNDLE]);

  const disabled = makeUI({ se: { button: () => [['button', '1', 'Open', '800', '760', '80', '24', '0']] } });
  assert.throws(() => disabled.ui.panelPress('default'), { code: 'PICKER_BUTTON' });
  assert.deepEqual(disabled.clicks(), []);
  const unreadable = makeUI({ se: { button: throwing('TIMEOUT') } });
  assert.throws(() => unreadable.ui.panelPress('default'), (e) => {
    assert.equal(e.code, 'PICKER_BUTTON');
    assert.deepEqual(e.details, { cause: 'TIMEOUT' });
    return true;
  });
  assert.deepEqual(unreadable.clicks(), []);
  const none = makeUI({ se: { button: () => [['button', '0']], press: () => [['pressed', '0']] } });
  assert.throws(() => none.ui.panelPress('default'), { code: 'PICKER_BUTTON' });
  assert.throws(() => none.ui.panelPress('cancel'), { code: 'PICKER_BUTTON' });
});

test('panelRow, panelSetName: 1-based rows, a name read back', () => {
  const { ui, calls } = makeUI({
    se: {
      row: () => [['row', 'a.pdf', '400', '300', '500', '20'], ['view', '400', '170', '500', '560']],
      'set-name': (args) => [['name', '1', args[0]]],
    },
  });
  assert.deepEqual(ui.panelRow(2, 'a.pdf'), { name: 'a.pdf', frame: { x: 400, y: 300, w: 500, h: 20 }, view: { x: 400, y: 170, w: 500, h: 560 } });
  assert.deepEqual(calls.find((c) => c[1] === 'row')[2], [3, 'a.pdf']);
  assert.deepEqual(ui.panelSetName('line-desktop-export-x.txt'), { name: 'line-desktop-export-x.txt' });
  const noField = makeUI({ se: { 'set-name': () => [['name', '0']] } });
  assert.throws(() => noField.ui.panelSetName('x'), { code: 'PANEL_NO_NAME' });
});

test('panelFind and panelSelected: rows by name without reading a long list; the selected rows only', () => {
  const { ui, calls, clicks } = makeUI({
    se: {
      find: () => [['count', '229'], ['at', 'quote-a1b2c3.pdf', '135'], ['at', 'quote-a1b2c3.pdf', '7'], ['at', 'card-a1b2c3.png', 'x']],
      selected: () => [['list', '1'], ['selected', 'quote-a1b2c3.pdf']],
    },
  });
  assert.deepEqual(ui.panelFind(['quote-a1b2c3.pdf', 'card-a1b2c3.png']), { open: true, list: true, count: 229, at: { 'quote-a1b2c3.pdf': 134 } });
  const [, , args, opts] = calls.find((c) => c[1] === 'find');
  assert.deepEqual(args, ['quote-a1b2c3.pdf', 'card-a1b2c3.png']);
  assert.ok(opts.timeout <= 15_000);
  assert.deepEqual(ui.panelSelected(), ['quote-a1b2c3.pdf']);
  assert.deepEqual(clicks(), []);
  const closed = makeUI({ se: { find: () => [['open', '0']], selected: () => [['open', '0']] } });
  assert.equal(closed.ui.panelFind(['x']).open, false);
  assert.deepEqual(closed.ui.panelSelected(), []);
});

test('panelScan: rows from..to (from 0) become the script\'s 1-based span; the names found and the rows read come back', () => {
  const { ui, calls } = makeUI({ se: { scan: () => [['count', '229'], ['at', '_line-desktop-send-a1b2c3d4', '57'], ['reads', '40']] } });
  assert.deepEqual(ui.panelScan(40, 79, ['_line-desktop-send-a1b2c3d4']), {
    open: true,
    list: true,
    count: 229,
    at: { '_line-desktop-send-a1b2c3d4': 56 },
    reads: 40,
  });
  const [, , args, opts] = calls.find((c) => c[1] === 'scan');
  assert.deepEqual(args, [41, 80, '_line-desktop-send-a1b2c3d4']);
  assert.ok(opts.timeout <= 15_000);
});

test('panelClick: with a name, the helper clicks only a row that shows it right then; without, no such check', () => {
  const { ui, clicks } = makeUI();
  ui.panelClick({ x: 520, y: 210 }, { count: 2, expect: '_line-desktop-send-a1b2c3d4' });
  ui.panelClick({ x: 520, y: 230 }, { mods: ['cmd'] });
  const [double, plain] = clicks();
  assert.deepEqual([double.count, double.requireText, double.requireBundleIds], [2, '_line-desktop-send-a1b2c3d4', [LINE_BUNDLE, PANEL_BUNDLE]]);
  assert.equal('requireText' in plain, false);
  assert.deepEqual(plain.mods, ['cmd']);
  const refused = makeUI({ helper: { click: throwing('NOT_TARGET') } });
  assert.throws(() => refused.ui.panelClick({ x: 1, y: 2 }, { count: 2, expect: 'a' }), { code: 'NOT_TARGET' });
});

test('createPanelScript: with a trace file, each call adds its command, time and outcome, never its arguments', () => {
  const dir = fs.mkdtempSync(`${os.tmpdir()}/line-desktop-trace-`);
  const trace = `${dir}/trace.jsonl`;
  let t = 1000;
  const clock = () => (t += 250);
  const ok = createPanelScript({ run: () => ({ status: 0, stdout: 'open\t1\n' }), script: 'x', trace, clock });
  ok('find', ['secret-name.pdf']);
  const hung = createPanelScript({ run: () => ({ error: { code: 'ETIMEDOUT' } }), script: 'x', trace, clock });
  assert.throws(() => hung('state', ['rows']), { code: 'TIMEOUT' });
  const lines = fs.readFileSync(trace, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map(({ cmd, ms, code }) => ({ cmd, ms, code })), [
    { cmd: 'find', ms: 250, code: 'ok' },
    { cmd: 'state', ms: 250, code: 'TIMEOUT' },
  ]);
  assert.doesNotMatch(fs.readFileSync(trace, 'utf8'), /secret|rows/);
});

test('panelWhere: one System Events call under 8 s, no click; the pop-ups and URLs parsed', () => {
  const { ui, calls, clicks } = makeUI({
    se: { where: () => [['open', '1'], ['popup', 'Downloads', '900', '430', '200', '24'], ['url', 'row', 'file:///Users/sample/Downloads/a.pdf']] },
  });
  assert.deepEqual(ui.panelWhere(), {
    open: true,
    popups: [{ value: 'Downloads', frame: { x: 900, y: 430, w: 200, h: 24 } }],
    urls: [{ from: 'row', value: 'file:///Users/sample/Downloads/a.pdf' }],
  });
  const [, , args, opts] = calls.find((c) => c[1] === 'where');
  assert.deepEqual(args, []);
  assert.ok(opts.timeout <= 8000);
  assert.deepEqual(clicks(), []);
  const describe = makeUI({ se: { describe: () => [['describe', '1'], ['el', '0', 'AXSheet']] } });
  assert.deepEqual(describe.ui.panelDescribe(), ['describe\t1', 'el\t0\tAXSheet']);
  assert.ok(describe.calls.find((c) => c[1] === 'describe')[3].timeout <= 10_000);
});

test('displays: the helper\'s screens; a helper that cannot list them gives none', () => {
  const ok = makeUI({ helper: { screens: () => ({ ok: true, screens: [{ x: 0, y: 0, w: 1512, h: 982, main: true }] }) } });
  assert.deepEqual(ok.ui.displays(), [{ x: 0, y: 0, w: 1512, h: 982, main: true }]);
  const broken = makeUI({ helper: { screens: throwing('NO_DISPLAY') } });
  assert.deepEqual(broken.ui.displays(), []);
  const locked = makeUI({ helper: { screens: throwing('LOCKED') } });
  assert.throws(() => locked.ui.displays(), { code: 'LOCKED' });
});
