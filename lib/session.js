import { dialogError } from './chat.js';
import { LineError } from './errors.js';
import { decideGuard, look, onlyAsleep } from './guard.js';
import { acquireUiLock, readLease, writeLease } from './state.js';

// One command's hold on LINE: the UI lock, the guard, LINE in front, and a check before
// every click or key that the user has not come back. end() puts the previous app back in front.

export class Session {
  constructor(ctx, { command, minIdle = 60, wake = false, stay = false } = {}) {
    this.ctx = ctx;
    this.ui = ctx.ui;
    this.command = command;
    this.minIdle = minIdle;
    this.wake = wake;
    this.stay = stay;
    this.lock = null;
    this.front = null;
    this.frontRestored = null;
  }

  decide(probe) {
    return decideGuard(probe, { minIdle: this.minIdle, lease: readLease(this.ctx.stateDir) });
  }

  refuse(decision, prefix = '') {
    const p = decision.problems[0];
    return new LineError(p.code, `${prefix}${p.message}`, { problems: decision.problems });
  }

  // The Mac is free to take over: the probe that says so, or the refusal.
  free() {
    const decide = (p) => this.decide(p);
    let { probe, decision } = look(this.ctx, decide);
    if (this.wake && onlyAsleep(decision)) {
      this.ui.wakeDisplay();
      this.noteInput(this.ctx.now());
      this.ctx.sleep(1500);
      ({ probe, decision } = look(this.ctx, decide));
    }
    if (!decision.ok) throw this.refuse(decision);
    return probe;
  }

  begin() {
    this.lock = acquireUiLock({ dir: this.ctx.stateDir, command: this.command });
    try {
      this.free();
      this.ui.holdDisplay();
      // Before LINE comes to the front, because it can take minutes. The user may be back by then,
      // so look again; and the lock's time counts from here.
      this.ui.readyOcr();
      const probe = this.free();
      this.lock.refresh();
      this.front = probe.frontmost ?? null;
      this.screenRecording = Boolean(probe.screenRecording);
      this.ui.canOcr = this.screenRecording;
      this.ui.hooks = {
        beforeInput: () => this.checkpoint(),
        afterInput: (t) => this.noteInput(t),
      };
      this.ui.activateLine(probe.line.pid);

      // Never start on top of something LINE is already asking: a dialog or a file picker.
      const windows = this.ui.windows();
      const modal = windows.find((w) => w.modal);
      if (modal) throw dialogError([modal.title ?? '', ...this.ui.windowTexts(modal.index).texts]);
      if (windows.some((w) => w.sheets > 0)) {
        throw new LineError('PICKER_ALREADY_OPEN', 'a file picker or sheet is open in LINE');
      }
      this.windowsAtStart = windows;
      return this;
    } catch (e) {
      this.end();
      throw e;
    }
  }

  // Before every click or key: still unlocked, display on, and no input but ours. Whether LINE's
  // windows can be read is a question for the start: later, a step that finds no window says so.
  checkpoint() {
    const problems = this.decide(this.ui.probe()).problems.filter((p) => p.code !== 'AX_STUCK');
    if (problems.length) throw this.refuse({ problems }, 'stopped before the next click or key: ');
  }

  noteInput(at) {
    writeLease({ lastOwnInputAt: typeof at === 'number' ? at : this.ctx.now() }, this.ctx.stateDir);
  }

  end() {
    if (this.front && !this.stay) {
      try {
        this.frontRestored = this.ui.restoreFront(this.front);
      } catch {
        this.frontRestored = false;
      }
    }
    this.ui.hooks = { beforeInput() {}, afterInput() {} };
    this.lock?.release();
    this.lock = null;
  }
}
