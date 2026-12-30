import { classifyWindows, dialogError } from '../chat.js';
import { LineError } from '../errors.js';
import { prepareLogDir } from '../logdir.js';
import { SendAttempt, argsHash, checkHalt, decide, keyState, readRecords, writeHalt } from '../sendlog.js';
import { Session } from '../session.js';
import { normalizeTitle } from '../text.js';
import { FRIEND_POPUP_TITLES } from '../ui-map.js';

// After these, every later send with the same log dir refuses until clear-halt.
export const HALT_ON = new Set([
  'CAPTCHA',
  'RATE_LIMIT',
  'UNEXPECTED_DIALOG',
  'SEND_UNCONFIRMED',
  'PICKER_STILL_OPEN',
  'SEND_DIALOG_STUCK',
  'CLIPBOARD_RESTORE_FAILED',
]);

// Helper errors that are raised before the helper posts anything: the step did not happen.
const NOT_POSTED = new Set(['NOT_FRONT', 'NOT_LINE', 'NOT_TARGET', 'NO_ELEMENT', 'NO_WINDOW', 'NOLINE', 'NOPERM', 'NOAUTOMATION', 'USAGE', 'PICKER_NOT_OPEN', 'PICKER_BUTTON']);

export function definitelyNotPosted(err) {
  return err instanceof LineError && (NOT_POSTED.has(err.code) || ['ACTIVE', 'LOCKED', 'DISPLAY_ASLEEP'].includes(err.code));
}

export function withSession(ctx, command, opts, fn) {
  const session = new Session(ctx, {
    command,
    minIdle: opts.minIdle ?? 60,
    wake: Boolean(opts.wake),
    stay: Boolean(opts.stay),
  }).begin();
  let result;
  try {
    result = fn(session);
  } finally {
    session.end();
  }
  return { ...result, frontRestored: session.frontRestored };
}

// Sends need a key and a log dir; a key that already sent returns { duplicate }.
export function prepareSend(ctx, opts, command, args, summary) {
  if (opts.dryRun) return { dryRun: true };
  if (!opts.key) throw new LineError('USAGE', `${command} needs --key: a unique key per message, so it is never sent twice`);
  const logDir = prepareLogDir(opts.logDir, { repoRoot: ctx.repoRoot, git: ctx.git });
  checkHalt(logDir);
  const hash = argsHash({ command, ...args });
  const state = keyState(readRecords(logDir), opts.key);
  if (decide(state, hash) === 'duplicate') {
    return {
      duplicate: { ok: true, status: 'duplicate', key: opts.key, sentAt: state.last?.at, message: 'already sent with this key; nothing done' },
    };
  }
  return {
    logDir,
    key: opts.key,
    attemptNo: state.attempts + 1,
    attempt: new SendAttempt(logDir, { key: opts.key, command, hash, target: args.target, summary, load: ctx.load }),
  };
}

// Run one attempt: log it, and on an error log failed/uncertain and halt when needed.
export function runAttempt(job, fn) {
  if (!job.attempt) return fn(null);
  job.attempt.start(job.attemptNo);
  try {
    return fn(job.attempt);
  } catch (e) {
    const status = job.attempt.fail(e);
    // After the step that sends, a bug's error (no LineError) also has to say so, and to halt.
    const error = e instanceof LineError || status !== 'uncertain' ? e : new LineError('SEND_UNCONFIRMED', `an error after the step that sends: ${e.message}`);
    if (error instanceof LineError) {
      error.details = { ...error.details, key: job.key, logged: status };
      if (HALT_ON.has(error.code) || status === 'uncertain') {
        writeHalt(job.logDir, { code: error.code, message: error.message, key: job.key });
      }
    }
    throw error;
  }
}

// After an irreversible step: did LINE open a window it should not have?
export function checkNoNewDialog(ctx, session) {
  const { dialogs, popup } = classifyWindows(ctx.ui.windows(), {
    friendTitles: FRIEND_POPUP_TITLES,
    before: session.windowsAtStart ?? [],
  });
  const popupIsNew = popup && !(session.windowsAtStart ?? []).some((w) => w.title === popup.title);
  const d = dialogs[0] ?? (popupIsNew ? popup : null);
  if (d) throw dialogError([d.title ?? '', ...ctx.ui.windowTexts(d.index).texts]);
}

export function requireExpectTitle(target, opts, command) {
  if (target.kind === 'url' && !normalizeTitle(opts.expectTitle)) {
    throw new LineError('USAGE', `${command} with --id or --link needs --expect-title, so nothing goes to the wrong chat`);
  }
}
