import { LINE_PACKAGE } from '../../lib/android/device.js';
import { FakeDevice, uiNode } from './fake-tablet.js';

// LINE on the tablet, as far as lib/android/line.js goes: the chat list, the search, a chat with its
// messages, the pages of an account, LINE's gallery and Android's window for choosing a file. All chats and
// names are invented. The elements have the names and places that LINE 15.6 gives them.
//
//   chats:    { title, members, unread, when, preview, messages, header }, the newest first; `isStranger` for
//             the chat of somebody who is no friend
//   messages: { kind, text, time, mine, sender, length, height, reply, readBy, reactions }, the oldest first; kind
//             "day" is a label. One with `grows` gets so much taller by the look after it has come into view
//   friends:  { title, members }, friends and groups; one without a chat gets one when it is opened
//   accounts: what a line://ti/p/ link leads to: { REST: { name, friend, official } }

const CHATS = [0, 78, 320, 1160];
const RESULTS = [0, 126, 800, 1220];
const space = (height) => ({ height, draw: () => [] }); // above the first row of a list, and below its last one
const TABS = ['All', 'Friends', 'Chats', 'Messages'];
const HEIGHT = { day: 40, text: 56, file: 90, photo: 220, video: 220, system: 40, sticker: 160, card: 300 };
const REPLY = 60; // what a message replied to adds to a text, or to a sticker
const REACTIONS = 26;

const el = (name, at, more = {}) => ({ name, at, ...more });
const label = (text, at, more) => el('', at, { text, ...more });

// What is left of an element inside a list: Android cuts it off at the list's edge.
function cut(e, [left, top, right, bottom]) {
  const [l, t, r, b] = [Math.max(e.at[0], left), Math.max(e.at[1], top), Math.min(e.at[2], right), Math.min(e.at[3], bottom)];
  return l < r && t < b ? [{ ...e, at: [l, t, r, b], children: (e.children ?? []).flatMap((c) => cut(c, [left, top, right, bottom])) }] : [];
}

function toNode({ name, at, children = [], can = [], ...rest }, packageName) {
  const node = uiNode({ id: name && `${packageName}:id/${name}`, bounds: at, ...rest, children: children.map((c) => toNode(c, packageName)) });
  return { ...node, interactions: can };
}

const contains = ([l, t, r, b], [x, y]) => x >= l && x < r && y >= t && y < b;

export class FakeLine extends FakeDevice {
  constructor({ chats = [], friends = [], accounts = {}, ...opts } = {}) {
    super({ running: true, booted: true, ...opts });
    Object.assign(this, { chats, friends, accounts });
    this.page = 'away';
    this.offsets = {};
    this.outbox = [];
    this.picker = { app: 'com.android.documentsui', storage: 'Android SDK built for arm64' }; // Android's window, and what it calls the tablet
    this.lastFolder = 'Recent'; // where it opens
    this.otherPictures = 0; // on the tablet besides the outbox
    this.looks = 0;
    this.seconds = 0;
    this.lookSeconds = 1; // what one takes
    this.box = null; // of Android, over LINE: about an app that "hangs", or one that has "crashed"
    this.appears = 1; // looks until a sent message shows, and then until it has its time
    this.arrives = 2;
    this.lag = 0; // looks for which the search still shows what it showed before,
    this.isBlank = false; // or nothing at all
    this.loads = 0; // looks until the web page of an account has its name
    this.dragLoss = 18; // what a drag goes by before a list follows
    this.losesDrags = 0; // so many of the next drags do nothing,
    this.losesTaps = 0; // and so many of the next taps
    this.sent = [];
    this.now = () => this.seconds;
    this.sleep = (ms) => {
      this.seconds += ms / 1000;
    };
  }

  clock() {
    const at = new Date(Date.UTC(2026, 11, 27, 21, 49) + this.seconds * 1000);
    return at.toISOString().slice(0, 16).replace('T', ' ');
  }

  // --- what a tablet does ---

  layout() {
    this.log('layout');
    this.looks += 1;
    this.seconds += this.lookSeconds;
    if (this.fails?.(this)) throw this.fails(this);
    const size = this.sideways ? '[0,0][1280,800]' : '[0,0][800,1280]';
    return this.draw().map(([packageName, content]) => ({ package: packageName, bounds: size, content: content.map((e) => toNode(e, packageName)) }));
  }

  rotate(n) {
    super.rotate(n);
    this.sideways = n !== 1;
  }

  tap(point) {
    super.tap(point);
    if (this.losesTaps-- > 0) return;
    let hit = null;
    const walk = (e) => {
      if (e.tap && contains(e.at, point)) hit = e;
      e.children?.forEach(walk);
    };
    for (const [, content] of this.draw()) content.forEach(walk);
    hit?.tap();
  }

  drag(point, dy) {
    this.log('drag', dy);
    this.draw();
    const list = this.lists.find(({ at }) => contains(at, point));
    if (!list || this.losesDrags-- > 0) return;
    const to = this.offsetOf(list) - (dy - this.dragLoss * Math.sign(dy));
    this.offsets[list.key] = Math.min(list.max, Math.max(0, to));
  }

  type(field, text) {
    this.log('type', [field, text]);
    if (field === 'input_text') this.searchFor({ query: text });
    else this.chat.draft = this.mistypes ? this.mistypes(text) : text;
  }

  putFile(file, name) {
    this.log('putFile', name);
    this.outbox = [name];
  }

  clearFiles() {
    this.log('clearFiles');
    this.outbox = [];
  }

  isOnline() {
    return !this.offline;
  }

  openLink(url) {
    super.openLink(url);
    Object.assign(this, { chat: null, panel: null, picked: null, question: null, folder: null });
    if (url === 'line://nv/chat') {
      this.page = 'list';
      delete this.offsets.chats;
      return;
    }
    const account = this.accounts[url.replace('line://ti/p/', '')];
    this.account = account;
    if (!account) this.page = 'nobody';
    else if (account.official && account.friend) this.open(this.chatOf(account.name));
    else this.page = account.official ? 'web' : 'person';
  }

  leaveLine() {
    super.leaveLine();
    this.page = 'away';
  }

  endLine() {
    this.log('endLine');
    this.hangs = false;
    this.page = 'away';
  }

  frontActivity() {
    this.log('frontActivity');
    const names = { away: 'com.android.launcher3/.Launcher', login: `${LINE_PACKAGE}/com.linecorp.registration.ui.RegistrationActivity` };
    return names[this.page] ?? `${LINE_PACKAGE}/.largescreen.PlaceHolderActivity`;
  }

  // --- what LINE does ---

  open(chat) {
    Object.assign(this, { page: 'chat', chat });
    chat.draft ??= '';
    this.offsets.messages = undefined;
  }

  // The chat of a friend or a group: a new one, if there is none yet.
  chatOf(title) {
    const known = this.chats.find((chat) => chat.title === title && !chat.isStranger);
    if (!known) this.chats.push({ title, messages: [] });
    return known ?? this.chats.at(-1);
  }

  // The message shows after a few looks, and has a time a few looks later, unless there is no internet.
  send(message) {
    this.sent.push({ to: this.chat.title, ...message });
    const shown = this.looks + this.appears;
    const time = new Date(Date.UTC(2026, 11, 27, 21, 49) + this.seconds * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
    this.chat.messages.push({ mine: true, ...message, time, shown, arrived: this.offline ? Infinity : shown + this.arrives });
    this.offsets.messages = undefined;
    Object.assign(this, { panel: null, picked: null });
  }

  // --- what LINE shows ---

  draw() {
    this.lists = [];
    if (this.box) return [['android', this.drawBox()]];
    if (this.hangs || this.page === 'away') return [];
    if (this.folder) return [[this.picker.app, this.drawPicker()]];
    if (this.question) return [[LINE_PACKAGE, this.drawQuestion()], [LINE_PACKAGE, this.drawChats()]];
    const pages = { list: () => this.drawChats(), search: () => this.drawSearch(), chat: () => this.drawChat(), login: () => [el('login', [300, 900, 500, 960])] };
    const content = (pages[this.page] ?? (() => this.drawAccount()))();
    return this.page === 'chat' ? [[LINE_PACKAGE, this.drawChats()], [LINE_PACKAGE, content]] : [[LINE_PACKAGE, content]];
  }

  drawBox() {
    const button = (name, y, text, tap) => el(name, [250, y, 550, y + 60], { text, tap: () => { this.box = null; tap?.(); } });
    const close = button('aerr_close', 700, 'Close app', () => (this.closed = true));
    return this.box === 'crashed' ? [close] : [close, button('aerr_wait', 760, 'Wait')];
  }

  offsetOf({ key, start, max }) {
    return Math.min(max, this.offsets[key] ?? start(max));
  }

  // A list with rows of { height, draw(place) }. `start` is where it begins, as an offset from its top.
  list(name, at, key, rows, start = () => 0) {
    const [left, top, right, bottom] = at;
    const list = { at, key, start, max: Math.max(0, rows.reduce((sum, row) => sum + row.height, 0) - (bottom - top)) };
    this.lists.push(list);
    let y = top - this.offsetOf(list);
    const children = [];
    for (const row of rows) {
      children.push(...row.draw([left, y, right, y + row.height]).flatMap((e) => cut(e, at)));
      y += row.height;
    }
    return el(name, at, { children, can: list.max ? ['SCROLLABLE'] : [] });
  }

  drawChats() {
    const rows = this.chats.map((chat) => ({
      height: 68,
      draw: ([l, t, r, b]) => {
        const part = (name, text, x, y) => (text ? [el(name, [x, y, x + 60, y + 20], { text: String(text) })] : []);
        const children = [
          ...part('name', chat.title, 78, t + 10),
          ...part('member_count', chat.members && `(${chat.members})`, 200, t + 10),
          ...part('date', chat.when, 260, t + 10),
          ...part('last_message', chat.preview, 78, t + 36),
          ...part('unread_message_count', chat.unread, 260, t + 36),
        ];
        return [el('root', [l, t, r, b], { children, tap: () => this.open(chat) })];
      },
    }));
    const firstUnread = this.chats.findIndex((chat) => chat.unread);
    const list = this.list('chat_list_recycler_view', CHATS, 'chats', [space(42), ...rows, space(25)], () => Math.max(0, firstUnread) * 68);
    const search = this.offsetOf(this.lists.at(-1)) < 400 ? [el('main_tab_search_bar_hint_text', [16, 80, 300, 110], { tap: () => this.toSearch() })] : [];
    return [el('header_title', [17, 36, 73, 66], { text: 'Chats' }), list, ...search, el('bnb_button_clickable_area', [0, 1165, 106, 1220], { desc: 'Home tab', tap: () => (this.page = 'home') })];
  }

  toSearch() {
    Object.assign(this, { page: 'search', query: '', tab: 'All', before: null });
  }

  // Another word or another tab: what was shown before stays for a while.
  searchFor(next) {
    const { tab, query } = this;
    Object.assign(this, { before: { tab, query, until: this.looks + this.lag }, ...next });
    delete this.offsets.results;
  }

  // What the search finds, by LINE's headings.
  found(query) {
    const has = ({ title }) => title.toLowerCase().includes(query.toLowerCase());
    const toPage = ({ title }) => () => Object.assign(this, { page: 'profile', account: { name: title } });
    const people = this.friends.filter(has).map((friend) => ({ ...friend, height: friend.members ? 59 : 67, tap: toPage(friend) }));
    return {
      Chats: this.chats.filter(has).map((chat) => ({ ...chat, height: 76, tap: () => this.open(chat) })),
      Messages: this.chats.flatMap((chat) => {
        const count = (chat.messages ?? []).filter((m) => m.text?.includes(query)).length;
        const about = `${count} message${count > 1 ? 's' : ''} found.`;
        return count ? [{ title: chat.title, members: chat.members, about, height: 70, tap: () => this.open(chat) }] : [];
      }),
      Friends: people.filter((friend) => !friend.members),
      Groups: people.filter((friend) => friend.members),
    };
  }

  drawSearch() {
    const tabs = TABS.map((tab, i) =>
      el('', [i * 120, 80, i * 120 + 100, 120], { desc: tab, state: tab === this.tab ? ['SELECTED'] : [], tap: () => this.searchFor({ tab }) }),
    );
    const page = [el('input_text', [60, 32, 740, 70], { text: this.query }), ...tabs];
    const isOld = this.before && this.looks <= this.before.until;
    const { tab, query } = isOld ? this.before : this;
    if (!query || (isOld && this.isBlank)) return page;
    const found = this.found(query);
    const headings = { All: ['Chats', 'Messages', 'Friends', 'Groups'], Friends: ['Friends', 'Groups'] }[tab];
    const rows = (headings ?? [tab]).flatMap((name) => {
      const some = found[name].slice(0, tab === 'All' ? 4 : undefined);
      return some.length && headings ? [{ heading: `${name} ${found[name].length}`, height: 42 }, ...some] : some;
    });
    if (!rows.length && tab === 'Friends' && /^[a-z0-9._-]+$/.test(query)) return [...page, el('content_text_view', [73, 188, 246, 209], { text: `Search for LINE ID ${query}` })];
    if (!rows.length) return [...page, el('title_text_view', [50, 643, 750, 666], { text: 'No results found.' })];
    const drawRow = (row) => ([l, t, r, b]) => {
      if (row.heading) return [el('title_text_view', [l + 16, t + 15, l + 64, t + 34], { text: row.heading })];
      const children = [
        el('name_text_view', [84, t + 15, 400, t + 36], { text: row.title }),
        ...(row.members ? [el('member_count_text_view', [410, t + 15, 460, t + 36], { text: `(${row.members})` })] : []),
        ...(row.about ? [el('description_text_view', [84, t + 38, 700, t + 56], { text: row.about })] : []),
        ...(row.unread ? [el('unread_message_count_text_view', [740, t + 25, 780, t + 45], { text: String(row.unread) })] : []),
      ];
      return [el('item_container', [l, t, r, b], { children, tap: row.tap })];
    };
    const drawn = rows.map((row) => ({ height: row.height, draw: drawRow(row) }));
    return [...page, this.list('content_recycler_view', RESULTS, 'results', [...(headings ? [] : [space(9)]), ...drawn, space(25)])];
  }

  drawAccount() {
    const { account } = this;
    const [first, second, third] = [[200, 300, 600, 340], [200, 360, 600, 400], [250, 500, 550, 560]];
    const toChat = () => this.open(this.chatOf(account.name));
    const add = () => {
      account.friend = !account.refuses;
      account.added = (account.added ?? 0) + 1;
    };
    switch (this.page) {
      case 'home':
        return [el('main_tab_search_bar_hint_text', [16, 80, 700, 110], { tap: () => this.toSearch() })];
      case 'nobody':
        return [label(this.nobodySays ?? 'User not found.', first)];
      case 'profile':
        return [el('user_profile_name', first, { text: account.name }), el('user_profile_button_text', third, { text: 'Chat', tap: toChat })];
      case 'web':
        return [...(this.looks > this.loads ? [label(`${account.name} | LINE Official Account`, first)] : []), label('Add as friend', third, { tap: add })];
      default:
        return [
          el('addfriend_name', first, { text: account.name }),
          ...(account.friend ? [el('addfriend_already_friend', second, { text: 'This user is already your friend.' })] : []),
          el('addfriend_add_button', third, { text: account.friend ? 'Chat' : 'Add', tap: account.friend ? toChat : add }),
        ];
    }
  }

  drawChat() {
    const { chat, panel } = this;
    const bottom = panel ? 869 : 1169;
    const at = (x) => [x, bottom + 7, x + 36, bottom + 43];
    const shown = (chat.messages ?? []).filter((m) => !(m.shown > this.looks));
    // LINE names the sender only at the first of the messages that somebody sends within a minute.
    const goesOn = (m, last) => last && !m.mine && !last.mine && ![m.kind, last.kind].some((kind) => ['day', 'system'].includes(kind)) && last.sender === m.sender && last.time === m.time;
    const rows = shown.map((m, i) => ({
      height: (m.height ?? HEIGHT[m.kind]) + (m.reply ? REPLY : 0) + (m.reactions ? REACTIONS : 0) + (m.grows && m.seen < this.looks ? m.grows : 0),
      draw: (place) => {
        if (place[3] > 78 && place[1] < bottom) m.seen ??= this.looks;
        return this.drawMessage(m, place, !goesOn(m, shown[i - 1]));
      },
    }));
    const messages = this.list('chathistory_message_list', [320, 78, 800, bottom], 'messages', [...rows, space(6)], (max) => (chat.opensAt === undefined ? max : Math.min(max, chat.opensAt)));
    const list = this.lists.at(-1);
    const toBottom = el('chat_ui_scroll_to_bottom_button', [740, bottom - 60, 790, bottom - 10], { tap: () => (this.offsets.messages = list.max) });
    return [
      el('header_title', [367, 40, 600, 63], { text: chat.header ?? chat.title }),
      messages,
      ...(this.offsetOf(list) < list.max ? [toBottom] : []),
      el('chathistory_attach_button', at(326), { desc: panel === 'menu' ? 'Close plus menu' : 'Attachment menu', tap: () => (this.panel = panel === 'menu' ? null : 'menu') }),
      el('chat_ui_gallery_button', at(400), { tap: () => (this.panel = 'gallery') }),
      chat.hasMenu
        ? el('chat_ui_oa_bottombar_keyboard_button', at(458), { tap: () => (chat.hasMenu = false) })
        : el('chat_ui_message_edit', [458, bottom + 7, 705, bottom + 43], { text: chat.draft }),
      el('chat_ui_send_button_image', at(756), { desc: chat.draft ? 'Send' : 'Voice message', tap: () => this.sendDraft() }),
      ...(panel === 'menu' ? [el('chat_ui_attach_item_text', [340, 1000, 420, 1040], { text: 'Files', tap: () => (this.folder = this.lastFolder) })] : []),
      ...(panel === 'gallery' ? this.drawGallery() : []),
    ];
  }

  sendDraft() {
    if (!this.chat.draft) return;
    this.send({ kind: 'text', text: this.chat.draft });
    this.chat.draft = '';
  }

  drawMessage(m, [l, t, r, end], isFirst) {
    if (m.kind === 'day') return [el('chat_ui_date_indicator_text', [520, t + 8, 600, end - 8], { text: m.text })];
    const behind = el('chat_ui_row_clicktarget', [l, t, r, end]);
    if (m.kind === 'system') return [behind, el('chat_ui_row_system_msg_text', [420, t + 8, 700, end - 8], { text: m.text })];
    const [left, right] = m.mine ? [500, 792] : [384, 660];
    const b = end - (m.reactions ? REACTIONS : 0);
    const top = t + 4 + (m.reply ? REPLY : 0);
    const at = [left, top, right, b - 4];
    const quoted = !m.reply ? [] : m.reply.sender
      ? [el('chat_ui_sender_name', [left + 40, t + 6, right, t + 24], { text: m.reply.sender }), el('chat_ui_content_text', [left + 40, t + 24, right, t + 60], { text: m.reply.text })]
      : [el('chat_ui_unavailable_message', [left + 10, t + 10, right, t + 30], { text: 'Message unavailable.' })];
    const above = [left, t + 4, right, t + 4 + REPLY];
    const body = {
      // The preview of a link stands below the words, in the same frame.
      text: () => [
        el('chat_ui_row_text_message', [left, t + 4, right, b - 4], {
          desc: m.text,
          children: [...(m.reply ? [el('chat_ui_replied_original', above, { children: quoted })] : []), el('chat_ui_message_text', m.height ? at : [left, top, right, top + HEIGHT.text - 8], { text: m.text })],
        }),
      ],
      file: () => [el('chat_ui_row_file', at, { children: [el('chat_ui_row_file_title', at, { text: m.text })] })],
      photo: () => [el('chat_ui_row_image', at, { desc: 'Sent photo' })],
      video: () => [el('chat_ui_row_video_thumbnail', at, { desc: 'Sent video' }), el('chat_ui_row_thumbnail_metadata_text', [at[0], b - 30, at[0] + 40, b - 10], { text: m.length })],
      sticker: () => [...(m.reply ? [el('chat_ui_row_replied_original', above, { children: quoted })] : []), el('chat_ui_row_sticker_view', at, { desc: 'A sticker' })],
      // What this tool has no name for, such as a card of a shop: a title at its top, and a button at its foot.
      card: () => [el('', at, { children: [label(m.text, [left, top, right, top + 30]), label('Open', [left, b - 40, right, b - 10])] })],
    }[m.kind]();
    const beside = m.mine ? [430, 490] : [670, 730];
    const time = m.time && !(m.arrived > this.looks) ? [el('chat_ui_row_timestamp', [beside[0], b - 24, beside[1], b - 6], { text: m.time })] : [];
    const read = m.readBy ? [el('chat_ui_row_read_count', [beside[0], b - 40, beside[1], b - 26], { text: m.readBy === 1 ? 'Read' : `Read ${m.readBy}` })] : [];
    const face = m.mine || !isFirst ? [] : [el('chat_ui_row_thumbnail', [332, t + 4, 372, t + 44], { desc: `${m.sender}'s profile` })];
    const reactions = !m.reactions ? [] : [
      el('', [left, b, left + 120, end - 4], {
        desc: `There's a ${m.reactions.map((name) => (name ? 'thumbs up' : '')).join('')} reaction on this message.`,
        children: [
          el('chat_ui_reaction_list_react_button', [left, b, left + 28, end - 4], { desc: 'Open reaction options' }),
          ...m.reactions.map((name, i) => el(`chat_ui_reaction_list_item_${i}`, [left + 28 + i * 21, b, left + 48 + i * 21, end - 4], { desc: name })),
        ],
      }),
    ];
    return [behind, ...face, ...read, ...time, ...body, ...reactions];
  }

  drawGallery() {
    const own = this.outbox.filter((name) => /\.(png|jpe?g|mp4)$/i.test(name));
    const all = [...own, ...Array.from({ length: this.otherPictures }, (_, i) => `other-${i}.png`)];
    const boxes = all.flatMap((name, i) => {
      const isVideo = /mp4$/i.test(name);
      const box = el('chat_ui_gallery_item_checkbox_content', [340 + i * 150, 960, 380 + i * 150, 1000], {
        desc: isVideo ? 'Video checkbox' : 'Photo checkbox',
        tap: () => (this.picked = { name, isOriginal: false }),
      });
      return isVideo ? [box, el('chat_ui_gallery_item_video_duration_text', [340 + i * 150, 1090, 380 + i * 150, 1110], { text: this.videoLength })] : [box];
    });
    if (!this.picked) return boxes;
    const isVideo = /mp4$/i.test(this.picked.name);
    const message = isVideo ? { kind: 'video', length: this.sentLength ?? this.videoLength } : { kind: 'photo', isOriginal: this.picked.isOriginal };
    return [
      ...boxes,
      el('chat_ui_attach_gallery_send_button_count_text', [400, 900, 500, 930], { text: '1 selected' }),
      el('chat_ui_attach_gallery_original_button', [520, 900, 620, 930], {
        state: this.picked.isOriginal ? ['SELECTED'] : [],
        tap: () => (this.picked = { ...this.picked, isOriginal: !isVideo && !this.picked.isOriginal }),
      }),
      el('chat_ui_attach_gallery_send_button', [740, 900, 790, 940], { desc: 'Send item', tap: () => this.send(message) }),
    ];
  }

  // Android's window: the folder last used, or one level after the other from its list of places.
  drawPicker() {
    const row = (text, i, tap) => el('title', [100, 200 + i * 60, 600, 240 + i * 60], { text, tap });
    const { storage } = this.picker;
    const into = { places: [storage], [storage]: ['Movies', 'Download'], Download: ['line-send'] };
    const places = el('', [10, 30, 60, 70], { desc: 'Show roots', tap: () => (this.folder = 'places') });
    if (this.folder === 'line-send') {
      const pick = (name) => () => Object.assign(this, { folder: null, question: name });
      return [places, label('Files in line-send', [20, 140, 400, 170]), ...this.outbox.map((name, i) => row(name, i, pick(name)))];
    }
    return [...(this.folder === 'places' ? [] : [places]), ...(into[this.folder] ?? []).map((name, i) => row(name, i, () => (this.folder = name)))];
  }

  drawQuestion() {
    const close = () => Object.assign(this, { question: null, panel: null });
    const name = this.question;
    return [
      el('common_dialog_content_text', [200, 500, 600, 560], { text: `Send "${this.asksAbout ?? name}"?` }),
      el('common_dialog_cancel_btn', [220, 600, 380, 650], { text: 'Cancel', tap: close }),
      el('common_dialog_ok_btn', [420, 600, 580, 650], { text: 'Send', tap: () => { close(); this.send({ kind: 'file', text: name }); } }),
    ];
  }
}
