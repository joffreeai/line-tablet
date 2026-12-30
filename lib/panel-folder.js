import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LineError } from './errors.js';
import { gitExposed } from './logdir.js';
import { readWhere, rowPoint } from './panel.js';
import { waitUntil } from './time.js';

// Which folder a file panel shows, without moving it. LINE's panels open in the folder they
// were last used in, and line-desktop does not steer them (when it did, the folder menu and the
// sidebar failed, and a call hung). The panel names its folder (the folder pop-up's value) and
// may expose a file URL; that is matched against folders on disk. send-files then makes a
// staging folder there (the files under their own names), finds its row and opens it; Save chat
// saves under a unique name and looks for it. Uses the ui adapter and the file system only.

// Folders a panel is likely to show, most likely first. Looked into, never searched.
export function likelyFolders(home = os.homedir()) {
  return [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Library', 'Containers', 'jp.naver.line.mac', 'Data', 'Downloads'),
    home,
  ];
}

// ---- what line-desktop last found each panel showing (a hint; the panel stays there)

const MEMORY = 'panel-folders.json';

function readMemory(ctx) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ctx.stateDir, MEMORY), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

export function rememberedFolder(ctx, kind) {
  const dir = readMemory(ctx)[kind];
  return typeof dir === 'string' ? dir : null;
}

export function rememberFolder(ctx, kind, dir) {
  if (!ctx.stateDir) return;
  try {
    fs.mkdirSync(ctx.stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(ctx.stateDir, MEMORY), JSON.stringify({ ...readMemory(ctx), [kind]: dir }), { mode: 0o600 });
  } catch {
    // a hint only
  }
}

// ---- reading the panel's answer

// A file URL or POSIX path as the panel gave it, as a path; null for anything else.
export function pathFromPanel(value) {
  const v = String(value ?? '').trim();
  let p = null;
  if (v.startsWith('file://')) {
    try {
      p = fileURLToPath(v);
    } catch {
      return null;
    }
  } else if (v.startsWith('/')) {
    p = v;
  }
  return p ? p.replace(/(.)\/+$/, '$1') : null;
}

// The folders the panel's URLs point at: a row's (or its cell's) URL is a file in the folder on
// show; the sheet's may be the folder itself.
export function urlFolders(where) {
  const out = [];
  for (const u of where?.urls ?? []) {
    const p = pathFromPanel(u.value);
    if (!p) continue;
    let dir = path.dirname(p);
    if (u.from !== 'row' && u.from !== 'cell') {
      try {
        if (fs.statSync(p).isDirectory()) dir = p;
      } catch {
        continue;
      }
    }
    if (!out.includes(dir)) out.push(dir);
  }
  return out;
}

// The names the panel shows for its folder: its pop-ups' values, the top one first.
export function shownNames(where) {
  const popups = [...(where?.popups ?? [])].sort((a, b) => (a.frame?.y ?? 0) - (b.frame?.y ?? 0));
  return [...new Set(popups.map((p) => String(p.value ?? '').trim()).filter(Boolean))];
}

// ---- candidate folders

const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

// A real, existing folder, or null. Copies are never put anywhere in ~/Library (app data: the
// LINE container's Downloads is only looked into).
function usable(dir, { home, forWriting }) {
  if (!dir) return null;
  const off = (p) => forWriting && inside(p, path.join(home, 'Library'));
  if (off(dir)) return null;
  try {
    const real = fs.realpathSync(dir);
    if (off(real) || !fs.statSync(real).isDirectory()) return null;
    return real;
  } catch {
    return null;
  }
}

// Up to `max` parents of dir, nearest first, all strictly inside home (never home itself:
// its Desktop, Documents and Downloads are only looked into, never walked).
export function parentsBelow(dir, home, max = 32) {
  const out = [];
  let d = path.dirname(dir);
  while (out.length < max && d !== path.dirname(d) && inside(d, home) && d !== home) {
    out.push(d);
    d = path.dirname(d);
  }
  return out;
}

const SKIP = new Set(['node_modules', 'Library']);

// Visible folders named one of `names` under root, at most `depth` levels down and `cap`
// folders read; root itself counts too.
export function namedBelow(root, names, { depth = 2, cap = 200 } = {}) {
  const out = [];
  if (names.includes(path.basename(root))) out.push(root);
  const queue = [[root, 0]];
  let read = 0;
  while (queue.length && read < cap) {
    const [dir, d] = queue.shift();
    read += 1;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || SKIP.has(e.name) || !(e.isDirectory() || e.isSymbolicLink())) continue;
      const p = path.join(dir, e.name);
      if (names.includes(e.name)) out.push(p);
      if (d + 1 < depth && e.isDirectory()) queue.push([p, d + 1]);
    }
  }
  return out;
}

// Where the panel may be. `base` is the short list (a folder from the panel's URL, the folder
// line-desktop last found this panel in, the caller's folders, the likely folders); with a
// folder name from the panel, folders with that name near the caller's folders join (the
// panel was often last used for the same job): their parents up to home, and folders two
// levels below the nearest three parents. `matches` are those whose name the panel shows; a
// folder from a URL that agrees with that name wins outright.
export function placePanel(ctx, where, { kind, near = [], likely = likelyFolders(), home = os.homedir(), forWriting = false }) {
  const shown = shownNames(where);
  const list = [];
  const add = (dir, why) => {
    const real = usable(dir, { home, forWriting });
    if (real && !list.some((c) => c.dir === real)) list.push({ dir: real, why });
  };
  for (const d of urlFolders(where)) add(d, 'url');
  add(rememberedFolder(ctx, kind), 'last');
  for (const d of near) add(d, 'near');
  for (const d of likely) add(d, 'likely');
  const baseCount = list.length;
  if (shown.length) {
    for (const d of near) {
      const parents = parentsBelow(d, home);
      for (const p of parents) if (shown.includes(path.basename(p))) add(p, 'nearby');
      for (const p of parents.slice(0, 3)) for (const f of namedBelow(p, shown)) add(f, 'nearby');
    }
  }
  const names = list.length ? ctx.ui.displayNames(list.map((c) => c.dir)) : [];
  const named = list.map((c, i) => ({ ...c, name: names[i] || path.basename(c.dir) }));
  const exact = named.find((c) => c.why === 'url' && (!shown.length || shown.includes(c.name)));
  const matches = exact ? [exact] : named.filter((c) => shown.includes(c.name));
  return { shown, matches, base: named.slice(0, baseCount), considered: named.map((c) => c.dir) };
}

// ---- send-files: a staging folder in the open panel's folder

// The staging folder's name. "_" sorts before letters and digits (the Finder's order, which the
// panel uses), so a list sorted by name shows the folder at one end, as a sort by date does.
export const STAGING_PREFIX = '_line-desktop-send-';

export function stagingName(token) {
  return `${STAGING_PREFIX}${token}`;
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function copyFailed(parent, e) {
  return new LineError('PANEL_FOLDER_UNKNOWN', `the files could not be staged in the folder the picker shows: ${e.message}`, {
    folder: parent,
    reason: 'copy-failed',
  });
}

// Folders of our own with the files to send. Each is made here under a new name (never an
// existing folder) and holds a .gitignore first (a git repo around it ignores all of it, so an
// automatic backup never commits a copy), then a copy of each file under the file's own name,
// checked against the original. remove() deletes only what was made here, and the .DS_Store
// the panel may leave, then the folder.
export class Staging {
  constructor({ token = () => randomBytes(4).toString('hex') } = {}) {
    this.token = token;
    this.sets = [];
  }

  // A staging folder in `parent` with every file in it: { parent, dir, name, copies }. On any
  // failure what was made goes again.
  stage(parent, files) {
    for (let attempt = 1; ; attempt++) {
      const name = stagingName(this.token());
      const dir = path.join(parent, name);
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (e) {
        if (e.code === 'EEXIST' && attempt < 3) continue;
        throw copyFailed(parent, e);
      }
      const set = { parent, dir, name, made: [], copies: [] };
      this.sets.push(set);
      try {
        const ignore = path.join(dir, '.gitignore');
        fs.writeFileSync(ignore, '*\n', { flag: 'wx', mode: 0o600 });
        set.made.push(ignore);
        for (const f of files) {
          const to = path.join(dir, f.name);
          fs.copyFileSync(f.path, to, fs.constants.COPYFILE_EXCL);
          set.made.push(to);
          set.copies.push({ path: to, name: f.name });
          if (sha256(to) !== f.sha256) throw new Error('the copy does not match the file');
        }
        // The newest entry in its folder: a list sorted by date shows it at one end.
        const now = new Date();
        fs.utimesSync(dir, now, now);
        return set;
      } catch (e) {
        this.remove([set]);
        throw copyFailed(parent, e);
      }
    }
  }

  // Delete these staging folders (all by default): { removed: [folders], left: [{ path, error }] }.
  // A folder that holds anything else is left, and named.
  remove(list = [...this.sets]) {
    const out = { removed: [], left: [] };
    for (const s of list) {
      const stuck = [];
      for (const p of [...s.made, path.join(s.dir, '.DS_Store')]) {
        try {
          fs.rmSync(p, { force: true });
        } catch (e) {
          stuck.push({ path: p, error: e.code ?? String(e.message) });
        }
      }
      try {
        fs.rmdirSync(s.dir);
      } catch (e) {
        if (e.code !== 'ENOENT') {
          out.left.push(...stuck, { path: s.dir, error: e.code ?? String(e.message) });
          continue;
        }
      }
      out.removed.push(s.dir);
      this.sets = this.sets.filter((x) => x !== s);
    }
    return out;
  }
}

function unknown(message, details) {
  return new LineError('PANEL_FOLDER_UNKNOWN', message, details);
}

function sameDir(a, b) {
  const real = (p) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  return real(a) === real(b);
}

// Where one of these rows (by name) is in the picker's list: `find` (the list's two ends, then a
// halving search by name: a few rows read, never the whole list), again while the panel catches
// up with a new folder. If that never places it (a list sorted by kind, say), the list is read in
// parts of `chunk` rows until one holds it, for at most `scanMs`. Returns { name, at, lookup }
// (`at` null when not found); `lookup` says how long it took and how many rows were read.
export function findStagedRow(ctx, names, { timeoutMs = 8000, scanMs = 15_000, chunk = 40 } = {}) {
  const { ui } = ctx;
  const start = ctx.now();
  const lookup = { via: 'find', polls: 0, reads: 0, rows: 0 };
  const result = (name, at) => ({ name, at, lookup: { ...lookup, ms: Math.round((ctx.now() - start) * 1000) } });
  let last = null;
  waitUntil(
    () => {
      last = ui.panelFind(names);
      lookup.polls += 1;
      lookup.reads += last.reads ?? 0;
      lookup.rows = last.count;
      return !last.open || !last.list || names.some((n) => n in last.at);
    },
    { timeoutMs, intervalMs: 700, sleep: ctx.sleep, now: ctx.now },
  );
  const hit = names.find((n) => n in (last?.at ?? {}));
  if (hit) return result(hit, last.at[hit]);
  if (!last?.open || !last.list) return result(null, null);
  lookup.via = 'scan';
  const end = ctx.now() + scanMs / 1000;
  for (let a = 0; a < lookup.rows && ctx.now() < end; a += chunk) {
    const part = ui.panelScan(a, Math.min(lookup.rows, a + chunk) - 1, names);
    lookup.reads += part.reads ?? 0;
    const found = names.find((n) => n in part.at);
    if (found) return result(found, part.at[found]);
  }
  return result(null, null);
}

// Stage the files in a folder of their own inside the folder the open panel shows, and find
// that folder's row: find the folders with the name the panel shows, make a staging folder in
// each (several only when names cannot tell them apart; at most three), and look for their rows
// (findStagedRow). The one the panel lists is in the folder it shows; the others go at once.
// Returns { folder, via, set, shown, at, lookup }: the folder shown, the staging folder (its
// files under their own names), its name as the panel shows it, and its row (from 0).
export function stageInPicker(ctx, where, files, staging, { near = [], likely, home = os.homedir(), ...find } = {}) {
  const { ui } = ctx;
  if (!where) throw unknown('the picker did not say which folder it shows (System Events did not answer in time)', {});
  const placed = placePanel(ctx, where, { kind: 'open', near, likely, home, forWriting: true });
  const info = { shown: placed.shown, considered: placed.considered };
  if (!placed.matches.length) {
    throw unknown(placed.shown.length ? `the picker shows "${placed.shown[0]}", which is none of the folders looked at` : 'the picker shows no folder name', info);
  }
  if (placed.matches.length > 3) throw unknown(`several folders are named "${placed.shown[0]}"; the picker's list cannot tell them apart`, info);

  const tries = [];
  let failure = null;
  for (const target of placed.matches) {
    try {
      const set = staging.stage(target.dir, files);
      tries.push({ target, set, shown: ui.displayNames([set.dir])[0] || set.name });
    } catch (e) {
      if (!(e instanceof LineError)) throw e;
      failure = e;
    }
  }
  if (!tries.length) throw failure;

  const row = findStagedRow(ctx, tries.map((t) => t.shown), find);
  const hit = row.at === null ? null : tries.find((t) => t.shown === row.name);
  if (!hit) {
    throw unknown('the picker did not list the staging folder made in the folder it seems to show', {
      ...info,
      staged: tries.map((t) => t.target.dir),
      lookup: row.lookup,
    });
  }
  staging.remove(tries.filter((t) => t !== hit).map((t) => t.set));
  rememberFolder(ctx, 'open', hit.target.dir);
  return { folder: hit.target.dir, via: hit.target.why, set: hit.set, shown: hit.shown, at: row.at, lookup: row.lookup };
}

// Open the staging folder in the picker: a double click on its row, posted only while the row
// under the pointer shows the folder's name (the helper checks right before it clicks), so a
// list that moved cannot make it open someone else's file. Then wait until the panel shows that
// folder and lists exactly the staged files. Never a second double click: one that landed late
// could open a file. Returns { names, at }: the files as the panel lists them, and their rows.
export function openStagingFolder(ctx, placed, { timeoutMs = 6000 } = {}) {
  const { ui } = ctx;
  const point = rowPoint(ui.panelRow(placed.at, placed.shown));
  if (!point) throw new LineError('PICKER_FOLDER_NOT_OPENED', 'the staging folder\'s row could not be brought into view');
  ui.panelClick(point, { count: 2, expect: placed.shown });
  const names = ui.displayNames(placed.set.copies.map((c) => c.path));
  // The folder's own dot files (.gitignore, a .DS_Store) are listed only by a panel that shows
  // hidden files; the folder name on show is what tells this folder from the one around it.
  const hidden = () => fs.readdirSync(placed.set.dir).filter((e) => e.startsWith('.')).length;
  let listed = null;
  const inside = waitUntil(
    () => {
      listed = ui.panelFind(names);
      const fits = listed.count >= names.length && listed.count <= names.length + hidden();
      return listed.open && fits && names.every((n) => n in listed.at) ? listed : null;
    },
    { timeoutMs, intervalMs: 500, sleep: ctx.sleep, now: ctx.now },
  );
  if (!inside) {
    throw new LineError('PICKER_FOLDER_NOT_OPENED', 'the picker did not open the staging folder', { listed: listed?.count ?? null, staged: names.length });
  }
  const where = readWhere(ctx);
  const shown = shownNames(where);
  if (!shown.includes(placed.shown) || urlFolders(where).some((d) => !sameDir(d, placed.set.dir))) {
    throw new LineError('PICKER_FOLDER_NOT_OPENED', 'the picker does not show the staging folder', { shown });
  }
  return { names, at: inside.at };
}

// ---- Save chat: an export saved wherever the save panel shows

// Where to look for the export: the folders with the name the panel shows, then the short list.
export function exportSearchList(placed) {
  const out = [];
  for (const c of [...placed.matches, ...placed.base]) if (!out.includes(c.dir)) out.push(c.dir);
  return out;
}

// Folders a git repo would pick up a new file in (an automatic backup
// commits on its own): chat text must not land there, even for a moment.
export function trackedFolders(ctx, dirs) {
  return dirs.filter((d) => gitExposed(d, { git: ctx.git }));
}

// The export, once it is there and its size holds still between two looks: `name` (or
// `name.txt`) in the first folder that has it. Null when the time runs out.
export function waitForExport(ctx, dirs, name, { timeoutMs = 15_000 } = {}) {
  const variants = [name, `${name}.txt`];
  let last = null;
  const found = waitUntil(
    () => {
      for (const dir of dirs) {
        for (const n of variants) {
          const file = path.join(dir, n);
          let size;
          try {
            size = fs.statSync(file).size;
          } catch {
            continue;
          }
          const done = size > 0 && last?.file === file && last.size === size;
          last = { file, size };
          return done ? { file, dir } : null;
        }
      }
      return null;
    },
    { timeoutMs, intervalMs: 500, sleep: ctx.sleep, now: ctx.now },
  );
  return found ?? null;
}
