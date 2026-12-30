import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findMenuGlyph, searchSpot } from '../lib/geometry.js';

// Shapes are invented: boxes in pixels of a 2x screenshot of a 756 x 55 pt header band.
const blob = (x, y, w, h) => ({ x, y, w, h, count: w * h });
const bars = (x, y, w = 36, h = 4, gap = 12) => [blob(x, y, w, h), blob(x, y + gap, w, h), blob(x, y + 2 * gap, w, h)];
const found = (blobs) => ({ width: 1512, height: 110, blobs });

test('findMenuGlyph: three equal bars (≡), right-most wins', () => {
  const g = findMenuGlyph(found([blob(40, 35, 260, 36), ...bars(1300, 40), ...bars(1440, 40)]), { scale: 2 });
  assert.deepEqual(g, { x: 1458, y: 54, kind: 'bars' });
});

test('findMenuGlyph: dots in a column (⋮) or a row (⋯)', () => {
  const column = [blob(1450, 36, 6, 6), blob(1450, 50, 6, 6), blob(1450, 64, 6, 6)];
  assert.equal(findMenuGlyph(found(column)).kind, 'dots');
  const row = [blob(1420, 50, 6, 6), blob(1434, 50, 6, 6), blob(1448, 50, 6, 6)];
  assert.deepEqual(findMenuGlyph(found(row)), { x: 1437, y: 53, kind: 'dots' });
});

test('findMenuGlyph: unequal bars (a character such as 三), uneven gaps, or a crowded box are not a menu', () => {
  assert.equal(findMenuGlyph(found([blob(1440, 40, 30, 4), blob(1444, 52, 22, 4), blob(1436, 64, 40, 4)])), null);
  assert.equal(findMenuGlyph(found([blob(1440, 40, 36, 4), blob(1440, 46, 36, 4), blob(1440, 70, 36, 4)])), null);
  assert.equal(findMenuGlyph(found([...bars(1440, 40), blob(1450, 47, 4, 4)])), null);
  assert.equal(findMenuGlyph(found([blob(1340, 38, 37, 37)])), null);
  assert.equal(findMenuGlyph(null), null);
});

test('findMenuGlyph: marks left of minX or inside text read by OCR are ignored', () => {
  assert.equal(findMenuGlyph(found(bars(200, 40)), { minX: 1512 * 0.55 }), null);
  assert.equal(findMenuGlyph(found(bars(1440, 40)), { avoid: [{ x: 1430, y: 30, w: 60, h: 50 }] }), null);
});

test('searchSpot: on the placeholder read by OCR, else where LINE draws the box, else nothing', () => {
  const band = { x: 66, y: 96, w: 307, h: 57 };
  const list = { x: 66, y: 153, w: 307, h: 666 };
  const lines = [{ text: 'Chats', confidence: 0.9, box: { x: 80, y: 60, w: 50, h: 16 } }, { text: 'Search by name', confidence: 0.9, box: { x: 110, y: 118, w: 120, h: 16 } }];
  assert.deepEqual(searchSpot({ band, list, lines }), { point: { x: 170, y: 126 }, via: 'ocr' });
  assert.deepEqual(searchSpot({ band, list, lines: [] }), { point: { x: Math.round(66 + 307 * 0.4), y: 96 + 12 + 19 }, via: 'layout' });
  assert.equal(searchSpot({ band: { ...band, h: 20 }, list, lines: [] }), null);
  assert.equal(searchSpot(null), null);
});

test('findMenuGlyph: the 2 x 2 dots of LINE 26.5\'s menu button on a 1x display', () => {
  const header = {
    width: 756,
    height: 55,
    blobs: [blob(12, 23, 18, 11), blob(52, 26, 26, 8), blob(143, 27, 2, 4), blob(160, 23, 5, 5), blob(703, 22, 14, 14), blob(734, 22, 2, 2), blob(734, 28, 2, 2), blob(734, 34, 2, 2)],
  };
  assert.deepEqual(findMenuGlyph(header, { scale: 1, minX: 756 * 0.55 }), { x: 735, y: 29, kind: 'dots' });
});
