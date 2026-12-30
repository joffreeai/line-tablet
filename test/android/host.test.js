import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { hostOf } from '../../lib/android/host.js';
import { HOSTS, tempDir } from '../helpers/fake-tablet.js';

test('hostOf(): where Google\'s tools are, unless ANDROID_HOME says so, and which Android the processor needs', () => {
  const { mac, linux, windows } = HOSTS;
  assert.equal(mac.sdk, path.join('/Users/me', 'Library/Android/sdk'));
  assert.equal(linux.sdk, path.join('/home/me', 'Android/Sdk'));
  assert.equal(windows.sdk, path.join('C:\\Users\\me\\AppData\\Local', 'Android/Sdk'));
  assert.equal(hostOf({ platform: 'linux', arch: 'x64', env: { ANDROID_HOME: '/opt/android' } }).sdk, '/opt/android');

  assert.equal(mac.image, 'system-images/android-34/default/arm64-v8a');
  for (const { image } of [linux, windows]) assert.equal(image, 'system-images/android-34/google_apis/x86_64');
});

test('hostOf(): where the virtual tablets are, unless ANDROID_AVD_HOME says so', () => {
  assert.equal(HOSTS.mac.avdHome, path.join('/Users/me', '.android/avd'));
  assert.equal(HOSTS.windows.avdHome, path.join('C:\\Users\\me', '.android/avd'));
  assert.equal(hostOf({ platform: 'linux', arch: 'x64', env: { ANDROID_AVD_HOME: '/mine' }, home: '/home/me' }).avdHome, '/mine');
});

test('hostOf(): refuses a computer that no virtual tablet runs on', () => {
  for (const [platform, arch] of [['darwin', 'x64'], ['linux', 'arm64'], ['win32', 'arm64'], ['freebsd', 'x64']]) {
    assert.throws(() => hostOf({ platform, arch }), { code: 'UNSUPPORTED_PLATFORM', message: `no virtual tablet runs on ${platform} with ${arch}` });
  }
});

// The other tests make up what these programs say. These two run them, on whichever system this is.
const here = hostOf({ arch: process.platform === 'darwin' ? 'arm64' : 'x64' });
const run = ([file, args]) => spawnSync(file, args, { encoding: 'utf8' });

test('this system\'s own programs name a process, and end it', { timeout: 30_000 }, async (t) => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const ended = once(child, 'exit');
  const pid = String(child.pid);
  const named = /(\/|^")node(\.exe".*)?$/;
  assert.match(run(here.nameOf(pid)).stdout.trim(), named);
  run(here.end(pid));
  await ended;
  assert.doesNotMatch(run(here.nameOf(pid)).stdout.trim(), named);
});

test('this system\'s own program unpacks the packages from an archive, and nothing else', (t) => {
  // An archive with base.apk, splits/config.apk and notes.txt.
  const archive =
    'UEsDBBQAAAAAAAAAnl1h/rTABAAAAAQAAAAIAAAAYmFzZS5hcGtiYXNlUEsDBBQAAAAAAAAAnl18L4rUBgAAAAYAAAARAAAAc3BsaXRzL2NvbmZpZy5hcGtjb25maWdQSwMEFAAAAAAA' +
    'AACeXYymGwEFAAAABQAAAAkAAABub3Rlcy50eHRub3Rlc1BLAQIUAxQAAAAAAAAAnl1h/rTABAAAAAQAAAAIAAAAAAAAAAAAAACAAQAAAABiYXNlLmFwa1BLAQIUAxQAAAAAAAAAnl18' +
    'L4rUBgAAAAYAAAARAAAAAAAAAAAAAACAASoAAABzcGxpdHMvY29uZmlnLmFwa1BLAQIUAxQAAAAAAAAAnl2MphsBBQAAAAUAAAAJAAAAAAAAAAAAAACAAV8AAABub3Rlcy50eHRQSwUG' +
    'AAAAAAMAAwCsAAAAiwAAAAAA';
  const dir = tempDir('unpack');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'line.xapk');
  const to = path.join(dir, 'to');
  fs.writeFileSync(file, Buffer.from(archive, 'base64'));
  fs.mkdirSync(to);
  const command = here.unpack(file, to);
  if (!fs.existsSync(command[0])) return t.skip(`${command[0]} is not installed here`);
  assert.equal(run(command).status, 0);
  const files = fs.readdirSync(to, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  assert.deepEqual(files.map((e) => `${e.name}: ${fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')}`).sort(), ['base.apk: base', 'config.apk: config']);
});
