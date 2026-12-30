import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadText, sendTextCommand } from '../lib/commands/send-text.js';
import { keyState, readHalt, readRecords } from '../lib/sendlog.js';
import { FakeUI, awakeProbe, makeCtx, tempDir } from './helpers/fake-ui.js';

const statuses = (dir, key) => readRecords(dir).filter((r) => r.key === key).map((r) => r.status);

function setup(uiOpts = {}) {
  const ui = new FakeUI(uiOpts);
  const ctx = makeCtx(ui);
  const logDir = tempDir('log');
  return { ui, ctx, logDir };
}

test('sends exactly the text once: checked, Enter, input cleared, logged', () => {
  const { ui, ctx, logDir } = setup();
  const out = sendTextCommand(ctx, { chat: 'Keep Memo', text: '  Hello\r\nsecond line \n', key: 'k1', logDir });
  assert.equal(out.status, 'sent');
  assert.equal(out.chat.title, 'Keep Memo');
  assert.deepEqual(ui.sent, [{ chat: 'Keep Memo', text: 'Hello\nsecond line' }]);
  assert.deepEqual(statuses(logDir, 'k1'), ['started', 'committing', 'sent']);
  assert.equal(out.frontRestored, true);
});

test('the same key with the same text does nothing the second time', () => {
  const { ui, ctx, logDir } = setup();
  sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k1', logDir });
  const ui2 = new FakeUI();
  const again = sendTextCommand({ ...ctx, ui: ui2 }, { chat: 'Keep Memo', text: 'Hi', key: 'k1', logDir });
  assert.equal(again.status, 'duplicate');
  assert.equal(ui2.calls.length, 0);
  assert.equal(ui2.probeCount, 0);
  assert.equal(ui.enterPresses, 1);
});

test('the same key with other text is refused before LINE is touched', () => {
  const { ctx, logDir } = setup();
  sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k1', logDir });
  const ui2 = new FakeUI();
  assert.throws(() => sendTextCommand({ ...ctx, ui: ui2 }, { chat: 'Keep Memo', text: 'Hi!', key: 'k1', logDir }), {
    code: 'IDEMPOTENCY_CONFLICT',
  });
  assert.equal(ui2.probeCount, 0);
});

test('key and log dir are required; --id/--link also need --expect-title', () => {
  const { ctx, logDir } = setup();
  assert.throws(() => sendTextCommand(ctx, { chat: 'A', text: 'x', logDir }), { code: 'USAGE' });
  assert.throws(() => sendTextCommand(ctx, { chat: 'A', text: 'x', key: 'k' }), { code: 'LOG_DIR_REQUIRED' });
  for (const expectTitle of [undefined, '', '  ']) {
    assert.throws(() => sendTextCommand(ctx, { id: '@shop1', expectTitle, text: 'x', key: 'k', logDir }), { code: 'USAGE' });
  }
  assert.throws(() => sendTextCommand(ctx, { chat: 'A', key: 'k', logDir }), { code: 'USAGE' });
  assert.throws(() => sendTextCommand(ctx, { chat: 'A', text: '   ', key: 'k', logDir }), { code: 'USAGE' });
});

test('the guard runs first: a locked Mac logs nothing and touches nothing', () => {
  const { ui, ctx, logDir } = setup({ probe: { session: { locked: true, onConsole: true } } });
  assert.throws(() => sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k', logDir }), { code: 'LOCKED' });
  assert.equal(ui.called('activateLine'), 0);
  assert.deepEqual(readRecords(logDir), []);
});

test('a chat that does not open by title: nothing typed, attempt failed (retryable)', () => {
  const { ui, ctx, logDir } = setup({ title: 'Other Chat' });
  assert.throws(() => sendTextCommand(ctx, { chat: 'Nobody', text: 'Hi', key: 'k', logDir }), { code: 'CHAT_NOT_FOUND' });
  assert.equal(ui.called('setInputValue'), 0);
  assert.deepEqual(statuses(logDir, 'k'), ['started', 'failed']);
  assert.equal(keyState(readRecords(logDir), 'k').status, 'retryable');
});

test('by link, a chat whose title differs is WRONG_CHAT and nothing is typed', () => {
  const links = { 'line://ti/p/@shop1': { title: 'Another Shop', friend: true } };
  const { ui, ctx, logDir } = setup({ links });
  assert.throws(
    () => sendTextCommand(ctx, { id: '@shop1', expectTitle: 'Sample Shop', text: 'Hi', key: 'k', logDir }),
    { code: 'WRONG_CHAT' },
  );
  assert.equal(ui.called('setInputValue'), 0);
  assert.equal(ui.enterPresses, 0);
});

test('a draft already in the input box is never touched', () => {
  const { ui, ctx, logDir } = setup({ input: 'The user is typing this' });
  assert.throws(() => sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k', logDir }), { code: 'INPUT_NOT_EMPTY' });
  assert.equal(ui.input, 'The user is typing this');
  assert.equal(ui.called('clearInput'), 0);
});

test('if AX typing changes the text, it falls back to paste with the clipboard restored', () => {
  const { ui, ctx, logDir } = setup({ typeTransform: (t) => t.slice(0, -1) });
  const out = sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hello', key: 'k', logDir });
  assert.equal(out.method, 'paste');
  assert.equal(ui.sent[0].text, 'Hello');
  assert.equal(ui.clipboard.text, 'saved clipboard');
});

test('a mismatch after both ways: no Enter, input cleared, logged failed', () => {
  const garble = (t) => `${t}?`;
  const { ui, ctx, logDir } = setup({ typeTransform: garble, pasteTransform: garble });
  assert.throws(() => sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hello', key: 'k', logDir }), { code: 'TEXT_MISMATCH' });
  assert.equal(ui.enterPresses, 0);
  assert.equal(ui.input, '');
  assert.deepEqual(statuses(logDir, 'k'), ['started', 'failed']);
});

test('Enter pressed but the input did not clear: uncertain, halted, never retried', () => {
  const { ui, ctx, logDir } = setup({ enterClears: false });
  assert.throws(() => sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k', logDir }), { code: 'SEND_UNCONFIRMED' });
  assert.deepEqual(statuses(logDir, 'k'), ['started', 'committing', 'uncertain']);
  assert.equal(readHalt(logDir).code, 'SEND_UNCONFIRMED');
  const ui2 = new FakeUI();
  assert.throws(() => sendTextCommand({ ...ctx, ui: ui2 }, { chat: 'Keep Memo', text: 'Hi', key: 'k2', logDir }), { code: 'HALTED' });
  assert.equal(ui.enterPresses, 1);
});

test('The user coming back before Enter stops the send with ACTIVE; nothing is sent', () => {
  // Idle until the command has typed; then fresh input that is not ours.
  const probeFn = (n) => awakeProbe({ idleSeconds: n <= 2 ? 300 : 0.2, now: 1_800_000_100 });
  const { ui, ctx, logDir } = setup({ probeFn });
  assert.throws(() => sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k', logDir }), { code: 'ACTIVE' });
  assert.equal(ui.enterPresses, 0);
  assert.deepEqual(statuses(logDir, 'k'), ['started', 'failed']);
  assert.equal(ui.input, '');
});

test('a dialog after Enter (for example a limit) halts the log dir', () => {
  const { ui, ctx, logDir } = setup();
  const realEnter = ui.enterIfInputEquals.bind(ui);
  ui.enterIfInputEquals = (raw) => {
    const r = realEnter(raw);
    ui.showWindow('LINE', { texts: ['You have sent too many messages. Try again later.'], buttons: ['OK'], textFields: 0 }, { modal: true });
    return r;
  };
  assert.throws(() => sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k', logDir }), { code: 'RATE_LIMIT' });
  assert.equal(readHalt(logDir).code, 'RATE_LIMIT');
  assert.deepEqual(statuses(logDir, 'k'), ['started', 'committing', 'uncertain']);
});

test('dry run: types and checks, then clears; no Enter, no key, no log', () => {
  const { ui, ctx } = setup();
  const out = sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', dryRun: true });
  assert.equal(out.status, 'dry-run');
  assert.equal(ui.enterPresses, 0);
  assert.equal(ui.input, '');
});

test('the lock: a second command while one runs is BUSY', () => {
  const { ctx, logDir } = setup();
  const ui = ctx.ui;
  const realProbe = ui.probe.bind(ui);
  let inner = null;
  ui.probe = () => {
    if (!inner) {
      inner = 'tried';
      assert.throws(() => sendTextCommand({ ...ctx, ui: new FakeUI() }, { chat: 'Keep Memo', text: 'Other', key: 'k2', logDir }), {
        code: 'BUSY',
      });
    }
    return realProbe();
  };
  sendTextCommand(ctx, { chat: 'Keep Memo', text: 'Hi', key: 'k1', logDir });
  assert.equal(inner, 'tried');
});

test('a text file that is not in UTF-8 is refused, so nobody gets a garbled message', () => {
  const textFile = path.join(tempDir('text'), 'reply.txt');
  const text = '早安 ☀️\nsecond line';
  const load = (bytes) => {
    fs.writeFileSync(textFile, bytes);
    return loadText({ textFile });
  };
  assert.equal(load(text), text);
  assert.equal(load(`\ufeff${text.replace('\n', '\r\n')}\r\n`), text, 'as Notepad on Windows can write it');
  const utf16 = Buffer.from(`\ufeff${text}`, 'utf16le'); // Windows PowerShell's `>`
  const big5 = Buffer.from([0xa6, 0xad, 0xa6, 0x77]); // its Set-Content, on a Windows in Chinese
  for (const bytes of [utf16, big5]) assert.throws(() => load(bytes), { code: 'USAGE', message: 'cannot read --text-file: it is not in UTF-8' });
  assert.throws(() => loadText({ textFile: `${textFile}.missing` }), { code: 'USAGE', message: 'cannot read --text-file: ENOENT' });
});
