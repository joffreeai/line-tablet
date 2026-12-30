import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closePoint, describeDialog, dialogLabel, findSendDialog, matchNames, readDropScreen, sendCount, sendDialogShown } from '../lib/send-dialog.js';

// LINE's dialog after a drop, as OCR reads it (boxes in screen points): the title
// "Send files", a row per file (icon, name, size) and a full-width green "Send (N)" button. File names and chat lines are invented.

const line = (text, x, y, w = 80, h = 16, confidence = 0.9) => ({ text, confidence, box: { x, y, w, h } });
const CHAT = [line('See you tomorrow', 640, 300, 160), line('18:05', 600, 320, 34, 12)];

// A dialog at 330,140 (400 x 320): the title at its top left, rows, the button centred at the bottom.
function dialog({ title = 'Send files', rows = ['quote.pdf'], button = `Send (${rows.length})`, icon = 'PDF', size = '1KB' } = {}) {
  const out = [];
  if (title) out.push(line(title, 354, 158, 90, 18));
  rows.forEach((r, i) => {
    if (icon) out.push(line(icon, 360, 206 + i * 44, 22, 10));
    out.push(line(r, 400, 200 + i * 44, 220, 16));
    if (size) out.push(line(size, 400, 218 + i * 44, 30, 12));
  });
  if (button) out.push(line(button, 500, 410, 60, 18));
  return out;
}

test('dialogLabel and sendCount: stray marks go, brackets stay; digits OCR reads as letters are folded back', () => {
  assert.equal(dialogLabel(' |Send files. '), 'Send files');
  assert.equal(dialogLabel('Send (1)'), 'Send (1)');
  assert.equal(sendCount('Send (1)'), 1);
  assert.equal(sendCount('Send(2)'), 2);
  assert.equal(sendCount('Send ( 3 )'), 3);
  assert.equal(sendCount('Send (l)'), 1);
  assert.equal(sendCount('Send (1O)'), 10);
  assert.equal(sendCount('Send （１）'), 1);
  assert.equal(sendCount('傳送 (2)'), 2);
  assert.equal(sendCount('Send'), null);
  assert.equal(sendCount('Send files'), null);
  assert.equal(sendCount('Resend (1)'), null);
});

test('findSendDialog pairs the title with the button below it; a lone title or button is no dialog', () => {
  const d = findSendDialog([...CHAT, ...dialog()]);
  assert.equal(d.title.text, 'Send files');
  assert.equal(d.button.text, 'Send (1)');
  assert.equal(d.count, 1);
  assert.equal(d.paired, true);
  assert.equal(sendDialogShown([...CHAT, ...dialog()]), true);
  // A chat message that says "Send files" is not a dialog.
  assert.equal(sendDialogShown([...CHAT, line('Send files', 640, 340)]), false);
  assert.equal(sendDialogShown([line('Send (1)', 500, 100), line('Send files', 354, 300)]), false);
});

test('readDropScreen: the Send files dialog with the right count and every name is ok', () => {
  const r = readDropScreen([...CHAT, ...dialog({ rows: ['quote.pdf', 'card.png'] })], CHAT, ['quote.pdf', 'card.png']);
  assert.equal(r.kind, 'send-files');
  assert.equal(r.ok, true);
  assert.equal(r.dialog.count, 2);
  assert.deepEqual(r.check, { count: true, names: true, missing: [] });
  // The sizes are left out; the icons OCR reads as letters stay among the rows and change nothing.
  assert.deepEqual(r.dialog.rows, ['quote.pdf', 'PDF', 'card.png', 'PDF']);
  assert.equal(r.texts[0], 'Send files');
  assert.ok(r.texts.includes('Send (2)'));
  assert.ok(!r.texts.includes('See you tomorrow'));
  assert.deepEqual(describeDialog(r), { title: 'Send files', button: 'Send (2)', count: 2, rows: r.dialog.rows, texts: r.texts });
});

test('readDropScreen: another count, or a name that is not there, is a Send files dialog that is not ok', () => {
  const more = readDropScreen(dialog({ rows: ['quote.pdf', 'other-file.pdf'] }), [], ['quote.pdf']);
  assert.equal(more.kind, 'send-files');
  assert.equal(more.ok, false);
  assert.deepEqual(more.check, { count: false, names: true, missing: [] });
  const other = readDropScreen(dialog({ rows: ['another-file.pdf'] }), [], ['quote.pdf']);
  assert.equal(other.ok, false);
  assert.deepEqual(other.check, { count: true, names: false, missing: ['quote.pdf'] });
  // One row cannot stand for two files with near names.
  const twin = readDropScreen(dialog({ rows: ['quote-v1.pdf'], button: 'Send (2)' }), [], ['quote-v1.pdf', 'quote-v2.pdf']);
  assert.deepEqual(twin.check, { count: true, names: false, missing: ['quote-v2.pdf'] });
});

test('readDropScreen: LINE cutting a long name short, or a size on the name\'s line, still matches', () => {
  const name = 'quote-for-the-sample-shop-2026-11-15.pdf';
  for (const shown of ['quote-for-the-sample-sh…', 'quote-for-the-sa...15.pdf', 'quote-for-the-sample-shop-2026-11-15.pdf 1KB']) {
    const r = readDropScreen(dialog({ rows: [shown], size: null }), [], [name]);
    assert.equal(r.ok, true, shown);
  }
  // Two cut names, two files: each gets a row of its own.
  const a = 'quote-for-the-sample-shop-a.pdf';
  const b = 'quote-for-the-sample-shop-b.pdf';
  const r = readDropScreen(dialog({ rows: ['quote-for-the-sample…a.pdf', 'quote-for-the-sample…b.pdf'] }), [], [b, a]);
  assert.equal(r.ok, true);
});

test('readDropScreen: chat text showing beside the dialog is no row; a slip of OCR in the name still matches', () => {
  // LINE's layout, in points: the title's left edge at 608 and "Send (1)" centred at 748, so the
  // dialog spans about 593 to 903. A link in the chat shows on both sides of it at the rows'
  // height. The texts are invented.
  const lines = [
    line('Send files', 608, 360, 58, 14),
    line('line-desktop-test.tt', 664, 398, 112, 14),
    line('58Bytes', 664, 416, 40, 12),
    line('https://www.example.com/', 463, 434, 131, 14),
    line('%E5%8D%80%E6%88%90%E5', 903, 452, 186, 14),
    line('Send (1)', 725, 530, 46, 14),
  ];
  const r = readDropScreen(lines, [], ['line-desktop-test.txt']);
  assert.equal(r.kind, 'send-files');
  assert.deepEqual(r.dialog.rows, ['line-desktop-test.tt']);
  assert.deepEqual(r.check, { count: true, names: true, missing: [] });
  assert.equal(r.ok, true);
  // A line inside the dialog's width is a row, so another file there still fails the check.
  const other = readDropScreen([...lines, line('another-file.pdf', 664, 470, 96, 14)], [], ['line-desktop-test.txt']);
  assert.deepEqual(other.dialog.rows, ['line-desktop-test.tt', 'another-file.pdf']);
  // Chat text beside the dialog that reads as the name is no row: the name must be in the dialog.
  const beside = readDropScreen(
    [lines[0], line('line-desktop-test.txt', 920, 398, 112, 14), lines[5]],
    [],
    ['line-desktop-test.txt'],
  );
  assert.deepEqual(beside.check, { count: true, names: false, missing: ['line-desktop-test.txt'] });
});

test('matchNames gives every name a row of its own, moving an earlier choice when it must', () => {
  // Row 0 reads as both names (cut short); row 1 only as the first. Both still find a row.
  const m = matchNames(['quote-for-the-sample…', 'quote-for-the-sample-shop-a.pdf'], ['quote-for-the-sample-shop-a.pdf', 'quote-for-the-sample-shop-b.pdf']);
  assert.equal(m.ok, true);
  assert.deepEqual(m.matched, { 'quote-for-the-sample-shop-b.pdf': 'quote-for-the-sample…', 'quote-for-the-sample-shop-a.pdf': 'quote-for-the-sample-shop-a.pdf' });
  assert.deepEqual(matchNames([], ['quote.pdf']).missing, ['quote.pdf']);
});

test('readDropScreen: LINE\'s words about a file it will not take come first, with the label that closes them', () => {
  const offer = readDropScreen([line('The selected file is in an unsupported format. Compress and send the file?', 340, 200, 380), line('Cancel', 420, 410, 50), line('OK', 520, 410, 30)], [], ['drawing.xyz']);
  assert.equal(offer.kind, 'offer');
  assert.equal(offer.label.text, 'Cancel');
  const refused = readDropScreen([line("quote.pdf can't be sent because it exceeds the limit.", 354, 190, 340), line('OK', 515, 410, 30, 18)], [], ['quote.pdf']);
  assert.equal(refused.kind, 'refused');
  assert.equal(refused.label.text, 'OK');
  // Even inside a Send files dialog, a refusal wins: that dialog is never sent.
  const both = readDropScreen([...dialog(), line('This file cannot be sent.', 400, 236, 200)], [], ['quote.pdf']);
  assert.equal(both.kind, 'refused');
});

test('readDropScreen: another dialog (for photos, say), or new button words, is "other"; chat noise is nothing', () => {
  const photos = readDropScreen(dialog({ title: 'Send photos', rows: [], button: 'Send (1)' }), [], ['photo.png']);
  assert.equal(photos.kind, 'other');
  assert.equal(photos.dialog.title.text, 'Send photos');
  assert.equal(photos.dialog.button.text, 'Send (1)');
  assert.equal(readDropScreen([line('Cancel', 420, 410, 50)], [], ['quote.pdf']).kind, 'other');
  // A title without its button yet: other (it may still be drawing; the caller waits).
  assert.equal(readDropScreen([line('Send files', 354, 158, 90, 18)], [], ['quote.pdf']).kind, 'other');
  // Nothing new, or only new chat text: nothing.
  assert.equal(readDropScreen(CHAT, CHAT, ['quote.pdf']).kind, null);
  assert.equal(readDropScreen([...CHAT, line('Thanks, got it', 640, 360, 120)], CHAT, ['quote.pdf']).kind, null);
  // Lines that were there before the drop do not count, even if they read like a dialog.
  const old = dialog();
  assert.equal(readDropScreen(old, old, ['quote.pdf']).kind, null);
  // Low-confidence reads are left out.
  assert.equal(readDropScreen([line('Send files', 354, 158, 90, 18, 0.1), line('Send (1)', 500, 410, 60, 18, 0.1)], [], ['quote.pdf']).kind, null);
});

test('closePoint: the X mirrored from the title\'s left edge around the button\'s centre, at the title\'s height', () => {
  const r = readDropScreen(dialog(), [], ['quote.pdf']);
  // Button centre 530; title at 354: mirror 706, 10 points in: 696. Title centre: 167.
  assert.deepEqual(closePoint(r.dialog), { x: 696, y: 167 });
  // A centred title: the mirror lands on the title itself, so no estimate (Escape instead).
  const centred = { title: line('Send files', 485, 158, 90, 18), button: line('Send (1)', 500, 410, 60, 18) };
  assert.equal(closePoint(centred), null);
  // Never near the button.
  const low = { title: line('Send files', 354, 380, 90, 18), button: line('Send (1)', 500, 410, 60, 18) };
  assert.equal(closePoint(low), null);
  assert.equal(closePoint({ title: null, button: null }), null);
  assert.equal(closePoint(undefined), null);
});

test('readDropScreen: replies that come in during the drop are never a dialog; a dialog\'s button well inside the area is', () => {
  // The fake LINE's message area: chat bubbles hug its edges, a dialog sits inside.
  const area = { x: 300, y: 60, w: 600, h: 560 };
  const theirs = (text, y) => line(text, 360, y, 40 + 12 * text.length, 16);
  const mine = (text, y) => line(text, 880 - (40 + 12 * text.length), y, 40 + 12 * text.length, 16);
  for (const reply of [theirs('OK', 560), mine('OK', 560), theirs('Cancel', 560), theirs('目前機台使用中，請稍候', 540), theirs('Send photos please', 560), theirs('Send files', 560)]) {
    assert.equal(readDropScreen([...CHAT, reply], CHAT, ['quote.pdf'], { area }).kind, null, reply.text);
  }
  // A refusal in the chat, even with a reply "OK" from them, is not LINE refusing the file.
  assert.equal(readDropScreen([theirs('Unable to send that file', 520), theirs('OK', 560)], [], ['quote.pdf'], { area }).kind, null);
  // LINE's own notice: its OK sits in the middle; then its words count, wherever they are.
  const notice = [line("quote.pdf can't be sent because it exceeds the limit.", 354, 190, 340), line('OK', 515, 410, 30, 18)];
  assert.equal(readDropScreen(notice, [], ['quote.pdf'], { area }).kind, 'refused');
  // A lone title well inside the area is a dialog still drawing; a "Send (N)" is one anywhere.
  assert.equal(readDropScreen([line('Send files', 450, 158, 90, 18)], [], ['quote.pdf'], { area }).kind, 'other');
  assert.equal(readDropScreen([line('Send (1)', 320, 410, 60, 18)], [], ['quote.pdf'], { area }).kind, 'other');
  // Another dialog's title near the edge still pairs with the button below it, for the X.
  const photos = readDropScreen(dialog({ title: 'Send photos', rows: [], button: 'Send (1)' }), [], ['photo.png'], { area });
  assert.equal(photos.kind, 'other');
  assert.equal(photos.dialog.title.text, 'Send photos');
  assert.deepEqual(closePoint(photos.dialog), { x: 696, y: 167 });
  // The Send files dialog itself, as before.
  assert.equal(readDropScreen([...CHAT, ...dialog()], CHAT, ['quote.pdf'], { area }).ok, true);
});
