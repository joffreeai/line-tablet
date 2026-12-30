import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { USAGE, main, parseCommand } from '../lib/cli.js';
import { sendFilesCommand } from '../lib/commands/send-files.js';
import { LineError } from '../lib/errors.js';
import { readHalt, readRecords } from '../lib/sendlog.js';
import { FAKE_LOAD, FakeUI, awakeProbe, makeCtx, tempDir } from './helpers/fake-ui.js';
import { writeVideo } from './helpers/video.js';

// send-files by drag and drop (the default): the original files are dragged onto the chat from a
// panel of the helper's, LINE shows its "Send files" dialog, the dialog's title, count and names
// are checked by OCR, and only then is "Send (N)" clicked; a dry run closes the dialog instead.
// Every file, folder and chat here is invented.

const statuses = (dir, key) => readRecords(dir).filter((r) => r.key === key).map((r) => r.status);
const real = (d) => fs.realpathSync(d);
const MESSAGES = { x: 300, y: 60, w: 600, h: 560 };
const inside = (p, f) => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;
// Clicks made after the drag (opening the chat by its title clicks the search box and a row).
const clicksAfterDrag = (ui) => {
  const i = ui.calls.findIndex((c) => c[0] === 'dragFiles');
  return (i < 0 ? ui.calls : ui.calls.slice(i)).filter((c) => c[0] === 'clickAt').length;
};

function files(names, dir = real(tempDir('files'))) {
  fs.mkdirSync(dir, { recursive: true });
  for (const n of names) fs.writeFileSync(path.join(dir, n), `invented content of ${n}`);
  return { dir, paths: names.map((n) => path.join(dir, n)) };
}

function setup(uiOpts = {}, ctxExtra = {}) {
  const ui = new FakeUI(uiOpts);
  return { ui, ctx: makeCtx(ui, ctxExtra) };
}

// No --via: the drop, which needs no --experimental. The picker still does.
const send = (ctx, opts) => sendFilesCommand(ctx, { chat: 'Keep Memo', ...opts });

// Make the user come back (fresh input that is not ours) once `method` of the fake has run.
function backAfter(ui, method) {
  let back = false;
  ui.probeFn = () => awakeProbe(back ? { idleSeconds: 0.2, now: 1_800_000_100 } : {});
  const original = ui[method].bind(ui);
  ui[method] = (...args) => {
    const r = original(...args);
    back = true;
    return r;
  };
}

test('send-files drops the original file on the chat, checks the Send files dialog, clicks Send once and sees the bubble', () => {
  const { ui, ctx } = setup();
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  // The send log when Send is clicked: "committing" is written right before that one click.
  let atSend = null;
  const press = ui.pressDropSend.bind(ui);
  ui.pressDropSend = () => {
    atSend = statuses(logDir, 'd1');
    press();
  };
  const out = send(ctx, { file: paths, key: 'd1', logDir });
  assert.equal(out.status, 'sent');
  assert.equal(out.via, 'drop');
  assert.deepEqual(out.files, ['quote.pdf']);
  // The original file (no copy, no staging folder), dragged inside the message area: the drop
  // point clear of the header and the input box, the start 160 points to its left.
  assert.equal(ui.drags.length, 1);
  const drag = ui.drags[0];
  assert.deepEqual(drag.paths, paths);
  assert.equal(drag.to.x - drag.from.x, 160);
  assert.equal(drag.to.y, drag.from.y);
  assert.ok(inside(drag.from, MESSAGES) && inside(drag.to, MESSAGES));
  assert.deepEqual([out.drop.from, out.drop.to], [drag.from, drag.to]);
  assert.equal(out.drop.accepted, true);
  assert.equal(out.drop.operation, 'copy');
  // The dialog as OCR read it.
  assert.equal(out.dialog.title, 'Send files');
  assert.equal(out.dialog.button, 'Send (1)');
  assert.equal(out.dialog.count, 1);
  assert.ok(out.dialog.rows.includes('quote.pdf'));
  // One click on Send, after "committing"; then the bubble.
  assert.deepEqual(atSend, ['started', 'committing']);
  assert.equal(ui.dropSends, 1);
  assert.deepEqual(ui.sent, [{ chat: 'Keep Memo', files: ['quote.pdf'] }]);
  assert.deepEqual(out.confirmed.bubble, ['quote.pdf']);
  assert.equal(ui.dropDialog, null);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'sent']);
  const recs = readRecords(logDir);
  assert.equal(recs[0].via, 'drop');
  assert.equal(recs[1].step, 'send');
  assert.deepEqual(recs.map((r) => r.load), [FAKE_LOAD, FAKE_LOAD, FAKE_LOAD]);
  assert.deepEqual(recs[2].detail, { chat: 'Keep Memo', files: ['quote.pdf'], bubble: ['quote.pdf'] });
  // Nothing of the picker, and no Escape.
  assert.equal(ui.called('openAttachPicker'), 0);
  assert.equal(ui.called('key:escape'), 0);
  assert.equal(readHalt(logDir), null);
});

test('send-files: several files from several folders go in one drop, one dialog, one Send', () => {
  const { ui, ctx } = setup();
  const a = files(['quote.pdf']);
  const b = files(['card.png']);
  const out = send(ctx, { file: [a.paths[0], b.paths[0]], key: 'd1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.deepEqual(ui.drags.map((d) => d.paths), [[a.paths[0], b.paths[0]]]);
  assert.equal(out.dialog.button, 'Send (2)');
  assert.equal(ui.dropSends, 1);
  assert.deepEqual(out.confirmed.bubble, ['quote.pdf', 'card.png']);
});

test('send-files --dry-run checks the dialog, then closes it with its X: nothing sent, the dialog\'s text returned', () => {
  const { ui, ctx } = setup();
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, dryRun: true });
  assert.equal(out.status, 'dry-run');
  assert.equal(out.via, 'drop');
  assert.equal(out.dialog.closed, 'x');
  assert.ok(out.dialog.texts.includes('Send files'));
  assert.ok(out.dialog.texts.includes('Send (1)'));
  assert.ok(out.dialog.texts.includes('quote.pdf'));
  assert.equal(ui.dropClosedBy, 'x');
  assert.equal(ui.dropDialog, null);
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(ui.sent, []);
  assert.equal(ui.called('key:escape'), 0);
  assert.equal(ui.title, 'Keep Memo');
});

test('send-files --dry-run: an X that is not where the OCR boxes put it leaves Escape, pressed once, while the dialog shows', () => {
  const { ui, ctx } = setup({ dropDialog: { xAt: 'left' } });
  const { paths } = files(['quote.pdf']);
  const out = send(ctx, { file: paths, dryRun: true });
  assert.equal(out.dialog.closed, 'escape');
  assert.equal(ui.dropClosedBy, 'escape');
  assert.equal(ui.called('key:escape'), 1);
  // Escape closed the dialog only: the chat is still open.
  assert.equal(ui.title, 'Keep Memo');
  assert.deepEqual(ui.sent, []);
});

test('send-files: a refused drop (no operation, nothing on screen) is DROP_REFUSED; nothing sent, no Escape, may be retried', () => {
  const { ui, ctx } = setup({ dropOutcome: 'refused' });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'DROP_REFUSED');
    assert.equal(e.details.drop.operation, 'none');
    assert.equal(e.details.drop.accepted, false);
    return true;
  });
  assert.deepEqual(ui.sent, []);
  assert.equal(ui.called('key:escape'), 0);
  assert.equal(clicksAfterDrag(ui), 0);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
  assert.equal(readHalt(logDir), null);
});

test('send-files: a drop LINE took without showing a dialog is SEND_DIALOG_MISSING; nothing sent', () => {
  const { ui, ctx } = setup({ dropOutcome: 'quiet' });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), { code: 'SEND_DIALOG_MISSING' });
  // It looked for the full 15 s (on the fake clock).
  assert.ok(ui.called('mainWindowLines') >= 10);
  assert.deepEqual(ui.sent, []);
  assert.equal(ui.called('key:escape'), 0);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
});

test('send-files: a drag that never started is DRAG_FAILED after a short look; nothing sent', () => {
  const { ui, ctx } = setup({ dropOutcome: 'not-started' });
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'DRAG_FAILED');
    assert.equal(e.details.drop.error.code, 'DRAG_NOT_STARTED');
    return true;
  });
  // The window before the drop, and a short look after it (4 s at 1.2 s a read).
  assert.ok(ui.called('mainWindowLines') <= 6);
  assert.deepEqual(ui.sent, []);
});

test('send-files: a dialog counting another number of files is closed without sending (SEND_DIALOG_MISMATCH, count)', () => {
  const { ui, ctx } = setup({ dropOutcome: 'count' });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_DIALOG_MISMATCH');
    assert.equal(e.details.mismatch, 'count');
    assert.equal(e.details.expected, 1);
    assert.equal(e.details.dialog.count, 2);
    assert.equal(e.details.closed, 'x');
    assert.equal(path.dirname(e.details.picture), logDir);
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(ui.sent, []);
  assert.equal(ui.dropDialog, null);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
  assert.equal(readHalt(logDir), null);
});

test('send-files: a dialog without one of the names is closed without sending (SEND_DIALOG_MISMATCH, names)', () => {
  const { ui, ctx } = setup({ dropOutcome: 'names' });
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'SEND_DIALOG_MISMATCH');
    assert.equal(e.details.mismatch, 'names');
    assert.deepEqual(e.details.missing, ['quote.pdf']);
    assert.ok(e.details.dialog.rows.includes('another-file.pdf'));
    assert.equal(e.details.closed, 'x');
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(ui.sent, []);
});

test('send-files: another dialog (for photos) is closed without sending; its OCR text comes back for calibration', () => {
  const { ui, ctx } = setup({ dropOutcome: 'photos' });
  const { paths } = files(['photo.png']);
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'SEND_DIALOG_UNKNOWN');
    assert.deepEqual(e.details.texts, ['Send photos', 'Send (1)']);
    assert.equal(e.details.closed, 'x');
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.equal(ui.dropDialog, null);
  assert.deepEqual(ui.sent, []);
});

test('send-files: a dialog that will not close (X and Escape) is SEND_DIALOG_STUCK: stop, halt, said loudly', () => {
  const { ui, ctx } = setup({ dropOutcome: 'count', dropDialog: { xCloses: false, escapeCloses: false } });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_DIALOG_STUCK');
    assert.equal(e.details.cause, 'SEND_DIALOG_MISMATCH');
    assert.equal(e.details.afterSend, false);
    assert.deepEqual(e.details.tried.map((t) => t.via), ['x', 'escape']);
    assert.match(e.message, /could not be closed/);
    return true;
  });
  assert.notEqual(ui.dropDialog, null);
  assert.equal(ui.dropSends, 0);
  assert.equal(readHalt(logDir).code, 'SEND_DIALOG_STUCK');
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
  // Every later send with this log dir waits for a person.
  assert.throws(() => send(setup().ctx, { file: paths, key: 'd2', logDir }), { code: 'HALTED' });
  // A dry run that cannot close the dialog says the same.
  const dry = setup({ dropDialog: { xCloses: false, escapeCloses: false } });
  assert.throws(() => send(dry.ctx, { file: paths, dryRun: true }), (e) => e.code === 'SEND_DIALOG_STUCK' && e.details.afterSend === false);
  assert.equal(dry.ui.dropSends, 0);
});

test('send-files: same key, same files is a no-op either way; changed content conflicts', () => {
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.equal(send(setup().ctx, { file: paths, key: 'd1', logDir }).status, 'sent');
  for (const via of [undefined, 'drop', 'picker']) {
    const ui = new FakeUI();
    const out = send(makeCtx(ui), { file: paths, key: 'd1', logDir, via, experimental: via === 'picker' });
    assert.equal(out.status, 'duplicate', String(via));
    assert.equal(ui.probeCount, 0);
    assert.deepEqual(ui.drags, []);
  }
  fs.writeFileSync(paths[0], 'edited');
  assert.throws(() => send(makeCtx(new FakeUI()), { file: paths, key: 'd1', logDir }), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('send-files --via picker still takes the file picker, not the drop', () => {
  const ui = new FakeUI();
  const ctx = makeCtx(ui, { stagingToken: () => 'a1b2c3d4' });
  ui.pickerStartDir = ctx.likelyDirs[0];
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  const out = send(ctx, { file: paths, key: 'p1', logDir, via: 'picker', experimental: true });
  assert.equal(out.status, 'sent');
  assert.equal(out.via, 'picker');
  assert.equal(out.picker.via, 'likely');
  assert.equal(ui.called('openAttachPicker'), 1);
  assert.equal(ui.called('panelPress:default'), 1);
  assert.deepEqual(ui.drags, []);
  assert.equal(readRecords(logDir)[0].via, 'picker');
  assert.equal(readRecords(logDir)[1].step, 'open');
});

test('send-files: a Send files dialog already on screen is never touched; nothing is dragged', () => {
  const { ui, ctx } = setup();
  ui.openDropDialog({ names: ['older.pdf'] });
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') }), { code: 'SEND_DIALOG_OPEN' });
  assert.deepEqual(ui.drags, []);
  assert.notEqual(ui.dropDialog, null);
  assert.equal(ui.called('key:escape'), 0);
  // Opening the chat clicked the search box and its row; nothing was clicked in the dialog.
  assert.ok(ui.calls.filter((c) => c[0] === 'clickAt').every((c) => !inside(c[1], ui.dropDialog.frame)));
});

test('send-files: LINE saying the file is too large is FILE_REJECTED before any Send; its OK closes it', () => {
  const { ui, ctx } = setup({ dropOutcome: 'too-large' });
  const { paths } = files(['big-video.mov']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'FILE_REJECTED');
    assert.equal(e.details.phase, 'drop');
    assert.equal(e.details.closed, 'label');
    assert.match(e.details.texts.join(' '), /exceeds the limit/);
    return true;
  });
  assert.equal(ui.dropDialog, null);
  assert.deepEqual(ui.sent, []);
  // Before any Send: failed, not uncertain.
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
});

test('send-files: LINE sending at once, with no dialog, is SEND_UNCONFIRMED: uncertain and halted, never retried', () => {
  const { ui, ctx } = setup({ dropOutcome: 'sent' });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_UNCONFIRMED');
    assert.deepEqual(e.details.seen, ['quote.pdf']);
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'uncertain']);
  assert.equal(readHalt(logDir).code, 'SEND_UNCONFIRMED');
});

test('send-files: the user coming back after the drop stops with ACTIVE; the dialog is left to the user, nothing sent', () => {
  const { ui, ctx } = setup();
  backAfter(ui, 'dragFiles');
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'ACTIVE');
    assert.equal(e.details.dialog, 'left-open');
    return true;
  });
  assert.notEqual(ui.dropDialog, null);
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
});

test('send-files: a dialog still open after Send is closed, never sent twice: uncertain, halted', () => {
  const { ui, ctx } = setup({ dropDialog: { staysAfterSend: true } });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_UNCONFIRMED');
    assert.equal(e.details.afterSend, true);
    assert.equal(e.details.closed, 'x');
    return true;
  });
  assert.equal(ui.dropSends, 1);
  assert.equal(ui.dropDialog, null);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'uncertain']);
  assert.equal(readHalt(logDir).code, 'SEND_UNCONFIRMED');
});

test('send-files: a Send button on a control that may not be clicked is not clicked; the dialog is closed, nothing committed', () => {
  const { ui, ctx } = setup({ dropDialog: { sendRole: 'AXTextArea' } });
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_BUTTON_UNSAFE');
    assert.equal(e.details.hit.role, 'AXTextArea');
    assert.equal(e.details.closed, 'x');
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'failed']);
});

test('send-files: a dialog that changes between the check and the click is closed without sending', () => {
  const { ui, ctx } = setup();
  let reads = 0;
  const read = ui.mainWindowLines.bind(ui);
  ui.mainWindowLines = () => {
    if (ui.dropDialog && ++reads === 2) ui.dropDialog.button = 'Send (2)';
    return read();
  };
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') }), (e) => {
    assert.equal(e.code, 'SEND_DIALOG_MISMATCH');
    assert.equal(e.details.mismatch, 'changed');
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.equal(ui.dropDialog, null);
});

test('send-files: the dialog as a window of its own, and a long name LINE cuts short, still go through', () => {
  const name = 'quote-for-the-sample-shop-2026-11-15.pdf';
  const { ui, ctx } = setup({ dropDialog: { window: true, rowText: (n) => `${n.slice(0, 22)}…` } });
  const { paths } = files([name]);
  const out = send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  // Rows are compared after NFKC, which spells the ellipsis as three dots.
  assert.ok(out.dialog.rows.includes('quote-for-the-sample-s...'));
  assert.ok(out.dialog.texts.includes('quote-for-the-sample-s…'));
  assert.equal(ui.dropSends, 1);
  assert.equal(ui.windows().length, 1);
});

test('send-files: a window of LINE\'s own after a quiet drop stops as before (UNEXPECTED_DIALOG, left on screen)', () => {
  const { ui, ctx } = setup({ dropOutcome: 'quiet' });
  const drag = ui.dragFiles.bind(ui);
  ui.dragFiles = (...args) => {
    const r = drag(...args);
    ui.showDialog(['Something new happened.'], { OK: () => {} });
    return r;
  };
  const { paths } = files(['quote.pdf']);
  const logDir = tempDir('log');
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir }), { code: 'UNEXPECTED_DIALOG' });
  assert.equal(ui.windows().length, 2);
  assert.equal(readHalt(logDir).code, 'UNEXPECTED_DIALOG');
  assert.deepEqual(ui.sent, []);
});

test('send-files: replies that come in during a quiet drop are not taken for a dialog: no click, no Escape, the chat stays open', () => {
  const { ui, ctx } = setup({ dropOutcome: 'quiet' });
  const drag = ui.dragFiles.bind(ui);
  ui.dragFiles = (...args) => {
    const r = drag(...args);
    // Their replies, along the left edge of the message area.
    ui.ocrLines.push(
      { text: 'OK', confidence: 0.9, box: { x: 360, y: 540, w: 30, h: 16 } },
      { text: '目前機台使用中', confidence: 0.9, box: { x: 360, y: 570, w: 120, h: 16 } },
    );
    return r;
  };
  const { paths } = files(['quote.pdf']);
  assert.throws(() => send(ctx, { file: paths, key: 'd1', logDir: tempDir('log') }), { code: 'SEND_DIALOG_MISSING' });
  assert.equal(clicksAfterDrag(ui), 0);
  assert.equal(ui.called('key:escape'), 0);
  assert.equal(ui.title, 'Keep Memo');
  assert.deepEqual(ui.sent, []);
});

// LINE taking a video of 138.3 s: once it is sent, each read of the chat shows the next of `reads`:
// a percentage under the picture, a stop thrown instead of a read, null for the picture alone, and
// 'done' (from then on) for its length with the time beside it.
function videoSend(reads, uiOpts = {}) {
  const { ui, ctx } = setup(uiOpts);
  const read = ui.messageArea.bind(ui);
  const left = [...reads];
  ui.addBubbles = () => {
    ui.videoSent = ctx.now();
  };
  ui.messageArea = () => {
    const area = read();
    if (!ui.videoSent) return area;
    const next = left.length > 1 ? left.shift() : left[0];
    if (next instanceof Error) throw next;
    const at = (text, x, y, w, h) => ({ text, confidence: 0.5, box: { x, y, w, h } });
    if (next === 'done') {
      ui.videoDone ??= ctx.now();
      const t = new Date(ui.videoDone * 1000);
      const time = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      area.lines.push(at('02:18', 770, 400, 36, 14), at(time, 650, 538, 42, 12), at('Save | Save as... | Share', 740, 560, 138, 14));
    } else if (next !== null) area.lines.push(at(`${next}% x`, 826, 560, 56, 15));
    return area;
  };
  const file = writeVideo(path.join(real(tempDir('videos')), 'clip.mp4'), 138.3);
  return { ui, ctx, file, logDir: tempDir('log') };
}
const inputIsBack = () => new LineError('ACTIVE', 'stopped before the next click or key: the user used the Mac 0s ago');

test('send-files: a video is sent once LINE has uploaded it and shows its length, not its name', () => {
  const { ui, ctx, file, logDir } = videoSend([null, 7, 36, ...Array(60).fill(50), 99, 'done']);
  const out = send(ctx, { file: [file], key: 'd1', logDir });
  assert.equal(out.status, 'sent');
  assert.deepEqual(out.confirmed.bubble, ['clip.mp4']);
  assert.deepEqual(out.confirmed.videos, ['clip.mp4']);
  // The wait went on far past the 20 s a file gets, as the percentage kept showing.
  assert.ok(out.confirmed.ms > 90_000);
  assert.equal(ui.dropSends, 1);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'sent']);
  assert.equal(readHalt(logDir), null);
  // The same key again: nothing is sent twice.
  assert.equal(send(ctx, { file: [file], key: 'd1', logDir }).status, 'duplicate');
  assert.equal(ui.dropSends, 1);
});

test('send-files: pictures are sent once LINE shows the time beside them; it shows no name', () => {
  const { ui, ctx } = setup();
  const { paths } = files(['front.jpg', 'side.png']);
  const logDir = tempDir('log');
  const read = ui.messageArea.bind(ui);
  let sent = null;
  let reads = 0;
  ui.addBubbles = () => {
    sent = ctx.now();
  };
  ui.messageArea = () => {
    const area = read();
    if (sent === null) return area;
    reads += 1;
    if (reads < 3) return area; // the album alone: it is still on its way
    const t = new Date(sent * 1000);
    const time = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    const at = (text, x, y, w, h) => ({ text, confidence: 0.5, box: { x, y, w, h } });
    area.lines.push(at(time, 600, 500, 48, 11), at('Save | Save as... | Share | Send to Keep Memo', 656, 522, 230, 13));
    return area;
  };
  const out = send(ctx, { file: paths, key: 'd1', logDir });
  assert.equal(out.status, 'sent');
  assert.deepEqual(out.confirmed.bubble, ['front.jpg', 'side.png']);
  assert.deepEqual(out.confirmed.pictures, ['front.jpg', 'side.png']);
  assert.equal(reads, 3);
  assert.equal(ui.dropSends, 1);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'sent']);
  assert.equal(readHalt(logDir), null);
});

test('send-files: an upload that stops showing is SEND_UNCONFIRMED 20 s later; one stuck at a percentage, 5 minutes later', () => {
  for (const [reads, seconds] of [[[7, 36, null], 20], [[7, 36], 300]]) {
    const { ui, ctx, file, logDir } = videoSend(reads);
    assert.throws(() => send(ctx, { file: [file], key: 'd1', logDir }), (e) => {
      assert.equal(e.code, 'SEND_UNCONFIRMED');
      assert.deepEqual(e.details.missing, ['clip.mp4']);
      assert.equal(e.details.uploaded, '36%');
      return true;
    });
    const waited = ctx.now() - ui.videoSent;
    assert.ok(waited >= seconds && waited < seconds + 15, `${waited} s`);
    assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'uncertain']);
    assert.equal(readHalt(logDir).code, 'SEND_UNCONFIRMED');
  }
});

test('send-files: an upload that moves slowly is waited for, and the wait keeps the LINE lock', () => {
  // 15 s for each percent: 22 minutes.
  const { ui, ctx, file, logDir } = videoSend([...Array.from({ length: 90 }, (_, i) => Array(10).fill(i + 1)).flat(), 'done']);
  const lock = path.join(ctx.stateDir, 'ui.lock');
  const read = ui.messageArea;
  const ages = [];
  ui.messageArea = () => {
    if (ui.videoSent) {
      const held = JSON.parse(fs.readFileSync(lock, 'utf8'));
      ages.push(held.at);
      fs.writeFileSync(lock, JSON.stringify({ ...held, at: 0 })); // as if long ago
    }
    return read();
  };
  const out = send(ctx, { file: [file], key: 'd1', logDir });
  assert.equal(out.status, 'sent');
  assert.ok(out.confirmed.ms > 20 * 60_000);
  assert.ok(ages.length > 800 && ages.every((at) => at > 0));
  assert.equal(fs.existsSync(lock), false);
});

test('send-files: the user coming back during an upload pauses the wait; it ends when LINE can be read again', () => {
  const { ui, ctx, file, logDir } = videoSend([7, 36, ...Array(80).fill(inputIsBack()), 'done']);
  const out = send(ctx, { file: [file], key: 'd1', logDir });
  assert.equal(out.status, 'sent');
  assert.deepEqual(out.confirmed.videos, ['clip.mp4']);
  assert.equal(ui.dropSends, 1);
  assert.equal(readHalt(logDir), null);
});

test('send-files: the user staying for half an hour ends the wait with ACTIVE after the send: uncertain, halted', () => {
  const { ui, ctx, file, logDir } = videoSend([36, inputIsBack()]);
  assert.throws(() => send(ctx, { file: [file], key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'ACTIVE');
    assert.equal(e.details.afterSend, true);
    assert.equal(e.details.uploaded, '36%');
    assert.deepEqual(e.details.missing, ['clip.mp4']);
    return true;
  });
  assert.equal(Math.round((ctx.now() - ui.videoSent) / 60), 30);
  assert.equal(ui.dropSends, 1);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'uncertain']);
  assert.equal(readHalt(logDir).key, 'd1');
});

test('send-files: an upload that starts on the drop, with no dialog, is SEND_UNCONFIRMED: never retried', () => {
  const { ui, ctx, file, logDir } = videoSend([7], { dropOutcome: 'sent' });
  assert.throws(() => send(ctx, { file: [file], key: 'd1', logDir }), (e) => {
    assert.equal(e.code, 'SEND_UNCONFIRMED');
    assert.equal(e.details.uploaded, '7%');
    return true;
  });
  assert.equal(ui.dropSends, 0);
  assert.deepEqual(statuses(logDir, 'd1'), ['started', 'committing', 'uncertain']);
});

test('the CLI: --via drop|picker on send-files; any other way is a usage error before LINE is touched', async () => {
  assert.equal(parseCommand(['send-files', '--chat', 'A', '--file', 'f', '--via', 'picker']).opts.via, 'picker');
  assert.equal(parseCommand(['send-files', '--chat', 'A', '--file', 'f']).opts.via, undefined);
  assert.match(USAGE, /--via drop\|picker/);
  let text = '';
  const stdout = new Writable({
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  const ui = new FakeUI();
  const { paths } = files(['quote.pdf']);
  const status = await main(['send-files', '--chat', 'Keep Memo', '--file', paths[0], '--dry-run', '--via', 'paste', '--experimental'], {
    stdout,
    ctx: makeCtx(ui),
    platform: 'darwin',
  });
  assert.equal(status, 2);
  assert.equal(JSON.parse(text).error.code, 'USAGE');
  assert.equal(ui.probeCount, 0);
});
