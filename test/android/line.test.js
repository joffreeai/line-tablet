import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { Line, accountOn } from '../../lib/android/line.js';
import { messageRows } from '../../lib/android/rows.js';
import { LineError } from '../../lib/errors.js';
import { FakeLine } from '../helpers/fake-line.js';
import { tempDir } from '../helpers/fake-tablet.js';
import { assertRights } from '../helpers/rights.js';

function start(opts) {
  const tablet = new FakeLine(opts);
  return { tablet, line: new Line(tablet, { now: tablet.now, sleep: tablet.sleep }) };
}

const shops = (count) => Array.from({ length: count }, (_, i) => ({ title: `Shop ${i + 1}`, when: '12/20', preview: `last of ${i + 1}` }));
const text = (words, time, more = {}) => ({ kind: 'text', text: words, time, mine: true, ...more });
const titles = (rows) => rows.map((row) => row.title);

// --- the chat list ---

test('recentChats: starts at the top of the list, although LINE starts at the first unread chat', () => {
  const chats = shops(60);
  chats[37].unread = 4;
  const { tablet, line } = start({ chats });
  assert.deepEqual(titles(line.recentChats(3)), ['Shop 1', 'Shop 2', 'Shop 3']);
  assert.equal(tablet.chat, null, 'no chat was opened');
});

test('recentChats: goes on page by page, each chat once, and stops at the end of the list', () => {
  const { line } = start({ chats: shops(41) });
  assert.deepEqual(titles(line.recentChats(500)), titles(shops(41)));
  const { line: few } = start({ chats: shops(2) });
  assert.equal(few.recentChats(20).length, 2);
});

test('a list: a drag that gets lost is made again, and pages that do not fit together are an error', () => {
  const slow = start({ friends: shops(41) });
  slow.line.home();
  slow.line.search('shop');
  slow.tablet.losesDrags = 1;
  assert.equal(slow.line.results('Friends').rows.length, 41);

  const { tablet, line } = start({ chats: shops(41) });
  const { drag } = tablet;
  tablet.drag = function dragged(...args) {
    drag.apply(this, args);
    if (args[1] < 0) this.chats = this.chats.map((chat) => ({ ...chat, title: `New ${chat.title}` }));
  };
  assert.throws(() => line.recentChats(500), { code: 'TABLET_SCREEN' });
});

test('a list: two lost drags in a row are not its end, as long as its edge cuts off a row, also one without its title', () => {
  const { tablet, line } = start({ chats: shops(70) });
  const { drag } = tablet;
  let lost;
  tablet.drag = function onBusyMac(point, by) {
    if (Math.abs(by) === 700) lost = 2; // so begins each turn
    if (lost-- <= 0) drag.call(this, point, by);
  };
  assert.deepEqual(titles(line.recentChats(500)), titles(shops(70)));
});

// --- looking ---

test('look: turns the tablet upright, gives an app that hangs more time, and puts away the box about one that crashed', () => {
  const { tablet, line } = start({ chats: shops(1) });
  tablet.sideways = true;
  tablet.box = 'hangs';
  assert.equal(line.recentChats(1).length, 1);
  assert.equal(tablet.called('rotate'), 1);
  assert.deepEqual([tablet.box, tablet.closed], [null, undefined], 'it can be LINE that is sending something');
  tablet.box = 'crashed';
  assert.equal(line.recentChats(1).length, 1);
  assert.deepEqual([tablet.box, tablet.closed], [null, true]);
});

test('look: on a Mac so busy that each one takes 15 seconds, everything goes on', () => {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: DAYS.slice(-5) }] });
  Object.assign(tablet, { lookSeconds: 15, lag: 3, losesTaps: 1, appears: 2, arrives: 8 });
  line.openByTitle('Lee');
  assert.equal(line.messages(10).messages.length, 4);
  assert.equal(line.sendText('At nine', () => {}).text, 'At nine');
});

test('look: a layout that takes too long is asked for again, and any other error ends the command', () => {
  const { tablet, line } = start({ chats: shops(1) });
  tablet.fails = ({ looks }) => (looks < 4 ? new LineError('TIMEOUT', 'android layout did not answer in 40 s') : null);
  assert.equal(line.recentChats(1).length, 1);
  tablet.fails = () => new LineError('TABLET_FAILED', 'android layout failed (exit 1)');
  assert.throws(() => line.recentChats(1), { code: 'TABLET_FAILED' });
});

test('home: LINE that hangs is ended once, and a tablet that is signed out says so at once', () => {
  const { tablet, line } = start({ chats: shops(1) });
  tablet.hangs = true;
  line.home();
  assert.equal(tablet.called('endLine'), 1);

  const out = start({});
  out.tablet.openLink = () => (out.tablet.page = 'login');
  assert.throws(() => out.line.home(), { code: 'TABLET_SIGNED_OUT' });
  assert.ok(out.tablet.looks < 3);
  out.tablet.draw = () => [];
  assert.throws(() => out.line.home(), { code: 'TABLET_SIGNED_OUT' }, 'another screen of the sign-in');
});

test('what others write is never taken for LINE\'s own words', () => {
  const words = "You've been logged out of your account";
  const messages = [text(words, '9:00 AM', { mine: false, sender: 'Lee' }), text('No results found.', '9:01 AM', { mine: false, sender: 'Lee' })];
  const { tablet, line } = start({ chats: [{ title: 'Lee', preview: words, messages }] });
  assert.equal(line.recentChats(1)[0].preview, words);
  line.openByTitle('Lee');
  tablet.appears = 5;
  assert.equal(line.sendText('Hello', () => {}).text, 'Hello');
});

test('an unknown screen is an error with a picture of it in the log dir, open to nobody else', () => {
  const tablet = new FakeLine({ chats: shops(1) });
  const logDir = tempDir('line');
  const line = new Line(tablet, { logDir, now: tablet.now, sleep: tablet.sleep });
  tablet.openLink = () => (tablet.page = 'web');
  tablet.account = { name: 'x' };
  assert.throws(
    () => line.home(),
    ({ code, details }) => {
      assert.equal(code, 'TABLET_SCREEN');
      assert.equal(fs.readFileSync(details.screenshot, 'utf8'), 'PNG 1');
      assertRights(details.screenshot, 0o600);
      return details.screenshot.startsWith(logDir);
    },
  );
});

// --- the search ---

test('results: what LINE shows of the tab or the word before does not count, however long it stays', () => {
  const chats = [{ title: 'Print shop', messages: [text('print it', '9:00 AM')] }, { title: 'Print shop 2' }];
  for (const lag of [0, 1, 6]) {
    const { tablet, line } = start({ chats, friends: [{ title: 'Printing news' }, { title: 'Printers', members: 3 }] });
    tablet.lag = lag;
    line.search('print');
    assert.deepEqual(titles(line.results('Friends').rows), ['Printing news', 'Printers']);
    assert.deepEqual(titles(line.results('Chats').rows), ['Print shop', 'Print shop 2']);
    assert.deepEqual(titles(line.results('Messages').rows), ['Print shop']);
    assert.deepEqual(titles(line.results('Chats').rows), ['Print shop', 'Print shop 2']);
    line.search('shop 2');
    assert.deepEqual(titles(line.results('Chats').rows), ['Print shop 2'], `after ${lag} looks`);
  }
});

test('results: none only when LINE says so, also where it offers to look for an ID instead', () => {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: [text('nobody.here', '9:00 AM')] }] });
  line.search('nobody.at.all');
  for (const tab of ['Friends', 'Chats', 'Messages']) assert.deepEqual(line.results(tab).rows, [], tab);

  tablet.lag = 3;
  line.search('nobody.here');
  assert.deepEqual(line.results('Chats').rows, []);
  assert.deepEqual(titles(line.results('Messages').rows), ['Lee'], 'not what was said about the chats');
  assert.deepEqual(line.results('Friends').rows, []);
  tablet.lag = 6;
  assert.deepEqual(titles(line.results('Messages').rows), ['Lee'], 'only "Friends" offers to look for an ID');
  Object.assign(tablet, { lag: 5, isBlank: true });
  line.search('lee');
  assert.deepEqual(titles(line.results('Chats').rows), ['Lee'], 'still loading');
});

test('results: rows that come one after the other are all there', () => {
  const { tablet, line } = start({ friends: shops(3) });
  const { found } = tablet;
  let looks = 0;
  tablet.found = function some(query) {
    const { Friends, ...rest } = found.call(this, query);
    return { ...rest, Friends: Friends.slice(0, this.tab === 'Friends' ? ++looks : 0) };
  };
  line.search('shop');
  assert.equal(line.results('Friends').rows.length, 3);
});

test('results: a long list is read to its end', () => {
  const { line } = start({ friends: shops(75) });
  line.search('shop');
  assert.deepEqual(titles(line.results('Friends').rows), titles(shops(75)));
});

// --- opening a chat ---

test('openByTitle: opens the one with exactly that title, wherever it is in a long list', () => {
  const messages = [text('Hi', '9:00 AM')];
  for (const at of [0, 30, 60]) {
    const among = (row) => shops(60).toSpliced(at, 0, row);
    const friend = start({ chats: among({ title: 'Shop', unread: 3, messages }), friends: among({ title: 'Shop' }) });
    const stranger = start({ chats: among({ title: 'Shop', unread: 3, messages, isStranger: true }) });
    for (const { tablet, line } of [friend, stranger]) {
      assert.deepEqual(line.openByTitle('Shop'), { title: 'Shop', unread: 3 }, `row ${at}`);
      assert.equal(tablet.chat.messages, messages);
      assert.equal(tablet.calls.filter((call) => call[0] === 'type').length, 1, 'one search is enough');
    }
  }
});

test('openByTitle: a group, by its page', () => {
  const { tablet, line } = start({ chats: [{ title: 'Print shop', members: 7, unread: 3 }], friends: [{ title: 'Print shop', members: 7 }] });
  assert.deepEqual(line.openByTitle('Print shop'), { title: 'Print shop', members: 7, unread: 3 });
  assert.equal(tablet.chat.members, 7);
});

test('openByTitle: a contact without a chat is opened through its profile', () => {
  const { tablet, line } = start({ friends: [{ title: 'Printing news' }, { title: 'Printing news (old)' }] });
  tablet.lag = 3;
  assert.deepEqual(line.openByTitle('Printing news'), { title: 'Printing news' });
  assert.equal(tablet.page, 'chat');
});

test('openByTitle: the chat of somebody else with the name of a friend who has no chat here', () => {
  const messages = [text('Hi', '9:00 AM', { mine: false, sender: 'Lee' })];
  for (const more of [{}, { members: 5 }]) {
    const { line } = start({ chats: [{ title: 'Lee', isStranger: true, messages, ...more }], friends: [{ title: 'Lee', ...more }] });
    for (const time of ['first', 'second']) assert.throws(() => line.openByTitle('Lee'), { code: 'CHAT_AMBIGUOUS' }, time);
  }

  const same = start({ chats: [{ title: 'Lee', messages: [{ kind: 'day', text: 'Today' }, { kind: 'system', text: 'Lee joined.' }] }], friends: [{ title: 'Lee' }] });
  assert.deepEqual(same.line.openByTitle('Lee'), { title: 'Lee' }, 'their own chat, which nobody has written in');
  assert.equal(same.tablet.chat, same.tablet.chats[0]);
});

test('openByTitle: nothing is opened when the title is not the only one, or not there', () => {
  const cases = [
    ['two friends', { friends: [{ title: 'Lee' }, { title: 'Lee' }] }, 'CHAT_AMBIGUOUS'],
    ['two chats', { chats: [{ title: 'Lee' }, { title: 'Lee', members: 3 }] }, 'CHAT_AMBIGUOUS'],
    ['a friend, and a group that is no friend of ours', { friends: [{ title: 'Lee' }], chats: [{ title: 'Lee', members: 3 }] }, 'CHAT_AMBIGUOUS'],
    ['only longer titles', { friends: [{ title: 'Lee 2' }], chats: [{ title: 'Lee 3' }, { title: 'lee' }] }, 'CHAT_NOT_FOUND'],
    ['nothing at all', {}, 'CHAT_NOT_FOUND'],
  ];
  for (const [name, opts, code] of cases) {
    const { tablet, line } = start(opts);
    assert.throws(() => line.openByTitle('Lee'), { code }, name);
    assert.equal(tablet.chat, null, name);
  }
  const { line } = start(cases[3][1]);
  assert.throws(() => line.openByTitle('Lee'), ({ details }) => assert.deepEqual(details.seen, ['Lee 3', 'lee', 'Lee 2']) ?? true);
});

test('openByTitle: the open chat has to say the same title', () => {
  const { line } = start({ chats: [{ title: 'Lee', header: 'Lee and sons' }] });
  assert.throws(() => line.openByTitle('Lee'), { code: 'WRONG_CHAT', details: { seen: 'Lee and sons', expected: 'Lee' } });
});

const ACCOUNTS = () => ({
  '@shop': { name: 'Sample Shop', official: true, friend: true },
  '@new': { name: 'New Shop', official: true, friend: false },
  '~lee': { name: 'Lee', friend: true },
  '~kim': { name: 'Kim', friend: false },
});

test('openByLink: a friend\'s chat, and only with the expected title', () => {
  const { tablet, line } = start({ accounts: ACCOUNTS() });
  assert.deepEqual(line.openByLink('line://ti/p/@shop'), { title: 'Sample Shop' });
  assert.deepEqual(line.openByLink('line://ti/p/~lee', 'Lee'), { title: 'Lee' });
  assert.throws(() => line.openByLink('line://ti/p/~lee', 'Leo'), { code: 'WRONG_CHAT' });
  for (const id of ['@new', '~kim']) assert.throws(() => line.openByLink(`line://ti/p/${id}`), { code: 'NOT_FRIEND' }, id);
  assert.equal(tablet.accounts['@new'].friend, false);
});

test('account: who a link leads to, and LINE\'s own words when it is nobody', () => {
  const { tablet, line } = start({ accounts: ACCOUNTS() });
  const seen = (id) => {
    tablet.loads = tablet.looks + 5; // the button of a web page is there before the name
    const { name, friend } = line.account(`line://ti/p/${id}`);
    return [name, friend];
  };
  assert.deepEqual(seen('@shop'), ['Sample Shop', true]);
  assert.deepEqual(seen('@new'), ['New Shop', false]);
  assert.deepEqual(seen('~lee'), ['Lee', true]);
  assert.deepEqual(seen('~kim'), ['Kim', false]);
  assert.throws(() => seen('~gone'), { code: 'USER_NOT_FOUND', message: 'LINE says "User not found."' });
  tablet.nobodySays = "This profile can't be displayed as the user is not your LINE friend, or is now using a different LINE account.";
  assert.throws(() => seen('@gone'), { code: 'USER_NOT_FOUND', message: /can't be displayed/ });
  assert.equal(accountOn([]), null, 'a page that is still loading');
});

// --- reading ---

const DAYS = [
  { kind: 'day', text: 'Fri, Dec 25' },
  { kind: 'system', text: 'Lee joined the chat.' },
  text('first', '9:00 AM', { mine: false, sender: 'Lee' }),
  { kind: 'day', text: 'Yesterday' },
  ...Array.from({ length: 30 }, (_, i) => text(i % 3 ? 'OK' : `line ${i}`, `10:${String(i).padStart(2, '0')} AM`, i % 2 ? {} : { mine: false, sender: 'Lee' })),
  { kind: 'day', text: 'Today' },
  { kind: 'file', text: 'quote.pdf', time: '8:00 PM', mine: true },
  { kind: 'video', length: '02:18', time: '8:01 PM', mine: true },
  { kind: 'photo', time: '8:02 PM', mine: false, sender: 'Lee' },
  { kind: 'sticker', time: '8:03 PM', mine: false, sender: 'Lee' },
];

test('messages: all of a chat, page by page, with dates in place of the days', () => {
  const { line } = start({ chats: [{ title: 'Lee', messages: DAYS }] });
  line.openByTitle('Lee');
  const { messages, start: isStart } = line.messages(1000);
  assert.equal(isStart, true);
  assert.equal(messages.length, 36);
  assert.deepEqual(messages[0], { date: '2026-12-25', kind: 'system', text: 'Lee joined the chat.' });
  assert.deepEqual(messages[1], { date: '2026-12-25', kind: 'text', text: 'first', time: '09:00', sender: 'Lee', mine: false });
  assert.deepEqual(messages.slice(2, 32).map((m) => m.time), Array.from({ length: 30 }, (_, i) => `10:${String(i).padStart(2, '0')}`));
  assert.ok(messages.slice(2, 32).every((m) => m.date === '2026-12-26'));
  assert.deepEqual(messages.slice(32), [
    { date: '2026-12-27', kind: 'file', text: 'quote.pdf', time: '20:00', mine: true },
    { date: '2026-12-27', kind: 'video', length: '02:18', time: '20:01', mine: true },
    { date: '2026-12-27', kind: 'photo', time: '20:02', sender: 'Lee', mine: false },
    { date: '2026-12-27', kind: 'sticker', time: '20:03', sender: 'Lee', mine: false },
  ]);
});

test('messages: the newest ones, and it goes up only to the day above them', () => {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: DAYS, opensAt: 0 }] });
  line.openByTitle('Lee');
  assert.deepEqual(line.messages(2), {
    messages: [
      { date: '2026-12-27', kind: 'photo', time: '20:02', sender: 'Lee', mine: false },
      { date: '2026-12-27', kind: 'sticker', time: '20:03', sender: 'Lee', mine: false },
    ],
    start: false,
  });
  assert.equal(tablet.called('drag'), 0, 'the day was on the screen');
  const older = line.messages(5);
  assert.deepEqual([older.messages[0].date, older.messages[0].time, older.start], ['2026-12-26', '10:29', false]);
});

test('messages: the day above the wanted ones is found also after some turns back, and what goes wrong up there costs none', () => {
  const messages = [{ kind: 'day', text: 'Today' }, ...Array.from({ length: 30 }, (_, i) => text(`line ${i}`, '9:00 AM', { height: 180 }))];
  const read = (change) => {
    const { tablet, line } = start({ chats: [{ title: 'Lee', messages }] });
    line.openByTitle('Lee');
    change(tablet);
    const { messages: got, ...rest } = line.messages(5);
    return { texts: got.map((m) => m.text).join(), dates: [...new Set(got.map((m) => m.date))], ...rest };
  };
  const newest = 'line 25,line 26,line 27,line 28,line 29';
  const found = read((tablet) => {
    const { drag } = tablet;
    let drags = 0;
    tablet.drag = function everyFourthGoesTwiceAsFar(...args) {
      drag.apply(this, args);
      if (++drags % 4 === 0) drag.apply(this, args);
    };
  });
  assert.deepEqual(found, { texts: newest, dates: ['2026-12-27'], start: false });
  const failed = new LineError('TABLET_FAILED', 'android layout failed (exit 1)');
  const missed = read((tablet) => (tablet.fails = () => (tablet.called('drag') > 3 ? failed : null)));
  assert.deepEqual(missed, { texts: newest, dates: [undefined], start: false });
});

test('messages: a message that is taller than the screen, and a chat without any', () => {
  const messages = [{ kind: 'day', text: 'Today' }, text('before', '9:00 AM'), text('long', '9:01 AM', { height: 5000 }), text('after', '9:02 AM')];
  const { line } = start({ chats: [{ title: 'Lee', messages }, { title: 'Kim' }] });
  line.openByTitle('Lee');
  assert.deepEqual(line.messages(10).messages.map((m) => m.text), ['before', 'long', 'after']);
  line.openByTitle('Kim');
  assert.deepEqual(line.messages(10), { messages: [], start: true });
});

test('messages: in a group everybody has a name, also where LINE shows it only once', () => {
  const from = (sender, time, i) => text(`${sender} ${i}`, time, { mine: false, sender });
  const messages = [{ kind: 'day', text: 'Today' }, ...Array.from({ length: 60 }, (_, i) => from(['Lee', 'Kim', 'Wu'][Math.floor(i / 4) % 3], `9:${String(10 + Math.floor(i / 8)).padStart(2, '0')} AM`, i))];
  const { line } = start({ chats: [{ title: 'Print shop', members: 3, messages }] });
  line.openByTitle('Print shop');
  assert.deepEqual(line.messages(100).messages.map((m) => [m.sender, m.text]), messages.slice(1).map((m) => [m.sender, m.text]));
});

test('messages: a message that grows when it comes into view hides none and doubles none', () => {
  const link = (i) => text(`page ${i}`, '9:00 AM', { mine: false, sender: 'Lee', grows: 460 });
  const messages = [{ kind: 'day', text: 'Today' }, ...Array.from({ length: 24 }, (_, i) => (i % 3 ? text(`OK ${i}`, '9:00 AM') : link(i)))];
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages }] });
  line.openByTitle('Lee');
  const { messages: got, start: isStart, stopped } = line.messages(100);
  assert.deepEqual(got.map((m) => m.text), messages.slice(1).map((m) => m.text));
  assert.deepEqual([isStart, stopped], [true, undefined]);
  assert.ok(tablet.calls.some(([name, by]) => name === 'drag' && by < 0), 'it turned back for some');
});

test('messages: what was read counts when the older ones cannot be, and it says why', () => {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: DAYS }] });
  line.openByTitle('Lee');
  const failed = new LineError('TABLET_FAILED', 'android layout failed (exit 1)');
  tablet.fails = () => (tablet.called('drag') > 1 ? failed : null);
  const { messages, start: isStart, stopped } = line.messages(1000);
  assert.deepEqual([isStart, stopped], [false, 'android layout failed (exit 1)']);
  assert.ok(messages.length > 10 && messages.length < 36, `${messages.length} messages`);
  assert.deepEqual(messages.at(-1), { date: '2026-12-27', kind: 'sticker', time: '20:03', sender: 'Lee', mine: false });

  tablet.fails = () => failed;
  assert.throws(() => line.messages(5), { code: 'TABLET_FAILED' }, 'not even the newest');
});

test('messages: reading back ends after 5 minutes, with what there is by then', () => {
  const messages = [{ kind: 'day', text: 'Today' }, ...Array.from({ length: 400 }, (_, i) => text(`line ${i}`, '9:00 AM'))];
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages }] });
  line.openByTitle('Lee');
  tablet.lookSeconds = 20;
  const { messages: got, start: isStart, stopped } = line.messages(1000);
  assert.deepEqual([isStart, stopped], [false, 'reading back took more than 5 minutes']);
  assert.ok(got.length > 100 && got.length < 300, `${got.length} messages`);
  assert.deepEqual(got.map((m) => m.text), messages.slice(-got.length).map((m) => m.text));
});

test('messages: where nothing tells them apart, it says so in place of a number that may be wrong', () => {
  const same = Array.from({ length: 40 }, () => ({ kind: 'photo', time: '9:00 AM', mine: true }));
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: same }] });
  line.openByTitle('Lee');
  const { drag } = tablet;
  tablet.drag = function tooFar(...args) {
    drag.apply(this, args);
    drag.apply(this, args);
  };
  const { messages, start: isStart, stopped } = line.messages(1000);
  assert.deepEqual([isStart, stopped], [false, 'LINE did not show a page that follows on the one before']);
  assert.ok(messages.length >= 4 && messages.length <= 6, `${messages.length} messages`);
});

test('messages: a list that no longer moves is not the beginning, as long as its first message is cut off', () => {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: [...DAYS.slice(0, 20), { ...text('tall', '10:20 AM'), height: 900 }, ...DAYS.slice(-5)] }] });
  line.openByTitle('Lee');
  tablet.losesDrags = 100;
  const { messages, start: isStart, stopped } = line.messages(1000);
  assert.deepEqual([isStart, stopped], [false, 'LINE did not show what is above the rows on the screen']);
  assert.deepEqual(messages.map((m) => m.kind), ['text', 'file', 'video', 'photo', 'sticker']);
});

test('messages: two lost drags in a row are not the beginning either, beside the label of a day, where nothing is cut off', () => {
  for (const [height, first] of [[545, 'day'], [579, 'text']]) {
    const messages = [{ kind: 'day', text: 'Yesterday' }, text('older', '9:00 PM'), { kind: 'day', text: 'Today' }, text('a', '9:01 AM', { height: 500 }), text('b', '9:02 AM', { height })];
    const { tablet, line } = start({ chats: [{ title: 'Lee', messages }] });
    line.openByTitle('Lee');
    const [uppermost] = messageRows(line.look());
    assert.deepEqual([uppermost.kind, uppermost.top > 78], [first, true]);
    tablet.losesDrags = 2;
    const all = line.messages(10);
    assert.deepEqual([all.messages.map((m) => m.text), all.start], [['older', 'a', 'b'], true], first);
  }
});

test('messages: a card that fills the screen hides nothing above it, also when a late drag comes with the next one', () => {
  const card = (words, height) => ({ kind: 'card', text: words, time: '9:02 AM', height, mine: false, sender: 'Shop' });
  const first = Array.from({ length: 20 }, (_, i) => text(`${i}`, '9:00 AM'));
  for (let height = 1500; height < 3000; height += 100) {
    const messages = [{ kind: 'day', text: 'Today' }, ...first, card('A new shop', 700), text('OK', '9:02 AM'), card('Winter sale', height), text('last', '9:03 AM')];
    for (let late = 1; late < 8; late++) {
      const { tablet, line } = start({ chats: [{ title: 'Shop', messages }] });
      line.openByTitle('Shop');
      const { drag } = tablet;
      const drags = [];
      tablet.drag = function oneIsLate(...args) {
        drags.push(args);
        if (drags.length !== late) for (const each of drags.length === late + 1 ? drags.slice(-2) : [args]) drag.apply(this, each);
      };
      const words = line.messages(100).messages.map((m) => m.text);
      assert.deepEqual(words, [...first.map((m) => m.text), 'A new shop\nOpen', 'OK', 'Winter sale\nOpen', 'last'], `${height} pixels, drag ${late}`);
    }
  }
});

test('messages: a cut-off card is not returned as if it were all there was to say', () => {
  const messages = [{ kind: 'day', text: 'Today' }, { kind: 'card', text: 'Winter sale', time: '9:00 AM', height: 900, mine: false, sender: 'Shop' }, text('Nice', '9:01 AM', { height: 600 })];
  const { tablet, line } = start({ chats: [{ title: 'Shop', messages }] });
  line.openByTitle('Shop');
  const all = line.messages(10);
  assert.deepEqual(all.messages[0], { date: '2026-12-27', kind: 'other', text: 'Winter sale\nOpen', time: '09:00', sender: 'Shop', mine: false });
  tablet.drag = () => {
    throw new LineError('TIMEOUT', 'android input did not answer in 40 s');
  };
  assert.deepEqual(line.messages(10), { messages: [{ kind: 'text', text: 'Nice', time: '09:01', mine: true }], start: false, stopped: 'android input did not answer in 40 s' });
});

test('messages: two days that begin with photos at the same minutes are not taken for one', () => {
  const photos = (...heights) => heights.map((height, i) => ({ kind: 'photo', time: `9:0${i} AM`, mine: true, height }));
  const between = ['a', 'b', 'c', 'd'].map((words) => text(words, '10:00 AM', { height: 50 }));
  const messages = [{ kind: 'day', text: 'Yesterday' }, ...photos(500, 551), ...between, { kind: 'day', text: 'Today' }, ...photos(300, 300), text('last', '9:02 AM', { height: 640 })];
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages }] });
  line.openByTitle('Lee');
  const { drag } = tablet;
  const drags = [];
  tablet.drag = function theFirstComesWithTheThird(...args) {
    drags.push(args);
    if (drags.length > 1) for (const each of drags.length === 3 ? [drags[0], args] : [args]) drag.apply(this, each);
  };
  const { messages: got, start: isStart } = line.messages(100);
  assert.deepEqual([got.map((m) => m.text ?? m.kind), isStart], [['photo', 'photo', 'a', 'b', 'c', 'd', 'photo', 'photo', 'last'], true]);
});

// Chats in which the same comes again. `drags` says which of the drags come late, together with the next one, or get
// lost.
const repeats = (() => {
  const day = (label) => ({ kind: 'day', text: label });
  const shop = (more) => ({ mine: false, sender: 'Shop', ...more });
  const card = (words, time, height) => ({ kind: 'card', text: words, time, height, ...shop() });
  const video = (time) => ({ kind: 'video', length: '00:20', time, ...shop() });
  const photo = (time, more) => ({ kind: 'photo', time, ...shop(more) });
  const link = (more) => text('The winter sale ends on Friday', '9:00 AM', shop(more));
  const sale = (more) => [card('A new shop', '9:00 AM', 300), photo('9:01 AM', { mine: true, ...more }), card('Winter sale', '9:02 AM', 1500)];
  const morning = [text('OK', '9:00 AM', shop({ grows: 60 })), text('This reminder comes every morning', '9:01 AM', shop()), text('And this one, with a link to a page', '9:02 AM', { grows: 460 }), text('OK', '9:03 AM', shop())];
  return {
    'what was read while it turned back tells where it is': {
      messages: [day('Today'), video('8:59 AM'), link({ grows: 125 }), card('Winter sale', '9:01 AM', 1500), link(), card('Winter sale', '9:01 AM', 300)],
    },
    'a page that disagrees with the rows shows that the one before was put wrongly': {
      drags: { 8: 'late' },
      messages: [day('Today'), ...sale({ grows: 230 }), ...sale()],
    },
    'a page is not where the drag can hardly have put it': {
      drags: { 1: 'late' },
      messages: [
        day('Dec 24'), text('Something else, and with a link', '9:12 AM', shop({ grows: 460 })), ...morning, text('OK', '9:10 AM', { grows: 460 }), video('9:11 AM'), photo('9:12 AM', { mine: true, height: 90 }),
        ...morning, text('OK', '9:10 AM'), text('That was all for this morning', '9:11 AM'),
        day('Today'), ...morning, photo('9:10 AM', { mine: true, grows: 460 }), card('A new shop', '9:10 AM', 300),
      ],
    },
    'two lost drags on the way back are not its newest message': {
      drags: { 3: 'lost', 4: 'lost' },
      messages: [
        day('Dec 16'), photo('9:00 AM'), text('Thanks!', '9:10 AM', shop({ grows: 230 })), text('See you at the opening of the shop', '9:12 AM', shop()), day('Dec 24'), photo('9:00 AM'),
        day('Dec 25'), photo('9:00 AM'), video('9:10 AM'), { kind: 'file', text: 'quote.pdf', time: '9:11 AM', ...shop() }, day('Dec 26'), photo('9:00 AM'), day('Dec 27'), photo('9:00 AM'), text('OK', '9:10 AM', shop()),
      ],
    },
  };
})();

for (const [why, { drags = {}, messages }] of Object.entries(repeats)) {
  test(`messages: a chat that repeats itself is read whole: ${why}`, () => {
    const { tablet, line } = start({ chats: [{ title: 'Shop', messages: messages.map((m) => ({ ...m })) }] }); // each comes into view on its own
    line.openByTitle('Shop');
    const { drag } = tablet;
    let count = 0;
    let late = [];
    tablet.drag = function someGoWrong(...args) {
      const how = drags[++count];
      if (how === 'late') late.push(args);
      if (how) return;
      for (const each of [...late, args]) drag.apply(this, each);
      late = [];
      this.draw(); // LINE loads the previews before the next look
    };
    const { messages: got, ...rest } = line.messages(100);
    const words = (m) => (m.kind === 'card' ? `${m.text}\nOpen` : (m.text ?? m.kind));
    assert.deepEqual([got.map(words), rest], [messages.filter((m) => m.kind !== 'day').map(words), { start: true }]);
  });
}

// Chats as they can come: bursts within one minute, the same words again and again, days that begin with the same
// messages at the same minutes, link previews that load at once or late, cards taller than a page, and a busy Mac on
// which some drags get lost and others come late. (RANDOM_CHATS=1000 reads more of them.)
test('messages: of any chat no message is lost, doubled or mixed with another', () => {
  let seed;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const some = (minute) => {
    const kind = pick(['text', 'text', 'text', 'text', 'photo', 'sticker', 'video', 'file', 'card', 'system']);
    if (kind === 'system') return { kind, text: 'Lee unsent a message.' };
    return {
      kind,
      time: `1:${String(minute).padStart(2, '0')} AM`,
      ...pick([{ mine: true }, { mine: false, sender: 'Lee' }, { mine: false, sender: 'Kim' }]),
      ...{ text: { text: pick(['OK', 'Thanks!', `Message ${Math.floor(random() * 1e6)} has words of its own`]) }, file: { text: pick(['quote.pdf', 'card.png']) }, card: { text: pick(['Winter sale', 'A new shop']), height: pick([300, 700, 1500]) }, video: { length: pick(['00:20', '01:10']) } }[kind],
      ...(random() < 0.3 && ['text', 'photo'].includes(kind) ? { grows: pick([60, 125, 230, 460]) } : {}),
    };
  };
  const oneDay = () => {
    let minute = 0;
    return [{ kind: 'day', text: 'Today' }, ...Array.from({ length: 40 }, () => some((minute += random() < 0.5 ? 0 : 1)))];
  };
  const daysAlike = () => {
    const each = Array.from({ length: pick([1, 2, 3, 4]) }, (_, i) => some(i));
    const more = () => Array.from({ length: pick([0, 1, 2, 3]) }, (_, i) => some(10 + i));
    return Array.from({ length: 12 }, (_, i) => [{ kind: 'day', text: `Dec ${16 + i}` }, ...each.map((m) => ({ ...m })), ...more()]).flat();
  };
  const words = (m) => ({ text: m.text, file: m.text, card: `${m.text}\nOpen`, system: m.text, video: m.length })[m.kind] ?? '';
  const chats = Number(process.env.RANDOM_CHATS ?? 30);
  let whole = 0;
  for (let chat = 0; chat < chats; chat++) {
    seed = 1 + chat * 1e6; // each is the same in every run
    const messages = chat % 2 ? daysAlike() : oneDay();
    const { tablet, line } = start({ chats: [{ title: 'Lee', messages }] });
    tablet.dragLoss = pick([8, 12, 18]);
    line.openByTitle('Lee');
    const { drag, layout } = tablet;
    const late = [];
    tablet.drag = function onBusyMac(...args) {
      const luck = random();
      if (luck < 0.1) late.push({ at: this.looks + pick([1, 2, 3]), args });
      else if (luck < 0.9) drag.apply(this, args);
      if (chat % 4 > 1) this.draw(); // LINE mostly loads the previews before the next look
    };
    tablet.layout = function thenTheLateOnes() {
      while (late[0]?.at <= this.looks) drag.apply(this, late.shift().args);
      return layout.call(this);
    };
    const { messages: got, stopped } = line.messages(100);
    const all = messages.filter((m) => m.kind !== 'day');
    const wanted = all.slice(-got.length);
    assert.deepEqual(got.map((m) => m.kind), wanted.map((m) => (m.kind === 'card' ? 'other' : m.kind)), `chat ${chat}`);
    assert.deepEqual(got.map((m) => m.text ?? m.length ?? '').slice(1), wanted.map(words).slice(1), `chat ${chat}`);
    if (!stopped) assert.equal(got.length, all.length, `chat ${chat}`);
    whole += !stopped;
  }
  assert.ok(whole >= 0.8 * chats, `${whole} of ${chats} chats were read to their beginning`);
});

test('messages: LINE that opens a chat further up is brought to the newest message', () => {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: DAYS, opensAt: 300 }] });
  line.openByTitle('Lee');
  const taps = tablet.taps().length;
  tablet.losesTaps = 1;
  assert.equal(line.messages(1).messages[0].kind, 'sticker');
  line.toNewest();
  assert.equal(tablet.taps().length, taps + 2, 'the first one was lost, and no third one is needed');
});

// --- sending ---

function chatWith(messages, more = {}) {
  const { tablet, line } = start({ chats: [{ title: 'Lee', messages: [...messages], ...more }] });
  line.openByTitle('Lee');
  const commits = [];
  return { tablet, line, commits, commit: () => commits.push(tablet.sent.length) };
}

test('sendText: types it, checks it, commits once before the one tap, and waits for its time', () => {
  const { tablet, line, commits, commit } = chatWith([{ kind: 'day', text: 'Today' }, text('Same words', '9:49 PM')], { hasMenu: true });
  const sent = line.sendText('Same words', commit);
  assert.deepEqual(tablet.sent, [{ to: 'Lee', kind: 'text', text: 'Same words' }]);
  assert.deepEqual(commits, [0], 'before it was sent');
  assert.match(sent.time, /^21:5\d$|^21:49$/);
  assert.equal(tablet.chat.messages.length, 3);
});

test('sendText: a dry run, another text in the field, or another chat sends nothing and clears the field', () => {
  const dry = chatWith([]);
  assert.equal(dry.line.sendText('Hello', null), undefined);

  const other = chatWith([]);
  other.tablet.mistypes = (words) => words.replace('!', '1');
  assert.throws(() => other.line.sendText('Hello!', other.commit), { code: 'TEXT_MISMATCH' });

  const moved = chatWith([]);
  moved.tablet.mistypes = (words) => {
    moved.tablet.chat.header = 'Kim';
    return words;
  };
  assert.throws(() => moved.line.sendText('Hello', moved.commit), { code: 'TEXT_MISMATCH' });

  for (const { tablet, commits } of [dry, other, moved]) {
    assert.deepEqual([tablet.sent, commits, tablet.chat.draft], [[], [], '']);
  }
});

test('whatever is to be sent, nothing is, when another chat than the one that was opened is on the screen', () => {
  const file = { name: 'card.png', size: 1000, seconds: null };
  const sends = {
    text: (line, commit) => line.sendText('Hello', commit),
    file: (line, commit) => line.sendFile(file, commit),
    photo: (line, commit) => line.sendPicture(file, commit),
  };
  for (const [name, send] of Object.entries(sends)) {
    const { tablet, line, commits, commit } = chatWith([]);
    tablet.putFile('/x/card.png', 'card.png');
    tablet.chat.header = 'Kim';
    assert.throws(() => send(line, commit), { code: 'TABLET_SCREEN' }, name);
    assert.deepEqual([tablet.sent, commits, tablet.chat.draft, tablet.panel], [[], [], '', null], name);
  }
  const { tablet, line, commits, commit } = chatWith([]);
  tablet.putFile('/x/card.png', 'card.png');
  Object.defineProperty(tablet.chat, 'header', { get: () => (tablet.picked ? 'Kim' : 'Lee') });
  assert.throws(() => line.sendPicture(file, commit), { code: 'TABLET_SCREEN' }, 'it changes in the gallery');
  assert.deepEqual([tablet.sent, commits], [[], []]);
});

test('sendText: without internet it is unconfirmed, and never sent a second time', () => {
  const { tablet, line, commits, commit } = chatWith([text('Hello', '9:49 PM')]);
  tablet.offline = true;
  assert.throws(() => line.sendText('Hello', commit), { code: 'SEND_UNCONFIRMED' });
  assert.equal(tablet.sent.length, 1);
  assert.deepEqual(commits, [0]);
});

test('a message of ours with the same words from another time is never taken for the one just sent', () => {
  const { tablet, line } = chatWith([text('Hello', '')]);
  const send = () => line.tapAndConfirm({ center: [0, 0] }, () => {}, { before: [], isIt: (row) => row.text === 'Hello' });
  const old = tablet.chat.messages[0];
  for (const time of ['8:49 PM', '9:40 PM', '9:49 AM', '9:55 PM', '11:00 PM']) {
    Object.assign(tablet, { seconds: 0 });
    old.time = time;
    assert.throws(send, { code: 'SEND_UNCONFIRMED' }, time);
  }
  Object.assign(tablet, { seconds: 0 });
  old.time = '9:49 PM';
  assert.equal(send().text, 'Hello');
});

test('sendText: the same words from somebody else, or in another chat, do not confirm it', () => {
  const answered = (more, header) => {
    const { tablet, line, commit } = chatWith([]);
    const { send } = tablet;
    tablet.send = function sendAndGetAnother(message) {
      send.call(this, message);
      this.chat.messages.push(text('Hello', '9:49 PM', more));
      this.chat.header = header;
    };
    tablet.offline = true;
    return () => line.sendText('Hello', commit).text;
  };
  assert.throws(answered({ mine: false, sender: 'Lee' }), { code: 'SEND_UNCONFIRMED' });
  assert.throws(answered({}, 'Kim'), { code: 'SEND_UNCONFIRMED' });
  assert.equal(answered({})(), 'Hello', 'one of ours does');
});

test('a send is confirmed also when it takes minutes, and when somebody else writes right after it', () => {
  const { tablet, line, commit } = chatWith([text('Before', '9:40 PM')]);
  tablet.putFile('/x/video.mp4', 'video.mp4');
  tablet.videoLength = '00:58';
  const { send } = tablet;
  tablet.send = function sendAndGetAnAnswer(message) {
    this.seconds += 200; // LINE gives a video the time at which it has gone out
    send.call(this, message);
    this.chat.messages.push(text('On my way', '9:53 PM', { mine: false, sender: 'Lee' }));
  };
  assert.equal(line.sendPicture({ name: 'video.mp4', size: 9_000_000, seconds: 58.4 }, commit).time, '21:52');
});

test('sendFile: through Android\'s window to the outbox, whatever folder it shows first', () => {
  for (const folder of ['Recent', 'Download', 'line-send']) {
    const { tablet, line, commits, commit } = chatWith([]);
    tablet.putFile('/x/quote.pdf', 'quote.pdf');
    tablet.lastFolder = folder;
    const sent = line.sendFile({ name: 'quote.pdf', size: 1000 }, commit);
    assert.deepEqual(tablet.sent, [{ to: 'Lee', kind: 'file', text: 'quote.pdf' }], folder);
    assert.deepEqual([sent.kind, sent.text, commits], ['file', 'quote.pdf', [0]]);
  }
});

test('sendFile: through Google\'s copy of that window too, as the tablet on Linux and Windows has it', () => {
  const { tablet, line, commit } = chatWith([]);
  tablet.picker = { app: 'com.google.android.documentsui', storage: 'sdk_gphone64_x86_64' };
  tablet.putFile('/x/quote.pdf', 'quote.pdf');
  line.sendFile({ name: 'quote.pdf', size: 1000 }, commit);
  assert.deepEqual(tablet.sent, [{ to: 'Lee', kind: 'file', text: 'quote.pdf' }]);
});

test('sendFile: a dry run, or a question about something else, is answered with Cancel', () => {
  const dry = chatWith([]);
  dry.tablet.putFile('/x/quote.pdf', 'quote.pdf');
  assert.equal(dry.line.sendFile({ name: 'quote.pdf', size: 1000 }, null), null);

  for (const isDry of [false, true]) {
    const { tablet, line, commits, commit } = chatWith([]);
    tablet.putFile('/x/quote.pdf', 'quote.pdf');
    tablet.asksAbout = 'quote (1).pdf';
    assert.throws(() => line.sendFile({ name: 'quote.pdf', size: 1000 }, isDry ? null : commit), { code: 'SEND_DIALOG_MISMATCH' });
    assert.deepEqual([tablet.sent, commits, tablet.question], [[], [], null]);
  }
  assert.deepEqual(dry.tablet.sent, []);
});

test('sendPicture: a photo goes in its original quality; one of the same minute before it does not count', () => {
  const { tablet, line, commits, commit } = chatWith([{ kind: 'photo', time: '9:49 PM', mine: true }]);
  tablet.putFile('/x/card.png', 'card.png');
  tablet.appears = 6;
  const sent = line.sendPicture({ name: 'card.png', size: 1000, seconds: null }, commit);
  assert.deepEqual(tablet.sent, [{ to: 'Lee', kind: 'photo', isOriginal: true }]);
  assert.equal(sent.kind, 'photo');
  assert.deepEqual(commits, [0]);
  assert.ok(tablet.chat.messages.at(-1).arrived <= tablet.looks, 'it waited for the new one');
});

test('sendPicture: a video is known by its length, before it is sent and after', () => {
  const video = { name: 'video.mp4', size: 9_000_000, seconds: 58.4 };
  const send = ({ tablet, line, commit }, inGallery, inChat = inGallery) => {
    tablet.putFile('/x/video.mp4', 'video.mp4');
    Object.assign(tablet, { videoLength: inGallery, sentLength: inChat });
    return line.sendPicture(video, commit).length;
  };
  // LINE can cut a video that it encodes anew a little shorter.
  for (const shown of ['00:58', '00:57', '00:59']) assert.equal(send(chatWith([]), shown), shown);

  const another = chatWith([]);
  assert.throws(() => send(another, '01:20'), { code: 'TABLET_SCREEN' });
  assert.deepEqual([another.tablet.sent, another.commits], [[], []]);

  const changed = chatWith([]);
  assert.throws(() => send(changed, '00:58', '01:20'), { code: 'SEND_UNCONFIRMED' });
  assert.equal(changed.tablet.sent.length, 1);
});

test('sendPicture: with another picture or a video on the tablet, or in a dry run, nothing is sent', () => {
  const file = { name: 'card.png', size: 1000, seconds: null };
  const two = chatWith([]);
  two.tablet.putFile('/x/card.png', 'card.png');
  two.tablet.otherPictures = 1;
  assert.throws(() => two.line.sendPicture(file, two.commit), { code: 'TABLET_SCREEN' });

  const video = chatWith([]);
  video.tablet.putFile('/x/video.mp4', 'video.mp4');
  video.tablet.videoLength = '00:58';
  assert.throws(() => video.line.sendPicture(file, video.commit), { code: 'TABLET_SCREEN' });
  assert.equal(video.tablet.picked, null);

  const dry = chatWith([]);
  dry.tablet.putFile('/x/card.png', 'card.png');
  assert.equal(dry.line.sendPicture(file, null), null);
  for (const { tablet, commits } of [two, video, dry]) assert.deepEqual([tablet.sent, commits], [[], []]);
});

test('leave: no chat stays open, LINE goes to the background, and it is never an error', () => {
  const { tablet, line } = chatWith([]);
  line.leave();
  assert.deepEqual([tablet.chat, tablet.page], [null, 'away']);
  tablet.openLink = () => {
    throw new LineError('TABLET_FAILED', 'Android could not open a link in LINE');
  };
  tablet.page = 'list';
  line.leave();
  assert.equal(tablet.page, 'away', 'in the background all the same');
  tablet.leaveLine = tablet.openLink;
  line.leave();
});
