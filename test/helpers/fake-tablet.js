import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LINE_PACKAGE } from '../../lib/android/device.js';
import { hostOf } from '../../lib/android/host.js';

// Shared in-memory fakes for line-tablet tests. Everything here is invented.

// The three kinds of computer, whichever one the tests run on.
const env = { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
export const HOSTS = {
  mac: hostOf({ platform: 'darwin', arch: 'arm64', env, home: '/Users/me' }),
  linux: hostOf({ platform: 'linux', arch: 'x64', env, home: '/home/me' }),
  windows: hostOf({ platform: 'win32', arch: 'x64', env, home: 'C:\\Users\\me' }),
};

export function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `line-tablet-test-${prefix}-`));
}

export function makePicture(width, height, bg = [255, 255, 255, 255]) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bg[0];
    data[i + 1] = bg[1];
    data[i + 2] = bg[2];
    data[i + 3] = bg[3] ?? 255;
  }
  return { width, height, data };
}

export function fillRect(picture, [x1, y1, x2, y2], [r, g, b, a = 255]) {
  for (let y = Math.max(0, y1); y < Math.min(picture.height, y2); y++) {
    for (let x = Math.max(0, x1); x < Math.min(picture.width, x2); x++) {
      const i = (y * picture.width + x) * 4;
      picture.data[i] = r;
      picture.data[i + 1] = g;
      picture.data[i + 2] = b;
      picture.data[i + 3] = a;
    }
  }
  return picture;
}

// Packs a raw RGBA picture into Android `screencap` output (12- or 16-byte header + pixels).
export function rawScreencap({ width, height, data }, headerBytes = 16) {
  const head = Buffer.alloc(headerBytes);
  head.writeUInt32LE(width, 0);
  head.writeUInt32LE(height, 4);
  head.writeUInt32LE(1, 8); // RGBA_8888
  return Buffer.concat([head, data]);
}

export function uiNode({ cls = 'android.widget.TextView', id = '', text = '', desc = '', state = [], bounds = [0, 0, 100, 40], center, children = [] } = {}) {
  const [x1, y1, x2, y2] = bounds;
  const [cx, cy] = center ?? [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)];
  return {
    class: cls,
    'resource-id': id,
    text,
    'content-desc': desc,
    state,
    bounds: `[${x1},${y1}][${x2},${y2}]`,
    center: `(${cx},${cy})`,
    children,
  };
}

export function lineWindow(content, packageName = LINE_PACKAGE) {
  return [{ package: packageName, content }];
}

export class FakeDevice {
  constructor(opts = {}) {
    this.calls = [];
    this.host = opts.host ?? HOSTS.mac;
    this.running = opts.running ?? false;
    this.booted = opts.booted ?? this.running;
    this.version = opts.version === undefined ? '16.1.0' : opts.version;
    this.online = opts.online ?? true;
    this.front = opts.front ?? `${LINE_PACKAGE}/.activity.LoginActivity`;
    this.windows = opts.windows ?? lineWindow([]);
    this.picture = opts.picture ?? makePicture(600, 600);
    this.scale = 1;
    this.onStart = opts.onStart ?? null;
    this.onStop = opts.onStop ?? null;
    this.onOpenLine = opts.onOpenLine ?? null;
    this.onTap = opts.onTap ?? null;
    this.onRenewWifi = opts.onRenewWifi ?? null;
  }

  log(name, arg) {
    this.calls.push(arg === undefined ? name : [name, arg]);
  }

  called(name) {
    return this.calls.filter((c) => c === name || (Array.isArray(c) && c[0] === name)).length;
  }

  taps() {
    return this.calls.filter((c) => Array.isArray(c) && c[0] === 'tap').map(([, pt]) => pt);
  }

  isRunning() {
    return this.running;
  }

  isBooted() {
    return this.running && this.booted;
  }

  check() {
    this.log('check');
  }

  start(options) {
    this.log('start', options);
    if (this.running) return false;
    this.running = true;
    this.onStart?.(this);
    return true;
  }

  stop() {
    this.log('stop');
    if (!this.running) return false;
    this.running = false;
    this.booted = false;
    this.onStop?.(this);
    return true;
  }

  lastWords() {
    return ['ERROR | made up'];
  }

  keepOn(options) {
    this.log('keepOn', options);
  }

  setScale(n) {
    this.log('setScale', n);
    this.scale = n;
  }

  layout() {
    this.log('layout');
    return typeof this.windows === 'function' ? this.windows(this) : this.windows;
  }

  capture() {
    this.log('capture');
    return typeof this.picture === 'function' ? this.picture(this) : this.picture;
  }

  screenshot() {
    this.log('screenshot');
    return Buffer.from(`PNG ${this.called('screenshot')}`);
  }

  tap(point) {
    this.log('tap', point);
    this.onTap?.(point, this);
  }

  lineVersion() {
    this.log('lineVersion');
    return this.version;
  }

  isOnline() {
    return this.online;
  }

  renewWifi() {
    this.log('renewWifi');
    this.onRenewWifi?.(this);
  }

  settlePermissions() {
    this.log('settlePermissions');
  }

  setClock() {
    this.log('setClock');
  }

  rotate(n) {
    this.log('rotate', n);
  }

  openLine() {
    this.log('openLine');
    this.onOpenLine?.(this);
  }

  openLink(url) {
    this.log('openLink', url);
  }

  leaveLine() {
    this.log('leaveLine');
  }

  endLine() {
    this.log('endLine');
  }

  frontActivity() {
    this.log('frontActivity');
    return this.front;
  }

  configure() {
    this.log('configure');
  }

  installApks(files) {
    this.log('installApks', files);
  }
}
