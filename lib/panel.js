import { LineError } from './errors.js';
import { waitUntil } from './time.js';

// LINE's file panels: the open panel (send-files) and the save panel (read, through
// "Save chat"). Both are sheets served by the sandboxed panel service. The adapter drives them
// through System Events (native/panel.applescript) and clicks rows with the
// mouse; the decisions are here, so CI can test them.
// A panel is never moved to another folder (when it was, the folder menu and the sidebar failed,
// and a call hung). lib/panel-folder.js works out which folder it shows.

const SAVE_BUTTON = /^(save|儲存|保存|存儲)$/i;
// Errors that mean: hands off LINE now (the user is back, the Mac locked, or a permission went).
export const HANDS_OFF = new Set(['ACTIVE', 'LOCKED', 'DISPLAY_ASLEEP', 'NOT_FRONT', 'NOPERM', 'NOSCREEN', 'NOAUTOMATION']);

// The script's output: one record per line, fields split by tabs.
export function parseLines(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.length)
    .map((l) => l.split('\t'));
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parseFrame(fields) {
  const [x, y, w, h] = fields.map(num);
  return [x, y, w, h].every((v) => v !== null) ? { x, y, w, h } : null;
}

// `state` output as an object: { open, kind, folder, expanded, view, rows, ... }.
export function parsePanelState(records) {
  const out = { open: false };
  const fields = [];
  const buttons = [];
  const popups = [];
  let rows = null;
  for (const [tag, ...f] of records) {
    if (tag === 'open') out.open = f[0] === '1';
    else if (tag === 'frame') out.frame = parseFrame(f);
    else if (tag === 'button') buttons.push(f[0] ?? '');
    else if (tag === 'default') out.defaultButton = f[0] ?? '';
    else if (tag === 'cancel') out.cancelButton = f[0] ?? '';
    else if (tag === 'field') fields.push({ id: f[0] ?? '', value: f[1] ?? '' });
    else if (tag === 'disclosure') out.disclosure = f[0] ?? '';
    else if (tag === 'popup') popups.push(f[0] ?? '');
    else if (tag === 'folder') out.folder = f[0] ?? '';
    else if (tag === 'list') out.view = f[0] === '1' ? 'list' : 'other';
    else if (tag === 'row') (rows ??= []).push({ name: f[0] ?? '', selected: f[1] === '1' });
  }
  if (!out.open) return out;
  out.buttons = buttons;
  out.popups = popups;
  const nameField = fields.find((x) => x.id === 'saveAsNameTextField');
  const save = Boolean(nameField) || SAVE_BUTTON.test(out.defaultButton ?? '');
  out.kind = save ? 'save' : 'open';
  if (save) out.name = (nameField ?? fields[0])?.value ?? '';
  out.expanded = out.view === 'list';
  if (rows) out.rows = rows;
  return out;
}

// `where` output: { open, popups: [{ value, frame }], urls: [{ from, value }] }.
export function parseWhere(records) {
  const out = { open: false, popups: [], urls: [] };
  for (const [tag, ...f] of records) {
    if (tag === 'open') out.open = f[0] === '1';
    else if (tag === 'popup') out.popups.push({ value: f[0] ?? '', frame: parseFrame(f.slice(1, 5)) });
    else if (tag === 'url' && f[1]) out.urls.push({ from: f[0] ?? '', value: f[1] });
  }
  return out;
}

// `find` and `scan` output: { open, list, count, at: { NAME: index from 0 }, reads } for the
// names found (`reads`: how many rows were read, when the script says).
export function parseFind(records) {
  const out = { open: true, list: true, count: 0, at: {} };
  for (const [tag, ...f] of records) {
    if (tag === 'open' && f[0] === '0') out.open = false;
    else if (tag === 'list' && f[0] === '0') out.list = false;
    else if (tag === 'count') out.count = num(f[0]) ?? 0;
    else if (tag === 'reads' && num(f[0]) !== null) out.reads = num(f[0]);
    else if (tag === 'at' && num(f[1]) !== null && !(f[0] in out.at)) out.at[f[0]] = num(f[1]) - 1;
  }
  return out;
}

// `selected` output: the selected rows' names.
export function parseSelected(records) {
  return records.filter((r) => r[0] === 'selected').map((r) => r[1] ?? '');
}

// `row` output: { name, frame, view } or { changed } when the list moved under us.
export function parseRowAt(records) {
  const out = {};
  for (const [tag, ...f] of records) {
    if (tag === 'row') Object.assign(out, { name: f[0] ?? '', frame: parseFrame(f.slice(1)) });
    else if (tag === 'view') out.view = parseFrame(f);
    else if (tag === 'changed') out.changed = f[0] ?? '';
    else if (tag === 'open' && f[0] === '0') out.closed = true;
  }
  return out;
}

// Where to click a row: on its name, and only when the row shows below the list's column
// headers (30 points) and above its bottom edge. Null when it is not in view.
export function rowPoint(row, { headerHeight = 30, bottomMargin = 10 } = {}) {
  const f = row?.frame;
  const v = row?.view;
  if (!f || !v || f.w <= 0 || f.h <= 0) return null;
  const y = f.y + f.h / 2;
  if (y < v.y + headerHeight || y > v.y + v.h - bottomMargin) return null;
  return { x: f.x + Math.min(120, f.w / 3), y };
}

function waitFor(ctx, check, timeoutMs = 4000) {
  return waitUntil(check, { timeoutMs, intervalMs: 300, sleep: ctx.sleep, now: ctx.now });
}

// The panel's state once its sheet has settled: a sheet that is still sliding in may not show
// its buttons yet.
export function settledPanelState(ctx, timeoutMs = 4000) {
  const { ui } = ctx;
  return (
    waitFor(
      ctx,
      () => {
        const s = ui.panelState();
        return s.open && s.buttons?.length ? s : null;
      },
      timeoutMs,
    ) ?? ui.panelState()
  );
}

// The panel's own word on where it is (lib/panel-folder.js), or null when System Events could
// not say in time. The user coming back, or a lost permission, still stops everything.
export function readWhere(ctx) {
  try {
    const w = ctx.ui.panelWhere();
    return w?.open ? w : null;
  } catch (e) {
    if (e instanceof LineError && !HANDS_OFF.has(e.code)) return null;
    throw e;
  }
}

// Select exactly these rows (by the names the panel shows): a click on the first, a
// command-click on each other one. `at` gives each name's row (from `find`); without it the
// whole list is read, and each name must be listed exactly once. Every row is checked to
// still show its name before the click, and the helper checks it again right before it clicks.
// Returns the names the panel then shows as selected (the selected rows only: a long list is
// not read again).
export function selectRows(ctx, shown, { at = null } = {}) {
  const { ui } = ctx;
  let index = at;
  if (!index) {
    const listed = ui.panelState({ rows: true }).rows ?? [];
    index = {};
    for (const name of shown) {
      const found = listed.flatMap((r, i) => (r.name === name ? [i] : []));
      if (found.length !== 1) {
        throw new LineError('PICKER_SELECTION_MISMATCH', `the panel lists "${name}" ${found.length} times, not once`, { name, listed: found.length });
      }
      index[name] = found[0];
    }
  }
  shown.forEach((name, n) => {
    if (!(name in index)) throw new LineError('PICKER_SELECTION_MISMATCH', `the panel does not list "${name}"`, { name });
    const point = rowPoint(ui.panelRow(index[name], name));
    if (!point) throw new LineError('PICKER_SELECTION_MISMATCH', `the row "${name}" could not be brought into view`, { name });
    ui.panelClick(point, { mods: n === 0 ? [] : ['cmd'], expect: name });
  });
  ctx.sleep(400);
  return { selected: ui.panelSelected() };
}

export function sameSet(a, b) {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// After any failure: a panel this command opened must not stay open. Presses Cancel (once
// more after a pause if System Events did not answer) and says what happened.
export function cancelPanel(ctx) {
  const { ui } = ctx;
  let why = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (!ui.panelOpen()) return attempt === 1 ? { open: false } : { open: false, cancelled: true };
      ui.panelPress('cancel');
      const closed = waitFor(ctx, () => !ui.panelOpen(), 5000);
      return closed ? { open: false, cancelled: true } : { open: true, cancelled: false };
    } catch (e) {
      why = e instanceof LineError ? e.code : String(e?.message ?? e);
      if (!(e instanceof LineError) || HANDS_OFF.has(e.code) || attempt === 2) break;
      ctx.sleep(1000);
    }
  }
  return { open: true, cancelled: false, why };
}

// Runs fn; if it throws, cancels a panel left open and adds what happened to the error.
// When the user is back (or the Mac locked) nothing is pressed, and the error says so. A
// description of the panel is kept first, unless System Events has just timed out.
export function cancellingPanel(ctx, fn, { describeTo = null } = {}) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof LineError && HANDS_OFF.has(e.code)) {
      e.details = { ...(e.details ?? {}), panel: { cancelled: false, why: e.code } };
      throw e;
    }
    let seen;
    if (describeTo && !(e instanceof LineError && e.code === 'TIMEOUT')) {
      try {
        seen = describeTo();
      } catch {
        // the error itself matters more
      }
    }
    const panel = cancelPanel(ctx);
    if (e instanceof LineError) e.details = { ...(e.details ?? {}), panel, ...(seen ? { panelDump: seen } : {}) };
    throw e;
  }
}
