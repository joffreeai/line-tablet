import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { USAGE, main } from '../../lib/android/cli.js';
import { defaultContext } from '../../lib/cli.js';
import { LineError } from '../../lib/errors.js';
import { FakeDevice, tempDir } from '../helpers/fake-tablet.js';

const ctx = { ...defaultContext(), stateDir: tempDir('state') }; // not the lock of the real tablet

function capture() {
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  return { stream, text: () => text, json: () => JSON.parse(text) };
}

test('line-tablet cli: help prints USAGE including create and install', async () => {
  for (const args of [[], ['help'], ['--help'], ['-h']]) {
    const out = capture();
    assert.equal(await main(args, { stdout: out.stream, device: new FakeDevice(), ctx }), 0);
    assert.equal(out.text(), `${USAGE}\n`);
    assert.match(out.text(), /\bcreate\b/);
    assert.match(out.text(), /\binstall\b/);
  }
});

test('line-tablet cli: unknown command, unknown option, missing --from and a bad --port exit 2 with one JSON object', async () => {
  const ports = ['', 'abc', '-1', '1.5', '65536', '0x50', '1e3'].map((port) => ['sign-in', `--port=${port}`]);
  for (const args of [['nope'], ['status', '--bogus'], ['install'], ['install', '--from', 'a.apk', '--extra'], ...ports]) {
    const out = capture();
    assert.equal(await main(args, { stdout: out.stream, device: new FakeDevice(), ctx }), 2, args.join(' '));
    const parsed = out.json();
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error.code, 'USAGE');
  }
});

test('line-tablet cli: status, start, and stop each print one JSON object and exit 0', async () => {
  const device = new FakeDevice({
    running: false,
    booted: false,
    version: '16.1.0',
    front: 'jp.naver.line.android/.activity.main.MainActivity',
    onStart(d) {
      d.booted = true;
    },
  });

  const st1 = capture();
  assert.equal(await main(['status'], { stdout: st1.stream, device, ctx }), 0);
  assert.deepEqual(st1.json(), { command: 'status', ok: true, running: false, ready: false });

  const started = capture();
  assert.equal(await main(['start'], { stdout: started.stream, device, ctx }), 0);
  assert.equal(started.json().command, 'start');
  assert.equal(started.json().ok, true);
  assert.equal(started.json().started, true);

  const st2 = capture();
  assert.equal(await main(['status'], { stdout: st2.stream, device, ctx }), 0);
  assert.deepEqual(st2.json(), {
    command: 'status',
    ok: true,
    running: true,
    ready: true,
    line: '16.1.0',
    front: 'jp.naver.line.android/.activity.main.MainActivity',
  });

  const stopped = capture();
  assert.equal(await main(['stop'], { stdout: stopped.stream, device, ctx }), 0);
  assert.deepEqual(stopped.json(), { command: 'stop', ok: true, stopped: true });
});

test('line-tablet cli: sign-in gives no link to a page when there is no tablet', async (t) => {
  const taken = http.createServer().listen(0, '127.0.0.1'); // with its port, a page would be an error, and not wait for ever
  t.after(() => taken.close());
  await once(taken, 'listening');
  const device = new FakeDevice();
  device.check = () => {
    throw new LineError('TABLET_MISSING', 'made up');
  };
  const out = capture();
  assert.equal(await main(['sign-in', `--port=${taken.address().port}`], { stdout: out.stream, device, ctx }), 1);
  assert.equal(out.json().error.code, 'TABLET_MISSING');
});

test('line-tablet cli: on a computer that has no emulator, each command says so', async (t) => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', real));
  Object.defineProperty(process, 'platform', { ...real, value: 'freebsd' });
  for (const args of [['status'], ['create'], ['list-chats']]) {
    const out = capture();
    assert.equal(await main(args, { stdout: out.stream, ctx }), 1);
    assert.equal(out.json().error.code, 'UNSUPPORTED_PLATFORM');
  }
  assert.equal(await main(['help'], { stdout: capture().stream, ctx }), 0);
});
