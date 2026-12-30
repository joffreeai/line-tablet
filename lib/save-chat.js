import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyWindows, dialogError } from './chat.js';
import { LineError } from './errors.js';
import { centre } from './geometry.js';
import { stampedName } from './logdir.js';
import { displayAt, looksGarbled, menuColumn, menuRegion, popupNear, refuseMenuButton, rereadBox } from './menu.js';
import { cleanLabel, newLines, ocrKey, pickSaveItem } from './ocr.js';
import { cancelPanel, cancellingPanel, readWhere, settledPanelState } from './panel.js';
import { exportSearchList, likelyFolders, placePanel, rememberFolder, trackedFolders, waitForExport } from './panel-folder.js';
import { waitUntil } from './time.js';
import { FRIEND_POPUP_TITLES, INPUT_CLICK_ROLES, MENU_BUTTON_ROLES, MENU_ITEM_ROLES, TEXT } from './ui-map.js';

// Reading a chat through LINE's own "Save chat": open the chat's menu, choose the save item,
// save the file under a unique name in whatever folder the save panel shows (it is never moved:
// an attempt to steer it failed), find the file and move it into the caller's log dir.
// Anything unexpected cancels the panel (and closes the menu) and stops. Uses the ui adapter only.

// The export's name: unique, and without the chat in it.
export function exportName(date = new Date()) {
  return stampedName('line-desktop-export', 'txt', date);
}

function listing(dir) {
  try {
    const out = new Map();
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      try {
        const st = fs.statSync(path.join(dir, e.name));
        out.set(e.name, `${st.mtimeMs}:${st.size}`);
      } catch {
        // gone again
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function snapshotDirs(dirs) {
  return new Map(dirs.map((d) => [d, listing(d)]));
}

// Files that are new or changed since the snapshot.
export function changedFiles(snapshot, dir) {
  const before = snapshot.get(dir) ?? new Map();
  const now = listing(dir);
  if (!now) return [];
  return [...now].filter(([name, sig]) => before.get(name) !== sig).map(([name]) => name);
}

function realOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

// New text files outside the log dir that look like this export: the name we gave, or a
// name with "LINE" or the chat title in it.
export function strayExports(snapshot, { name, title, logDir }) {
  const titleKey = title ? ocrKey(title) : '';
  const log = realOr(logDir);
  const out = [];
  for (const dir of snapshot.keys()) {
    if (realOr(dir) === log) continue;
    for (const file of changedFiles(snapshot, dir)) {
      const looks =
        file === name || file === `${name}.txt` || (/\.txt$/i.test(file) && (/line/i.test(file) || (titleKey && ocrKey(file).includes(titleKey))));
      if (looks) out.push(path.join(dir, file));
    }
  }
  return out;
}

// Move an export into the log dir, under `name` (if free) or a stamped name: never a name
// with the chat in it. The file is made private (0600).
export function moveIntoLogDir(file, logDir, { name = null } = {}) {
  let to = name ? path.join(logDir, name) : null;
  if (!to || fs.existsSync(to)) to = path.join(logDir, stampedName('chat-moved', path.extname(file).slice(1) || 'txt'));
  try {
    fs.renameSync(file, to);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(file, to);
    fs.rmSync(file);
  }
  fs.chmodSync(to, 0o600);
  return { from: file, to };
}

function rescue(snapshot, opts) {
  return strayExports(snapshot, opts).map((f) => moveIntoLogDir(f, opts.logDir));
}

// The export as text: UTF-8 (with or without a byte-order mark) or UTF-16.
export function readExport(file) {
  const buf = fs.readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  const s = buf.toString('utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

// Open the chat's menu and return its items. A native menu is read and pressed by AX.
// Otherwise (LINE 26.5, a Qt menu) it is read from the display around the button: it has
// opened to the right, past the edge of LINE's window, and a read of the window alone saw one
// letter per item. The items are the lines that were not there before the click and line up as
// a menu. Garbled text is read again, closer and larger; still garbled, or nothing like a menu,
// and it stops before any guess. With `logDir`, a picture of what was read is kept there.
export function openChatMenu(ctx, { logDir = null } = {}) {
  const { ui } = ctx;
  const button = ui.chatMenuButton();
  if (!button) throw new LineError('CHAT_MENU_NOT_FOUND', 'the chat menu button was not found in the chat header');
  const refused = refuseMenuButton(button);
  if (refused) throw new LineError('CHAT_MENU_NOT_FOUND', refused, { point: button.point, band: button.band ?? null, via: button.via });
  const area = displayAt(ui.displays(), button.point) ?? ui.mainFrame();
  const region = menuRegion(button.point, area);
  const windowsBefore = ui.windows();
  const before = ui.ocrRect(region);
  const r = ui.clickAt(button.point, { roles: MENU_BUTTON_ROLES });
  if (!r.clicked) {
    throw new LineError('CHAT_MENU_NOT_FOUND', 'the chat menu button is not where it was expected', { via: button.via, hit: r.hit?.role ?? null });
  }
  ctx.sleep(700);
  const native = waitUntil(() => ui.appMenus().find((m) => m.items.length) ?? null, {
    timeoutMs: 600,
    intervalMs: 300,
    sleep: ctx.sleep,
    now: ctx.now,
  });
  if (native) {
    const items = native.items.map((it) => ({ text: it.title ?? '', menu: native.index, item: it.index }));
    const press = (it) => {
      try {
        ui.pressAppMenuItem(it.menu, it.item, it.text);
      } catch (e) {
        if (e instanceof LineError && e.code === 'NO_MENU_ITEM') throw new LineError('SAVE_ITEM_NOT_FOUND', 'the menu changed before its save item was pressed');
        throw e;
      }
    };
    const close = () => closeMenu(ctx, () => !ui.appMenus().some((m) => m.items.length));
    return { via: 'ax', button: button.via, items, close, press };
  }

  const popup = popupNear(ui.windows(), windowsBefore, button.point);
  const lines = popup ? ui.ocrRect(popup.frame, { scale: 2 }) : newLines(before, ui.ocrRect(region));
  let column = menuColumn(lines, button.point);
  let reread = false;
  if (column && looksGarbled(column.items)) {
    reread = true;
    const again = menuColumn(ui.ocrRect(rereadBox(column.box, area), { scale: 3 }), button.point);
    column = again && !looksGarbled(again.items) ? again : { ...column, garbled: true };
  }
  const words = (column?.items ?? []).map((i) => cleanLabel(i.text)).filter((t) => t.length >= 3);
  // Gone when none of the menu's words is on screen any more (unknown without such words).
  const gone = () => (words.length ? !ui.ocrRect(column.box).some((l) => words.includes(cleanLabel(l.text))) : null);
  const close = () => closeMenu(ctx, gone);
  if (!column || column.garbled) {
    const picture = keepPicture(ctx, logDir, popup?.frame ?? region, 'menu-failed');
    // Something changed on screen: assume a menu is open and close it (never with Escape:
    // that closed the chat). Nothing changed: no menu opened, nothing to close.
    const closed = lines.length ? close() : null;
    throw new LineError(
      'CHAT_MENU_NOT_FOUND',
      column ? 'the chat menu could not be read (the text came out garbled)' : 'no menu opened after a click on the chat menu button',
      {
        via: button.via,
        popup: Boolean(popup),
        reread,
        seen: column ? column.items.map((l) => l.text).slice(0, 12) : undefined,
        newLines: lines.length,
        closed,
        ...(picture ? { picture } : {}),
      },
    );
  }
  const press = (it) => {
    const p = centre(it.box);
    // Never in the sidebar or the chat list: menu items sit right of the chat pane's left edge.
    if (button.band && p.x < button.band.x) throw new LineError('SAVE_ITEM_NOT_FOUND', 'the save-chat item is not inside the chat pane');
    const c = ui.clickAt(p, { roles: MENU_ITEM_ROLES });
    if (!c.clicked) throw new LineError('SAVE_ITEM_NOT_FOUND', 'the save-chat item is not where OCR read it', { hit: c.hit ?? null });
  };
  return { via: popup ? 'ocr-window' : 'ocr', button: button.via, items: column.items, reread, close, press };
}

// Close an open menu with a click into the chat's input box: a click outside a menu closes it,
// and if it reaches the box, LINE only puts the caret there. Escape is never used: with LINE's
// menu open it closed the chat. Returns `gone()` after the click (true, false, or null
// when that cannot be told), or false when the click could not be made.
export function closeMenu(ctx, gone = () => null) {
  const { ui } = ctx;
  const input = ui.inputFrame();
  if (!input) return false;
  const p = { x: input.x + Math.min(60, input.w / 4), y: input.y + input.h / 2 };
  if (!ui.clickAt(p, { roles: INPUT_CLICK_ROLES }).clicked) return false;
  ctx.sleep(400);
  return gone();
}

// A picture of a screen area in the log dir, for whoever fixes the next layout. Null without
// a log dir, or when the picture cannot be taken.
function keepPicture(ctx, logDir, rect, prefix) {
  if (!logDir || !rect) return null;
  try {
    return ctx.ui.screenshot(rect, path.join(logDir, stampedName(prefix, 'png')));
  } catch {
    return null;
  }
}

function unexpected(message, details) {
  return new LineError('SAVE_PANEL_UNEXPECTED', message, details);
}

// Save the open chat and move it into logDir; returns { file, name, item, menu, shown,
// savedIn, moved? }. `shown` is the folder name the save panel showed, `savedIn` where the
// export was found. Before Save, a panel showing a folder none of the likely folders is
// named like, or one a git repo tracks, is cancelled: chat text never goes where it cannot be
// found or where an automatic commit could take it.
export function saveChat(ctx, { logDir, title = null, likely = likelyFolders(), home = os.homedir() }) {
  const { ui } = ctx;
  const wait = (fn, ms) => waitUntil(fn, { timeoutMs: ms, intervalMs: 400, sleep: ctx.sleep, now: ctx.now });
  if (ui.panelOpen()) throw new LineError('PICKER_ALREADY_OPEN', 'a file panel is already open in LINE');

  const name = exportName();
  const snapshot = snapshotDirs([logDir, ...likely]);
  const windowsBefore = ui.windows();
  const found = { name, title, logDir };
  const out = { name };

  const menu = openChatMenu(ctx, { logDir });
  out.menu = menu.via;
  const item = pickSaveItem(menu.items, { specific: TEXT.saveChat, any: TEXT.saveAny });
  if (!item) {
    const closed = menu.close();
    throw new LineError('SAVE_ITEM_NOT_FOUND', 'the chat menu has no save-chat item; the menu was closed', {
      items: menu.items.map((i) => cleanLabel(i.text)).slice(0, 20),
      closed,
    });
  }
  out.item = cleanLabel(item.text);
  try {
    menu.press(item);
  } catch (e) {
    try {
      menu.close();
    } catch {
      // the error below says what happened
    }
    throw e;
  }

  const panel = wait(() => ui.panelOpen(), 8000);
  if (!panel) {
    // No panel: LINE may have saved the file somewhere by itself.
    const moved = rescue(snapshot, found);
    if (moved.length) return { ...out, file: moved[0].to, moved, panel: false };
    const { dialogs } = classifyWindows(ui.windows(), { friendTitles: FRIEND_POPUP_TITLES, before: windowsBefore });
    if (dialogs.length) throw dialogError([dialogs[0].title ?? '', ...ui.windowTexts(dialogs[0].index).texts]);
    throw new LineError('SAVE_PANEL_NOT_OPEN', 'no save panel opened after the save-chat item', { item: out.item });
  }

  let search = [];
  let beforeSave = new Map();
  cancellingPanel(
    ctx,
    () => {
      const state = settledPanelState(ctx);
      if (state.kind !== 'save') throw unexpected('the panel that opened is not a save panel', { kind: state.kind ?? null, buttons: state.buttons ?? [] });
      const placed = placePanel(ctx, readWhere(ctx), { kind: 'save', near: [logDir], likely, home });
      out.shown = placed.shown[0] ?? null;
      if (placed.shown.length && !placed.matches.length) {
        throw new LineError('PANEL_FOLDER_UNKNOWN', `the save panel shows "${placed.shown[0]}", which is none of the folders looked at; nothing was saved`, {
          shown: placed.shown,
          considered: placed.considered,
        });
      }
      const tracked = trackedFolders(ctx, placed.matches.map((m) => m.dir));
      if (tracked.length) {
        throw new LineError('PANEL_FOLDER_TRACKED', 'the save panel shows a folder that a git repo tracks; nothing was saved', { shown: placed.shown, folder: tracked[0] });
      }
      search = exportSearchList(placed);
      beforeSave = snapshotDirs(search);
      const named = ui.panelSetName(name);
      if (named.name !== name && named.name !== path.basename(name, '.txt')) {
        throw unexpected('the save panel did not take the file name', { name: named.name });
      }
      ui.panelPress('default');
    },
    { describeTo: () => keepPanelDump(ctx, logDir) },
  );
  out.searched = search;

  if (!wait(() => !ui.panelOpen(), 10_000)) {
    // A second question (an error?) or a stuck panel: cancel and stop; an export that was
    // written anyway still goes into the log dir.
    const panelAfter = cancelPanel(ctx);
    const late = waitForExport(ctx, search, name, { timeoutMs: 1500 });
    const moved = late ? [intoLogDir(late, logDir)] : [];
    throw unexpected('the save panel stayed open after Save; it was cancelled', { panel: panelAfter, ...(moved.length ? { moved } : {}) });
  }

  const hit = waitForExport(ctx, search, name);
  if (!hit) {
    // LINE may have used a name of its own: a new export-like file in the folders searched.
    const moved = rescue(beforeSave, found);
    if (moved.length) return { ...out, file: moved[0].to, moved };
    throw new LineError('EXPORT_NOT_FOUND', `Save was pressed, but "${name}" is in none of the folders searched`, { name, shown: out.shown, searched: search });
  }
  rememberFolder(ctx, 'save', hit.dir);
  out.savedIn = hit.dir;
  const moved = intoLogDir(hit, logDir);
  return moved.from === moved.to ? { ...out, file: moved.to } : { ...out, file: moved.to, moved: [moved] };
}

// The export found in `dir`, in the log dir under its own (unique) name.
function intoLogDir({ file, dir }, logDir) {
  if (dir === fs.realpathSync(logDir)) {
    fs.chmodSync(file, 0o600);
    return { from: file, to: file };
  }
  return moveIntoLogDir(file, logDir, { name: path.basename(file) });
}

// The panel's elements as System Events saw them when a step failed, kept in the log dir for
// whoever fixes the next layout. Returns the file, or null.
export function keepPanelDump(ctx, logDir) {
  if (!logDir || !ctx.ui.panelDescribe) return null;
  const lines = ctx.ui.panelDescribe();
  if (!lines?.length) return null;
  const file = path.join(logDir, stampedName('panel', 'txt'));
  fs.writeFileSync(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  return file;
}
