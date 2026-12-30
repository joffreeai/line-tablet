import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LineError } from '../../lib/errors.js';
import { REPO_ROOT } from '../../lib/logdir.js';
import { ocrKey } from '../../lib/ocr.js';

// An in-memory LINE with the same methods as lib/macos/ui.js. Everything here is invented.

export function awakeProbe(overrides = {}) {
  return {
    now: 1_800_000_000,
    accessibility: true,
    screenRecording: true,
    session: { available: true, locked: false, onConsole: true },
    display: { asleep: false },
    idleSeconds: 300,
    frontmost: { pid: 501, bundleId: 'com.example.editor', name: 'Editor' },
    line: { running: true, pid: 777, frontmost: false, windows: [{ index: 0, role: 'AXWindow', title: 'LINE', main: true }] },
    ...overrides,
  };
}

export function fakeClock(start = 1_800_000_000) {
  const clock = { t: start };
  clock.now = () => clock.t;
  clock.sleep = (ms) => {
    clock.t += ms / 1000;
  };
  return clock;
}

export function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `line-desktop-${prefix}-`));
}

// How busy the fake Mac is (lib/load.js shape).
export const FAKE_LOAD = { avg: [21.84, 18.2, 15.07], cores: 8, perCore: 2.73, swap: { usedMB: 1830, totalMB: 2048 } };

export function makeCtx(ui, extra = {}) {
  const clock = fakeClock();
  return {
    ui,
    stateDir: tempDir('state'),
    repoRoot: REPO_ROOT,
    git: undefined,
    now: clock.now,
    sleep: clock.sleep,
    load: () => FAKE_LOAD,
    clock,
    // The folders a file panel is likely to show (Downloads and the like), and a home that
    // keeps the search for folders near the caller's out of the real temp folder.
    likelyDirs: [tempDir('downloads')],
    home: fs.realpathSync(os.tmpdir()),
    stagingToken: undefined,
    ...extra,
  };
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const line = (text, x, y, w = 80, h = 16) => ({ text, confidence: 0.9, box: { x, y, w, h } });
const inside = (p, f) => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;

export const EXPORT_TEXT = '2026/11/12(Thu)\n07:55\tJane Doe\tHello\n08:10\tSample Shop\tHi, how can we help?\n';
export const MENU_ITEMS = ['Notifications off', 'Save chat', 'Hide chat', 'Delete chat'];
// The chat header band and the input box, in the fake's points (LINE's window is 900 x 700).
export const HEADER = { x: 300, y: 0, w: 600, h: 56 };
const INPUT = { x: 310, y: 620, w: 580, h: 60 };
const ROW_VIEW = { x: 400, y: 170, w: 500, h: 560 };
// The chat list, under the search box.
const LIST = { x: 0, y: 60, w: 300, h: 640 };
const BUTTONS = { default: { x: 800, y: 760, w: 80, h: 24 }, cancel: { x: 700, y: 760, w: 80, h: 24 } };

export class FakeUI {
  constructor(opts = {}) {
    this.calls = [];
    this.hooks = { beforeInput() {}, afterInput() {} };
    this.probeFn = opts.probeFn ?? (() => awakeProbe(opts.probe));
    this.probeCount = 0;
    this.title = opts.title ?? 'Test Chat';
    this.chats = opts.chats ?? ['Test Chat', 'Keep Memo'];
    this.links = opts.links ?? {};
    this.input = opts.input ?? '';
    this.axSetWorks = opts.axSetWorks ?? true;
    this.typeTransform = opts.typeTransform ?? ((t) => t);
    this.pasteTransform = opts.pasteTransform ?? ((t) => t);
    this.enterClears = opts.enterClears ?? true;
    this.clipboard = { changeCount: 10, text: 'saved clipboard', items: [[['public.utf8-plain-text', b64('saved clipboard')]]], digest: 'digest-1' };
    this.restoreDigest = opts.restoreDigest ?? null;
    this.restoreThrows = opts.restoreThrows ?? false;
    this.selectOverride = opts.selectOverride ?? null;
    this.panelStuck = opts.panelStuck ?? false;
    // The popup's Add button: the word on screen (null: OCR does not read it) and its green (false:
    // the colour search misses it, as on an external screen on 25 Dec 2026). LINE 26.7 names
    // neither to accessibility. What Add does (`addOutcome`): 'added' (the popup closes), 'stays'
    // (added, and the popup stays open), 'limit', 'captcha' or 'profile'.
    this.addLabel = opts.addLabel === undefined ? 'Add' : opts.addLabel;
    this.addGreen = opts.addGreen ?? true;
    this.addOutcome = opts.addOutcome ?? 'added';
    this.addPresses = 0;
    this.extraWindows = [];
    this.texts = {};
    this.lines = {};
    this.sent = [];
    this.enterPresses = 0;
    this.friends = new Set(opts.friends ?? []);

    // The chat-list search box: AX shows it, or only after a click on it.
    this.search = {
      exposed: opts.searchExposed ?? true,
      revealOnClick: opts.searchRevealOnClick ?? true,
      value: opts.searchValue ?? '',
      sticky: opts.searchSticky ?? false,
      placeholder: opts.searchPlaceholder ?? true,
      hideAfterRow: opts.searchHideAfterRow ?? false,
      // Text set through AX may not start LINE's search; typed text does.
      axFilters: opts.searchAxFilters ?? true,
      filter: '',
      frame: { x: 12, y: 10, w: 250, h: 38 },
    };
    this.visibleRows = opts.visibleRows ?? Infinity;
    // The first hit-tests on a row find an element with no role (LINE redrawing the list).
    this.rowHitBlank = opts.rowHitBlank ?? 0;
    this.chatsView = opts.chatsView ?? true;
    this.searchValues = [];
    // LINE 26.6 draws a search as sections ("Chats N", "Messages N"), shows its rows to
    // accessibility only some of the time, and the element under a row has no role (29
    // Nov 2026). messageHits: chats the Messages section lists for any query; titleWidth:
    // the characters a row shows before LINE cuts a name short.
    this.sections = opts.searchSections ?? false;
    this.axRowsBlank = opts.axRowsBlank ?? this.sections;
    this.sectionRowRole = opts.sectionRowRole ?? '';
    this.sectionListFrame = opts.sectionListFrame ?? null;
    this.sectionRowFrame = opts.sectionRowFrame ?? null;
    this.messageHits = opts.messageHits ?? [];
    this.titleWidth = opts.titleWidth ?? 22;
    // What OCR makes of a row's name, by the size the picture is read at; readScales: the sizes asked.
    this.misread = opts.misread ?? ((name) => name);
    // The open chat's name comes from LINE itself (a header button, LINE 26.6) or only from OCR.
    this.headerNamed = opts.headerNamed ?? this.sections;
    this.readScales = [];
    this.rowClicks = [];

    // The friend popup's Chats button: by AX, or a label read by OCR. LINE 26.5 leaves the
    // popup open after Chats; the first presses may do nothing; Chats may open another chat.
    this.popupAxChats = opts.popupAxChats ?? false;
    this.chatsLabel = opts.chatsLabel ?? 'Chats';
    this.popupStaysOpen = opts.popupStaysOpen ?? true;
    this.chatsPressesIgnored = opts.chatsPressesIgnored ?? 0;
    this.chatsOpens = opts.chatsOpens ?? null;
    this.chatsPresses = 0;

    // The chat menu (⋮ at the right of the header). Its items open below and right of the
    // button, past the right edge of LINE's window; garbled 1: a read at scale 1
    // sees one letter per item, a larger read sees them all; garbled 2: always one letter.
    this.menuButton = opts.menuButton === undefined ? { point: { x: 870, y: 30 }, via: 'glyph', kind: 'dots', band: HEADER } : opts.menuButton;
    this.menuItems = opts.menuItems ?? MENU_ITEMS;
    this.menuNative = opts.menuNative ?? false;
    this.menuOpens = opts.menuOpens ?? true;
    this.menuAt = opts.menuAt ?? { x: 860, y: 60 };
    this.menuWindow = opts.menuWindow ?? false;
    this.menuGarbled = opts.menuGarbled ?? 0;
    this.menuOpen = false;
    this.chosen = [];
    this.saveMode = opts.saveMode ?? 'panel';
    this.saveStartDir = opts.saveStartDir ?? null;
    this.saveElsewhereDir = opts.saveElsewhereDir ?? null;
    this.exportText = opts.exportText ?? EXPORT_TEXT;
    this.ocrLines = opts.ocrLines ?? [];

    // LINE's file panels as System Events and the mouse see them. A panel shows one real
    // (temporary) folder and never moves: it lists what is there, including copies staged
    // after it opened (after `listLag` more reads), and saves into it.
    this.panelKind = opts.panelKind ?? null;
    this.panelView = opts.panelView ?? 'list';
    this.nameTaken = opts.nameTaken ?? true;
    this.hideExtensions = opts.hideExtensions ?? false;
    this.cancelIgnored = opts.cancelIgnored ?? false;
    this.pickerStartDir = opts.pickerStartDir ?? null;
    // where: 'popup' (the folder's name), 'url' (also the first row's file URL), 'none' (no
    // pop-up at all) or 'timeout'; whereName shows another name than the folder's.
    this.whereMode = opts.whereMode ?? 'popup';
    this.whereName = opts.whereName ?? null;
    this.listLag = opts.listLag ?? 0;
    // find (the halving search) sees only this many rows at each end of the list: a sort it
    // cannot use (by kind, say); scan reads any part.
    this.findReach = opts.findReach ?? Infinity;
    // The helper's check of the row under the pointer: false when it sees no text there.
    this.hitSeesText = opts.hitSeesText ?? true;
    // A double click on a folder row that does not open it.
    this.doubleClickIgnored = opts.doubleClickIgnored ?? false;
    this.panel = { open: false };
    this.rowAtY = new Map();
    this.doubleClicked = [];
    this.opened = [];
    this.scans = [];

    // After Open: a file bubble per file at the bottom of the chat (`bubbles: false`: none;
    // `bubbleText`: how OCR reads a name), or LINE's question or refusal first ('offer',
    // 'refuse', 'other'). Dialog buttons are in the AX tree unless `dialogAx` is false.
    this.bubbles = opts.bubbles ?? true;
    this.bubbleText = opts.bubbleText ?? ((name) => name);
    this.fileDialog = opts.fileDialog ?? null;
    this.dialogAx = opts.dialogAx ?? true;
    this.bubbled = [];

    // A drag of files onto the chat (send-files by drop). `dropOutcome`: 'dialog' (LINE's "Send
    // files" dialog lists the files), 'refused' (the drag ends with no operation, nothing shows),
    // 'quiet' (taken, but nothing shows), 'not-started' (the helper's drag never starts),
    // 'count' (the dialog counts one file more), 'names' (it lists another name), 'photos'
    // (another dialog: "Send photos"), 'too-large' (LINE says the file is too large), 'sent'
    // (LINE sends at once, with no dialog). `dropDialog` changes the dialog: { rowText,
    // xCloses, escapeCloses, xAt, staysAfterSend, sendRole, window }.
    this.dropOutcome = opts.dropOutcome ?? 'dialog';
    this.dropDialogOpts = opts.dropDialog ?? {};
    this.dropDialog = null;
    this.drags = [];
    this.dropSends = 0;
  }

  log(name, args) {
    this.calls.push(args === undefined ? name : [name, args]);
  }

  called(name) {
    return this.calls.filter((c) => c === name || c[0] === name).length;
  }

  input_(name, args) {
    this.hooks.beforeInput();
    this.log(name, args);
    this.hooks.afterInput(Date.now() / 1000);
  }

  probe() {
    this.probeCount += 1;
    return this.probeFn(this.probeCount);
  }

  wakeDisplay() {
    this.log('wakeDisplay');
  }

  holdDisplay() {
    this.log('holdDisplay');
  }

  readyOcr() {
    this.log('readyOcr');
  }

  keepAwake(s) {
    this.log('keepAwake', s);
  }

  activateLine(pid) {
    this.log('activateLine', pid);
  }

  restoreFront() {
    this.log('restoreFront');
    return true;
  }

  // ---- windows

  windows() {
    const main = { index: 0, role: 'AXWindow', title: 'LINE', main: true, sheets: this.panel.open ? 1 : 0, frame: this.mainFrame() };
    const all = [main, ...this.extraWindows];
    if (this.menuOpen && this.menuWindow && !this.menuNative) {
      const h = this.menuItems.length * 32 + 16;
      all.push({ role: 'AXWindow', title: '', subrole: 'AXUnknown', frame: { x: this.menuAt.x - 8, y: this.menuAt.y - 8, w: 170, h } });
    }
    return all.map((w, i) => ({ ...w, index: i }));
  }

  displays() {
    return [{ x: 0, y: 0, w: 1600, h: 1000, main: true }];
  }

  focusWindow(index) {
    this.log('focusWindow', this.windows()[index]?.title);
  }

  mainFrame() {
    return { x: 0, y: 0, w: 900, h: 700 };
  }

  windowTexts(index) {
    const w = this.windows()[index];
    if (w?.dialog) {
      const labels = Object.keys(w.dialog.buttons);
      return this.dialogAx ? { texts: w.dialog.texts, buttons: labels, textFields: 0 } : { texts: [...w.dialog.texts, ...labels], buttons: [], textFields: 0 };
    }
    return this.texts[w?.title] ?? { texts: [], buttons: [], textFields: 0 };
  }

  windowLines(index) {
    const w = this.windows()[index];
    this.log('windowLines', w?.title);
    if (w?.dialog) return this.dialogLines(w);
    return this.lines[w?.title] ?? [];
  }

  // A dialog of LINE's: its words at the top, its buttons' labels along the bottom.
  showDialog(texts, buttons) {
    this.extraWindows.push({ role: 'AXWindow', title: '', modal: true, frame: { x: 300, y: 250, w: 360, h: 160 }, dialog: { texts, buttons } });
  }

  dialogLines(w) {
    const f = w.frame;
    const words = w.dialog.texts.map((t, i) => line(t, f.x + 20, f.y + 20 + i * 20, 320, 16));
    const labels = Object.keys(w.dialog.buttons).map((b, i) => line(b, f.x + 180 + i * 90, f.y + f.h - 36, 60, 18));
    return [...words, ...labels];
  }

  pressDialog(w, label) {
    this.extraWindows = this.extraWindows.filter((x) => x.dialog !== w.dialog);
    this.dialogPressed = label;
    w.dialog.buttons[label]?.();
  }

  pressButton(index, re) {
    const w = this.windows()[index];
    if (w?.dialog) {
      const label = this.dialogAx ? Object.keys(w.dialog.buttons).find((b) => re.test(b)) : null;
      if (!label) return false;
      this.input_('pressButton', label);
      this.pressDialog(w, label);
      return true;
    }
    const buttons = this.texts[w?.title]?.buttons ?? [];
    if (!this.popupAxChats || !buttons.some((b) => re.test(b))) return false;
    this.input_('pressButton');
    this.pressChats(index);
    return true;
  }

  closeWindow(index) {
    this.log('closeWindow', this.windows()[index]?.title);
    this.extraWindows.splice(index - 1, 1);
    return true;
  }

  dismissDialog(index) {
    const w = this.windows()[index];
    this.log('dismissDialog', w?.title);
    if (w?.dialog) {
      const labels = Object.keys(w.dialog.buttons);
      const ok = labels.find((b) => /^ok$/i.test(b)) ?? (labels.length === 1 ? labels[0] : null);
      if (!ok || !this.dialogAx) return false;
      this.pressDialog(w, ok);
      return true;
    }
    this.extraWindows.splice(index - 1, 1);
    return true;
  }

  showWindow(title, texts, extra = {}) {
    this.extraWindows.push({ role: 'AXWindow', title, frame: { x: 100, y: 100, w: 400, h: 500 }, ...extra });
    this.texts[title] = texts;
  }

  windowShot(out) {
    fs.writeFileSync(out, 'fake png');
    return out;
  }

  // ---- links and the friend popup

  openUrl(url) {
    this.log('openUrl', url);
    const link = this.links[url];
    if (!link) return;
    if (link.notFound) {
      this.showWindow('', { texts: ['User not found.'], buttons: ['OK'], textFields: 0 }, { modal: true });
    } else if (link.personalFriend) {
      // A personal account that is a friend: the popup says so and offers Chats.
      this.popupLink = link;
      this.showWindow('Friend search', {
        texts: ['Friend search', link.title, 'This user is aready your friend.'],
        buttons: this.popupAxChats ? ['Cancel', 'Chats'] : [],
        textFields: 1,
      });
      this.lines['Friend search'] = [
        line('Friend search', 120, 110),
        line(link.title, 200, 300),
        line('This user is aready your friend.', 150, 480, 220),
        line('Cancel|', 160, 540, 50, 18),
        line(this.chatsLabel, 330, 540, 50, 18),
      ];
    } else if (this.friends.has(url) || link.friend) {
      this.title = link.title;
    } else {
      this.showWindow('Friend search', { texts: [link.title, 'Some status line'], buttons: ['Add'], textFields: 1 });
      this.lines['Friend search'] = [line(link.title, 200, 300), line('Some status line', 200, 330)];
      if (this.addLabel) this.lines['Friend search'].push(line(this.addLabel, 280, 540, 40, 18));
    }
  }

  // Chats in the profile popup: opens the friend's chat behind the popup (unless the press is
  // one of those that do nothing), and the popup stays open.
  pressChats(index) {
    this.chatsPresses += 1;
    if (this.chatsPresses <= this.chatsPressesIgnored) return;
    this.title = this.chatsOpens ?? this.popupLink.title;
    if (!this.popupStaysOpen) this.extraWindows.splice(index - 1, 1);
  }

  chatTitle() {
    return this.title;
  }

  chatHeader() {
    const title = this.chatTitle();
    return title === null || title === undefined ? null : { title, named: this.headerNamed };
  }

  // ---- the chat list and its search box

  menuPress(path) {
    this.log('menuPress', path);
    return { pressed: path };
  }

  showChats() {
    this.log('showChats');
    return this.chatsView;
  }

  searchField() {
    return this.search.exposed ? { frame: this.search.frame, value: this.search.value } : null;
  }

  chatListHeader() {
    this.log('chatListHeader');
    const lines = this.search.placeholder && !this.search.value ? [line('Search', 30, 20, 60, 16)] : [];
    return { band: { x: 0, y: 0, w: 300, h: 60 }, list: { x: 0, y: 60, w: 300, h: 640 }, lines };
  }

  setSearchText(value, { keys = false } = {}) {
    this.log('setSearchText', value);
    if (!this.search.exposed) return { value: null, method: 'none' };
    if (!(this.search.sticky && value === '')) this.search.value = value;
    if (keys || this.search.axFilters) this.search.filter = this.search.value;
    this.searchValues.push(this.search.value);
    return { value: this.search.value, method: keys ? 'keys' : 'ax' };
  }

  rows() {
    const q = ocrKey(this.search.filter);
    const titles = q ? this.chats.filter((c) => ocrKey(c).includes(q)) : this.chats.slice(0, this.visibleRows);
    return titles.map((title, i) => ({ title, frame: { x: 0, y: 60 + i * 60, w: 300, h: 60 } }));
  }

  listRows({ scale = 1 } = {}) {
    this.readScales.push(scale);
    if (!this.sections) return { list: { frame: LIST }, rows: this.rows() };
    return { list: { frame: LIST }, rows: this.axRowsBlank ? [] : this.rows(), lines: this.sectionLines(scale) };
  }

  // The search view of LINE 26.6, top to bottom: a header (34 points) and up to five rows (71
  // points) per section, then "See more"; without a query, the plain list.
  sectionLayout() {
    const q = ocrKey(this.search.filter);
    const items = [];
    let y = LIST.y;
    if (!q) {
      for (const title of this.chats.slice(0, Math.min(this.visibleRows, 9))) {
        items.push({ kind: 'row', section: null, title, y, h: 71 });
        y += 71;
      }
      return items;
    }
    const chats = this.chats.filter((c) => ocrKey(c).includes(q));
    if (!chats.length && !this.messageHits.length) return [{ kind: 'none', y: LIST.y + 40, h: 20 }];
    const section = (name, titles) => {
      if (!titles.length) return;
      items.push({ kind: 'header', section: name, count: titles.length, y, h: 34 });
      y += 34;
      for (const title of titles.slice(0, 5)) {
        items.push({ kind: 'row', section: name, title, y, h: 71 });
        y += 71;
      }
      if (titles.length > 5) {
        items.push({ kind: 'more', section: name, y, h: 34 });
        y += 34;
      }
    };
    section('Chats', chats);
    section('Messages', this.messageHits);
    return items;
  }

  sectionLines(scale = 1) {
    const out = [];
    for (const it of this.sectionLayout()) {
      if (it.kind === 'header') out.push(line(`${it.section} ${it.count}`, LIST.x + 17, it.y + 10, 70, 12));
      if (it.kind === 'more') out.push(line('See more', LIST.x + 120, it.y + 10, 60, 12));
      if (it.kind === 'none') out.push(line('No results found.', LIST.x + 90, it.y, 120, 14));
      if (it.kind === 'row') {
        const chars = [...it.title];
        const shown = chars.length > this.titleWidth ? `${chars.slice(0, this.titleWidth - 3).join('')}...` : it.title;
        out.push(line(this.misread(shown, scale), LIST.x + 84, it.y + 12, 130, 16));
        out.push(line('the last message, cut short', LIST.x + 84, it.y + 32, 140, 12));
        out.push(line('Nov 16', LIST.x + 230, it.y + 12, 40, 12));
      }
    }
    return out;
  }

  // A click on a worked-out spot: the search box, a row, the popup (its title bar or Chats
  // label), the menu button, a menu item, the input box, or a dialog a drop opened. Like the
  // adapter, nothing happens unless the role at the spot is one of `roles`; `beforeClick` runs
  // right before the click.
  clickAt(p, { roles, beforeClick = null, accept = null } = {}) {
    this.input_('clickAt', p);
    const target = this.hitAt(p);
    const hit = { role: target.role, frame: target.frame ?? null };
    if (!roles.has(target.role) || (accept && !accept(hit))) return { clicked: false, hit: { ...hit, bundleId: 'jp.naver.line.mac' } };
    beforeClick?.();
    target.act();
    return { clicked: true, hit: { role: target.role } };
  }

  hitAt(p) {
    const none = () => {};
    const drop = this.dropDialog;
    if (drop && inside(p, drop.frame)) {
      if (inside(p, drop.xBox)) return { role: 'AXButton', act: () => drop.xCloses && this.closeDropDialog('x') };
      if (drop.sendBox && inside(p, drop.sendBox)) return { role: drop.sendRole, act: () => this.pressDropSend() };
      if (drop.labelBox && inside(p, drop.labelBox)) return { role: 'AXButton', act: () => this.closeDropDialog('label') };
      return { role: 'AXGroup', act: none };
    }
    const dialog = this.windows().find((w) => w.dialog && inside(p, w.frame));
    if (dialog) {
      const label = this.dialogLines(dialog).find((l) => l.text in dialog.dialog.buttons && inside(p, l.box));
      return label ? { role: 'AXButton', act: () => this.pressDialog(dialog, label.text) } : { role: 'AXStaticText', act: none };
    }
    if (inside(p, this.search.frame)) {
      return {
        role: 'AXGroup',
        act: () => {
          if (this.search.revealOnClick) this.search.exposed = true;
        },
      };
    }
    const popupIndex = this.extraWindows.findIndex((w) => w.title === 'Friend search');
    if (popupIndex >= 0) {
      const popup = this.extraWindows[popupIndex];
      if (p.y < popup.frame.y + 20) return { role: 'AXWindow', act: () => this.log('popupTitleBar') };
      const label = (this.lines['Friend search'] ?? []).find((l) => inside(p, l.box));
      if (label && label.text === this.chatsLabel) return { role: 'AXGroup', act: () => this.pressChats(popupIndex + 1) };
      if (label && label.text === this.addLabel) return { role: 'AXGroup', act: () => this.addPressed(popupIndex + 1) };
      return { role: 'AXGroup', act: none };
    }
    if (this.menuButton && p.x === this.menuButton.point.x && p.y === this.menuButton.point.y) {
      return {
        role: 'AXSplitGroup',
        act: () => {
          if (this.menuOpens) this.menuOpen = true;
        },
      };
    }
    if (this.menuOpen && !this.menuNative) {
      const item = this.menuLines().find((l) => inside(p, l.box));
      if (item) return { role: 'AXMenuItem', act: () => this.choose(item.text) };
    }
    if (inside(p, INPUT)) {
      // A click outside an open menu closes it; in the input box it only puts the caret there.
      return {
        role: 'AXTextArea',
        act: () => {
          this.menuOpen = false;
          this.log('inputClick');
        },
      };
    }
    if (this.sections && inside(p, LIST)) {
      const it = this.sectionLayout().find((i) => p.y >= i.y && p.y < i.y + i.h);
      // LINE 26.6 answers with no role, or with the list itself (whose frame may be set apart).
      const whole = { x: LIST.x, y: it?.y ?? p.y, w: LIST.w, h: it?.h ?? 71 };
      const frame = this.sectionRowRole === 'AXList' ? (this.sectionListFrame ?? LIST) : (this.sectionRowFrame ?? whole);
      if (it?.kind === 'row') {
        return {
          role: this.sectionRowRole,
          frame,
          act: () => {
            this.rowClicks.push(`${it.section ?? 'list'}:${it.title}`);
            this.title = it.title;
            if (this.search.hideAfterRow) this.search.exposed = false;
          },
        };
      }
      if (it) return { role: this.sectionRowRole, frame, act: () => this.rowClicks.push(`<${it.kind}>`) };
      return { role: 'AXList', frame: this.sectionListFrame ?? LIST, act: none };
    }
    const row = this.rows().find((r) => p.y >= r.frame.y && p.y < r.frame.y + r.frame.h && p.x <= 300);
    if (row && this.rowHitBlank > 0) {
      this.rowHitBlank -= 1;
      return { role: '', act: none };
    }
    if (row) {
      return {
        role: 'AXRow',
        act: () => {
          this.title = row.title;
          if (this.search.hideAfterRow) this.search.exposed = false;
        },
      };
    }
    return { role: 'AXButton', act: none };
  }

  pressKey(name) {
    this.input_(`key:${name}`);
    // With a dialog in front, Escape closes the dialog (if it takes Escape) and nothing else.
    if (name === 'escape' && this.dropDialog) {
      if (this.dropDialog.escapeCloses) this.closeDropDialog('escape');
      return;
    }
    // Escape closes the menu and the chat with it.
    if (name === 'escape') {
      this.menuOpen = false;
      this.title = null;
    }
  }

  // ---- the chat menu

  headerBand() {
    return HEADER;
  }

  chatMenuButton() {
    return this.menuButton;
  }

  inputFrame() {
    return INPUT;
  }

  menuLines() {
    return this.menuItems.map((text, i) => line(text, this.menuAt.x, this.menuAt.y + i * 32, 140, 18));
  }

  // OCR of a screen rectangle: text cut off at the rectangle's right edge keeps only what is
  // inside it (as LINE's menu did at the edge of its window).
  ocrRect(rect, { scale = 1 } = {}) {
    this.log('ocrRect', scale);
    const background = [line('a message that stays put', 520, 300, 200, 16)];
    const menu = this.menuOpen && !this.menuNative ? this.menuLines() : [];
    const out = [];
    for (const l of [...background, ...menu]) {
      if (!inside({ x: l.box.x, y: l.box.y }, rect)) continue;
      let text = l.text;
      const right = rect.x + rect.w;
      if (l.box.x + l.box.w > right) text = text.slice(0, Math.max(1, Math.floor((text.length * (right - l.box.x)) / l.box.w)));
      if (menu.includes(l) && (this.menuGarbled === 2 || (this.menuGarbled === 1 && scale < 3))) text = text.slice(0, 1);
      out.push({ ...l, text });
    }
    return out;
  }

  appMenus() {
    if (!this.menuOpen || !this.menuNative) return [];
    return [{ index: 0, items: this.menuItems.map((title, index) => ({ index, title })) }];
  }

  pressAppMenuItem(menu, item, title) {
    this.input_('pressAppMenuItem', title);
    this.choose(this.menuItems[item]);
    return { pressed: title };
  }

  choose(text) {
    this.chosen.push(text);
    this.menuOpen = false;
    if (!/save/i.test(text)) return;
    if (this.saveMode === 'direct') {
      fs.writeFileSync(path.join(this.saveStartDir, '[LINE] Chat with Test Chat.txt'), this.exportText);
    } else if (this.saveMode === 'panel' || this.saveMode === 'stuck' || this.saveMode === 'elsewhere') {
      this.openPanel(this.panelKind ?? 'save', this.saveStartDir);
    }
  }

  // ---- LINE's file panels

  openPanel(kind, dir) {
    const shown = dir ?? tempDir('panel');
    const known = new Set(fs.readdirSync(shown));
    this.panel = { open: true, kind, dir: shown, name: kind === 'save' ? '[LINE] Chat with Test Chat.txt' : '', selected: [], known, seen: new Map(), reads: 0 };
    this.rowAtY = new Map();
  }

  // A folder opened in the panel (a double click on its row): its rows are listed at once.
  navigate(dir) {
    Object.assign(this.panel, { dir, selected: [], known: new Set(fs.readdirSync(dir)), seen: new Map(), navigated: true });
    this.rowAtY = new Map();
  }

  // The folder's rows as the panel lists them: what was there when it opened, and anything
  // new once the panel has been read `listLag` more times.
  listing() {
    const p = this.panel;
    let names = [];
    try {
      names = fs.readdirSync(p.dir).filter((n) => !n.startsWith('.')).sort();
    } catch {
      return [];
    }
    names = names.filter((n) => {
      if (p.known.has(n)) return true;
      if (!p.seen.has(n)) p.seen.set(n, p.reads);
      return p.reads - p.seen.get(n) >= this.listLag;
    });
    return names.map((file) => {
      const full = path.join(p.dir, file);
      const folder = isDir(full);
      return { name: !folder && this.hideExtensions ? path.basename(file, path.extname(file)) : file, file, full, folder };
    });
  }

  displayNames(paths) {
    return paths.map((p) => (!isDir(p) && this.hideExtensions ? path.basename(p, path.extname(p)) : path.basename(p)));
  }

  panelOpen() {
    this.log('panelOpen');
    return Boolean(this.panel.open);
  }

  panelState({ rows = false } = {}) {
    const p = this.panel;
    if (!p.open) return { open: false };
    const list = this.panelView === 'list';
    const out = {
      open: true,
      kind: p.kind,
      folder: path.basename(p.dir),
      view: list ? 'list' : 'other',
      expanded: list,
      buttons: ['New Folder', 'Cancel', p.kind === 'save' ? 'Save' : 'Open'],
    };
    if (p.kind === 'save') out.name = p.name;
    if (rows && list) {
      p.reads += 1;
      const selected = this.selectOverride ?? p.selected;
      out.rows = this.listing().map((r) => ({ name: r.name, selected: selected.includes(r.name) }));
    }
    return out;
  }

  // `find`: where rows with these names are (from 0), as the panel lists them now; only rows
  // within `findReach` of either end when the sort defeats the search.
  panelFind(names) {
    this.log('panelFind', names);
    const p = this.panel;
    if (!p.open) return { open: false, list: false, count: 0, at: {} };
    if (this.panelView !== 'list') return { open: true, list: false, count: 0, at: {} };
    p.reads += 1;
    const rows = this.listing();
    const reach = (i) => i < this.findReach || i >= rows.length - this.findReach;
    const at = {};
    for (const n of names) {
      const i = rows.findIndex((r) => r.name === n);
      if (i >= 0 && reach(i)) at[n] = i;
    }
    return { open: true, list: true, count: rows.length, at, reads: Math.min(rows.length, 16) };
  }

  // `scan`: the same for rows `from` to `to` (from 0) only.
  panelScan(from, to, names) {
    this.log('panelScan', [from, to]);
    this.scans.push([from, to]);
    const p = this.panel;
    if (!p.open) return { open: false, list: false, count: 0, at: {} };
    p.reads += 1;
    const rows = this.listing();
    const at = {};
    for (const n of names) {
      const i = rows.findIndex((r) => r.name === n);
      if (i >= from && i <= to) at[n] = i;
    }
    return { open: true, list: true, count: rows.length, at, reads: Math.max(0, Math.min(to, rows.length - 1) - from + 1) };
  }

  panelSelected() {
    this.log('panelSelected');
    if (!this.panel.open) return [];
    return [...(this.selectOverride ?? this.panel.selected)];
  }

  panelWhere() {
    this.log('panelWhere');
    if (!this.panel.open) return { open: false, popups: [], urls: [] };
    if (this.whereMode === 'timeout') throw new LineError('TIMEOUT', 'System Events (where) did not answer in 8000 ms');
    const name = this.panel.navigated ? path.basename(this.panel.dir) : (this.whereName ?? path.basename(this.panel.dir));
    const popups = this.whereMode === 'none' ? [] : [{ value: name, frame: { x: 500, y: 130, w: 200, h: 24 } }];
    const first = this.listing()[0];
    const urls = this.whereMode === 'url' && first ? [{ from: 'row', value: pathToFileURL(first.full).href }] : [];
    return { open: true, popups, urls };
  }

  // Row `index` scrolled into view: rows from 25 on share the places of earlier ones.
  panelRow(index, name) {
    this.log('panelRow', name);
    const r = this.listing()[index];
    if (!r || r.name !== name) return { changed: r?.name ?? '' };
    const frame = { x: 400, y: 200 + (index % 25) * 20, w: 500, h: 20 };
    this.rowAtY.set(frame.y, index);
    return { name, frame, view: ROW_VIEW };
  }

  // A mouse click in the panel: a row (double: open it; with cmd: add it to the selection), or
  // the default button. With `expect`, the helper first checks the row under the pointer shows
  // that name, and posts nothing (NOT_TARGET) when it does not.
  panelClick(p, { count = 1, mods = [], expect = null } = {}) {
    const y = [...this.rowAtY.keys()].find((ry) => p.y >= ry && p.y < ry + 20 && p.x >= ROW_VIEW.x && p.x <= ROW_VIEW.x + ROW_VIEW.w);
    const r = y === undefined ? null : this.listing()[this.rowAtY.get(y)];
    if (expect !== null && (!this.hitSeesText || r?.name !== expect)) {
      this.hooks.beforeInput();
      this.log('panelClickRefused', expect);
      throw new LineError('NOT_TARGET', 'the row under the point does not show the expected name');
    }
    this.input_('panelClick', { ...p, count, mods, ...(expect !== null ? { expect } : {}) });
    if (inside(p, BUTTONS.default)) {
      this.pressDefault();
      return;
    }
    if (!r) return;
    if (count === 2) {
      this.doubleClicked.push(r.name);
      if (r.folder) {
        if (!this.doubleClickIgnored) this.navigate(r.full);
        return;
      }
      // A double click on a file opens it: in the open panel, that sends it.
      this.panel.selected = [r.name];
      this.pressDefault();
      return;
    }
    if (mods.includes('cmd')) {
      const sel = this.panel.selected;
      this.panel.selected = sel.includes(r.name) ? sel.filter((n) => n !== r.name) : [...sel, r.name];
    } else {
      this.panel.selected = [r.name];
    }
  }

  panelButton(which) {
    if (!this.panel.open) return null;
    const name = which === 'cancel' ? 'Cancel' : this.panel.kind === 'save' ? 'Save' : 'Open';
    return { name, frame: BUTTONS[which === 'cancel' ? 'cancel' : 'default'], enabled: true };
  }

  panelPress(which) {
    this.input_(`panelPress:${which}`);
    if (!this.panel.open) throw new LineError('PICKER_BUTTON', 'no panel is open');
    if (which === 'cancel') {
      if (!this.cancelIgnored) this.panel.open = false;
      return { pressed: 'cancel' };
    }
    this.pressDefault();
    return { pressed: this.panel.kind === 'save' ? 'Save' : 'Open' };
  }

  // Save writes the export into the folder on show (or, 'elsewhere', into saveElsewhereDir);
  // Open hands LINE the selected files, which must still be there.
  pressDefault() {
    const p = this.panel;
    if (p.kind === 'save') {
      if (this.saveMode === 'stuck') return;
      const dir = this.saveMode === 'elsewhere' ? this.saveElsewhereDir : p.dir;
      fs.writeFileSync(path.join(dir, p.name), this.exportText);
      p.open = false;
      return;
    }
    const selected = this.selectOverride ?? p.selected;
    const rows = this.listing().filter((r) => selected.includes(r.name));
    this.sent.push({ chat: this.title, files: selected });
    this.opened.push(...rows.map((r) => ({ path: r.full, content: fs.existsSync(r.full) ? fs.readFileSync(r.full, 'utf8') : null })));
    if (!this.panelStuck) p.open = false;
    this.afterOpen(rows.map((r) => r.file));
  }

  // LINE after Open: a question about a format it does not take, a refusal, another window, or
  // (by default) a file bubble per file.
  afterOpen(files) {
    const close = () => {};
    if (this.fileDialog === 'offer') {
      this.showDialog(['The selected file is in an unsupported format. Compress and send the file?'], {
        Cancel: close,
        OK: () => this.addBubbles(files.map((f) => `${path.basename(f, path.extname(f))}.zip`)),
      });
    } else if (this.fileDialog === 'refuse') {
      this.showDialog(['Unable to send file as its size exceeds the limit.'], { OK: close });
    } else if (this.fileDialog === 'other') {
      this.showDialog(['Something new happened.'], { OK: close });
    } else {
      // A tooltip: a window of its own, not modal, while the bubbles come.
      if (this.fileDialog === 'tooltip') this.extraWindows.push({ role: 'AXWindow', title: '', modal: false, frame: { x: 320, y: 600, w: 80, h: 30 }, dialog: { texts: ['Send file'], buttons: {} } });
      if (this.bubbles) this.addBubbles(files);
    }
  }

  // New file bubbles at the bottom of the chat, on my side: the name, its size under it, and the
  // time to the left; everything above moves up.
  addBubbles(files) {
    const step = 60;
    const shift = step * files.length;
    this.ocrLines = this.ocrLines.map((l) => ({ ...l, box: { ...l.box, y: l.box.y - shift } })).filter((l) => l.box.y >= 60);
    files.forEach((f, j) => {
      const y = 620 - step * (files.length - j) + 4;
      this.ocrLines.push(line(this.bubbleText(f), 650, y, 200, 16), line('Size: 58 B', 650, y + 20, 90, 14), line('18:05', 600, y + 24, 34, 12));
    });
    this.bubbled.push(...files);
  }

  panelSetName(name) {
    this.input_('panelSetName', name);
    if (this.nameTaken) this.panel.name = name;
    return { name: this.panel.name };
  }

  panelDescribe() {
    this.log('panelDescribe');
    return ['describe\t1', 'el\t0\tAXSheet\t\t\t0\t0\t10\t10'];
  }

  inputValue() {
    return this.input;
  }

  focusInput() {
    this.log('focusInput');
  }

  setInputValue(text) {
    this.log('setInputValue');
    if (!this.axSetWorks) throw new LineError('AX_SET_FAILED', 'setting AXValue failed');
    this.input = this.typeTransform(text);
  }

  pasteIntoInput(text) {
    this.clipboard = { ...this.clipboard, changeCount: this.clipboard.changeCount + 1, text, items: [[['public.utf8-plain-text', b64(text)]]], digest: 'pasted' };
    this.input_('paste');
    this.input = this.pasteTransform(text);
  }

  clearInput() {
    this.log('clearInput');
    this.input = '';
    return true;
  }

  enterIfInputEquals(raw) {
    this.hooks.beforeInput();
    if (this.input !== raw) return { pressed: false };
    this.enterPresses += 1;
    this.sent.push({ chat: this.title, text: this.input });
    if (this.enterClears) this.input = '';
    this.hooks.afterInput(Date.now() / 1000);
    return { pressed: true, postedAt: Date.now() / 1000 };
  }

  clipboardSave() {
    this.log('clipboardSave');
    return structuredClone(this.clipboard);
  }

  clipboardRestore(snapshot) {
    this.log('clipboardRestore');
    if (this.restoreThrows) throw new Error('pasteboard unavailable');
    this.clipboard = { ...structuredClone(snapshot), changeCount: this.clipboard.changeCount + 1 };
    return { digest: this.restoreDigest ?? snapshot.digest };
  }

  scrollMessagesUp(pages) {
    for (let i = 0; i < pages; i++) this.input_('scroll');
  }

  messageArea() {
    this.log('messageArea');
    return { frame: { x: 300, y: 60, w: 600, h: 560 }, lines: [...this.ocrLines] };
  }

  chatPaneFrame() {
    return { x: 300, y: 0, w: 600, h: 700 };
  }

  // ---- dragging files onto the chat

  chatLayout() {
    this.log('chatLayout');
    return { messages: { x: 300, y: 60, w: 600, h: 560 }, header: HEADER, input: INPUT, window: this.mainFrame() };
  }

  // LINE's window read by OCR: the chat, and a dialog the drop opened on top of it.
  mainWindowLines() {
    this.log('mainWindowLines');
    return { frame: this.mainFrame(), lines: [...this.ocrLines, ...this.dropDialogLines()] };
  }

  dragFiles(paths, from, to) {
    this.input_('dragFiles', { paths: [...paths], from, to });
    this.drags.push({ paths: [...paths], from, to });
    const names = paths.map((p) => path.basename(p));
    const took = { ok: true, operation: 'copy', accepted: true, began: true, ended: true, ms: 1400 };
    switch (this.dropOutcome) {
      case 'not-started':
        throw new LineError('DRAG_NOT_STARTED', 'the drag did not start; the button was let go on the panel', { stage: 'session', began: false, ended: false });
      case 'refused':
        return { ...took, operation: 'none', accepted: false };
      case 'quiet':
        return took;
      case 'sent':
        this.sent.push({ chat: this.title, files: names });
        if (this.bubbles) this.addBubbles(names);
        return took;
      case 'photos':
        this.openDropDialog({ title: 'Send photos', names, rows: [] });
        return took;
      case 'too-large':
        this.openDropDialog({ title: null, names, rows: [], notes: [`${names[0]} can't be sent because it exceeds the limit.`], button: null, label: 'OK' });
        return took;
      case 'count':
        this.openDropDialog({ names, rows: [...names, 'other-file.pdf'] });
        return took;
      case 'names':
        this.openDropDialog({ names, rows: ['another-file.pdf', ...names.slice(1)] });
        return took;
      default:
        this.openDropDialog({ names });
        return took;
    }
  }

  // LINE's dialog after a drop, drawn in its main window (Send files: the title, an X at the top
  // right, a row per file with its icon, name and size, and a green "Send (N)" button).
  openDropDialog({ title = 'Send files', names, rows = names, notes = [], button, label = null }) {
    const o = this.dropDialogOpts;
    const f = { x: 330, y: 140, w: 400, h: 320 };
    const text = o.rowText ?? ((n) => n);
    const send = button === undefined ? `Send (${rows.length || names.length})` : button;
    this.dropDialog = {
      frame: f,
      title,
      names,
      notes,
      rows: rows.map((n) => ({ text: text(n), size: '1KB', icon: 'PDF' })),
      button: send,
      label,
      sendBox: send ? { x: f.x + 20, y: f.y + f.h - 60, w: f.w - 40, h: 38 } : null,
      labelBox: label ? { x: f.x + f.w / 2 - 40, y: f.y + f.h - 60, w: 80, h: 38 } : null,
      xBox: o.xAt === 'left' ? { x: f.x + 4, y: f.y + 4, w: 16, h: 16 } : { x: f.x + f.w - 42, y: f.y + 17, w: 20, h: 20 },
      xCloses: o.xCloses ?? true,
      escapeCloses: o.escapeCloses ?? true,
      sendRole: o.sendRole ?? 'AXButton',
      staysAfterSend: o.staysAfterSend ?? false,
      window: o.window ?? false,
    };
    // LINE may draw it as a window of its own.
    if (this.dropDialog.window) this.extraWindows.push({ role: 'AXWindow', title: '', modal: true, frame: f, dropDialog: true });
  }

  dropDialogLines() {
    const d = this.dropDialog;
    if (!d) return [];
    const f = d.frame;
    const out = [];
    if (d.title) out.push(line(d.title, f.x + 24, f.y + 18, 90, 18));
    d.notes.forEach((t, i) => out.push(line(t, f.x + 24, f.y + 50 + i * 20, 340, 16)));
    d.rows.forEach((r, i) => {
      out.push(line(r.icon, f.x + 30, f.y + 66 + i * 44, 22, 10), line(r.text, f.x + 70, f.y + 60 + i * 44, 220, 16), line(r.size, f.x + 70, f.y + 78 + i * 44, 30, 12));
    });
    if (d.button) out.push(line(d.button, f.x + f.w / 2 - 30, f.y + f.h - 50, 60, 18));
    if (d.label) out.push(line(d.label, f.x + f.w / 2 - 15, f.y + f.h - 50, 30, 18));
    return out;
  }

  closeDropDialog(via) {
    this.dropClosedBy = via;
    this.extraWindows = this.extraWindows.filter((w) => !w.dropDialog);
    this.dropDialog = null;
  }

  // Send in the dialog: LINE sends the dropped files, closes the dialog and shows the bubbles.
  pressDropSend() {
    const d = this.dropDialog;
    this.dropSends += 1;
    this.sent.push({ chat: this.title, files: [...d.names] });
    if (!d.staysAfterSend) this.closeDropDialog('send');
    if (this.bubbles) this.addBubbles(d.names);
  }

  screenshot(rect, out) {
    this.log('screenshot', out);
    fs.writeFileSync(out, 'fake png');
    return out;
  }

  tree() {
    return { path: [], tree: { role: 'AXWindow', title: 'LINE', children: [{ role: 'AXStaticText', value: 'Private Name' }, { role: 'AXButton', description: 'File' }] } };
  }

  openAttachPicker() {
    this.input_('openAttachPicker');
    this.openPanel(this.panelKind ?? 'open', this.pickerStartDir);
    this.pickerStartDir = this.panel.dir;
  }

  // By its green, when no word was read (lib/macos/ui.js pressAdd).
  pressAdd(index) {
    if (!this.addGreen) throw new LineError('ADD_BUTTON_NOT_FOUND', 'no green Add button in the popup');
    this.input_('pressAdd');
    this.addPressed(index);
    return { method: 'colour' };
  }

  addPressed(index) {
    this.addPresses += 1;
    const popup = this.windows()[index];
    if (this.addOutcome === 'captcha') {
      this.texts[popup.title] = { texts: ['Enter the number shown'], buttons: ['OK'], textFields: 1 };
    } else if (this.addOutcome === 'profile') {
      this.showWindow('Select profile', { texts: ['Select profile'], buttons: ['Continue'], textFields: 0 }, { modal: true });
    } else if (this.addOutcome === 'limit') {
      const t = this.texts[popup.title];
      this.texts[popup.title] = { ...t, texts: [...t.texts, 'You cannot add more friends now. Try again later.'] };
    } else {
      if (this.addOutcome !== 'stays') this.extraWindows.splice(index - 1, 1);
      for (const [url, link] of Object.entries(this.links)) if (link.title === popup.title || this.texts[popup.title]?.texts?.includes(link.title)) this.friends.add(url);
    }
  }

  chooseProfile() {
    this.log('chooseProfile');
    return false;
  }
}
