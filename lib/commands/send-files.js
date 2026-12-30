import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { classifyWindows, dialogError, openChat, pressWindowButton } from '../chat.js';
import { NOTHING_DROPPED, dropPoints } from '../drop.js';
import { LineError } from '../errors.js';
import { requireVerified } from '../experimental.js';
import { minutesAround, sentBubbles, uploadPercent } from '../file-bubble.js';
import { centre } from '../geometry.js';
import { WAITABLE } from '../guard.js';
import { prepareLogDir, stampedName } from '../logdir.js';
import { HANDS_OFF, cancelPanel, cancellingPanel, readWhere, sameSet, selectRows, settledPanelState } from '../panel.js';
import { Staging, openStagingFolder, stageInPicker } from '../panel-folder.js';
import { keepPanelDump } from '../save-chat.js';
import { closePoint, describeDialog, readDropScreen, sendDialogShown } from '../send-dialog.js';
import { parseTarget, targetLabel } from '../targets.js';
import { waitUntil } from '../time.js';
import { DIALOG_CLICK_ROLES, DROP, FRIEND_POPUP_TITLES, TEXT } from '../ui-map.js';
import { videoSeconds } from '../video-length.js';
import { definitelyNotPosted, prepareSend, requireExpectTitle, runAttempt, withSession } from './common.js';

// The files to send, checked before LINE is touched: each one a non-empty file this process can
// read, with its real path, size, SHA-256 (the send key covers the content) and, for a video, its
// length in seconds (LINE shows that instead of the name). They may sit in any folder. A name the
// picker would hide (a leading dot) is refused, and so are two files with one name (neither the
// picker nor the chat's file bubbles could tell them apart).
export function loadFiles(paths) {
  if (!paths?.length) throw new LineError('USAGE', 'send-files needs at least one --file');
  const files = paths.map((p) => {
    const abs = path.resolve(p);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      throw new LineError('FILE_MISSING', `no such file: ${abs}`);
    }
    if (!st.isFile() || st.size === 0) throw new LineError('FILE_MISSING', `not a non-empty file: ${abs}`);
    const real = fs.realpathSync(abs);
    const sha256 = createHash('sha256').update(fs.readFileSync(real)).digest('hex');
    return { path: real, name: path.basename(real), size: st.size, sha256, seconds: videoSeconds(real) };
  });
  if (new Set(files.map((f) => f.name)).size !== files.length) throw new LineError('USAGE', 'two files have the same name');
  const hidden = files.find((f) => f.name.startsWith('.'));
  if (hidden) throw new LineError('USAGE', `the picker does not show a file whose name starts with a dot: ${hidden.name}`);
  return { files };
}

// After Open, LINE reads the files while it uploads them: they stay 2 s more, and a second
// per MB for big files (at most 20 s), before the staging folder is deleted.
export function uploadGraceMs(files) {
  const mb = files.reduce((n, f) => n + f.size, 0) / 1_000_000;
  return Math.min(20_000, 2000 + Math.floor(mb) * 1000);
}

// A window LINE opened after the send started (a question or an error), or null.
function newWindow(ctx, session) {
  const before = session.windowsAtStart ?? [];
  const { dialogs, popup } = classifyWindows(ctx.ui.windows(), { friendTitles: FRIEND_POPUP_TITLES, before });
  const popupIsNew = popup && !before.some((w) => w.title === popup.title);
  return dialogs[0] ?? (popupIsNew ? popup : null);
}

// What LINE says after Open about files it will not send as they are (lib/ui-map.js TEXT). Its
// offer to zip a format it does not take is declined: the recipient would get a zip, not the
// file under its own name. A refusal (too large, in use, a limit) is closed once its words are
// kept. Any other new modal window stops as unexpected and stays on screen. A new window that is
// not modal (a tooltip, say) stops nothing: its words are returned, and the bubble decides.
function checkFileDialog(ctx, session) {
  const d = newWindow(ctx, session);
  if (!d) return null;
  const seen = ctx.ui.windowTexts(d.index);
  const texts = [d.title ?? '', ...seen.texts, ...seen.buttons].filter(Boolean);
  const words = texts.join('\n');
  if (TEXT.fileOffer.test(words)) {
    const declined = pressWindowButton(ctx, d, TEXT.declineButton);
    throw new LineError('FILE_UNSUPPORTED', 'LINE does not send this file type as it is and offered to zip it; the offer was declined', { texts, declined });
  }
  if (TEXT.fileRefused.test(words)) {
    let closed = false;
    try {
      closed = ctx.ui.dismissDialog(d.index);
    } catch {
      // the error below says what LINE said
    }
    throw new LineError('FILE_REJECTED', 'LINE refused the file', { texts, closed });
  }
  if (d.modal) throw dialogError(texts);
  return texts;
}

// A picture of the chat pane in the log dir when a send cannot be confirmed (for whoever looks
// at it with the user). Null without a log dir, or when it cannot be taken.
function keepChatPicture(ctx, logDir) {
  const pane = ctx.ui.chatPaneFrame?.();
  if (!logDir || !pane) return null;
  try {
    return ctx.ui.screenshot(pane, path.join(logDir, stampedName('send-unconfirmed', 'png')));
  } catch {
    return null;
  }
}

// Stops that only pause the wait for the bubbles: the user back at the Mac, say. The wait clicks and
// types nothing, and LINE goes on uploading behind another app.
const PAUSES = new Set([...WAITABLE, 'NOT_FRONT']);
// How long that wait may last: with no bubble and no upload to see, with an upload that stays at
// one percentage (LINE has taken up a broken connection again after 50 s), and in all.
const WAIT = { quietMs: 20_000, stuckMs: 300_000, maxMs: 1_800_000 };

// After Open or Send: LINE shows a bubble per file at the bottom of the chat (read by OCR, against
// the chat as it was before): the file's name, a video with its length, or pictures with the time
// beside them. A video's bubble counts once it is uploaded, so whatever is sent next comes after it;
// the wait goes on while the upload does (WAIT). Whatever LINE asks or says about the files is
// handled first. Returns { bubble: names, videos and pictures: the names LINE shows as such, ms }.
// No bubble for every file by then is SEND_UNCONFIRMED, with a picture of the chat in the log dir,
// or the stop that kept the chat from being read.
export function confirmFileBubbles(ctx, session, { before, files, logDir = null }) {
  const { ui } = ctx;
  const start = ctx.now();
  let last = { seen: [], missing: files.map((f) => f.name) };
  let other = null;
  let percent = null; // how far the upload was when last read
  let shows = null; // what the last look found: a percentage, 'nothing' or 'paused', and since when
  let since = start;
  let paused = null;
  for (;;) {
    session.lock.refresh();
    let found;
    try {
      other = checkFileDialog(ctx, session) ?? other;
      const area = ui.messageArea();
      paused = null;
      last = sentBubbles(before.lines, area.lines, area.frame, files, { sentAt: minutesAround(start, ctx.now()) });
      if (!last.missing.length) return { bubble: last.seen, videos: last.videos, pictures: last.pictures, ms: Math.round((ctx.now() - start) * 1000) };
      found = uploadPercent(before.lines, area.lines, area.frame) ?? 'nothing';
      if (found !== 'nothing') percent = found;
    } catch (e) {
      if (!(e instanceof LineError) || !PAUSES.has(e.code)) throw e;
      paused = e;
      found = 'paused';
    }
    const now = ctx.now();
    if (found !== shows) [shows, since] = [found, now];
    const limit = { nothing: WAIT.quietMs, paused: WAIT.maxMs }[found] ?? WAIT.stuckMs;
    if ((now - since) * 1000 >= limit || (now - start) * 1000 >= WAIT.maxMs) break;
    ctx.sleep(1500);
  }
  const details = { seen: last.seen, missing: last.missing, ...(percent === null ? {} : { uploaded: `${percent}%` }), ...(other ? { otherWindow: other } : {}) };
  if (paused) {
    paused.details = { ...(paused.details ?? {}), ...details, afterSend: true };
    throw paused;
  }
  const picture = keepChatPicture(ctx, logDir);
  throw new LineError('SEND_UNCONFIRMED', 'LINE took the files, but the chat shows no new bubble for each of them', { ...details, ...(picture ? { picture } : {}) });
}

// Delete the staging folder: { folder, removed } (and `left` when something could not go);
// { folder: null } when none was made.
function tidy(staging) {
  const folders = staging.sets.map((s) => s.name);
  if (!folders.length) return { folder: null };
  const r = staging.remove();
  return { ...(folders.length === 1 ? { folder: folders[0] } : { folders }), removed: r.left.length === 0, ...(r.left.length ? { left: r.left } : {}) };
}

// The ways send-files attaches the files: dragged onto the chat (the default), or through
// LINE's file picker (the old way, kept as --via picker).
export const VIAS = ['drop', 'picker'];

// Send files to one chat. The send key covers the chat and the files, not the way: files sent
// one way are a duplicate the other way. The picker stays experimental until it has worked in
// the real LINE.
export function sendFilesCommand(ctx, opts) {
  const target = parseTarget(opts);
  requireExpectTitle(target, opts, 'send-files');
  const via = opts.via ?? 'drop';
  if (!VIAS.includes(via)) throw new LineError('USAGE', '--via must be drop (the default) or picker');
  const { files } = loadFiles(opts.file);
  if (via === 'picker') requireVerified(opts, 'sendFilesPicker');
  const names = files.map((f) => f.name);
  const fileArgs = files.map(({ name, size, sha256 }) => ({ name, size, sha256 }));
  const job = prepareSend(ctx, opts, 'send-files', { target: targetLabel(target), files: fileArgs }, { files: fileArgs, via });
  if (job.duplicate) return job.duplicate;
  // Pictures and panel descriptions go to the log dir when a step fails (a dry run without a log
  // dir keeps none).
  const logDir = job.logDir ?? (opts.logDir ? prepareLogDir(opts.logDir, { repoRoot: ctx.repoRoot, git: ctx.git }) : null);
  const send = via === 'picker' ? sendByPicker : sendByDrop;
  return withSession(ctx, 'send-files', opts, (session) => runAttempt(job, (attempt) => send(ctx, session, attempt, { target, opts, files, names, job, logDir })));
}

// ---- --via picker: LINE's file picker

// Send files through LINE's file picker without steering it: stage the files under their own
// names in a new folder inside the folder the picker shows, find that folder's row, open it with
// a double click, select exactly the staged files, check the selection, press Open, and check
// the chat shows a file bubble with each name. Any failure before Open cancels the picker; a
// picker still open after Open is cancelled too, and the send is recorded as uncertain. The
// staging folder is deleted at the end, whatever happened (`staged` says so).
function sendByPicker(ctx, session, attempt, { target, opts, files, names, job, logDir }) {
  const { ui } = ctx;
  const near = [...new Set(files.map((f) => path.dirname(f.path)))];
  const chat = openChat(ctx, target, { expectTitle: opts.expectTitle, titleMatch: opts.titleMatch });
  if (ui.panelOpen()) throw new LineError('PICKER_ALREADY_OPEN', 'a file picker is already open in LINE');
  // The chat as it looks now: the file bubbles must be new.
  const before = attempt ? ui.messageArea() : null;

  const staging = new Staging({ token: ctx.stagingToken });
  let out;
  try {
    let placed;
    cancellingPanel(
      ctx,
      () => {
        ui.openAttachPicker();
        const state = settledPanelState(ctx);
        if (state.view !== 'list') throw new LineError('PICKER_VIEW', 'the file picker is not in list view');
        placed = stageInPicker(ctx, readWhere(ctx), files, staging, { near, likely: ctx.likelyDirs, home: ctx.home });
        const inside = openStagingFolder(ctx, placed);
        const picked = selectRows(ctx, inside.names, { at: inside.at }).selected;
        if (picked.length !== inside.names.length || !sameSet(picked, inside.names)) {
          throw new LineError('PICKER_SELECTION_MISMATCH', 'the picker selected other files than the staged ones', { picked: picked.length, wanted: inside.names.length });
        }
      },
      { describeTo: () => keepPanelDump(ctx, logDir) },
    );
    const picker = { folder: placed.folder, via: placed.via, lookup: placed.lookup };

    if (!attempt) {
      const panel = cancelPanel(ctx);
      out = { ok: true, status: 'dry-run', chat, files: names, via: 'picker', picker, panel };
    } else {
      session.checkpoint();
      attempt.commit('open');
      try {
        ui.panelPress('default');
      } catch (e) {
        if (definitelyNotPosted(e)) attempt.rollback();
        // Cancel acts only on a picker still open: one that took Open is gone already.
        const panel = cancelPanel(ctx);
        if (e instanceof LineError) e.details = { ...(e.details ?? {}), panel };
        throw e;
      }

      const closed = waitUntil(() => !ui.panelOpen(), { timeoutMs: 10_000, intervalMs: 400, sleep: ctx.sleep, now: ctx.now });
      if (!closed) {
        const panel = cancelPanel(ctx);
        throw new LineError('PICKER_STILL_OPEN', 'the file picker stayed open after Open', { panel });
      }
      const confirmed = confirmFileBubbles(ctx, session, { before, files, logDir: job.logDir });
      attempt.sent({ chat: chat.title, files: names, bubble: confirmed.bubble });
      out = { ok: true, status: 'sent', key: job.key, chat, files: names, via: 'picker', picker, confirmed };
    }
  } catch (e) {
    // After Open, LINE may still be reading the files.
    if (attempt?.committed) ctx.sleep(uploadGraceMs(files));
    const staged = tidy(staging);
    if (e instanceof LineError) e.details = { ...(e.details ?? {}), staged };
    throw e;
  }
  if (attempt) ctx.sleep(uploadGraceMs(files));
  return { ...out, staged: tidy(staging) };
}

// ---- --via drop (the default): the files dragged onto the chat

// A picture of LINE's window in the log dir when a dialog after the drop is not sent (for
// calibrating lib/ui-map.js SEND_DIALOG with the user). Null without a log dir.
function keepWindowPicture(ctx, logDir) {
  if (!logDir) return null;
  try {
    return ctx.ui.windowShot(path.join(logDir, stampedName('send-dialog', 'png')));
  } catch {
    return null;
  }
}

// Drag the files onto the chat. Returns { from, to, operation, accepted, ms } and, when the
// helper's drag went wrong, `error`: then the screen decides whether LINE took the drop anyway.
// The user coming back, the Mac locking or LINE leaving the front stop everything at once.
function dragOnto(ctx, files, { from, to }) {
  try {
    const r = ctx.ui.dragFiles(files.map((f) => f.path), from, to);
    return { from, to, operation: r.operation ?? null, accepted: Boolean(r.accepted), ...(Number.isFinite(r.ms) ? { ms: r.ms } : {}) };
  } catch (e) {
    if (!(e instanceof LineError) || HANDS_OFF.has(e.code)) throw e;
    return { from, to, operation: null, accepted: false, error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } };
  }
}

// LINE's window read once, and what it shows after the drop (lib/send-dialog.js). `where`:
// { shown: the window's lines before the drop, names, area: the chat's message area }.
function readScreen(ctx, { shown, names, area }) {
  return readDropScreen(ctx.ui.mainWindowLines().lines, shown, names, { area });
}

// What the drop opens: LINE's Send files dialog as soon as it passes its checks, LINE's words
// about a file it will not take, or anything else that looks like a dialog once it has stayed
// `settleMs` (a dialog may still be drawing its rows). Nothing after the time limit is
// { kind: null }. A drag that never reached LINE only gets a short look.
function waitForDrop(ctx, where) {
  const { drop } = where;
  const short = Boolean(drop.error) && NOTHING_DROPPED.has(drop.error.code);
  const timeoutMs = short ? DROP.shortTimeoutMs : DROP.dialogTimeoutMs;
  const start = ctx.now();
  let since = null;
  for (;;) {
    const seen = readScreen(ctx, where);
    if ((seen.kind === 'send-files' && seen.ok) || seen.kind === 'offer' || seen.kind === 'refused') return seen;
    const now = ctx.now();
    since = seen.kind ? (since ?? now) : null;
    if (since !== null ? (now - since) * 1000 >= DROP.settleMs : (now - start) * 1000 >= timeoutMs) return seen;
    ctx.sleep(DROP.pollMs);
  }
}

// Is LINE back to how it was before the drop: no new line that looks like a dialog, and no new
// modal window?
function dropScreenClear(ctx, session, where) {
  if (readScreen(ctx, where).kind) return false;
  return !newWindow(ctx, session)?.modal;
}

// Close what the drop opened, without sending anything: LINE's own Cancel or OK for a question
// or a notice, else the X where the OCR boxes put it, else Escape. Escape only while the dialog
// is still on screen: with no dialog in front, Escape closes the chat. Every step is
// checked by reading the screen again. Returns { closed, via, tried }.
function closeDropDialog(ctx, session, seen, where) {
  const { ui } = ctx;
  const tried = [];
  const clear = () => dropScreenClear(ctx, session, where);
  const settled = () => Boolean(waitUntil(clear, { timeoutMs: DROP.closeTimeoutMs, intervalMs: 700, sleep: ctx.sleep, now: ctx.now }));
  const click = (via, p) => {
    const r = ui.clickAt(p, { roles: DIALOG_CLICK_ROLES });
    tried.push({ via, point: p, clicked: r.clicked, ...(r.clicked ? {} : { hit: r.hit?.role ?? null }) });
    return r.clicked && settled();
  };
  if (seen.label && click('label', centre(seen.label.box))) return { closed: true, via: 'label', tried };
  const x = closePoint(seen.dialog);
  if (x && click('x', x)) return { closed: true, via: 'x', tried };
  if (clear()) return { closed: true, via: tried.at(-1)?.via ?? 'gone', tried };
  ui.pressKey('escape');
  tried.push({ via: 'escape' });
  if (settled()) return { closed: true, via: 'escape', tried };
  return { closed: false, tried };
}

// A dialog the drop opened that is not to be sent: kept in a picture (log dir), closed without
// sending, and explained by `explain(details)`. One that will not close is SEND_DIALOG_STUCK.
function closeAndExplain(ctx, session, seen, where, explain) {
  const { drop, logDir } = where;
  const picture = keepWindowPicture(ctx, logDir);
  const closed = closeDropDialog(ctx, session, seen, where);
  const details = { drop, texts: seen.texts ?? [], closed: closed.closed ? closed.via : false, tried: closed.tried, ...(picture ? { picture } : {}) };
  const err = explain(details);
  if (closed.closed) return err;
  return new LineError('SEND_DIALOG_STUCK', `LINE's dialog after the drop could not be closed (${err.code}: ${err.message}); nothing was sent, and it is still on screen`, {
    ...err.details,
    cause: err.code,
    afterSend: false,
  });
}

// Why a dialog after the drop was not sent.
function explainSeen(seen, names) {
  return (details) => {
    if (seen.kind === 'offer') {
      return new LineError('FILE_UNSUPPORTED', 'LINE does not send this file type as it is and offered to zip it; the offer was declined and nothing was sent', {
        ...details,
        declined: details.closed || null,
        phase: 'drop',
      });
    }
    if (seen.kind === 'refused') return new LineError('FILE_REJECTED', 'LINE refused the file; its message was closed and nothing was sent', { ...details, phase: 'drop' });
    if (seen.kind === 'send-files') {
      const mismatch = seen.check.count ? 'names' : 'count';
      const message =
        mismatch === 'count'
          ? `LINE's Send files dialog counts ${seen.dialog.count ?? '?'} files, not ${names.length}; it was closed without sending`
          : `LINE's Send files dialog does not show ${seen.check.missing.join(', ')}; it was closed without sending`;
      return new LineError('SEND_DIALOG_MISMATCH', message, { ...details, mismatch, expected: names.length, missing: seen.check.missing, dialog: describeDialog(seen) });
    }
    return new LineError('SEND_DIALOG_UNKNOWN', 'LINE showed another dialog after the drop; it was closed without sending', details);
  };
}

// The drop opened nothing that looks like a dialog. Before that means "nothing was sent", the
// chat must show no new bubble for the files and no upload (LINE might have sent on the drop by
// itself), and a window LINE opened of its own is handled as after the picker's Open.
function nothingShown(ctx, session, attempt, { before, files, drop, logDir }) {
  const area = ctx.ui.messageArea();
  const bubbles = sentBubbles(before.lines, area.lines, area.frame, files, { sentAt: minutesAround(ctx.now()) });
  const percent = uploadPercent(before.lines, area.lines, area.frame);
  if (bubbles.seen.length || percent !== null) {
    // Never retried automatically: committed now, so the attempt ends uncertain and halts.
    attempt?.commit('drop');
    const picture = keepChatPicture(ctx, logDir);
    throw new LineError('SEND_UNCONFIRMED', 'LINE showed no Send files dialog, but the chat shows new bubbles for these files: it may have sent them on the drop', {
      seen: bubbles.seen,
      missing: bubbles.missing,
      ...(percent === null ? {} : { uploaded: `${percent}%` }),
      drop,
      ...(picture ? { picture } : {}),
    });
  }
  try {
    checkFileDialog(ctx, session);
  } catch (e) {
    if (e instanceof LineError && ['FILE_UNSUPPORTED', 'FILE_REJECTED'].includes(e.code)) e.details = { ...(e.details ?? {}), phase: 'drop', drop };
    throw e;
  }
  if (drop.error) {
    throw new LineError('DRAG_FAILED', `the drag went wrong (${drop.error.code}) and LINE showed nothing; nothing was sent`, { drop });
  }
  if (!drop.accepted) throw new LineError('DROP_REFUSED', 'LINE did not take the dropped files and showed no dialog; nothing was sent', { drop });
  throw new LineError('SEND_DIALOG_MISSING', 'LINE showed no Send files dialog after the drop; nothing was sent', { drop });
}

// The same button read twice: its centre within 8 points (OCR boxes vary a little in width).
const sameSpot = (a, b) => {
  const [p, q] = [centre(a), centre(b)];
  return Math.abs(p.x - q.x) <= 8 && Math.abs(p.y - q.y) <= 8;
};

// Send files by dragging them onto the chat, as from Finder (15 Nov 2026, by hand): LINE then
// shows its "Send files" dialog, and sends only when its "Send (N)" button is pressed. Open and
// check the chat; drag the original files (they arrive under their own names) from a panel of
// the helper's onto the message area; read the dialog and check its count and names; then, in a
// dry run, close it without sending, or click "Send (N)" (the one click that can send, after
// every check passed and the dialog was read once more) and check the chat shows a file bubble
// with each name. A dialog that fails a check is closed without sending; one that will not
// close stops everything (SEND_DIALOG_STUCK).
function sendByDrop(ctx, session, attempt, { target, opts, files, names, job, logDir }) {
  const { ui } = ctx;
  const chat = openChat(ctx, target, { expectTitle: opts.expectTitle, titleMatch: opts.titleMatch });
  // LINE as it is before the drop: what the drop opens, and the file bubbles, must be new.
  const before = ui.messageArea();
  const shown = ui.mainWindowLines().lines;
  if (sendDialogShown(shown)) throw new LineError('SEND_DIALOG_OPEN', 'LINE already shows a Send files dialog; nothing was dragged or clicked');
  const drop = dragOnto(ctx, files, dropPoints(ui.chatLayout()));
  const where = { shown, names, area: before.frame, drop, logDir };
  // From here on a dialog may be open: if the user comes back, it is left to the user, and the error says so.
  let onScreen = true;
  try {
    const seen = waitForDrop(ctx, where);
    if (!seen.kind) {
      onScreen = false;
      nothingShown(ctx, session, attempt, { before, files, drop, logDir });
    }
    if (seen.kind !== 'send-files' || !seen.ok) throw closeAndExplain(ctx, session, seen, where, explainSeen(seen, names));
    const dialog = describeDialog(seen);

    if (!attempt) {
      const closed = closeDropDialog(ctx, session, seen, where);
      if (!closed.closed) {
        throw new LineError('SEND_DIALOG_STUCK', 'the dry run could not close LINE\'s Send files dialog; nothing was sent, and it is still on screen', {
          drop,
          dialog,
          tried: closed.tried,
          afterSend: false,
        });
      }
      onScreen = false;
      return { ok: true, status: 'dry-run', chat, files: names, via: 'drop', drop, dialog: { ...dialog, closed: closed.via } };
    }

    // The one click that can send: on "Send (N)", after every check passed, with the dialog
    // read once more right before (it must not have changed or moved).
    session.checkpoint();
    const now = readScreen(ctx, where);
    if (!(now.kind === 'send-files' && now.ok && sameSpot(now.dialog.button.box, seen.dialog.button.box))) {
      const current = now.kind ? now : seen;
      throw closeAndExplain(ctx, session, current, where, (details) =>
        new LineError('SEND_DIALOG_MISMATCH', 'LINE\'s Send files dialog changed before Send; it was closed without sending', {
          ...details,
          mismatch: 'changed',
          expected: names.length,
          dialog: describeDialog(current),
        }),
      );
    }
    let click;
    try {
      click = ui.clickAt(centre(now.dialog.button.box), { roles: DIALOG_CLICK_ROLES, beforeClick: () => attempt.commit('send') });
    } catch (e) {
      if (attempt.committed && definitelyNotPosted(e)) attempt.rollback();
      throw e;
    }
    if (!click.clicked) {
      throw closeAndExplain(ctx, session, now, where, (details) =>
        new LineError('SEND_BUTTON_UNSAFE', 'the Send button read by OCR is not on a LINE control that may be clicked; it was not clicked, and the dialog was closed', {
          ...details,
          hit: click.hit ?? null,
          dialog,
        }),
      );
    }

    // After Send the dialog goes and a file bubble per file comes. Send is never clicked twice:
    // a dialog that stays is closed, and the outcome left to a person.
    const gone = waitUntil(() => dropScreenClear(ctx, session, where), { timeoutMs: DROP.sentTimeoutMs, intervalMs: 800, sleep: ctx.sleep, now: ctx.now });
    if (!gone) {
      const closed = closeDropDialog(ctx, session, now, where);
      if (!closed.closed) {
        throw new LineError('SEND_DIALOG_STUCK', 'Send was clicked, but LINE\'s Send files dialog stayed open and could not be closed', { drop, dialog, tried: closed.tried, afterSend: true });
      }
      onScreen = false;
      throw new LineError('SEND_UNCONFIRMED', 'Send was clicked, but LINE\'s Send files dialog stayed open; it was closed', { drop, dialog, closed: closed.via, afterSend: true });
    }
    onScreen = false;
    const confirmed = confirmFileBubbles(ctx, session, { before, files, logDir });
    attempt.sent({ chat: chat.title, files: names, bubble: confirmed.bubble });
    // LINE reads the files while it uploads them: a caller that removes them at once should not
    // cut that short (as the picker's staging folder waits before it goes). A video is uploaded by
    // the time its bubble counts.
    ctx.sleep(uploadGraceMs(files.filter((f) => !confirmed.videos.includes(f.name))));
    return { ok: true, status: 'sent', key: job.key, chat, files: names, via: 'drop', drop, dialog, confirmed };
  } catch (e) {
    if (e instanceof LineError && HANDS_OFF.has(e.code) && onScreen) e.details = { ...(e.details ?? {}), dialog: 'left-open', drop };
    throw e;
  }
}
