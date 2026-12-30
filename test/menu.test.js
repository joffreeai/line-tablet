import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampRect, displayAt, looksGarbled, menuColumn, menuRegion, popupNear, refuseMenuButton, rereadBox } from '../lib/menu.js';

// Reading LINE's chat menu from the screen. Geometry as on 15 Nov 2026: LINE's window
// at 602,399 (1126 x 858) on a 1x display, the ⋮ button at 1706,451; every text is invented.

const WIN = { x: 602, y: 399, w: 1126, h: 858 };
const DISPLAY = { x: 0, y: 0, w: 3440, h: 1440, main: true };
const BUTTON = { x: 1706, y: 451 };
const BAND = { x: 972, y: 422, w: 756, h: 55 };
const line = (text, x, y, w = 120, h = 16, confidence = 0.9) => ({ text, confidence, box: { x, y, w, h } });
const menu = (texts, x = 1700, y = 476, gap = 30) => texts.map((t, i) => line(t, x, y + i * gap));

test('displayAt: the display holding the point, else the main one', () => {
  const left = { x: -1920, y: 0, w: 1920, h: 1080 };
  assert.equal(displayAt([DISPLAY, left], { x: -100, y: 50 }), left);
  assert.equal(displayAt([left, DISPLAY], { x: 9000, y: 50 }), DISPLAY);
  assert.equal(displayAt([], BUTTON), null);
  assert.equal(displayAt(undefined, BUTTON), null);
});

test('menuRegion: wide around the button and well below it, inside the display, past LINE\'s window', () => {
  const r = menuRegion(BUTTON, DISPLAY);
  assert.deepEqual(r, { x: 1286, y: 421, w: 840, h: 630 });
  assert.ok(r.x + r.w > WIN.x + WIN.w);
  // At the edge of a display it stops there.
  assert.deepEqual(menuRegion({ x: 3400, y: 1400 }, DISPLAY), { x: 2980, y: 1370, w: 460, h: 70 });
  assert.deepEqual(clampRect({ x: 5, y: 5, w: 10, h: 10 }, null), { x: 5, y: 5, w: 10, h: 10 });
});

test('refuseMenuButton: only inside the chat header, in its right half', () => {
  assert.equal(refuseMenuButton({ point: BUTTON, band: BAND }), null);
  // Once taken for the button: an icon in the sidebar, far left of the chat header.
  assert.match(refuseMenuButton({ point: { x: 633, y: 559 }, band: BAND }), /outside the chat header/);
  assert.match(refuseMenuButton({ point: { x: 1100, y: 450 }, band: BAND }), /right half/);
  assert.match(refuseMenuButton({ point: BUTTON }), /header was not found/);
  assert.match(refuseMenuButton(null), /header was not found/);
});

test('menuColumn: the left-aligned column of items just below the button', () => {
  const items = menu(['Notifications off', 'Invite', 'Save chat', 'Block']);
  const noise = [line('a message on the right', 1450, 700, 240), line('10:02', 1660, 760, 34, 12)];
  const col = menuColumn([...noise, ...items], BUTTON);
  assert.deepEqual(col.items.map((l) => l.text), ['Notifications off', 'Invite', 'Save chat', 'Block']);
  assert.deepEqual(col.box, { x: 1700, y: 476, w: 120, h: 106 });
});

test('menuColumn: a menu with a separator (one wider gap) still counts', () => {
  const items = [line('Mute', 1700, 476), line('Save chat', 1700, 506), line('Block', 1700, 548), line('Report', 1700, 578)];
  assert.equal(menuColumn(items, BUTTON).items.length, 4);
});

test('menuColumn: nothing like a menu is null', () => {
  assert.equal(menuColumn([], BUTTON), null);
  assert.equal(menuColumn([line('only one', 1700, 480)], BUTTON), null);
  // Far left of the button: the chat list, not a menu.
  assert.equal(menuColumn(menu(['Alpha', 'Beta', 'Gamma'], 680), BUTTON), null);
  // Starting far below the button: messages, not a menu.
  assert.equal(menuColumn(menu(['Alpha', 'Beta', 'Gamma'], 1700, 800), BUTTON), null);
  // Rows too far apart, or spaced very unevenly.
  assert.equal(menuColumn(menu(['Alpha', 'Beta', 'Gamma'], 1700, 476, 120), BUTTON), null);
  assert.equal(menuColumn([line('Alpha', 1700, 476), line('Beta', 1700, 490), line('Gamma', 1700, 560)], BUTTON), null);
  // Text read with too little confidence is left out.
  assert.equal(menuColumn([line('Alpha', 1700, 476, 80, 16, 0.1), line('Beta', 1700, 506, 80, 16, 0.1)], BUTTON), null);
});

test('menuColumn: a menu that opens upwards ends just above the button', () => {
  const up = menu(['Alpha', 'Beta', 'Gamma'], 1700, 351);
  assert.equal(menuColumn(up, BUTTON).items.length, 3);
});

test('menuColumn: the longest column wins over a short one nearby', () => {
  const near = menu(['One', 'Two'], 1710, 476);
  const items = menu(['Notifications off', 'Invite', 'Save chat', 'Block'], 1600, 476);
  assert.equal(menuColumn([...near, ...items], BUTTON).items.length, 4);
});

test('looksGarbled: one letter per item is garbled; real items are not garbled', () => {
  assert.equal(looksGarbled(['N', 'Ir', 'R', 'S', 'B', 'R'].map((t) => line(t, 1700, 480))), true);
  assert.equal(looksGarbled(['Notifications off', 'Save chat', 'Block'].map((t) => line(t, 1700, 480))), false);
  assert.equal(looksGarbled(['儲', '封', '檢舉'].map((t) => line(t, 1700, 480))), true);
  assert.equal(looksGarbled(['儲存聊天', '封鎖', '檢舉'].map((t) => line(t, 1700, 480))), false);
  // Half or fewer fragments: still a menu (an item such as "OK" is short).
  assert.equal(looksGarbled(['OK', 'Save chat'].map((t) => line(t, 1700, 480))), false);
  assert.equal(looksGarbled([]), false);
});

test('rereadBox: around the items, reaching further right, inside the display', () => {
  assert.deepEqual(rereadBox({ x: 1700, y: 476, w: 20, h: 166 }, DISPLAY), { x: 1676, y: 464, w: 364, h: 190 });
  assert.deepEqual(rereadBox({ x: 3400, y: 10, w: 30, h: 100 }, DISPLAY), { x: 3376, y: 0, w: 64, h: 122 });
});

test('popupNear: a window that was not there before and sits next to the button', () => {
  const main = { title: 'LINE', main: true, frame: WIN };
  const helper = { title: '', subrole: 'AXUnknown', frame: { x: 80, y: 623, w: 1, h: 1 } };
  const popup = { title: '', subrole: 'AXUnknown', frame: { x: 1690, y: 466, w: 220, h: 200 } };
  assert.equal(popupNear([main, helper, popup], [main, helper], BUTTON), popup);
  assert.equal(popupNear([main, helper, popup], [main, helper, popup], BUTTON), null);
  const farAway = { ...popup, frame: { x: 100, y: 100, w: 220, h: 200 } };
  assert.equal(popupNear([main, farAway], [main], BUTTON), null);
  assert.equal(popupNear([main, { ...popup, frame: { x: 1700, y: 470, w: 20, h: 10 } }], [main], BUTTON), null);
});
