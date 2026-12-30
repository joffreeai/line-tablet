// Parse a chat saved out of LINE ("Save chat") into messages.
//
// Three layouts are known. All have date lines, then one line per message:
//   tsv     "time<TAB>sender<TAB>text", multi-line text in double quotes ("" is a quote)
//   bracket "[time] sender: text"
//   space   "time sender text", with plain spaces (LINE 26.5 for Mac, 15 Nov 2026);
//           multi-line text simply continues on the next lines
// The first message line decides the layout. Lines that fit nothing are counted, never
// guessed at. When nothing fits, the result is { format: 'unknown', messages: [] } and callers
// use the raw text.
//
// In the space layout a sender's name may itself hold spaces, so the split is approximate:
// a name the caller knows (the chat title) is matched first; other names are the words that
// every message from that sender starts with (at most four), or else the first word.

const TIME = /^(?:(AM|PM|上午|下午|午前|午後)\s?)?(\d{1,2}):(\d{2})(?:\s?(AM|PM))?$/i;
const DATE_YMD = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:\s*[(（][^)）]{1,12}[)）]|\s+\p{L}{2,12})?\.?$/u;
const DATE_CJK = /^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*[(（][^)）]{1,12}[)）]|\s*\p{L}{1,6})?$/u;
const DATE_US = /^(?:\p{L}{2,12},?\s+)?(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s*[(（][^)）]{1,12}[)）]|\s+\p{L}{2,12})?$/u;
const META = /^(\[LINE\]|Saved on:|儲存日期|保存日時|聊天記錄|Chat history)/i;
const BRACKET = /^\[([^\]]{1,40})\]\s+(.+?):\s(.*)$/;
// A message line in the space layout: the time (AM/PM in capitals only, so a name such as
// "Amy" stays a name), one or more spaces, then the sender and the text.
const SPACED = /^((?:(?:AM|PM|上午|下午|午前|午後) ?)?\d{1,2}:\d{2}(?: ?(?:AM|PM))?) +(\S.*)$/;
const MAX_NAME_WORDS = 4;

function pad(n) {
  return String(n).padStart(2, '0');
}

export function parseTime(s) {
  const m = String(s).trim().match(TIME);
  if (!m) return null;
  let h = Number(m[2]);
  const min = Number(m[3]);
  const marker = (m[1] || m[4] || '').toUpperCase();
  if (h > 23 || min > 59) return null;
  if (marker) {
    if (h < 1 || h > 12) return null;
    const pm = marker === 'PM' || marker === '下午' || marker === '午後';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  return `${pad(h)}:${pad(min)}`;
}

export function parseDate(s) {
  const t = String(s).trim();
  let m = t.match(DATE_YMD) || t.match(DATE_CJK);
  let y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = t.match(DATE_US))) [, mo, d, y] = m;
  else return null;
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

function closesQuote(s) {
  const m = s.match(/"+$/);
  return Boolean(m) && m[0].length % 2 === 1;
}

function unquote(text, lines, i) {
  // text starts with a quote; take lines until the closing quote.
  let buf = text.slice(1);
  let j = i;
  while (!closesQuote(buf) && j + 1 < lines.length) {
    j += 1;
    buf += `\n${lines[j]}`;
  }
  if (!closesQuote(buf)) return null;
  return { text: buf.slice(0, -1).replace(/""/g, '"'), last: j };
}

// Split "sender text" for the space layout (see the top of this file). `rest` is what follows
// the time on each message line; known names win, longest first.
export function splitSenders(rests, names = []) {
  const known = [...new Set(names.map((n) => String(n ?? '').trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const out = rests.map((rest) => {
    const name = known.find((n) => rest === n || rest.startsWith(`${n} `));
    return name ? { sender: name, text: rest.slice(name.length + 1) } : null;
  });
  const groups = new Map();
  rests.forEach((rest, i) => {
    if (out[i]) return;
    const first = rest.split(' ')[0];
    groups.set(first, [...(groups.get(first) ?? []), i]);
  });
  for (const [first, idx] of groups) {
    let name = first;
    if (idx.length > 1) {
      for (let words = 2; words <= MAX_NAME_WORDS; words++) {
        const longer = rests[idx[0]].split(' ').slice(0, words).join(' ');
        if (longer.split(' ').length < words || !idx.every((i) => rests[i].startsWith(`${longer} `))) break;
        name = longer;
      }
    }
    for (const i of idx) out[i] = { sender: name, text: rests[i].slice(name.length + 1) };
  }
  return out;
}

// `names`: senders the caller knows by name (the chat title), for the space layout.
export function parseChatText(raw, { names = [] } = {}) {
  const lines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const messages = [];
  let date = null;
  let format = null;
  let unparsed = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    const tab = line.split('\t');
    if ((format === null || format === 'tsv') && tab.length >= 3 && parseTime(tab[0]) !== null) {
      let text = tab.slice(2).join('\t');
      if (text.startsWith('"')) {
        const q = unquote(text, lines, i);
        if (q) {
          text = q.text;
          i = q.last;
        }
      }
      messages.push({ date, time: parseTime(tab[0]), sender: tab[1].trim() || null, text });
      format = 'tsv';
      continue;
    }

    const b = line.match(BRACKET);
    if ((format === null || format === 'bracket') && b && parseTime(b[1]) !== null) {
      messages.push({ date, time: parseTime(b[1]), sender: b[2].trim(), text: b[3] });
      format = 'bracket';
      continue;
    }

    const d = parseDate(line);
    if (d) {
      date = d;
      continue;
    }
    if (META.test(line.trim())) continue;

    const s = line.includes('\t') ? null : line.match(SPACED);
    if ((format === null || format === 'space') && s && parseTime(s[1]) !== null) {
      messages.push({ date, time: parseTime(s[1]), rest: s[2], text: '' });
      format = 'space';
      continue;
    }

    if (messages.length > 0) {
      // A line without a time continues the message above (unquoted multi-line text).
      messages[messages.length - 1].text += `\n${line}`;
    } else {
      unparsed += 1;
    }
  }

  if (messages.length === 0) return { format: 'unknown', messages: [], unparsedLines: unparsed };
  if (format === 'space') {
    const split = splitSenders(
      messages.map((m) => m.rest),
      names,
    );
    messages.forEach((m, i) => {
      messages[i] = { date: m.date, time: m.time, sender: split[i].sender, text: split[i].text + m.text };
    });
  }
  return { format, messages, unparsedLines: unparsed };
}
