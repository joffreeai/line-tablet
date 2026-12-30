import { editDistance } from './file-bubble.js';
import { ocrKey, ocrMatches } from './ocr.js';
import { SEARCH_ROWS, TEXT } from './ui-map.js';

// The rows of a chat-list search, read from the screen. LINE 26.6 draws a search as sections
// ("Chats 8", then "Messages 13"); each row is a picture with the chat's name on the first line
// of a text column. Its accessibility rows come and go, and the element under a row has no
// role (29 Nov 2026), so the rows are worked out from the text OCR found in the
// list. Pure: lines are OCR lines in screen points, listFrame is the chat list's frame.

// The section a header names, or null when the text is no header. OCR slips in a header too
// ("Messaces 1/", "Messag9s 3": 27 Dec 2026), and a header that is missed puts its rows under
// the section above it. So a word of the right length, one character off, counts when a number
// follows it.
function headerSection(text) {
  if (TEXT.chatsSection.test(text)) return 'chats';
  if (TEXT.messagesSection.test(text)) return 'messages';
  if (TEXT.searchSection.test(text)) return 'other';
  const word = /^([a-z0-9]+)\s*\d+\W*$/i.exec(text)?.[1].toLowerCase() ?? '';
  const oneOff = (name) => word.length === name.length && [...name].filter((c, i) => c !== word[i]).length === 1;
  return ['chats', 'messages'].find(oneOff) ?? null;
}

// A name as a row shows it: LINE cuts a long one short with an ellipsis (OCR reads "…", "..."
// or ".."), and a group's member count may follow it, "(439)". Quote marks OCR may read
// around a name are dropped.
export function cleanTitle(raw) {
  let title = String(raw ?? '')
    .trim()
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
    .trim();
  let truncated = false;
  const cut = title.search(/\.{2,}|…/);
  if (cut > 0) {
    title = title.slice(0, cut).trim();
    truncated = true;
  }
  let group = false;
  const count = /\s*[（(]\s*\d+\s*[)）]\s*$/.exec(title);
  if (count && count.index > 0) {
    title = title.slice(0, count.index).trim();
    group = true;
  }
  return { title, truncated, group };
}

// Returns { rows, more, none, sections }: rows in screen order, each { section ('chats',
// 'messages', 'other', or 'unknown' when the list shows no sections), title, truncated, group,
// point (where its name is, to click), box (the name's OCR box) }; more: a "See more" row is
// on screen; none: LINE says there are no results.
export function rowsFromText(lines, listFrame, cfg = SEARCH_ROWS) {
  const empty = { rows: [], more: false, none: false, sections: [] };
  if (!listFrame?.w || !Array.isArray(lines)) return empty;
  const dx = (l) => l.box.x - listFrame.x;
  const usable = lines.filter(
    (l) =>
      l?.box &&
      String(l.text ?? '').trim() &&
      (l.confidence ?? 1) >= cfg.minConfidence &&
      l.box.y >= listFrame.y - 2 &&
      l.box.y + l.box.h <= listFrame.y + listFrame.h + 2 &&
      dx(l) >= -2 &&
      dx(l) <= listFrame.w,
  );
  const text = (l) => String(l.text).trim();
  const headers = usable
    .filter((l) => dx(l) <= cfg.headerMaxX)
    .map((l) => ({ y: l.box.y, section: headerSection(text(l)) }))
    .filter((h) => h.section)
    .sort((a, b) => a.y - b.y);
  const sectionAt = (y) => {
    let s = headers.length ? 'other' : 'unknown';
    for (const h of headers) if (h.y <= y + 1) s = h.section;
    return s;
  };
  const more = usable.some((l) => TEXT.seeMore.test(text(l)));
  const none = usable.some((l) => TEXT.noResults.test(text(l)));
  // "No results found." comes under the query in quotes ('Sample Person 甲'),
  // which is no row.
  if (none) return { rows: [], more: false, none: true, sections: headers.map((h) => h.section) };

  const column = usable
    .filter((l) => dx(l) >= cfg.textMinX && dx(l) <= cfg.textMaxX && !TEXT.seeMore.test(text(l)) && !TEXT.noResults.test(text(l)))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const clusters = [];
  for (const l of column) {
    const last = clusters[clusters.length - 1];
    const section = sectionAt(l.box.y);
    if (!last || l.box.y - last.lines[last.lines.length - 1].box.y > cfg.rowGap || section !== last.section) {
      clusters.push({ section, lines: [l] });
    } else {
      last.lines.push(l);
    }
  }

  const rows = clusters.slice(0, cfg.maxRows).map(({ section, lines: [first] }) => {
    const { title, truncated, group } = cleanTitle(first.text);
    const point = { x: first.box.x + Math.min(first.box.w / 2, 40), y: first.box.y + first.box.h / 2 };
    return { section, title, truncated, group, point, box: first.box };
  });
  return { rows: rows.filter((r) => r.title), more, none, sections: headers.map((h) => h.section) };
}

// A name without the marks at its ends, on both sides of a comparison alike: OCR may read
// stray marks there (a quote, the corner of an icon), and a real "[Team] …" still matches itself.
function bare(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

// A name with slips of OCR inside it. More may slip than in a file name: LINE's own search chose
// these rows by the title, and after such a row the chat's header must show it to the letter. Of a
// name LINE cut short, only what it shows counts.
function nearName(row, want, cfg) {
  const shown = ocrKey(bare(row.title));
  const whole = row.truncated ? want.slice(0, shown.length) : want;
  const slips = Math.min(cfg.maxSlips, Math.floor([...whole].length / cfg.charsPerSlip));
  return slips > 0 && editDistance(shown, whole) <= slips;
}

// The row that opens the chat titled `title`. Only rows that list chats by name count: never
// the Messages section, which lists chats whose messages match. A row that reads exactly wins;
// a noisy read, or a name LINE cut short ("Sample Shop Ta…"), counts only when it is the one
// candidate. Last comes the one name with slips of OCR inside it, marked `near`. The chat's
// header title is checked after the click either way; after a `near` row, to the letter.
export function pickSearchRow(rows, title, mode = 'exact', cfg = SEARCH_ROWS) {
  const pool = (rows ?? []).filter((r) => r?.title && (r.section === 'chats' || r.section === 'unknown'));
  const whole = pool.filter((r) => !r.truncated);
  const strict = whole.find((r) => ocrMatches(bare(r.title), bare(title), 'strict'));
  if (strict) return strict;
  const loose = whole.filter((r) => ocrMatches(bare(r.title), bare(title), mode));
  if (loose.length) return loose.length === 1 ? loose[0] : null;
  const want = ocrKey(bare(title));
  const cut = pool.filter((r) => {
    if (!r.truncated) return false;
    const shown = ocrKey(bare(r.title));
    if ([...shown].length < cfg.minPrefix) return false;
    return want.startsWith(shown) || (mode === 'prefix' && shown.startsWith(want));
  });
  if (cut.length || mode !== 'exact') return cut.length === 1 ? cut[0] : null;
  const near = pool.filter((r) => nearName(r, want, cfg));
  return near.length === 1 ? { ...near[0], near: true } : null;
}

// The names a search showed, for an error or a listing: a name LINE cut short ends in "…".
export function shownTitles(rows) {
  return (rows ?? []).filter((r) => r.section === 'chats' || r.section === 'unknown').map((r) => (r.truncated ? `${r.title}…` : r.title));
}
