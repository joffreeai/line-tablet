import fs from 'node:fs';
import path from 'node:path';
import { LineError } from '../errors.js';
import { shownSeconds } from '../file-bubble.js';
import { stampedName } from '../logdir.js';
import { compareText, normalizeTitle } from '../text.js';
import { nowSeconds, sleepMs } from '../time.js';
import { LINE_PACKAGE } from './device.js';
import { allById, byDesc, byId, byText, elements, inside, isUpright } from './layout.js';
import { canStand, chatRows, dated, doubtful, follow, foundRows, foundUnder, isStrip, messageRows, newRows, placeAfter, placeAmong, placeFirst, put, standing, stepOf, trailFrom } from './rows.js';
import { LOGIN } from './sign-in.js';

// LINE's screens on the tablet, held upright: the chat list on the left, the open chat on the right.
// Every step looks at the screen, taps what leads on, and looks again until the screen shows what
// should come of it. LINE is in English there, so the words below are LINE's.

const PICKERS = ['com.android.documentsui', 'com.google.android.documentsui']; // Android's own window for choosing a file

const ID = {
  chats: 'chat_list_recycler_view',
  tabs: 'bnb_button_clickable_area',
  searchBar: 'main_tab_search_bar_hint_text',
  query: 'input_text',
  results: 'content_recycler_view',

  // the open chat
  title: 'header_title',
  messages: 'chathistory_message_list',
  newest: 'chat_ui_scroll_to_bottom_button',
  field: 'chat_ui_message_edit',
  keyboard: 'chat_ui_oa_bottombar_keyboard_button', // an official account's menu can stand in place of the field
  send: 'chat_ui_send_button_image',
  attach: 'chathistory_attach_button',
  attachItem: 'chat_ui_attach_item_text',
  gallery: 'chat_ui_gallery_button',
  picture: 'chat_ui_gallery_item_checkbox_content',
  length: 'chat_ui_gallery_item_video_duration_text',
  picked: 'chat_ui_attach_gallery_send_button_count_text',
  original: 'chat_ui_attach_gallery_original_button',
  sendPicture: 'chat_ui_attach_gallery_send_button',

  // LINE's questions
  question: 'common_dialog_content_text',
  yes: 'common_dialog_ok_btn',
  no: 'common_dialog_cancel_btn',

  // the page for a person's LINE ID
  personName: 'addfriend_name',
  personIsFriend: 'addfriend_already_friend',
  personButton: 'addfriend_add_button',
};

const TAP_AGAIN = 12; // seconds until a tap that led nowhere is repeated
const LOOKS = 15; // at least so many before something counts as missing: on a busy Mac a single one can take 15 seconds
const DRAG = 700; // how far a list is moved for its next page: less than a screen, so that pages overlap
const DRAG_LOSS = 13; // pixels of it that go by before the list follows: 8 to 18, as seen in LINE on 28 Dec 2026
const SHORT_DRAG = 150; // for another try: also when the first one still comes, the next page overlaps with this one
const MORE_PAGES = 10; // to find the day of the oldest message wanted
const TURNS = 30; // without a new row, to find out where a page stands
const READING = 300; // seconds for the older messages of a chat

// LINE plays a longer video in no chat: "You can only send videos up to 5 minutes long."
export const LONGEST_VIDEO = 300;

// The open chat's part of the screen.
function chatPane(screen) {
  const messages = byId(screen, ID.messages);
  return messages ? screen.filter((e) => e.window === messages.window) : [];
}

export function openTitle(screen) {
  return normalizeTitle(byId(chatPane(screen), ID.title)?.text) || null;
}

// What LINE shows for a link to an account: an official account's chat, when it is a friend; a web page,
// when it is not; a page of its own for a person; and `nobody`, its words when there is no such account.
// `button` opens the chat, or adds the friend.
export function accountOn(screen) {
  const title = openTitle(screen);
  if (title) return { name: title, friend: true };
  const nobody = byText(screen, /^(User not found\.$|This profile can't be displayed )/)?.text;
  if (nobody) return { nobody };
  const add = byText(screen, 'Add as friend');
  const page = byText(screen, / \| LINE Official Account$/)?.text;
  if (add && page) return { name: page.split(' | ')[0], friend: false, button: add };
  const button = byId(screen, ID.personButton);
  const name = byId(screen, ID.personName)?.text;
  return button && name ? { name, friend: Boolean(byId(screen, ID.personIsFriend)), button } : null;
}

// The top and the bottom of a list.
function edgesOf(screen, listId) {
  const [, top, , bottom] = byId(screen, listId).bounds;
  return [top, bottom];
}

// The button that opens the ways to attach something, unless they are showing.
function attachButton(screen) {
  const button = byId(screen, ID.attach);
  return button?.desc === 'Close plus menu' ? null : button;
}

const inPicker = (screen) => screen.filter((e) => e.picker);

// The file in the tablet's outbox, once Android's window shows that folder with nothing else in it.
function fileInOutbox(screen, name) {
  const window = inPicker(screen);
  const files = allById(window, 'title');
  return byText(window, 'Files in line-send') && files.length === 1 && files[0].text.normalize('NFC') === name ? files[0] : null;
}

// What leads from the open chat to the outbox. Android's window opens where it was used last, so after
// the first time that is the outbox.
function towardsOutbox(screen) {
  const window = inPicker(screen);
  if (!window.length) return byText(allById(screen, ID.attachItem), 'Files') ?? attachButton(screen);
  const row = (name) => byText(allById(window, 'title'), name);
  const storage = row(/^(Android SDK|sdk_gphone)/); // the tablet's own, under the name of its model
  return row('line-send') ?? row('Download') ?? storage ?? byDesc(window, 'Show roots');
}

// Whether a tab of the search says that it found nothing. "Friends" can offer to look for a LINE ID instead.
function foundNothing(screen, tab) {
  return byText(screen, tab === 'Friends' ? /^(No results found\.$|Search for LINE ID )/ : 'No results found.');
}

// Whether LINE shows this length ("00:58") for a video of so many seconds. It leaves out the part of a second,
// and the video that it makes of ours can be a little shorter.
function isLength(text, seconds) {
  const shown = shownSeconds(text);
  return shown !== null && Math.abs(shown - seconds) < 1.5;
}

// Whether LINE's gallery holds this photo or video and nothing else. It names no files, but tells a video's length.
function isAlone(screen, { seconds }) {
  const length = byId(screen, ID.length)?.text;
  return allById(screen, ID.picture).length === 1 && (seconds ? isLength(length, seconds) : !length);
}

// How long a file may take to go out, at a slow 250 kB a second. LINE also encodes a video anew before it
// uploads it, which took about its own length on a quiet Mac.
function sendSeconds({ size, seconds }) {
  return 120 + size / 250_000 + 6 * (seconds ?? 0);
}

// Minutes from `clock` ("2026-12-27 21:49") to the time of a message ("21:50").
function minutesSince(clock, time) {
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  return (minutes(time) - minutes(clock.slice(11)) + 1440 + 720) % 1440 - 720;
}

export class Line {
  constructor(device, { logDir = null, now = nowSeconds, sleep = sleepMs } = {}) {
    Object.assign(this, { device, logDir, now, sleep });
  }

  // --- looking and tapping ---

  // What LINE shows, and Android's window for choosing a file. On a busy Mac Android puts a box of its own over
  // them: an app "isn't responding", which gets more time, or one "keeps stopping", where the box only has to go.
  look() {
    let windows;
    try {
      windows = this.device.layout();
    } catch (e) {
      if (e.code === 'TIMEOUT') return [];
      throw e;
    }
    if (!isUpright(windows)) { // Google's layout tool lets go of the rotation whenever it starts or ends
      this.device.rotate(1);
      return [];
    }
    const box = elements(windows, 'android');
    const button = byId(box, 'aerr_wait') ?? byId(box, 'aerr_close');
    if (button) this.device.tap(button.center);
    return [...elements(windows, LINE_PACKAGE), ...PICKERS.flatMap((name) => elements(windows, name)).map((e) => ({ ...e, picker: true }))];
  }

  // Looks until `find` returns something, and returns that. Meanwhile it taps what `next` returns, and
  // taps it again when nothing came of it: only for taps that may happen twice. When time runs out it
  // is an error, or null without `wanted`.
  reach(wanted, find, { next = () => null, seconds = 40 } = {}) {
    const end = this.now() + seconds;
    let last = {};
    for (let looks = 1; ; looks++) {
      const screen = this.look();
      const found = find(screen);
      if (found) return found;
      if (byId(screen, 'login')) throw this.lost(wanted);
      const target = next(screen);
      if (target) {
        const name = target.id + target.desc + target.text;
        if (last.name !== name || this.now() - last.at > TAP_AGAIN) {
          this.device.tap(target.center);
          last = { name, at: this.now() };
        }
      }
      if (looks >= LOOKS && this.now() > end) {
        if (wanted) throw this.lost(wanted);
        return null;
      }
      this.sleep(200);
    }
  }

  // The screen, once `read` gets the same rows from it twice in a row, or none at all four times: rows may
  // still be coming, and the page before may still be going. `read` returns null for a screen that is not
  // the one wanted.
  settled(wanted, read, options) {
    let before = null;
    let times = 0;
    return this.reach(wanted, (screen) => {
      const rows = read(screen);
      const now = JSON.stringify(rows);
      times = now === before ? times + 1 : 1;
      before = now;
      return rows && times >= (rows.length ? 2 : 4) && screen;
    }, options);
  }

  // The error for a screen that does not show what was expected.
  lost(wanted) {
    const front = this.device.frontActivity();
    if (LOGIN.test(front)) return new LineError('TABLET_SIGNED_OUT', 'LINE is signed out on the tablet');
    return new LineError('TABLET_SCREEN', `LINE did not show ${wanted}`, { front, ...this.picture() });
  }

  // A picture of the screen in the log dir, for whoever looks at what went wrong.
  picture() {
    if (!this.logDir) return {};
    const file = path.join(this.logDir, stampedName('tablet', 'png'));
    fs.writeFileSync(file, this.device.screenshot(), { mode: 0o600 });
    return { screenshot: file };
  }

  // --- finding a chat ---

  // The chat list, with everything else closed.
  home() {
    const open = (wanted) => {
      this.device.openLink('line://nv/chat');
      return this.reach(wanted, (s) => !openTitle(s) && byId(s, ID.chats) && s, { seconds: 120 });
    };
    const screen = open(null);
    if (screen) return screen;
    this.device.endLine(); // after a start on a busy Mac LINE can hang for good
    return open('the chat list');
  }

  // Leaves LINE with no chat open, so that nothing that comes in later is marked as read here. Never
  // an error: what the command did or found matters more, and the next one starts from home() anyway.
  leave() {
    for (const step of [() => this.device.openLink('line://nv/chat'), () => this.device.leaveLine()]) {
      try {
        step();
      } catch {
        // see above
      }
    }
  }

  // The newest chats of the list. It opens none, so nothing is marked as read.
  recentChats(count) {
    this.home();
    let screen = this.settled('the chat list', (s) => byId(s, ID.chats) && chatRows(s));
    // LINE starts at the first unread chat, so go up until nothing moves any more.
    for (let above = { screen }; above; above = this.turn(screen, ID.chats, chatRows, DRAG)) ({ screen } = above);
    return this.pages(screen, ID.chats, chatRows, -DRAG, (rows) => rows.length >= count).rows.slice(0, count);
  }

  // Types into LINE's own search, each time into a new one: an open one can go on showing what it found before.
  search(query) {
    this.home();
    this.reach('its search page', (s) => byId(s, ID.query), {
      next: (s) => byId(s, ID.searchBar) ?? allById(s, ID.tabs).find((e) => e.desc.startsWith('Home tab')),
    });
    this.device.type(ID.query, query);
  }

  // What the search found, by LINE's tabs: "Chats", "Messages", or "Friends" (friends and groups).
  // Returns the rows, and the screen with the last of them.
  results(tab) {
    const chosen = (s) => byDesc(s, tab)?.state.includes('SELECTED');
    const read = (s) => {
      const rows = foundRows(s);
      return chosen(s) && (rows.length ? foundUnder(s) === tab : foundNothing(s, tab)) ? rows : null;
    };
    const screen = this.settled(`the results under ${tab}`, read, { next: (s) => (chosen(s) ? null : byDesc(s, tab)) });
    return this.pages(screen, ID.results, foundRows, -DRAG, () => false);
  }

  // --- opening a chat ---

  // Opens the chat, group or contact with exactly this title, if it is the only one.
  openByTitle(title) {
    const { chat, friend, screen } = this.openOnly(title);
    // A chat and a friend of one title can be two people: somebody who is no friend, and a friend without a chat
    // here. Then the friend's chat, which is open now, is new and empty, and from now on the search finds both.
    const isEmpty = (s) => !messageRows(s).some((row) => row.mine !== undefined);
    if (chat && friend && isEmpty(screen) && isEmpty(this.toNewest())) this.openOnly(title);
    const { members, unread } = { ...friend, ...chat };
    return { title, ...(members ? { members } : {}), ...(unread ? { unread } : {}) };
  }

  // Opens what LINE's search finds with exactly this title: one of the chats, or of the friends and groups, or
  // one of each that have as many members. Returns their rows, and the screen with the open chat.
  openOnly(title) {
    const named = (rows) => rows.filter((row) => row.title === title);
    this.search(title);
    const chats = this.results('Chats');
    const friends = this.results('Friends');
    const [chat, ...moreChats] = named(chats.rows);
    const [friend, ...moreFriends] = named(friends.rows);
    if (moreChats.length || moreFriends.length || (chat && friend && chat.members !== friend.members)) {
      throw new LineError('CHAT_AMBIGUOUS', `more than one chat or contact is titled "${title}"`);
    }
    if (!chat && !friend) {
      const seen = [...new Set([...chats.rows, ...friends.rows].map((row) => row.title))].slice(0, 15);
      throw new LineError('CHAT_NOT_FOUND', `no chat, friend or group is titled "${title}"`, { seen });
    }
    const page = friend ? friends : this.results('Chats');
    // A long list has been read to its end: go back up to the row.
    const { screen } = this.pages(page.screen, ID.results, foundRows, DRAG, (rows) => named(rows).length);
    const [row] = named(foundRows(screen));
    if (!row) throw this.lost(`the row of "${title}" again`);
    this.device.tap(row.center);
    // The page of the friend or the group comes first, and its button "Chat" leads on.
    return { chat, friend, screen: this.opened(title, (s) => byText(s, 'Chat')) };
  }

  // Opens the chat of a friend by a line://ti/p/ link. `title` is what its chat must be titled, if known.
  openByLink(url, title = null) {
    const account = this.account(url);
    if (!account.friend) throw new LineError('NOT_FRIEND', `"${account.name}" is not a friend yet`);
    if (account.button) this.device.tap(account.button.center);
    this.opened(title);
    return { title: this.title };
  }

  // The account that a link leads to: see accountOn().
  account(url) {
    this.home();
    this.device.openLink(url);
    const account = this.reach('the account of that link', accountOn);
    if (account.nobody) throw new LineError('USER_NOT_FOUND', `LINE says "${account.nobody}"`);
    return account;
  }

  // The screen with the chat that opens now. From here on, everything below works only in that one.
  opened(title, next) {
    const screen = this.reach('the chat', (s) => openTitle(s) && s, { next });
    const seen = openTitle(screen);
    if (title && seen !== title) throw new LineError('WRONG_CHAT', `the open chat is "${seen}", not "${title}"`, { seen, expected: title });
    this.title = seen;
    return screen;
  }

  isOpen(screen) {
    return openTitle(screen) === this.title;
  }

  // --- reading the open chat ---

  // Its newest messages, the oldest first. `start` says that the first one on the tablet is among them, as far
  // as this was looked for. `stopped` says why there are no older ones, when something went wrong on the way to
  // them: the newest count all the same, because opening the chat has marked them as read.
  messages(count) {
    return this.withinOneDay((today) => {
      const end = this.now() + READING;
      let known = 0;
      let more = 0;
      const enough = (rows) => {
        if (this.now() > end) throw new LineError('TIMEOUT', `reading back took more than ${READING / 60} minutes`);
        const oldest = rows.filter((row) => row.kind !== 'day').at(-count);
        if (!oldest) return false;
        const day = rows.findIndex((row) => row.kind === 'day'); // the day stands above its first message
        if (rows.length > known) [known, more] = [rows.length, more + 1]; // a turn back brings nothing new
        return (day >= 0 && day < rows.indexOf(oldest)) || more > MORE_PAGES;
      };
      const newest = this.toNewest();
      let found;
      try {
        found = this.pages(newest, ID.messages, messageRows, DRAG, enough);
      } catch (e) {
        if (!e.rows) throw e;
        const [first] = e.rows;
        found = { rows: first && isStrip(first) ? e.rows.slice(1) : e.rows, end: false, why: { stopped: e.message } };
      }
      const messages = dated(found.rows, today);
      return { messages: messages.slice(-count), start: found.end && messages.length <= count, ...(messages.length < count ? found.why : {}) };
    });
  }

  // Reads something with the tablet's date, by which LINE says "Today", and reads it again if midnight came in between.
  withinOneDay(read) {
    const date = () => this.device.clock().slice(0, 10);
    for (;;) {
      const today = date();
      const result = read(today);
      if (date() === today) return result;
    }
  }

  // LINE shows its button to the newest message only while that one is out of sight.
  toNewest() {
    return this.settled('the newest message', (s) => (this.isOpen(s) && !byId(s, ID.newest) ? messageRows(s) : null), { next: (s) => byId(s, ID.newest) });
  }

  // --- sending to the open chat ---
  //
  // `commit` is called right before the one tap that sends. Each send then waits until LINE shows the
  // time beside the new message. While it has none, it is still on its way: LINE sends it by itself as
  // soon as it can, even hours later, so it is never sent again here.

  sendText(text, commit) {
    const before = messageRows(this.toNewest());
    this.reach('the field for a message', (s) => byId(s, ID.field), { next: (s) => byId(s, ID.keyboard) });
    this.device.type(ID.field, text);
    const screen = this.reach('its Send button', (s) => byId(s, ID.send)?.desc === 'Send' && s);
    const check = compareText(byId(screen, ID.field)?.text, text);
    if (!check.match || !this.isOpen(screen)) {
      this.clearField();
      throw new LineError('TEXT_MISMATCH', 'the field does not hold exactly the text, or not in the right chat', check);
    }
    if (!commit) return this.clearField();
    const isIt = (row) => row.kind === 'text' && compareText(row.text, text).match;
    return this.tapAndConfirm(byId(screen, ID.send), commit, { before, isIt });
  }

  clearField() {
    this.device.type(ID.field, '');
  }

  // Sends a file ({ name, size }) as a file, through Android's window for choosing one.
  sendFile(file, commit) {
    const { name } = file;
    const before = messageRows(this.toNewest());
    const row = this.reach('the file in the tablet\'s outbox', (s) => fileInOutbox(s, name), { next: towardsOutbox, seconds: 60 });
    this.device.tap(row.center);
    const screen = this.reach('its question before it sends the file', (s) => byId(s, ID.question) && byId(s, ID.yes) && s);
    const shown = byId(screen, ID.question).text;
    const isAsked = shown === `Send "${name}"?`;
    if (!commit || !isAsked) this.device.tap(byId(screen, ID.no).center);
    if (!isAsked) throw new LineError('SEND_DIALOG_MISMATCH', 'LINE asked about something other than this file, so it was cancelled', { shown, expected: name });
    if (!commit) return null;
    const isIt = (row) => row.kind === 'file' && row.text === name;
    return this.tapAndConfirm(byId(screen, ID.yes), commit, { before, isIt, seconds: sendSeconds(file) });
  }

  // Sends a photo or a video ({ size, seconds }) so that it shows in the chat, through LINE's own gallery.
  sendPicture(file, commit) {
    const before = messageRows(this.toNewest());
    const kind = file.seconds ? 'video' : 'photo';
    const only = this.reach(`this ${kind} and no other in its gallery`, (s) => isAlone(s, file) && byId(s, ID.picture), {
      next: (s) => byId(s, ID.gallery) ?? attachButton(s),
    });
    this.device.tap(only.center);
    // LINE makes a photo smaller unless "Original" is chosen. For a video it has no such choice.
    const isPicked = (s) => byId(s, ID.picked)?.text === '1 selected';
    const isReady = (s) => this.isOpen(s) && isPicked(s) && (kind === 'video' || byId(s, ID.original)?.state.includes('SELECTED'));
    const button = this.reach('its Send button', (s) => isReady(s) && byId(s, ID.sendPicture), {
      next: (s) => (isPicked(s) ? byId(s, ID.original) : null),
    });
    if (!commit) return null;
    const isIt = (row) => row.kind === kind && (!file.seconds || isLength(row.length, file.seconds));
    return this.tapAndConfirm(button, commit, { before, isIt, seconds: sendSeconds(file) });
  }

  // The one tap that sends, and the wait for a message of ours that was not there `before`, that `isIt`, and that
  // has a time from now. LINE can take seconds to show a new photo or video at all.
  tapAndConfirm(button, commit, { before, isIt, seconds = 40 }) {
    const clock = this.device.clock();
    const start = this.now();
    commit();
    this.device.tap(button.center);
    // A minute more on both sides: the clock tells no seconds, and LINE's own can be a little behind.
    const isNow = (time) => {
      const minutes = minutesSince(clock, time);
      return minutes >= -1 && minutes <= (this.now() - start) / 60 + 1;
    };
    const isSent = (row) => row.mine && isIt(row) && row.time && isNow(row.time);
    const sent = this.reach(null, (s) => this.isOpen(s) && newRows(before, messageRows(s)).findLast(isSent), { seconds });
    if (!sent) throw new LineError('SEND_UNCONFIRMED', 'LINE shows no time beside the message yet: it may still send it by itself', this.picture());
    return sent;
  }

  // --- a list that is longer than the screen ---

  // Moves a list by so many pixels, down for by > 0.
  move(list, by) {
    const [left, top, right, bottom] = list.bounds;
    this.device.drag([Math.round((left + right) / 2), by > 0 ? top + 120 : bottom - 120], by);
  }

  // Reads the rows of a list from this screen on, one screen at a time, on for by < 0 and back for by > 0,
  // until enough(rows) or its end. Returns the last screen too. An error on the way has the `rows` up to there.
  // A search that found nothing shows no list at all.
  //
  // A page is put only where it stands for certain, or rows could be missing without a word. The preview of a link
  // that loads late makes its message grow, which pushes the page before out of sight; and at its end a list moves
  // by less than it should. So when the place of a page is not certain, turn back until all that was read since fits in
  // one place only, and go on from there: what grows has grown by then. When that fails again, go on in smaller steps,
  // which leave less to choose from.
  pages(screen, listId, read, by, enough) {
    if (!byId(screen, listId)) return { rows: [], screen, end: true };
    let page = read(screen);
    let rows = page;
    let at = 0; // where the page stands in the rows, or null,
    let trail; // and then what was read since
    let turns = 0; // since the last new row,
    let losses = 0; // and how often the place was not certain
    try {
      while (!enough(rows)) {
        const edges = edgesOf(screen, listId);
        const isLost = at === null;
        const step = isLost ? -by / 2 : stepOf(page, by / 2 ** Math.min(Math.max(losses - 1, 0), 2), edges);
        const next = this.turn(screen, listId, read, step);
        if (!next && at === (by > 0 ? 0 : rows.length - page.length)) return { rows, screen, end: true };
        if (turns++ === TURNS || !(next || isLost)) throw this.lost('a page that follows on the one before');
        if (next) {
          const before = page;
          page = read((screen = next.screen));
          const from = placeAfter(page, before, next.moves, edges, losses > 0);
          if (!isLost && from !== null && canStand(page, rows, at + from)) at += from;
          else {
            if (!isLost) losses++;
            trail = isLost ? follow(trail, page, from) : trailFrom(page, doubtful(page, before, next.moves).map((way) => at + way));
            at = placeAmong(page, trail, rows);
          }
        } else {
          at = placeFirst(page, rows, by); // it cannot turn back any further
          if (at === null) throw this.lost('the page where the reading began');
        }
        if (at === null) continue;
        const all = put(page, rows, at);
        if (all.length > rows.length) [turns, losses] = [0, 0];
        rows = all;
        at = Math.max(at, 0);
      }
      return { rows, screen, end: false };
    } catch (e) {
      if (e instanceof LineError) e.rows = rows;
      throw e;
    }
  }

  // Moves a list on to its next page: { screen, moves }, or null at its end, where it stays the same. `moves` are the
  // pixels that it can have gone by. On a busy Mac a drag can come late or get lost, so there is a second one, and two
  // more where the list may go on: always in a chat, because the gaps beside the label of a day leave nothing to cut
  // off. A list whose edge cuts something off does go on, so there it is an error when none of them
  // moves it. A row that fills the screen also stays the same, until one of its ends comes in.
  turn(screen, listId, read, by) {
    const list = byId(screen, listId);
    if (!list.can.includes('SCROLLABLE')) return null;
    const rows = read(screen);
    const [top, bottom] = edgesOf(screen, listId);
    const goesOn = inside(screen, list).some((e) => e.depth === list.depth + 1 && (by > 0 ? e.bounds[1] <= top : e.bounds[3] >= bottom));
    const mayGoOn = goesOn || listId === ID.messages;
    const isFilled = rows.length === 1 && rows[0].top === undefined && rows[0].bottom === undefined;
    const readList = (s) => byId(s, listId) && read(s);
    const less = (drag) => Math.sign(by) * (drag - DRAG_LOSS);
    const first = less(Math.abs(by));
    for (const [i, looks] of (isFilled ? Array(80).fill(1) : [2, 1, ...(mayGoOn ? [2, 1] : [])]).entries()) {
      this.move(list, i && !isFilled ? Math.sign(by) * SHORT_DRAG : by);
      for (let look = 0; look < looks; look++) {
        const now = this.reach(`its list ${listId}`, (s) => byId(s, listId) && s);
        if (standing(read(now)) === standing(rows)) continue;
        if (i === 0 || isFilled) return { screen: now, moves: [first] };
        const more = Array.from({ length: i + 1 }, (_, n) => n * less(SHORT_DRAG)); // any of them can be lost
        return { screen: this.settled(`its list ${listId}`, readList), moves: [...more.slice(1), ...more.map((n) => first + n)] };
      }
    }
    if (goesOn) throw this.lost(`what is ${by > 0 ? 'above' : 'below'} the rows on the screen`);
    return null;
  }
}
