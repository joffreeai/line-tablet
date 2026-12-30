import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { COMMANDS as TABLET, USAGE as TABLET_HELP, parse } from '../lib/android/cli.js';
import { hostOf } from '../lib/android/host.js';
import { LINE_CERTIFICATES } from '../lib/android/setup.js';
import { WORDS } from '../lib/android/sign-in-page.js';
import { COMMANDS as DESKTOP, USAGE as DESKTOP_HELP, parseCommand } from '../lib/cli.js';
import { CODES } from '../lib/errors.js';
import { REPO_ROOT } from '../lib/logdir.js';
import { blocksOf } from './helpers/guide.js';

// Anyone can read this repository. So its files hold nothing about a person or one set-up, and its texts say what the
// code does.

const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

// Every file that git has here, or would take.
const FILES = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: REPO_ROOT, encoding: 'utf8' })
  .stdout.split('\0')
  .filter((file) => file && fs.existsSync(path.join(REPO_ROOT, file)));
const PICTURES = FILES.filter((file) => file.endsWith('.png'));
const TEXTS = FILES.filter((file) => !PICTURES.includes(file)).map((file) => [file, read(file)]);
const GUIDES = TEXTS.filter(([file]) => file.endsWith('.md'));

// --- fit for everybody ---

// In pieces, or this file would hold what it looks for.
const COMPANY = ['joff', 'ree'].join('');
const PRIVATE = [
  ['the home folder of a person', /(?:\/(?:Users|home)\/|\\Users\\+)(?!(?:me|sample)\b)\w/, ['/Us', 'ers/anna/x']],
  ['the id of a thread', /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/, ['01234567-89ab-', '4cde-8f01-23456789abcd']],
  ['the key of an issue', /\b(?!(?:UTF|SHA)-)[A-Z]{2,}-\d+\b/, ['AB', 'C-12']],
  ['an email address', /[\w.%+-]+@(?!example\.com\b)[a-z0-9-]+(?:\.[a-z0-9-]+)+/i, ['anna@', 'company.io']],
  ['a phone number', /(?:\+886[ -]?|\b0)9\d{2}[ -]?\d{3}[ -]?\d{3}\b/, ['09', '12-345-678']],
  ['another repository of the company', new RegExp(`${COMPANY}ai/(?!line-tablet(?![\\w-]))`, 'i'), [COMPANY, 'ai/line-tablet-2']],
];

test('no file holds anything private', () => {
  assert.ok(FILES.includes('README.md') && FILES.includes('lib/errors.js') && FILES.includes('test/docs.test.js'));
  // More that must not be here, one regular expression a line, in a file that git ignores.
  const own = fs.existsSync(path.join(REPO_ROOT, '.private-names')) ? read('.private-names').split(/\r?\n/).filter(Boolean) : [];
  for (const [file, text] of TEXTS) {
    for (const [what, pattern] of PRIVATE) assert.equal(text.match(pattern)?.[0], undefined, `${file} holds ${what}`);
    own.forEach((name, i) => assert.ok(!new RegExp(name).test(text), `${file} holds what line ${i + 1} of .private-names forbids`));
  }
});

test('each of these patterns finds what it is for', () => {
  for (const [what, pattern, sample] of PRIVATE) assert.match(sample.join(''), pattern, what);
});

test('every LINE ID and link is an invented one', () => {
  const INVENTED = /^(?:shop|sample|some\.user$|new$|gone$|lee$|kim$|AbCdEf|a%2Fb$)/;
  for (const [file, text] of TEXTS) {
    for (const [, id] of text.matchAll(/(?:ti\/p\/(?:%40|[@~])?|["'`][@~])([a-z0-9][\w.%-]+)/gi)) assert.match(id, INVENTED, file);
  }
});

test("the company's name stands only where it belongs", () => {
  const repository = new RegExp(`${COMPANY}ai/line-tablet`, 'gi');
  for (const [file, text] of TEXTS) {
    if (['LICENSE', 'README.md', 'README.zh-TW.md'].includes(file)) continue;
    assert.doesNotMatch(text.replaceAll(repository, ''), new RegExp(COMPANY, 'i'), file);
  }
});

// A PNG file is made of parts. What a program notes about a picture, such as who made it, is in a part of its own.
function partsOf(png) {
  const kinds = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) kinds.push(png.toString('latin1', at + 4, at + 8));
  return kinds;
}

test('a picture holds nothing but the picture', () => {
  assert.deepEqual(PICTURES, ['docs/images/architecture.png', 'docs/images/architecture.zh-TW.png']);
  for (const file of PICTURES) {
    const kinds = new Set(partsOf(fs.readFileSync(path.join(REPO_ROOT, file))));
    assert.deepEqual([...kinds], ['IHDR', 'IDAT', 'IEND'], file);
  }
});

// --- the texts among themselves ---

test('both READMEs have the same parts, links, code and numbers', () => {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [english, chinese] = ['README.md', 'README.zh-TW.md'].map((file) => {
    const text = read(file)
      .replace('architecture.zh-TW.png', 'architecture.png')
      .replace(new RegExp(`\\b(?:${MONTHS.join('|')}) (?=\\d{4})`, 'g'), (month) => `${MONTHS.indexOf(month.trim()) + 1} `);
    const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map(([, to]) => to.replace(/^#.+/, '#')).filter((to) => !to.startsWith('README'));
    return {
      lines: text.split('\n').map((line) => /^(?:#+ |- |\d+\. |> |\||!\[|\[!\[|$)/.exec(line)?.[0] ?? 'words'),
      links: links.sort(),
      code: text.match(/`[^`]+`/g).sort(),
      numbers: [...new Set(text.match(/\d+(?:\.\d+)*/g))].sort(),
    };
  });
  assert.deepEqual(chinese, english);
});

test('the links and the names of files lead somewhere', () => {
  const headingsOf = (text) =>
    [...text.matchAll(/^#+ (.+)$/gm)].map(([, heading]) => heading.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-'));
  for (const [file, text] of GUIDES) {
    for (const [, name] of text.matchAll(/`((?:bin|docs|lib|native|test|\.github)\/[\w./-]*|[A-Z]+\.md)`/g)) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, name)), `${file} names ${name}`);
    }
    for (const [, to, heading] of text.matchAll(/\]\((?!https?:)([^)#]*)(?:#([^)]+))?\)/g)) {
      const target = to ? path.join(path.dirname(file), to) : file;
      assert.ok(fs.existsSync(path.join(REPO_ROOT, target)), `${file} links to ${to}`);
      if (heading) assert.ok(headingsOf(read(target)).includes(heading), `${file} links to ${to}#${heading}`);
    }
  }
});

test('the set-up has its steps in order, and each says when it is done', () => {
  const parts = read('docs/setup.md').split(/^## /m);
  const steps = parts.filter((part) => /^\d/.test(part));
  assert.deepEqual(steps.map((step) => Number.parseInt(step, 10)), [1, 2, 3, 4, 5, 6]);
  for (const part of [...steps, parts.find((it) => it.startsWith('Before you start'))]) assert.match(part, /\*\*Done when\*\*/, part.split('\n')[0]);
});

test('SKILL.md begins with the name of its folder, and with when to use it', () => {
  const [, name, description] = read('SKILL.md').match(/^---\nname: (.+)\ndescription: "(.+)"\n---\n/);
  assert.equal(name, 'line-tablet');
  assert.ok(description.length <= 1024, `${description.length} characters`); // the most that an agent takes
});

// --- the texts and the code ---

// What stands in a line of a shell: "two words" is one, and # begins a remark.
const wordsOf = (line) => [...line.replace(/\s#.*$/, '').matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain);

test('every command that a text names is there, with its options', () => {
  const programs = { 'line-tablet': TABLET, 'line-desktop': DESKTOP };
  const without = { 'line-tablet': ['help'], 'line-desktop': ['help', 'build-helper'] }; // options
  for (const [file, text] of GUIDES) {
    for (const [, program, command, rest] of text.matchAll(/(?:`|^)(line-tablet|line-desktop) ([a-z-]+)([^`\n]*)/gm)) {
      const { options } = programs[program][command] ?? {};
      assert.ok(options || without[program].includes(command), `${file} names ${program} ${command}`);
      for (const [, option] of rest.replace(/#.*/, '').matchAll(/--([a-z-]+)/g)) assert.ok(options[option], `${file}: ${program} ${command} --${option}`);
    }
    for (const [, block] of text.matchAll(/^```\w+\n(.+?)^```$/gms)) {
      for (const line of block.split('\n')) {
        const [program, command, ...args] = wordsOf(line);
        if (program === 'line-tablet') assert.doesNotThrow(() => parse(command, args), `${file}: ${line}`);
        if (program === 'line-desktop') assert.doesNotThrow(() => parseCommand([command, ...args]), `${file}: ${line}`);
      }
    }
  }
});

test('the help of each program names every command and option', () => {
  for (const [commands, help] of [[TABLET, TABLET_HELP], [DESKTOP, DESKTOP_HELP]]) {
    for (const [command, { options }] of Object.entries(commands)) {
      assert.match(help, new RegExp(`^  ${command} `, 'm'));
      for (const option of Object.keys(options)) assert.match(help, new RegExp(`--${option}\\b`), `${command} --${option}`);
    }
  }
});

test('every error code that a text names is there', () => {
  const others = /^(?:[A-Z]+_HOME|EPERM|INSTALL_FAILED_VERSION_DOWNGRADE)$/; // of the system, and of Android
  const code = TEXTS.filter(([file]) => /^(?:lib|test)\//.test(file)).map(([, text]) => text).join('\n');
  for (const [file, text] of GUIDES) {
    for (const [, name] of text.matchAll(/`([A-Z][A-Z_]{3,})`/g)) {
      assert.ok(CODES[name] || others.test(name) || new RegExp(`\\b${name}\\b`).test(code), `${file} names ${name}`);
    }
  }
});

test('an error leads to a step, a heading and a page that are there', () => {
  const guide = read('docs/setup.md');
  for (const [code, { action }] of Object.entries(CODES)) {
    for (const [name] of action.matchAll(/(?:docs|lib)\/[\w./-]+\.(?:md|js)/g)) assert.ok(fs.existsSync(path.join(REPO_ROOT, name)), `${code}: ${name}`);
    for (const [, step] of action.matchAll(/step (\d)/g)) assert.match(guide, new RegExp(`^## ${step}\\. `, 'm'), code);
    if (action.includes('under "')) assert.match(guide, new RegExp(`^## ${action.match(/under "([^"]+)"/)[1]}$`, 'm'), code);
  }
});

test('every error code is in use', () => {
  const code = TEXTS.filter(([file]) => file.startsWith('lib/') && file !== 'lib/errors.js').map(([, text]) => text).join('\n');
  for (const name of Object.keys(CODES)) assert.ok(code.includes(`'${name}'`), name);
});

test('the set-up installs what the program looks for, where it looks', () => {
  const env = { LOCALAPPDATA: '$env:LOCALAPPDATA', SystemRoot: 'C:/Windows' };
  const blocks = blocksOf("2. Install Android's tools");
  for (const [i, [platform, arch]] of [['darwin', 'arm64'], ['linux', 'x64'], ['win32', 'x64']].entries()) {
    const { sdk, image } = hostOf({ platform, arch, env, home: '$HOME' });
    assert.ok(blocks[i].includes(` "${image.replaceAll('/', ';')}"`), platform);
    assert.ok(blocks[i].replaceAll('\\', '/').includes(sdk.replaceAll('\\', '/')), platform);
  }
});

test('the page for signing in has the same names of buttons as the set-up', () => {
  const names = [...WORDS.zh.refused.matchAll(/「[^」]+」/g)].map(String);
  assert.equal(names.length, 3);
  for (const name of names) assert.ok(read('docs/setup.md').includes(name), name);
});

test('the guides name every file of the tablet', () => {
  const guide = read('docs/how-it-works.md');
  for (const file of FILES.filter((it) => it.startsWith('lib/android/'))) assert.ok(guide.includes(`\`${file}\``), file);
});

// The number that a constant has in the code.
const valueOf = (file, pattern) => Number(read(file).match(pattern)[1].replaceAll('_', ''));

test('the numbers in the texts are those of the code', () => {
  const constant = (file, name) => valueOf(file, new RegExp(`\\b${name} = ([\\d_]+);`));
  const device = 'lib/android/device.js';
  const [toBackground, toOff] = read(device).match(/WATCH_STEPS = 'sleep (\d+);.*sleep (\d+);/).slice(1).map(Number);
  const [macRam, otherRam] = [['darwin', 'arm64'], ['linux', 'x64']].map(([platform, arch]) => hostOf({ platform, arch, env: {}, home: '' }).ram / 1024);
  const inWords = ['none', 'one', 'two', 'three', 'four'];

  // What the code says, and the words around it in the texts: # stands for the number.
  for (const [number, said] of [
    [constant('lib/cli.js', 'OLDEST_NODE'), {
      'README.md': 'Node # or newer',
      'README.zh-TW.md': 'Node # 以上版本',
      'docs/setup.md': '`node --version` says # or newer',
      'AGENTS.md': 'Plain JavaScript for Node #',
      'CONTRIBUTING.md': 'They need Node # or newer',
      'package.json': '"node": ">=#"',
      '.github/workflows/test.yml': 'node: [#, ',
    }],
    [valueOf('.github/workflows/test.yml', /node: \[\d+, (\d+)\]/), { 'CONTRIBUTING.md': 'with Node 22 and #' }],
    [toBackground / 60, { 'docs/how-it-works.md': 'after # minutes without a sign of life' }],
    [(toBackground + toOff) / 60, {
      'README.md': 'off after # minutes without one',
      'README.zh-TW.md': '# 分鐘沒有指令就自己關機',
      'SKILL.md': 'turns itself off after # minutes without a command',
      'docs/how-it-works.md': 'After # minutes it turns the tablet off',
      'docs/security.md': 'turns itself off # minutes after the last command',
      'lib/android/cli.js': 'by itself after # minutes without a command',
    }],
    [constant(device, 'START_OR_STOP_MS') / 60_000, {
      'docs/how-it-works.md': 'not over after # minutes',
      'docs/troubleshooting.md': 'took more than # minutes',
    }],
    [constant('lib/android/commands.js', 'RENEW_MS') / 1000, { 'docs/how-it-works.md': 'after # seconds without an answer' }],
    [constant('lib/android/commands.js', 'ONLINE_MS') / 60_000, { 'docs/how-it-works.md': 'After # minutes it gives up' }],
    [constant('lib/android/cli.js', 'TURN_S') / 60, {
      'SKILL.md': 'waits for its turn, # minutes at most',
      'lib/android/cli.js': 'waits for its turn, up to # minutes',
    }],
    [constant('lib/android/line.js', 'READING') / 60, {
      'SKILL.md': 'reading back took more than # minutes',
      'docs/how-it-works.md': 'stops after # minutes of reading back',
    }],
    [constant('lib/android/line.js', 'LONGEST_VIDEO') / 60, {
      'SKILL.md': 'of up to # minutes plays in the chat',
      'docs/how-it-works.md': 'no video of more than # minutes',
      'lib/android/cli.js': 'A video of up to # minutes plays in the chat',
    }],
    [constant('lib/android/line.js', 'MORE_PAGES'), { 'docs/how-it-works.md': 'up to # more pages' }],
    [constant('lib/android/line.js', 'LOOKS'), { 'docs/how-it-works.md': 'seconds and # looks' }],
    [constant('lib/android/rows.js', 'NEAR'), { 'docs/how-it-works.md': 'to within # pixels' }],
    [constant('lib/android/rows.js', 'TELLING'), { 'docs/how-it-works.md': 'more than # characters' }],
    [constant('lib/commands/list-chats.js', 'MAX_QUERIES'), { 'SKILL.md': 'finds for each, at most #' }],
    [valueOf('lib/android/commands.js', /opts\.limit \?\? (\d+)/), { 'SKILL.md': 'the first # chats' }],
    [valueOf('lib/android/commands.js', /opts\.last \?\? (\d+)/), { 'SKILL.md': '# without --last' }],
    [valueOf('lib/commands/read.js', /opts\.last \?\? (\d+)/), { 'docs/mac-app.md': 'the newest # `messages`' }],
    [valueOf('lib/commands/guard.js', /opts\.minIdle \?\? (\d+)/), { 'docs/mac-app.md': 'nobody has touched it for # seconds' }],
    [constant('lib/android/sign-in.js', 'MAX_CODES'), { 'docs/troubleshooting.md': 'LINE has made # codes' }],
    [inWords[valueOf('lib/android/sign-in-page.js', /giveUp: ([\d_]+)/) / 60_000], { 'docs/troubleshooting.md': 'no answer for # minutes' }],
    [inWords[LINE_CERTIFICATES.length], { 'docs/security.md': 'by one of the # certificates' }],
    [otherRam, { 'docs/how-it-works.md': 'gets # GB of memory there' }],
    [macRam, { 'docs/how-it-works.md': 'and # GB on a Mac' }],
  ]) {
    for (const [file, words] of Object.entries(said)) {
      const now = words.replace('#', number);
      assert.ok(read(file).includes(now), `${file} doesn't say "${now}"`);
    }
  }
});
