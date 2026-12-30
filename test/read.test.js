import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readCommand } from '../lib/commands/read.js';
import { errorPayload } from '../lib/errors.js';
import { moveIntoLogDir, readExport, snapshotDirs, strayExports } from '../lib/save-chat.js';
import { EXPORT_TEXT, FakeUI, HEADER, awakeProbe, makeCtx, tempDir } from './helpers/fake-ui.js';
import { assertRights } from './helpers/rights.js';

// Reading through LINE's "Save chat": the save panel is never moved; the export is saved
// under a unique name wherever it shows, found, and moved into the log dir. Every chat, name,
// folder and message here is invented.

// The save panel opens in the first likely folder (a stand-in for Downloads) unless a test
// says where.
function setup(opts = {}, ctxExtra = {}) {
  const ui = new FakeUI(opts);
  const ctx = makeCtx(ui, ctxExtra);
  if (!('saveStartDir' in opts)) ui.saveStartDir = ctx.likelyDirs[0];
  return { ui, ctx, logDir: tempDir('log') };
}

// Save chat has worked in the real LINE: no --experimental.
const saveRead = (ctx, opts) => readCommand(ctx, { chat: 'Test Chat', ...opts });
const files = (dir) => fs.readdirSync(dir).sort();
const real = (d) => fs.realpathSync(d);
const EXPORT_NAME = /^line-desktop-export-\d{8}T\d{6}-\d{3}Z\.txt$/;

test('read: Save chat saves under a unique name where the panel is, then the file is moved into the log dir and parsed', () => {
  const { ui, ctx, logDir } = setup();
  const out = saveRead(ctx, { logDir });
  assert.equal(out.method, 'save-chat');
  assert.equal(out.format, 'tsv');
  assert.equal(out.total, 2);
  assert.deepEqual(out.messages[1], { date: '2026-11-12', time: '08:10', sender: 'Sample Shop', text: 'Hi, how can we help?' });
  assert.equal(path.dirname(out.file), logDir);
  assert.match(path.basename(out.file), EXPORT_NAME);
  assert.equal(fs.readFileSync(out.file, 'utf8'), EXPORT_TEXT);
  assertRights(out.file, 0o600);
  assert.equal(out.savedIn, real(ctx.likelyDirs[0]));
  assert.deepEqual(out.moved, [{ from: path.join(real(ctx.likelyDirs[0]), path.basename(out.file)), to: out.file }]);
  assert.deepEqual(files(ctx.likelyDirs[0]), []);
  assert.deepEqual(ui.chosen, ['Save chat']);
  assert.equal(ui.called('panelPress:default'), 1);
  assert.equal(ui.called('panelPress:cancel'), 0);
  // The panel was never steered: no click inside it, only its name and Save.
  assert.equal(ui.called('panelClick'), 0);
  assert.equal(ui.called('key:escape'), 0);
});

test('read: a save panel already in the log dir saves there; nothing is moved', () => {
  const logDir = tempDir('log');
  const { ctx } = setup({ saveStartDir: logDir });
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.equal(out.savedIn, real(logDir));
  assert.equal(out.moved, undefined);
  assert.equal(path.dirname(out.file), real(logDir));
  assertRights(out.file, 0o600);
});

test('read: a panel whose folder name cannot be read (or not in time) still saves; the likely folders are searched', () => {
  for (const whereMode of ['none', 'timeout']) {
    const { ctx, logDir } = setup({ whereMode });
    const out = saveRead(ctx, { logDir });
    assert.equal(out.total, 2, whereMode);
    assert.equal(out.savedIn, real(ctx.likelyDirs[0]));
    assert.deepEqual(files(ctx.likelyDirs[0]), []);
  }
});

test('read: a save panel in a folder near the log dir, with the name it shows, is found', () => {
  const job = real(tempDir('job'));
  const logDir = path.join(job, '_private', 'line-read');
  const shown = path.join(job, 'inquiry', 'send');
  fs.mkdirSync(shown, { recursive: true });
  const { ctx } = setup({ saveStartDir: shown });
  const out = saveRead(ctx, { logDir });
  assert.equal(out.savedIn, shown);
  assert.equal(path.dirname(out.file), logDir);
  assert.deepEqual(files(shown), []);
});

test('read: an export that lands in another likely folder than the one shown is still found', () => {
  const second = tempDir('desktop');
  const { ctx, logDir } = setup({ saveMode: 'elsewhere' }, { likelyDirs: [tempDir('downloads'), second] });
  ctx.ui.saveStartDir = ctx.likelyDirs[0];
  ctx.ui.saveElsewhereDir = second;
  const out = saveRead(ctx, { logDir });
  assert.equal(out.savedIn, real(second));
  assert.deepEqual(files(second), []);
  assert.equal(path.dirname(out.file), logDir);
});

test('read: the folder the export was found in last time is searched first the next time', () => {
  const elsewhere = real(tempDir('elsewhere'));
  fs.writeFileSync(path.join(elsewhere, 'existing.txt'), 'invented');
  const first = setup({ saveStartDir: elsewhere, whereMode: 'url' });
  assert.equal(saveRead(first.ctx, { logDir: first.logDir }).savedIn, elsewhere);
  // Without a URL this time, only the remembered folder has the name the panel shows.
  const second = setup({ saveStartDir: elsewhere }, { stateDir: first.ctx.stateDir });
  const out = saveRead(second.ctx, { logDir: second.logDir });
  assert.equal(out.savedIn, elsewhere);
  assert.deepEqual(files(elsewhere), ['existing.txt']);
  const fresh = setup({ saveStartDir: elsewhere });
  assert.throws(() => saveRead(fresh.ctx, { logDir: fresh.logDir }), { code: 'PANEL_FOLDER_UNKNOWN' });
});

test('read: a save panel in a folder none of the likely ones is named like is cancelled before Save', () => {
  const elsewhere = tempDir('elsewhere');
  const { ui, ctx, logDir } = setup({ saveStartDir: elsewhere });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'PANEL_FOLDER_UNKNOWN');
    assert.deepEqual(e.details.shown, [path.basename(elsewhere)]);
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    return true;
  });
  assert.equal(ui.called('panelSetName'), 0);
  assert.equal(ui.called('panelPress:default'), 0);
  assert.deepEqual(files(elsewhere), []);
  assert.deepEqual(files(logDir).filter((f) => EXPORT_NAME.test(f)), []);
  assert.deepEqual(files(ctx.likelyDirs[0]), []);
});

test('read: a save panel in a folder a git repo tracks is cancelled before Save, and stops the batch', () => {
  const tracked = real(tempDir('tracked'));
  // A stubbed git: the panel's folder is in a work tree and not ignored; nothing else is in one.
  const git = (args) => {
    const inRepo = args[1] === tracked;
    if (args[2] === 'rev-parse') return { status: inRepo ? 0 : 128, stdout: inRepo ? `${tracked}\n` : '', stderr: '' };
    return { status: 1, stdout: '', stderr: '' };
  };
  const { ui, ctx, logDir } = setup({ saveStartDir: tracked }, { git, likelyDirs: [tracked] });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'PANEL_FOLDER_TRACKED');
    assert.equal(e.details.folder, tracked);
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.equal(errorPayload(e).stop, true);
    return true;
  });
  assert.equal(ui.called('panelSetName'), 0);
  assert.deepEqual(files(tracked), []);
});

test('read: an export found in none of the folders searched is reported with the folders searched', () => {
  const lost = tempDir('lost');
  const { ctx, logDir } = setup({ saveMode: 'elsewhere' });
  ctx.ui.saveElsewhereDir = lost;
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'EXPORT_NOT_FOUND');
    assert.match(e.details.name, EXPORT_NAME);
    assert.ok(e.details.searched.includes(real(ctx.likelyDirs[0])));
    assert.ok(e.details.searched.includes(real(logDir)));
    assert.equal(e.details.shown, path.basename(ctx.likelyDirs[0]));
    assert.equal(errorPayload(e).stop, true);
    return true;
  });
  // The caller is told; the file itself is where LINE put it.
  assert.equal(files(lost).length, 1);
});

test('read: an export LINE saved under a name of its own is still found in the folder searched', () => {
  const { ui, ctx, logDir } = setup();
  const setName = ui.panelSetName.bind(ui);
  ui.panelSetName = (name) => {
    const r = setName(name);
    ui.panel.name = '[LINE] Chat with Test Chat.txt';
    return r;
  };
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.equal(out.moved.length, 1);
  assert.equal(path.basename(out.moved[0].from), '[LINE] Chat with Test Chat.txt');
  assert.doesNotMatch(path.basename(out.file), /Test Chat/);
  assert.deepEqual(files(ctx.likelyDirs[0]), []);
});

test('read: the user coming back before Save stops with ACTIVE; the panel is left alone and nothing is saved', () => {
  const { ui, ctx, logDir } = setup();
  let back = false;
  ui.probeFn = () => awakeProbe(back ? { idleSeconds: 0.2, now: 1_800_000_100 } : {});
  const where = ui.panelWhere.bind(ui);
  ui.panelWhere = () => {
    back = true;
    return where();
  };
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'ACTIVE');
    assert.deepEqual(e.details.panel, { cancelled: false, why: 'ACTIVE' });
    return true;
  });
  assert.equal(ui.panel.open, true);
  assert.equal(ui.called('panelPress:cancel'), 0);
  assert.deepEqual(files(ctx.likelyDirs[0]), []);
});

test('read through Save chat runs without --experimental', () => {
  const { ctx, logDir } = setup();
  assert.equal(readCommand(ctx, { chat: 'Test Chat', logDir }).method, 'save-chat');
});

test('read: the menu reaches past the edge of LINE\'s window, so it is read from the display', () => {
  // As seen in LINE: the menu opened right of the button, past the window (900 wide here); a read of the
  // window alone saw one letter per item.
  const { ui, ctx, logDir } = setup({ menuAt: { x: 880, y: 60 } });
  assert.ok(ui.menuAt.x + 140 > ui.mainFrame().w);
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.deepEqual(ui.chosen, ['Save chat']);
});

test('read: a garbled first read of the menu is read again, closer and larger', () => {
  const { ui, ctx, logDir } = setup({ menuGarbled: 1 });
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.ok(ui.calls.some((c) => c[0] === 'ocrRect' && c[1] === 3));
  assert.deepEqual(ui.chosen, ['Save chat']);
});

test('read: a menu that stays garbled is closed without Escape; nothing is chosen; a picture is kept', () => {
  const { ui, ctx, logDir } = setup({ menuGarbled: 2 });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'CHAT_MENU_NOT_FOUND');
    assert.equal(e.details.reread, true);
    assert.deepEqual(e.details.seen, ['N', 'S', 'H', 'D']);
    assert.equal(path.dirname(e.details.picture), logDir);
    return true;
  });
  assert.deepEqual(ui.chosen, []);
  assert.equal(ui.called('key:escape'), 0);
  assert.equal(ui.called('inputClick'), 1);
  assert.equal(ui.menuOpen, false);
  assert.equal(ui.title, 'Test Chat');
});

test('read: a menu shown as a window of its own is read inside that window', () => {
  const { ui, ctx, logDir } = setup({ menuWindow: true });
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.ok(ui.calls.some((c) => c[0] === 'ocrRect' && c[1] === 2));
});

test('read: a button outside the right half of the chat header is never clicked', () => {
  // Seen: a "menu button" found in the sidebar. Left of the header, or in its left half.
  for (const point of [{ x: 40, y: 160 }, { x: HEADER.x + 100, y: 30 }]) {
    const { ui, ctx, logDir } = setup({ menuButton: { point, via: 'glyph', kind: 'dots', band: HEADER } });
    assert.throws(() => saveRead(ctx, { logDir }), { code: 'CHAT_MENU_NOT_FOUND' });
    assert.equal(ui.called('clickAt'), 0);
    assert.deepEqual(ui.chosen, []);
  }
  const noBand = setup({ menuButton: { point: { x: 870, y: 30 }, via: 'glyph', kind: 'dots' } });
  assert.throws(() => saveRead(noBand.ctx, { logDir: noBand.logDir }), { code: 'CHAT_MENU_NOT_FOUND' });
  assert.equal(noBand.ui.called('clickAt'), 0);
});

test('read: a native menu is pressed by AX', () => {
  const { ui, ctx, logDir } = setup({ menuNative: true });
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.equal(ui.called('pressAppMenuItem'), 1);
});

test('read --last keeps the newest messages; --scroll-pages scrolls before saving', () => {
  const { ui, ctx, logDir } = setup();
  const out = saveRead(ctx, { logDir, last: 1, scrollPages: 2 });
  assert.equal(out.total, 2);
  assert.deepEqual(out.messages.map((m) => m.text), ['Hi, how can we help?']);
  assert.equal(ui.called('scroll'), 2);
  const order = ui.calls.map((c) => (Array.isArray(c) ? c[0] : c));
  assert.ok(order.lastIndexOf('scroll') < order.indexOf('panelPress:default'));
});

test('read needs a log dir unless it reads the screen', () => {
  assert.throws(() => readCommand(makeCtx(new FakeUI()), { chat: 'Test Chat' }), { code: 'LOG_DIR_REQUIRED' });
  assert.throws(() => readCommand(makeCtx(new FakeUI()), { chat: 'Test Chat', ocr: true, screenshot: true }), { code: 'LOG_DIR_REQUIRED' });
});

test('read: no save item in the menu closes the menu (never with Escape) and saves nothing', () => {
  const { ui, ctx, logDir } = setup({ menuItems: ['Notifications off', 'Hide chat', 'Delete chat'] });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'SAVE_ITEM_NOT_FOUND');
    assert.deepEqual(e.details.items, ['Notifications off', 'Hide chat', 'Delete chat']);
    assert.equal(e.details.closed, true);
    assert.equal(path.dirname(e.details.screenshot), logDir);
    return true;
  });
  assert.equal(ui.called('key:escape'), 0);
  assert.equal(ui.menuOpen, false);
  assert.deepEqual(ui.chosen, []);
  assert.equal(ui.panel.open, false);
});

test('read: two save-like items are never guessed between', () => {
  const { ui, ctx, logDir } = setup({ menuItems: ['Save to notes', 'Save photos', 'Delete chat'] });
  assert.throws(() => saveRead(ctx, { logDir }), { code: 'SAVE_ITEM_NOT_FOUND' });
  assert.deepEqual(ui.chosen, []);
});

test('read: no menu button, or a click that opens nothing, stops before any guess', () => {
  const a = setup({ menuButton: null });
  assert.throws(() => saveRead(a.ctx, { logDir: a.logDir }), { code: 'CHAT_MENU_NOT_FOUND' });
  const b = setup({ menuOpens: false });
  assert.throws(() => saveRead(b.ctx, { logDir: b.logDir }), (e) => {
    assert.equal(e.code, 'CHAT_MENU_NOT_FOUND');
    assert.equal(e.details.closed, null);
    return true;
  });
  // Nothing opened, so nothing is closed: no Escape, no click into the input box.
  assert.equal(b.ui.called('key:escape'), 0);
  assert.equal(b.ui.called('inputClick'), 0);
  assert.deepEqual(b.ui.chosen, []);
});

test('read: a panel that is not a save panel is cancelled', () => {
  const { ui, ctx, logDir } = setup({ panelKind: 'open' });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'SAVE_PANEL_UNEXPECTED');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.equal(path.dirname(e.details.panelDump), logDir);
    return true;
  });
  assert.equal(ui.called('panelPress:cancel'), 1);
  assert.equal(ui.called('panelPress:default'), 0);
});

test('read: a panel that keeps its own file name is cancelled', () => {
  const { ui, ctx, logDir } = setup({ nameTaken: false });
  assert.throws(() => saveRead(ctx, { logDir }), { code: 'SAVE_PANEL_UNEXPECTED' });
  assert.equal(ui.called('panelPress:cancel'), 1);
});

test('read: a panel still open after Save is cancelled and stops', () => {
  const { ui, ctx, logDir } = setup({ saveMode: 'stuck' });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'SAVE_PANEL_UNEXPECTED');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    return true;
  });
  assert.equal(ui.called('panelPress:default'), 1);
  assert.equal(ui.called('panelPress:cancel'), 1);
});

test('read: a panel that will not cancel is reported as still open', () => {
  const { ctx, logDir } = setup({ saveMode: 'stuck', cancelIgnored: true });
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'SAVE_PANEL_UNEXPECTED');
    assert.deepEqual(e.details.panel, { open: true, cancelled: false });
    return true;
  });
});

test('read: no panel at all is reported', () => {
  const { ctx, logDir } = setup({ saveMode: 'none' });
  assert.throws(() => saveRead(ctx, { logDir }), { code: 'SAVE_PANEL_NOT_OPEN' });
});

test('read: a file LINE saved by itself in Downloads is moved into the log dir and reported', () => {
  const { ctx, logDir } = setup({ saveMode: 'direct' });
  const out = saveRead(ctx, { logDir });
  assert.equal(out.moved.length, 1);
  assert.equal(path.dirname(out.moved[0].from), ctx.likelyDirs[0]);
  assert.equal(path.dirname(out.file), logDir);
  assert.deepEqual(files(ctx.likelyDirs[0]), []);
  assert.equal(out.total, 2);
});

test('read: a log dir with a hidden folder in its path works (the panel is never steered there)', () => {
  const logDir = path.join(tempDir('log'), '.hidden', 'line');
  const { ctx } = setup();
  const out = saveRead(ctx, { logDir });
  assert.equal(out.total, 2);
  assert.equal(path.dirname(out.file), logDir);
});

test('read --screenshot keeps a picture of the chat pane in the log dir', () => {
  const { ctx, logDir } = setup();
  const out = saveRead(ctx, { logDir, screenshot: true });
  assert.equal(path.dirname(out.screenshot), logDir);
});

test('read --ocr: messages from the screen, marked approximate; raw lines only in the log dir', () => {
  const l = (text, x, y, w = 120, h = 16) => ({ text, confidence: 0.9, box: { x, y, w, h } });
  // Message area: x 300..900. Theirs start near the left, mine end near the right.
  const ocrLines = [l('Today', 580, 70, 40, 14), l('Hello there', 360, 100), l('10:01', 490, 104, 34, 12), l('Hi!', 820, 140, 40), l('10:02', 776, 144, 34, 12)];
  const ui = new FakeUI({ ocrLines, title: 'Sample Shop' });
  const out = readCommand(makeCtx(ui), { chat: 'Sample Shop', ocr: true });
  assert.equal(out.method, 'ocr');
  assert.equal(out.approximate, true);
  assert.deepEqual(out.messages, [
    { date: 'Today', time: '10:01', sender: 'Sample Shop', text: 'Hello there' },
    { date: 'Today', time: '10:02', sender: 'me', text: 'Hi!' },
  ]);
  assert.equal(ui.chosen.length, 0);
  const logDir = tempDir('log');
  const withLog = readCommand(makeCtx(new FakeUI({ ocrLines, title: 'Sample Shop' })), { chat: 'Sample Shop', ocr: true, logDir });
  assert.equal(path.dirname(withLog.ocrFile), logDir);
  assert.throws(() => readCommand(makeCtx(new FakeUI({ ocrLines: [] })), { chat: 'Test Chat', ocr: true }), { code: 'READ_EMPTY' });
});

test('readExport: UTF-8 with or without a byte-order mark, and UTF-16', () => {
  const dir = tempDir('export');
  const text = '2026/11/12(Thu)\n07:55\t測試\tHello';
  const write = (name, buf) => {
    fs.writeFileSync(path.join(dir, name), buf);
    return path.join(dir, name);
  };
  assert.equal(readExport(write('a.txt', Buffer.from(text, 'utf8'))), text);
  assert.equal(readExport(write('b.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]))), text);
  assert.equal(readExport(write('c.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]))), text);
  assert.equal(readExport(write('d.txt', Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]))), text);
});

test('strayExports: only new text files that look like this export; moved under a neutral name', () => {
  const logDir = tempDir('log');
  const downloads = tempDir('downloads');
  fs.writeFileSync(path.join(downloads, 'old [LINE] Chat.txt'), 'before');
  const snap = snapshotDirs([logDir, downloads]);
  fs.writeFileSync(path.join(downloads, '[LINE] Chat with Sample Shop.txt'), 'new export');
  fs.writeFileSync(path.join(downloads, 'Sample Shop notes.txt'), 'named after the chat');
  fs.writeFileSync(path.join(downloads, 'holiday.jpg'), 'unrelated');
  fs.writeFileSync(path.join(downloads, 'unrelated.txt'), 'unrelated');
  const found = strayExports(snap, { name: 'chat-x.txt', title: 'Sample Shop', logDir }).map((f) => path.basename(f)).sort();
  assert.deepEqual(found, ['Sample Shop notes.txt', '[LINE] Chat with Sample Shop.txt']);
  const moved = moveIntoLogDir(path.join(downloads, '[LINE] Chat with Sample Shop.txt'), logDir);
  assert.equal(path.dirname(moved.to), logDir);
  assert.doesNotMatch(path.basename(moved.to), /Sample/);
  assertRights(moved.to, 0o600);
});

test('read: a dialog instead of the save panel stops with what it said', () => {
  const { ui, ctx, logDir } = setup({ saveMode: 'none' });
  const choose = ui.choose.bind(ui);
  ui.choose = (text) => {
    choose(text);
    ui.showWindow('LINE', { texts: ['Something new happened'], buttons: ['OK'], textFields: 0 }, { subrole: 'AXDialog' });
  };
  assert.throws(() => saveRead(ctx, { logDir }), (e) => {
    assert.equal(e.code, 'UNEXPECTED_DIALOG');
    assert.ok(e.details.texts.includes('Something new happened'));
    return true;
  });
});
