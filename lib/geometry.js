import { SEARCH_BOX, TEXT } from './ui-map.js';

// Where to click, worked out from AX frames and screenshots. Pure functions.

export function centre(f) {
  return { x: f.x + f.w / 2, y: f.y + f.h / 2 };
}

// A hit is safe when it is LINE's and has one of the given roles.
export function isSafeHit(hit, safeRoles, bundleId) {
  return Boolean(hit?.found) && hit.bundleId === bundleId && safeRoles.has(hit.role);
}

// LINE's green Add button in a screenshot of the Friend search popup. `found` comes from
// line-ax find-color (pixels); `frame` is the popup in points. Returns a global point or null.
export function pickAddButton(found, frame) {
  if (!found?.box || !found.width || !frame?.w) return null;
  const scale = found.width / frame.w;
  const { x, y, w, h } = found.box;
  const bw = w / scale;
  const bh = h / scale;
  if (found.count < 800 * scale * scale) return null;
  if (bw < 60 || bw > 140 || bh < 20 || bh > 50) return null;
  return { x: frame.x + (x + w / 2) / scale, y: frame.y + (y + h / 2) / scale };
}

// Where to click to focus the chat-list search box when AX does not show it: on its
// placeholder text (OCR lines from the band above the chat list), or else where LINE 26.5
// draws it. `header` is { band, lines, list } in global points.
export function searchSpot(header, { box = SEARCH_BOX, placeholder = TEXT.searchPlaceholder } = {}) {
  const hits = (header?.lines ?? []).filter((l) => l.confidence >= 0.3 && placeholder.test(l.text)).sort((a, b) => a.box.y - b.box.y);
  if (hits.length) return { point: centre(hits[0].box), via: 'ocr' };
  const { band, list } = header ?? {};
  if (!band || !list || band.h < box.fromTop + box.height) return null;
  return {
    point: { x: Math.round(list.x + list.w * box.xFraction), y: Math.round(band.y + box.fromTop + box.height / 2) },
    via: 'layout',
  };
}

// LINE's chat menu button (≡, or ⋮ / ⋯) has no AX entry and no text. In a screenshot of the
// header it is three equal marks, evenly spaced, in a column (or a row of dots). `found` comes
// from line-ax blobs (pixels). Marks left of minX (the title) and inside `avoid` boxes (text
// read by OCR, in pixels) are ignored. Returns the right-most glyph's centre in pixels, or null.
export function findMenuGlyph(found, { scale = 2, minX = 0, avoid = [] } = {}) {
  const inside = (p, b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
  const marks = (found?.blobs ?? [])
    .map((b) => ({ ...b, cx: b.x + b.w / 2, cy: b.y + b.h / 2 }))
    .filter((b) => b.x >= minX && !avoid.some((a) => inside({ x: b.cx, y: b.cy }, a)));
  const s = scale;
  const isBar = (b) => b.w >= 2.5 * b.h && b.w >= 8 * s && b.w <= 28 * s && b.h <= 4 * s;
  const isDot = (b) => b.w >= 1 * s && b.h >= 1 * s && b.w <= 6 * s && b.h <= 6 * s && Math.abs(b.w - b.h) <= 2 * s;
  const even = (g1, g2) => g1 >= 2 * s && g1 <= 12 * s && Math.abs(g1 - g2) <= Math.max(1.5, 0.2 * g1);
  const same = (a, b) => Math.abs(a.w - b.w) <= 0.15 * Math.max(a.w, b.w) + 1 && Math.abs(a.h - b.h) <= 0.3 * Math.max(a.h, b.h) + 1;

  const glyphs = [];
  const look = (pool, along, across, kind) => {
    const sorted = [...pool].sort((a, b) => a[along] - b[along]);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        for (let k = j + 1; k < sorted.length; k++) {
          const [a, b, c] = [sorted[i], sorted[j], sorted[k]];
          if (Math.abs(a[across] - b[across]) > 1.5 * s || Math.abs(a[across] - c[across]) > 1.5 * s) continue;
          if (!same(a, b) || !same(a, c)) continue;
          if (!even(b[along] - a[along], c[along] - b[along])) continue;
          const box = {
            x: Math.min(a.x, b.x, c.x) - s,
            y: Math.min(a.y, b.y, c.y) - s,
            w: Math.max(a.x + a.w, b.x + b.w, c.x + c.w) - Math.min(a.x, b.x, c.x) + 2 * s,
            h: Math.max(a.y + a.h, b.y + b.h, c.y + c.h) - Math.min(a.y, b.y, c.y) + 2 * s,
          };
          // A glyph stands alone: no other mark in its box (letters have more strokes).
          if (marks.some((m) => m !== a && m !== b && m !== c && inside({ x: m.cx, y: m.cy }, box))) continue;
          glyphs.push({ x: (a.cx + b.cx + c.cx) / 3, y: (a.cy + b.cy + c.cy) / 3, kind });
        }
      }
    }
  };
  look(marks.filter(isBar), 'cy', 'cx', 'bars');
  look(marks.filter(isDot), 'cy', 'cx', 'dots');
  look(marks.filter(isDot), 'cx', 'cy', 'dots');
  if (!glyphs.length) return null;
  return glyphs.sort((a, b) => b.x - a.x)[0];
}
