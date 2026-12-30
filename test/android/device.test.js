import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AVD, CONSOLE_PORT, Device, LINE_PACKAGE, SCREEN } from '../../lib/android/device.js';
import { HOSTS, fillRect, makePicture, rawScreencap, tempDir } from '../helpers/fake-tablet.js';
import { assertRights } from '../helpers/rights.js';

const QEMU = '/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless';

function makeDevice(t, handler, { launch, host = HOSTS.mac } = {}) {
  const [sdk, avdHome, state] = ['sdk', 'avd', 'state'].map(tempDir);
  fs.mkdirSync(path.join(sdk, 'emulator'));
  fs.writeFileSync(path.join(sdk, `emulator/emulator${host.exe}`), '');
  fs.writeFileSync(path.join(avdHome, `${AVD}.ini`), '');
  t.after(() => [sdk, avdHome, state].forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
  const calls = [];
  const run = (file, args, opts) => {
    calls.push({ file, args, opts });
    return handler ? handler(file, args, opts) : { status: 0, stdout: '', stderr: '' };
  };
  const launches = [];
  const fakeLaunch =
    launch ??
    ((file, args, opts) => {
      launches.push({ file, args, opts });
      return { pid: 54321, unref() {} };
    });
  const device = new Device({ host: { ...host, sdk, avdHome }, state, run, launch: fakeLaunch });
  return { device, sdk, avdHome, state, calls, launches };
}

const isAsked = (args) => args.at(-1).startsWith('getprop sys.boot_completed'); // whether it is ready
const isSign = ({ args }) => args.at(-1).includes('line-tablet-watch'); // that it is in use

test('Device builds exact command lines for adb, shell, power, screen, and LINE helpers', (t) => {
  let on = false;
  const { device, sdk, avdHome, state, calls, launches } = makeDevice(t, (file, args) => {
    const cmd = args.join(' ');
    if (file === '/bin/ps') return { status: 0, stdout: on ? `${QEMU}\n` : '', stderr: '' };
    if (cmd.endsWith('shell svc power shutdown')) on = false;
    if (cmd.includes('devices')) return { status: 0, stdout: 'List of devices attached\n', stderr: '' };
    if (cmd.includes('dumpsys package')) return { status: 0, stdout: '  versionName=16.2.0\n', stderr: '' };
    if (cmd.includes('dumpsys activity activities')) {
      return { status: 0, stdout: '  topResumedActivity=ActivityRecord{123 u0 jp.naver.line.android/.activity.main.MainActivity t9}\n', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  });

  // start() launches the emulator and writes a pid file that only the user can read
  assert.equal(device.start(), true);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].file, path.join(sdk, 'emulator/emulator'));
  assert.deepEqual(launches[0].args.slice(0, 4), ['-avd', AVD, '-port', String(CONSOLE_PORT)]);
  assert.equal(launches[0].args[launches[0].args.indexOf('-gpu') + 1], 'host');
  assert.ok(launches[0].args.includes('-no-window'));
  assert.ok(launches[0].args.includes('-no-snapshot'));
  assert.ok(launches[0].args.includes('-lowram'));
  assert.equal(launches[0].args[launches[0].args.indexOf('-memory') + 1], '1536');
  assert.deepEqual(launches[0].opts.env, { ...process.env, ANDROID_HOME: sdk, ANDROID_AVD_HOME: avdHome }, 'it looks for the tablet where this tool does');
  assert.equal(fs.readFileSync(path.join(state, 'tablet.pid'), 'utf8'), '54321');
  assertRights(path.join(state, 'tablet.pid'), 0o600);

  // setScale, tap, lineVersion, frontActivity, configure, installApks, stop
  device.setScale(3);
  assert.deepEqual(calls.at(-1).args, [
    '-s',
    `emulator-${CONSOLE_PORT}`,
    'shell',
    `wm size ${SCREEN.width * 3}x${SCREEN.height * 3}; wm density ${SCREEN.density * 3}`,
  ]);

  device.setScale(1);
  assert.deepEqual(calls.at(-1).args, ['-s', `emulator-${CONSOLE_PORT}`, 'shell', 'wm size reset; wm density reset']);

  device.tap([100.4, 200.6]);
  assert.deepEqual(calls.at(-1).args, ['-s', `emulator-${CONSOLE_PORT}`, 'shell', 'input tap 100 201']);

  assert.equal(device.lineVersion(), '16.2.0');
  assert.deepEqual(calls.at(-1).args, ['-s', `emulator-${CONSOLE_PORT}`, 'shell', `dumpsys package ${LINE_PACKAGE}`]);

  assert.equal(device.frontActivity(), `${LINE_PACKAGE}/.activity.main.MainActivity`);
  assert.deepEqual(calls.at(-1).args, ['-s', `emulator-${CONSOLE_PORT}`, 'shell', 'dumpsys activity activities']);

  device.configure();
  const cfgShell = calls.at(-1).args[3];
  assert.match(cfgShell, /settings put global window_animation_scale 0/);
  assert.match(cfgShell, /settings put global transition_animation_scale 0/);
  assert.match(cfgShell, /settings put global animator_duration_scale 0/);
  assert.match(cfgShell, /settings put global heads_up_notifications_enabled 0/);
  assert.match(cfgShell, /settings put secure long_press_timeout 600000/);
  assert.match(cfgShell, /svc bluetooth disable$/);

  device.installApks(['/tmp/base.apk', '/tmp/arm64.apk']);
  assert.deepEqual(calls.at(-1).args, ['-s', `emulator-${CONSOLE_PORT}`, 'install-multiple', '-r', '/tmp/base.apk', '/tmp/arm64.apk']);
  assert.equal(calls.at(-1).opts.timeout, 600_000);

  on = true;
  assert.equal(device.start(), false);
  assert.equal(launches.length, 1);
  assert.equal(device.stop(), true);
  assert.equal(calls.filter(({ args }) => args.join(' ') === `-s emulator-${CONSOLE_PORT} shell svc power shutdown`).length, 1);
  assert.equal(device.stop(), false);
});

test('stop() tells the tablet until it says that it goes off, and waits until it is', (t) => {
  let tellsAt = 3; // the time that it takes it: it has just been started before, and is not ready then either
  let stays = 3; // looks until its process is gone
  let told = 0;
  const { device, state, calls } = makeDevice(t, (file, args) => {
    const answer = (stdout) => ({ status: 0, stdout, stderr: '' });
    if (file === '/bin/ps') return answer(told >= tellsAt && stays-- <= 0 ? '' : `${QEMU}\n`);
    if (args.includes('shutdown')) told += 1;
    if (args.at(-1) === 'getprop sys.shutdown.requested') return answer(told >= tellsAt ? '0\n' : '\n');
    if (isAsked(args)) return answer('\n');
    return answer(`List of devices attached\nemulator-${CONSOLE_PORT}\toffline\n`); // for a while after it is gone
  });
  fs.writeFileSync(path.join(state, 'tablet.pid'), '54321');
  assert.equal(device.stop(), true);
  assert.equal(told, 3);
  assert.ok(stays < 0, 'it asked again until the process was gone');
  assert.equal(calls.some(({ args }) => isAsked(args)), false, 'whether it is ready does not matter: a start can hang');
  assert.equal(device.stop(), false, 'it is off');

  tellsAt = Infinity;
  assert.throws(() => device.stop({ timeoutMs: 1 }), { code: 'TIMEOUT' });
});

test('stop() ends the process of a tablet that does not hear it, but only when its start has hung', (t) => {
  for (const [log, isEnded] of [['INFO | Android emulator version\n', true], ['INFO | Boot completed in 16058 ms\n', false], [null, false]]) {
    let isOn = true;
    const { device, state, calls } = makeDevice(t, (file) => {
      if (file === '/bin/sh') isOn = false;
      return { status: 0, stdout: file === '/bin/ps' && isOn ? `${QEMU}\n` : '\n', stderr: '' };
    });
    fs.writeFileSync(path.join(state, 'tablet.pid'), '54321');
    if (log) fs.writeFileSync(path.join(state, 'tablet.log'), log);
    if (isEnded) assert.equal(device.stop({ timeoutMs: 1 }), true);
    else assert.throws(() => device.stop({ timeoutMs: 1 }), { code: 'TIMEOUT' });
    assert.deepEqual(calls.filter(({ file }) => file === '/bin/sh').map(({ args }) => args), isEnded ? [['-c', 'kill -9 54321']] : [], String(log));
  }
});

test('layout() parses JSON after an install banner and throws TABLET_FAILED when there is none, or only a part of it', (t) => {
  const payload = [{ package: LINE_PACKAGE, content: [{ class: 'android.widget.TextView', text: 'Log in' }] }];
  const { device, sdk, calls } = makeDevice(t, () => ({
    status: 0,
    stdout: `Installing layout inspector server on emulator-${CONSOLE_PORT}...\n${JSON.stringify(payload)}\n`,
    stderr: '',
  }));
  assert.deepEqual(device.layout(), payload);
  const [asked, ...more] = calls.filter((call) => !isSign(call));
  assert.equal(asked.file, path.join(sdk, 'cmdline-tools/latest/bin/android'));
  assert.deepEqual(asked.args, ['--no-metrics', 'layout', `--device=emulator-${CONSOLE_PORT}`]);
  assert.equal(asked.opts.timeout, 40_000);
  assert.deepEqual(more, []);

  for (const stdout of ['No windows found\n', '', '[{"package": "jp.na']) {
    const { device: bad } = makeDevice(t, () => ({ status: 0, stdout, stderr: '' }));
    assert.throws(() => bad.layout(), { code: 'TABLET_FAILED' }, stdout);
  }
});

test('layout() reads a screen that never comes to rest as it is, and only then', (t) => {
  const { device, calls } = makeDevice(t, (file, args) =>
    args.includes('--no-idle')
      ? { status: 0, stdout: '[]\n', stderr: '' }
      : { status: 1, stdout: '', stderr: "Error: the UI did not idle. Re-run layout with '--no-idle' to skip this.\n" },
  );
  assert.deepEqual(device.layout(), []);
  assert.deepEqual(calls.filter((call) => !isSign(call)).map(({ args }) => args.includes('--no-idle')), [false, true]);
});

test('Google\'s tool gets three tries when it fails, and typing also when it does not answer', (t) => {
  const failed = { status: 1, stdout: '', stderr: `Error: no answer\n${'  at java.lang.Thread\n'.repeat(40)}` };
  const late = { error: Object.assign(new Error('slow'), { code: 'ETIMEDOUT' }) };
  const done = { status: 0, stdout: '[]\n', stderr: '' };
  const tries = (answers, use) => {
    let count = 0;
    const { device } = makeDevice(t, (file) => (path.basename(file) === 'android' ? answers[count++] : done));
    try {
      use(device);
      return [count, 'ok'];
    } catch (e) {
      return [count, e.code, e.details?.stderr.split('\n')[0]];
    }
  };
  const look = (device) => device.layout();
  const type = (device) => device.type('input_text', 'Hi');
  for (const use of [look, type]) {
    assert.deepEqual(tries([done], use), [1, 'ok']);
    assert.deepEqual(tries([failed, failed, done], use), [3, 'ok']);
    assert.deepEqual(tries([failed, failed, failed], use), [3, 'TABLET_FAILED', 'Error: no answer'], 'what went wrong comes first');
  }
  assert.deepEqual(tries([late], look), [1, 'TIMEOUT', undefined], 'whoever looks does so again anyway');
  assert.deepEqual(tries([late, done], type), [2, 'ok']);
});

test('keepOn() starts the tablet\'s own watch anew: at most once a minute, unless told to, and never as an error', (t) => {
  const { device, calls } = makeDevice(t);
  device.keepOn();
  device.keepOn();
  device.layout = () => device.android(['layout'], {});
  device.layout();
  assert.equal(calls.filter(isSign).length, 1);
  device.keepOn({ now: true });
  const [first, second] = calls.filter(isSign).map(({ args }) => args.at(-1));
  assert.equal(first, second);
  assert.equal(
    first,
    "pid=$(cat /data/local/tmp/line-tablet-watch) && tr '\\0' ' ' < /proc/$pid/cmdline | grep -q /data/local/tmp/line-tablet-watch && kill -- -$pid; " +
      "setsid sh -c 'sleep 180; input keyevent HOME; sleep 420; svc power shutdown' /data/local/tmp/line-tablet-watch > /dev/null 2>&1 < /dev/null & echo $! > /data/local/tmp/line-tablet-watch",
  );

  let fails = 1;
  const { device: off, calls: signs } = makeDevice(t, () => (fails-- > 0 ? { status: 1, stdout: '', stderr: "error: device 'emulator-5580' not found" } : { status: 0, stdout: '', stderr: '' }));
  off.keepOn();
  off.keepOn();
  off.keepOn();
  assert.equal(signs.length, 2, 'one that did not arrive does not count');
  const { device: bare } = makeDevice(t, () => ({ error: Object.assign(new Error('nope'), { code: 'ENOENT' }) }));
  bare.keepOn({ now: true });
});

test('isBooted(): not before it has started, and no longer once it is told to go off', (t) => {
  let answer;
  const { device } = makeDevice(t, (file, args) => ({ status: 0, stdout: isAsked(args) ? answer : `emulator-${CONSOLE_PORT}\tdevice\n`, stderr: '' }));
  for (const [says, ready] of [['\n\n', false], ['1\n\n', true], ['1\r\n\r\n', true], ['1\n0\n', false], ['1\n0userrequested\n', false]]) {
    answer = says;
    assert.equal(device.isBooted(), ready, JSON.stringify(says));
  }
});

test('typing: the text goes to Google\'s tool as one argument, whatever is in it, with the field\'s own name', (t) => {
  const { device, sdk, calls } = makeDevice(t);
  const text = '--dry-run "$HOME" `id`; 早安\nline 2';
  device.type('input_text', text);
  const [typed, ...more] = calls.filter((call) => !isSign(call));
  assert.deepEqual(more, []);
  assert.equal(typed.file, path.join(sdk, 'cmdline-tools/latest/bin/android'));
  assert.deepEqual(typed.args, ['--no-metrics', 'input', 'text', `--device=emulator-${CONSOLE_PORT}`, '--idle-interval=0', '--', text, 'id=/:id\\/input_text$/']);
});

test('drag() moves by exactly so many pixels and stands still before it lets go', (t) => {
  for (const dy of [700, -700]) {
    const { device, calls } = makeDevice(t);
    device.drag([560, 900], dy);
    const steps = calls[0].args[3].split('; ');
    const y = (step) => Number(step.split(' ').at(-1));
    assert.equal(steps[0], 'input motionevent DOWN 560 900');
    assert.deepEqual(steps.slice(-2), ['sleep 0.1', `input motionevent UP 560 ${900 + dy}`]);
    const moves = steps.slice(1, -2).map((step) => (y(step) - 900) * Math.sign(dy));
    assert.deepEqual(moves.slice(0, 3), [12, 24, 36]);
    assert.equal(moves.at(-1), 700);
    assert.deepEqual(moves, [...moves].sort((a, b) => a - b));
  }
});

test('files that go out: the outbox holds one file, and LINE\'s gallery is told of every change', (t) => {
  const { device, calls } = makeDevice(t);
  const done = () => calls.splice(0).filter((call) => !isSign(call)).map(({ args }) => args.slice(2).join(' '));
  const scan = /^shell content call --uri content:\/\/media --method scan_volume/;
  const empty = 'shell rm -rf /sdcard/Download/line-send && mkdir -p /sdcard/Download/line-send';

  device.keepOn();
  device.putFile('/Users/me/my file.pdf', "Lee's file (1).pdf");
  assert.equal(calls.filter(isSign).length, 2, 'the upload has the full 10 minutes');
  const [first, , pushed, last, ...more] = done();
  assert.deepEqual([first, pushed, more], [empty, "push /Users/me/my file.pdf /sdcard/Download/line-send/Lee's file (1).pdf", []]);
  assert.match(last, scan);

  device.clearFiles();
  const [cleared, scanned] = done();
  assert.equal(cleared, empty);
  assert.match(scanned, scan);
});

test('LINE\'s links, the way to the background, the clock, the rotation and the internet', (t) => {
  let answer = { status: 0, stdout: '', stderr: '' };
  const { device, calls } = makeDevice(t, () => answer);
  const last = () => calls.at(-1).args.at(-1);

  device.openLink('line://ti/p/@shop');
  assert.equal(last(), `am start -a android.intent.action.VIEW -d 'line://ti/p/@shop' -f 0x10008000 -p ${LINE_PACKAGE} 2>&1`);
  answer = { status: 0, stdout: 'Error: Activity not started, unable to resolve Intent\n', stderr: '' };
  assert.throws(() => device.openLink('line://nv/chat'), { code: 'TABLET_FAILED' });

  answer = { status: 0, stdout: '2026-12-27 21:49\r\n', stderr: '' };
  assert.equal(device.clock(), '2026-12-27 21:49');
  device.setClock(1_798_379_340_000);
  assert.equal(last(), 'cmd alarm set-time 1798379340000');
  device.setClock();
  assert.ok(Math.abs(last().split(' ').at(-1) - Date.now()) < 5000, 'the Mac\'s, unless told otherwise');
  device.leaveLine();
  assert.equal(last(), 'input keyevent HOME');
  device.endLine();
  assert.equal(last(), `am force-stop ${LINE_PACKAGE}`);
  device.rotate(1);
  assert.equal(last(), 'cmd window user-rotation lock 1');

  answer = { status: 0, stdout: 'yes\n', stderr: '' };
  assert.equal(device.isOnline(), true);
  answer = { status: 1, stdout: '', stderr: 'nc: line.me: No address associated with hostname\n' };
  assert.equal(device.isOnline(), false);
  device.renewWifi();
  assert.equal(last(), 'svc wifi disable && svc wifi enable');
});

test('openLine() succeeds on clean output and throws TABLET_FAILED when am prints Error with exit 0', (t) => {
  const { device: ok, calls } = makeDevice(t, () => ({ status: 0, stdout: 'Starting: Intent { ... }\n', stderr: '' }));
  ok.openLine();
  assert.match(calls[0].args[3], /am start -a android\.intent\.action\.MAIN -c android\.intent\.category\.LAUNCHER -f 0x10200000/);

  const { device: broken } = makeDevice(t, () => ({
    status: 0,
    stdout: 'Starting: Intent { ... }\nError: Activity class {jp.naver.line.android/missing} does not exist.\n',
    stderr: '',
  }));
  assert.throws(() => broken.openLine(), { code: 'TABLET_FAILED' });
});

test('settlePermissions() grants exactly the four ALLOWED permissions and marks every other runtime permission user-fixed', (t) => {
  const dump = `Packages:
  Package [${LINE_PACKAGE}] (1234):
    install permissions:
      android.permission.INTERNET: granted=true
      android.permission.ACCESS_NETWORK_STATE: granted=true
    User 0: ceDataInode=1 installed=true
      runtime permissions:
        android.permission.POST_NOTIFICATIONS: granted=false, flags=[ USER_SENSITIVE_WHEN_GRANTED ]
        android.permission.CAMERA: granted=false, flags=[ USER_SENSITIVE_WHEN_DENIED ]
        android.permission.READ_MEDIA_IMAGES: granted=false
        android.permission.READ_CONTACTS: granted=false
        android.permission.READ_MEDIA_VIDEO: granted=false
        android.permission.RECORD_AUDIO: granted=false
        android.permission.READ_MEDIA_VISUAL_USER_SELECTED: granted=false
        android.permission.ACCESS_FINE_LOCATION: granted=false
`;
  const { device, calls } = makeDevice(t, (_file, args) => {
    if (args[3].startsWith('dumpsys package')) return { status: 0, stdout: dump, stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  });

  device.settlePermissions();
  assert.equal(calls.length, 2);
  const parts = calls[1].args[3].split(' && ');
  assert.deepEqual(parts, [
    `pm grant ${LINE_PACKAGE} android.permission.POST_NOTIFICATIONS`,
    `pm set-permission-flags ${LINE_PACKAGE} android.permission.CAMERA user-fixed`,
    `pm grant ${LINE_PACKAGE} android.permission.READ_MEDIA_IMAGES`,
    `pm set-permission-flags ${LINE_PACKAGE} android.permission.READ_CONTACTS user-fixed`,
    `pm grant ${LINE_PACKAGE} android.permission.READ_MEDIA_VIDEO`,
    `pm set-permission-flags ${LINE_PACKAGE} android.permission.RECORD_AUDIO user-fixed`,
    `pm grant ${LINE_PACKAGE} android.permission.READ_MEDIA_VISUAL_USER_SELECTED`,
    `pm set-permission-flags ${LINE_PACKAGE} android.permission.ACCESS_FINE_LOCATION user-fixed`,
  ]);
  assert.ok(!calls[1].args[3].includes('INTERNET'));

  // Missing runtime permissions section runs no pm command
  const { device: empty, calls: emptyCalls } = makeDevice(t, () => ({
    status: 0,
    stdout: 'install permissions:\n  android.permission.INTERNET: granted=true\n',
    stderr: '',
  }));
  empty.settlePermissions();
  assert.equal(emptyCalls.length, 1);
});

test('call() maps ENOENT, ETIMEDOUT, and non-zero exit codes to the right LineError codes', (t) => {
  const { device: missing } = makeDevice(t, () => ({ error: Object.assign(new Error('nope'), { code: 'ENOENT' }) }));
  assert.throws(() => missing.call('adb', ['devices']), { code: 'TABLET_TOOLS_MISSING' });

  const { device: slow, calls } = makeDevice(t, () => ({ error: Object.assign(new Error('slow'), { code: 'ETIMEDOUT' }) }));
  assert.throws(() => slow.call('adb', ['devices']), { code: 'TIMEOUT', message: 'adb devices did not answer in 90 s' });
  assert.equal(calls.at(-1).opts.timeout, 90_000, 'a very busy Mac has needed more than 20 s for one picture of the screen');

  const { device: bad } = makeDevice(t, () => ({ status: 1, stdout: '', stderr: 'device offline' }));
  assert.throws(
    () => bad.call('adb', ['devices']),
    (err) => err.code === 'TABLET_FAILED' && err.details?.stderr === 'device offline',
  );
});

test('capture() reads a small raw screencap with either 12-byte or 16-byte header', (t) => {
  const pic = makePicture(4, 3, [250, 250, 250, 255]);
  fillRect(pic, [1, 1, 3, 2], [6, 199, 85, 255]);

  for (const headerBytes of [12, 16]) {
    const raw = rawScreencap(pic, headerBytes);
    const { device, calls } = makeDevice(t, () => ({ status: 0, stdout: raw, stderr: '' }));
    const got = device.capture();
    assert.deepEqual(calls[0].args, ['-s', `emulator-${CONSOLE_PORT}`, 'exec-out', 'screencap']);
    assert.equal(calls[0].opts.encoding, 'buffer');
    assert.equal(got.width, 4);
    assert.equal(got.height, 3);
    assert.deepEqual(got.data, pic.data);
  }
});

test('capture() refuses a picture that is missing, cut off or of no size', (t) => {
  const whole = rawScreencap(makePicture(4, 3));
  const cases = [Buffer.alloc(0), whole.subarray(0, 6), whole.subarray(0, 16), whole.subarray(0, whole.length - 1), Buffer.alloc(16)];
  for (const raw of cases) {
    const { device } = makeDevice(t, () => ({ status: 0, stdout: raw, stderr: '' }));
    assert.throws(() => device.capture(), { code: 'TABLET_FAILED' }, `${raw.length} bytes`);
  }
});

test('screenshot() returns the PNG that the tablet makes, and throws TABLET_FAILED when there is none', (t) => {
  const file = Buffer.from('\x89PNG\r\n\x1a\nmade up', 'latin1');
  const { device, calls } = makeDevice(t, () => ({ status: 0, stdout: file, stderr: '' }));
  assert.equal(device.screenshot(), file);
  assert.deepEqual(calls[0].args, ['-s', `emulator-${CONSOLE_PORT}`, 'exec-out', 'screencap', '-p']);
  assert.equal(calls[0].opts.encoding, 'buffer');

  const { device: dark } = makeDevice(t, () => ({ status: 0, stdout: Buffer.alloc(0), stderr: '' }));
  assert.throws(() => dark.screenshot(), { code: 'TABLET_FAILED' });
});

test('isRunning() goes by the name of the process, and otherwise by what adb lists', (t) => {
  let listed = '';
  let comm = '';
  const { device, state, calls } = makeDevice(t, (file) =>
    file === '/bin/ps'
      ? { status: comm ? 0 : 1, stdout: comm, stderr: '' }
      : { status: 0, stdout: `List of devices attached\n${listed}`, stderr: '' },
  );

  // No pid file: only adb is asked. A tablet that has just gone off is still listed, as offline.
  assert.equal(device.isRunning(), false);
  listed = `emulator-${CONSOLE_PORT}\tdevice\n`;
  assert.equal(device.isRunning(), true);
  listed = `emulator-${CONSOLE_PORT}\toffline\n`;
  assert.equal(device.isRunning(), false);
  assert.ok(calls.every(({ args }) => args[0] === 'devices'));

  // The process it started, in each of its three names, before adb knows the tablet.
  fs.writeFileSync(path.join(state, 'tablet.pid'), '54321');
  for (const name of ['/sdk/emulator/emulator', QEMU]) {
    comm = `${name}\n`;
    assert.equal(device.isRunning(), true, name);
    assert.deepEqual(calls.at(-1).args, ['-o', 'comm=', '-p', '54321']);
  }

  // The process is gone, or another program has its pid by now.
  for (const name of ['', '/usr/bin/some-emulator-tool\n', '/Applications/Other.app/Contents/MacOS/Other\n']) {
    comm = name;
    assert.equal(device.isRunning(), false, name);
  }
});

test('on Linux and Windows: the same tablet, with that system\'s own names and programs', (t) => {
  const cases = {
    linux: {
      runs: ['/sdk/emulator/emulator\n', '/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64-headless\n'],
      others: ['', '/usr/bin/some-emulator-tool\n', '/opt/other/emulator-ui\n'],
    },
    windows: {
      runs: ['"emulator.exe","54321","Console","1","36,524 K"\r\n', '"qemu-system-x86_64-headless.exe","54321","Services","0","1,836,524 K"\r\n'],
      others: ['INFO: No tasks are running which match the specified criteria.\r\n', '"some-emulator.exe","54321","Console","1","9,000 K"\r\n'],
    },
  };
  for (const [name, { runs, others }] of Object.entries(cases)) {
    const host = HOSTS[name];
    let shown = '';
    const is = ([file, args], call) => call.file === file && call.args.join(' ') === args.join(' ');
    const { device, sdk, state, calls, launches } = makeDevice(
      t,
      (file, args) => {
        if (is(host.end('54321'), { file, args })) shown = others[0];
        return { status: 0, stdout: is(host.nameOf('54321'), { file, args }) ? shown : '', stderr: '' };
      },
      { host },
    );

    assert.equal(device.start(), true);
    const [{ file, args, opts }] = launches;
    assert.equal(file, path.join(sdk, `emulator/emulator${host.exe}`));
    assert.deepEqual(args.slice(-4), ['-memory', '2048', '-gpu', 'auto']);
    assert.equal(opts.windowsHide, true, 'no window of the console on Windows');

    for (const line of runs) {
      shown = line;
      assert.equal(device.isRunning(), true, line);
      assert.ok(is(host.nameOf('54321'), calls.at(-1)), 'adb was not needed');
      assert.equal(calls.at(-1).opts.windowsHide, true);
    }
    for (const line of others) {
      shown = line;
      assert.equal(device.isRunning(), false, line);
      assert.equal(calls.at(-1).file, path.join(sdk, `platform-tools/adb${host.exe}`));
    }

    shown = runs[0];
    fs.writeFileSync(path.join(state, 'tablet.log'), 'INFO | Android emulator version\n');
    assert.equal(device.stop({ timeoutMs: 1 }), true);
    assert.equal(calls.filter((call) => is(host.end('54321'), call)).length, 1);
  }
});

test('lastWords() gives the last lines that the emulator has said, whole and without colours', (t) => {
  const { device, state } = makeDevice(t);
  assert.deepEqual(device.lastWords(), ['']);
  const lines = Array.from({ length: 20 }, (_, i) => `INFO | line ${i}`);
  fs.writeFileSync(path.join(state, 'tablet.log'), lines.map((line) => `\u001b[0;39m${line}\r\n`).join(''));
  assert.deepEqual(device.lastWords(), lines.slice(8));
});

test('start() says so when there is no tablet yet, or no emulator', (t) => {
  const { device, sdk, avdHome, launches } = makeDevice(t);
  const tablet = path.join(avdHome, `${AVD}.ini`);
  fs.rmSync(tablet);
  assert.throws(() => device.start(), { code: 'TABLET_MISSING', message: `not found: ${tablet}` });
  fs.rmSync(path.join(sdk, 'emulator'), { recursive: true });
  assert.throws(() => device.start(), { code: 'TABLET_TOOLS_MISSING', message: `not found: ${path.join(sdk, 'emulator/emulator')}` });
  assert.deepEqual(launches, []);
});
