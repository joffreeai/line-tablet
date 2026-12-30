import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { LINE_PACKAGE } from '../../lib/android/device.js';
import { MAX_CODES, MAX_OFFLINE, MAX_OPENS, SCALE, SignIn, chosenDevice } from '../../lib/android/sign-in.js';
import { FakeDevice, fillRect, lineWindow, makePicture, tempDir, uiNode } from '../helpers/fake-tablet.js';
import { assertRights } from '../helpers/rights.js';

const LINE_GREEN = [6, 199, 85, 255];
const WHITE = [255, 255, 255, 255];
const GREY = [140, 140, 140, 255];

const CHOOSE_MAIN_POS = [300, 120];
const CHOOSE_SUB_POS = [300, 220];
const CHOOSE_OK_POS = [300, 340];

function chooseWindow() {
  return lineWindow([
    uiNode({ text: 'Use this as your main device?', bounds: [100, 30, 500, 70] }),
    uiNode({ text: 'Main device', bounds: [100, 100, 500, 140], center: CHOOSE_MAIN_POS }),
    uiNode({ text: 'Sub device', bounds: [100, 200, 500, 240], center: CHOOSE_SUB_POS }),
    uiNode({ text: 'OK', bounds: [200, 320, 400, 360], center: CHOOSE_OK_POS }),
  ]);
}

function choosePicture({ mainColor = WHITE, subColor = WHITE }) {
  const pic = makePicture(600, 400, WHITE);
  fillRect(pic, [0, 100, 600, 140], mainColor);
  fillRect(pic, [0, 200, 600, 240], subColor);
  return pic;
}

function qrWindow(countdown = '00:25', { withRegenerate = true } = {}) {
  const nodes = [
    uiNode({ text: 'Log in with QR code', bounds: [100, 20, 500, 60] }),
    uiNode({ text: countdown, bounds: [250, 540, 350, 580], center: [300, 560] }),
  ];
  if (withRegenerate) nodes.push(uiNode({ text: 'Regenerate', bounds: [220, 590, 380, 630], center: [300, 610] }));
  return lineWindow(nodes);
}

test('SignIn: cold start through welcome, device choice, QR code, and signed-in', () => {
  let screen = 'welcome';
  let choice = 'main';
  const device = new FakeDevice({
    running: false,
    booted: false,
    onStart(d) {
      d.booted = true;
    },
    windows() {
      if (screen === 'welcome') {
        return lineWindow([uiNode({ id: `${LINE_PACKAGE}:id/login`, text: 'Log in', bounds: [200, 200, 400, 260], center: [300, 230] })]);
      }
      if (screen === 'choose') return chooseWindow();
      return qrWindow('00:24');
    },
    picture() {
      return choosePicture(choice === 'main' ? { mainColor: LINE_GREEN, subColor: WHITE } : { mainColor: WHITE, subColor: LINE_GREEN });
    },
    onTap(pt) {
      if (screen === 'welcome' && pt[0] === 300 && pt[1] === 230) screen = 'choose';
      else if (screen === 'choose' && pt[1] === CHOOSE_SUB_POS[1]) choice = 'sub';
      else if (screen === 'choose' && pt[1] === CHOOSE_OK_POS[1]) screen = 'qr';
    },
  });

  const signIn = new SignIn(device);

  // Step 1: tablet off -> starts it, for somebody who waits
  assert.equal(signIn.step().step, 'starting');
  assert.deepEqual(device.calls, ['start']);

  // Step 2: tablet booted -> sets up permissions, scale 3, opens LINE
  assert.equal(signIn.step().step, 'starting');
  assert.equal(device.called('settlePermissions'), 1);
  assert.equal(device.scale, SCALE);
  assert.equal(device.called('openLine'), 1);

  // Step 3: welcome screen -> taps login
  assert.equal(signIn.step().step, 'starting');
  assert.deepEqual(device.taps().at(-1), [300, 230]);

  // Step 4: Main device chosen -> taps Sub device (never OK)
  assert.equal(signIn.step().step, 'starting');
  assert.deepEqual(device.taps().at(-1), CHOOSE_SUB_POS);

  // Step 5: Sub device chosen -> taps OK
  assert.equal(signIn.step().step, 'starting');
  assert.deepEqual(device.taps().at(-1), CHOOSE_OK_POS);

  // Step 6: QR screen -> returns the code's picture, where it is in it, and the seconds left
  const code = signIn.step();
  assert.equal(code.step, 'code');
  assert.equal(code.secondsLeft, 24);
  assert.equal(String(code.picture), 'PNG 1');
  assert.deepEqual(code.area, { left: 45, top: 24, side: 510, width: 3840, height: 2400 });

  // Countdown with minutes (e.g. 01:15 -> 75 s)
  device.windows = qrWindow('01:15');
  assert.equal(signIn.step().secondsLeft, 75);

  // MainActivity in front -> signed-in and scale reset to 1
  device.front = `${LINE_PACKAGE}/.activity.main.MainActivity`;
  const done = signIn.step();
  assert.equal(done.step, 'signed-in');
  assert.equal(device.scale, 1);
});

test('SignIn: Main device chosen or unclear colour never taps OK; Sub device chosen taps OK', () => {
  const cases = [
    { name: 'main green', colors: { mainColor: LINE_GREEN, subColor: WHITE }, expectedChosen: 'main', expectedTap: CHOOSE_SUB_POS },
    { name: 'unclear grey', colors: { mainColor: WHITE, subColor: GREY }, expectedChosen: null, expectedTap: CHOOSE_SUB_POS },
    { name: 'both green', colors: { mainColor: LINE_GREEN, subColor: LINE_GREEN }, expectedChosen: 'main', expectedTap: CHOOSE_SUB_POS },
    { name: 'both white', colors: { mainColor: WHITE, subColor: WHITE }, expectedChosen: null, expectedTap: CHOOSE_SUB_POS },
    { name: 'sub green', colors: { mainColor: WHITE, subColor: LINE_GREEN }, expectedChosen: 'sub', expectedTap: CHOOSE_OK_POS },
  ];

  for (const c of cases) {
    const device = new FakeDevice({ running: true, booted: true, windows: chooseWindow(), picture: choosePicture(c.colors) });
    const signIn = new SignIn(device);
    signIn.ready = true;
    const list = [
      { text: 'Main device', center: CHOOSE_MAIN_POS },
      { text: 'Sub device', center: CHOOSE_SUB_POS },
    ];
    assert.equal(chosenDevice(device.picture, list), c.expectedChosen, c.name);
    assert.equal(signIn.step().step, 'starting', c.name);
    assert.deepEqual(device.taps(), [c.expectedTap], c.name);
  }
});

test('SignIn: countdown 00:00 regenerates up to MAX_CODES, then pauses until resume()', () => {
  const device = new FakeDevice({ running: true, booted: true, windows: qrWindow('00:00') });
  const signIn = new SignIn(device);
  signIn.ready = true;

  for (let i = 0; i < MAX_CODES; i++) {
    assert.equal(signIn.step().step, 'new-code');
  }
  assert.equal(device.taps().length, MAX_CODES);
  assert.deepEqual(device.taps()[0], [300, 610]);

  // Next step pauses without tapping Regenerate
  assert.equal(signIn.step().step, 'paused');
  assert.equal(device.taps().length, MAX_CODES);

  // resume() resets counter and regenerates again
  signIn.resume();
  assert.equal(signIn.step().step, 'new-code');
  assert.equal(device.taps().length, MAX_CODES + 1);
});

test('SignIn: expired QR dialog taps OK and returns new-code', () => {
  const device = new FakeDevice({
    running: true,
    booted: true,
  });
  const signIn = new SignIn(device);
  signIn.ready = true;

  const box = [
    uiNode({ text: 'The QR code has expired. Tap Regenerate to try again.', bounds: [100, 200, 500, 260] }),
    uiNode({ text: 'OK', bounds: [240, 300, 360, 340], center: [300, 320] }),
  ];
  // LINE lists the box alone. If it ever lists the code's screen below it too, the box still comes first.
  for (const below of [[], qrWindow('00:00')[0].content, qrWindow('00:12')[0].content]) {
    device.windows = lineWindow([...below, ...box]);
    assert.equal(signIn.step().step, 'new-code');
    assert.deepEqual(device.taps().at(-1), [300, 320]);
  }
  assert.equal(device.taps().length, 3);
});

test('SignIn: takes pictures of a new code for ten seconds, and then keeps the last one', () => {
  const device = new FakeDevice({ running: true, booted: true });
  const signIn = new SignIn(device);
  signIn.ready = true;
  const steps = ['00:29', '00:28', '00:19', '00:18', '00:02', '00:30', '00:11', '00:10', '00:00', '00:09', '00:08'].map((left) => {
    device.windows = qrWindow(left);
    const { step, secondsLeft, picture } = signIn.step();
    return step === 'code' ? `${secondsLeft} ${picture}` : step;
  });
  assert.deepEqual(steps.slice(0, 5), ['29 PNG 1', '28 PNG 2', '19 PNG 3', '18 PNG 3', '2 PNG 3']);
  assert.deepEqual(steps.slice(5), ['30 PNG 4', '11 PNG 5', '10 PNG 5', 'new-code', '9 PNG 6', '8 PNG 6']);
  assert.equal(device.called('capture'), 0);
});

test('SignIn: forgets the code when nobody looks any more, so that nobody is ever shown an old one', () => {
  const device = new FakeDevice({ running: true, booted: true, windows: qrWindow('00:15') });
  const signIn = new SignIn(device);
  signIn.ready = true;
  assert.equal(String(signIn.step().picture), 'PNG 1');
  assert.equal(String(signIn.step().picture), 'PNG 1');

  assert.equal(signIn.peek(), null);
  assert.deepEqual(signIn.view, { step: 'starting' });
  device.windows = qrWindow('00:12'); // another code by now
  assert.equal(String(signIn.step().picture), 'PNG 2');
});

test('SignIn: unknown LINE screen returns look with texts and a picture of the whole screen', () => {
  const device = new FakeDevice({
    running: true,
    booted: true,
    windows: lineWindow([
      uiNode({ text: 'Verification code', bounds: [100, 50, 500, 90] }),
      uiNode({ text: '482910', bounds: [200, 150, 400, 220] }),
    ]),
  });
  const signIn = new SignIn(device);
  signIn.ready = true;

  const view = signIn.step();
  assert.equal(view.step, 'look');
  assert.deepEqual(view.texts, ['Verification code', '482910']);
  assert.equal(String(view.picture), 'PNG 1');
});

test('SignIn: another app in front re-opens LINE MAX_OPENS times, then returns look', () => {
  const device = new FakeDevice({
    running: true,
    booted: true,
    front: 'com.android.launcher3/.Launcher',
  });
  const signIn = new SignIn(device);
  signIn.ready = true;

  for (let i = 0; i < MAX_OPENS; i++) {
    assert.equal(signIn.step().step, 'starting');
  }
  assert.equal(device.called('openLine'), MAX_OPENS);

  const view = signIn.step();
  assert.equal(view.step, 'look');
  assert.deepEqual(view.texts, []);
  assert.equal(String(view.picture), 'PNG 1');
});

test('SignIn: peek() says whether LINE is signed in, and does nothing on the tablet but keep it on', () => {
  const device = new FakeDevice({ running: true, booted: true, windows: qrWindow('00:20') });
  const signIn = new SignIn(device);
  assert.equal(signIn.peek(), null, 'not set up yet');
  signIn.step();
  assert.equal(signIn.step().step, 'code');

  const before = device.calls.length;
  assert.equal(signIn.peek(), null);
  assert.deepEqual(device.calls.slice(before), ['keepOn', 'frontActivity']);

  device.front = `${LINE_PACKAGE}/.activity.main.MainActivity`;
  assert.equal(signIn.peek().step, 'signed-in');
  assert.equal(device.scale, 1);

  device.running = false;
  assert.equal(signIn.peek(), null, 'the tablet is off');
});

test('SignIn: isDone() says whether LINE is signed in already, without starting the tablet', () => {
  const off = new FakeDevice({ running: false });
  assert.equal(new SignIn(off).isDone(), false);
  assert.deepEqual(off.calls, []);

  const cases = [
    ['.largescreen.PlaceHolderActivity', true],
    ['.activity.main.MainActivity', true],
    ['com.linecorp.registration.ui.RegistrationActivity', false],
    ['.activity.SplashActivity', false], // it never gets further
  ];
  for (const [front, expected] of cases) {
    const device = new FakeDevice({ running: true, booted: true, front: `${LINE_PACKAGE}/${front}` });
    let seconds = 0;
    const clock = { now: () => seconds, sleep: (ms) => (seconds += ms / 1000) };
    assert.equal(new SignIn(device).isDone(clock), expected, front);
    assert.equal(device.called('leaveLine'), 1, front);
    assert.equal(device.scale, 1, front);
  }
});

test('SignIn: an empty screen of LINE is a start that takes long, until it takes too long', () => {
  const device = new FakeDevice({ running: true, booted: true, windows: lineWindow([]) });
  const signIn = new SignIn(device);
  signIn.ready = true;
  for (let i = 0; i < MAX_OPENS; i++) assert.equal(signIn.step().step, 'starting');
  assert.equal(signIn.step().step, 'look');
  assert.equal(device.called('openLine'), 0, 'it is open already');
  assert.equal(device.called('keepOn'), MAX_OPENS + 1, 'or the tablet would turn itself off meanwhile');

  device.windows = qrWindow('00:20');
  assert.equal(signIn.step().step, 'code');
  device.windows = lineWindow([]);
  assert.equal(signIn.step().step, 'starting');
});

test('SignIn: LINE is not opened before the tablet has internet', () => {
  const device = new FakeDevice({ running: true, booted: true, online: false, windows: qrWindow('00:20') });
  const signIn = new SignIn(device);
  for (let i = 0; i < 3; i++) assert.throws(() => signIn.step(), { code: 'TABLET_OFFLINE' });
  assert.deepEqual([device.called('openLine'), device.scale], [0, 1]);

  device.online = true;
  assert.deepEqual([signIn.step().step, signIn.step().step], ['starting', 'code']);
  assert.equal(device.called('openLine'), 1);
});

test('SignIn: a tablet that stays without the internet gets its Wi-Fi turned off and on, once', () => {
  const device = new FakeDevice({ running: true, booted: true, online: false, windows: qrWindow('00:20') });
  const signIn = new SignIn(device);
  const lookOffline = (times) => {
    for (let i = 0; i < times; i++) assert.throws(() => signIn.step(), { code: 'TABLET_OFFLINE' });
    return device.called('renewWifi');
  };
  assert.deepEqual([lookOffline(MAX_OFFLINE - 1), lookOffline(1), lookOffline(2 * MAX_OFFLINE)], [0, 1, 1]);

  device.online = true;
  assert.equal(signIn.step().step, 'starting');
  signIn.ready = false; // as after a loss of the internet
  device.online = false;
  assert.deepEqual([lookOffline(MAX_OFFLINE - 1), lookOffline(1)], [1, 2], 'counted anew');
});

test('SignIn: when LINE has lost the internet, it is started anew once that is back', () => {
  const device = new FakeDevice({ running: true, booted: true, windows: qrWindow('00:20') });
  const signIn = new SignIn(device);
  assert.deepEqual([signIn.step().step, signIn.step().step], ['starting', 'code']);

  device.online = false;
  device.windows = lineWindow([
    ...qrWindow('00:12')[0].content,
    uiNode({ text: 'A network error occurred. Please check your connection and try again.', bounds: [100, 200, 500, 260] }),
    uiNode({ text: 'OK', bounds: [240, 300, 360, 340], center: [300, 320] }),
  ]);
  assert.equal(signIn.step().step, 'new-code');
  assert.deepEqual([device.called('endLine'), device.taps()], [1, []]);
  assert.throws(() => signIn.step(), { code: 'TABLET_OFFLINE' });

  device.online = true;
  device.windows = qrWindow('00:29');
  assert.deepEqual([signIn.step().step, signIn.step().step], ['starting', 'code']);
  assert.deepEqual([device.called('endLine'), device.called('openLine')], [1, 2]);
});

test('SignIn: missing LINE throws TABLET_NO_LINE', () => {
  const device = new FakeDevice({ running: true, booted: true, version: null });
  const signIn = new SignIn(device);
  assert.throws(() => signIn.step(), { code: 'TABLET_NO_LINE' });
});

test('SignIn: tablet turned off midway is started and set up again', () => {
  const device = new FakeDevice({
    running: true,
    booted: true,
    windows: qrWindow('00:20'),
    onStart(d) {
      d.booted = true;
    },
  });
  const signIn = new SignIn(device);
  assert.equal(signIn.step().step, 'starting'); // initial setup
  assert.equal(signIn.step().step, 'code');
  assert.equal(device.called('settlePermissions'), 1);
  assert.equal(device.called('openLine'), 1);

  // Tablet shuts down midway (e.g. rest() or externally)
  signIn.rest();
  assert.equal(device.isBooted(), false);

  // Next step restarts tablet, following step runs setup again
  assert.equal(signIn.step().step, 'starting');
  assert.equal(device.called('start'), 1);
  assert.equal(signIn.step().step, 'starting');
  assert.equal(device.called('settlePermissions'), 2);
  assert.equal(device.called('setScale'), 2);
  assert.equal(device.called('openLine'), 2);
  assert.equal(signIn.step().step, 'code');
});

test('SignIn: keep() writes each distinct screen shape once with mode 0600', (t) => {
  const logDir = tempDir('signin-log');
  t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));

  const device = new FakeDevice({ running: true, booted: true, windows: qrWindow('00:25') });
  const signIn = new SignIn(device, { logDir });
  signIn.ready = true;

  signIn.step();
  const first = fs.readdirSync(logDir);
  assert.equal(first.length, 1);
  assert.match(first[0], /^screen-[0-9a-f]{12}\.json$/);
  assertRights(path.join(logDir, first[0]), 0o600);

  // Same screen shape (different countdown text only) -> not written again
  device.windows = qrWindow('00:20');
  signIn.step();
  assert.deepEqual(fs.readdirSync(logDir), first);

  // Different screen shape -> second file written
  device.windows = chooseWindow();
  device.picture = choosePicture({ mainColor: LINE_GREEN, subColor: WHITE });
  signIn.step();
  assert.equal(fs.readdirSync(logDir).length, 2);
});
