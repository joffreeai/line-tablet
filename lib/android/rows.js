import { parseTime } from '../parse-chat.js';
import { normalizeTitle } from '../text.js';
import { allById, byId, inside } from './layout.js';

// What LINE's lists say, read from the layout: chats, search results and messages. No device needed.
//
// A row has only the fields that were on the screen. `top` and `bottom` are where it lies, and
// undefined where the edge of the list cuts it off: such a row may lack fields.

function place(list, [, top, , bottom]) {
  const [, first, , last] = list.bounds;
  return { ...(top > first ? { top } : {}), ...(bottom < last ? { bottom } : {}) };
}

export const isWhole = (row) => row.top !== undefined && row.bottom !== undefined;

// { name: text of the element with that ID }, without the ones that are not there or empty.
function fields(parts, ids) {
  return Object.fromEntries(
    Object.entries(ids)
      .map(([name, id]) => [name, byId(parts, id)?.text])
      .filter(([, text]) => text),
  );
}

// --- chats ---

const CHAT = { title: 'name', members: 'member_count', when: 'date', preview: 'last_message' };
const FOUND = { title: 'name_text_view', members: 'member_count_text_view', about: 'description_text_view' };
const UNREAD = ['unread_message_count', 'unread_message_count_text_view', 'square_chat_unread_message_count']; // the last is an OpenChat's

function titledRows(screen, listId, rowId, ids) {
  const list = byId(screen, listId);
  if (!list) return [];
  return allById(inside(screen, list), rowId)
    .map((e) => {
      const parts = inside(screen, e);
      const unread = parts.find((part) => UNREAD.includes(part.id))?.text;
      return { ...fields(parts, ids), ...(unread ? { unread } : {}), ...place(list, e.bounds), center: e.center };
    })
    .filter((row) => row.title)
    .map((row) => {
      for (const count of ['members', 'unread']) if (row[count]) row[count] = Number(row[count].replace(/\D/g, '')); // "(73)", "999+"
      return { ...row, title: normalizeTitle(row.title) };
    });
}

// The chat list: { title, members, unread, when, preview }.
export function chatRows(screen) {
  return titledRows(screen, 'chat_list_recycler_view', 'root', CHAT);
}

// One tab of LINE's search: { title, members, unread, about }.
export function foundRows(screen) {
  return titledRows(screen, 'content_recycler_view', 'item_container', FOUND);
}

// Which tab these rows belong to: "Friends" has headings ("Friends 3", "Groups 1"), and a row under "Messages"
// says how many it found. Null for "All", which has headings of every kind. (Where it has found only friends and
// groups, it looks like "Friends" with the first few of each: so read another tab in between.)
export function foundUnder(screen) {
  const headings = allById(inside(screen, byId(screen, 'content_recycler_view')), 'title_text_view');
  if (headings.length) return headings.every((e) => /^(Friends|Groups) /.test(e.text)) ? 'Friends' : null;
  return foundRows(screen).every((row) => / messages? found\.$/.test(row.about)) ? 'Messages' : 'Chats';
}

// --- messages ---

const ROW = 'chat_ui_row_clicktarget'; // an empty element behind each message, as wide as the list
const DAY = 'chat_ui_date_indicator_text';
const UNREAD_MARK = 'chat_ui_message_unread_mark_text';
const SENDER = 'chat_ui_row_sender';
const FACE = 'chat_ui_row_thumbnail';
const TIMES = ['chat_ui_row_timestamp', 'chat_ui_row_system_msg_date'];
const READ_BY = 'chat_ui_row_read_count'; // "Read", or "Read 12" in a group
const REPLIED = ['chat_ui_replied_original', 'chat_ui_row_replied_original']; // with a text, and above a sticker
const GONE = 'chat_ui_unavailable_message'; // a message replied to that LINE no longer shows
const LENGTH = 'chat_ui_row_thumbnail_metadata_text';
const REACTIONS = 'chat_ui_reaction_list_';
const BESIDE = new Set([ROW, SENDER, FACE, ...TIMES, READ_BY, 'chat_ui_row_message_share_button']);

// What a message can be, and the element that shows it, which has its words if there are any.
const KINDS = {
  system: 'chat_ui_row_system_msg_text',
  text: 'chat_ui_message_text',
  file: 'chat_ui_row_file_title',
  video: 'chat_ui_row_video_thumbnail',
  photo: 'chat_ui_row_image',
  sticker: 'chat_ui_row_sticker_view',
};
// The frame around a text and the previews of its links. It is described by the whole text, also when the edge
// of the list leaves only a strip of it.
const TEXT_FRAME = 'chat_ui_row_text_message';
const OF_FILE = 'chat_ui_row_file_'; // its name, size and picture

// The messages on the screen, the oldest first, with the labels of the days between them:
// { kind, text, time, mine, sender, reply, length, readBy, reactions }. A kind this file does not know is "other",
// with all its words, or with those in sight as `part` when it is cut off. A row of which too little is in sight has
// no kind. `length` is that of a video, such as "02:18", `readBy` how many have read one of ours, and `reactions`
// has LINE's name for each.
export function messageRows(screen) {
  const list = byId(screen, 'chathistory_message_list');
  if (!list) return [];
  const groups = [];
  for (const e of inside(screen, list)) {
    if (e.depth === list.depth + 1 && [ROW, DAY, UNREAD_MARK].includes(e.id)) groups.push([e]);
    else groups.at(-1)?.push(e);
  }
  return groups.filter(([first]) => first.id !== UNREAD_MARK).map(([first, ...parts]) => {
    const at = place(list, first.bounds);
    return first.id === DAY ? { kind: 'day', text: first.text, ...at } : message(parts, list, at);
  });
}

// Whether too little of a message has been in sight to say what it is.
export const isStrip = (row) => !row.kind || (row.kind === 'other' && row.text === undefined);

const isReaction = (e) => e.id.startsWith(REACTIONS) || (!e.id && e.desc.endsWith(' reaction on this message.'));

function message(all, list, at) {
  const row = { ...at };
  const parts = all.filter((e) => !isReaction(e));
  const original = parts.find((e) => REPLIED.includes(e.id));
  const quote = original ? [original, ...inside(parts, original)] : [];
  const frame = byId(parts, TEXT_FRAME);
  const [known] = Object.entries(KINDS).find(([, id]) => byId(parts, id)) ?? [];
  const kind = known ?? (frame ? 'text' : parts.some((e) => e.id.startsWith(OF_FILE)) ? 'file' : undefined);
  const words = [...new Set(parts.filter((e) => !BESIDE.has(e.id) && !quote.includes(e)).flatMap((e) => [e.text, e.desc]))].filter(Boolean).join('\n');
  if (kind) Object.assign(row, { kind, ...(frame?.desc ? { text: frame.desc } : {}), ...fields(parts, { text: KINDS[kind], length: LENGTH }) });
  else if (isWhole(row)) Object.assign(row, { kind: 'other', text: words });
  else if (words) Object.assign(row, { kind: 'other', part: words });

  const time = parseTime(parts.find((e) => TIMES.includes(e.id))?.text ?? '');
  if (time) row.time = time;

  const quoted = fields(quote, { sender: 'chat_ui_sender_name', text: 'chat_ui_content_text' });
  const gone = fields(quote, { text: GONE });
  if (quoted.sender && quoted.text) row.reply = quoted; // cut off, it has only one of the two
  else if (gone.text) row.reply = gone;

  const read = byId(parts, READ_BY)?.text;
  if (read) row.readBy = Number(read.replace(/\D/g, '')) || 1;
  const reactions = all.filter((e) => e.id.startsWith(`${REACTIONS}item`)).map((e) => e.desc || 'unnamed');
  if (reactions.length) row.reactions = reactions;

  if (kind === 'system') return row;
  const face = byId(parts, FACE);
  const sender = byId(parts, SENDER)?.text || face?.desc.replace(/'s profile$/, '');
  const body = parts.find((e) => e.depth === parts[0].depth && !BESIDE.has(e.id));
  if (sender) row.sender = sender;
  if (face || sender) row.mine = false;
  else if (body) row.mine = list.bounds[2] - body.bounds[2] < body.bounds[0] - list.bounds[0]; // ours stand on the right
  return row;
}

// --- pages ---

// Not what may change at any time: the preview and the unread messages of a chat, who has read a message, reactions.
const COMPARED = ['kind', 'text', 'time', 'mine', 'sender', 'length', 'title', 'members', 'about'];
const TELLING = 20; // characters: more than these hardly come twice
const NEAR = 12; // pixels: a row this near to where a drag should have put it is in its place
const ROOM = 150; // pixels: a list is hardly ever moved by less

const lines = (row) => new Set((row.text ?? row.part ?? '').split('\n'));

// The same text for two readings of a list that has not moved in between.
export const standing = (rows) => JSON.stringify(rows, [...COMPARED, 'part', 'top', 'bottom']);

// Whether what is in sight of a card that is cut off is also in the whole one.
const isPart = (a, b) => a.text !== undefined || a.part === undefined || b.text === undefined || [...lines(a)].every((line) => lines(b).has(line));

// Whether two readings can be of the same row: they agree in every field that both have. One without a kind is a
// message, of which too little is in sight, and never the label of a day.
function agree(a, b) {
  if ((a.kind === 'day') !== (b.kind === 'day')) return false;
  return isPart(a, b) && isPart(b, a) && COMPARED.every((key) => a[key] === undefined || b[key] === undefined || a[key] === b[key]);
}

// Every place where `page` can stand in `rows`: its first row is rows[at], or stands above all of them when `at` is
// negative. `pairs` are the rows that both have, each as [the one in rows, the one in page].
function places(page, rows) {
  const out = [];
  for (let at = 1 - page.length; at < rows.length; at++) {
    const pairs = page.map((row, i) => [rows[at + i], row]).filter(([known]) => known);
    if (pairs.every(([a, b]) => agree(a, b))) out.push({ at, pairs });
  }
  return out;
}

// Whether pairs that agree have so much in common that this hardly comes twice: the title of a chat, the label of a
// day, or words and times of more than 20 characters, each counted once. LINE's own words ("Lee unsent a message.")
// come often.
function areTelling(pairs) {
  const shared = pairs.filter(([a]) => a.kind !== 'system').flatMap(([a, b]) => {
    const theirs = lines(b);
    return [...[...lines(a)].filter((line) => theirs.has(line)), ...(a.time && b.time ? [a.time] : [])];
  });
  return pairs.some(([a]) => a.title || a.kind === 'day') || [...new Set(shared)].join('').length > TELLING;
}

// Whether pairs that agree can only be the same rows. A day has one label in its chat. Two people can have one name,
// but hardly with the same neighbour.
const areSame = (pairs) => pairs.some(([a]) => a.kind === 'day') || pairs.filter(([a]) => a.title).length > 1;

// How much of its list a row leaves to others.
const room = (row, [first, last]) => last - first - ((row.bottom ?? last) - (row.top ?? first));

// How far a row is from where it should be, after its list has moved down by `moved` pixels. An edge that is cut off
// lies somewhere beyond the edge of the list.
function distance([before, now], moved, [first, last]) {
  const top = (row) => (row.top === undefined ? [-Infinity, first] : [row.top, row.top]);
  const bottom = (row) => (row.bottom === undefined ? [last, Infinity] : [row.bottom, row.bottom]);
  return Math.max(...[top, bottom].map((edge) => {
    const [from, to] = edge(before).map((y) => y + moved);
    const [least, most] = edge(now);
    return Math.max(least - to, from - most);
  }));
}

// How far the rows of two pages are from their places. Only an edge that both pages show can tell, unless a row takes
// up nearly all of the list: then none can stay in sight.
function offPlace(pairs, moved, edges) {
  const tells = ([a, b]) => ['top', 'bottom'].some((edge) => a[edge] !== undefined && b[edge] !== undefined) || Math.min(room(a, edges), room(b, edges)) < ROOM;
  return pairs.some(tells) ? Math.max(...pairs.map((pair) => distance(pair, moved, edges))) : Infinity;
}

// How far down the rows of two pages have gone, by the first edge that both show.
const shift = (pairs) => pairs.flatMap(([a, b]) => [b.top - a.top, b.bottom - a.bottom]).find(Number.isFinite);

// Whether a list can be at its end: nothing of its first row is cut off, or of its last one.
const canBeAtEnd = (page, isDown) => (isDown ? page[0]?.top : page.at(-1)?.bottom) !== undefined;

// Where `page` stands in the page before, whose list has gone down by one of `moves` since, in pixels, or up when they
// are below 0. Null when that is not certain: then rows could be missing between the two. `edges` are the list's top
// and bottom.
//
// It is certain when only one way of laying the two together has every row in its place. (Where some ways have
// telling words, only those count.) At its end a list goes by less than it should. That rules out another way at
// once, but it counts as the place only when the list `isLoaded`: before, a row that grows can look the same.
export function placeAfter(page, before, moves, edges, isLoaded = false) {
  const isDown = moves[0] > 0;
  const isLess = (by) => (isDown ? by >= 0 && by < Math.max(...moves) : by <= 0 && by > Math.min(...moves));
  const isInPlace = (pairs, by) => offPlace(pairs, by, edges) < NEAR;
  const ways = places(page, before).filter(({ at }) => (isDown ? at <= 0 : at >= 0)).map(({ at, pairs }) => {
    const by = shift(pairs);
    return { at, pairs, fits: areSame(pairs) || moves.some((moved) => isInPlace(pairs, moved)), fitsAtEnd: canBeAtEnd(page, isDown) && isLess(by) && isInPlace(pairs, by) };
  });
  const telling = ways.filter(({ pairs }) => areTelling(pairs));
  const [only, another] = (telling.length ? telling : ways).filter(({ fits, fitsAtEnd }) => fits || fitsAtEnd);
  return only && !another && (only.fits || isLoaded) ? only.at : null;
}

// The places in the page before where `page` can hardly be, although their rows agree. With a new row in sight the list
// has moved, by the least of `moves` or more, because what grows only pushes its rows further. At its end, or when a
// shorter drag from before has come late, it can be less.
export function doubtful(page, before, moves) {
  const isDown = moves[0] > 0;
  if (canBeAtEnd(page, isDown)) return [];
  const least = Math.min(...moves.map(Math.abs)) - NEAR;
  return places(page, before)
    .filter(({ at, pairs }) => (isDown ? at < 0 : at + page.length > before.length) && Math.abs(shift(pairs)) < least)
    .map(({ at }) => at);
}

// What is read from `page` on, whose place in the `rows` read so far is not certain: all its rows, where the last page
// stands `at` in them, how many the `first` one had, and the places in `rows` where that one can hardly be.
export const trailFrom = (page, doubts = []) => ({ rows: page, at: 0, first: page.length, doubts });

// The trail with the next page, which stands at `from` in the last one. When that is not certain either, it begins anew.
// The doubts are about the first page, so they end where the last one shares no row with it: all it shows is new.
export function follow(trail, page, from) {
  if (from === null) return trailFrom(page);
  const at = trail.at + from;
  return { rows: put(page, trail.rows, at), at: Math.max(at, 0), first: trail.first, doubts: at < 0 || at >= trail.first ? [] : trail.doubts };
}

// Where `page`, the last one of a trail, stands in all the `rows` read before, or null. All of it has to be known, with
// telling words, in one place only, and the rest of the trail has to fit there too.
export function placeAmong(page, trail, rows) {
  const [only, another] = places(page, rows)
    .filter(({ at, pairs }) => pairs.length === page.length && areTelling(pairs) && canStand(trail.rows, rows, at - trail.at));
  return only && !another && !trail.doubts.includes(only.at - trail.at) ? only.at : null;
}

// Whether `page` can stand at `at` in all the `rows` read so far. If not, the place of a page before was wrong.
export const canStand = (page, rows, at) => places(page, rows).some((place) => place.at === at);

// Where the page stands on which the reading began, which went back for by > 0 and on for by < 0, or null.
export function placeFirst(page, rows, by) {
  const first = by > 0 ? rows.length - page.length : 0;
  return canStand(page, rows, first) ? first : null;
}

// How far to move a list, down for by > 0: less than `by` when its outermost row is tall, so that this row's inner
// edge stays in sight and tells where the next page stands. When the row takes up nearly all of the list, none can.
// Then half as far: when two such moves come at once, the row is still the outermost one on the next page.
export function stepOf(page, by, edges) {
  const outermost = by > 0 ? { ...page[0], top: undefined } : { ...page.at(-1), bottom: undefined };
  const free = room(outermost, edges);
  return free < ROOM ? by / 2 : Math.sign(by) * Math.min(Math.abs(by), free);
}

// `rows` with those of `page`, which stands at `at`.
export function put(page, rows, at) {
  const first = Math.min(at, 0);
  const length = Math.max(rows.length, at + page.length) - first;
  return Array.from({ length }, (_, i) => unite(rows[first + i], page[first + i - at]));
}

// Two readings of a row as one. One that was cut off may lack fields, so both give theirs.
function unite(a, b) {
  if (!a || !b) return a ?? b;
  if (isWhole(a)) return { ...b, ...a };
  const [upper, lower] = b.bottom === undefined ? [b, a] : [a, b];
  return { ...a, ...b, ...(a.part && b.part ? { part: [...new Set([...lines(upper), ...lines(lower)])].join('\n') } : {}) };
}

// The rows of `now` that were not there `before`, when the list only grows at its end. Where equal messages leave a
// choice, it is the one that moves them least. When an old row has changed since (a message was unsent, "Today" became
// "Yesterday"), only those count that are like none of the old ones.
export function newRows(before, now) {
  const step = ({ pairs }) => Math.abs(shift(pairs) ?? 0);
  const [first, ...rest] = places(now, before).filter(({ at }) => at >= 0 && at + now.length >= before.length);
  if (!first) return now.filter((row) => !before.some((old) => old.kind && agree(old, row)));
  return now.slice(before.length - rest.reduce((a, b) => (step(b) < step(a) ? b : a), first).at);
}

// --- days ---

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// The date of one of LINE's labels ("Today", "Yesterday", "Fri, Dec 25", "12/25", "Dec 25, 2026"), or null.
// Without a year it is the last such day up to today, a date such as "2026-12-27".
export function dateOf(label, today) {
  if (label === 'Today') return today;
  if (label === 'Yesterday') return new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const named = label.match(/^(?:[A-Z][a-z]{2}, )?([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))?$/);
  const numbered = label.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
  const [month, day, year] = named ? [MONTHS.indexOf(named[1]) + 1, named[2], named[3]] : (numbered?.slice(1) ?? []);
  if (!Number(month)) return null;
  if (year) return isoDate(year, month, day);
  const thisYear = Number(today.slice(0, 4));
  const date = isoDate(thisYear, month, day);
  return date > today ? isoDate(thisYear - 1, month, day) : date;
}

// The date, and the time if there is one, of a label in the chat list: "9:50 PM" (today), "Yesterday", "12/25".
export function whenOf(label, today) {
  const time = parseTime(label);
  return time ? { date: today, time } : { date: dateOf(label, today) ?? label };
}

// The messages of `rows` with their dates in place of the day labels, and each with its sender: LINE names one only
// at the first of the messages that somebody sends within a minute. A date is missing for those above the first label.
export function dated(rows, today) {
  let date;
  let last = null; // the message right before
  const out = [];
  for (const { top, bottom, part, ...row } of rows) {
    if (row.kind === 'day') {
      date = dateOf(row.text, today) ?? row.text;
      last = null;
      continue;
    }
    const goesOn = row.mine === false && !row.sender && row.time && last?.mine === false && last.time === row.time;
    if (goesOn && last.sender) row.sender = last.sender;
    out.push({ ...(date ? { date } : {}), kind: 'other', ...(part ? { text: part } : {}), ...row });
    last = row;
  }
  return out;
}
