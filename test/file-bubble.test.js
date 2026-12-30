import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editDistance, fileBubbles, looseName, minutesAround, readsAsName, sentBubbles, uploadPercent } from '../lib/file-bubble.js';

// The file bubble check, on OCR lines in screen points. The message area is 600 x 560 at
// (300, 60); my bubbles sit on the right. Names and texts are invented.

const FRAME = { x: 300, y: 60, w: 600, h: 560 };
const l = (text, x, y, w = 200, h = 16) => ({ text, confidence: 0.9, box: { x, y, w, h } });
// A file bubble of mine: the name, its size under it, the time to its left.
const mine = (name, y) => [l(name, 650, y), l('Size: 58 B', 650, y + 20, 90, 14), l('18:05', 600, y + 24, 34, 12)];
const theirs = (text, y) => [l(text, 330, y, 220)];

test('looseName: case, width, spaces and punctuation aside; look-alikes folded', () => {
  assert.equal(looseName('line-desktop-test.txt'), 'llnedesktoptesttxt');
  assert.equal(looseName('LINE-DESKTOP-TEST.TXT'), looseName('line-desktop-test.txt'));
  assert.equal(looseName('Iine desktop—test . txt'), looseName('line-desktop-test.txt'));
  assert.equal(looseName('ｑｕｏｔｅ０１.pdf'), looseName('quoteo1.pdf'));
  assert.equal(looseName('報價單.pdf'), '報價單pdf');
});

test('readsAsName: the name, a stray mark or two around it, or LINE\'s shortened form; nothing looser', () => {
  assert.equal(readsAsName('line-desktop-test.txt', 'line-desktop-test.txt'), true);
  assert.equal(readsAsName('Iine-desktop-test.txt', 'line-desktop-test.txt'), true);
  assert.equal(readsAsName('E line-desktop-test.txt', 'line-desktop-test.txt'), true);
  assert.equal(readsAsName('Download line-desktop-test.txt', 'line-desktop-test.txt'), false);
  assert.equal(readsAsName('line-desktop-test.pdf', 'line-desktop-test.txt'), false);
  assert.equal(readsAsName('line-desktop-tes', 'line-desktop-test.txt'), false);
  // Shortened: the start and the end of the name, with an ellipsis (or three dots) between.
  const long = 'quote-for-the-sample-shop-2026-11-15.pdf';
  assert.equal(readsAsName('quote-for-the-sample-s…-15.pdf', long), true);
  assert.equal(readsAsName('quote-for-the-sample-s...15.pdf', long), true);
  assert.equal(readsAsName('E quote-for-the-sam…pdf', long), true);
  assert.equal(readsAsName('quote-for-the-sample-s…-16.pdf', long), false);
  assert.equal(readsAsName('quo…pdf', long), false);
  assert.equal(readsAsName('anything', 'ab'), false);
});

test('readsAsName: one slip of OCR per 12 letters of a name still reads as it (".tt" for ".txt"); short names stay exact', () => {
  const name = 'line-desktop-test.txt'; // 18 letters and digits: one slip
  assert.equal(readsAsName('line-desktop-test.tt', name), true); // a letter dropped
  assert.equal(readsAsName('line-desktop-tesst.txt', name), true); // one added
  assert.equal(readsAsName('line-deskt0p-test.txl', name), true); // one changed (0 for o is no slip)
  assert.equal(readsAsName('E line-desktop-test.tt', name), true); // with a stray mark too
  assert.equal(readsAsName('line-desktop-tst.tt', name), false); // two slips
  assert.equal(readsAsName('line-desktop-test.pdf', name), false); // another name
  assert.equal(readsAsName('Download line-desktop-test.tt', name), false);
  // Under 12 letters and digits: exact, so one file never passes for its twin.
  assert.equal(readsAsName('quote-v1.pdf', 'quote-v2.pdf'), false);
  assert.equal(readsAsName('quote.pd', 'quote.pdf'), false);
  // 24 or more: two slips, never three.
  const long = 'quote-for-the-sample-shop-2026-11-15.pdf';
  assert.equal(readsAsName('quote-for-the-sampl-shop-2026-11-15.pd', long), true);
  assert.equal(readsAsName('quote-for-the-sampl-shop-2026-11-15.p', long), false);
  assert.equal(editDistance('kitten', 'sitting'), 3);
  assert.equal(editDistance('', 'abc'), 3);
});

test('fileBubbles: a new bubble whose name OCR read with one slip still counts', () => {
  const before = [...theirs('Hello', 200), ...mine('notes.txt', 300)];
  const after = [...theirs('Hello', 140), ...mine('notes.txt', 240), ...mine('line-desktop-test.tt', 564)];
  assert.deepEqual(fileBubbles(before, after, FRAME, ['line-desktop-test.txt']), { seen: ['line-desktop-test.txt'], missing: [] });
});

test('fileBubbles: a new bubble at the bottom of my side counts', () => {
  const before = [...theirs('Hello', 200), ...mine('notes.txt', 300)];
  const after = [...theirs('Hello', 140), ...mine('notes.txt', 240), ...mine('quote.pdf', 564)];
  assert.deepEqual(fileBubbles(before, after, FRAME, ['quote.pdf']), { seen: ['quote.pdf'], missing: [] });
  // Nothing new: the chat as before.
  assert.deepEqual(fileBubbles(before, before, FRAME, ['quote.pdf']), { seen: [], missing: ['quote.pdf'] });
});

test('fileBubbles: an older bubble with the name is not taken for the new one', () => {
  // The last message was the same file: it moves up when the new one comes.
  const before = [...mine('quote.pdf', 564)];
  assert.deepEqual(fileBubbles(before, before, FRAME, ['quote.pdf']).missing, ['quote.pdf']);
  const after = [...mine('quote.pdf', 504), ...mine('quote.pdf', 564)];
  assert.deepEqual(fileBubbles(before, after, FRAME, ['quote.pdf']).seen, ['quote.pdf']);
  // An older one further up scrolls away as the new one comes: still new at the bottom.
  const earlier = [...mine('quote.pdf', 120), ...mine('notes.txt', 300), ...mine('card.png', 400)];
  const later = [...mine('notes.txt', 240), ...mine('card.png', 340), ...mine('quote.pdf', 564)];
  assert.deepEqual(fileBubbles(earlier, later, FRAME, ['quote.pdf']).seen, ['quote.pdf']);
  // A bubble of the same name that is not among my newest lines does not count.
  const buried = [...mine('quote.pdf', 120), ...mine('a.txt', 250), ...mine('b.txt', 330), ...mine('c.txt', 410), ...mine('d.txt', 490)];
  assert.deepEqual(fileBubbles([], buried, FRAME, ['quote.pdf']).missing, ['quote.pdf']);
});

test('fileBubbles: their side never counts; each of several files needs its own bubble', () => {
  assert.deepEqual(fileBubbles([], theirs('quote.pdf', 564), FRAME, ['quote.pdf']).missing, ['quote.pdf']);
  const two = [...mine('quote.pdf', 504), ...mine('card.png', 564)];
  assert.deepEqual(fileBubbles([], two, FRAME, ['quote.pdf', 'card.png']), { seen: ['quote.pdf', 'card.png'], missing: [] });
  assert.deepEqual(fileBubbles([], mine('quote.pdf', 564), FRAME, ['quote.pdf', 'card.png']), { seen: ['quote.pdf'], missing: ['card.png'] });
});

test('fileBubbles: a long name that wraps onto a second line of its bubble is read as one', () => {
  const name = 'quotation-for-sample-shop-business-cards.pdf';
  const wrapped = [l('quotation-for-sample-shop-', 650, 540), l('business-cards.pdf', 650, 557), l('Size: 58 B', 650, 580, 90, 14)];
  assert.deepEqual(fileBubbles([], wrapped, FRAME, [name]).seen, [name]);
});

test('fileBubbles: LINE 26.6\'s actions under the newest file are no message text', () => {
  // The same file sent before is still on screen higher up; the new bubble has "Save | Save as...
  // | Share" under it, read as one line or as a line per word.
  const before = [...mine('line-desktop-test.txt', 200), l('a test message', 650, 300)];
  const asOne = [...before, ...mine('line-desktop-test.txt', 380), l('Save | Save as... | Share', 640, 430, 190, 14)];
  assert.deepEqual(fileBubbles(before, asOne, FRAME, ['line-desktop-test.txt']), { seen: ['line-desktop-test.txt'], missing: [] });
  const asWords = [...before, ...mine('line-desktop-test.txt', 380), l('Save', 640, 430, 30, 14), l('Save as...', 680, 430, 60, 14), l('Share', 750, 430, 40, 14)];
  assert.deepEqual(fileBubbles(before, asWords, FRAME, ['line-desktop-test.txt']), { seen: ['line-desktop-test.txt'], missing: [] });
  // Nothing new: the old bubble alone is still missing.
  assert.deepEqual(fileBubbles(before, before, FRAME, ['line-desktop-test.txt']).missing, ['line-desktop-test.txt']);
});

test('TEXT.fileActions: the action row and its words, never a message that starts like them', async () => {
  const { TEXT } = await import('../lib/ui-map.js');
  for (const t of ['Save | Save as... | Share', 'Save', 'Save as...', 'Save as…', 'Share', '儲存 | 另存新檔... | 分享', 'Send to Keep Memo', 'Save | Save as... | Share | Send to Keep Memo', 'Save ｜ Save as.. I Share | Send to Keep Memo', 'Save | Save as... 1 Share']) assert.equal(TEXT.fileActions.test(t), true, t);
  for (const t of ['Saved the file', 'Share this with Amy', 'Share 1 of these', 'Send to Keep it safe', 'line-desktop-test.txt', 'Size: 58Bytes']) assert.equal(TEXT.fileActions.test(t), false, t);
});

test('fileBubbles: the same name sent again counts by the minute beside the new bubble', () => {
  // A file bubble with its time label at its bottom left, as LINE 26.6 draws it.
  const timed = (name, y, time) => [l(name, 650, y), l('Size: 58Bytes', 650, y + 30, 90, 14), l(time, 600, y + 48, 44, 12)];
  // Before: the same file sent at 15:54 near the bottom. After: the chat scrolled; the 15:54
  // bubble went out at the top, and a new one at 15:56 came in. The counts tie.
  const before = [...timed('line-desktop-test.txt', 200, '3:54 PM'), l('Save | Save as... | Share', 640, 270, 190, 14)];
  const after = [...timed('line-desktop-test.txt', 380, '3:56 PM'), l('Save | Save as... | Share', 640, 450, 190, 14)];
  assert.deepEqual(fileBubbles(before, after, FRAME, ['line-desktop-test.txt']).missing, ['line-desktop-test.txt']);
  assert.deepEqual(fileBubbles(before, after, FRAME, ['line-desktop-test.txt'], { sentAt: ['15:55', '15:56', '15:57'] }).seen, ['line-desktop-test.txt']);
  // Nothing new in the minute of the send: still missing.
  assert.deepEqual(fileBubbles(before, before, FRAME, ['line-desktop-test.txt'], { sentAt: ['15:53', '15:54', '15:55'] }).missing, ['line-desktop-test.txt']);
  // A label LINE marked as read ("Read 3:56 PM") still tells the time.
  const read = [...timed('line-desktop-test.txt', 380, 'Read 3:56 PM')];
  assert.deepEqual(fileBubbles(before, read, FRAME, ['line-desktop-test.txt'], { sentAt: ['15:56'] }).seen, ['line-desktop-test.txt']);
});

test('minutesAround: the minute of a send and the ones before and after it, in local time', () => {
  const at = Date.UTC(2026, 10, 29, 7, 56, 30) / 1000;
  const fmt = (s) => {
    const d = new Date(s * 1000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  assert.deepEqual(minutesAround(at), [fmt(at - 60), fmt(at), fmt(at + 60)]);
  // A send that took a while: every minute from its start to now, too.
  assert.deepEqual(minutesAround(at, at + 100), [fmt(at - 60), fmt(at), fmt(at + 60), fmt(at + 120), fmt(at + 160)]);
  assert.deepEqual(minutesAround(at, at + 10), [fmt(at - 60), fmt(at), fmt(at + 60)]);
});

// A video as LINE 26.7 draws it, in the same places: its length in the middle of the
// picture, my time label 138 points below and to the left, the actions under the newest one.
const video = (length, y, time = '9:19 PM') => [l(length, 770, y, 36, 14), l(time, 650, y + 138, 42, 12)];
const uploading = (percent, y) => [l(percent, 826, y, 56, 15)];
const ACTIONS = (y) => l('Save | Save as... | Share', 740, y, 138, 14);
const MINUTES = ['21:18', '21:19', '21:20'];
const clip = { name: 'clip.mp4', seconds: 138.3 };

test('sentBubbles: a video counts by its length and the time beside it, never by its name', () => {
  const before = [...theirs('Hello', 100), ...video('00:58', 120, '9:16 PM')];
  const after = [...video('00:58', 94, '9:16 PM'), ...video('02:18', 440), ACTIONS(600)];
  assert.deepEqual(sentBubbles(before, after, FRAME, [clip], { sentAt: MINUTES }), { seen: ['clip.mp4'], missing: [], videos: ['clip.mp4'], pictures: [] });
  // Marks OCR reads beside a label, a read mark, and the second LINE may round to.
  for (const [length, time] of [['► 02:18', '9:19 PM|'], ['02:18', 'Read 9:19 PM'], ['02:19', '下午 9:19']]) {
    assert.deepEqual(sentBubbles(before, [...video(length, 440, time)], FRAME, [clip], { sentAt: MINUTES }).videos, ['clip.mp4'], `${length} ${time}`);
  }
  // LINE draws a file it cannot play as a file, name and all: that counts too, but not as a video.
  assert.deepEqual(sentBubbles(before, mine('clip.mp4', 540), FRAME, [clip], { sentAt: MINUTES }), { seen: ['clip.mp4'], missing: [], videos: [], pictures: [] });
});

test('sentBubbles: another length, another time, their side, no time yet or a video from before: not the new video', () => {
  const missing = (before, after, files = [clip]) => sentBubbles(before, after, FRAME, files, { sentAt: MINUTES }).missing;
  assert.deepEqual(missing([], video('02:20', 440)), ['clip.mp4']);
  assert.deepEqual(missing([], video('02:18', 440, '9:02 PM')), ['clip.mp4']);
  assert.deepEqual(missing([], [l('02:18', 420, 440, 36, 14), l('9:19 PM', 560, 578, 42, 12)]), ['clip.mp4']);
  assert.deepEqual(missing([], [l('02:18', 770, 440, 36, 14)]), ['clip.mp4']);
  assert.deepEqual(missing(video('02:18', 440), video('02:18', 440)), ['clip.mp4']);
  // Sent before in the same minutes and sent again: two now.
  assert.deepEqual(missing(video('02:18', 440), [...video('02:18', 100), ...video('02:18', 440)]), []);
  // A file without a length never counts as a video.
  assert.deepEqual(missing([], video('02:18', 440), [{ name: 'quote.pdf', seconds: null }]), ['quote.pdf']);
});

test('sentBubbles: several files, each with its own bubble; two videos of one length need two', () => {
  const quote = { name: 'quote.pdf', seconds: null };
  const twin = { name: 'twin.mp4', seconds: 138 };
  assert.deepEqual(sentBubbles([], [...mine('quote.pdf', 100), ...video('02:18', 440)], FRAME, [clip, quote], { sentAt: MINUTES }), {
    seen: ['clip.mp4', 'quote.pdf'],
    missing: [],
    videos: ['clip.mp4'],
    pictures: [],
  });
  assert.deepEqual(sentBubbles([], video('02:18', 440), FRAME, [clip, twin], { sentAt: MINUTES }).missing, ['clip.mp4', 'twin.mp4']);
  assert.deepEqual(sentBubbles([], [...video('02:18', 100), ...video('02:18', 440)], FRAME, [clip, twin], { sentAt: MINUTES }).missing, []);
});

// Pictures as LINE 26.7 draws them, in the same places: my time label (and a read mark
// above it) beside the bottom of the picture or the album, the actions 11 points under the label.
// Nothing else of them is text.
const ROW = 'Save | Save as... | Share | Send to Keep Memo';
const album = (y, time = '9:19 PM', row = ROW) => [l('Read', 625, y - 17, 26, 10), l(time, 600, y, 48, 11), l(row, 656, y + 22, 230, 13)];
const front = { name: 'front.jpg', seconds: null };
const side = { name: 'side.PNG', seconds: null };

test('sentBubbles: pictures count, all of one send together, by the time beside them and the actions under them', () => {
  const both = { seen: ['front.jpg', 'side.PNG'], missing: [], videos: [], pictures: ['front.jpg', 'side.PNG'] };
  const hello = theirs('Hello', 100);
  // An automatic answer in the same minute: its time stands on my side of the chat, right of its text.
  const answer = [l('Thank you, we will answer as soon as we can', 330, 480, 480), l('9:19 PM', 830, 482, 48, 11)];
  assert.deepEqual(sentBubbles(hello, [...hello, ...album(400), ...answer], FRAME, [front, side], { sentAt: MINUTES }), both);
  // The row as OCR reads it: a bar as a letter or a figure, or a line for each word.
  for (const row of ['Save ｜ Save as.. I Share | Send to Keep Memo', 'Save | Save as... 1 Share']) {
    assert.deepEqual(sentBubbles(hello, album(400, 'Read 9:19 PM', row), FRAME, [front, side], { sentAt: MINUTES }), both, row);
  }
  const words = [l('9:19 PM', 600, 400, 48, 11), l('Save', 656, 422, 30, 12), l('Save as...', 694, 421, 54, 15), l('Share', 760, 422, 34, 12)];
  assert.deepEqual(sentBubbles(hello, words, FRAME, [front, side], { sentAt: MINUTES }), both);
  // One that LINE shows as a file, name and all, counts by its name.
  assert.deepEqual(sentBubbles([], mine('front.jpg', 540), FRAME, [front], { sentAt: MINUTES }), { seen: ['front.jpg'], missing: [], videos: [], pictures: [] });
});

test('sentBubbles: another time, a message of mine, a picture of theirs, no time yet or the same as before: not the new picture', () => {
  const missing = (before, after, files = [front]) => sentBubbles(before, after, FRAME, files, { sentAt: MINUTES }).missing;
  assert.deepEqual(missing([], album(400, '9:02 PM')), ['front.jpg']);
  assert.deepEqual(missing([], [l('on my way', 700, 400, 80), l('9:19 PM', 640, 402, 48, 11)]), ['front.jpg']);
  assert.deepEqual(missing([], [l('9:19 PM', 640, 400, 48, 11), l(ROW, 330, 422, 230, 13)]), ['front.jpg']);
  assert.deepEqual(missing([], [l(ROW, 656, 422, 230, 13)]), ['front.jpg']);
  assert.deepEqual(missing(album(400), album(400)), ['front.jpg']);
  assert.deepEqual(missing(album(400), album(180)), ['front.jpg']); // it moved up for a message
  // Only a file of a picture's type counts this way.
  assert.deepEqual(missing([], album(400), [{ name: 'quote.pdf', seconds: null }]), ['quote.pdf']);
});

test('sentBubbles: a picture sent again within the minutes is new, also when the first one scrolled out', () => {
  const seen = (before, after) => sentBubbles(before, after, FRAME, [front], { sentAt: MINUTES }).seen;
  assert.deepEqual(seen(album(400), [...album(150), ...album(400)]), ['front.jpg']);
  assert.deepEqual(seen(album(400, '9:18 PM'), album(400)), ['front.jpg']);
  assert.deepEqual(seen(album(400), album(400)), []); // the same minute and only one: it cannot be told
});

test('sentBubbles: a picture and a document in one send need a new bubble each', () => {
  const quote = { name: 'quote.pdf', seconds: null };
  const document = (y) => [l('quote.pdf', 650, y), l('Size: 58 B', 650, y + 30, 90, 14), l('9:19 PM', 600, y + 48, 44, 12), l(ROW, 650, y + 72, 230, 13)];
  const sent = (after) => sentBubbles([], after, FRAME, [front, quote], { sentAt: MINUTES });
  assert.deepEqual(sent([...album(200), ...document(300)]), { seen: ['front.jpg', 'quote.pdf'], missing: [], videos: [], pictures: ['front.jpg'] });
  assert.deepEqual(sent(document(300)).missing, ['front.jpg']);
  assert.deepEqual(sent(album(200)).missing, ['quote.pdf']);
});

test('uploadPercent: how far LINE says an upload is, as OCR has read it; null when none is new', () => {
  for (const [text, n] of [['7%', 7], ['36%', 36], ['48% x', 48], ['72%x', 72], ['• 61% x', 61], ['■ 91% x', 91], ['>97% x', 97], ['100% ×', 100]]) {
    assert.equal(uploadPercent([], uploading(text, 600), FRAME), n, text);
  }
  assert.equal(uploadPercent([], video('02:18', 440), FRAME), null);
  assert.equal(uploadPercent([], [l('100% cotton.pdf', 650, 600)], FRAME), null);
  assert.equal(uploadPercent([], [l('36%', 330, 600, 30)], FRAME), null);
  // My own "100%" in the chat is no upload; one that comes under it is.
  assert.equal(uploadPercent(uploading('100%', 300), uploading('100%', 200), FRAME), null);
  assert.equal(uploadPercent(uploading('100%', 300), [...uploading('100%', 200), ...uploading('36%', 600)], FRAME), 36);
});
