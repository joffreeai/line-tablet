import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  LOG_FILE,
  SendAttempt,
  appendRecord,
  argsHash,
  checkHalt,
  clearHalt,
  decide,
  keyState,
  readHalt,
  readRecords,
  writeHalt,
} from '../lib/sendlog.js';
import { tempDir } from './helpers/fake-ui.js';
import { assertRights } from './helpers/rights.js';

const dead = () => false;

test('argsHash ignores key order and changes with any value', () => {
  assert.equal(argsHash({ a: 1, b: [1, { c: 2, d: 3 }] }), argsHash({ b: [1, { d: 3, c: 2 }], a: 1 }));
  assert.notEqual(argsHash({ text: 'hello' }), argsHash({ text: 'hello!' }));
});

test('a new key proceeds; a sent key is a duplicate; other arguments conflict', () => {
  const dir = tempDir('log');
  assert.equal(decide(keyState(readRecords(dir), 'k1'), 'h1'), 'proceed');
  const a = new SendAttempt(dir, { key: 'k1', command: 'send-text', hash: 'h1', target: 'chat:A', summary: { text: 'hi' } });
  a.start(1);
  a.commit('enter');
  a.sent();
  const state = keyState(readRecords(dir), 'k1');
  assert.equal(state.status, 'sent');
  assert.equal(decide(state, 'h1'), 'duplicate');
  assert.throws(() => decide(state, 'h2'), { code: 'IDEMPOTENCY_CONFLICT' });
});

test('a failure before the irreversible step may be retried with the same key', () => {
  const dir = tempDir('log');
  const a = new SendAttempt(dir, { key: 'k', command: 'send-text', hash: 'h', target: 'chat:A' });
  a.start(1);
  assert.equal(a.fail(Object.assign(new Error('x'), { code: 'WRONG_CHAT' })), 'failed');
  const s = keyState(readRecords(dir), 'k');
  assert.equal(s.status, 'retryable');
  assert.equal(decide(s, 'h'), 'proceed');
  assert.equal(s.attempts, 1);
});

test('a failure after commit is uncertain and is never retried automatically', () => {
  const dir = tempDir('log');
  const a = new SendAttempt(dir, { key: 'k', command: 'send-text', hash: 'h', target: 'chat:A' });
  a.start(1);
  a.commit('enter');
  assert.equal(a.fail(new Error('timeout')), 'uncertain');
  const s = keyState(readRecords(dir), 'k');
  assert.equal(s.status, 'uncertain');
  assert.throws(() => decide(s, 'h'), { code: 'UNCERTAIN_PREVIOUS' });
});

test('rollback: a step the helper refused before posting counts as not done', () => {
  const dir = tempDir('log');
  const a = new SendAttempt(dir, { key: 'k', command: 'send-text', hash: 'h', target: 'chat:A' });
  a.start(1);
  a.commit('enter');
  a.rollback();
  assert.equal(a.fail(new Error('not front')), 'failed');
});

test('a crash after commit (last record "committing") reads as uncertain', () => {
  const dir = tempDir('log');
  appendRecord(dir, { key: 'k', hash: 'h', status: 'started', pid: 999999 });
  appendRecord(dir, { key: 'k', hash: 'h', status: 'committing' });
  assert.equal(keyState(readRecords(dir), 'k', { isAlive: dead }).status, 'uncertain');
});

test('"started" by a live process is in progress; by a dead one, retryable', () => {
  const dir = tempDir('log');
  appendRecord(dir, { key: 'k', hash: 'h', status: 'started', pid: 4242 });
  assert.equal(keyState(readRecords(dir), 'k', { isAlive: () => true }).status, 'in-progress');
  assert.throws(() => decide(keyState(readRecords(dir), 'k', { isAlive: () => true }), 'h'), { code: 'BUSY' });
  assert.equal(keyState(readRecords(dir), 'k', { isAlive: dead }).status, 'retryable');
});

test('resolved records settle an uncertain key', () => {
  const dir = tempDir('log');
  appendRecord(dir, { key: 'k', hash: 'h', status: 'uncertain' });
  appendRecord(dir, { key: 'k', hash: 'h', status: 'resolved', outcome: 'not-sent' });
  assert.equal(keyState(readRecords(dir), 'k').status, 'retryable');
  appendRecord(dir, { key: 'k2', hash: 'h', status: 'uncertain' });
  appendRecord(dir, { key: 'k2', hash: 'h', status: 'resolved', outcome: 'sent' });
  assert.equal(keyState(readRecords(dir), 'k2').status, 'sent');
});

test('the log is append-only JSON lines with private permissions; bad lines are kept as corrupt', () => {
  const dir = tempDir('log');
  appendRecord(dir, { key: 'k', status: 'started' });
  fs.appendFileSync(path.join(dir, LOG_FILE), 'not json\n');
  const recs = readRecords(dir);
  assert.equal(recs.length, 2);
  assert.equal(recs[1].status, 'corrupt');
  assertRights(path.join(dir, LOG_FILE), 0o600);
});

test('halt: written once, refuses until cleared', () => {
  const dir = tempDir('log');
  assert.equal(readHalt(dir), null);
  checkHalt(dir);
  writeHalt(dir, { code: 'CAPTCHA', message: 'LINE asks for a CAPTCHA', key: 'k' });
  assert.throws(() => checkHalt(dir), { code: 'HALTED' });
  assert.equal(clearHalt(dir).code, 'CAPTCHA');
  checkHalt(dir);
});
