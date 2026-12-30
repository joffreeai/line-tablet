import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, parseCommand, requireNode } from '../lib/cli.js';
import { clearHaltCommand, resolveCommand, statusCommand } from '../lib/commands/admin.js';
import { axDumpCommand, redactTree } from '../lib/commands/ax-dump.js';
import { CODES, LineError, errorPayload } from '../lib/errors.js';
import { isSafeHit, pickAddButton } from '../lib/geometry.js';
import { appendRecord, readHalt, writeHalt } from '../lib/sendlog.js';
import { FakeUI, makeCtx, tempDir } from './helpers/fake-ui.js';

function capture() {
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  return { stream, json: () => JSON.parse(text), text: () => text };
}

test('parseCommand: camelCase options, checked numbers, repeated --file', () => {
  const p = parseCommand(['send-files', '--chat', 'A', '--file', 'x.pdf', '--file', 'y.png', '--key', 'k', '--log-dir', '/tmp/l', '--min-idle', '90']);
  assert.deepEqual(p.opts, { chat: 'A', file: ['x.pdf', 'y.png'], key: 'k', logDir: '/tmp/l', minIdle: 90 });
  assert.throws(() => parseCommand(['guard', '--wait', '-5']), { code: 'USAGE' });
  assert.throws(() => parseCommand(['guard', '--bogus']), { code: 'USAGE' });
  assert.throws(() => parseCommand(['send-text', 'stray']), { code: 'USAGE' });
  assert.throws(() => parseCommand(['nope']), { code: 'USAGE' });
  assert.throws(() => parseCommand(['read', '--chat', 'A', '--title-match', 'fuzzy']), { code: 'USAGE' });
  assert.deepEqual(parseCommand(['read', '--chat', 'A', '--ocr', '--last', '20']).opts, { chat: 'A', ocr: true, last: 20 });
  assert.throws(() => parseCommand(['read', '--chat', 'A', '--last', '0']), { code: 'USAGE' });
  assert.equal(parseCommand([]).name, 'help');
});

test('main: one JSON object; exit 0 ok, 1 refused, 2 usage', async () => {
  const ok = capture();
  const ctx = makeCtx(new FakeUI());
  assert.equal(await main(['guard'], { stdout: ok.stream, ctx, platform: 'darwin' }), 0);
  assert.equal(ok.json().command, 'guard');
  assert.equal(ok.json().ok, true);

  const busy = capture();
  const ctx2 = makeCtx(new FakeUI({ probe: { idleSeconds: 3 } }));
  assert.equal(await main(['guard'], { stdout: busy.stream, ctx: ctx2, platform: 'darwin' }), 1);
  assert.equal(busy.json().error.code, 'ACTIVE');

  const usage = capture();
  assert.equal(await main(['send-text', '--oops'], { stdout: usage.stream, ctx, platform: 'darwin' }), 2);
  assert.equal(usage.json().error.code, 'USAGE');
});

test('main: commands that drive LINE refuse to run off macOS; log commands still work', async () => {
  const out = capture();
  assert.equal(await main(['guard'], { stdout: out.stream, ctx: makeCtx(null), platform: 'linux' }), 1);
  assert.equal(out.json().error.code, 'UNSUPPORTED_PLATFORM');
  const st = capture();
  assert.equal(await main(['status', '--log-dir', tempDir('log')], { stdout: st.stream, ctx: makeCtx(null), platform: 'linux' }), 0);
  assert.deepEqual(st.json().keys, []);
});

test('build-helper also has macOS prepare its text recognition for the build', async () => {
  const before = process.env.LINE_DESKTOP_HELPER;
  process.env.LINE_DESKTOP_HELPER = '/invented/line-ax'; // nothing to build
  try {
    const ui = new FakeUI();
    const out = capture();
    assert.equal(await main(['build-helper'], { stdout: out.stream, ctx: makeCtx(null), makeUI: () => ui, platform: 'darwin' }), 0);
    assert.equal(out.json().helper, '/invented/line-ax');
    assert.deepEqual(ui.calls, ['readyOcr']);
  } finally {
    if (before === undefined) delete process.env.LINE_DESKTOP_HELPER;
    else process.env.LINE_DESKTOP_HELPER = before;
  }
});

test('help prints the usage text', async () => {
  const out = capture();
  assert.equal(await main(['help'], { stdout: out.stream }), 0);
  assert.match(out.text(), /send-text +TARGET/);
});

test('both programs start here', () => {
  for (const name of ['line-tablet', 'line-desktop']) {
    const program = fileURLToPath(new URL(`../bin/${name}`, import.meta.url));
    const { status, stdout, stderr } = spawnSync(process.execPath, [program, 'help'], { encoding: 'utf8' });
    assert.equal(status, 0, stderr);
    assert.match(stdout, new RegExp(`^${name}: `));
  }
});

test('a Node that is too old is refused, and package.json says the same about it', () => {
  for (const old of ['12.22.9', '18.19.1', '21.7.3']) assert.throws(() => requireNode(old), { code: 'NODE_TOO_OLD' }, old);
  for (const fine of ['22.0.0', '100.0.0', process.versions.node]) assert.doesNotThrow(() => requireNode(fine), fine);
  const { engines } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(engines.node, '>=22');
});

test('every error code has an action; stop codes are flagged', () => {
  for (const [code, info] of Object.entries(CODES)) assert.ok(info.action, code);
  assert.equal(errorPayload(new LineError('CAPTCHA', 'x')).stop, true);
  assert.equal(errorPayload(new LineError('ACTIVE', 'x')).stop, undefined);
  assert.equal(errorPayload(new Error('plain')).code, 'INTERNAL');
});

test('status, resolve and clear-halt', () => {
  const ctx = makeCtx(null);
  const logDir = tempDir('log');
  appendRecord(logDir, { key: 'k', hash: 'h', command: 'send-text', target: 'chat:A', status: 'started', pid: 999_999 });
  appendRecord(logDir, { key: 'k', hash: 'h', command: 'send-text', target: 'chat:A', status: 'committing' });
  appendRecord(logDir, { key: 'k', hash: 'h', command: 'send-text', target: 'chat:A', status: 'uncertain' });
  writeHalt(logDir, { code: 'SEND_UNCONFIRMED', message: 'x', key: 'k' });
  const st = statusCommand(ctx, { logDir });
  assert.equal(st.halt.code, 'SEND_UNCONFIRMED');
  assert.deepEqual(st.keys.map((k) => [k.key, k.status]), [['k', 'uncertain']]);
  assert.throws(() => resolveCommand(ctx, { logDir, key: 'k', outcome: 'maybe' }), { code: 'USAGE' });
  assert.equal(resolveCommand(ctx, { logDir, key: 'k', outcome: 'not-sent', note: 'checked the chat' }).status, 'retryable');
  assert.throws(() => resolveCommand(ctx, { logDir, key: 'k', outcome: 'sent' }), { code: 'USAGE' });
  assert.equal(clearHaltCommand(ctx, { logDir }).cleared.code, 'SEND_UNCONFIRMED');
  assert.equal(readHalt(logDir), null);
});

test('ax-dump hides text unless asked, and writes only to the log dir', () => {
  const tree = { role: 'AXWindow', title: 'LINE', children: [{ role: 'AXStaticText', value: 'Private Name', description: 'Private' }, { role: 'AXButton', description: 'File' }] };
  const r = redactTree(tree);
  assert.equal(r.title, 'LINE');
  assert.equal(r.children[0].value, '<12 chars>');
  assert.equal(r.children[0].description, '<7 chars>');
  assert.equal(r.children[1].description, 'File');
  const out = axDumpCommand(makeCtx(new FakeUI()), {});
  assert.equal(out.redacted, true);
  assert.doesNotMatch(JSON.stringify(out), /Private Name/);
});

test('geometry: a hit is safe only on LINE, with an allowed role', () => {
  const safe = new Set(['AXList', 'AXGroup']);
  assert.equal(isSafeHit({ found: true, role: 'AXList', bundleId: 'jp.naver.line.mac' }, safe, 'jp.naver.line.mac'), true);
  assert.equal(isSafeHit({ found: true, role: 'AXLink', bundleId: 'jp.naver.line.mac' }, safe, 'jp.naver.line.mac'), false);
  assert.equal(isSafeHit({ found: true, role: 'AXList', bundleId: 'com.other' }, safe, 'jp.naver.line.mac'), false);
});

test('geometry: the green Add button is found at 2x, and odd shapes are rejected', () => {
  const frame = { x: 1000, y: 100, w: 360, h: 520 };
  // 2x screenshot: a 100 x 34 pt button = 200 x 68 px, almost all green.
  const found = { width: 720, height: 1040, count: 13000, box: { x: 260, y: 900, w: 200, h: 68 } };
  assert.deepEqual(pickAddButton(found, frame), { x: 1000 + 180, y: 100 + 467 });
  assert.equal(pickAddButton({ ...found, count: 100 }, frame), null);
  assert.equal(pickAddButton({ ...found, box: { x: 0, y: 0, w: 700, h: 68 } }, frame), null);
  assert.equal(pickAddButton({ width: 720, count: 0 }, frame), null);
});
