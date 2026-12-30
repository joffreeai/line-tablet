// LINE for Mac shows chat titles, chat-list rows and dialogs as pictures only: its AX tree
// has the controls but no text. These pure functions work on text read from a screenshot
// (Apple Vision, through line-ax ocr).

// Boxes come in image pixels; turn them into global screen points.
export function toGlobal(result, rect) {
  if (!result?.width || !rect?.w) return [];
  const scale = result.width / rect.w;
  return (result.lines ?? []).map((l) => ({
    text: String(l.text ?? '').trim(),
    confidence: l.confidence ?? 0,
    box: { x: rect.x + l.box.x / scale, y: rect.y + l.box.y / scale, w: l.box.w / scale, h: l.box.h / scale },
  }));
}

// For comparing what OCR read with a title: spaces and letter case are unreliable in OCR.
export function ocrKey(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();
}

// OCR often reads a stray mark or two after a title (a badge or an arrow taken for text):
// 'Sample Print印刷本C', 'Keep Memo G' (shapes as read on 15 Nov 2026). 'exact' accepts that much
// trailing noise; 'strict' accepts none. A longer tail, such as a group's '(3)', still fails.
export const OCR_TAIL_NOISE = 2;

export function ocrMatches(read, expected, mode = 'exact') {
  const a = ocrKey(read);
  const e = ocrKey(expected);
  if (!a || !e) return false;
  if (mode === 'prefix') return a.startsWith(e);
  if (mode === 'strict') return a === e;
  return a === e || (a.startsWith(e) && a.length - e.length <= OCR_TAIL_NOISE);
}

// The chat title in the header band: the tallest text (the title's font is the largest),
// left-most among lines nearly as tall.
export function pickTitleLine(lines, { minConfidence = 0.3 } = {}) {
  const usable = (lines ?? []).filter((l) => l.text && l.confidence >= minConfidence);
  if (!usable.length) return null;
  const tallest = Math.max(...usable.map((l) => l.box.h));
  const big = usable.filter((l) => l.box.h >= tallest * 0.75).sort((a, b) => a.box.x - b.box.x || a.box.y - b.box.y);
  return big[0].text;
}

// The title of each chat-list row: its top-most line of text.
export function rowTitles(rows, lines) {
  return rows.map((row) => {
    const inRow = (lines ?? [])
      .filter((l) => {
        const cy = l.box.y + l.box.h / 2;
        return cy >= row.frame.y && cy < row.frame.y + row.frame.h && l.text;
      })
      .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    return { ...row, title: inRow[0]?.text ?? null };
  });
}

// A row whose title reads exactly wins. A noisy read is used only when it is the one candidate,
// so 'Keep Memo' never picks 'Keep Memo 2' by accident.
export function rowForTitle(rows, lines, title, mode = 'exact') {
  return pickRow(rowTitles(rows, lines), title, mode);
}

// Rows of a list that are on screen (LINE lists every row, most of them scrolled away).
export function visibleRows(rows, listFrame) {
  return rows.filter(
    (r) => r.frame && r.frame.h > 0 && r.frame.y >= listFrame.y - 1 && r.frame.y + r.frame.h <= listFrame.y + listFrame.h + 1,
  );
}

// A label as OCR reads it, without the stray marks around it ('Cancel|', '[Chats').
export function cleanLabel(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .trim();
}

// The one line that reads as `re` (after cleanLabel); null when none or more than one does.
export function findLabel(lines, re, { minConfidence = 0.3 } = {}) {
  const hits = (lines ?? []).filter((l) => l.confidence >= minConfidence && re.test(cleanLabel(l.text)));
  return hits.length === 1 ? hits[0] : null;
}

// Lines in `after` that were not in `before` (same text near the same place): what a click
// made appear, such as a menu.
export function newLines(before, after, { tolerance = 6 } = {}) {
  const same = (a, b) =>
    ocrKey(a.text) === ocrKey(b.text) && Math.abs(a.box.x - b.box.x) <= tolerance && Math.abs(a.box.y - b.box.y) <= tolerance;
  return (after ?? []).filter((l) => l.text && !(before ?? []).some((b) => same(l, b)));
}

// The menu item that saves the chat: the one item worded like "Save chat", else the one
// item that says save or export. Never a guess between two.
export function pickSaveItem(items, { specific, any }) {
  const text = (i) => cleanLabel(i.text);
  const exact = items.filter((i) => specific.test(text(i)));
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const loose = items.filter((i) => any.test(text(i)));
  return loose.length === 1 ? loose[0] : null;
}

// The same for rows that already carry their OCR titles (listRows).
export function pickRow(rows, title, mode = 'exact') {
  const titled = (rows ?? []).filter((r) => r.title);
  const strict = titled.find((r) => ocrMatches(r.title, title, 'strict'));
  if (strict) return strict;
  const loose = titled.filter((r) => ocrMatches(r.title, title, mode));
  return loose.length === 1 ? loose[0] : null;
}
