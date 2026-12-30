import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { parseChatText, parseDate, parseTime, splitSenders } from '../lib/parse-chat.js';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('times: 24 h, AM/PM before or after, 上午/下午', () => {
  assert.equal(parseTime('07:55'), '07:55');
  assert.equal(parseTime('PM 03:12'), '15:12');
  assert.equal(parseTime('12:00 AM'), '00:00');
  assert.equal(parseTime('12:30 PM'), '12:30');
  assert.equal(parseTime('下午02:30'), '14:30');
  assert.equal(parseTime('上午12:05'), '00:05');
  assert.equal(parseTime('25:00'), null);
  assert.equal(parseTime('PM 13:00'), null);
  assert.equal(parseTime('hello'), null);
});

test('dates: slashes, dots, 年月日 and US order, with or without a weekday', () => {
  assert.equal(parseDate('2026/11/12(Thu)'), '2026-11-12');
  assert.equal(parseDate('2026.11.12 星期四'), '2026-11-12');
  assert.equal(parseDate('2026年11月13日（五）'), '2026-11-13');
  assert.equal(parseDate('Thu, 11/12/2026'), '2026-11-12');
  assert.equal(parseDate('2026/13/01'), null);
  assert.equal(parseDate('see you 2026/11/12 then'), null);
});

test('export format: date lines, tabs, quoted multi-line text, "" escapes', () => {
  const r = parseChatText(fixture('chat-export-en.txt'));
  assert.equal(r.format, 'tsv');
  assert.equal(r.unparsedLines, 0);
  assert.deepEqual(r.messages, [
    { date: '2026-11-12', time: '07:55', sender: 'Jane Doe', text: 'Hello, could you quote 100 cards?' },
    { date: '2026-11-12', time: '09:01', sender: 'Sample Print Shop', text: 'Sure.\nPaper A: NT$500\nPaper B: NT$650' },
    { date: '2026-11-12', time: '15:12', sender: 'Jane Doe', text: 'He said "OK" and left' },
    { date: '2026-11-13', time: '09:05', sender: 'Sample Print Shop', text: '[Photo]' },
    { date: '2026-11-13', time: '00:00', sender: 'Jane Doe', text: 'Midnight test' },
  ]);
});

test('unquoted multi-line text continues the message above', () => {
  const r = parseChatText(fixture('chat-copy-zh.txt'));
  assert.equal(r.format, 'tsv');
  assert.equal(r.messages.length, 3);
  assert.deepEqual(r.messages[0], { date: '2026-11-12', time: '14:30', sender: '測試印刷', text: '您好，報價如下：\n第一款 500 元\n第二款 650 元' });
  assert.equal(r.messages[2].date, '2026-11-13');
});

test('bracket format: [time] sender: text', () => {
  const r = parseChatText(fixture('chat-bracket.txt'));
  assert.equal(r.format, 'bracket');
  assert.deepEqual(r.messages[1], { date: null, time: '10:16', sender: 'Jamie Lin', text: 'Yes, 7pm\nsee you there' });
});

test('text in no known format is not guessed at', () => {
  const r = parseChatText(fixture('chat-unknown.txt'));
  assert.deepEqual(r, { format: 'unknown', messages: [], unparsedLines: 4 });
  assert.equal(parseChatText('').format, 'unknown');
});

test('an unterminated quote keeps the text as written', () => {
  const r = parseChatText('10:00\tA\t"open quote\nnext line');
  assert.equal(r.messages[0].text, '"open quote\nnext line');
});

test('space layout (LINE 26.5): "time sender text", multi-line text unquoted; the chat title is matched as a name', () => {
  const r = parseChatText(fixture('chat-export-space.txt'), { names: ['Sample Print Shop'] });
  assert.equal(r.format, 'space');
  assert.equal(r.unparsedLines, 0);
  assert.deepEqual(r.messages, [
    { date: '2026-11-11', time: '09:12', sender: 'Sample Print Shop', text: '您好，請問需要什麼服務？' },
    { date: '2026-11-11', time: '10:05', sender: 'Jane Doe', text: 'Hi, could you quote 100 business cards?\nPaper A or B\nDelivery by Friday?' },
    { date: '2026-11-11', time: '10:30', sender: 'Sample Print Shop', text: '可以的\n報價如下：\n1. 紙A 500 元\n2. 紙B 650 元' },
    { date: '2026-11-11', time: '10:31', sender: 'Sample Print Shop', text: '' },
    { date: '2026-11-12', time: '08:00', sender: 'Jane Doe', text: 'OK' },
  ]);
  // Without the title, a name is the words every message from that sender starts with.
  const unnamed = parseChatText(fixture('chat-export-space.txt'));
  assert.deepEqual(unnamed.messages.map((m) => m.sender), ['Sample Print Shop', 'Jane Doe', 'Sample Print Shop', 'Sample Print Shop', 'Jane Doe']);
});

test('splitSenders: known names first (longest wins); otherwise shared words, at most four, or the first word', () => {
  assert.deepEqual(splitSenders(['Sample Shop hello', 'Sample Shop'], ['Sample', 'Sample Shop']), [
    { sender: 'Sample Shop', text: 'hello' },
    { sender: 'Sample Shop', text: '' },
  ]);
  // One message from a sender: the first word only (approximate).
  assert.deepEqual(splitSenders(['Jane Doe hi']), [{ sender: 'Jane', text: 'Doe hi' }]);
  // Messages that start alike make the name too long; a known name prevents that.
  assert.deepEqual(splitSenders(['Jane ok sure', 'Jane ok thanks']).map((s) => s.sender), ['Jane ok', 'Jane ok']);
  assert.deepEqual(splitSenders(['Jane ok sure', 'Jane ok thanks'], ['Jane']).map((s) => s.sender), ['Jane', 'Jane']);
  assert.equal(splitSenders(['a b c d e f', 'a b c d e g'])[0].sender, 'a b c d');
});

test('the first message line decides the layout: a time at the start of a later line does not start a message', () => {
  const tsv = parseChatText('2026/11/12(Thu)\n07:55\tJane Doe\tSee you at\n10:00 tomorrow\n');
  assert.equal(tsv.format, 'tsv');
  assert.deepEqual(tsv.messages, [{ date: '2026-11-12', time: '07:55', sender: 'Jane Doe', text: 'See you at\n10:00 tomorrow' }]);
  const spaced = parseChatText('2026.11.12 Thursday\nPM 03:12 Jane Doe Hello\n3:30 PM Jane Doe Bye\n09:00 Amy Hi\n');
  assert.equal(spaced.format, 'space');
  assert.deepEqual(spaced.messages.map((m) => [m.time, m.sender, m.text]), [
    ['15:12', 'Jane Doe', 'Hello'],
    ['15:30', 'Jane Doe', 'Bye'],
    ['09:00', 'Amy', 'Hi'],
  ]);
});
