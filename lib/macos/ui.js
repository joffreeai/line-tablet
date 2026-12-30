import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { withClipboardSaved } from '../clipboard.js';
import { NOTHING_POSTED, dragArgs } from '../drop.js';
import { LineError } from '../errors.js';
import { centre, findMenuGlyph, isSafeHit, pickAddButton } from '../geometry.js';
import { headerTitle } from '../header-title.js';
import { ocrKey, pickTitleLine, rowTitles, toGlobal, visibleRows } from '../ocr.js';
import { parseFind, parseFrame, parsePanelState, parseRowAt, parseSelected, parseWhere } from '../panel.js';
import { stateDir } from '../state.js';
import { nowSeconds, sleepMs, waitUntil } from '../time.js';
import * as map from '../ui-map.js';
import { createHelper } from './helper.js';
import { createPanelScript } from './panel.js';

// The thin adapter: each method does one thing in LINE through native/line-ax and says
// what it saw. It decides nothing; lib/commands/ does. Tests swap in test/helpers/fake-ui.js.

export const LINE_BUNDLE = 'jp.naver.line.mac';
const PANEL_BUNDLE = 'com.apple.appkit.xpc.openAndSavePanelService';
const KEY = { a: 0, v: 9, delete: 51, return: 36, escape: 53 };
const MAIN = map.MAIN_WINDOW;
const STOP_CODES = ['ACTIVE', 'LOCKED', 'DISPLAY_ASLEEP', 'NOT_FRONT', 'NOPERM', 'NOSCREEN'];

function within(p, f) {
  return p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;
}

function sameFrame(a, b) {
  return Boolean(a && b) && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 3);
}

function startsWith(path, prefix) {
  return prefix.every((v, i) => path[i] === v);
}

export class MacUI {
  constructor({ helper = createHelper(), run = spawnSync, panelScript = createPanelScript(), sleep = sleepMs, now = nowSeconds } = {}) {
    this.canOcr = true;
    this.h = helper;
    this.se = panelScript;
    this.run = run;
    this.sleep = sleep;
    this.now = now;
    this.linePid = null;
    // Set by Session: beforeInput checks the user is still away; afterInput records our input.
    this.hooks = { beforeInput() {}, afterInput() {} };
  }

  // ---- the Mac

  probe() {
    return this.h('probe');
  }

  wakeDisplay() {
    this.run('/usr/bin/caffeinate', ['-u', '-t', '2']);
    this.hooks.afterInput(this.now());
  }

  // Keep the display on while this process runs; caffeinate ends when we exit.
  holdDisplay() {
    spawn('/usr/bin/caffeinate', ['-d', '-i', '-w', String(process.pid)], { detached: true, stdio: 'ignore' }).unref();
  }

  keepAwake(seconds) {
    spawn('/usr/bin/caffeinate', ['-d', '-i', '-t', String(seconds)], { detached: true, stdio: 'ignore' }).unref();
  }

  activateLine(pid) {
    this.linePid = pid;
    let r = this.h('activate', { pid, timeout: 2 });
    if (!r.frontmost) {
      // macOS 14+ may refuse activation from a background tool; LaunchServices does not.
      this.run('/usr/bin/open', ['-b', LINE_BUNDLE]);
      r = this.h('wait-front', { pid, timeout: 4 });
    }
    if (!r.frontmost) throw new LineError('NOT_FRONT', 'LINE did not come to the front');
    // AX lists only windows on the current Space. A window on another Space (say, behind a
    // full-screen app) appears once macOS has switched; a closed one comes back with a
    // reopen event, as a click on the Dock icon does.
    const hasMain = () => this.windows().some((w) => w.title === MAIN.title);
    if (!hasMain()) {
      if (!waitUntil(hasMain, { timeoutMs: 1500, intervalMs: 300, sleep: this.sleep, now: this.now })) {
        this.run('/usr/bin/open', ['-b', LINE_BUNDLE]);
        if (!waitUntil(hasMain, { timeoutMs: 6000, intervalMs: 500, sleep: this.sleep, now: this.now })) {
          throw new LineError('NOLINE', 'LINE has no main window, even after reopening it (logged out or still starting?)');
        }
      }
      this.sleep(800); // let the Space switch finish before reading the screen
    }
    try {
      const w = this.h('get', { window: MAIN, attrs: ['AXMinimized'] });
      if (w.AXMinimized === true) this.h('set', { window: MAIN, attr: 'AXMinimized', value: false });
    } catch {
      // no main window yet; the next step reports it
    }
  }

  restoreFront(app) {
    if (!app?.pid || app.bundleId === LINE_BUNDLE || app.bundleId === 'com.apple.loginwindow') return false;
    try {
      return Boolean(this.h('activate', { pid: app.pid, timeout: 2 }).frontmost);
    } catch {
      return false;
    }
  }

  // Before reading the screen or clicking: LINE must still be in front. If another app took
  // over, check first that it was not the user (that stops with ACTIVE), then bring LINE back once.
  ensureFront() {
    if (!this.linePid) return;
    const f = this.h('front');
    if (f.pid === this.linePid) return;
    this.hooks.beforeInput();
    this.activateLine(this.linePid);
  }

  // ---- input events (always through the hooks)

  // `text`: the helper posts the click only if the element under the point (or its row) shows
  // exactly this text, checked right before it clicks (NOT_TARGET otherwise).
  click(p, { count = 1, button = 'left', mods = [], bundles = [LINE_BUNDLE], text = null } = {}) {
    this.hooks.beforeInput();
    const args = { x: p.x, y: p.y, count, button, mods, requireFrontPid: this.linePid, requireBundleIds: bundles };
    if (text !== null) args.requireText = text;
    const r = this.h('click', args);
    this.hooks.afterInput(r.postedAt);
  }

  key(code, mods = []) {
    this.hooks.beforeInput();
    const r = this.h('key', { code, mods, requireFrontPid: this.linePid });
    this.hooks.afterInput(r.postedAt);
  }

  pressKey(name) {
    this.key(KEY[name]);
  }

  // A click on a spot that was worked out (not an AX element): only if what is there is
  // LINE's and has one of the given roles. `beforeClick` runs once those checks passed, right
  // before the click (a send writes "committing" there).
  // accept(hit), when given, must also agree with what is under the point (its role and frame).
  clickAt(p, { roles, beforeClick = null, accept = null }) {
    this.ensureFront();
    const hit = this.h('hit', p);
    if (!isSafeHit(hit, roles, LINE_BUNDLE) || (accept && !accept(hit))) {
      return { clicked: false, hit: { role: hit.role ?? null, bundleId: hit.bundleId ?? null, ...(hit.frame ? { frame: hit.frame } : {}) } };
    }
    beforeClick?.();
    this.click(p);
    return { clicked: true, hit: { role: hit.role } };
  }

  // A menu-bar item by a path of title patterns (lib/ui-map.js MENU). AX only, no clicks.
  menuPress(path) {
    this.hooks.beforeInput();
    return this.h('menu-press', { path });
  }

  // ---- windows

  windows() {
    return this.h('windows').windows;
  }

  windowTexts(index) {
    const found = this.h('find', { window: { index }, match: {}, depth: 8, limit: 300 }).found;
    const texts = [];
    const buttons = [];
    let textFields = 0;
    for (const e of found) {
      const label = [e.value, e.title, e.description].find((v) => typeof v === 'string' && v.trim());
      if (e.role === 'AXButton') {
        if (label) buttons.push(label.trim());
      } else if (e.role === 'AXTextField' || e.role === 'AXTextArea') {
        textFields += 1;
      } else if (label) {
        texts.push(label.trim());
      }
    }
    // The screen is read as well, whatever accessibility gave: LINE draws most of a window's text
    // as a picture. LINE 26.7 names one label of the Friend search popup ("Phone number") and
    // nothing of the account, its buttons or a CAPTCHA (25 Dec 2026).
    if (this.canOcr) {
      const w = this.windows()[index];
      if (w?.frame && w.frame.w > 40 && w.frame.h > 30) {
        const have = new Set([...texts, ...buttons].map(ocrKey));
        for (const l of this.ocrRect(w.frame)) if (l.confidence >= 0.3 && !have.has(ocrKey(l.text))) texts.push(l.text);
      }
    }
    return { texts, buttons, textFields };
  }

  mainFrame() {
    const wins = this.windows().filter((w) => w.title === MAIN.title);
    return (wins.find((w) => w.main) ?? wins[0])?.frame ?? null;
  }

  // The displays, in global points (a menu may open past the edge of LINE's window).
  displays() {
    try {
      return this.h('screens').screens ?? [];
    } catch (e) {
      if (e instanceof LineError && STOP_CODES.includes(e.code)) throw e;
      return [];
    }
  }

  // Raise a window and make it LINE's main window, so the next click lands as a press.
  focusWindow(index) {
    for (const [action, attr] of [['AXRaise', null], [null, 'AXMain']]) {
      try {
        if (action) this.h('perform', { window: { index }, action });
        else this.h('set', { window: { index }, attr, value: true });
      } catch {
        // a click on the title bar still focuses it
      }
    }
    this.sleep(300);
  }

  // A window's text with boxes, by OCR (raised first, so nothing covers it).
  windowLines(index) {
    const w = this.windows()[index];
    if (!w?.frame) return [];
    try {
      this.h('perform', { window: { index }, action: 'AXRaise' });
      this.sleep(300);
    } catch {
      // read it where it is
    }
    return this.ocrRect(w.frame);
  }

  // Press a window's button whose label matches `re`, by AX. False when there is none.
  pressButton(index, re) {
    let found;
    try {
      found = this.h('find', { window: { index }, match: { role: 'AXButton', anyTextRe: re.source }, depth: 8, limit: 2, values: false }).found;
    } catch {
      return false;
    }
    if (found.length !== 1) return false;
    this.hooks.beforeInput();
    this.h('perform', { window: { index }, path: found[0].path, action: 'AXPress' });
    return true;
  }

  windowShot(out) {
    const f = this.mainFrame();
    return f ? this.screenshot(f, out) : null;
  }

  closeWindow(index) {
    const r = this.h('find', { window: { index }, match: { subrole: 'AXCloseButton' }, depth: 2, limit: 1 });
    if (!r.found.length) return false;
    this.h('perform', { window: { index }, path: r.found[0].path, action: 'AXPress' });
    return true;
  }

  // Press a small dialog's OK button (or its only button).
  dismissDialog(index) {
    const buttons = this.h('find', { window: { index }, match: { role: 'AXButton' }, depth: 6, limit: 10 }).found;
    const ok =
      buttons.find((b) => /^(ok|好|確定|確認|閉じる|close)$/i.test(String(b.title ?? b.description ?? '').trim())) ??
      (buttons.length === 1 ? buttons[0] : null);
    if (!ok) return this.closeWindow(index);
    this.h('perform', { window: { index }, path: ok.path, action: 'AXPress' });
    return true;
  }

  pressIfFound(matcher, window = MAIN) {
    try {
      const r = this.h('find', { window, match: matcher, depth: 8, limit: 1, values: false });
      if (!r.found.length) return false;
      this.h('perform', { window, path: r.found[0].path, action: 'AXPress' });
      return true;
    } catch {
      return false;
    }
  }

  element(pathSteps) {
    try {
      return this.h('get', { window: MAIN, path: pathSteps });
    } catch (e) {
      if (e.code === 'NO_ELEMENT' || e.code === 'NO_WINDOW') return null;
      throw e;
    }
  }

  first(match, { within = [], exclude = null, depth = 14 } = {}) {
    try {
      const found = this.h('find', { window: MAIN, path: within, match, depth, limit: 20, values: false }).found;
      return found.find((f) => !exclude || !startsWith(f.path, exclude))?.path ?? null;
    } catch {
      return null;
    }
  }

  // Where LINE's parts are, as child-index paths: the paths in ui-map first, then a search
  // (the input is the only text area; the chat pane is around it). Looked up again when
  // a part is missing, because opening a chat changes the tree.
  paths() {
    const p = this.cached ?? {};
    const known = (name) => this.element(map.PATHS[name])?.path ?? null;
    p.input = p.input ?? known('input') ?? this.first({ role: 'AXTextArea' });
    p.chatPane = p.chatPane ?? known('chatPane') ?? (p.input ? p.input.slice(0, -1) : null);
    p.messages =
      p.messages ??
      known('messages') ??
      (p.chatPane ? this.first({ role: 'AXList' }, { within: p.chatPane, depth: 4 }) ?? this.first({ role: 'AXTable' }, { within: p.chatPane, depth: 4 }) : null);
    p.chatList = p.chatList ?? known('chatList') ?? this.first({ role: 'AXList' }, { exclude: p.chatPane });
    p.chatSearch = p.chatSearch ?? known('chatSearch') ?? this.first({ role: 'AXTextField' }, { exclude: p.chatPane });
    this.cached = p;
    return p;
  }

  // LINE moves its controls between states: with LINE 26.6 the chat list is child 3 of the left
  // column until a search starts and child 2 while one runs, and child 3 is then the Create chat
  // button. A cached child-index path can therefore land on another control with no error (live
  // run, 29 Nov 2026: every title search came back empty). So the element must also have the
  // role the part's path in ui-map ends with; if it has not, the part is looked up again, and
  // when that fails too the part is missing (null), never another control.
  part(name) {
    const role = map.PATHS[name]?.at(-1)?.role;
    const fits = (el) => Boolean(el) && (!role || el.role === role);
    let path = this.paths()[name];
    let el = path ? this.element(path) : null;
    if (!fits(el)) {
      this.cached = null;
      path = this.paths()[name];
      el = path ? this.element(path) : null;
    }
    return fits(el) ? el : null;
  }

  tree(args) {
    return this.h('tree', args, { timeout: 60_000 });
  }

  // ---- chats

  openUrl(url) {
    const r = this.run('/usr/bin/open', [url], { encoding: 'utf8' });
    if (r.status !== 0) throw new LineError('LINK_UNSUPPORTED', 'macOS could not open the link', { stderr: String(r.stderr ?? '').trim() });
  }

  // The chat header: the band above the message list, from the top of the split view.
  headerBand() {
    const messages = this.part('messages');
    const outer = this.element([{ role: 'AXSplitGroup' }]);
    if (!messages?.frame) return null;
    const top = outer?.frame && outer.frame.y < messages.frame.y ? outer.frame.y : messages.frame.y - map.HEADER_BAND;
    const band = { x: messages.frame.x, y: top, w: messages.frame.w, h: messages.frame.y - top };
    return band.h >= 12 ? band : null;
  }

  // The chat title, read from the header above the message list. LINE 26.6 also names a button
  // there after the chat: its title wins when the picture agrees with it, and `named` is then
  // true (lib/header-title.js).
  chatHeader() {
    this.ensureFront();
    const band = this.headerBand();
    if (!band) return null;
    return headerTitle(pickTitleLine(this.ocrRect(band)), this.headerButtonTitles(band));
  }

  chatTitle() {
    return this.chatHeader()?.title ?? null;
  }

  // The titles of the buttons inside the chat header, left to right. The left column's own
  // buttons (Sort chats by, Collapse chats) sit at the same height but left of the band.
  headerButtonTitles(band) {
    const outer = this.element([{ role: 'AXSplitGroup' }]);
    if (!outer?.path) return [];
    let found;
    try {
      found = this.h('find', { window: MAIN, path: outer.path, match: { role: 'AXButton' }, depth: 2, limit: 60, values: true }).found;
    } catch {
      return [];
    }
    return found
      .filter((b) => {
        const f = b.frame;
        if (!f || typeof b.title !== 'string' || !b.title.trim()) return false;
        const cy = f.y + f.h / 2;
        return f.x >= band.x && f.x + f.w <= band.x + band.w && cy >= band.y && cy <= band.y + band.h;
      })
      .sort((a, b) => a.frame.x - b.frame.x)
      .map((b) => b.title);
  }

  // The chat's menu button: by AX if LINE names it, else the ≡ glyph in a picture of the
  // header (right of the title; text read by OCR is left out).
  chatMenuButton() {
    this.ensureFront();
    const band = this.headerBand();
    if (!band) return null;
    try {
      const named = this.h('find', { window: MAIN, match: { role: 'AXButton' }, depth: 12, limit: 60, values: false })
        .found.filter((b) => !b.subrole && b.frame && within(centre(b.frame), band))
        .filter((b) => map.TEXT.menuButton.test([b.title, b.description, b.help].filter(Boolean).join(' ')));
      if (named.length === 1) return { point: centre(named[0].frame), via: 'ax', band };
    } catch {
      // look at the picture
    }
    fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    const png = path.join(stateDir(), `header-${process.pid}.png`);
    try {
      this.screenshot(band, png);
      const shapes = this.h('blobs', { png });
      const scale = shapes.width / band.w;
      // Leave out a long title that reaches into the right half (icons OCR reads as text stay in).
      const minX = shapes.width * 0.55;
      const title = toGlobal(this.h('ocr', { png, languages: map.OCR_LANGUAGES }, { timeout: 30_000 }), band)
        .map((l) => ({ x: (l.box.x - band.x) * scale, y: (l.box.y - band.y) * scale, w: l.box.w * scale, h: l.box.h * scale, n: [...l.text].length }))
        .filter((b) => b.n >= 2 && b.x < minX);
      const g = findMenuGlyph(shapes, { scale, minX, avoid: title });
      return g ? { point: { x: band.x + g.x / scale, y: band.y + g.y / scale }, via: 'glyph', kind: g.kind, band } : null;
    } finally {
      fs.rmSync(png, { force: true });
    }
  }

  // Open pop-up menus (native ones are in the AX tree with their titles).
  appMenus() {
    return this.h('app-menus').menus;
  }

  pressAppMenuItem(menu, item, title) {
    this.hooks.beforeInput();
    return this.h('app-menu-press', { menu, item, title });
  }

  // The chat list as it stands: its accessibility rows on screen with their titles read by
  // OCR, and the OCR lines of the whole list. LINE 26.6 shows a search's rows to accessibility
  // only some of the time, so the lines are always read: lib/search-rows.js works out the rows
  // from them. `scale` enlarges the picture before it is read.
  listRows({ scale = 1 } = {}) {
    this.ensureFront();
    const list = this.part('chatList');
    if (!list?.frame) return { list: null, rows: [], lines: [] };
    const lines = this.ocrRect(list.frame, { scale });
    let kids = [];
    try {
      kids = this.h('find', { window: MAIN, path: list.path, match: { role: 'AXRow' }, depth: 1, limit: 600, values: false }).found;
    } catch {
      // No accessibility rows: the lines still tell.
    }
    return { list, rows: rowTitles(visibleRows(kids, list.frame), lines), lines };
  }

  // View > Chats: the left column shows the chat list. False when LINE has no such item.
  showChats() {
    try {
      this.menuPress(map.MENU.chats);
      this.sleep(400);
      return true;
    } catch (e) {
      if (e instanceof LineError && ['NO_MENU_ITEM', 'AX_ACTION_FAILED'].includes(e.code)) return false;
      throw e;
    }
  }

  // The chat-list search box, when AX shows it (in LINE 26.5 only while it has focus).
  searchField() {
    const e = this.part('chatSearch');
    return e?.frame ? { frame: e.frame, value: typeof e.value === 'string' ? e.value : '' } : null;
  }

  // The band above the chat list, where the search box is drawn, with its text read by OCR.
  chatListHeader() {
    this.ensureFront();
    const list = this.part('chatList');
    const outer = this.element([{ role: 'AXSplitGroup' }]);
    if (!list?.frame || !outer?.frame) return null;
    const band = { x: list.frame.x, y: outer.frame.y, w: list.frame.w, h: list.frame.y - outer.frame.y };
    if (band.h < 12) return { band: null, list: list.frame, lines: [] };
    return { band, list: list.frame, lines: this.ocrRect(band) };
  }

  // Put `value` in the search box (an empty value clears it): by AX; if the box does not take
  // it (or with keys: true), click into the box, check it has focus, select all, and paste or
  // delete. Returns the value read back (null when it cannot be read).
  setSearchText(value, { keys = false } = {}) {
    const field = this.part('chatSearch');
    if (!field) return { value: null, method: 'none' };
    this.hooks.beforeInput();
    if (!keys) {
      try {
        this.h('set', { window: MAIN, path: field.path, attr: 'AXValue', value });
        this.sleep(300);
        const now = this.element(field.path)?.value;
        if (now === value) return { value, method: 'ax' };
      } catch (e) {
        if (e instanceof LineError && STOP_CODES.includes(e.code)) throw e;
      }
    }
    if (!field.frame) return { value: null, method: 'none' };
    this.click(centre(field.frame));
    this.sleep(250);
    const focused = this.h('focused', { values: true });
    if (focused.role !== 'AXTextField' || !sameFrame(focused.frame, field.frame)) return { value: null, method: 'none' };
    this.key(KEY.a, ['cmd']);
    if (value) {
      withClipboardSaved(this, () => {
        this.h('clip-write-text', { text: value });
        this.key(KEY.v, ['cmd']);
        this.sleep(300);
      });
    } else {
      this.key(KEY.delete);
      this.sleep(200);
    }
    const after = this.part('chatSearch')?.value ?? this.h('focused', { values: true }).value;
    return { value: typeof after === 'string' ? after : null, method: 'keys' };
  }

  inputPath() {
    const e = this.part('input');
    if (!e) throw new LineError('UI_NOT_FOUND', 'the chat input box was not found');
    return e.path;
  }

  inputFrame() {
    return this.part('input')?.frame ?? null;
  }

  inputValue() {
    const e = this.part('input');
    if (!e) throw new LineError('UI_NOT_FOUND', 'the chat input box was not found');
    return typeof e.value === 'string' ? e.value : '';
  }

  focusInput() {
    this.h('set', { window: MAIN, path: this.inputPath(), attr: 'AXFocused', value: true });
  }

  setInputValue(text) {
    try {
      this.focusInput();
    } catch {
      // setting the value may still work
    }
    this.h('set', { window: MAIN, path: this.inputPath(), attr: 'AXValue', value: text });
    this.sleep(300);
  }

  // Paste through the clipboard; the caller saves and restores the clipboard around this.
  pasteIntoInput(text) {
    this.focusInput();
    this.h('clip-write-text', { text });
    this.key(KEY.v, ['cmd']);
    this.sleep(600);
  }

  // Empty the input box (only ever text we typed: send commands start with it empty).
  clearInput({ useKeys = true } = {}) {
    try {
      this.h('set', { window: MAIN, path: this.inputPath(), attr: 'AXValue', value: '' });
      this.sleep(200);
    } catch {
      // fall through to the keyboard
    }
    if (useKeys && this.inputValue().trim()) {
      this.focusInput();
      this.key(KEY.a, ['cmd']);
      this.key(KEY.delete);
      this.sleep(200);
    }
    return this.inputValue().trim() === '';
  }

  enterIfInputEquals(raw) {
    this.hooks.beforeInput();
    const r = this.h('enter-if-value', { window: MAIN, path: this.inputPath(), value: raw, requireFrontPid: this.linePid });
    if (r.pressed) this.hooks.afterInput(r.postedAt);
    return r;
  }

  // ---- reading

  // The visible message area and its text, read by OCR (read --ocr).
  messageArea() {
    this.ensureFront();
    const list = this.part('messages');
    if (!list?.frame) throw new LineError('UI_NOT_FOUND', 'the message list was not found');
    return { frame: list.frame, lines: this.ocrRect(list.frame) };
  }

  clipboardSave() {
    return this.h('clip-save', {}, { timeout: 30_000 });
  }

  clipboardRestore(snapshot) {
    return this.h('clip-restore', { items: snapshot.items }, { timeout: 30_000 });
  }

  scrollMessagesUp(pages) {
    const list = this.part('messages');
    if (!list?.frame) throw new LineError('UI_NOT_FOUND', 'the message list was not found');
    const p = centre(list.frame);
    for (let i = 0; i < pages; i++) {
      this.hooks.beforeInput();
      const r = this.h('scroll', {
        ...p,
        pixels: Math.round(list.frame.h * 0.9),
        requireFrontPid: this.linePid,
        requireBundleIds: [LINE_BUNDLE],
      });
      this.hooks.afterInput(r.postedAt);
      this.sleep(900);
    }
  }

  chatPaneFrame() {
    return this.part('chatPane')?.frame ?? null;
  }

  // ---- dragging files onto the chat (send-files)

  // Where a drop is aimed: the message list, the header band above it and the input box below
  // it, and LINE's main window (frames in global points).
  chatLayout() {
    this.ensureFront();
    const messages = this.part('messages');
    if (!messages?.frame) throw new LineError('UI_NOT_FOUND', 'the message list was not found');
    return { messages: messages.frame, header: this.headerBand(), input: this.inputFrame(), window: this.mainFrame() };
  }

  // LINE's main window and its text, read by OCR: LINE draws its dialogs (such as "Send files")
  // inside it, with no text in the AX tree.
  mainWindowLines() {
    this.ensureFront();
    const frame = this.mainFrame();
    return { frame, lines: frame ? this.ocrRect(frame) : [] };
  }

  // Drag files onto LINE the way a drag from Finder does (native/line-ax.swift drag-files): from
  // a small panel of the helper's, centred on `from`, to `to` (global points). LINE stays in
  // front, and the helper lets go of the button whatever happens. Returns how the drag ended:
  // { operation, accepted, began, ended, ms }. Our input is recorded unless the helper refused
  // before it posted anything.
  dragFiles(paths, from, to) {
    this.ensureFront();
    const main = this.displays().find((d) => d.main) ?? null;
    const args = dragArgs(paths, from, to, { main, pid: this.linePid, bundles: [LINE_BUNDLE] });
    this.hooks.beforeInput();
    let r;
    try {
      r = this.h('drag-files', args, { timeout: map.DROP.helperTimeoutMs });
    } catch (e) {
      if (!(e instanceof LineError && NOTHING_POSTED.has(e.code))) this.hooks.afterInput(this.now());
      throw e;
    }
    this.hooks.afterInput(this.now());
    return r;
  }

  screenshot(rect, out) {
    const r = this.run(
      '/usr/sbin/screencapture',
      ['-x', '-R', [rect.x, rect.y, rect.w, rect.h].map((v) => Math.round(v)).join(','), out],
      { encoding: 'utf8' },
    );
    if (r.status !== 0 || !fs.existsSync(out)) {
      throw new LineError('NOSCREEN', 'screencapture failed (Screen Recording off?)', { stderr: String(r.stderr ?? '').trim() });
    }
    return out;
  }

  // Have macOS prepare its text recognition for this build of the helper. It reads a line of its
  // own, not the screen: half a second, or minutes the first time (OCR_READY_TIMEOUT_MS).
  readyOcr() {
    this.h('ocr-ready', { languages: map.OCR_LANGUAGES }, { timeout: map.OCR_READY_TIMEOUT_MS });
  }

  // Read the text in a screen rectangle (needs Screen Recording). The picture is deleted at once.
  // `scale` enlarges it before reading: small text on a 1x display reads better.
  ocrRect(rect, { scale = 1 } = {}) {
    if (!rect || rect.w < 4 || rect.h < 4) return [];
    fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    this.shots = (this.shots ?? 0) + 1;
    const png = path.join(stateDir(), `ocr-${process.pid}-${this.shots}.png`);
    try {
      this.screenshot(rect, png);
      return toGlobal(this.h('ocr', { png, languages: map.OCR_LANGUAGES, scale }, { timeout: 30_000 }), rect);
    } finally {
      fs.rmSync(png, { force: true });
    }
  }

  // ---- files: LINE's open and save panels (sheets served by the sandboxed panel service).
  // Whether one is open comes from the helper with a short time budget; details and presses
  // come from System Events (native/panel.applescript); rows are clicked with the mouse.
  // Nothing here moves a panel to another folder.

  panelOpen() {
    try {
      return Boolean(this.h('panel-state', { budget: 1.5 }, { timeout: 4000 }).open);
    } catch (e) {
      if (!(e instanceof LineError) || !['TIMEOUT', 'PANEL_SLOW', 'HELPER_FAILED'].includes(e.code)) throw e;
      return this.panelState().open;
    }
  }

  panelState({ rows = false } = {}) {
    return parsePanelState(this.se('state', rows ? ['rows'] : []));
  }

  // Where rows with these names are, without reading a long list whole (native/panel.applescript).
  panelFind(names) {
    return parseFind(this.se('find', names, { timeout: 15_000 }));
  }

  // The same for rows `from` to `to` (from 0) only, read in one go: a long list read in parts.
  panelScan(from, to, names) {
    return parseFind(this.se('scan', [from + 1, to + 1, ...names], { timeout: 15_000 }));
  }

  // The names of the selected rows only.
  panelSelected() {
    return parseSelected(this.se('selected'));
  }

  // Row `index` (from 0) of the file list, scrolled into view, if it still shows `name`.
  panelRow(index, name) {
    return parseRowAt(this.se('row', [index + 1, name]));
  }

  panelButton(which) {
    const [rec] = this.se('button', [which]);
    if (!rec || rec[0] !== 'button' || rec[1] !== '1') return null;
    return { name: rec[2] ?? '', frame: parseFrame(rec.slice(3, 7)), enabled: rec[7] !== '0' };
  }

  // Open (or Save) with a mouse click on the button; Cancel by AX.
  panelPress(which) {
    if (which === 'cancel') {
      this.hooks.beforeInput();
      const [rec] = this.se('press', ['cancel']);
      this.hooks.afterInput(this.now());
      if (!rec || rec[1] !== '1') throw new LineError('PICKER_BUTTON', 'the panel has no Cancel button');
      return { pressed: 'cancel' };
    }
    let b;
    try {
      b = this.panelButton('default');
    } catch (e) {
      // Nothing was clicked yet: say so, so a send is not taken for maybe-sent.
      if (!(e instanceof LineError) || STOP_CODES.includes(e.code) || e.code === 'NOAUTOMATION') throw e;
      throw new LineError('PICKER_BUTTON', 'the panel\'s default button could not be read', { cause: e.code });
    }
    if (!b?.frame) throw new LineError('PICKER_BUTTON', 'the panel\'s default button was not found');
    if (!b.enabled) throw new LineError('PICKER_BUTTON', `the panel's ${b.name || 'default'} button is disabled`);
    this.panelClick(centre(b.frame));
    return { pressed: b.name || 'default' };
  }

  panelSetName(name) {
    this.hooks.beforeInput();
    const [rec] = this.se('set-name', [name]);
    this.hooks.afterInput(this.now());
    if (!rec || rec[0] !== 'name' || rec[1] !== '1') throw new LineError('PANEL_NO_NAME', 'the panel has no file-name field');
    return { name: rec[2] ?? '' };
  }

  // Which folder the panel shows, read without a click: its pop-ups' values and any file URL
  // its parts expose. Never opens a menu (calls hung after the folder pop-up was clicked).
  panelWhere() {
    return parseWhere(this.se('where', [], { timeout: 8000 }));
  }

  // A mouse click inside the panel (LINE's sheet or the panel service's view). With `expect`,
  // only on a row that shows that name right then (the helper checks before it clicks).
  panelClick(p, { count = 1, mods = [], expect = null } = {}) {
    this.click(p, { count, mods, bundles: [LINE_BUNDLE, PANEL_BUNDLE], text: expect });
  }

  // The panel's elements as System Events sees them (for a failed run's log only).
  panelDescribe() {
    return this.se('describe', [], { timeout: 10_000 }).map((r) => r.join('\t'));
  }

  displayNames(paths) {
    return this.h('display-names', { paths }).names;
  }

  openAttachPicker() {
    this.ensureFront();
    let button = null;
    for (const m of map.ATTACH_BUTTONS) {
      const r = this.h('find', { window: MAIN, match: m, depth: 10, limit: 1 });
      if (r.found.length) {
        button = r.found[0];
        break;
      }
    }
    const open = () => this.panelOpen();
    if (!button) {
      const pane = this.part('chatPane');
      if (pane?.frame) {
        const p = { x: pane.frame.x + map.ATTACH_ICON.fromLeft, y: pane.frame.y + pane.frame.h - map.ATTACH_ICON.fromBottom };
        this.click(p);
        if (waitUntil(open, { timeoutMs: 8000, intervalMs: 400, sleep: this.sleep, now: this.now })) return;
        throw new LineError('PICKER_NOT_OPEN', 'the file picker did not open after a click on the file icon', { point: p });
      }
      let nearby = [];
      try {
        nearby = this.h('find', { window: MAIN, path: this.part('chatPane')?.path ?? [], match: { role: 'AXButton' }, depth: 8, limit: 40 }).found.map(
          (b) => ({ description: b.description, title: b.title, help: b.help, frame: b.frame }),
        );
      } catch {
        // no chat pane
      }
      throw new LineError('ATTACH_BUTTON_NOT_FOUND', 'the file button was not found', { buttons: nearby });
    }
    this.hooks.beforeInput();
    this.h('perform', { window: MAIN, path: button.path, action: 'AXPress' });
    this.hooks.afterInput(this.now());
    if (waitUntil(open, { timeoutMs: 5000, intervalMs: 400, sleep: this.sleep, now: this.now })) return;
    if (button.frame) this.click(centre(button.frame));
    if (!waitUntil(open, { timeoutMs: 8000, intervalMs: 400, sleep: this.sleep, now: this.now })) {
      throw new LineError('PICKER_NOT_OPEN', 'the file picker did not open');
    }
  }

  // ---- friends

  pressAdd(index, { screenRecording = false } = {}) {
    const r = this.h('find', { window: { index }, match: map.ADD_BUTTON, depth: 8, limit: 1 });
    if (r.found.length) {
      this.hooks.beforeInput();
      this.h('perform', { window: { index }, path: r.found[0].path, action: 'AXPress' });
      this.hooks.afterInput(this.now());
      return { method: 'ax' };
    }
    if (!screenRecording) throw new LineError('NOSCREEN', 'no Add button in the accessibility tree, and screenshots are off');
    const win = this.windows()[index];
    if (!win?.frame) throw new LineError('ADD_BUTTON_NOT_FOUND', 'the Friend search popup has no frame');
    const png = path.join(stateDir(), `popup-${process.pid}.png`);
    try {
      this.h('perform', { window: { index }, action: 'AXRaise' });
      this.sleep(300);
      this.screenshot(win.frame, png);
      const found = this.h('find-color', { png, rgb: map.LINE_GREEN.rgb, tolerance: map.LINE_GREEN.tolerance, topFraction: 0.5 });
      const point = pickAddButton(found, win.frame);
      if (!point) throw new LineError('ADD_BUTTON_NOT_FOUND', 'no green Add button in the popup', { found });
      this.click(point);
      return { method: 'colour' };
    } finally {
      fs.rmSync(png, { force: true });
    }
  }

  // In the "Select profile" dialog, pick the profile by its name and continue.
  chooseProfile(index, name) {
    const all = this.h('find', { window: { index }, match: {}, depth: 8, limit: 200 }).found;
    const item = all.find((e) => [e.title, e.value, e.description].some((t) => typeof t === 'string' && t.trim() === name));
    if (!item) return false;
    if (['AXButton', 'AXRadioButton', 'AXCheckBox'].includes(item.role)) {
      this.hooks.beforeInput();
      this.h('perform', { window: { index }, path: item.path, action: 'AXPress' });
      this.hooks.afterInput(this.now());
    } else if (item.frame) {
      this.click(centre(item.frame));
    } else {
      return false;
    }
    this.sleep(400);
    return this.pressIfFound(map.CONTINUE_BUTTON, { index });
  }
}

export { PANEL_BUNDLE };
