import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, parseCommand } from '../lib/cli.js';
import { openChatCommand } from '../lib/commands/open-chat.js';
import { readCommand } from '../lib/commands/read.js';
import { sendTextCommand } from '../lib/commands/send-text.js';
import { CODES, errorPayload } from '../lib/errors.js';
import { UNVERIFIED, refusal, requireVerified } from '../lib/experimental.js';
import { FakeUI, makeCtx, tempDir } from './helpers/fake-ui.js';

// Paths that have not passed a live test refuse unless --experimental is passed; verified
// paths run without it. Chats and texts are invented.

function capture() {
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  return { stream, json: () => JSON.parse(text) };
}

test('the unverified paths: send-files --via picker, add-friend past the popup for a personal account or on the tablet, and a send from Linux or Windows', () => {
  assert.deepEqual(Object.keys(UNVERIFIED).sort(), ['addFriendOnTablet', 'addPersonalFriend', 'sendFilesPicker', 'sendOffMac']);
  assert.match(UNVERIFIED.sendFilesPicker, /--via picker/);
});

test('refusal: says what is unverified and how to opt in; --experimental lets it run', () => {
  const r = refusal({}, 'sendFilesPicker');
  assert.equal(r.code, 'EXPERIMENTAL');
  assert.match(r.message, /not verified live yet: send-files --via picker/);
  assert.match(r.message, /--experimental/);
  assert.deepEqual(r.details, { unverified: 'sendFilesPicker' });
  assert.equal(refusal({ experimental: true }, 'sendFilesPicker'), null);
  assert.equal(refusal({}, 'somethingVerified'), null);
  assert.equal(refusal({}, 'sendFiles'), null);
  assert.throws(() => requireVerified(undefined, 'sendFilesPicker'), { code: 'EXPERIMENTAL' });
  const payload = errorPayload(r);
  assert.equal(payload.action, CODES.EXPERIMENTAL.action);
  assert.equal(payload.stop, undefined);
});

test('parseCommand: --experimental on the commands that have unverified paths, nowhere else', () => {
  for (const argv of [
    ['send-files', '--chat', 'A', '--file', 'f'],
    ['add-friend', '--id', '@a', '--key', 'k'],
  ]) {
    assert.equal(parseCommand([...argv, '--experimental']).opts.experimental, true, argv[0]);
  }
  for (const name of ['guard', 'open-chat', 'send-text', 'read', 'status', 'resolve', 'clear-halt', 'ax-dump']) {
    assert.throws(() => parseCommand([name, '--experimental']), { code: 'USAGE' }, name);
  }
});

test('main: an unverified path exits 1 with EXPERIMENTAL before LINE is touched', async () => {
  const out = capture();
  const ui = new FakeUI();
  const status = await main(['send-files', '--chat', 'Keep Memo', '--file', fileURLToPath(import.meta.url), '--via', 'picker', '--key', 'k1', '--log-dir', tempDir('log')], {
    stdout: out.stream,
    ctx: makeCtx(ui),
    platform: 'darwin',
  });
  assert.equal(status, 1);
  assert.equal(out.json().error.code, 'EXPERIMENTAL');
  assert.equal(out.json().error.details.unverified, 'sendFilesPicker');
  assert.equal(ui.probeCount, 0);
});

test('send-files by drag and drop (the default) runs without --experimental: it reaches LINE', async () => {
  const out = capture();
  const ui = new FakeUI();
  await main(['send-files', '--chat', 'Keep Memo', '--file', fileURLToPath(import.meta.url), '--dry-run', '--log-dir', tempDir('log')], {
    stdout: out.stream,
    ctx: makeCtx(ui),
    platform: 'darwin',
  });
  assert.notEqual(out.json().error?.code, 'EXPERIMENTAL');
  assert.ok(ui.probeCount > 0);
});

test('verified paths run without --experimental: open-chat and send-text by title, by ID or link, read --ocr', () => {
  const ui = new FakeUI({
    title: 'Other',
    links: { 'line://ti/p/@shop1': { title: 'Sample Shop', friend: true }, 'line://ti/p/~sample.person': { title: 'Sample Person', personalFriend: true } },
  });
  assert.equal(openChatCommand(makeCtx(ui), { chat: 'Keep Memo' }).chat.title, 'Keep Memo');
  assert.equal(openChatCommand(makeCtx(ui), { id: '@shop1', expectTitle: 'Sample Shop' }).chat.title, 'Sample Shop');
  // A personal account's chat, through its profile popup's Chats button.
  assert.equal(openChatCommand(makeCtx(ui), { id: 'sample.person', expectTitle: 'Sample Person' }).chat.via, 'link-chats');
  const sent = sendTextCommand(makeCtx(new FakeUI()), { chat: 'Keep Memo', text: 'hello', key: 'k1', logDir: tempDir('log') });
  assert.equal(sent.status, 'sent');
  const l = (text, x, y) => ({ text, confidence: 0.9, box: { x, y, w: 120, h: 16 } });
  const ocr = readCommand(makeCtx(new FakeUI({ ocrLines: [l('Hello there', 360, 100)] })), { chat: 'Test Chat', ocr: true });
  assert.equal(ocr.method, 'ocr');
});
