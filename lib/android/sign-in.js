import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LineError } from '../errors.js';
import { waitUntil } from '../time.js';
import { LINE_PACKAGE, SCREEN } from './device.js';
import { byId, byText, elements } from './layout.js';

// Signs LINE in on the tablet as a SUB device. The user's one step is to scan a code with LINE on
// the phone; everything else here is ours. step() looks at the tablet once and does at most one
// thing. The page (sign-in-page.js) calls it while somebody is looking, and shows `view`.
//
// It never signs in as the main device (that would move the account off the phone), never types
// a phone number, an email or a password, and never creates an account.

export const SCALE = 3; // a finer screen while the code shows: at the normal size a phone can hardly read it
const CODE_SIDE = 170; // LINE's square for the code, and the space between it and the countdown
const CODE_GAP = 2;
const SETTLED = 20; // seconds left of the 30 that a code lives
export const MAX_CODES = 40; // LINE replaces a code every 30 s; stop asking for new ones after this many
export const MAX_OPENS = 8; // looks at which LINE is not there, or still empty, before the page shows what is there instead
export const MAX_OFFLINE = 20; // looks without the internet, about one a second, before the tablet's Wi-Fi is turned off and on

// LINE's own screens, which it shows only when it is signed in: its tabs, and what stands beside them
// where a chat would be. And those it shows when it is not.
const MAIN = /\/\.(activity\.main|largescreen)\./;
export const LOGIN = /\.(registration|secondarydevicelogin)\./;

const T = {
  choose: 'Use this as your main device?',
  main: 'Main device',
  sub: 'Sub device',
  ok: 'OK',
  code: 'Log in with QR code',
  again: 'Regenerate',
  countdown: /^\d\d:\d\d$/,
  expired: /^The QR code has expired/, // a box over the code, when it has been old for a while
  offline: /^A network error occurred/, // another one, when LINE has lost the internet
};

// "Main device" and "Sub device" look the same to accessibility, so the choice is read from the
// screen: the chosen row is LINE green.
export function chosenDevice({ width, data }, list) {
  const row = (label) => {
    const at = byText(list, label);
    if (!at) return null;
    const [r, g, b] = data.subarray((Math.round(at.center[1]) * width + Math.round(width * 0.7)) * 4);
    if (g > 150 && r < 120 && b < 140) return 'chosen';
    return Math.min(r, g, b) > 240 ? 'not chosen' : 'unclear';
  };
  if (row(T.sub) === 'chosen' && row(T.main) === 'not chosen') return 'sub';
  if (row(T.main) === 'chosen') return 'main';
  return null;
}

export class SignIn {
  constructor(device, { logDir = null } = {}) {
    this.device = device;
    this.logDir = logDir;
    this.codes = 0;
    this.opens = 0;
    this.offline = 0;
    this.ready = false; // the tablet is online, and set up since it was last turned on
    this.view = { step: 'starting' };
    this.seen = new Set();
  }

  show(step, more = {}) {
    this.view = { step, ...more };
    return this.view;
  }

  // Whether LINE is signed in already, if the tablet is on: then nobody has to open the page.
  isDone({ now, sleep } = {}) {
    const { device } = this;
    if (!device.isBooted()) return false;
    device.openLink('line://nv/chat');
    const shown = waitUntil(() => [MAIN, LOGIN].find((screen) => screen.test(device.frontActivity() ?? '')), { timeoutMs: 30_000, now, sleep });
    device.leaveLine();
    return shown === MAIN;
  }

  step() {
    const { device } = this;
    if (!device.isBooted()) {
      this.ready = false;
      device.start();
      return this.show('starting');
    }
    device.keepOn(); // on a slow computer LINE can take minutes to show anything
    if (!this.ready) {
      if (!device.lineVersion()) throw new LineError('TABLET_NO_LINE', 'LINE is not installed on the tablet');
      if (!device.isOnline()) {
        this.offline += 1;
        if (this.offline === MAX_OFFLINE) device.renewWifi();
        throw new LineError('TABLET_OFFLINE', 'the tablet has no internet'); // the page asks again for a while
      }
      this.offline = 0;
      device.settlePermissions();
      device.rotate(0); // the commands hold the tablet upright
      device.setScale(SCALE);
      device.openLine();
      this.ready = true;
      return this.show('starting');
    }

    const front = device.frontActivity() ?? '';
    if (MAIN.test(front)) return this.finish();
    const open = front.startsWith(`${LINE_PACKAGE}/`);
    const list = open ? elements(device.layout(), LINE_PACKAGE) : [];
    if (!list.length) {
      this.opens += 1;
      if (!open && (this.opens <= MAX_OPENS || this.opens % MAX_OPENS === 0)) device.openLine();
      return this.opens <= MAX_OPENS ? this.show('starting') : this.look([]);
    }
    this.opens = 0;
    this.keep(front, list);

    const welcome = byId(list, 'login');
    if (welcome) {
      device.tap(welcome.center);
      return this.show('starting');
    }

    if (byText(list, T.choose)) {
      const chosen = chosenDevice(device.capture(), list);
      const button = byText(list, chosen === 'sub' ? T.ok : T.sub);
      if (button) device.tap(button.center);
      return this.show('starting');
    }

    // After this one, LINE gets no code any more, also once the internet is back, until it is started anew.
    if (byText(list, T.offline)) {
      device.endLine();
      this.ready = false; // so that the next step waits for the internet
      return this.show('new-code');
    }

    if (byText(list, T.expired)) {
      const ok = byText(list, T.ok);
      if (ok) device.tap(ok.center);
      return this.show('new-code');
    }

    if (byText(list, T.code)) {
      const left = byText(list, T.countdown);
      if (!left || left.text === '00:00') {
        if (this.codes >= MAX_CODES) return this.show('paused');
        const again = byText(list, T.again);
        if (again) {
          this.codes += 1;
          device.tap(again.center);
        }
        return this.show('new-code');
      }
      const [mins, secs] = left.text.split(':').map(Number);
      return this.code(mins * 60 + secs, left);
    }

    return this.look(list);
  }

  // LINE may still be loading the code when its countdown starts, so the picture is taken again until
  // SETTLED. After that it stays until the code changes: when the computer is busy, each one takes seconds.
  code(secondsLeft, countdown) {
    const { view } = this;
    const keep = view.step === 'code' && view.secondsLeft < SETTLED && secondsLeft <= view.secondsLeft;
    return this.show('code', { secondsLeft, area: codeArea(countdown), picture: keep ? view.picture : this.device.screenshot() });
  }

  // Whatever else is on the screen after the scan, such as a number to type on the phone: shown as it is.
  look(list) {
    return this.show('look', { texts: list.map((e) => e.text).filter(Boolean), picture: this.device.screenshot() });
  }

  // Whether LINE is signed in, without a tap on the tablet: for the minutes after somebody
  // scanned the code and closed the page at once. The code of that time is forgotten, so a page that is
  // opened again never shows an old one.
  peek() {
    this.show('starting');
    if (!this.ready || !this.device.isBooted()) return null;
    this.device.keepOn(); // or it would put LINE in the background, where nobody sees that it is signed in
    return MAIN.test(this.device.frontActivity() ?? '') ? this.finish() : null;
  }

  finish() {
    this.device.setScale(1);
    return this.show('signed-in');
  }

  // Asks LINE for new codes again after a pause.
  resume() {
    this.codes = 0;
  }

  // Nobody is looking any more: turn the tablet off. The next step() starts it again.
  rest() {
    this.device.stop();
  }

  // The structure of each new screen, for whoever maintains this file. The log dir is private.
  keep(front, list) {
    if (!this.logDir) return;
    const shape = list.map((e) => `${e.cls} ${e.id}`).join('|');
    const name = createHash('sha256').update(front + shape).digest('hex').slice(0, 12);
    if (this.seen.has(name)) return;
    this.seen.add(name);
    fs.writeFileSync(path.join(this.logDir, `screen-${name}.json`), JSON.stringify({ front, list }, null, 1), { mode: 0o600 });
  }
}

// The square above the countdown, in which LINE draws the code. The page shows only that.
export function codeArea({ center: [x], bounds: [, countdownTop] }) {
  const side = CODE_SIDE * SCALE;
  return { left: Math.round(x - side / 2), top: countdownTop - CODE_GAP * SCALE - side, side, width: SCREEN.width * SCALE, height: SCREEN.height * SCALE };
}
