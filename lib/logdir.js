import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LineError } from './errors.js';

// Logs and chat text go only to a folder the caller names, never into this repo, and
// never into a tracked part of a git repo (use a git-ignored _private/ folder).

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function inside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function realOrResolved(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// Returns the absolute log dir, created with mode 0700. `git` is injectable for tests.
export function prepareLogDir(dir, { repoRoot = REPO_ROOT, git = runGit } = {}) {
  if (!dir) throw new LineError('LOG_DIR_REQUIRED', 'this command needs --log-dir');
  const abs = path.resolve(dir);
  if (inside(realOrResolved(abs), realOrResolved(repoRoot))) {
    throw new LineError('LOG_DIR_IN_REPO', `the log dir is inside this tool's own folder: ${abs}`);
  }
  fs.mkdirSync(abs, { recursive: true, mode: 0o700 });
  const exposed = gitExposed(abs, { git });
  if (exposed) throw new LineError('LOG_DIR_NOT_IGNORED', `git does not ignore ${abs}`, { repo: exposed.repo });
  return abs;
}

// Would a new file in dir end up in a git repo? { repo } when dir is inside a work tree and git
// does not ignore a file there; false otherwise.
export function gitExposed(dir, { git = runGit } = {}) {
  const top = git(['-C', dir, 'rev-parse', '--show-toplevel']);
  if (top.status !== 0) return false;
  const probe = path.join(dir, 'line-tablet-ignore-check');
  const ignored = git(['-C', dir, 'check-ignore', '-q', '--no-index', probe]);
  return ignored.status === 0 ? false : { repo: top.stdout.trim() };
}

function runGit(args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.error) return { status: 1, stdout: '', stderr: String(r.error.message) };
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// File names written to the log dir: time first (to the millisecond), so they sort and two
// calls in one second do not collide; no chat names in them.
export function stampedName(prefix, ext, date = new Date()) {
  const t = date.toISOString().replace(/[-:]/g, '').replace('.', '-');
  return `${prefix}-${t}.${ext}`;
}
