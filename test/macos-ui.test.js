import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { LineError } from '../lib/errors.js';
import { MacUI } from '../lib/macos/ui.js';
import { UI_LOCK_STALE_MS } from '../lib/state.js';
import { OCR_LANGUAGES } from '../lib/ui-map.js';
import { fakeClock } from './helpers/fake-ui.js';

// The adapter with a scripted helper: checks the order of steps, not LINE itself.
// Frames follow the redacted tree dump of LINE 26.5 (13 Nov 2026).

const FRAMES = {
  outer: { x: 66, y: 96, w: 1064, h: 803 },
  pane: { x: 374, y: 152, w: 756, h: 747 },
  input: { x: 384, y: 785, w: 738, h: 76 },
  messages: { x: 374, y: 151, w: 756, h: 627 },
};

function key(path) {
  return JSON.stringify(path);
}

function makeUI(handlers = {}) {
  const calls = [];
  const elements = {
    [key([{ role: 'AXSplitGroup' }])]: { role: 'AXSplitGroup', frame: FRAMES.outer, path: [0] },
    [key([{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }])]: { role: 'AXSplitGroup', frame: FRAMES.pane, path: [0, 0] },
    [key([{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }, { role: 'AXTextArea' }])]: { role: 'AXTextArea', value: '', frame: FRAMES.input, path: [0, 0, 0] },
    [key([{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }, { role: 'AXList' }])]: { role: 'AXList', frame: FRAMES.messages, path: [0, 0, 1] },
  };
  const byIndex = { [key([0, 0])]: elements[key([{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }])], [key([0, 0, 0])]: elements[key([{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }, { role: 'AXTextArea' }])], [key([0, 0, 1])]: elements[key([{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }, { role: 'AXList' }])] };
  const helper = (command, args = {}, opts = {}) => {
    calls.push([command, args, opts]);
    if (handlers[command]) return handlers[command](args, calls);
    if (command === 'get') {
      const el = elements[key(args.path ?? [])] ?? byIndex[key(args.path ?? [])];
      if (!el) throw new LineError('NO_ELEMENT', 'no element');
      return { ok: true, ...el };
    }
    if (command === 'key' || command === 'click') return { ok: true, postedAt: 1 };
    if (command === 'set') return { ok: true };
    if (command === 'focused') return { ok: true, found: true, role: 'AXTextArea' };
    if (command === 'hit') return { ok: true, found: true, role: 'AXGroup', bundleId: 'com.example.other' };
    if (command === 'windows') return { ok: true, windows: [{ index: 0, role: 'AXWindow', title: 'LINE', main: true }] };
    if (command === 'activate' || command === 'wait-front') return { ok: true, frontmost: true };
    if (command === 'front') return { ok: true, pid: 777, bundleId: 'jp.naver.line.mac' };
    throw new Error(`unexpected helper call: ${command}`);
  };
  const clock = fakeClock();
  const runs = [];
  const run = (cmd, args) => {
    runs.push([cmd, ...args]);
    if (cmd.endsWith('screencapture')) fs.writeFileSync(args[args.length - 1], 'png');
    return { status: 0, stdout: '', stderr: '' };
  };
  const ui = new MacUI({ helper, run, sleep: clock.sleep, now: clock.now });
  ui.linePid = 777;
  return { ui, calls, runs };
}

test('chatTitle reads the band between the top of the split view and the message list', () => {
  let ocrArgs = null;
  const { ui, runs } = makeUI({
    ocr: (args) => {
      ocrArgs = args;
      return { ok: true, width: 1512, height: 110, lines: [{ text: 'Sample Shop', confidence: 1, box: { x: 40, y: 30, w: 220, h: 40 } }] };
    },
  });
  assert.equal(ui.chatTitle(), 'Sample Shop');
  const shot = runs.find((r) => r[0].endsWith('screencapture'));
  assert.equal(shot[3], '374,96,756,55');
  assert.equal(fs.existsSync(ocrArgs.png), false);
});

test('readyOcr: the languages the tool reads, and minutes to do it, but fewer than the UI lock lasts', () => {
  const { ui, calls, runs } = makeUI({ 'ocr-ready': () => ({ ok: true, read: ['Test'] }) });
  ui.readyOcr();
  const [command, args, opts] = calls[0];
  assert.deepEqual([command, args], ['ocr-ready', { languages: OCR_LANGUAGES }]);
  assert.ok(opts.timeout >= 5 * 60_000 && opts.timeout < UI_LOCK_STALE_MS, `${opts.timeout} ms`);
  assert.deepEqual(runs, []); // no picture of the screen
});

test('activateLine reopens a closed LINE window', () => {
  let open = false;
  const { ui, runs } = makeUI({
    windows: () => ({ ok: true, windows: open ? [{ index: 0, role: 'AXWindow', title: 'LINE', main: true }] : [] }),
  });
  const realRun = ui.run;
  ui.run = (cmd, args, o) => {
    if (cmd === '/usr/bin/open') open = true;
    return realRun(cmd, args, o);
  };
  ui.activateLine(777);
  assert.deepEqual(runs.find((r) => r[0] === '/usr/bin/open'), ['/usr/bin/open', '-b', 'jp.naver.line.mac']);
});

test('activateLine stops with NOLINE when no window comes back', () => {
  const { ui } = makeUI({ windows: () => ({ ok: true, windows: [] }) });
  assert.throws(() => ui.activateLine(777), { code: 'NOLINE' });
});

test('ensureFront: another app in front means a guard check, then LINE is brought back once', () => {
  let front = 501;
  const { ui, calls } = makeUI({
    front: () => ({ ok: true, pid: front, bundleId: front === 777 ? 'jp.naver.line.mac' : 'com.example.other' }),
    activate: () => {
      front = 777;
      return { ok: true, frontmost: true };
    },
  });
  let checked = 0;
  ui.hooks = { beforeInput: () => (checked += 1), afterInput() {} };
  ui.ensureFront();
  assert.equal(checked, 1);
  assert.equal(calls.filter(([c]) => c === 'activate').length, 1);
  ui.ensureFront();
  assert.equal(calls.filter(([c]) => c === 'activate').length, 1);
});

test('ensureFront stops with ACTIVE instead of taking LINE back from the user', () => {
  const { ui, calls } = makeUI({ front: () => ({ ok: true, pid: 501, bundleId: 'com.example.other' }) });
  ui.hooks = {
    beforeInput: () => {
      throw new LineError('ACTIVE', 'The user used the Mac');
    },
    afterInput() {},
  };
  assert.throws(() => ui.ensureFront(), { code: 'ACTIVE' });
  assert.equal(calls.filter(([c]) => c === 'activate').length, 0);
});

test('clickAt clicks only on LINE, and only on an allowed role', () => {
  let hit = { ok: true, found: true, role: 'AXButton', bundleId: 'jp.naver.line.mac' };
  const { ui, calls } = makeUI({ hit: () => hit });
  assert.deepEqual(ui.clickAt({ x: 10, y: 10 }, { roles: new Set(['AXGroup']) }), { clicked: false, hit: { role: 'AXButton', bundleId: 'jp.naver.line.mac' } });
  hit = { ok: true, found: true, role: 'AXGroup', bundleId: 'com.example.other' };
  assert.equal(ui.clickAt({ x: 10, y: 10 }, { roles: new Set(['AXGroup']) }).clicked, false);
  assert.equal(calls.filter(([c]) => c === 'click').length, 0);
  hit = { ok: true, found: true, role: 'AXGroup', bundleId: 'jp.naver.line.mac' };
  assert.equal(ui.clickAt({ x: 10, y: 10 }, { roles: new Set(['AXGroup']) }).clicked, true);
  assert.equal(calls.filter(([c]) => c === 'click').length, 1);
});

test('chatMenuButton: no AX button, so the ≡ glyph right of the title in a picture of the header', () => {
  const { ui, runs } = makeUI({
    find: () => ({ ok: true, found: [] }),
    // Header band 374,96 756x55 at 2x: 1512 x 110 pixels.
    blobs: () => ({
      ok: true,
      width: 1512,
      height: 110,
      blobs: [
        { x: 40, y: 35, w: 260, h: 36, count: 5000 },
        { x: 1440, y: 40, w: 36, h: 4, count: 144 },
        { x: 1440, y: 52, w: 36, h: 4, count: 144 },
        { x: 1440, y: 64, w: 36, h: 4, count: 144 },
      ],
    }),
    ocr: () => ({ ok: true, width: 1512, height: 110, lines: [{ text: 'Sample Shop', confidence: 1, box: { x: 40, y: 35, w: 260, h: 36 } }] }),
  });
  const b = ui.chatMenuButton();
  assert.equal(b.via, 'glyph');
  assert.deepEqual(b.point, { x: 374 + 1458 / 2, y: 96 + 54 / 2 });
  // The header band comes along, so the caller can refuse a point outside it.
  assert.deepEqual(b.band, { x: 374, y: 96, w: 756, h: 55 });
  assert.equal(runs.filter((r) => r[0].endsWith('screencapture')).length, 1);
});

test('chatMenuButton: an AX button named like a menu wins; nothing found is null', () => {
  const named = makeUI({ find: () => ({ ok: true, found: [{ role: 'AXButton', description: 'More', frame: { x: 1090, y: 110, w: 24, h: 24 }, path: [0, 5] }] }) });
  assert.deepEqual(named.ui.chatMenuButton(), { point: { x: 1102, y: 122 }, via: 'ax', band: { x: 374, y: 96, w: 756, h: 55 } });
  const none = makeUI({ find: () => ({ ok: true, found: [] }), blobs: () => ({ ok: true, width: 1512, height: 110, blobs: [] }), ocr: () => ({ ok: true, width: 1512, height: 110, lines: [] }) });
  assert.equal(none.ui.chatMenuButton(), null);
});

test('setSearchText: by AX when the box takes the value', () => {
  const field = { role: 'AXTextField', value: '', frame: { x: 78, y: 108, w: 249, h: 38 }, path: [0, 2] };
  const { ui, calls } = makeUI({
    get: (args) => {
      const k = JSON.stringify(args.path);
      if (k === JSON.stringify([{ role: 'AXSplitGroup' }, { role: 'AXTextField' }]) || k === '[0,2]') return { ok: true, ...field };
      throw new LineError('NO_ELEMENT', 'no element');
    },
    set: (args) => {
      field.value = args.value;
      return { ok: true };
    },
  });
  assert.deepEqual(ui.setSearchText('Keep Memo'), { value: 'Keep Memo', method: 'ax' });
  assert.equal(calls.filter(([c]) => c === 'key').length, 0);
});

test('setSearchText: by keys only when the box itself has focus', () => {
  const field = { role: 'AXTextField', value: 'old', frame: { x: 78, y: 108, w: 249, h: 38 }, path: [0, 2] };
  let focusedFrame = field.frame;
  const { ui, calls } = makeUI({
    get: (args) => {
      const k = JSON.stringify(args.path);
      if (k === JSON.stringify([{ role: 'AXSplitGroup' }, { role: 'AXTextField' }]) || k === '[0,2]') return { ok: true, ...field };
      throw new LineError('NO_ELEMENT', 'no element');
    },
    set: () => ({ ok: true }),
    focused: () => ({ ok: true, found: true, role: 'AXTextField', frame: focusedFrame, value: field.value }),
    key: (args) => {
      if (args.code === 51) field.value = '';
      return { ok: true, postedAt: 1 };
    },
  });
  assert.deepEqual(ui.setSearchText(''), { value: '', method: 'keys' });
  assert.deepEqual(calls.filter(([c]) => c === 'key').map(([, a]) => a.code), [0, 51]);
  focusedFrame = { x: 384, y: 785, w: 738, h: 76 };
  field.value = 'old';
  const before = calls.filter(([c]) => c === 'key').length;
  assert.deepEqual(ui.setSearchText(''), { value: null, method: 'none' });
  assert.equal(calls.filter(([c]) => c === 'key').length, before);
});

test('showChats presses View > Chats, and is false when LINE has no such item', () => {
  const { ui, calls } = makeUI({ 'menu-press': () => ({ ok: true, pressed: ['View', 'Chats'] }) });
  assert.equal(ui.showChats(), true);
  assert.deepEqual(calls.find(([c]) => c === 'menu-press')[1].path.length, 2);
  const missing = makeUI({
    'menu-press': () => {
      throw new LineError('NO_MENU_ITEM', 'no menu item matches');
    },
  });
  assert.equal(missing.ui.showChats(), false);
});

test('pressButton presses the one matching AX button, else reports false', () => {
  let found = [{ role: 'AXButton', title: 'Chats', path: [0, 3] }];
  const { ui, calls } = makeUI({ find: () => ({ ok: true, found }), perform: () => ({ ok: true }) });
  assert.equal(ui.pressButton(1, /^chats$/i), true);
  assert.deepEqual(calls.find(([c]) => c === 'perform')[1], { window: { index: 1 }, path: [0, 3], action: 'AXPress' });
  found = [];
  assert.equal(ui.pressButton(1, /^chats$/i), false);
});

// ---- dragging files onto the chat (send-files)

const MAIN = { x: 0, y: 0, w: 1512, h: 982, main: true };

function dragUI(dragResult) {
  let leases = 0;
  const made = makeUI({
    screens: () => ({ ok: true, screens: [{ x: 1512, y: -200, w: 1920, h: 1080 }, MAIN] }),
    'drag-files': (args) => (typeof dragResult === 'function' ? dragResult(args) : dragResult),
  });
  made.ui.hooks = { beforeInput() {}, afterInput: () => (leases += 1) };
  return { ...made, leases: () => leases };
}

test('windowTexts: the screen is read whatever accessibility names, and each label counts once (LINE 26.7)', () => {
  // LINE 26.7 names one label of its Friend search popup to accessibility; the account's name and
  // the buttons are only in the picture.
  const line = (text, confidence = 0.9) => ({ text, confidence, box: { x: 20, y: 20, w: 100, h: 20 } });
  const popup = { index: 1, role: 'AXWindow', title: 'Friend search', frame: { x: 100, y: 100, w: 360, h: 600 } };
  let shots = 0;
  const { ui } = makeUI({
    find: () => ({ ok: true, found: [{ role: 'AXStaticText', value: 'Phone number' }, { role: 'AXTextField', value: '' }] }),
    windows: () => ({ ok: true, windows: [{ index: 0, role: 'AXWindow', title: 'LINE', main: true }, popup] }),
    ocr: () => {
      shots += 1;
      return { ok: true, width: 360, height: 600, lines: [line('Phone  number'), line('Sample Shop'), line('Add'), line('smudge', 0.2)] };
    },
  });
  assert.deepEqual(ui.windowTexts(1), { texts: ['Phone number', 'Sample Shop', 'Add'], buttons: [], textFields: 1 });
  assert.equal(shots, 1);
  // Without Screen Recording there is only what accessibility names.
  ui.canOcr = false;
  assert.deepEqual(ui.windowTexts(1).texts, ['Phone number']);
  assert.equal(shots, 1);
});

test('dragFiles: the helper gets the files, both points, the panel in AppKit coordinates on the main display, and a long time limit', () => {
  const { ui, calls, leases } = dragUI({ ok: true, operation: 'copy', accepted: true, began: true, ended: true, ms: 1800 });
  const r = ui.dragFiles(['/tmp/invented/quote.pdf'], { x: 668, y: 465 }, { x: 828, y: 465 });
  assert.equal(r.accepted, true);
  const [, args, opts] = calls.find(([c]) => c === 'drag-files');
  assert.deepEqual(args.files, ['/tmp/invented/quote.pdf']);
  assert.deepEqual([args.from, args.to], [{ x: 668, y: 465 }, { x: 828, y: 465 }]);
  // 56 points a side, centred on the start point; y measured up from the main display's bottom.
  assert.deepEqual(args.panel, { x: 640, y: 982 - 493, w: 56, h: 56 });
  assert.equal(args.requireFrontPid, 777);
  assert.deepEqual(args.requireBundleIds, ['jp.naver.line.mac']);
  assert.equal(opts.timeout, 60_000);
  assert.equal(leases(), 1);
});

test('dragFiles: our input is recorded when the helper posted events, not when it refused before any', () => {
  const refused = dragUI(() => {
    throw new LineError('NOT_LINE', 'the point is not on LINE');
  });
  assert.throws(() => refused.ui.dragFiles(['/tmp/a.pdf'], { x: 668, y: 465 }, { x: 828, y: 465 }), { code: 'NOT_LINE' });
  assert.equal(refused.leases(), 0);
  const stuck = dragUI(() => {
    throw new LineError('DRAG_NOT_STARTED', 'the drag did not start');
  });
  assert.throws(() => stuck.ui.dragFiles(['/tmp/a.pdf'], { x: 668, y: 465 }, { x: 828, y: 465 }), { code: 'DRAG_NOT_STARTED' });
  assert.equal(stuck.leases(), 1);
});

test('dragFiles: no main display means no drag at all', () => {
  const { ui, calls } = makeUI({ screens: () => ({ ok: true, screens: [{ x: 0, y: 0, w: 800, h: 600 }] }) });
  assert.throws(() => ui.dragFiles(['/tmp/a.pdf'], { x: 668, y: 465 }, { x: 828, y: 465 }), (e) => e.code === 'DRAG_FAILED' && e.details.reason === 'no-display');
  assert.equal(calls.filter(([c]) => c === 'drag-files').length, 0);
});

test('chatLayout and mainWindowLines: the message list between header and input; the main window read whole', () => {
  const { ui, runs } = makeUI({
    windows: () => ({ ok: true, windows: [{ index: 0, role: 'AXWindow', title: 'LINE', main: true, frame: { x: 66, y: 68, w: 1064, h: 831 } }] }),
    ocr: () => ({ ok: true, width: 2128, height: 1662, lines: [{ text: 'Send files', confidence: 1, box: { x: 900, y: 500, w: 180, h: 36 } }] }),
  });
  const layout = ui.chatLayout();
  assert.deepEqual(layout.messages, FRAMES.messages);
  assert.deepEqual(layout.input, FRAMES.input);
  assert.deepEqual(layout.header, { x: 374, y: 96, w: 756, h: 55 });
  assert.deepEqual(layout.window, { x: 66, y: 68, w: 1064, h: 831 });
  const read = ui.mainWindowLines();
  assert.equal(read.lines[0].text, 'Send files');
  assert.deepEqual(read.lines[0].box, { x: 66 + 450, y: 68 + 250, w: 90, h: 18 });
  assert.equal(runs.filter((r) => r[0].endsWith('screencapture')).at(-1)[3], '66,68,1064,831');
});

test('clickAt: beforeClick runs only once the hit is checked, right before the click', () => {
  let hit = { ok: true, found: true, role: 'AXLink', bundleId: 'jp.naver.line.mac' };
  const order = [];
  const { ui, calls } = makeUI({
    hit: () => hit,
    click: () => {
      order.push('click');
      return { ok: true, postedAt: 1 };
    },
  });
  const roles = new Set(['AXButton']);
  assert.equal(ui.clickAt({ x: 5, y: 5 }, { roles, beforeClick: () => order.push('before') }).clicked, false);
  assert.deepEqual(order, []);
  hit = { ...hit, role: 'AXButton' };
  assert.equal(ui.clickAt({ x: 5, y: 5 }, { roles, beforeClick: () => order.push('before') }).clicked, true);
  assert.deepEqual(order, ['before', 'click']);
  assert.equal(calls.filter(([c]) => c === 'click').length, 1);
});

test('part: a cached path that now points at another control is looked up again (LINE 26.6 search state)', () => {
  // The chat list is child 3 of the left column until a search starts and child 2 while one
  // runs; child 3 is then the Create chat button (ax-dump of 29 Nov 2026).
  let searching = false;
  const listFrame = { x: 0, y: 60, w: 307, h: 666 };
  const list = (i) => ({ role: 'AXList', frame: listFrame, path: [0, i] });
  const byRoles = key([{ role: 'AXSplitGroup' }, { role: 'AXList' }]);
  const get = (args) => {
    const k = key(args.path ?? []);
    let el = null;
    if (k === byRoles) el = list(searching ? 2 : 3);
    else if (k === key([0, 3])) el = searching ? { role: 'AXButton', frame: { x: 234, y: 653, w: 60, h: 60 }, path: [0, 3] } : list(3);
    else if (k === key([0, 2])) el = searching ? list(2) : { role: 'AXButton', frame: { x: 0, y: 0, w: 20, h: 20 }, path: [0, 2] };
    if (!el) throw new LineError('NO_ELEMENT', 'no element');
    return { ok: true, ...el };
  };
  const { ui, calls } = makeUI({ get });
  const lookups = () => calls.filter(([c, a]) => c === 'get' && key(a.path) === byRoles).length;

  assert.deepEqual(ui.part('chatList').path, [0, 3]);
  assert.equal(lookups(), 1);
  // Still the list: the cached path is used, with no new lookup by roles.
  assert.deepEqual(ui.part('chatList').path, [0, 3]);
  assert.equal(lookups(), 1);

  searching = true;
  const now = ui.part('chatList');
  assert.equal(now.role, 'AXList');
  assert.deepEqual(now.path, [0, 2]);
  assert.deepEqual(now.frame, listFrame);
  assert.equal(lookups(), 2);
});

test('part: a part that no element fits is missing, never another control', () => {
  const get = () => ({ ok: true, role: 'AXButton', frame: { x: 0, y: 0, w: 20, h: 20 }, path: [9] });
  const { ui } = makeUI({ get });
  assert.equal(ui.part('chatList'), null);
  assert.equal(ui.part('chatSearch'), null);
});

test('listRows: the list is read by OCR even when accessibility shows no rows (LINE 26.6)', () => {
  const LIST = { x: 66, y: 150, w: 307, h: 677 };
  const listEl = { role: 'AXList', frame: LIST, path: [0, 2] };
  const { ui } = makeUI({
    get: (args) => {
      const k = key(args.path ?? []);
      if (k === key([{ role: 'AXSplitGroup' }, { role: 'AXList' }]) || k === key([0, 2])) return { ok: true, ...listEl };
      throw new LineError('NO_ELEMENT', 'no element');
    },
    find: () => {
      throw new LineError('AX_FAILED', 'no rows');
    },
    ocr: () => ({ ok: true, width: 614, height: 1354, lines: [{ text: 'Keep Memo', confidence: 1, box: { x: 168, y: 108, w: 160, h: 32 } }] }),
  });
  const r = ui.listRows();
  assert.deepEqual(r.rows, []);
  assert.deepEqual(r.lines.map((x) => [x.text, x.box]), [['Keep Memo', { x: 150, y: 204, w: 80, h: 16 }]]);
});

test('listRows: the size asked for goes to the text reader, and places map back to the screen', () => {
  const LIST = { x: 66, y: 150, w: 307, h: 677 };
  const scales = [];
  const { ui } = makeUI({
    get: () => ({ ok: true, role: 'AXList', frame: LIST, path: [0, 2] }),
    find: () => ({ ok: true, found: [] }),
    ocr: (args) => {
      scales.push(args.scale);
      const s = args.scale;
      return { ok: true, width: 307 * s, height: 677 * s, lines: [{ text: 'Keep Memo', confidence: 1, box: { x: 84 * s, y: 54 * s, w: 80 * s, h: 16 * s } }] };
    },
  });
  const [normal, large] = [ui.listRows(), ui.listRows({ scale: 3 })];
  assert.deepEqual(scales, [1, 3]);
  assert.deepEqual(large.lines, normal.lines);
  assert.deepEqual(large.lines[0].box, { x: 150, y: 204, w: 80, h: 16 });
});

test('chatTitle: a header button named like the picture wins over the icons OCR read (LINE 26.6)', () => {
  const button = (title, x, w = 24) => ({ role: 'AXButton', title, frame: { x, y: 115, w, h: 18 }, path: [0, x] });
  const { ui } = makeUI({
    ocr: () => ({ ok: true, width: 1512, height: 110, lines: [{ text: 'D Keep Memo G', confidence: 1, box: { x: 40, y: 30, w: 260, h: 40 } }] }),
    find: () => ({
      ok: true,
      found: [
        // The left column's own button, at the header's height but left of the band.
        { role: 'AXButton', title: 'Collapse chats', frame: { x: 356, y: 108, w: 18, h: 38 }, path: [0, 1] },
        { role: 'AXButton', title: null, frame: { x: 386, y: 117, w: 16, h: 16 }, path: [0, 2] },
        button('Open in separate window', 470),
        button('Keep Memo', 405, 78),
        button('More', 1100),
      ],
    }),
  });
  assert.equal(ui.chatTitle(), 'Keep Memo');
});

test('chatTitle: with no header buttons (LINE 26.5), OCR reading stands', () => {
  const { ui } = makeUI({
    ocr: () => ({ ok: true, width: 1512, height: 110, lines: [{ text: 'Sample Shop', confidence: 1, box: { x: 40, y: 30, w: 220, h: 40 } }] }),
    find: () => ({ ok: true, found: [] }),
  });
  assert.equal(ui.chatTitle(), 'Sample Shop');
});

test('clickAt: accept(hit) can refuse what isSafeHit allows; nothing is clicked then', () => {
  const list = { x: 66, y: 150, w: 307, h: 677 };
  const { ui, calls } = makeUI({ hit: () => ({ ok: true, found: true, role: 'AXList', frame: { x: 66, y: 900, w: 307, h: 100 }, bundleId: 'jp.naver.line.mac' }) });
  const near = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 2);
  const r = ui.clickAt({ x: 150, y: 200 }, { roles: new Set(['AXList']), accept: (h) => near(h.frame, list) });
  assert.equal(r.clicked, false);
  assert.deepEqual(r.hit.frame, { x: 66, y: 900, w: 307, h: 100 });
  assert.equal(calls.filter(([c]) => c === 'click').length, 0);
});
