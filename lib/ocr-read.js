import { parseDate, parseTime } from './parse-chat.js';
import { TEXT } from './ui-map.js';

// `read --ocr`: messages read from a picture of the message area. Approximate by design:
// bubbles on the left are from them, on the right from me; times and date separators are
// kept as LINE shows them. Images and stickers have no text, so they are missing.

// 'Read' (with a count in groups) beside the time of my messages.
const READ_PREFIX = /^(read|已讀|既読)\s*(\d+\s+)?/i;
// What OCR may read beside a small label: the edge of a button, the end of a bar, a play sign
// ("9:19 PM|", "• 61%": 27 Dec 2026).
const STRAY = /^[\s|｜•·■→>▶►]+|[\s|｜•·■→>▶►]+$/g;
// A centred line that names a day: 11/13, 11.13, 11月13日, Nov 13, or a weekday with a number.
const DATE_HINT = /\d{1,2}[/.月]\d{1,2}|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b.*\d|星期|週/i;

// A small label's own text, without the stray marks around it.
export function bare(text) {
  return String(text ?? '').replace(STRAY, '');
}

// The clock time a line shows ("HH:MM"), with or without a read mark; null for any other text.
export function timeOf(text) {
  const label = bare(text);
  return parseTime(label) ?? parseTime(label.replace(READ_PREFIX, ''));
}

// What one OCR line is: a time, a read mark, a date or notice (centred), or message text.
export function classifyLine(line, frame) {
  const text = line.text.trim();
  if (TEXT.readMark.test(text)) return 'read';
  if (timeOf(text) !== null) return 'time';
  const mid = frame.x + frame.w / 2;
  const centred = Math.abs(line.box.x + line.box.w / 2 - mid) <= frame.w * 0.08 && line.box.w <= frame.w * 0.6;
  if (centred) return TEXT.dayWord.test(text) || parseDate(text) || DATE_HINT.test(text) ? 'date' : 'notice';
  return 'text';
}

// Which side of the message area a line sits on: 'left' (theirs) or 'right' (mine).
export function sideOf(box, frame) {
  return box.x - frame.x <= frame.x + frame.w - (box.x + box.w) ? 'left' : 'right';
}

// lines: OCR lines in screen points ({ text, confidence, box }); frame: the message area.
// title: the chat title; in a 1:1 chat (no member count) left bubbles are named after it.
export function messagesFromOcr(lines, frame, { title = null, minConfidence = 0.3 } = {}) {
  const items = (lines ?? [])
    .filter((l) => l.text && l.text.trim() && l.confidence >= minConfidence)
    .map((l) => ({ ...l, text: l.text.trim(), kind: classifyLine(l, frame) }))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

  const out = [];
  const times = [];
  let date = null;
  let cur = null;
  for (const it of items) {
    if (it.kind === 'read') continue;
    if (it.kind === 'time') {
      times.push(it);
      continue;
    }
    if (it.kind === 'date' || it.kind === 'notice') {
      if (it.kind === 'date') date = it.text;
      else out.push({ date, time: null, sender: 'notice', text: it.text });
      cur = null;
      continue;
    }
    const side = sideOf(it.box, frame);
    const bottom = it.box.y + it.box.h;
    // The next line of the same bubble: same side, same left edge, no bubble gap in between.
    if (cur && cur.side === side && it.box.y - cur.bottom <= 0.9 * it.box.h && Math.abs(it.box.x - cur.left) <= 12) {
      cur.text += `\n${it.text}`;
      cur.bottom = bottom;
      cur.right = Math.max(cur.right, it.box.x + it.box.w);
      continue;
    }
    cur = { side, date, left: it.box.x, right: it.box.x + it.box.w, bottom, text: it.text, time: null };
    out.push(cur);
  }

  // A time sits beside its bubble's bottom: right of theirs, left of mine.
  for (const t of times) {
    const tb = t.box.y + t.box.h;
    const best = out
      .filter((b) => b.side && !b.time && Math.abs(tb - b.bottom) <= 22)
      .filter((b) => (b.side === 'left' ? t.box.x >= b.right - 4 : t.box.x + t.box.w <= b.left + 4))
      .sort((a, b) => Math.abs(tb - a.bottom) - Math.abs(tb - b.bottom))[0];
    if (best) best.time = bare(t.text).replace(READ_PREFIX, '');
  }

  const oneToOne = Boolean(title) && !/[(（]\d+[)）]\s*$/.test(title);
  return out.map((b) => {
    if (!b.side) return b;
    const sender = b.side === 'right' ? 'me' : oneToOne ? title : 'them';
    return { date: b.date, time: b.time, sender, text: b.text };
  });
}
