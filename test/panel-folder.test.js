import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  STAGING_PREFIX,
  Staging,
  exportSearchList,
  findStagedRow,
  likelyFolders,
  namedBelow,
  parentsBelow,
  pathFromPanel,
  placePanel,
  rememberFolder,
  rememberedFolder,
  shownNames,
  stagingName,
  trackedFolders,
  urlFolders,
  waitForExport,
} from '../lib/panel-folder.js';
import { FakeUI, makeCtx, tempDir } from './helpers/fake-ui.js';
import { assertRights } from './helpers/rights.js';

// Finding the folder a file panel shows without moving it, staging the files in a folder of
// their own there, and finding an export saved there. Folders and files are invented.

const real = (d) => fs.realpathSync(d);
const skip = process.platform === 'win32' && 'a Mac\'s own paths';
const where = (value, urls = []) => ({ open: true, popups: value === null ? [] : [{ value, frame: { x: 0, y: 100, w: 200, h: 24 } }], urls });
const sha = (s) => createHash('sha256').update(s).digest('hex');

function tree(spec) {
  const root = real(tempDir('tree'));
  for (const p of spec) {
    const full = path.join(root, p);
    if (p.endsWith('/')) fs.mkdirSync(full, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'invented');
    }
  }
  return root;
}

test('likelyFolders: Downloads, Desktop, Documents, LINE\'s own Downloads, then home', { skip }, () => {
  assert.deepEqual(likelyFolders('/Users/sample'), [
    '/Users/sample/Downloads',
    '/Users/sample/Desktop',
    '/Users/sample/Documents',
    '/Users/sample/Library/Containers/jp.naver.line.mac/Data/Downloads',
    '/Users/sample',
  ]);
});

test('pathFromPanel, urlFolders, shownNames: what the panel says, as paths and names', { skip }, () => {
  assert.equal(pathFromPanel('file:///Users/sample/Sample%20Folder/a.pdf'), '/Users/sample/Sample Folder/a.pdf');
  assert.equal(pathFromPanel('/Users/sample/Downloads/'), '/Users/sample/Downloads');
  assert.equal(pathFromPanel('/'), '/');
  assert.equal(pathFromPanel('Macintosh HD:Users:sample'), null);
  assert.equal(pathFromPanel(''), null);
  const dir = tree(['work/a.pdf']);
  assert.deepEqual(
    urlFolders({ urls: [{ from: 'row', value: pathToFileURL(path.join(dir, 'work', 'a.pdf')).href }, { from: 'sheet', value: path.join(dir, 'work') }] }),
    [path.join(dir, 'work')],
  );
  assert.deepEqual(urlFolders({ urls: [{ from: 'sheet', value: '/no/such/folder' }] }), []);
  const popups = [
    { value: 'Plain Text', frame: { y: 700 } },
    { value: 'Downloads', frame: { y: 430 } },
    { value: ' ', frame: { y: 10 } },
  ];
  assert.deepEqual(shownNames({ popups }), ['Downloads', 'Plain Text']);
  assert.deepEqual(shownNames(null), []);
});

test('parentsBelow and namedBelow: a few parents inside home, and folders with a name two levels down', () => {
  const home = tree(['job/inquiry/send/', 'job/_private/dev/test/', 'job/node_modules/send/', 'job/.hidden/send/', 'job/a/b/c/send/']);
  assert.deepEqual(parentsBelow(path.join(home, 'job/_private/dev/test'), home), [
    path.join(home, 'job/_private/dev'),
    path.join(home, 'job/_private'),
    path.join(home, 'job'),
  ]);
  assert.deepEqual(parentsBelow(path.join(home, 'job/_private/dev/test'), home, 2), [path.join(home, 'job/_private/dev'), path.join(home, 'job/_private')]);
  assert.deepEqual(parentsBelow(path.join(home, 'job'), home), []);
  assert.deepEqual(parentsBelow('/elsewhere/x/y', home), []);
  // Hidden folders, node_modules and deeper folders are not looked into.
  assert.deepEqual(namedBelow(path.join(home, 'job'), ['send']), [path.join(home, 'job/inquiry/send')]);
  assert.deepEqual(namedBelow(path.join(home, 'job/inquiry/send'), ['send']), [path.join(home, 'job/inquiry/send')]);
});

test('placePanel: the short list in order, each once; folders named as shown near the caller join', () => {
  const home = tree(['Downloads/', 'Desktop/', 'job/inquiry/send/x.png', 'job/_private/log/']);
  const ui = new FakeUI();
  const ctx = makeCtx(ui, { home });
  const near = [path.join(home, 'job/_private/log')];
  const likely = [path.join(home, 'Downloads'), path.join(home, 'Desktop'), path.join(home, 'missing'), path.join(home, 'Downloads')];
  const none = placePanel(ctx, where(null), { kind: 'save', near, likely, home });
  assert.deepEqual(none.shown, []);
  assert.deepEqual(none.matches, []);
  assert.deepEqual(none.considered, [near[0], likely[0], likely[1]]);
  assert.deepEqual(exportSearchList(none), [near[0], likely[0], likely[1]]);

  const byName = placePanel(ctx, where('send'), { kind: 'save', near, likely, home });
  assert.deepEqual(byName.matches.map((m) => [m.dir, m.why]), [[path.join(home, 'job/inquiry/send'), 'nearby']]);
  assert.deepEqual(exportSearchList(byName), [path.join(home, 'job/inquiry/send'), near[0], likely[0], likely[1]]);

  const likelyName = placePanel(ctx, where('Desktop'), { kind: 'save', near, likely, home });
  assert.deepEqual(likelyName.matches.map((m) => m.why), ['likely']);

  // A parent of the caller's folder, however far up (below home), counts by its name.
  const deep = path.join(home, 'job/a/b/c/d/log');
  fs.mkdirSync(deep, { recursive: true });
  const parent = placePanel(ctx, where('job'), { kind: 'save', near: [deep], likely, home });
  assert.deepEqual(parent.matches.map((m) => [m.dir, m.why]), [[path.join(home, 'job'), 'nearby']]);
});

test('placePanel: a folder from a URL wins when its name agrees with the pop-up; copies never go into ~/Library', () => {
  const home = tree(['Downloads/a.pdf', 'Other/b.pdf', 'Library/Containers/app/Data/Downloads/']);
  const ctx = makeCtx(new FakeUI(), { home });
  const url = (p) => [{ from: 'row', value: pathToFileURL(path.join(home, p)).href }];
  const likely = likelyFolders(home).map((d) => d.replace('jp.naver.line.mac', 'app'));
  const agrees = placePanel(ctx, where('Other', url('Other/b.pdf')), { kind: 'open', likely, home });
  assert.deepEqual(agrees.matches.map((m) => [m.dir, m.why]), [[path.join(home, 'Other'), 'url']]);
  // A URL that disagrees with the pop-up is not trusted: the name decides.
  const disagrees = placePanel(ctx, where('Downloads', url('Other/b.pdf')), { kind: 'open', likely, home, forWriting: true });
  assert.deepEqual(disagrees.matches.map((m) => [m.dir, m.why]), [[path.join(home, 'Downloads'), 'likely']]);
  // No pop-up at all: the URL alone.
  assert.deepEqual(placePanel(ctx, where(null, url('Other/b.pdf')), { kind: 'open', likely, home }).matches.map((m) => m.why), ['url']);
  // Two "Downloads": LINE's container is looked into for an export, never written to.
  const read = placePanel(ctx, where('Downloads'), { kind: 'save', likely, home });
  assert.equal(read.matches.length, 2);
  const write = placePanel(ctx, where('Downloads'), { kind: 'open', likely, home, forWriting: true });
  assert.deepEqual(write.matches.map((m) => m.dir), [path.join(home, 'Downloads')]);
});

test('rememberFolder: the last folder each panel was found in is kept per kind, and leads next time', () => {
  const home = tree(['Downloads/', 'Somewhere/']);
  const ctx = makeCtx(new FakeUI(), { home });
  assert.equal(rememberedFolder(ctx, 'open'), null);
  rememberFolder(ctx, 'open', path.join(home, 'Somewhere'));
  rememberFolder(ctx, 'save', path.join(home, 'Downloads'));
  assert.equal(rememberedFolder(ctx, 'open'), path.join(home, 'Somewhere'));
  const placed = placePanel(ctx, where('Somewhere'), { kind: 'open', likely: [path.join(home, 'Downloads')], home });
  assert.deepEqual(placed.matches.map((m) => [m.dir, m.why]), [[path.join(home, 'Somewhere'), 'last']]);
  fs.writeFileSync(path.join(ctx.stateDir, 'panel-folders.json'), 'not json');
  assert.equal(rememberedFolder(ctx, 'open'), null);
});

test('Staging: a new folder with a .gitignore and each file under its own name, checked; never over another folder', () => {
  const src = tree(['quote.pdf', 'card.png']);
  const dir = real(tempDir('stage'));
  fs.mkdirSync(path.join(dir, stagingName('aaaaaaaa')));
  fs.writeFileSync(path.join(dir, stagingName('aaaaaaaa'), 'quote.pdf'), 'someone else\'s');
  const files = ['quote.pdf', 'card.png'].map((name) => ({ name, path: path.join(src, name), sha256: sha('invented') }));
  const tokens = ['aaaaaaaa', 'bbbbbbbb'];
  const staging = new Staging({ token: () => tokens.shift() });
  const set = staging.stage(dir, files);
  assert.equal(set.name, '_line-desktop-send-bbbbbbbb');
  assert.ok(set.name.startsWith(STAGING_PREFIX));
  assert.equal(set.dir, path.join(dir, set.name));
  assert.deepEqual(set.copies.map((c) => c.name), ['quote.pdf', 'card.png']);
  assert.deepEqual(fs.readdirSync(set.dir).sort(), ['.gitignore', 'card.png', 'quote.pdf']);
  assert.equal(fs.readFileSync(path.join(set.dir, '.gitignore'), 'utf8'), '*\n');
  assertRights(set.dir, 0o700);
  assert.deepEqual(staging.remove(), { removed: [set.dir], left: [] });
  assert.deepEqual(fs.readdirSync(dir), [stagingName('aaaaaaaa')]);
  assert.deepEqual(fs.readdirSync(path.join(dir, stagingName('aaaaaaaa'))), ['quote.pdf']);
  assert.deepEqual(staging.sets, []);

  // A copy that does not match the file is removed again, with its folder.
  const bad = new Staging({ token: () => 'cccccccc' });
  assert.throws(() => bad.stage(dir, [files[0], { ...files[1], sha256: sha('something else') }]), (e) => {
    assert.equal(e.code, 'PANEL_FOLDER_UNKNOWN');
    assert.equal(e.details.reason, 'copy-failed');
    return true;
  });
  assert.deepEqual(fs.readdirSync(dir), [stagingName('aaaaaaaa')]);
  assert.deepEqual(bad.sets, []);
  // Three names taken in a row: it gives up.
  const stuck = new Staging({ token: () => 'aaaaaaaa' });
  assert.throws(() => stuck.stage(dir, files), { code: 'PANEL_FOLDER_UNKNOWN' });
});

test('Staging.remove: the panel\'s .DS_Store goes too; a folder with anything else in it is left and named', () => {
  const src = tree(['quote.pdf']);
  const dir = real(tempDir('stage'));
  const files = [{ name: 'quote.pdf', path: path.join(src, 'quote.pdf'), sha256: sha('invented') }];
  const staging = new Staging({ token: () => 'dddddddd' });
  const set = staging.stage(dir, files);
  fs.writeFileSync(path.join(set.dir, '.DS_Store'), 'view settings');
  fs.writeFileSync(path.join(set.dir, 'other.txt'), 'not ours');
  const r = staging.remove();
  assert.deepEqual(r, { removed: [], left: [{ path: set.dir, error: 'ENOTEMPTY' }] });
  assert.deepEqual(fs.readdirSync(set.dir), ['other.txt']);
  assert.equal(staging.sets.length, 1);
  fs.rmSync(path.join(set.dir, 'other.txt'));
  assert.deepEqual(staging.remove(), { removed: [set.dir], left: [] });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('findStagedRow: find first, polled while the panel catches up; a list it cannot search is read in parts, within a time limit', () => {
  const dir = real(tempDir('picker'));
  for (let i = 1; i <= 30; i++) fs.writeFileSync(path.join(dir, `A${String(i).padStart(2, '0')}.txt`), 'invented');
  for (let i = 1; i <= 30; i++) fs.writeFileSync(path.join(dir, `b${String(i).padStart(2, '0')}.txt`), 'invented');
  fs.mkdirSync(path.join(dir, stagingName('eeeeeeee')));
  const name = stagingName('eeeeeeee');

  const easy = new FakeUI();
  easy.openPanel('open', dir);
  const found = findStagedRow(makeCtx(easy), [name]);
  assert.deepEqual([found.name, found.at, found.lookup.via, found.lookup.polls, found.lookup.rows], [name, 30, 'find', 1, 61]);
  assert.equal(typeof found.lookup.ms, 'number');

  const hard = new FakeUI({ findReach: 4 });
  hard.openPanel('open', dir);
  const scanned = findStagedRow(makeCtx(hard), [name], { timeoutMs: 1400, chunk: 25 });
  assert.deepEqual([scanned.at, scanned.lookup.via], [30, 'scan']);
  assert.deepEqual(hard.scans, [[0, 24], [25, 49]]);
  assert.equal(scanned.lookup.reads, 3 * 16 + 50);

  // Not listed at all: every part is read once, then null.
  const none = new FakeUI();
  none.openPanel('open', dir);
  const missing = findStagedRow(makeCtx(none), ['_line-desktop-send-ffffffff'], { timeoutMs: 700, chunk: 25 });
  assert.equal(missing.at, null);
  assert.deepEqual(none.scans, [[0, 24], [25, 49], [50, 60]]);
  // The time limit stops a long read early.
  const slow = new FakeUI();
  slow.openPanel('open', dir);
  const ctx = makeCtx(slow);
  const scan = slow.panelScan.bind(slow);
  slow.panelScan = (...a) => {
    ctx.sleep(6000);
    return scan(...a);
  };
  assert.equal(findStagedRow(ctx, ['_line-desktop-send-ffffffff'], { timeoutMs: 0, chunk: 10, scanMs: 15_000 }).at, null);
  assert.equal(slow.scans.length, 3);
  // A closed panel ends the search at once.
  const closed = new FakeUI();
  assert.equal(findStagedRow(makeCtx(closed), [name]).at, null);
  assert.equal(closed.called('panelScan'), 0);
});

test('trackedFolders: only folders where git would pick up a new file', () => {
  const a = real(tempDir('a'));
  const b = real(tempDir('b'));
  const git = (args) => (args[2] === 'rev-parse' ? { status: args[1] === a ? 0 : 128, stdout: `${a}\n` } : { status: 1, stdout: '' });
  assert.deepEqual(trackedFolders({ git }, [a, b]), [a]);
  const ignored = (args) => (args[2] === 'rev-parse' ? { status: 0, stdout: `${a}\n` } : { status: 0, stdout: '' });
  assert.deepEqual(trackedFolders({ git: ignored }, [a, b]), []);
});

test('waitForExport: the export (or name.txt) in the first folder that has it, once its size holds still', () => {
  const a = real(tempDir('a'));
  const b = real(tempDir('b'));
  const ctx = makeCtx(new FakeUI());
  assert.equal(waitForExport(ctx, [a, b], 'x.txt', { timeoutMs: 2000 }), null);
  fs.writeFileSync(path.join(b, 'x.txt.txt'), 'invented export');
  assert.deepEqual(waitForExport(ctx, [a, b], 'x.txt'), { file: path.join(b, 'x.txt.txt'), dir: b });
  fs.writeFileSync(path.join(a, 'y.txt'), '');
  assert.equal(waitForExport(ctx, [a], 'y.txt', { timeoutMs: 2000 }), null);
});
