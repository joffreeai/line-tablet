import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_ROOT, prepareLogDir, stampedName } from '../lib/logdir.js';
import { acquireUiLock, readLease, stateDir, writeLease } from '../lib/state.js';
import { tempDir } from './helpers/fake-ui.js';
import { assertRights } from './helpers/rights.js';

test('a log dir inside this tool\'s own folder is refused', () => {
  assert.throws(() => prepareLogDir(path.join(REPO_ROOT, 'logs')), { code: 'LOG_DIR_IN_REPO' });
  assert.throws(() => prepareLogDir(REPO_ROOT), { code: 'LOG_DIR_IN_REPO' });
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'logs')), false);
});

test('no log dir given', () => {
  assert.throws(() => prepareLogDir(undefined), { code: 'LOG_DIR_REQUIRED' });
});

test('a folder outside any git repo is created with mode 0700', () => {
  const dir = path.join(tempDir('plain'), 'a', 'b');
  assert.equal(prepareLogDir(dir), dir);
  assertRights(dir, 0o700);
});

test('inside a git repo, only an ignored folder is accepted', () => {
  const repo = tempDir('repo');
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  fs.writeFileSync(path.join(repo, '.gitignore'), '_private/\n');
  assert.throws(() => prepareLogDir(path.join(repo, 'notes')), { code: 'LOG_DIR_NOT_IGNORED' });
  const ok = path.join(repo, 'job', '_private', 'line-log');
  assert.equal(prepareLogDir(ok), ok);
});

test('a stubbed git decides too (no git needed)', () => {
  const dir = tempDir('stub');
  const tracked = (args) => (args.includes('rev-parse') ? { status: 0, stdout: '/repo\n' } : { status: 1, stdout: '' });
  assert.throws(() => prepareLogDir(dir, { git: tracked }), { code: 'LOG_DIR_NOT_IGNORED' });
  const ignored = (args) => ({ status: 0, stdout: '/repo\n' });
  assert.equal(prepareLogDir(dir, { git: ignored }), dir);
});

test('stamped file names sort by time and carry no chat names', () => {
  assert.equal(stampedName('read', 'txt', new Date('2026-11-13T10:20:30.456Z')), 'read-20261113T102030-456Z.txt');
});

test('the state folder is one that no other user of the computer can write to', () => {
  const on = (platform, env = {}) => stateDir({ platform, env, home: '/home/me' });
  for (const platform of ['darwin', 'win32']) assert.equal(on(platform), path.join(os.tmpdir(), 'line-tablet'));
  assert.equal(on('linux'), path.join('/home/me', '.local/state/line-tablet'));
  assert.equal(on('linux', { XDG_STATE_HOME: '/state' }), path.join('/state', 'line-tablet'));
  for (const platform of ['darwin', 'linux', 'win32']) assert.equal(on(platform, { LINE_TABLET_STATE_DIR: '/mine' }), '/mine');
});

test('UI lock: one holder at a time; a dead holder is replaced', () => {
  const dir = tempDir('state');
  const lock = acquireUiLock({ dir, command: 'send-text' });
  assert.throws(() => acquireUiLock({ dir, command: 'read' }), { code: 'BUSY' });
  lock.release();
  const again = acquireUiLock({ dir, command: 'read' });
  again.release();

  fs.writeFileSync(path.join(dir, 'ui.lock'), JSON.stringify({ pid: 999_999, command: 'old', at: Date.now() }));
  const stolen = acquireUiLock({ dir, command: 'read', isAlive: () => false });
  stolen.release();
  assert.equal(fs.existsSync(path.join(dir, 'ui.lock')), false);
});

test('UI lock older than the stale limit is replaced even if the pid is alive', () => {
  const dir = tempDir('state');
  fs.writeFileSync(path.join(dir, 'ui.lock'), JSON.stringify({ pid: process.pid, command: 'old', at: Date.now() - 3_600_000 }));
  acquireUiLock({ dir, command: 'read', isAlive: () => true }).release();
});

test('UI lock: of two that find one left behind, only the first takes it', () => {
  const dir = tempDir('state');
  const file = path.join(dir, 'ui.lock');
  const hold = (pid) => fs.writeFileSync(file, JSON.stringify({ pid, command: 'read', at: Date.now() }));
  hold(999_999);
  const whileTheOtherIsQuicker = (pid) => {
    if (pid === 999_999) hold(process.ppid);
    return pid !== 999_999;
  };
  assert.throws(() => acquireUiLock({ dir, command: 'send-text', isAlive: whileTheOtherIsQuicker }), { code: 'BUSY' });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.ppid);
  assert.deepEqual(fs.readdirSync(dir), ['ui.lock']);
});

test('UI lock: one that was killed while it removed an old lock is in nobody\'s way for more than a minute', () => {
  const dir = tempDir('state');
  const turn = path.join(dir, 'ui.lock.removing');
  const take = () => acquireUiLock({ dir, command: 'read', isAlive: (pid) => pid === process.pid });
  fs.writeFileSync(path.join(dir, 'ui.lock'), JSON.stringify({ pid: 999_999, command: 'old', at: Date.now() }));
  fs.mkdirSync(turn);
  assert.throws(take, { code: 'BUSY' }, 'it can still be at it');
  fs.utimesSync(turn, new Date(), new Date(Date.now() - 61_000));
  assert.throws(take, { code: 'BUSY' });
  take().release();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('UI lock: a long step refreshes it, so nobody takes it as left behind; only the holder can', () => {
  const dir = tempDir('state');
  const file = path.join(dir, 'ui.lock');
  const lock = acquireUiLock({ dir, command: 'send-files' });
  const held = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...held, at: Date.now() - 3_600_000 }));
  lock.refresh();
  assert.throws(() => acquireUiLock({ dir, command: 'read' }), { code: 'BUSY' });
  assert.deepEqual(fs.readdirSync(dir), ['ui.lock']);
  // Someone else's by now: neither refreshed nor released.
  const other = JSON.stringify({ pid: 999_999, command: 'read', at: 1 });
  fs.writeFileSync(file, other);
  lock.refresh();
  lock.release();
  assert.equal(fs.readFileSync(file, 'utf8'), other);
  fs.rmSync(file);
  lock.refresh();
  assert.equal(fs.existsSync(file), false);
});

test('lease round-trip', () => {
  const dir = tempDir('state');
  assert.equal(readLease(dir), null);
  writeLease({ lastOwnInputAt: 123.5 }, dir);
  assert.deepEqual(readLease(dir), { lastOwnInputAt: 123.5 });
});
