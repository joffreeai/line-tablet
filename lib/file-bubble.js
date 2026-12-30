import { bare, classifyLine, sideOf, timeOf } from './ocr-read.js';
import { TEXT } from './ui-map.js';

// Did LINE show a bubble for each file sent? Read from OCR lines of the message area (boxes in
// screen points, lib/ocr.js), on my side of the chat (the right): a file bubble shows the file's
// name, with its size or expiry below it; a video shows its length instead, and a picture nothing
// but the time beside it. Pure functions; the command takes the screenshots.

// A file name as OCR may read it: width, case, spaces and punctuation aside, and look-alike
// characters folded together (l, I, 1, | and !; o and 0).
export function looseName(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[|!1il]/g, 'l')
    .replace(/0/g, 'o')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const ELLIPSIS = /…|\.\s?\.\s?\./;
// OCR may read a stray mark or two around a name (the file icon taken for a letter).
const NOISE = 2;
// OCR may also drop, add or change a character inside a name: it has read
// "line-desktop-test.tt" in LINE's Send files dialog. One such slip is allowed per TYPO_SPAN
// letters and digits of the name, MAX_TYPOS at most; a shorter name must read exactly.
const TYPO_SPAN = 12;
const MAX_TYPOS = 2;

// Characters dropped, added or changed to turn one string into the other.
export function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

// `got` reads as `want` with at most `typos` slips inside it, once up to NOISE stray characters
// are taken off its two ends together.
export function closeEnough(got, want, typos) {
  for (let s = 0; s <= NOISE; s++) {
    for (let e = 0; s + e <= NOISE; e++) {
      const core = got.slice(s, got.length - e);
      if (Math.abs(core.length - want.length) <= typos && editDistance(core, want) <= typos) return true;
    }
  }
  return false;
}

// Does `text` (one OCR line, or two lines of one bubble joined) read as the file name `name`?
// Loosely the same, with at most two stray characters around it and a slip of OCR inside a long
// enough name, or cut short the way LINE shortens a long name ("a-long-file-na…me.pdf": the
// start and the end of the name).
export function readsAsName(text, name) {
  const want = looseName(name);
  if (want.length < 3) return false;
  const parts = String(text ?? '').split(ELLIPSIS);
  if (parts.length === 2) {
    const head = looseName(parts[0]);
    const tail = looseName(parts[1]);
    for (let k = 0; k <= NOISE; k++) {
      const h = head.slice(k);
      for (let j = 0; j <= NOISE; j++) {
        const t = tail.slice(0, Math.max(0, tail.length - j));
        if (h.length >= 4 && h.length + t.length < want.length && want.startsWith(h) && want.endsWith(t)) return true;
      }
    }
    return false;
  }
  const got = looseName(text);
  if (got === want || (got.length - want.length <= NOISE && got.includes(want))) return true;
  const typos = Math.min(MAX_TYPOS, Math.floor(want.length / TYPO_SPAN));
  return typos > 0 && closeEnough(got, want, typos);
}

// My lines of message text (the right side; not times, read marks or dates, nor the actions
// LINE 26.6 shows under the newest file), top to bottom.
function myTextLines(lines, frame) {
  return (lines ?? [])
    .filter(
      (l) =>
        l?.text?.trim() &&
        l.box &&
        classifyLine(l, frame) === 'text' &&
        sideOf(l.box, frame) === 'right' &&
        !TEXT.fileActions.test(l.text.trim()),
    )
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
}

// What each of my lines may say: itself, and itself with the next line of the same bubble (a
// long name may wrap onto a second line).
function readings(mine) {
  return mine.map((l, i) => {
    const next = mine[i + 1];
    const wraps = next && next.box.y - (l.box.y + l.box.h) <= 0.9 * l.box.h && Math.abs(next.box.x - l.box.x) <= 12;
    return wraps ? [l.text, `${l.text}${next.text}`] : [l.text];
  });
}

const hits = (rs, name) => rs.filter((texts) => texts.some((t) => readsAsName(t, name))).length;

// My time labels (the right side): LINE draws one beside the bottom of each of my bubbles.
function myTimeLines(lines, frame) {
  return (lines ?? []).filter((l) => l?.text?.trim() && l.box && classifyLine(l, frame) === 'time' && sideOf(l.box, frame) === 'right');
}

// The time of the bubble whose first line is `line`: the nearest time label left of the bubble,
// from that line down to the bubble's bottom (LINE 26.6: 48 to 60 points below a file's name).
// "HH:MM", or null.
function bubbleTime(line, times, reach = 80) {
  const near = times
    .filter((t) => t.box.y >= line.box.y - 4 && t.box.y <= line.box.y + reach && t.box.x + t.box.w <= line.box.x + 4)
    .sort((a, b) => a.box.y - b.box.y);
  return near.length ? timeOf(near[0].text) : null;
}

// How many of my bubbles read as `name` and show one of `minutes` as their time.
function timedHits(mine, times, name, minutes) {
  return readings(mine).filter((texts, i) => texts.some((t) => readsAsName(t, name)) && minutes.includes(bubbleTime(mine[i], times))).length;
}

const pad2 = (n) => String(n).padStart(2, '0');

// The minutes ("HH:MM", local time) LINE may show beside a message sent between `from` and `to`
// (seconds): those minutes and the ones before and after them, since a send can fall on either
// side of a minute's turn. For an upload that took from 9:41 PM to 9:43 PM, LINE showed 9:42 PM.
export function minutesAround(from, to = from) {
  const minutes = new Set();
  for (let s = from - 60; s < to + 120; s += 60) {
    const t = new Date(Math.min(s, to + 60) * 1000);
    minutes.add(`${pad2(t.getHours())}:${pad2(t.getMinutes())}`);
  }
  return [...minutes];
}

// For each file name: is there a new bubble with it? `before` and `after` are OCR lines of the
// message area (before the picker opened, and now); `frame` is the message area. A bubble with
// the name must sit among my newest lines (the bottom of the chat: `perFile` lines per file, a
// name and a line or two under it), and be new: more of my lines read as the name than before,
// or none of my newest lines read as it before, or (with `sentAt`, the minutes the send may
// show: minutesAround) more bubbles with the name show one of those minutes than before. The
// last one decides when the same name was sent before: as the new bubble comes in at the
// bottom, the old one may scroll out at the top, and the counts tie (seen on 29 Nov 2026).
// Returns { seen, missing } (names).
export function fileBubbles(before, after, frame, names, { perFile = 3, sentAt = null } = {}) {
  const zone = perFile * names.length + 1;
  const mineBefore = myTextLines(before, frame);
  const mineAfter = myTextLines(after, frame);
  const was = readings(mineBefore);
  const now = readings(mineAfter);
  const timesBefore = sentAt ? myTimeLines(before, frame) : [];
  const timesAfter = sentAt ? myTimeLines(after, frame) : [];
  const seen = [];
  const missing = [];
  for (const name of names) {
    const newest = hits(now.slice(-zone), name) > 0;
    const counted = hits(now, name) > hits(was, name) || hits(was.slice(-zone), name) === 0;
    const timed = Boolean(sentAt) && timedHits(mineAfter, timesAfter, name, sentAt) > timedHits(mineBefore, timesBefore, name, sentAt);
    (newest && (counted || timed) ? seen : missing).push(name);
  }
  return { seen, missing };
}

// A video LINE can play stands in the chat as its first picture: its length in the middle
// ("02:18"), my time label beside its bottom, and no name anywhere (LINE 26.7, 27
// Dec 2026). While LINE uploads it there is neither length nor time: a bar under the picture
// says how far it is ("36%"). So a length with a time is a video that has arrived.
const LENGTH = /^(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)$/;
const PERCENT = /^(\d{1,3})\s*%[\s×✕x]*$/i;
// From the length down to the time label: 134 to 138 points for an upright video.
const VIDEO_REACH = 260;

const onMySide = (lines, frame) => (lines ?? []).filter((l) => l?.box && sideOf(l.box, frame) === 'right');

// The length a line shows, in seconds; null for any other text.
export function shownSeconds(text) {
  const m = bare(text).match(LENGTH);
  return m ? (Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3]) : null;
}

// LINE shows whole seconds: 58.4 s reads "00:58".
const sameLength = (a, b) => a !== null && Math.abs(a - b) < 1;

// How many of my videos are `seconds` long and show one of `minutes` as their time.
function videoHits(lines, frame, seconds, minutes) {
  const times = myTimeLines(lines, frame);
  return onMySide(lines, frame).filter((l) => sameLength(shownSeconds(l.text), seconds) && minutes.includes(bubbleTime(l, times, VIDEO_REACH))).length;
}

// A picture stands in the chat as itself, and the pictures of one send as one album: no name, no
// length, only my time label beside the bottom (LINE 26.7, 28 Dec 2026). What tells
// such a bubble from a message is LINE's row of actions right under it (TEXT.fileActions), which
// a file and a video have too, and a message never.
const PICTURE = /\.(?:jpe?g|png|gif|bmp|webp|hei[cf]|tiff?)$/i;
// From the bottom of the time label down to that row: 10 to 13 points.
const ACTIONS_REACH = 30;

// How many of my bubbles with that row show `minute` as their time. The row starts right of my
// label; under a picture of theirs, it ends left of their label.
function rowedBubbles(lines, frame, minute) {
  const read = (lines ?? []).filter((l) => l?.text?.trim() && l.box);
  const rows = read.filter((l) => TEXT.fileActions.test(l.text.trim()));
  const hasRow = ({ box: t }) => rows.some(({ box: r }) => r.x >= t.x + t.w - 4 && r.y >= t.y + t.h - 2 && r.y <= t.y + t.h + ACTIONS_REACH);
  return read.filter((l) => classifyLine(l, frame) === 'time' && timeOf(l.text) === minute && hasRow(l)).length;
}

// Have this send's pictures arrived? They have when more bubbles with a row of actions are new
// than the `others`, this send's files that LINE shows by name or length. New ones are counted
// minute by minute, since an older bubble may scroll out as the new one comes in.
function picturesArrived(before, after, frame, minutes, others) {
  const fresh = minutes.map((m) => Math.max(0, rowedBubbles(after, frame, m) - rowedBubbles(before, frame, m)));
  return fresh.reduce((n, k) => n + k, 0) > others;
}

// Has every file arrived? `files`: { name, seconds } (a video's length, lib/video-length.js; null
// for any other file). A file counts by its name (fileBubbles); a video also by its length and a
// time among `sentAt`, when there are more of those than before: one more for each video of that
// length; and pictures, all of them together, by picturesArrived. Returns { seen, missing, videos,
// pictures } (names; `videos` and `pictures`: those LINE shows as such, without a name).
export function sentBubbles(before, after, frame, files, { sentAt }) {
  const names = files.map((f) => f.name);
  const named = fileBubbles(before, after, frame, names, { sentAt }).seen;
  const arrived = ({ name, seconds }) => {
    if (!seconds || named.includes(name)) return false;
    const alike = files.filter((f) => f.seconds && sameLength(f.seconds, seconds)).length;
    return videoHits(after, frame, seconds, sentAt) - videoHits(before, frame, seconds, sentAt) >= alike;
  };
  const videos = files.filter(arrived).map((f) => f.name);
  const unnamed = names.filter((n) => PICTURE.test(n) && !named.includes(n));
  const pictures = unnamed.length && picturesArrived(before, after, frame, sentAt, named.length + videos.length) ? unnamed : [];
  const seen = names.filter((n) => [named, videos, pictures].some((found) => found.includes(n)));
  return { seen, missing: names.filter((n) => !seen.includes(n)), videos, pictures };
}

// How far LINE's upload is, in percent: the lowest "36%" on my side, when there are more of them
// than before the send. Null when LINE shows no upload.
export function uploadPercent(before, after, frame) {
  const shown = (lines) => onMySide(lines, frame).filter((l) => PERCENT.test(bare(l.text)));
  const now = shown(after).sort((a, b) => a.box.y - b.box.y);
  return now.length > shown(before).length ? Number(bare(now.at(-1).text).match(PERCENT)[1]) : null;
}
