import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../lib/logdir.js';

// The blocks of commands in one part of docs/setup.md, as they stand there and in that order.
export function blocksOf(heading) {
  const guide = fs.readFileSync(path.join(REPO_ROOT, 'docs/setup.md'), 'utf8');
  const [part] = guide.split(`\n## ${heading}\n`)[1].split('\n## ');
  return [...part.matchAll(/^```\w+\n(.+?)\n```$/gms)].map(([, commands]) => commands);
}
