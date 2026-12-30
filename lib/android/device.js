import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { LineError } from '../errors.js';
import { stateDir } from '../state.js';
import { waitUntil } from '../time.js';
import { hostOf } from './host.js';

// The virtual tablet: an Android emulator without a window, in which LINE's own Android app runs
// as a sub device of the account. Everything that calls adb, the emulator or Google's `android`
// tool is in this file, so that the rest can be tested with a fake.

export const AVD = 'line-tablet';
export const CONSOLE_PORT = 5580; // adb calls the tablet emulator-5580
export const LINE_PACKAGE = 'jp.naver.line.android';

// A start takes 20 s and a stop 10 s, but on a busy computer either has taken more than 3 minutes.
export const START_OR_STOP_MS = 480_000;

// How long a call to the tablet may take, where nothing else is said. Most take under a second. But on a Mac with
// 13 GB of its memory in swap, one picture of the screen took more than 20 s, and the work on that chat ended there.
const ANSWER_MS = 90_000;

// The tablet's screen in dp. 1280 x 800 is a tablet to LINE, and little to draw.
export const SCREEN = { width: 1280, height: 800, density: 160 };

// -no-snapshot: always a real boot (about 20 s), so LINE's data never goes back in time.
// -lowram: without it the emulator raises any smaller --memory to 2.5 GB for this Android version.
const FLAGS = ['-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-no-metrics', '-no-sim', '-lowram'];

// What start() keeps in the state folder: the emulator's pid, and what it says.
const PID = 'tablet.pid';
const LOG = 'tablet.log';

// The tablet's own watch: LINE goes to the background after 3 minutes in which no command gave a sign of life, and
// the tablet turns itself off after 10. It takes 1.5 to 3 GB of memory, and is ready again in under a minute.
const WATCH = '/data/local/tmp/line-tablet-watch';
const WATCH_STEPS = 'sleep 180; input keyevent HOME; sleep 420; svc power shutdown';
const SIGN_EVERY_MS = 60_000;

// The one folder on the tablet for files that go out. It holds one file at a time.
const OUTBOX = '/sdcard/Download/line-send';

// What LINE may do on the tablet: send notifications, and see the pictures and videos that this tool
// puts there. The tablet holds nothing else.
const ALLOWED = ['POST_NOTIFICATIONS', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'READ_MEDIA_VISUAL_USER_SELECTED'];

export class Device {
  constructor({ host = hostOf(), state = stateDir(), run = spawnSync, launch = spawn } = {}) {
    const program = (name) => path.join(host.sdk, `${name}${host.exe}`);
    this.host = host;
    this.state = state;
    this.run = (file, args, options) => run(file, args, { windowsHide: true, ...options });
    this.launch = launch;
    this.serial = `emulator-${CONSOLE_PORT}`;
    this.lastSign = 0;
    this.bin = {
      adb: program('platform-tools/adb'),
      emulator: program('emulator/emulator'),
      android: program('cmdline-tools/latest/bin/android'),
    };
  }

  call(tool, args, { timeoutMs = ANSWER_MS, binary = false, allowFail = false } = {}) {
    const r = this.run(this.bin[tool], args, {
      timeout: timeoutMs,
      maxBuffer: 128 * 1024 * 1024,
      encoding: binary ? 'buffer' : 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.error?.code === 'ENOENT') throw new LineError('TABLET_TOOLS_MISSING', `not found: ${this.bin[tool]}`);
    if (r.status === 0 || allowFail) return r.stdout ?? '';
    const command = `${tool} ${args.find((arg) => /^[a-z]/.test(arg) && arg !== this.serial)}`;
    if (r.error?.code === 'ETIMEDOUT') throw new LineError('TIMEOUT', `${command} did not answer in ${timeoutMs / 1000} s`);
    if (r.error) throw new LineError('TABLET_FAILED', `${command}: ${r.error.message}`);
    // Java says what went wrong first, and then at length where.
    throw new LineError('TABLET_FAILED', `${command} failed (exit ${r.status})`, { stderr: String(r.stderr ?? '').trim().slice(0, 400) });
  }

  adb(args, opts) {
    return this.call('adb', ['-s', this.serial, ...args], opts);
  }

  shell(command, opts) {
    return this.adb(['shell', command], opts).replace(/\r/g, '').trim();
  }

  // Google's tool, which looks at the screen and types. When the computer is busy it fails now and then, so it gets
  // three tries, except where it says how else to ask.
  android(args, { again = ['TABLET_FAILED'], ...opts }) {
    for (let tries = 1; ; tries++) {
      this.keepOn();
      try {
        return this.call('android', ['--no-metrics', ...args], opts);
      } catch (e) {
        if (tries === 3 || !again.includes(e.code) || e.details?.stderr?.includes('--no-idle')) throw e;
      }
    }
  }

  // Whether the emulator and the tablet are there. Each of the two is a step of the set-up.
  check() {
    const tablet = path.join(this.host.avdHome, `${AVD}.ini`);
    if (!fs.existsSync(this.bin.emulator)) throw new LineError('TABLET_TOOLS_MISSING', `not found: ${this.bin.emulator}`);
    if (!fs.existsSync(tablet)) throw new LineError('TABLET_MISSING', `not found: ${tablet}`);
  }

  // --- power ---

  // What start() has kept of the last start: the emulator's pid, and all that it has said since. Empty without one.
  kept(name) {
    try {
      return fs.readFileSync(path.join(this.state, name), 'utf8');
    } catch {
      return '';
    }
  }

  // adb lists a tablet that has just gone off as "offline" for a while, and does not know one that
  // has just been started.
  isRunning() {
    return this.hasProcess() || this.call('adb', ['devices']).includes(`${this.serial}\tdevice`);
  }

  hasProcess() {
    const pid = this.kept(PID);
    if (!pid) return false;
    // By its name: after a restart of the computer, another program may have that pid.
    const { stdout } = this.run(...this.host.nameOf(pid), { encoding: 'utf8' });
    return /(\/|^")(emulator|qemu-system-[\w-]+)(\.exe".*)?$/.test(String(stdout).trim());
  }

  // What the emulator has said last, for whoever wonders why it ended. On Windows it says it in colours.
  lastWords() {
    return stripVTControlCharacters(this.kept(LOG)).trim().split(/\r?\n/).slice(-12);
  }

  // Ready for use. The second of these is set from the moment on when it is told to go off.
  isBooted() {
    return this.isRunning() && this.shell('getprop sys.boot_completed; getprop sys.shutdown.requested', { allowFail: true }) === '1';
  }

  // Gives the tablet a sign of life, which starts its watch anew. The watch runs in the tablet, so nothing outside
  // has to wait for it, and a command that is killed leaves nothing behind: not even its chat, where new messages
  // would count as read as long as it is open in front. Never an error: what the command does matters more, and the
  // next look tries again.
  keepOn({ now = false } = {}) {
    const time = Date.now();
    if (!now && time - this.lastSign < SIGN_EVERY_MS) return;
    // By its name: after a restart of the tablet, another program may have that pid.
    const endLast = `pid=$(cat ${WATCH}) && tr '\\0' ' ' < /proc/$pid/cmdline | grep -q ${WATCH} && kill -- -$pid`;
    const startNew = `setsid sh -c '${WATCH_STEPS}' ${WATCH} > /dev/null 2>&1 < /dev/null & echo $! > ${WATCH}`;
    try {
      this.shell(`${endLast}; ${startNew}`);
      this.lastSign = time;
    } catch {
      // see above
    }
  }

  // Starts the tablet and returns at once; isBooted() says when it is ready. It runs at a normal priority: at a low
  // one, the other programs on a busy Mac left it so little that a start took 7 minutes, or never ended.
  start() {
    if (this.isRunning()) return false;
    this.check();
    fs.mkdirSync(this.state, { recursive: true, mode: 0o700 });
    const log = fs.openSync(path.join(this.state, LOG), 'w', 0o600);
    const { avdHome, gpu, ram, sdk } = this.host;
    const child = this.launch(this.bin.emulator, ['-avd', AVD, '-port', String(CONSOLE_PORT), ...FLAGS, '-memory', String(ram), '-gpu', gpu], {
      // Other settings of Android's tools could lead it to another folder than this one.
      env: { ...process.env, ANDROID_HOME: sdk, ANDROID_AVD_HOME: avdHome },
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    });
    fs.closeSync(log);
    child.unref();
    fs.writeFileSync(path.join(this.state, PID), String(child.pid), { mode: 0o600 });
    return true;
  }

  // Shuts Android down in order, so that LINE's data is written out, and waits until the tablet is off. One that has
  // just been started does not take it yet, so it is told until it says so. It need not be ready: on a very busy
  // computer a start can hang for good. One that hangs so early that Android does not hear this is ended from outside,
  // which costs LINE nothing, because it has not run yet. (`reboot -p` is quicker, but does not tell the apps.)
  stop({ timeoutMs = START_OR_STOP_MS } = {}) {
    if (!this.isRunning()) return false;
    const isOff = () => {
      if (!this.shell('getprop sys.shutdown.requested', { allowFail: true })) {
        this.adb(['shell', 'svc', 'power', 'shutdown'], { allowFail: true, timeoutMs: 60_000 });
      }
      return !this.isRunning();
    };
    if (waitUntil(isOff, { timeoutMs })) return true;
    if (this.hasProcess() && this.kept(LOG) && !this.kept(LOG).includes('Boot completed')) {
      this.run(...this.host.end(this.kept(PID)));
      if (waitUntil(() => !this.isRunning(), { timeoutMs: 20_000 })) return true;
    }
    throw new LineError('TIMEOUT', `the tablet did not turn off in ${timeoutMs / 1000} s`);
  }

  // --- screen ---

  // Draws the same layout n times finer; 1 is the normal size.
  setScale(n) {
    const { width, height, density } = SCREEN;
    this.shell(n === 1 ? 'wm size reset; wm density reset' : `wm size ${width * n}x${height * n}; wm density ${density * n}`);
  }

  // What is on the screen, once it has come to rest. A screen that never does, such as one with a turning
  // wheel, is read as it is.
  layout() {
    const read = (...options) => this.android(['layout', ...options, `--device=${this.serial}`], { timeoutMs: 40_000 });
    let out;
    try {
      out = read();
    } catch (e) {
      if (!e.details?.stderr?.includes('--no-idle')) throw e;
      out = read('--no-idle');
    }
    const start = out.search(/^\[/m); // the first call also says that it installs its server
    try {
      return JSON.parse(start < 0 ? '' : out.slice(start));
    } catch {
      throw new LineError('TABLET_FAILED', 'the layout tool returned no whole layout', { out: out.trim().slice(-400) });
    }
  }

  // The screen as a PNG file. The tablet makes it, because a whole screen of pixels takes many
  // seconds to come over when the computer is busy.
  screenshot() {
    const file = this.adb(['exec-out', 'screencap', '-p'], { binary: true });
    if (file.toString('latin1', 1, 4) !== 'PNG') throw new LineError('TABLET_FAILED', 'the tablet gave no picture of its screen');
    return file;
  }

  // The screen's pixels, to read a colour: { width, height, data } with four bytes (RGBA) a pixel.
  capture() {
    const raw = this.adb(['exec-out', 'screencap'], { binary: true });
    const [width, height] = raw.length > 8 ? [raw.readUInt32LE(0), raw.readUInt32LE(4)] : [0, 0];
    const header = raw.length - width * height * 4; // 12 bytes, or 16 since Android 9
    if (!width || !height || ![12, 16].includes(header)) throw new LineError('TABLET_FAILED', 'the tablet gave no whole picture of its screen');
    return { width, height, data: raw.subarray(header) };
  }

  // How the tablet is held: 1 is upright, 0 on its side, as it starts.
  rotate(n) {
    this.shell(`cmd window user-rotation lock ${n}`);
  }

  tap([x, y]) {
    this.shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }

  // Moves what is under the point down by `dy` pixels (up, if negative), and lets go without a swing.
  // `input swipe` goes a different way each time; small first steps make this one the same to a few pixels.
  drag([x, y], dy) {
    const steps = [12, 24, 36].map((n) => n * Math.sign(dy));
    const rest = dy - steps.at(-1);
    for (let n = 1; n <= 6; n++) steps.push(steps[2] + Math.round((rest * n) / 6));
    const moves = steps.map((step) => `input motionevent MOVE ${x} ${y + step}`);
    this.shell([`input motionevent DOWN ${x} ${y}`, ...moves, 'sleep 0.1', `input motionevent UP ${x} ${y + dy}`].join('; '));
  }

  // Puts `text` into the field with this resource name, in place of what it held: so it does no harm to do it again.
  type(field, text) {
    const args = ['input', 'text', `--device=${this.serial}`, '--idle-interval=0', '--', text, `id=/:id\\/${field}$/`];
    this.android(args, { timeoutMs: 60_000, again: ['TABLET_FAILED', 'TIMEOUT'] });
  }

  // The tablet's own date and time, such as "2026-12-27 21:49": LINE's "Today" and its times go by it.
  clock() {
    return this.shell("date '+%F %H:%M'");
  }

  // Sets it by the computer's. Android compares its clock with the internet's only every 18 hours, and a computer
  // that has slept may have left it behind.
  setClock(ms = Date.now()) {
    this.shell(`cmd alarm set-time ${ms}`);
  }

  // Whether the tablet has the internet. Without it LINE shows only what came before, and keeps what it is
  // told to send, to send it later.
  isOnline() {
    return this.shell('nc -w 5 line.me 443 < /dev/null && echo yes', { allowFail: true }) === 'yes';
  }

  // Turns the tablet's Wi-Fi off and on. In some starts Android loses its way to IPv4: when the Wi-Fi confirms the
  // tablet's address, that goes away for a moment, with the route that hangs on it. Android does not mend this,
  // because it finds the internet over IPv6, which line.me does not have.
  renewWifi() {
    this.shell('svc wifi disable && svc wifi enable', { allowFail: true });
  }

  // --- files that go out ---

  // Makes `file` the only one in the outbox, under `name`, and in the tablet's list of pictures and
  // videos, which is where LINE's gallery looks.
  putFile(file, name) {
    this.keepOn({ now: true }); // a long upload gives none
    this.clearFiles();
    this.adb(['push', file, `${OUTBOX}/${name}`], { timeoutMs: 600_000 });
    this.listMedia();
  }

  clearFiles() {
    this.shell(`rm -rf ${OUTBOX} && mkdir -p ${OUTBOX}`);
    this.listMedia();
  }

  listMedia() {
    this.shell('content call --uri content://media --method scan_volume --arg external_primary', { timeoutMs: 60_000 });
  }

  // --- LINE ---

  lineVersion() {
    return this.shell(`dumpsys package ${LINE_PACKAGE}`, { allowFail: true }).match(/versionName=(\S+)/)?.[1] ?? null;
  }

  configure() {
    this.shell(
      'settings put global window_animation_scale 0 && ' +
        'settings put global transition_animation_scale 0 && ' +
        'settings put global animator_duration_scale 0 && ' +
        'settings put global heads_up_notifications_enabled 0 && ' + // a tap on such a banner would open its chat
        'settings put secure long_press_timeout 600000 && ' + // on a busy computer a drag can begin slowly, and LINE opened a chat's menu ("Hide")
        'svc bluetooth disable', // it crashes when the computer is busy, and Android then says so in front of LINE
    );
  }

  installApks(files) {
    this.adb(['install-multiple', '-r', ...files], { timeoutMs: 600_000 }); // on a slow computer it has taken more than 5 minutes
  }

  // Answers Android's permission questions before LINE asks them, so that no prompt ever covers it.
  // Whatever is not in ALLOWED (contacts, camera, microphone, location, calls) is refused for good.
  settlePermissions() {
    const dump = this.shell(`dumpsys package ${LINE_PACKAGE}`);
    const at = dump.indexOf('runtime permissions:');
    if (at < 0) return;
    const asked = dump.slice(at).matchAll(/^\s+android\.permission\.(\w+): granted=/gm);
    const commands = [...asked].map(([, name]) =>
      ALLOWED.includes(name)
        ? `pm grant ${LINE_PACKAGE} android.permission.${name}`
        : `pm set-permission-flags ${LINE_PACKAGE} android.permission.${name} user-fixed`,
    );
    if (commands.length) this.shell(commands.join(' && '));
  }

  // Brings LINE to the front as a tap on its icon would, without starting it a second time.
  openLine() {
    const intent = '-a android.intent.action.MAIN -c android.intent.category.LAUNCHER';
    const entry = `$(cmd package resolve-activity --brief ${intent} ${LINE_PACKAGE} | tail -1)`;
    const out = this.shell(`am start ${intent} -f 0x10200000 -n ${entry} 2>&1`, { allowFail: true });
    if (/^Error/m.test(out)) throw new LineError('TABLET_FAILED', 'Android could not open LINE', { out: out.slice(-400) });
  }

  // Opens one of LINE's own links (line://…) and closes whatever LINE showed before.
  openLink(url) {
    const out = this.shell(`am start -a android.intent.action.VIEW -d '${url}' -f 0x10008000 -p ${LINE_PACKAGE} 2>&1`, { allowFail: true });
    if (/^Error/m.test(out)) throw new LineError('TABLET_FAILED', 'Android could not open a link in LINE', { out: out.slice(-400) });
  }

  // Puts LINE in the background: a chat that is open in front has its new messages marked as read.
  leaveLine() {
    this.shell('input keyevent HOME');
  }

  // Ends LINE when it hangs. Never while something is being sent.
  endLine() {
    this.shell(`am force-stop ${LINE_PACKAGE}`);
  }

  // The activity in front, such as "jp.naver.line.android/.activity.main.MainActivity".
  frontActivity() {
    return this.shell('dumpsys activity activities').match(/topResumedActivity=ActivityRecord\{\S+ \S+ (\S+)/)?.[1] ?? null;
  }
}
