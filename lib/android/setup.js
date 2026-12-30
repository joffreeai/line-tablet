import fs from 'node:fs';
import path from 'node:path';
import { LineError } from '../errors.js';
import { AVD, LINE_PACKAGE, START_OR_STOP_MS } from './device.js';

// Creates the virtual tablet AVD and installs or updates LINE after verifying every APK.

export const avdConfig = ({ abi, cpu, gpu, image, ram, tag }) => `AvdId=line-tablet
avd.ini.displayname=LINE tablet
avd.ini.encoding=UTF-8
PlayStore.enabled=no
abi.type=${abi}
hw.cpu.arch=${cpu}
hw.cpu.ncore=2
hw.device.manufacturer=Generic
hw.device.name=medium_tablet
hw.initialOrientation=landscape
hw.lcd.width=1280
hw.lcd.height=800
hw.lcd.density=160
hw.ramSize=${ram}
hw.keyboard=yes
hw.mainKeys=no
hw.gpu.enabled=yes
hw.gpu.mode=${gpu}
hw.audioInput=no
hw.audioOutput=no
hw.camera.back=none
hw.camera.front=none
hw.gps=no
hw.sdCard=no
hw.battery=yes
disk.dataPartition.size=8G
fastboot.forceColdBoot=yes
image.sysdir.1=${image}/
showDeviceFrame=no
tag.id=${tag}
target=android-34
`;

// The certificates that sign LINE for Android, as LINE publishes them: https://line.me/.well-known/assetlinks.json
export const LINE_CERTIFICATES = [
  'b3540529bcfdbe42896bfcf166e365fd2dad06052866b02cec0ee84b28b03299',
  'd31cd833af6c1fb7d7cd8a8338b2c1f9c34e9d1dd7da4ffee01c33a02036a364',
  'e682fe0bcd60907dfed515e0b8a4de03aa1c281d111a07833986602b6098afd2',
  'e6e8036e01234e919fbe9cf9ea5d210435cfc0542328641aa70a018f52f63cf8',
];

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// What checks a package, from the newest of the build tools. `apksigner` itself is only a script that starts Java.
function findBuildTools({ sdk, exe }) {
  const base = path.join(sdk, 'build-tools');
  if (!isDir(base)) throw new LineError('TABLET_TOOLS_MISSING', `Android SDK build-tools not found under ${base}`);
  const tools = fs
    .readdirSync(base)
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) // the newest first
    .map((version) => ({ apksigner: path.join(base, version, 'lib/apksigner.jar'), aapt: path.join(base, version, `aapt${exe}`) }))
    .find(({ apksigner, aapt }) => fs.existsSync(apksigner) && fs.existsSync(aapt));
  if (!tools) throw new LineError('TABLET_TOOLS_MISSING', `no build-tools directory with apksigner and aapt found under ${base}`);
  return tools;
}

function findJava({ exe, java }, env) {
  const folders = [env.JAVA_HOME && path.join(env.JAVA_HOME, 'bin'), java, ...(env.PATH ?? '').split(path.delimiter)];
  const found = folders.filter(Boolean).map((dir) => path.join(dir, `java${exe}`)).find((file) => fs.existsSync(file));
  if (!found) throw new LineError('TABLET_TOOLS_MISSING', 'apksigner needs Java 17 or newer, and neither JAVA_HOME nor the PATH leads to one');
  return found;
}

function runTool(device, file, args, opts = {}) {
  const r = device.run(file, args, {
    timeout: opts.timeoutMs ?? 60_000,
    maxBuffer: 128 * 1024 * 1024,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error?.code === 'ENOENT') throw new LineError('TABLET_TOOLS_MISSING', `not found: ${file}`);
  if (r.error?.code === 'ETIMEDOUT') throw new LineError('TIMEOUT', `${path.basename(file)} did not answer in time`);
  if (r.error) throw new LineError('TABLET_FAILED', `${path.basename(file)}: ${r.error.message}`);
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

function refuse(file, reason, extra = {}) {
  const name = path.basename(file);
  throw new LineError('LINE_PACKAGE_REFUSED', `${name}: ${reason}`, { file: name, reason, ...extra });
}

function verifySignature(device, java, apksigner, file, allowed) {
  const r = runTool(device, java, ['-jar', apksigner, 'verify', '--print-certs', '-v', file]);
  if (r.status !== 0) {
    if (/Unable to locate a Java Runtime|UnsupportedClassVersionError|No Java runtime/i.test(r.stderr)) {
      throw new LineError('TABLET_TOOLS_MISSING', 'apksigner needs a Java 17 or newer runtime', {
        stderr: r.stderr.trim().slice(-400),
      });
    }
    refuse(file, 'apksigner verification failed', { stderr: r.stderr.trim().slice(-400) });
  }
  if (!/^Verified using v3 scheme \(APK Signature Scheme v3\): true\s*$/m.test(r.stdout)) {
    refuse(file, 'not verified using APK Signature Scheme v3');
  }
  const digests = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    if (/^\s*Source Stamp\b/i.test(line)) continue;
    const m = line.match(/certificate SHA-256 digest:\s*(\S+)/);
    if (m) digests.push(m[1].toLowerCase());
  }
  if (!digests.length) refuse(file, 'no signer SHA-256 certificate digest found');
  for (const digest of digests) {
    if (!allowed.has(digest)) refuse(file, 'not signed with a certificate that LINE publishes', { digest });
  }
}

function inspectBadging(device, aapt, file) {
  const r = runTool(device, aapt, ['dump', 'badging', file], { timeoutMs: 30_000 });
  if (r.status !== 0) refuse(file, 'aapt could not read package metadata', { stderr: r.stderr.trim().slice(-400) });
  const pkgLine = r.stdout.match(/^package:\s+(.+)$/m)?.[1];
  if (!pkgLine) refuse(file, 'missing package header in aapt output');
  const pkg = pkgLine.match(/\bname='([^']*)'/)?.[1] ?? '';
  const versionCode = pkgLine.match(/\bversionCode='([^']*)'/)?.[1] ?? '';
  const versionName = pkgLine.match(/\bversionName='([^']*)'/)?.[1] ?? '';
  const split = pkgLine.match(/\bsplit='([^']*)'/)?.[1] ?? null;
  if (pkg !== LINE_PACKAGE) refuse(file, `package is '${pkg}', expected '${LINE_PACKAGE}'`);
  if (!versionCode) refuse(file, 'missing versionCode');
  if (split === null && !versionName) refuse(file, 'base APK has no versionName');
  const code = r.stdout.match(/^native-code:.*$/m)?.[0] ?? ''; // the processors that it holds code for
  const hasArm64 = /\barm64-v8a\b/.test(code);
  return { file, name: path.basename(file), versionCode, versionName, split, hasArm64, isForeign: code !== '' && !hasArm64 };
}

function listApks(dir, options) {
  return fs
    .readdirSync(dir, { withFileTypes: true, ...options })
    .filter((e) => e.isFile() && /\.apk$/i.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();
}

// Waits until the tablet is ready for use, and starts it if it is off, or going off just now. One that does not get
// ready is turned off, because on a very busy computer a start can hang for good: so the next command starts it anew.
export async function startAndWait(
  device,
  { timeoutMs = START_OR_STOP_MS, pollMs = 1000, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {},
) {
  const begin = now();
  let started = false;
  let gone = 0;
  const isReady = () => {
    started ||= device.start();
    if (!device.isBooted()) return false;
    device.keepOn({ now: true });
    return device.isBooted(); // its watch may have run out right before
  };
  while (!isReady()) {
    // An emulator that can't run here, such as one without hardware acceleration, ends within seconds and says why.
    gone = started && !device.isRunning() ? gone + 1 : 0;
    if (gone === 3) throw new LineError('TABLET_START_FAILED', 'the emulator ended while it started', { said: device.lastWords() });
    if (now() - begin > timeoutMs) {
      device.stop({ timeoutMs: 60_000 });
      throw new LineError('TIMEOUT', `the tablet did not start in ${timeoutMs / 1000} s and was turned off, so try again`);
    }
    await sleep(pollMs);
  }
  return { started, seconds: Math.round((now() - begin) / 1000) };
}

export async function createTablet(device, { timeoutMs = START_OR_STOP_MS, pollMs = 1000, now = Date.now, sleep } = {}) {
  const { avdHome, image, sdk } = device.host;
  const iniFile = path.join(avdHome, `${AVD}.ini`);
  const avdDir = path.join(avdHome, `${AVD}.avd`);
  if (fs.existsSync(iniFile) || fs.existsSync(avdDir)) {
    throw new LineError('TABLET_EXISTS', `virtual tablet already exists in ${avdHome}`);
  }
  const imageDir = path.join(sdk, image);
  if (!isDir(imageDir)) throw new LineError('TABLET_IMAGE_MISSING', `system image not found: ${imageDir}`);
  fs.mkdirSync(avdHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(avdDir, { mode: 0o700 });
  const ini = `avd.ini.encoding=UTF-8\npath=${avdDir}\npath.rel=avd/${AVD}.avd\ntarget=android-34\n`;
  fs.writeFileSync(iniFile, ini, { mode: 0o600 });
  fs.writeFileSync(path.join(avdDir, 'config.ini'), avdConfig(device.host), { mode: 0o600 });
  try {
    await startAndWait(device, { timeoutMs, pollMs, now, sleep });
    device.configure();
  } catch (e) {
    // Nothing has been on it yet, so it goes too, and `create` can be run again.
    if (!device.hasProcess()) [iniFile, avdDir].forEach((made) => fs.rmSync(made, { recursive: true, force: true }));
    throw e;
  }
  return { created: avdDir };
}

export async function installLine(
  device,
  fromPath,
  {
    env = process.env,
    certificates = LINE_CERTIFICATES,
    timeoutMs = START_OR_STOP_MS,
    pollMs = 1000,
    now = Date.now,
    sleep,
  } = {},
) {
  if (!fromPath) throw new LineError('USAGE', 'install needs --from PATH');
  const resolved = path.resolve(fromPath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new LineError('FILE_MISSING', `not found: ${fromPath}`);
  }

  const { apksigner, aapt } = findBuildTools(device.host);
  const java = findJava(device.host, env);
  const allowed = new Set(certificates);

  // The files are checked and installed from a private copy, because the tablet's start lies between
  // the two: nothing can change them in the meantime.
  const dir = path.join(device.state, 'install');
  fs.rmSync(dir, { recursive: true, force: true }); // what one that was cut off has left
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const copy = (file, name = path.basename(file)) => fs.copyFileSync(file, path.join(dir, name), fs.constants.COPYFILE_FICLONE);
  try {
    if (stat.isDirectory()) {
      listApks(resolved).forEach((file) => copy(file));
    } else if (/\.apk$/i.test(resolved)) {
      copy(resolved);
    } else if (/\.(?:xapk|apkm|apks|zip)$/i.test(resolved)) {
      // Under a plain name, because Windows' tar can't open one with letters that the system's code page lacks.
      copy(resolved, 'archive.zip');
      const r = runTool(device, ...device.host.unpack(path.join(dir, 'archive.zip'), dir));
      if (r.status !== 0) refuse(resolved, 'could not unpack archive', { stderr: r.stderr.trim().slice(-400) });
    } else {
      refuse(resolved, 'expected a folder, an .apk file, or an .xapk, .apkm or .apks archive');
    }
    const apks = listApks(dir, { recursive: true });
    if (!apks.length) refuse(resolved, 'no .apk files in it');

    const infos = [];
    for (const file of apks) {
      verifySignature(device, java, apksigner, file, allowed);
      infos.push(inspectBadging(device, aapt, file));
    }

    const bases = infos.filter((i) => i.split === null);
    if (bases.length === 0) refuse(resolved, 'no base APK found (only splits)');
    if (bases.length > 1) {
      refuse(bases[1].file, `multiple base APKs found (${bases.map((b) => b.name).join(', ')})`);
    }
    const base = bases[0];
    // Some archives also hold the parts for other processors.
    const splits = infos.filter((i) => i.split !== null && !i.isForeign);
    for (const split of splits) {
      if (split.versionCode !== base.versionCode) {
        refuse(split.file, `versionCode '${split.versionCode}' does not match base '${base.versionCode}'`);
      }
    }
    if (!infos.some((i) => i.hasArm64)) {
      refuse(base.file, 'no APK provides arm64-v8a native code');
    }

    await startAndWait(device, { timeoutMs, pollMs, now, sleep });
    device.configure(); // again, because a `create` that was cut off has not come to it
    const before = device.lineVersion();
    device.installApks([base.file, ...splits.map((s) => s.file)]);
    const line = device.lineVersion();
    if (line !== base.versionName) {
      throw new LineError('TABLET_FAILED', `installed LINE version is ${line ?? 'missing'}, expected ${base.versionName}`, {
        before,
        line,
        expected: base.versionName,
      });
    }
    device.settlePermissions();
    return { before, line };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
