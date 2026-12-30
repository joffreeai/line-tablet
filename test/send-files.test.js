import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadFiles, sendFilesCommand, uploadGraceMs } from '../lib/commands/send-files.js';
import { LineError } from '../lib/errors.js';
import { readHalt, readRecords } from '../lib/sendlog.js';
import { FakeUI, awakeProbe, makeCtx, tempDir } from './helpers/fake-ui.js';

// send-files --via picker (the old way; the default drags the files, test/send-files-drop.test.js)
// never steers LINE's file picker: it makes a folder of its own inside the folder the picker
// shows, with the files under their own names, opens that folder with a double click, selects
// exactly those files, and checks the chat shows a bubble with each name. The folder is deleted
// afterwards, whatever happened. Every file, folder and chat here is invented.

const STAGE = '_line-desktop-send-a1b2c3d4';
const statuses = (dir, key) => readRecords(dir).filter((r) => r.key === key).map((r) => r.status);
const real = (d) => fs.realpathSync(d);
const list = (d) => fs.readdirSync(d).sort();
const clicks = (ui) => ui.calls.filter((c) => c[0] === 'panelClick').map((c) => c[1]);

function files(names, dir = real(tempDir('files'))) {
  fs.mkdirSync(dir, { recursive: true });
  for (const n of names) fs.writeFileSync(path.join(dir, n), `invented content of ${n}`);
  return { dir, paths: names.map((n) => path.join(dir, n)) };
}

// A picker that opens in the first likely folder (a stand-in for Downloads), unless a test
// says where; the staging folder is STAGE unless a test draws other names.
function setup(uiOpts = {}, ctxExtra = {}) {
  const ui = new FakeUI(uiOpts);
  const ctx = makeCtx(ui, { stagingToken: () => 'a1b2c3d4', ...ctxExtra });
  if (!('pickerStartDir' in uiOpts)) ui.pickerStartDir = ctx.likelyDirs[0];
  return { ui, ctx };
}

// send-files has not passed a live test yet: every run here opts in, and takes the picker.
const send = (ctx, opts) => sendFilesCommand(ctx, { chat: 'Keep Memo', experimental: true, via: 'picker', ...opts });

// Make the user come back (fresh input that is not ours) once `method` of the fake has run.
function backAfter(ui, method) {
  let back = false;
  ui.probeFn = () => awakeProbe(back ? { idleSeconds: 0.2, now: 1_800_000_100 } : {});
  const original = ui[method].bind(ui);
  ui[method] = (...args) => {
    const r = original(...args);
    back = true;
    return r;
  };
}

// The staging folder's content when Open is pressed (the panel hides the dot files).
function atOpen(ui, dir) {
  const seen = {};
  const press = ui.pressDefault.bind(ui);
  ui.pressDefault = () => {
    seen.entries = list(dir);
    seen.ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
    seen.mtime = fs.statSync(dir).mtimeMs;
    press();
  };
  return seen;
}

test('loadFiles: existing, non-empty files with names the picker shows, from any folder', () => {
  const { dir, paths } = files(['a.pdf', 'b.png']);
  const loaded = loadFiles(paths);
  assert.deepEqual(loaded.files.map((f) => f.name), ['a.pdf', 'b.png']);
  assert.equal(loaded.files[0].sha256.length, 64);
  assert.throws(() => loadFiles([]), { code: 'USAGE' });
  assert.throws(() => loadFiles([path.join(dir, 'missing.pdf')]), { code: 'FILE_MISSING' });
  fs.writeFileSync(path.join(dir, 'empty.txt'), '');
  assert.throws(() => loadFiles([path.join(dir, 'empty.txt')]), { code: 'FILE_MISSING' });
  const other = files(['c.pdf']);
  assert.equal(loadFiles([paths[0], other.paths[0]]).files.length, 2);
  const twin = files(['a.pdf']);
  assert.throws(() => loadFiles([paths[0], twin.paths[0]]), { code: 'USAGE' });
  fs.writeFileSync(path.join(dir, '.hidden.pdf'), 'x');
  assert.throws(() => loadFiles([path.join(dir, '.hidden.pdf')]), { code: 'USAGE' });
});

test('uploadGraceMs: the files stay 2 s after Open, and a second more per MB, at most 20 s', () => {
  assert.equal(uploadGraceMs([{ size: 58 }]), 2000);
  assert.equal(uploadGraceMs([{ size: 2_500_000 }, { size: 2_600_000 }]), 7000);
  assert.equal(uploadGraceMs([{ size: 90_000_000 }]), 20_000);
});

test('send-files: a picker that shows hidden files lists the folder\'s .gitignore too; still only the staged file is selected', () => {
  const { ui, ctx } = setup();
  // The fake hides dot files; this panel shows them.
  const listing = ui.listing.bind(ui);
  ui.listing = () => {
    const rows = listing();
    if (!ui.panel.navigated) return rows;
    return [{ name: '.gitignore', file: '.gitignore', full: path.join(ui.panel.dir, '.gitignore'), folder: false }, ...rows];
  };
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.deepEqual(ui.sent, [{ chat: 'Keep Memo', files: ['quote.pdf'] }]);
});

test('send-files --via picker is refused until it passes a live test; nothing is logged or touched (the drop is verified)', () => {
  const { paths } = files(['quote.pdf']);
  const ui = new FakeUI();
  const logDir = tempDir('log');
  assert.throws(() => sendFilesCommand(makeCtx(ui), { chat: 'Keep Memo', file: paths, key: 'f1', logDir, via: 'picker' }), (e) => {
    assert.equal(e.code, 'EXPERIMENTAL');
    assert.equal(e.details.unverified, 'sendFilesPicker');
    return true;
  });
  assert.equal(ui.probeCount, 0);
  assert.deepEqual(readRecords(logDir), []);
  assert.throws(() => sendFilesCommand(makeCtx(ui), { chat: 'Keep Memo', file: paths, dryRun: true, via: 'picker' }), { code: 'EXPERIMENTAL' });
  // The drop, by default or by name, runs without --experimental.
  for (const via of [undefined, 'drop']) {
    const drop = new FakeUI();
    assert.equal(sendFilesCommand(makeCtx(drop), { chat: 'Keep Memo', file: paths, dryRun: true, via }).status, 'dry-run', String(via));
    assert.equal(drop.drags.length, 1);
  }
  // An unknown way is a usage error before anything else.
  assert.throws(() => sendFilesCommand(makeCtx(ui), { chat: 'Keep Memo', file: paths, dryRun: true, via: 'paste', experimental: true }), { code: 'USAGE' });
});

test('send-files: the file goes under its own name from a new folder where the picker is; Open once, bubble seen, folder deleted', () => {
  const { ui, ctx } = setup();
  const picker = ctx.likelyDirs[0];
  // The picker's folder already has a file with the same name: it is never selected.
  fs.writeFileSync(path.join(picker, 'quote.pdf'), 'an older quote');
  fs.writeFileSync(path.join(picker, 'unrelated.doc'), 'invented');
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  const seen = atOpen(ui, path.join(picker, STAGE));
  const out = send(ctx, { file: paths, key: 'f1', logDir });
  assert.equal(out.status, 'sent');
  assert.deepEqual(out.files, ['quote.pdf']);
  assert.equal(out.picker.folder, real(picker));
  assert.equal(out.picker.via, 'likely');
  assert.equal(out.picker.lookup.via, 'find');
  assert.equal(out.picker.lookup.rows, 3);
  assert.deepEqual(out.confirmed.bubble, ['quote.pdf']);
  assert.deepEqual(out.staged, { folder: STAGE, removed: true });
  // LINE got the file under its own name, from the staging folder, with the file's content.
  assert.deepEqual(ui.sent, [{ chat: 'Keep Memo', files: ['quote.pdf'] }]);
  assert.deepEqual(
    ui.opened.map((o) => [path.relative(picker, o.path), o.content]),
    [[path.join(STAGE, 'quote.pdf'), 'invented content of quote.pdf']],
  );
  assert.deepEqual(seen.entries, ['.gitignore', 'quote.pdf']);
  assert.equal(seen.ignore, '*\n');
  // The staging folder is gone; the folder's own files and the original are untouched.
  assert.deepEqual(list(picker), ['quote.pdf', 'unrelated.doc']);
  assert.equal(fs.readFileSync(path.join(picker, 'quote.pdf'), 'utf8'), 'an older quote');
  assert.equal(fs.readFileSync(paths[0], 'utf8'), 'invented content of quote.pdf');
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'committing', 'sent']);
  assert.deepEqual(readRecords(logDir).find((r) => r.status === 'sent').detail, { chat: 'Keep Memo', files: ['quote.pdf'], bubble: ['quote.pdf'] });
  assert.equal(ui.called('panelPress:default'), 1);
  // One double click, on the staging folder; one click, on the file in it; each only on a row
  // the helper saw showing that name.
  assert.deepEqual(clicks(ui).map((c) => [c.count, c.expect]), [[2, STAGE], [1, 'quote.pdf']]);
  assert.deepEqual(ui.doubleClicked, [STAGE]);
  assert.equal(ui.panel.open, false);
});

test('send-files: the staging folder is found without reading the list whole; it is the newest entry and sorts first by name', () => {
  const { ui, ctx } = setup();
  const picker = ctx.likelyDirs[0];
  for (const n of ['Alpha.pdf', 'beta.txt', 'gamma.png']) fs.writeFileSync(path.join(picker, n), 'invented');
  const { paths } = files(['quote.pdf']);
  const old = new Date('2020-01-02T03:04:05Z');
  fs.utimesSync(paths[0], old, old);
  let wholeList = 0;
  const state = ui.panelState.bind(ui);
  ui.panelState = (o = {}) => {
    if (o.rows) wholeList += 1;
    return state(o);
  };
  const seen = atOpen(ui, path.join(picker, STAGE));
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.equal(wholeList, 0);
  assert.equal(ui.called('panelScan'), 0);
  assert.equal(ui.called('panelSelected'), 1);
  assert.ok(seen.mtime > old.getTime() + 1000);
  assert.equal(fs.statSync(paths[0]).mtimeMs, old.getTime());
  assert.ok(STAGE.startsWith('_'));
});

test('send-files: several files from several folders go into one staging folder under their own names, selected together', () => {
  const { ui, ctx } = setup();
  const a = files(['quote.pdf']);
  const b = files(['card.png']);
  const out = send(ctx, { file: [a.paths[0], b.paths[0]], key: 'f1', logDir: tempDir('log') });
  assert.deepEqual(out.files, ['quote.pdf', 'card.png']);
  assert.deepEqual([...ui.sent[0].files].sort(), ['card.png', 'quote.pdf']);
  assert.deepEqual(
    clicks(ui).map((c) => [c.count, c.mods]),
    [[2, []], [1, []], [1, ['cmd']]],
  );
  assert.deepEqual(out.confirmed.bubble, ['quote.pdf', 'card.png']);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: a staging folder is never made over an existing one; another name is drawn', () => {
  const tokens = ['aaaaaaaa', 'bbbbbbbb'];
  const { ui, ctx } = setup({}, { stagingToken: () => tokens.shift() });
  const taken = path.join(ctx.likelyDirs[0], '_line-desktop-send-aaaaaaaa');
  files(['quote.pdf'], taken);
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.deepEqual(out.staged, { folder: '_line-desktop-send-bbbbbbbb', removed: true });
  assert.deepEqual(ui.doubleClicked, ['_line-desktop-send-bbbbbbbb']);
  assert.equal(path.basename(path.dirname(ui.opened[0].path)), '_line-desktop-send-bbbbbbbb');
  assert.deepEqual(list(ctx.likelyDirs[0]), ['_line-desktop-send-aaaaaaaa']);
  assert.deepEqual(list(taken), ['quote.pdf']);
});

test('send-files: a file URL from the picker places a folder that is not among the likely ones', () => {
  const elsewhere = real(tempDir('elsewhere'));
  fs.writeFileSync(path.join(elsewhere, 'existing.txt'), 'invented');
  const { ui, ctx } = setup({ pickerStartDir: elsewhere, whereMode: 'url' });
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.equal(out.picker.folder, elsewhere);
  assert.equal(out.picker.via, 'url');
  assert.deepEqual(ui.sent[0].files, ['quote.pdf']);
  assert.deepEqual(list(elsewhere), ['existing.txt']);
});

test('send-files: a folder near the files with the name the picker shows is found (a job folder\'s send folder)', () => {
  // job/inquiry/send was the picker's last folder; the file to send sits in job/_private/dev/test.
  const job = real(tempDir('job'));
  const sendDir = path.join(job, 'inquiry', 'send');
  files(['reference.png'], sendDir);
  const { paths } = files(['test.txt'], path.join(job, '_private', 'dev', 'test'));
  const { ui, ctx } = setup({ pickerStartDir: sendDir });
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.equal(out.picker.folder, sendDir);
  assert.equal(out.picker.via, 'nearby');
  assert.deepEqual(ui.sent[0].files, ['test.txt']);
  assert.deepEqual(list(sendDir), ['reference.png']);
});

test('send-files: the folder found last time (never the staging folder) is looked at first the next time', () => {
  const elsewhere = real(tempDir('elsewhere'));
  fs.writeFileSync(path.join(elsewhere, 'existing.txt'), 'invented');
  const { paths } = files(['quote.pdf']);
  const first = setup({ pickerStartDir: elsewhere, whereMode: 'url' });
  send(first.ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  const remembered = JSON.parse(fs.readFileSync(path.join(first.ctx.stateDir, 'panel-folders.json'), 'utf8'));
  assert.equal(remembered.open, elsewhere);
  // Without a URL this time, the folder's name alone matches the remembered folder.
  const second = setup({ pickerStartDir: elsewhere }, { stateDir: first.ctx.stateDir });
  const out = send(second.ctx, { file: paths, key: 'f2', logDir: tempDir('log') });
  assert.deepEqual([out.picker.folder, out.picker.via], [elsewhere, 'last']);
  assert.deepEqual(list(elsewhere), ['existing.txt']);
});

test('send-files: a picker in a folder none of the likely ones is named like is cancelled; nothing is staged or sent', () => {
  const elsewhere = real(tempDir('elsewhere'));
  const { ui, ctx } = setup({ pickerStartDir: elsewhere });
  const { dir, paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
    assert.equal(e.code, 'PANEL_FOLDER_UNKNOWN');
    assert.deepEqual(e.details.shown, [path.basename(elsewhere)]);
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.deepEqual(e.details.staged, { folder: null });
    assert.equal(path.dirname(e.details.panelDump), logDir);
    return true;
  });
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(elsewhere), []);
  assert.deepEqual(list(dir), ['quote.pdf']);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'failed']);
});

test('send-files: a picker that names no folder, or System Events that does not answer, is cancelled at once', () => {
  for (const whereMode of ['none', 'timeout']) {
    const { ui, ctx } = setup({ whereMode });
    const { paths } = files(['quote.pdf']);
    assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), (e) => {
      assert.equal(e.code, 'PANEL_FOLDER_UNKNOWN', whereMode);
      assert.deepEqual(e.details.panel, { open: false, cancelled: true });
      return true;
    });
    assert.deepEqual(ui.sent, []);
    assert.deepEqual(list(ctx.likelyDirs[0]), []);
    assert.equal(clicks(ui).length, 0);
  }
});

test('send-files: two folders with the name the picker shows each get a staging folder; the one listed is used, the other goes at once', () => {
  const a = path.join(real(tempDir('a')), 'Downloads');
  const b = path.join(real(tempDir('b')), 'Downloads');
  files(['one.txt'], a);
  files(['two.txt'], b);
  const tokens = ['aaaaaaaa', 'bbbbbbbb'];
  const { ui, ctx } = setup({ pickerStartDir: b }, { likelyDirs: [a, b], stagingToken: () => tokens.shift() });
  let wholeList = 0;
  const state = ui.panelState.bind(ui);
  ui.panelState = (o = {}) => {
    if (o.rows) wholeList += 1;
    return state(o);
  };
  let inA = null;
  const press = ui.pressDefault.bind(ui);
  ui.pressDefault = () => {
    inA = list(a);
    press();
  };
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.picker.folder, b);
  assert.deepEqual(out.staged, { folder: '_line-desktop-send-bbbbbbbb', removed: true });
  assert.deepEqual(inA, ['one.txt']);
  assert.equal(wholeList, 0);
  assert.deepEqual([list(a), list(b)], [['one.txt'], ['two.txt']]);
});

test('send-files: a picker that takes a while to list the staging folder is waited for', () => {
  const { ui, ctx } = setup({ listLag: 2 });
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.equal(out.picker.lookup.polls, 3);
  assert.deepEqual(ui.sent[0].files, ['quote.pdf']);
});

test('send-files: a list sorted so the search cannot place the folder is read in parts until one holds it', () => {
  const { ui, ctx } = setup({ findReach: 2 });
  const picker = ctx.likelyDirs[0];
  // "_" sorts between these in the fake's list: the staging folder lands in the middle.
  for (let i = 1; i <= 50; i++) fs.writeFileSync(path.join(picker, `A${String(i).padStart(2, '0')}.txt`), 'invented');
  for (let i = 1; i <= 50; i++) fs.writeFileSync(path.join(picker, `b${String(i).padStart(2, '0')}.txt`), 'invented');
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.equal(out.picker.lookup.via, 'scan');
  assert.equal(out.picker.lookup.rows, 101);
  assert.deepEqual(ui.scans, [[0, 39], [40, 79]]);
  assert.deepEqual(ui.doubleClicked, [STAGE]);
  assert.deepEqual(ui.sent[0].files, ['quote.pdf']);
  assert.equal(list(picker).length, 100);
});

test('send-files: a staging folder the picker never lists is deleted and the picker cancelled; nothing is sent', () => {
  const { ui, ctx } = setup({ listLag: 1000 });
  fs.writeFileSync(path.join(ctx.likelyDirs[0], 'existing.txt'), 'invented');
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'PANEL_FOLDER_UNKNOWN');
    assert.match(e.message, /did not list the staging folder/);
    assert.equal(e.details.lookup.via, 'scan');
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    return true;
  });
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(ctx.likelyDirs[0]), ['existing.txt']);
});

test('send-files: a picker folder the staging folder cannot be made in is cancelled', { skip: !process.getuid?.() && 'no folder is closed to root, nor this way on Windows' }, () => {
  const { ui, ctx } = setup();
  const { paths } = files(['quote.pdf']);
  fs.chmodSync(ctx.likelyDirs[0], 0o555);
  try {
    assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), (e) => {
      assert.equal(e.code, 'PANEL_FOLDER_UNKNOWN');
      assert.equal(e.details.reason, 'copy-failed');
      assert.deepEqual(e.details.panel, { open: false, cancelled: true });
      return true;
    });
  } finally {
    fs.chmodSync(ctx.likelyDirs[0], 0o755);
  }
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: files shown without their extension are still found and selected; the bubble shows the full name', () => {
  const { ui, ctx } = setup({ hideExtensions: true });
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.deepEqual(ui.sent, [{ chat: 'Keep Memo', files: ['quote'] }]);
  assert.deepEqual(out.confirmed.bubble, ['quote.pdf']);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: a wrong selection cancels the picker, deletes the staging folder and sends nothing', () => {
  const { ui, ctx } = setup({ selectOverride: ['other.doc'] });
  fs.writeFileSync(path.join(ctx.likelyDirs[0], 'other.doc'), 'invented');
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
    assert.equal(e.code, 'PICKER_SELECTION_MISMATCH');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.equal(ui.called('panelPress:default'), 0);
  assert.equal(ui.called('panelPress:cancel'), 1);
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(ctx.likelyDirs[0]), ['other.doc']);
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'failed']);
});

test('send-files: a row the helper does not see showing the folder\'s name is never double-clicked', () => {
  const { ui, ctx } = setup({ hitSeesText: false });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
    assert.equal(e.code, 'NOT_TARGET');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.equal(ui.called('panelClickRefused'), 1);
  assert.deepEqual(clicks(ui), []);
  assert.deepEqual(ui.doubleClicked, []);
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'failed']);
});

test('send-files: a double click that does not open the folder is not repeated; the picker is cancelled', () => {
  const { ui, ctx } = setup({ doubleClickIgnored: true });
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'PICKER_FOLDER_NOT_OPENED');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.deepEqual(ui.doubleClicked, [STAGE]);
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: the user coming back mid-picker stops with ACTIVE; the picker is left alone, the staging folder deleted', () => {
  const { ui, ctx } = setup();
  backAfter(ui, 'panelRow');
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'ACTIVE');
    assert.deepEqual(e.details.panel, { cancelled: false, why: 'ACTIVE' });
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.equal(ui.called('panelPress:cancel'), 0);
  assert.equal(ui.panel.open, true);
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: a picker that stays open after Open is cancelled, uncertain, and halts; the staging folder is deleted', () => {
  const { ui, ctx } = setup({ panelStuck: true });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
    assert.equal(e.code, 'PICKER_STILL_OPEN');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'committing', 'uncertain']);
  assert.equal(readHalt(logDir).code, 'PICKER_STILL_OPEN');
  assert.equal(ui.panel.open, false);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: an Open button that cannot be read clicks nothing; the send can be retried', () => {
  const { ui, ctx } = setup();
  const press = ui.panelPress.bind(ui);
  ui.panelPress = (which) => {
    if (which === 'default') throw new LineError('PICKER_BUTTON', 'the panel\'s default button could not be read', { cause: 'TIMEOUT' });
    return press(which);
  };
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
    assert.equal(e.code, 'PICKER_BUTTON');
    assert.deepEqual(e.details.panel, { open: false, cancelled: true });
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'committing', 'failed']);
  assert.equal(readHalt(logDir), null);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: a picker already open in LINE is never touched', () => {
  const { ui, ctx } = setup();
  ui.openPanel('open', ctx.likelyDirs[0]);
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), { code: 'PICKER_ALREADY_OPEN' });
  assert.equal(ui.called('panelPress:cancel'), 0);
  assert.equal(ui.panel.open, true);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: same key, same files is a no-op; changed file content conflicts', () => {
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  send(setup().ctx, { file: paths, key: 'f1', logDir });
  const ui2 = new FakeUI();
  assert.equal(send(makeCtx(ui2), { file: paths, key: 'f1', logDir }).status, 'duplicate');
  assert.equal(ui2.probeCount, 0);
  fs.writeFileSync(paths[0], 'edited');
  assert.throws(() => send(makeCtx(ui2), { file: paths, key: 'f1', logDir }), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('send-files --dry-run stages, opens the folder, selects and checks, then cancels and deletes the folder', () => {
  const { ui, ctx } = setup();
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, dryRun: true });
  assert.equal(out.status, 'dry-run');
  assert.deepEqual(out.files, ['quote.pdf']);
  assert.deepEqual(out.panel, { open: false, cancelled: true });
  assert.deepEqual(out.staged, { folder: STAGE, removed: true });
  assert.deepEqual(ui.doubleClicked, [STAGE]);
  assert.equal(ui.called('panelSelected'), 1);
  assert.equal(ui.called('panelPress:default'), 0);
  assert.equal(ui.called('panelPress:cancel'), 1);
  assert.equal(ui.called('messageArea'), 0);
  assert.deepEqual(ui.sent, []);
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

// ---- after Open: the bubble, and what LINE may say

test('send-files: no file bubble with the name is SEND_UNCONFIRMED: uncertain, halts, keeps a picture; the folder is deleted', () => {
  const { ui, ctx } = setup({ bubbles: false });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_UNCONFIRMED');
    assert.deepEqual(e.details.missing, ['quote.pdf']);
    assert.equal(path.dirname(e.details.picture), logDir);
    assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
    return true;
  });
  assert.deepEqual(ui.sent, [{ chat: 'Keep Memo', files: ['quote.pdf'] }]);
  assert.deepEqual(statuses(logDir, 'f1'), ['started', 'committing', 'uncertain']);
  assert.equal(readHalt(logDir).code, 'SEND_UNCONFIRMED');
  assert.deepEqual(list(ctx.likelyDirs[0]), []);
});

test('send-files: a long name LINE cuts short in the bubble still counts', () => {
  const name = 'quote-for-the-sample-shop-2026-11-15.pdf';
  const { ctx } = setup({ bubbleText: (n) => `${n.slice(0, 22)}…${n.slice(-6)}` });
  const { paths } = files([name]);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.deepEqual(out.confirmed.bubble, [name]);
});

test('send-files: an older bubble with the same name at the bottom of the chat does not hide the new one', () => {
  const old = (text, y) => ({ text, confidence: 0.9, box: { x: 650, y, w: 200, h: 16 } });
  const { ctx } = setup({ ocrLines: [old('quote.pdf', 564), old('Size: 58 B', 584)] });
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.deepEqual(out.confirmed.bubble, ['quote.pdf']);
});

test('send-files: LINE\'s offer to zip a format it does not take is declined; uncertain, halts; the folder is deleted', () => {
  for (const dialogAx of [true, false]) {
    const { ui, ctx } = setup({ fileDialog: 'offer', dialogAx });
    const { paths } = files(['drawing.xyz']);
    const logDir = tempDir('log');
    assert.throws(() => send(ctx, { file: paths, key: 'f1', logDir }), (e) => {
      assert.equal(e.code, 'FILE_UNSUPPORTED');
      assert.equal(e.details.declined, dialogAx ? 'ax' : 'ocr');
      assert.match(e.details.texts.join(' '), /Compress and send/);
      assert.deepEqual(e.details.staged, { folder: STAGE, removed: true });
      return true;
    });
    assert.equal(ui.dialogPressed, 'Cancel');
    assert.deepEqual(ui.bubbled, []);
    assert.equal(ui.windows().length, 1);
    assert.deepEqual(statuses(logDir, 'f1'), ['started', 'committing', 'uncertain']);
    assert.equal(readHalt(logDir).code, 'FILE_UNSUPPORTED');
  }
});

test('send-files: LINE refusing the file (too large) is closed and reported; another new window stays and stops', () => {
  const refuse = setup({ fileDialog: 'refuse' });
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(refuse.ctx, { file: paths, key: 'f1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'FILE_REJECTED');
    assert.equal(e.details.closed, true);
    assert.match(e.details.texts.join(' '), /exceeds the limit/);
    return true;
  });
  assert.equal(refuse.ui.windows().length, 1);

  const other = setup({ fileDialog: 'other' });
  assert.throws(() => send(other.ctx, { file: paths, key: 'f2', logDir: tempDir('log') }), { code: 'UNEXPECTED_DIALOG' });
  assert.equal(other.ui.windows().length, 2);
  assert.deepEqual(list(other.ctx.likelyDirs[0]), []);
});

test('send-files: a new window that is not modal (a tooltip) stops nothing; the bubble decides', () => {
  const { ui, ctx } = setup({ fileDialog: 'tooltip' });
  const { paths } = files(['quote.pdf']);
  assert.equal(send(ctx, { file: paths, key: 'f1', logDir: tempDir('log') }).status, 'sent');
  // With no bubble, its words go with SEND_UNCONFIRMED.
  const quiet = setup({ fileDialog: 'tooltip', bubbles: false });
  assert.throws(() => send(quiet.ctx, { file: paths, key: 'f2', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'SEND_UNCONFIRMED');
    assert.deepEqual(e.details.otherWindow, ['Send file']);
    return true;
  });
  assert.equal(ui.windows().length, 2);
});

test('send-files: the panel\'s .DS_Store goes with the folder; anything else in it is left and named', () => {
  const tidy = setup();
  const dir = path.join(tidy.ctx.likelyDirs[0], STAGE);
  const press = tidy.ui.pressDefault.bind(tidy.ui);
  tidy.ui.pressDefault = () => {
    fs.writeFileSync(path.join(dir, '.DS_Store'), 'panel view settings');
    press();
  };
  const { paths } = files(['quote.pdf']);
  assert.deepEqual(send(tidy.ctx, { file: paths, key: 'f1', logDir: tempDir('log') }).staged, { folder: STAGE, removed: true });
  assert.deepEqual(list(tidy.ctx.likelyDirs[0]), []);

  const foreign = setup();
  const dir2 = path.join(real(foreign.ctx.likelyDirs[0]), STAGE);
  const press2 = foreign.ui.pressDefault.bind(foreign.ui);
  foreign.ui.pressDefault = () => {
    fs.writeFileSync(path.join(dir2, 'not-ours.txt'), 'invented');
    press2();
  };
  const out = send(foreign.ctx, { file: paths, key: 'f1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.equal(out.staged.removed, false);
  assert.deepEqual(out.staged.left, [{ path: dir2, error: 'ENOTEMPTY' }]);
  assert.deepEqual(list(dir2), ['not-ours.txt']);
});
