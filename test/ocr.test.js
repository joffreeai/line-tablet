import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanLabel, findLabel, newLines, ocrKey, ocrMatches, pickRow, pickSaveItem, pickTitleLine, rowForTitle, rowTitles, toGlobal, visibleRows } from '../lib/ocr.js';
import { TEXT } from '../lib/ui-map.js';

const line = (text, x, y, w, h, confidence = 0.9) => ({ text, confidence, box: { x, y, w, h } });

test('toGlobal: pixel boxes of a 2x screenshot become screen points', () => {
  const rect = { x: 374, y: 96, w: 756, h: 55 };
  const out = toGlobal({ width: 1512, height: 110, lines: [{ text: ' Sample Shop ', confidence: 1, box: { x: 40, y: 30, w: 200, h: 40 } }] }, rect);
  assert.deepEqual(out, [{ text: 'Sample Shop', confidence: 1, box: { x: 394, y: 111, w: 100, h: 20 } }]);
  assert.deepEqual(toGlobal(null, rect), []);
});

test('ocrMatches ignores spaces, width and case, which OCR gets wrong', () => {
  assert.equal(ocrKey(' Sample  Shop印刷 '), 'sampleshop印刷');
  assert.equal(ocrMatches('Sample Shop 印刷', 'SampleShop印刷'), true);
  assert.equal(ocrMatches('ＳＡＭＰＬＥ', 'sample'), true);
  assert.equal(ocrMatches('Sample Shop (3)', 'Sample Shop'), false);
  assert.equal(ocrMatches('Sample Shop (3)', 'Sample Shop', 'prefix'), true);
  assert.equal(ocrMatches('', ''), false);
});

test('pickTitleLine: the tallest text, left-most; low confidence ignored', () => {
  const lines = [line('3', 520, 110, 10, 14), line('Sample Shop', 394, 106, 120, 20), line('noise', 300, 100, 50, 30, 0.1)];
  assert.equal(pickTitleLine(lines), 'Sample Shop');
  assert.equal(pickTitleLine([]), null);
});

test('rowTitles and rowForTitle: the top line of each row is its title', () => {
  const rows = [
    { path: [0, 1, 0], frame: { x: 66, y: 153, w: 307, h: 71 } },
    { path: [0, 1, 1], frame: { x: 66, y: 224, w: 307, h: 71 } },
  ];
  const lines = [
    line('Jane Doe', 130, 165, 90, 18),
    line('See you tomorrow', 130, 190, 140, 16),
    line('Keep Memo', 130, 236, 90, 18),
    line('19:02', 330, 165, 30, 14),
  ];
  assert.deepEqual(rowTitles(rows, lines).map((r) => r.title), ['Jane Doe', 'Keep Memo']);
  assert.deepEqual(rowForTitle(rows, lines, 'keep memo').path, [0, 1, 1]);
  assert.equal(rowForTitle(rows, lines, 'Nobody'), null);
});

test('visibleRows keeps rows inside the list frame', () => {
  const list = { x: 66, y: 153, w: 307, h: 666 };
  const rows = [{ frame: { x: 66, y: -500, w: 307, h: 71 } }, { frame: { x: 66, y: 153, w: 307, h: 71 } }, { frame: { x: 66, y: 900, w: 307, h: 71 } }];
  assert.deepEqual(visibleRows(rows, list), [rows[1]]);
});

test('ocrMatches tolerates up to two stray characters after a title', () => {
  assert.equal(ocrMatches('Sample Print印刷本C', 'Sample Print印刷'), true);
  assert.equal(ocrMatches('Keep Memo G', 'Keep Memo'), true);
  assert.equal(ocrMatches('Keep Memo G', 'Keep Memo', 'strict'), false);
  assert.equal(ocrMatches('Keep Memo Group', 'Keep Memo'), false);
  assert.equal(ocrMatches('Keep Mem', 'Keep Memo'), false);
});

test('rowForTitle prefers an exact read and refuses two noisy candidates', () => {
  const rows = [
    { path: [0, 1, 0], frame: { x: 66, y: 153, w: 307, h: 71 } },
    { path: [0, 1, 1], frame: { x: 66, y: 224, w: 307, h: 71 } },
  ];
  const twoLines = (a, b) => [line(a, 130, 165, 90, 18), line(b, 130, 236, 90, 18)];
  assert.deepEqual(rowForTitle(rows, twoLines('Keep Memo 2', 'Keep Memo'), 'Keep Memo').path, [0, 1, 1]);
  assert.deepEqual(rowForTitle(rows, twoLines('Jane Doe', 'Keep Memo G'), 'Keep Memo').path, [0, 1, 1]);
  assert.equal(rowForTitle(rows, twoLines('Keep Memo G', 'Keep Memo 2'), 'Keep Memo'), null);
});

test('cleanLabel and findLabel: stray marks around a label, and exactly one match', () => {
  assert.equal(cleanLabel('Cancel|'), 'Cancel');
  assert.equal(cleanLabel(' [Chats '), 'Chats');
  const lines = [line('Cancel|', 160, 540, 50, 18), line('Chats', 330, 540, 50, 18), line('This user is aready your friend.', 150, 480, 220, 16)];
  assert.equal(findLabel(lines, TEXT.chatsButton).text, 'Chats');
  assert.equal(findLabel([...lines, line('Chats', 330, 600, 50, 18)], TEXT.chatsButton), null);
  assert.equal(findLabel([line('Chats', 330, 540, 50, 18, 0.1)], TEXT.chatsButton), null);
});

test('newLines: what a click made appear', () => {
  const before = [line('a message', 520, 300, 200, 16), line('another', 520, 330, 200, 16)];
  const after = [line('a message', 521, 301, 200, 16), line('Save chat', 700, 92, 120, 18), line('Hide chat', 700, 124, 120, 18)];
  assert.deepEqual(newLines(before, after).map((l) => l.text), ['Save chat', 'Hide chat']);
});

test('pickSaveItem: the save-chat wording first, else the one save item; never a guess', () => {
  const items = (...t) => t.map((text) => ({ text }));
  const opts = { specific: TEXT.saveChat, any: TEXT.saveAny };
  assert.equal(pickSaveItem(items('Notifications off', 'Save chat', 'Delete chat'), opts).text, 'Save chat');
  assert.equal(pickSaveItem(items('儲存聊天記錄', '刪除聊天'), opts).text, '儲存聊天記錄');
  assert.equal(pickSaveItem(items('Save to notes', 'Save chat'), opts).text, 'Save chat');
  assert.equal(pickSaveItem(items('Export', 'Delete chat'), opts).text, 'Export');
  assert.equal(pickSaveItem(items('Save to notes', 'Save photos'), opts), null);
  assert.equal(pickSaveItem(items('Delete chat', 'Block'), opts), null);
});

test('pickRow: exact first, one noisy read only when it is alone', () => {
  const rows = (...t) => t.map((title, i) => ({ title, frame: { x: 0, y: i * 60, w: 300, h: 60 } }));
  assert.equal(pickRow(rows('Keep Memo 2', 'Keep Memo'), 'Keep Memo').title, 'Keep Memo');
  assert.equal(pickRow(rows('Jane Doe', 'Keep Memo G'), 'Keep Memo').title, 'Keep Memo G');
  assert.equal(pickRow(rows('Keep Memo G', 'Keep Memo 2'), 'Keep Memo'), null);
  assert.equal(pickRow([], 'Keep Memo'), null);
});
