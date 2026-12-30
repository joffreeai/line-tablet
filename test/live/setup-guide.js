import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT } from '../../lib/logdir.js';
import { blocksOf } from '../helpers/guide.js';

// Goes through docs/setup.md on a computer that has nothing of it yet, with the commands as they stand there. It ends
// before step 4, because LINE's package may not be passed on. Only for Linux and Windows, and only for a machine that is
// thrown away afterwards: .github/workflows/test.yml runs it.

if (!process.env.CI) throw new Error('This is only for a machine that is thrown away afterwards.');

const isWindows = process.platform === 'win32';
const skill = path.join(os.homedir(), '.agents/skills/line-tablet');

// GitHub's machines have Android's tools already, and these variables lead to them.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ANDROID_')));

function run(program, args) {
  const begin = Date.now();
  const { error, status, stdout, stderr } = spawnSync(program, args, { env, encoding: 'utf8', maxBuffer: 2 ** 28, timeout: 20 * 60_000 });
  if (error) throw error;
  const said = `${stdout}${stderr}`.split(/\r?\n/).map((line) => line.split('\r').at(-1)).join('\n').trim(); // a progress bar only at its end
  console.log(`\n$ ${program} ${args.join(' ')}\n${said}\n(exit ${status}, ${Math.round((Date.now() - begin) / 1000)} s)`);
  return { status, stdout, stderr };
}

// An agent has one of these.
const SHELLS = isWindows ? ['powershell', 'pwsh'] : ['bash', 'sh'];
const inShell = (shell, commands) => run(shell, isWindows ? ['-NoProfile', '-Command', commands] : ['-c', commands]);
const lineTablet = (...args) => run(process.execPath, [path.join(skill, 'bin/line-tablet'), ...args]).stdout;
const answerOf = (...args) => JSON.parse(lineTablet(...args));
const goOnAt = (code) => assert.equal(answerOf('list-chats', '--limit', '1').error?.code, code); // as "Where to go on" says

// The ports of the tablet and of adb on which something can come in.
function openPorts() {
  if (isWindows) {
    const list = 'Get-NetTCPConnection -State Listen | ForEach-Object { "$((Get-Process -Id $_.OwningProcess).ProcessName) $($_.LocalAddress)" }';
    return inShell('powershell', list).stdout.split(/\r?\n/).filter((line) => /^(?:adb|emulator|netsim|qemu)/.test(line));
  }
  // In a container nothing else is running. 0A is a port that waits for somebody.
  const rows = ['tcp', 'tcp6'].flatMap((name) => fs.readFileSync(`/proc/net/${name}`, 'utf8').split('\n').slice(1));
  return rows.map((row) => row.trim().split(/\s+/)).filter((row) => row[3] === '0A').map((row) => row[1].split(':')[0]);
}
const THIS_COMPUTER = /(?: 127\.0\.0\.1| ::1|^0100007F|^0{24}01000000|^0{16}FFFF00000100007F)$/;

// Before you start
if (isWindows) {
  const [, isOn, turnOn] = blocksOf('Before you start');
  inShell('powershell', turnOn);
  assert.equal(inShell('powershell', isOn).stdout.trim(), '1');
}
assert.equal(run('git', ['--version']).status, 0);
assert.ok(Number(run('java', ['-version']).stderr.match(/version "(\d+)/)[1]) >= 17);

// Step 1: a copy in place of the clone, which would bring the last version and not this one.
fs.cpSync(REPO_ROOT, skill, { recursive: true });
inShell(SHELLS[0], blocksOf('1. Get the program')[isWindows ? 2 : 1]);
assert.ok(fs.existsSync(path.join(os.homedir(), '.claude/skills/line-tablet/SKILL.md')));
assert.match(lineTablet('help'), /^line-tablet: /);

// Step 2, in both shells: "They can be run twice without harm."
goOnAt('TABLET_TOOLS_MISSING');
for (const shell of SHELLS) {
  const { stdout } = inShell(shell, blocksOf("2. Install Android's tools")[isWindows ? 2 : 1]);
  assert.match(stdout, isWindows ? /WHPX\([\d.]+\) is installed and usable\./ : /KVM \(version \d+\) is installed and usable\./);
}

// Step 3
goOnAt('TABLET_MISSING');
assert.equal(answerOf('create').ok, true);
goOnAt('TABLET_NO_LINE');

// "Its ports are open to this computer only", says docs/security.md.
const ports = openPorts();
assert.ok(ports.length >= 3, `only ${ports.length} ports found`);
for (const port of ports) assert.match(port, THIS_COMPUTER);

for (const command of ['stop', 'start', 'stop']) assert.equal(answerOf(command).ok, true);
