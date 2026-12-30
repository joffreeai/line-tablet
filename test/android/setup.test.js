import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AVD, Device, LINE_PACKAGE } from '../../lib/android/device.js';
import { LINE_CERTIFICATES, createTablet, installLine, startAndWait } from '../../lib/android/setup.js';
import { FakeDevice, HOSTS, tempDir } from '../helpers/fake-tablet.js';
import { assertRights } from '../helpers/rights.js';

const GOOD_CERT = 'b3540529bcfd0123456789abcdef0123456789abcdef0123456789abcdef0123';
const GOOD_CERT_2 = 'd31cd833af6c0123456789abcdef0123456789abcdef0123456789abcdef0123';
const BAD_CERT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PREFIX_ONLY_CERT = 'b3540529bcfdffffffffffffffffffffffffffffffffffffffffffffffffffff';
const SOURCE_STAMP_CERT = '1111111111111111111111111111111111111111111111111111111111111111';

const TEST_CERTS = [
  GOOD_CERT,
  GOOD_CERT_2,
  'e682fe0bcd600123456789abcdef0123456789abcdef0123456789abcdef0123',
  'e6e8036e01230123456789abcdef0123456789abcdef0123456789abcdef0123',
];

function apksignerOut({ v3 = true, certs = [GOOD_CERT], sourceStamp = SOURCE_STAMP_CERT } = {}) {
  const lines = [
    'Verifies',
    'Verified using v1 scheme (JAR signing): false',
    'Verified using v2 scheme (APK Signature Scheme v2): true',
    `Verified using v3 scheme (APK Signature Scheme v3): ${v3}`,
    `Number of signers: ${certs.length}`,
  ];
  certs.forEach((c, i) => {
    lines.push(`Signer #${i + 1} certificate DN: CN=LINE`);
    lines.push(`Signer #${i + 1} certificate SHA-256 digest: ${c}`);
  });
  if (sourceStamp) {
    lines.push('Source Stamp Signer certificate DN: CN=Stamp');
    lines.push(`Source Stamp Signer certificate SHA-256 digest: ${sourceStamp}`);
  }
  return `${lines.join('\n')}\n`;
}

function badgingOut({ pkg = LINE_PACKAGE, versionCode = '160100', versionName = '16.1.0', split = null, nativeCode = null } = {}) {
  const splitPart = split ? ` split='${split}'` : '';
  const vnPart = versionName !== null ? ` versionName='${versionName}'` : '';
  const lines = [`package: name='${pkg}' versionCode='${versionCode}'${vnPart}${splitPart}`];
  if (nativeCode) lines.push(`native-code: ${nativeCode.map((a) => `'${a}'`).join(' ')}`);
  return `${lines.join('\n')}\n`;
}

function makeSdk(t, { kind = HOSTS.mac, withImage = true, buildTools = ['34.0.0', '35.0.1', '9.0.0'] } = {}) {
  const [sdk, avdHome, state, javaHome] = ['sdk', 'avd', 'state', 'jdk'].map(tempDir);
  t.after(() => [sdk, avdHome, state, javaHome].forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
  const add = (file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  };
  add(path.join(sdk, `emulator/emulator${kind.exe}`));
  if (withImage) fs.mkdirSync(path.join(sdk, kind.image), { recursive: true });
  for (const ver of buildTools) {
    add(path.join(sdk, 'build-tools', ver, 'lib/apksigner.jar'));
    add(path.join(sdk, 'build-tools', ver, `aapt${kind.exe}`));
  }
  add(path.join(javaHome, `bin/java${kind.exe}`));
  return { host: { ...kind, sdk, avdHome }, sdk, avdHome, state, javaHome };
}

// The whole file on a Mac.
const MAC_CONFIG = `AvdId=line-tablet
avd.ini.displayname=LINE tablet
avd.ini.encoding=UTF-8
PlayStore.enabled=no
abi.type=arm64-v8a
hw.cpu.arch=arm64
hw.cpu.ncore=2
hw.device.manufacturer=Generic
hw.device.name=medium_tablet
hw.initialOrientation=landscape
hw.lcd.width=1280
hw.lcd.height=800
hw.lcd.density=160
hw.ramSize=1536
hw.keyboard=yes
hw.mainKeys=no
hw.gpu.enabled=yes
hw.gpu.mode=host
hw.audioInput=no
hw.audioOutput=no
hw.camera.back=none
hw.camera.front=none
hw.gps=no
hw.sdCard=no
hw.battery=yes
disk.dataPartition.size=8G
fastboot.forceColdBoot=yes
image.sysdir.1=system-images/android-34/default/arm64-v8a/
showDeviceFrame=no
tag.id=default
target=android-34
`;

test('createTablet: refuses TABLET_EXISTS when ini or avd folder already exists, leaving files intact', async (t) => {
  const { host, avdHome, state } = makeSdk(t);
  const device = new Device({ host, state, run: () => ({ status: 0, stdout: '', stderr: '' }), launch: () => ({ pid: 1, unref() {} }) });

  // Existing .ini
  const ini = path.join(avdHome, `${AVD}.ini`);
  fs.writeFileSync(ini, 'keep-me');
  await assert.rejects(() => createTablet(device), { code: 'TABLET_EXISTS' });
  assert.equal(fs.readFileSync(ini, 'utf8'), 'keep-me');
  fs.rmSync(ini);

  // Existing .avd directory
  const dir = path.join(avdHome, `${AVD}.avd`);
  fs.mkdirSync(dir);
  await assert.rejects(() => createTablet(device), { code: 'TABLET_EXISTS' });
});

test('createTablet: without the Android of this system it refuses, and says where that belongs', async (t) => {
  for (const [name, image] of [['mac', 'default/arm64-v8a'], ['linux', 'google_apis/x86_64'], ['windows', 'google_apis/x86_64']]) {
    const { host, sdk, avdHome, state } = makeSdk(t, { kind: HOSTS[name], withImage: false });
    const device = new Device({ host, state, run: () => ({ status: 0, stdout: '', stderr: '' }), launch: () => ({ pid: 1, unref() {} }) });
    const message = `system image not found: ${path.join(sdk, 'system-images/android-34', image)}`;
    await assert.rejects(() => createTablet(device), { code: 'TABLET_IMAGE_MISSING', message });
    assert.equal(fs.existsSync(path.join(avdHome, `${AVD}.ini`)), false);
  }
});

test('createTablet: writes ini and config.ini with 0600/0700, starts, waits until booted, and configures settings', async (t) => {
  const { host, avdHome, state } = makeSdk(t);
  let bootPolls = 0;
  let started = false;
  const shellCommands = [];
  const device = new Device({
    host,
    state,
    launch() {
      started = true;
      return { pid: process.pid, unref() {} };
    },
    run(file, args) {
      if (file === '/bin/ps') return { status: 0, stdout: started ? '/sdk/emulator/emulator\n' : '', stderr: '' };
      if (args[0] === 'devices') {
        return { status: 0, stdout: started ? 'List of devices attached\nemulator-5580\tdevice\n' : 'List of devices attached\n', stderr: '' };
      }
      if (args.at(-1).startsWith('getprop')) {
        bootPolls += 1;
        return { status: 0, stdout: bootPolls >= 2 ? '1\n' : '\n', stderr: '' };
      }
      if (args[2] === 'shell') shellCommands.push(args[3]);
      return { status: 0, stdout: '', stderr: '' };
    },
  });

  const out = await createTablet(device, { pollMs: 1, sleep: async () => {} });
  const avdDir = path.join(avdHome, `${AVD}.avd`);
  assert.deepEqual(out, { created: avdDir });

  // Permissions and exact file contents
  assertRights(avdDir, 0o700);
  const iniPath = path.join(avdHome, `${AVD}.ini`);
  const cfgPath = path.join(avdDir, 'config.ini');
  assertRights(iniPath, 0o600);
  assertRights(cfgPath, 0o600);
  assert.equal(
    fs.readFileSync(iniPath, 'utf8'),
    `avd.ini.encoding=UTF-8\npath=${avdDir}\npath.rel=avd/${AVD}.avd\ntarget=android-34\n`,
  );
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), MAC_CONFIG);

  // Boot waited, its watch started, and initial settings applied
  assert.equal(bootPolls, 3);
  const [watch, settings, ...more] = shellCommands;
  assert.deepEqual(more, []);
  assert.match(watch, /svc power shutdown/);
  assert.match(settings, /settings put global window_animation_scale 0/);
  assert.match(settings, /settings put global transition_animation_scale 0/);
  assert.match(settings, /settings put global animator_duration_scale 0/);
});

test('createTablet: Linux and Windows get the Android that also runs LINE\'s ARM code', async (t) => {
  for (const kind of [HOSTS.linux, HOSTS.windows]) {
    const { host, avdHome, state } = makeSdk(t, { kind });
    const device = new Device({ host, state, launch: () => ({ pid: 54321, unref() {} }), run: () => ({ status: 0, stdout: '', stderr: '' }) });
    device.isBooted = () => true;
    await createTablet(device);
    const config = fs.readFileSync(path.join(avdHome, `${AVD}.avd/config.ini`), 'utf8');
    assert.deepEqual(
      config.split('\n').filter((line) => !MAC_CONFIG.split('\n').includes(line)),
      ['abi.type=x86_64', 'hw.cpu.arch=x86_64', 'hw.ramSize=2048', 'hw.gpu.mode=auto', 'image.sysdir.1=system-images/android-34/google_apis/x86_64/', 'tag.id=google_apis'],
    );
  }
});

test('createTablet: when the emulator cannot run here, it says why, and nothing is left in the way of the next try', async (t) => {
  const { host, avdHome, state } = makeSdk(t, { kind: HOSTS.linux });
  const said = 'ERROR | x86_64 emulation currently requires hardware acceleration!';
  let runs = false;
  const device = new Device({
    host,
    state,
    launch(file, args, { stdio: [, log] }) {
      fs.writeSync(log, `INFO | Android emulator version\n${said}\n`);
      return { pid: 54321, unref() {} };
    },
    run: (file) => ({ status: 0, stdout: file === '/bin/readlink' && runs ? '/sdk/emulator/emulator\n' : '', stderr: '' }),
  });
  const create = () => createTablet(device, { pollMs: 1 });
  await assert.rejects(create, (e) => e.code === 'TABLET_START_FAILED' && e.details.said.at(-1) === said);
  assert.deepEqual(fs.readdirSync(avdHome), []);
  await assert.rejects(create, { code: 'TABLET_START_FAILED' });

  // One that does run is left alone, whatever else goes wrong.
  device.start = () => (runs = true);
  device.isBooted = () => runs;
  device.configure = () => {
    throw new Error('made up');
  };
  await assert.rejects(create, { message: 'made up' });
  assert.deepEqual(fs.readdirSync(avdHome), [`${AVD}.avd`, `${AVD}.ini`]);
});

test('startAndWait: a tablet whose start hangs is turned off, so that the next command starts it anew', async () => {
  let clock = 0;
  const device = new FakeDevice({ running: false, booted: false });
  await assert.rejects(
    () =>
      startAndWait(device, {
        timeoutMs: 5000,
        pollMs: 2000,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
    { code: 'TIMEOUT' },
  );
  assert.equal(device.isRunning(), false);
  assert.equal(device.called('start'), 1);
});

test('startAndWait: a tablet that is just turning itself off is started again, and one that is started only once', async () => {
  const wait = (device, before) => {
    let seconds = 0;
    return startAndWait(device, { now: () => seconds * 1000, sleep: async () => before(device, (seconds += 1)) });
  };
  const boots = (device) => {
    device.booted = false;
    device.onStart = () => (device.bootsAt = 3);
    return device;
  };
  const step = (device, seconds) => {
    if (device.goesOff && seconds === 2) Object.assign(device, { running: false, goesOff: false });
    if (device.bootsAt && --device.bootsAt === 0) device.booted = true;
  };

  const goingOff = boots(new FakeDevice({ running: true }));
  goingOff.goesOff = true;
  const again = await wait(goingOff, step);
  assert.deepEqual([again.started, goingOff.isBooted()], [true, true]);

  // Its watch runs out in the moment between the first look at it and the sign of life.
  const late = new FakeDevice({ running: true });
  const { keepOn } = late;
  late.keepOn = function toLate(options) {
    keepOn.call(this, options);
    if (this.called('keepOn') === 1) Object.assign(boots(this), { goesOff: true });
  };
  assert.equal((await wait(late, step)).started, true);

  const ready = new FakeDevice({ running: true });
  assert.equal((await wait(ready, step)).started, false);
  assert.equal(ready.called('keepOn'), 1);

  const broken = new FakeDevice({ running: false, booted: false });
  await assert.rejects(() => wait(broken, () => (broken.running = false)), { code: 'TABLET_START_FAILED', details: { said: broken.lastWords() } });
  assert.equal(broken.called('start'), 1, 'one that ends at once is not started over and over');
});

const isSigner = ({ args }) => args[0] === '-jar' && path.basename(args[1]) === 'apksigner.jar';
const isAdb = ({ file }) => path.basename(file) === 'adb';

function makeInstallRig(t, opts = {}) {
  const { host, sdk, avdHome, state, javaHome } = makeSdk(t, opts.sdkOpts);
  fs.writeFileSync(path.join(avdHome, `${AVD}.ini`), '');
  const work = tempDir('pkg');
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));

  const calls = [];
  let running = opts.running ?? false;
  let installedVersion = opts.beforeVersion ?? null;
  const afterVersion = opts.afterVersion === undefined ? '16.1.0' : opts.afterVersion;
  let unpackDirSeen = null;
  let installed = null;

  const device = new Device({
    host,
    state,
    launch() {
      opts.onStart?.();
      running = true;
      return { pid: process.pid, unref() {} };
    },
    run(file, args, runOpts) {
      calls.push({ file, args, opts: runOpts });
      if (file === '/bin/ps') return { status: 0, stdout: running ? '/sdk/emulator/emulator\n' : '', stderr: '' };
      if (file === '/usr/bin/unzip') {
        const dIndex = args.indexOf('-d');
        const dest = args[dIndex + 1];
        unpackDirSeen = dest;
        assertRights(dest, 0o700);
        assert.equal(fs.readFileSync(args[3], 'utf8'), 'fake-zip');
        for (const name of opts.zipApks ?? ['base.apk', 'config.arm64_v8a.apk']) {
          fs.writeFileSync(path.join(dest, name), 'fake-apk');
        }
        return { status: 0, stdout: '', stderr: '' };
      }
      if (isSigner({ args })) {
        const apk = path.basename(args.at(-1));
        if (opts.apksigner) return opts.apksigner(apk);
        return { status: 0, stdout: apksignerOut(), stderr: '' };
      }
      if (path.basename(file) === 'aapt') {
        const apk = path.basename(args.at(-1));
        if (opts.aapt) return opts.aapt(apk);
        if (apk === 'base.apk') return { status: 0, stdout: badgingOut({ versionCode: '160100', versionName: '16.1.0' }), stderr: '' };
        return {
          status: 0,
          stdout: badgingOut({ versionCode: '160100', versionName: '', split: 'config.arm64_v8a', nativeCode: ['arm64-v8a'] }),
          stderr: '',
        };
      }
      if (isAdb({ file })) {
        if (args[0] === 'devices') {
          return { status: 0, stdout: running ? 'List of devices attached\nemulator-5580\tdevice\n' : 'List of devices attached\n', stderr: '' };
        }
        if (args.at(-1).startsWith('getprop')) return { status: 0, stdout: '1\n', stderr: '' };
        if (args.includes('install-multiple')) {
          installed = args.filter((a) => a.endsWith('.apk')).map((f) => [path.basename(f), fs.readFileSync(f, 'utf8'), path.dirname(f)]);
          installedVersion = afterVersion;
          return { status: 0, stdout: 'Success\n', stderr: '' };
        }
        if (args[2] === 'shell' && args[3].startsWith(`dumpsys package ${LINE_PACKAGE}`)) {
          if (!installedVersion) return { status: 0, stdout: '', stderr: '' };
          return {
            status: 0,
            stdout: `  versionName=${installedVersion}\n  runtime permissions:\n    android.permission.POST_NOTIFICATIONS: granted=false\n    android.permission.CAMERA: granted=false\n`,
            stderr: '',
          };
        }
        return { status: 0, stdout: '', stderr: '' };
      }
      throw new Error(`unexpected tool call: ${file} ${args.join(' ')}`);
    },
  });

  const xapk = path.join(work, 'line.xapk');
  fs.writeFileSync(xapk, 'fake-zip');
  return {
    device,
    sdk,
    state,
    javaHome,
    work,
    xapk,
    calls,
    unpackDirSeen: () => unpackDirSeen,
    installed: () => installed,
  };
}

test('installLine: all good from .xapk (updates existing LINE without uninstall, cleans up unpack dir, picks newest build-tools)', async (t) => {
  const rig = makeInstallRig(t, { beforeVersion: '15.9.0', afterVersion: '16.1.0' });
  fs.mkdirSync(path.join(rig.state, 'install'));
  fs.writeFileSync(path.join(rig.state, 'install/other.apk'), 'of one that was cut off');
  const res = await installLine(rig.device, rig.xapk, {
    env: { JAVA_HOME: rig.javaHome, PATH: '/usr/bin' },
    certificates: TEST_CERTS,
    sleep: async () => {},
  });

  assert.deepEqual(res, { before: '15.9.0', line: '16.1.0' });
  assert.deepEqual(rig.installed().map(([name]) => name), ['base.apk', 'config.arm64_v8a.apk']);
  assert.equal(fs.existsSync(rig.unpackDirSeen()), false);
  assert.ok(rig.unpackDirSeen().startsWith(rig.state));

  // Newest build-tools (35.0.1 over 34.0.0 and 9.0.0), with the Java of JAVA_HOME
  const signerCall = rig.calls.find(isSigner);
  assert.equal(signerCall.file, path.join(rig.javaHome, 'bin/java'));
  assert.deepEqual(signerCall.args.slice(0, -1), ['-jar', path.join(rig.sdk, 'build-tools/35.0.1/lib/apksigner.jar'), 'verify', '--print-certs', '-v']);

  // unzip exact flags
  const unzipCall = rig.calls.find((c) => c.file === '/usr/bin/unzip');
  assert.deepEqual(unzipCall.args, ['-j', '-o', '-qq', path.join(rig.unpackDirSeen(), 'archive.zip'), '*.apk', '-d', rig.unpackDirSeen()]);

  // install-multiple -r with 10 minute timeout, never uninstall
  const installCall = rig.calls.find((c) => c.args.includes('install-multiple'));
  assert.ok(installCall.args.includes('-r'));
  assert.equal(installCall.opts.timeout, 600_000);

  // The tablet's settings come first: a `create` that was cut off has not made them.
  const settings = rig.calls.findIndex((c) => c.args[2] === 'shell' && c.args[3].includes('heads_up_notifications_enabled 0'));
  assert.ok(settings >= 0 && settings < rig.calls.indexOf(installCall));
  assert.equal(
    rig.calls.some((c) => c.args.includes('uninstall')),
    false,
  );

  // settlePermissions ran after install
  const pmCall = rig.calls.find((c) => c.args[2] === 'shell' && c.args[3].includes('pm grant'));
  assert.ok(pmCall);
  assert.match(pmCall.args[3], /POST_NOTIFICATIONS/);
  assert.match(pmCall.args[3], /CAMERA user-fixed/);
});

test('installLine: installs the files it checked, even when the ones it was given change in the meantime', async (t) => {
  for (const input of ['folder', 'single .apk']) {
    const work = tempDir('given');
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const files = input === 'folder' ? ['base.apk', 'config.arm64_v8a.apk'] : ['base.apk'];
    const write = (text) => files.forEach((name) => fs.writeFileSync(path.join(work, name), `${text} ${name}`));
    write('good');
    fs.writeFileSync(path.join(work, 'notes.txt'), 'not a package');

    const checked = [];
    const rig = makeInstallRig(t, {
      onStart: () => write('swapped'), // after the checks, while the tablet starts
      ...(input === 'folder' ? {} : { aapt: () => ({ status: 0, stdout: badgingOut({ nativeCode: ['arm64-v8a'] }), stderr: '' }) }),
    });
    const { run } = rig.device;
    rig.device.run = (file, args, opts) => {
      if (isSigner({ args })) checked.push(args.at(-1));
      return run(file, args, opts);
    };
    await installLine(rig.device, input === 'folder' ? work : path.join(work, 'base.apk'), {
      env: { JAVA_HOME: rig.javaHome },
      certificates: TEST_CERTS,
      sleep: async () => {},
    });

    assert.deepEqual(rig.installed().map(([name, text]) => `${name}: ${text}`), files.map((name) => `${name}: good ${name}`), input);
    assert.deepEqual(checked, rig.installed().map(([name, , dir]) => path.join(dir, name)), 'the same files were checked');
    const [, , dir] = rig.installed()[0];
    assert.ok(dir.startsWith(rig.state));
    assert.equal(fs.existsSync(dir), false, 'the copy is gone');
    assert.equal(fs.readFileSync(path.join(work, 'base.apk'), 'utf8'), 'swapped base.apk', 'the given files are left alone');
  }
});

test('installLine: refuses a folder without packages and a file of another kind, before the tablet is started', async (t) => {
  const rig = makeInstallRig(t);
  const empty = path.join(rig.work, 'empty');
  fs.mkdirSync(empty);
  const text = path.join(rig.work, 'line.txt');
  fs.writeFileSync(text, 'not a package');
  for (const given of [empty, text]) {
    await assert.rejects(() => installLine(rig.device, given, { env: { JAVA_HOME: rig.javaHome }, certificates: TEST_CERTS }), { code: 'LINE_PACKAGE_REFUSED' });
  }
  assert.deepEqual(rig.calls, []);
  assert.deepEqual(fs.readdirSync(rig.state), []);
});

test('installLine: without JAVA_HOME, Homebrew\'s Java is used, and then the first on the PATH', async (t) => {
  const rig = makeInstallRig(t, {
    beforeVersion: null,
    afterVersion: '16.1.0',
    aapt: () => ({ status: 0, stdout: badgingOut({ nativeCode: ['arm64-v8a'] }), stderr: '' }),
  });
  const singleApk = path.join(rig.work, 'line.apk');
  fs.writeFileSync(singleApk, 'fake-apk');
  const java = path.join(rig.javaHome, 'bin');
  const { host } = rig.device;

  for (const [folder, PATH] of [[java, '/usr/bin'], [undefined, ['/nowhere', java, '/usr/bin'].join(path.delimiter)]]) {
    rig.calls.length = 0;
    rig.device.host = { ...host, java: folder };
    const res = await installLine(rig.device, singleApk, { env: { PATH }, certificates: TEST_CERTS, sleep: async () => {} });
    assert.equal(res.line, '16.1.0');
    assert.equal(rig.calls.find(isSigner).file, path.join(java, 'java'));
    assert.equal(rig.calls.some((c) => c.file === '/usr/bin/unzip'), false);
  }
});

test('installLine on Windows: its own names and programs, any name for the archive, and packages from a folder in it', async (t) => {
  const rig = makeInstallRig(t, { sdkOpts: { kind: HOSTS.windows } });
  const { run } = rig.device;
  const checked = [];
  const calls = [];
  rig.device.run = (file, args, opts) => {
    calls.push([path.basename(file), ...args]);
    if (file.endsWith('tar.exe')) {
      assert.equal(fs.readFileSync(args[1], 'utf8'), 'fake-zip');
      const dir = args[args.indexOf('-C') + 1];
      fs.mkdirSync(path.join(dir, 'splits'));
      for (const name of ['base.apk', 'splits/config.arm64_v8a.apk']) fs.writeFileSync(path.join(dir, name), 'fake-apk');
      return { status: 0, stdout: '', stderr: '' };
    }
    if (file.endsWith('tasklist.exe')) return { status: 0, stdout: '"emulator.exe","1","Console","1","9 K"\r\n', stderr: '' };
    if (isSigner({ args })) checked.push(args.at(-1));
    return run(file.replace(/\.exe$/, ''), args, opts);
  };
  const xapk = path.join(rig.work, 'LINE 安裝檔.xapk');
  fs.renameSync(rig.xapk, xapk);
  const res = await installLine(rig.device, xapk, { env: { JAVA_HOME: rig.javaHome }, certificates: TEST_CERTS, sleep: async () => {} });
  assert.equal(res.line, '16.1.0');
  assert.doesNotMatch(calls.flat().join(' '), /[^ -~]/, 'tar.exe can\'t open such a name on every Windows');
  assert.deepEqual(rig.installed().map(([name, , dir]) => path.join(dir, name)), checked);
  assert.deepEqual(checked.map((file) => path.basename(file)), ['base.apk', 'config.arm64_v8a.apk']);
  assert.deepEqual([...new Set(calls.map(([program]) => program))].sort(), ['aapt.exe', 'adb.exe', 'java.exe', 'tar.exe', 'tasklist.exe']);
});

test('installLine: missing build-tools or missing Java fails with TABLET_TOOLS_MISSING', async (t) => {
  const noTools = makeInstallRig(t, { sdkOpts: { buildTools: [] } });
  await assert.rejects(
    () => installLine(noTools.device, noTools.xapk, { env: { JAVA_HOME: noTools.javaHome }, certificates: TEST_CERTS }),
    { code: 'TABLET_TOOLS_MISSING' },
  );

  const noJava = makeInstallRig(t);
  noJava.device.host.java = path.join(noJava.work, 'missing-jdk');
  await assert.rejects(() => installLine(noJava.device, noJava.xapk, { env: {}, certificates: TEST_CERTS }), { code: 'TABLET_TOOLS_MISSING' });
});

test('installLine: refuses unknown certificate, prefix-only match, two certs with one unknown, and missing v3', async (t) => {
  const cases = [
    { name: 'unknown cert', out: apksignerOut({ certs: [BAD_CERT] }) },
    { name: 'prefix-only 12-hex match', out: apksignerOut({ certs: [PREFIX_ONLY_CERT] }) },
    { name: 'two certs, one unknown', out: apksignerOut({ certs: [GOOD_CERT, BAD_CERT] }) },
    { name: 'no v3 scheme', out: apksignerOut({ v3: false, certs: [GOOD_CERT] }) },
    { name: 'no signer cert lines (source stamp only)', out: apksignerOut({ certs: [] }) },
  ];

  for (const c of cases) {
    const rig = makeInstallRig(t, { apksigner: () => ({ status: 0, stdout: c.out, stderr: '' }) });
    await assert.rejects(
      () => installLine(rig.device, rig.xapk, { env: { JAVA_HOME: rig.javaHome }, certificates: TEST_CERTS }),
      { code: 'LINE_PACKAGE_REFUSED' },
      c.name,
    );
    // Unpacked folder must be removed on refusal, and adb must never be called
    assert.equal(fs.existsSync(rig.unpackDirSeen()), false, `${c.name}: temp folder leaked`);
    assert.equal(
      rig.calls.some(isAdb),
      false,
      `${c.name}: adb called despite refusal`,
    );
  }

  // Without a list of its own, installLine accepts LINE's four published certificates, and only these.
  assert.equal(new Set(LINE_CERTIFICATES).size, 4);
  for (const cert of [...LINE_CERTIFICATES, GOOD_CERT]) {
    const rig = makeInstallRig(t, { apksigner: () => ({ status: 0, stdout: apksignerOut({ certs: [cert] }), stderr: '' }) });
    const done = installLine(rig.device, rig.xapk, { env: { JAVA_HOME: rig.javaHome }, sleep: async () => {} });
    if (cert === GOOD_CERT) await assert.rejects(done, { code: 'LINE_PACKAGE_REFUSED' });
    else assert.equal((await done).line, '16.1.0');
  }
});

test('installLine: refuses another package, two bases, mismatched split versionCode, and 32-bit only', async (t) => {
  const cases = [
    {
      name: 'another package',
      aapt: () => ({ status: 0, stdout: badgingOut({ pkg: 'com.example.other', nativeCode: ['arm64-v8a'] }), stderr: '' }),
    },
    {
      name: 'two bases',
      aapt: () => ({ status: 0, stdout: badgingOut({ nativeCode: ['arm64-v8a'] }), stderr: '' }),
    },
    {
      name: 'split versionCode mismatch',
      aapt: (apk) =>
        apk === 'base.apk'
          ? { status: 0, stdout: badgingOut({ versionCode: '160100', versionName: '16.1.0' }), stderr: '' }
          : { status: 0, stdout: badgingOut({ versionCode: '160200', versionName: '', split: 'config.arm64_v8a', nativeCode: ['arm64-v8a'] }), stderr: '' },
    },
    {
      name: '32-bit only',
      aapt: (apk) =>
        apk === 'base.apk'
          ? { status: 0, stdout: badgingOut({ versionCode: '160100', versionName: '16.1.0' }), stderr: '' }
          : { status: 0, stdout: badgingOut({ versionCode: '160100', versionName: '', split: 'config.armeabi_v7a', nativeCode: ['armeabi-v7a'] }), stderr: '' },
    },
  ];

  for (const c of cases) {
    const rig = makeInstallRig(t, { aapt: c.aapt });
    await assert.rejects(
      () => installLine(rig.device, rig.xapk, { env: { JAVA_HOME: rig.javaHome }, certificates: TEST_CERTS }),
      { code: 'LINE_PACKAGE_REFUSED' },
      c.name,
    );
    assert.equal(fs.existsSync(rig.unpackDirSeen()), false, `${c.name}: temp folder leaked`);
    assert.equal(
      rig.calls.some(isAdb),
      false,
      `${c.name}: adb called despite refusal`,
    );
  }
});

test('installLine: leaves out what an archive holds for other processors only, as those of APKMirror do', async (t) => {
  const code = { 'split_config.arm64_v8a.apk': ['arm64-v8a'], 'split_config.armeabi_v7a.apk': ['armeabi-v7a'] };
  const checked = [];
  const rig = makeInstallRig(t, {
    zipApks: ['base.apk', ...Object.keys(code), 'split_config.xxhdpi.apk'],
    apksigner(apk) {
      checked.push(apk);
      return { status: 0, stdout: apksignerOut(), stderr: '' };
    },
    aapt: (apk) => ({ status: 0, stdout: badgingOut({ split: apk === 'base.apk' ? null : path.parse(apk).name, nativeCode: code[apk] }), stderr: '' }),
  });
  const apkm = path.join(rig.work, 'line.apkm');
  fs.renameSync(rig.xapk, apkm);
  await installLine(rig.device, apkm, { env: { JAVA_HOME: rig.javaHome }, certificates: TEST_CERTS, sleep: async () => {} });
  assert.deepEqual(rig.installed().map(([name]) => name), ['base.apk', 'split_config.arm64_v8a.apk', 'split_config.xxhdpi.apk']);
  assert.equal(checked.length, 4, 'all of them have to be LINE\'s own');
});

test('installLine: wrong version after install throws TABLET_FAILED and skips settlePermissions', async (t) => {
  const rig = makeInstallRig(t, { beforeVersion: '15.9.0', afterVersion: '15.9.0' });
  await assert.rejects(
    () =>
      installLine(rig.device, rig.xapk, {
        env: { JAVA_HOME: rig.javaHome },
        certificates: TEST_CERTS,
        sleep: async () => {},
      }),
    { code: 'TABLET_FAILED' },
  );
  assert.equal(fs.existsSync(rig.unpackDirSeen()), false);
  assert.equal(
    rig.calls.some((c) => c.args[2] === 'shell' && c.args[3].includes('pm grant')),
    false,
  );
});
