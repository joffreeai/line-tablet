import { cleanLabel } from './ocr.js';

// LINE's chat menu (⋮ at the right of the chat header) is drawn by Qt: it has no AX text, so
// it is read from the screen. On 15 Nov 2026 it opened to the right of the
// button, past the edge of LINE's window, and a read of the window alone saw only the first
// letter of each item. So the menu is read from the display, and checked before any click.

const inside = (p, r, slack = 0) => p.x >= r.x - slack && p.x <= r.x + r.w + slack && p.y >= r.y - slack && p.y <= r.y + r.h + slack;

// The display that holds a point; else the main one.
export function displayAt(displays, p) {
  const list = displays ?? [];
  return list.find((d) => inside(p, d)) ?? list.find((d) => d.main) ?? list[0] ?? null;
}

export function clampRect(r, area) {
  if (!area) return r;
  const x0 = Math.max(r.x, area.x);
  const y0 = Math.max(r.y, area.y);
  const x1 = Math.min(r.x + r.w, area.x + area.w);
  const y1 = Math.min(r.y + r.h, area.y + area.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

// What to read for a menu that opens from a header button: well to both sides of it and well
// below it, within the display (not LINE's window: the menu may reach past it).
export function menuRegion(button, area, { left = 420, right = 420, up = 30, down = 600 } = {}) {
  return clampRect({ x: button.x - left, y: button.y - up, w: left + right, h: up + down }, area);
}

// The chat menu button is only ever clicked inside the chat header, in its right half: never
// in the sidebar or the chat list. Returns why a found button is refused, or null.
export function refuseMenuButton(button) {
  const { point, band } = button ?? {};
  if (!point || !band) return 'the chat header was not found';
  if (!inside(point, band, 2)) return 'the button found is outside the chat header';
  if (point.x < band.x + band.w / 2) return 'the button found is not in the right half of the chat header';
  return null;
}

// Windows that were not there before and sit next to the button: a popup menu may be one.
export function popupNear(windows, before, point, { reach = 80 } = {}) {
  const key = (w) => `${w.title ?? ''}|${w.subrole ?? ''}|${JSON.stringify(w.frame ?? null)}`;
  const old = new Set((before ?? []).map(key));
  return (windows ?? []).find((w) => !w.main && w.frame && w.frame.w > 40 && w.frame.h > 30 && !old.has(key(w)) && inside(point, w.frame, reach)) ?? null;
}

// A menu item read as a fragment: one or two Latin letters or digits, or one CJK character.
function fragment(text) {
  const t = cleanLabel(text);
  const cjk = (t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []).length;
  if (cjk) return cjk < 2 && t.length < 3;
  return t.replace(/[^\p{L}\p{N}]/gu, '').length <= 2;
}

// Most items read as fragments: the read missed most of each item.
export function looksGarbled(items) {
  const list = items ?? [];
  return list.length > 0 && list.filter((i) => fragment(i.text)).length * 2 > list.length;
}

function bounds(lines) {
  const x0 = Math.min(...lines.map((l) => l.box.x));
  const y0 = Math.min(...lines.map((l) => l.box.y));
  const x1 = Math.max(...lines.map((l) => l.box.x + l.box.w));
  const y1 = Math.max(...lines.map((l) => l.box.y + l.box.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// The lines that make a menu: a column (left edges within `tolerance`) of at least two items,
// spaced like menu rows, that starts just below the button (or ends just above it, for a menu
// that opens upwards) and lies near it. Returns { items, box } or null when nothing like a menu
// is there.
export function menuColumn(lines, button, { tolerance = 12, reachLeft = 420, reachRight = 80 } = {}) {
  const usable = (lines ?? [])
    .filter((l) => l?.box && l.confidence >= 0.3 && cleanLabel(l.text))
    .sort((a, b) => a.box.x - b.box.x);
  const groups = [];
  for (const l of usable) {
    const g = groups.find((c) => Math.abs(c.x - l.box.x) <= tolerance);
    if (g) g.lines.push(l);
    else groups.push({ x: l.box.x, lines: [l] });
  }
  const columns = [];
  for (const g of groups) {
    if (g.x < button.x - reachLeft || g.x > button.x + reachRight) continue;
    const sorted = g.lines.sort((a, b) => a.box.y - b.box.y);
    // The longest run of rows spaced like a menu's (12 to 80 points apart, centre to centre).
    let best = [];
    let run = [sorted[0]];
    for (let i = 1; i <= sorted.length; i++) {
      const prev = run[run.length - 1];
      const cur = sorted[i];
      const gap = cur ? cur.box.y + cur.box.h / 2 - (prev.box.y + prev.box.h / 2) : -1;
      if (cur && gap >= 12 && gap <= 80) {
        run.push(cur);
        continue;
      }
      if (run.length > best.length) best = run;
      if (cur) run = [cur];
    }
    if (best.length < 2) continue;
    const gaps = best.slice(1).map((l, i) => l.box.y + l.box.h / 2 - (best[i].box.y + best[i].box.h / 2));
    if (Math.max(...gaps) > 2.5 * Math.min(...gaps)) continue;
    const box = bounds(best);
    const below = box.y >= button.y - 20 && box.y <= button.y + 140;
    const above = box.y + box.h <= button.y + 20 && box.y + box.h >= button.y - 140;
    if (!below && !above) continue;
    columns.push({ items: best, box, distance: Math.abs(box.x - button.x) });
  }
  if (!columns.length) return null;
  columns.sort((a, b) => b.items.length - a.items.length || a.distance - b.distance);
  const { items, box } = columns[0];
  return { items, box };
}

// The rectangle to read again when the first read was garbled: around the items, reaching
// further right (where the first read cut them off) and inside the display.
export function rereadBox(box, area, { left = 24, right = 320, pad = 12 } = {}) {
  return clampRect({ x: box.x - left, y: box.y - pad, w: box.w + left + right, h: box.h + 2 * pad }, area);
}
