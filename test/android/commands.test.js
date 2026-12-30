import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { main } from '../../lib/android/cli.js';
import { LineError } from '../../lib/errors.js';
import { REPO_ROOT } from '../../lib/logdir.js';
import { readRecords } from '../../lib/sendlog.js';
import { FakeLine } from '../helpers/fake-line.js';
import { HOSTS, tempDir } from '../helpers/fake-tablet.js';
import { writeVideo } from '../helpers/video.js';

// line-tablet's commands from the command line to the fake LINE. All chats are invented.

function setup(opts = {}) {
  const tablet = new FakeLine({
    chats: [
      { title: 'Lee', when: '9:40 PM', preview: 'See you then', unread: 1, messages: [{ kind: 'day', text: 'Today' }, { kind: 'text', text: 'See you then', time: '9:40 PM', mine: false, sender: 'Lee' }] },
      { title: 'Print shop', members: 5, when: 'Yesterday', preview: 'The cards are ready' },
      { title: 'Sample notes', when: '12/14', preview: 'old' },
    ],
    friends: [{ title: 'Lee' }, { title: 'Print shop', members: 5 }, { title: 'Kim' }],
    accounts: { '@shop': { name: 'Sample Shop', official: true, friend: true }, '@new': { name: 'New Shop', official: true, friend: false }, '~samplekim': { name: 'Kim', friend: false } },
    ...opts,
  });
  const ctx = { stateDir: tempDir('state'), repoRoot: REPO_ROOT, now: tablet.now, sleep: tablet.sleep };
  const logDir = tempDir('log');
  // Runs a command line, and returns what it printed. `status` is its exit status.
  const run = async (...args) => {
    let printed = '';
    const stdout = new Writable({ write: (chunk, _, done) => done((printed += chunk) && null) });
    const status = await main(args, { stdout, device: tablet, ctx });
    return { ...JSON.parse(printed), status: undefined, result: JSON.parse(printed).status, exit: status };
  };
  const log = () => readRecords(logDir).map(({ key, status }) => `${key} ${status}`);
  return { tablet, ctx, logDir, run, log };
}

function files(...names) {
  const dir = tempDir('files');
  return names.flatMap((name) => {
    const file = path.join(dir, name);
    if (name.endsWith('.mp4')) writeVideo(file, name.startsWith('long') ? 301 : 20);
    else fs.writeFileSync(file, `invented: ${name}`);
    return ['--file', file];
  });
}

const isLeft = ({ page, chat }) => page === 'away' && chat === null;

test('list-chats: the newest chats with their dates, and none is opened', async () => {
  const { tablet, run } = setup();
  const { chats, exit } = await run('list-chats', '--limit', '2');
  assert.equal(exit, 0);
  assert.deepEqual(chats, [
    { title: 'Lee', unread: 1, preview: 'See you then', date: '2026-12-27', time: '21:40' },
    { title: 'Print shop', members: 5, preview: 'The cards are ready', date: '2026-12-26' },
  ]);
  assert.ok(isLeft(tablet));
});

test('list-chats --query: chats, messages and friends for each word, once', async () => {
  const { tablet, run } = setup();
  const { results } = await run('list-chats', '--query', 'Lee', '--query', 'cards', '--query', ' Lee ', '--query', 'See you');
  assert.deepEqual(results, [
    { query: 'Lee', chats: [{ title: 'Lee', unread: 1 }], messages: [], friends: [{ title: 'Lee' }] },
    { query: 'cards', chats: [], messages: [], friends: [] },
    { query: 'See you', chats: [], messages: [{ title: 'Lee', about: '1 message found.' }], friends: [] },
  ]);
  assert.equal((await run('list-chats', '--query', ' ')).error.code, 'USAGE');
  assert.equal((await run('list-chats', ...Array.from({ length: 31 }, (_, i) => `--query=${i}`))).error.code, 'USAGE');
  assert.ok(isLeft(tablet));
});

test('read: the chat, its messages and a picture of it in the log dir', async () => {
  const { tablet, logDir, run } = setup();
  const read = await run('read', '--chat', 'Lee', '--last', '5', '--screenshot', '--log-dir', logDir);
  assert.deepEqual(read.chat, { title: 'Lee', unread: 1 });
  assert.deepEqual(read.messages, [{ date: '2026-12-27', kind: 'text', text: 'See you then', time: '21:40', sender: 'Lee', mine: false }]);
  assert.equal(read.start, true);
  assert.equal(path.dirname(read.screenshot), logDir);
  assert.equal((await run('read', '--chat', 'Lee', '--screenshot')).error.code, 'LOG_DIR_REQUIRED');
  assert.ok(isLeft(tablet));
});

test('read: after an error in the open chat it still says which one it was, and what was unread', async () => {
  const { tablet, run } = setup();
  const { open } = tablet;
  const failed = new LineError('TABLET_FAILED', 'android layout failed (exit 1)', { stderr: 'busy' });
  tablet.open = function thenItFails(chat) {
    open.call(this, chat);
    const { looks } = this;
    this.fails = () => (this.looks > looks + 1 ? failed : null);
  };
  const { error, exit } = await run('read', '--chat', 'Lee');
  assert.equal(exit, 1);
  assert.deepEqual([error.code, error.details], ['TABLET_FAILED', { stderr: 'busy', chat: { title: 'Lee', unread: 1 } }]);
  assert.ok(isLeft(tablet));
});

test('read: when the older messages can not be read, the newest count, and it says so', async () => {
  const messages = [{ kind: 'day', text: 'Today' }, ...Array.from({ length: 40 }, (_, i) => ({ kind: 'text', text: `line ${i}`, time: '9:00 AM', mine: true }))];
  const { tablet, run } = setup({ chats: [{ title: 'Lee', messages }] });
  tablet.drag = () => {
    throw new LineError('TIMEOUT', 'adb shell did not answer in 20 s');
  };
  const read = await run('read', '--chat', 'Lee', '--last', '30');
  assert.deepEqual([read.ok, read.start, read.stopped], [true, false, 'adb shell did not answer in 20 s']);
  assert.ok(read.messages.length > 15 && read.messages.length < 30, `${read.messages.length} messages`);
  assert.equal(read.messages.at(-1).text, 'line 39');
});

test('list-chats and read: midnight in the middle of it does not move "Today" by a day', async () => {
  const { tablet, run } = setup();
  const label = (today, later) => (tablet.clock() < '2026-12-28' ? today : later);
  const day = { kind: 'day', get text() { return label('Today', 'Yesterday'); } };
  tablet.chats = [{ title: 'Lee', get when() { return label('9:40 PM', 'Yesterday'); }, messages: [day, { kind: 'text', text: 'Hello', time: '9:40 PM', mine: true }] }];
  for (let second = 0; second < 60; second++) {
    const start = () => (tablet.seconds = 2 * 3600 + 10 * 60 + second); // 23:59
    start();
    assert.equal((await run('list-chats')).chats[0].date, '2026-12-27', `list-chats at 23:59:${second}`);
    start();
    assert.equal((await run('read', '--chat', 'Lee')).messages[0].date, '2026-12-27', `read at 23:59:${second}`);
  }
});

test('send-text: logged step by step, and a second time with the same key does not touch the tablet', async () => {
  const { tablet, logDir, run, log } = setup();
  const args = ['send-text', '--chat', 'Lee', '--text', 'At nine then', '--key', 'k1', '--log-dir', logDir];
  const sent = await run(...args);
  assert.deepEqual([sent.result, sent.key, sent.chat, sent.time], ['sent', 'k1', { title: 'Lee', unread: 1 }, tablet.clock().slice(11)]);
  assert.deepEqual(log(), ['k1 started', 'k1 committing', 'k1 sent']);
  assert.equal(tablet.called('setClock'), 1, 'the time beside the message is compared with it');
  assert.ok(isLeft(tablet));

  const calls = tablet.calls.length;
  assert.equal((await run(...args)).result, 'duplicate');
  assert.equal(tablet.calls.length, calls);
  assert.deepEqual(tablet.sent, [{ to: 'Lee', kind: 'text', text: 'At nine then' }]);
});

test('send-text: an unconfirmed message stops every later one with that log dir until it is cleared up', async () => {
  const { tablet, logDir, run, log } = setup();
  tablet.arrives = Infinity;
  const args = ['--chat', 'Lee', '--log-dir', logDir];
  const first = await run('send-text', ...args, '--text', 'one', '--key', 'k1');
  assert.deepEqual([first.exit, first.error.code, first.error.stop], [1, 'SEND_UNCONFIRMED', true]);
  assert.equal(path.dirname(first.error.details.screenshot), logDir);
  assert.equal(log().at(-1), 'k1 uncertain');
  assert.ok(isLeft(tablet));

  tablet.arrives = 1;
  assert.equal((await run('send-text', ...args, '--text', 'two', '--key', 'k2')).error.code, 'HALTED');
  assert.equal((await run('resolve', '--log-dir', logDir, '--key', 'k1', '--outcome', 'sent')).ok, true);
  assert.equal((await run('clear-halt', '--log-dir', logDir)).ok, true);
  assert.equal((await run('send-text', ...args, '--text', 'one', '--key', 'k1')).result, 'duplicate');
  assert.equal((await run('send-text', ...args, '--text', 'two', '--key', 'k2')).result, 'sent');
  assert.deepEqual(tablet.sent.map((m) => m.text), ['one', 'two']);
});

test('send-text: a message that was there before never counts as the new one, also when an old one has changed since', async () => {
  const said = (...messages) => ({ chats: [{ title: 'Lee', messages: [{ kind: 'day', text: 'Today' }, ...messages] }] });
  const wait = { kind: 'text', text: 'Wait', time: '9:48 PM', mine: false, sender: 'Lee' };
  const sends = async (lost) => {
    const { tablet, logDir, run } = setup(said(wait, { kind: 'text', text: 'OK', time: '9:49 PM', mine: true }));
    const { type } = tablet;
    tablet.type = function thenLeeUnsendsOne(field, text) {
      type.call(this, field, text);
      if (field !== 'chat_ui_message_edit') return;
      this.chat.messages[1] = { kind: 'system', text: 'Lee unsent a message.' };
      this.losesTaps = lost ? 1 : 0;
    };
    tablet.seconds = lost ? 0 : 60; // a minute after the first "OK"
    const { result, error } = await run('send-text', '--chat', 'Lee', '--text', 'OK', '--key', 'k1', '--log-dir', logDir);
    return [result ?? error.code, tablet.sent.length];
  };
  assert.deepEqual(await sends(true), ['SEND_UNCONFIRMED', 0]);
  assert.deepEqual(await sends(false), ['sent', 1]);
});

test('send-files: at midnight, when "Today" becomes "Yesterday", only a photo that has gone out counts', async () => {
  for (const lost of [true, false]) {
    const { tablet, logDir, run } = setup();
    tablet.seconds = 2 * 3600 + 10 * 60; // 23:59
    const isToday = () => tablet.clock() < '2026-12-28';
    tablet.chats = [{ title: 'Lee', messages: [{ kind: 'day', get text() { return isToday() ? 'Today' : 'Yesterday'; } }] }];
    const { tap } = tablet;
    tablet.tap = function untilTheSecondIsPicked(point) {
      tap.call(this, point);
      if (this.sent.length === 1 && this.picked?.isOriginal && isToday()) Object.assign(this, { seconds: 2 * 3600 + 11 * 60 + 5, losesTaps: lost ? 1 : 0 });
    };
    const { result, error } = await run('send-files', '--chat', 'Lee', ...files('1.png', '2.png'), '--inline', '--key', 'k1', '--log-dir', logDir);
    assert.deepEqual([result ?? error.code, tablet.sent.length], lost ? ['SEND_UNCONFIRMED', 1] : ['sent', 2]);
  }
});

test('send-files: an error after the tap says that it may have gone out, and which key that is', async () => {
  const { tablet, logDir, run } = setup();
  const { send } = tablet;
  tablet.send = function thenItIsLost(message) {
    send.call(this, message);
    if (message.text === 'two.pdf') this.fails = () => new LineError('TABLET_FAILED', 'android layout failed (exit 1)');
  };
  const two = files('one.pdf', 'two.pdf');
  const args = ['--key', 'k1', '--log-dir', logDir];
  const { error } = await run('send-files', '--chat', 'Lee', ...two, ...args);
  assert.deepEqual([error.code, error.stop, error.details.key, error.details.logged, error.details.sent], ['TABLET_FAILED', true, 'k1#2', 'uncertain', ['one.pdf']]);
  assert.match(error.action, /^The send step ran/, 'not "try again"');
  delete tablet.fails;

  assert.equal((await run('clear-halt', '--log-dir', logDir)).cleared.key, 'k1#2');
  const again = await run('send-files', '--chat', 'Lee', ...two, ...args);
  assert.deepEqual([again.error.code, again.error.details.key], ['UNCERTAIN_PREVIOUS', 'k1#2']);
  const wrong = await run('resolve', ...args, '--outcome', 'sent');
  assert.deepEqual([wrong.error.message, wrong.error.details], ['nothing to resolve: key k1 is retryable', { uncertain: ['k1#2'] }]);
  assert.equal((await run('resolve', '--key', 'k1#2', '--log-dir', logDir, '--outcome', 'sent')).ok, true);
  assert.equal((await run('send-files', '--chat', 'Lee', ...two, ...args)).result, 'sent');
  assert.deepEqual(tablet.sent.map((m) => m.text), ['one.pdf', 'two.pdf'], 'each once');
});

test('send-text: a bug\'s error is a bug before the tap that sends, and after it stops the batch like any other', async () => {
  const { tablet, logDir, run, log } = setup();
  const send = (key) => run('send-text', '--chat', 'Lee', '--text', 'one', '--key', key, '--log-dir', logDir);
  const bug = () => new TypeError('no such thing');
  tablet.fails = bug;
  assert.deepEqual([(await send('k1')).error.code, log().at(-1)], ['INTERNAL', 'k1 failed']);
  delete tablet.fails;

  tablet.send = () => (tablet.fails = bug);
  const { error } = await send('k1');
  assert.deepEqual([error.code, error.message, error.stop, error.details], ['SEND_UNCONFIRMED', 'an error after the step that sends: no such thing', true, { key: 'k1', logged: 'uncertain' }]);
  assert.equal(log().at(-1), 'k1 uncertain');
  assert.equal((await send('k2')).error.code, 'HALTED');
});

test('send-text: what is wrong with the command line is said before the tablet is started', async () => {
  const { tablet, logDir, run } = setup({ running: false });
  const rest = ['--text', 'Hi', '--key', 'k', '--log-dir', logDir];
  const cases = [
    [['--id', '@shop', ...rest], 'USAGE'], // without --expect-title,
    [['--id', '@shop', '--expect-title', '  ', ...rest], 'USAGE'], // or with nothing in it
    [['--chat', 'Lee', '--expect-title', 'Lee', ...rest], 'USAGE'],
    [['--chat', 'Lee', '--id', '@shop', ...rest], 'USAGE'],
    [['--chat', 'Lee', '--text', 'Hi', '--log-dir', logDir], 'USAGE'], // without --key
    [['--chat', 'Lee', '--text', 'Hi', '--key', 'k'], 'LOG_DIR_REQUIRED'],
    [['--chat', 'Lee', '--key', 'k', '--log-dir', logDir], 'USAGE'], // without a text
  ];
  for (const [args, code] of cases) assert.equal((await run('send-text', ...args)).error.code, code, args.join(' '));
  assert.equal((await run('read', '--chat', 'Lee', '--last', '0')).exit, 2);
  assert.equal((await run('list-chats', '--limit', '501')).exit, 2);
  assert.equal(tablet.called('start'), 0);
});

test('on Linux and Windows: everything but a send, which needs --experimental until one has been seen to go out from there', async () => {
  for (const host of [HOSTS.linux, HOSTS.windows]) {
    const { tablet, logDir, run } = setup({ host });
    const [, file] = files('reply.txt');
    const text = ['send-text', '--chat', 'Lee', '--text-file', file, '--log-dir', logDir];
    const card = ['send-files', '--chat', 'Lee', ...files('card.png'), '--log-dir', logDir];
    assert.equal((await run('list-chats')).chats.length, 3);
    assert.equal((await run('read', '--chat', 'Lee')).messages.length, 1);
    for (const [i, send] of [text, card].entries()) {
      assert.equal((await run(...send, '--dry-run')).result, 'dry-run');
      const looks = tablet.calls.length;
      const { error } = await run(...send, '--key', `k${i}`);
      assert.deepEqual([error.code, error.details, tablet.calls.length], ['EXPERIMENTAL', { unverified: 'sendOffMac' }, looks]);
      assert.equal((await run(...send, '--key', `k${i}`, '--experimental')).result, 'sent');
    }
    assert.deepEqual(tablet.sent.map(({ kind }) => kind), ['text', 'file']);
  }
});

test('on Windows a message comes from a file only: the shells there can change one on the command line', async () => {
  const { tablet, logDir, run } = setup({ host: HOSTS.windows, running: false });
  for (const more of [['--dry-run'], ['--experimental', '--key', 'k1', '--log-dir', logDir]]) {
    const { error } = await run('send-text', '--chat', 'Lee', '--text', 'Hi', ...more);
    assert.deepEqual([error.code, /--text-file/.test(error.message)], ['USAGE', true]);
  }
  assert.equal(tablet.called('start'), 0);
});

test('send-files: a file under its name, a video in the chat, and a photo as a file or, with --inline, in the chat', async () => {
  const { tablet, logDir, run, log } = setup();
  tablet.videoLength = '00:20';
  const args = ['send-files', '--chat', 'Lee', '--log-dir', logDir];
  const sent = await run(...args, ...files('quote (1).pdf', 'video.mp4', 'card.png'), '--key', 'k1');
  assert.deepEqual([sent.result, sent.files], ['sent', ['quote (1).pdf', 'video.mp4', 'card.png']]);
  assert.deepEqual(tablet.sent, [
    { to: 'Lee', kind: 'file', text: 'quote (1).pdf' },
    { to: 'Lee', kind: 'video', length: '00:20' },
    { to: 'Lee', kind: 'file', text: 'card.png' },
  ]);
  assert.deepEqual(log().filter((line) => line.endsWith('sent')), ['k1#1 sent', 'k1#2 sent', 'k1#3 sent', 'k1 sent']);
  assert.deepEqual(tablet.outbox, [], 'nothing is left on the tablet');

  assert.equal((await run(...args, ...files('card.png'), '--inline', '--key', 'k2')).result, 'sent');
  assert.equal(tablet.sent.at(-1).kind, 'photo');
  assert.equal((await run(...args, ...files('video.mp4', 'quote.pdf'), '--inline', '--key', 'k3')).error.code, 'USAGE');
  assert.equal(tablet.sent.length, 4);
});

test('send-files: LINE takes no video of more than 5 minutes into a chat, so it goes as a file', async () => {
  const { tablet, logDir, run } = setup();
  assert.equal((await run('send-files', '--chat', 'Lee', ...files('long video.mp4'), '--key', 'k1', '--log-dir', logDir)).result, 'sent');
  assert.deepEqual(tablet.sent, [{ to: 'Lee', kind: 'file', text: 'long video.mp4' }]);
});

test('send-files: a second try with the same key goes on after the last file that went out', async () => {
  const { tablet, logDir, run, log } = setup();
  const [first, second] = [files('one.pdf'), files('two.pdf')];
  const rest = ['--chat', 'Lee', '--key', 'k1', '--log-dir', logDir];
  const args = ['send-files', ...first, ...second, ...rest];
  const { putFile } = tablet;
  tablet.putFile = function put(file, name) {
    putFile.call(this, file, name);
    if (name === 'two.pdf') this.asksAbout = 'another.pdf';
  };
  const { error } = await run(...args);
  assert.deepEqual([error.code, error.details.sent, error.details.shown], ['SEND_DIALOG_MISMATCH', ['one.pdf'], 'Send "another.pdf"?']);
  assert.deepEqual(log(), ['k1 started', 'k1#1 started', 'k1#1 committing', 'k1#1 sent', 'k1#2 started', 'k1#2 failed', 'k1 failed']);
  assert.ok(isLeft(tablet));

  Object.assign(tablet, { putFile, asksAbout: undefined, calls: [] });
  for (const other of [first, second, [...second, ...first]]) {
    assert.equal((await run('send-files', ...other, ...rest)).error.code, 'IDEMPOTENCY_CONFLICT', 'the key stands for these two files in this order');
  }
  assert.equal((await run(...args)).result, 'sent');
  assert.equal(tablet.called('putFile'), 1, 'only the second one');
  assert.equal((await run(...args)).result, 'duplicate');
  assert.deepEqual(tablet.sent.map((m) => m.text), ['one.pdf', 'two.pdf']);
});

test('send-files: a file whose upload is not over by the time limit stays on the tablet', async () => {
  const { tablet, logDir, run } = setup();
  tablet.arrives = Infinity;
  assert.equal((await run('send-files', '--chat', 'Lee', ...files('one.pdf'), '--key', 'k1', '--log-dir', logDir)).error.code, 'SEND_UNCONFIRMED');
  assert.deepEqual(tablet.outbox, ['one.pdf']);
});

test('send-files: a tablet that can not be cleared afterwards does not make a failure of a send', async () => {
  const { tablet, logDir, run } = setup();
  tablet.clearFiles = () => {
    throw new LineError('TIMEOUT', 'adb shell did not answer in 20 s');
  };
  assert.equal((await run('send-files', '--chat', 'Lee', ...files('one.pdf'), '--key', 'k1', '--log-dir', logDir)).result, 'sent');
});

test('send-files: an accent that macOS writes as a letter of its own arrives as one with its letter', async () => {
  const { tablet, logDir, run } = setup();
  await run('send-files', '--chat', 'Lee', ...files('café.pdf'.normalize('NFD')), '--key', 'k1', '--log-dir', logDir);
  assert.equal(tablet.sent[0].text, 'café.pdf'.normalize('NFC'));
});

test('by ID: nothing is typed when the chat has another title than expected', async () => {
  const { tablet, logDir, run } = setup();
  const args = ['send-text', '--id', '@shop', '--text', 'Hi', '--key', 'k1', '--log-dir', logDir];
  assert.equal((await run(...args, '--expect-title', 'Another Shop')).error.code, 'WRONG_CHAT');
  assert.equal(tablet.called('type'), 0);
  assert.equal((await run(...args, '--expect-title', 'Sample  Shop')).result, 'sent');
});

test('--dry-run: goes up to the last tap, needs no key and logs nothing', async () => {
  const { tablet, logDir, run, log } = setup();
  assert.equal((await run('send-text', '--chat', 'Lee', '--text', 'Hi', '--dry-run')).result, 'dry-run');
  for (const more of [[], ['--inline']]) {
    assert.equal((await run('send-files', '--chat', 'Lee', ...files('card.png'), ...more, '--dry-run', '--log-dir', logDir)).result, 'dry-run');
  }
  assert.deepEqual([tablet.sent, log(), tablet.outbox], [[], [], []]);
});

test('add-friend: says who it is; Add is pressed only with --experimental, once', async () => {
  const { tablet, logDir, run, log } = setup();
  const look = async (...who) => {
    const { result, name } = await run('add-friend', ...who, '--until-popup');
    return [result, name];
  };
  assert.deepEqual(await look('--id', '@shop'), ['already-friend', 'Sample Shop']);
  assert.deepEqual(await look('--id', '@new'), ['stopped-at-popup', 'New Shop']);
  assert.deepEqual(await look('--link', 'https://line.me/ti/p/~samplekim'), ['stopped-at-popup', 'Kim']);
  assert.equal((await run('add-friend', '--id', '@gone', '--until-popup')).error.code, 'USER_NOT_FOUND');
  assert.equal((await run('add-friend', '--chat', 'Lee', '--until-popup')).error.code, 'USAGE');

  const args = ['add-friend', '--id', '@new', '--key', 'k1', '--log-dir', logDir];
  assert.equal((await run(...args)).error.code, 'EXPERIMENTAL');
  assert.equal(tablet.accounts['@new'].added, undefined);
  const added = await run(...args, '--experimental');
  assert.deepEqual([added.result, added.name, tablet.accounts['@new'].added], ['added', 'New Shop', 1]);
  assert.deepEqual(log(), ['k1 started', 'k1 committing', 'k1 sent']);

  tablet.accounts['~samplekim'].refuses = true;
  const refused = await run('add-friend', '--id', 'samplekim', '--key', 'k2', '--log-dir', logDir, '--experimental');
  assert.deepEqual([refused.error.code, tablet.accounts['~samplekim'].added, log().at(-1)], ['SEND_UNCONFIRMED', 1, 'k2 uncertain']);
});

test('a tablet that is off is started, and one without LINE or the internet is an error', async () => {
  const off = setup({ running: false, onStart: (tablet) => (tablet.booted = true) });
  assert.equal((await off.run('list-chats')).ok, true);
  assert.equal(off.tablet.called('start'), 1);
  assert.equal(off.tablet.called('stop'), 0, 'it turns itself off later');

  const bare = setup({ version: null });
  assert.equal((await bare.run('list-chats')).error.code, 'TABLET_NO_LINE');

  const offline = setup();
  offline.tablet.offline = true;
  assert.equal((await offline.run('read', '--chat', 'Lee')).error.code, 'TABLET_OFFLINE');
  assert.equal(offline.tablet.called('layout'), 0);
});

test('a tablet that stays without the internet gets its Wi-Fi turned off and on, once', async () => {
  const online = (tablet, at) => Object.defineProperty(tablet, 'offline', { get: () => tablet.now() < at });
  const slow = setup();
  online(slow.tablet, 25);
  assert.equal((await slow.run('list-chats')).ok, true);
  assert.equal(slow.tablet.called('renewWifi'), 0, 'it comes by itself, as after most starts');

  const broken = setup();
  broken.tablet.offline = true;
  broken.tablet.onRenewWifi = (tablet) => online(tablet, tablet.now() + 5);
  assert.equal((await broken.run('list-chats')).ok, true);
  assert.equal(broken.tablet.called('renewWifi'), 1);

  const unplugged = setup();
  unplugged.tablet.offline = true;
  assert.equal((await unplugged.run('list-chats')).error.code, 'TABLET_OFFLINE');
  assert.equal(unplugged.tablet.called('renewWifi'), 1);
  assert.equal(Math.round(unplugged.tablet.now()), 120);
});

test('one command at a time: the next one waits for its turn, for 5 minutes at most', async () => {
  const { tablet, ctx, logDir, run } = setup();
  const lock = path.join(ctx.stateDir, 'tablet', 'ui.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const hold = (hours) => fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, command: 'line-tablet send-files', at: Date.now() - hours * 3_600_000 }));
  hold(23);
  assert.equal((await run('list-chats')).error.code, 'BUSY');
  assert.equal(tablet.now(), 300);
  assert.deepEqual(tablet.calls, [], 'nothing was done to the tablet, which the other one is using');
  assert.equal((await run('status', '--log-dir', logDir)).ok, true, 'this only looks');

  const { sleep } = ctx;
  ctx.sleep = (ms) => {
    sleep(ms);
    if (tablet.now() >= 330) fs.rmSync(lock, { force: true });
  };
  assert.equal((await run('list-chats')).ok, true);

  hold(25);
  assert.equal((await run('list-chats')).ok, true, 'left behind');
  assert.equal(fs.existsSync(lock), false);
});

test('sign-in: a LINE that is signed in already needs nobody to open a page', async () => {
  const { tablet, run } = setup();
  const done = await run('sign-in');
  assert.deepEqual([done.exit, done.result], [0, 'signed-in']);
  assert.ok(isLeft(tablet));
});
