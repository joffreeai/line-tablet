import { parseArgs } from 'node:util';
import { addFriendCommand } from './commands/add-friend.js';
import { clearHaltCommand, resolveCommand, statusCommand } from './commands/admin.js';
import { axDumpCommand } from './commands/ax-dump.js';
import { guardCommand } from './commands/guard.js';
import { listChatsCommand } from './commands/list-chats.js';
import { openChatCommand } from './commands/open-chat.js';
import { readCommand } from './commands/read.js';
import { sendFilesCommand } from './commands/send-files.js';
import { sendTextCommand } from './commands/send-text.js';
import { LineError, errorPayload } from './errors.js';
import { systemLoad } from './load.js';
import { REPO_ROOT } from './logdir.js';
import { stateDir } from './state.js';
import { nowSeconds, sleepMs } from './time.js';

export const USAGE = `line-desktop: drive the LINE desktop app on this Mac. Every command prints one JSON object.

  guard        [--min-idle S] [--wait S] [--wake] [--keep-awake S]
  open-chat    TARGET [--expect-title T]
  list-chats   --query TEXT [--query TEXT ...]
  send-text    TARGET (--text T | --text-file F) --key K --log-dir D [--dry-run]
  send-files   TARGET --file F [--file F ...] --key K --log-dir D [--via drop|picker] [--dry-run]
  add-friend   (--id ID | --link URL) (--until-popup | --key K --log-dir D) [--profile NAME]
  read         TARGET (--log-dir D | --ocr) [--scroll-pages N] [--last N] [--screenshot]
  status       --log-dir D [--key K]
  resolve      --log-dir D --key K --outcome sent|not-sent [--note TEXT]
  clear-halt   --log-dir D
  ax-dump      [--window TITLE|INDEX] [--depth N] [--show-text] [--log-dir D]
  build-helper

TARGET is one of --chat TITLE, --id LINE_ID (@id for official accounts) or --link URL.
With --id or --link, send-text and send-files also need --expect-title (the chat title).
list-chats types each query into the chat-list search and prints the chats whose name matches
and those whose messages do, read from the screen; it opens no chat.
Commands that drive LINE also take --min-idle S (default 60), --wake (wake a sleeping
display if the Mac is unlocked), --stay (leave LINE in front) and --title-match exact|prefix.
send-files drags the files onto the chat (--via drop, the default); --via picker uses LINE's
file picker instead.
Paths not yet verified live refuse with EXPERIMENTAL unless --experimental is passed:
send-files --via picker, and add-friend for a personal account (an ID without @) without
--until-popup.
Exit status: 0 ok, 1 refused or failed (see error.code), 2 usage error.`;

const TARGET = {
  chat: { type: 'string' },
  id: { type: 'string' },
  link: { type: 'string' },
  'expect-title': { type: 'string' },
  'title-match': { type: 'string' },
};
const DRIVE = { 'min-idle': { type: 'string' }, wake: { type: 'boolean' }, stay: { type: 'boolean' } };
// Lets a command take a path that has not passed a live test yet (lib/experimental.js).
const EXPERIMENTAL = { experimental: { type: 'boolean' } };
const LOG = { 'log-dir': { type: 'string' } };

export const COMMANDS = {
  guard: {
    options: { 'min-idle': { type: 'string' }, wait: { type: 'string' }, wake: { type: 'boolean' }, 'keep-awake': { type: 'string' } },
    run: guardCommand,
    ui: true,
  },
  'open-chat': { options: { ...TARGET, ...DRIVE }, run: openChatCommand, ui: true },
  'list-chats': { options: { ...DRIVE, query: { type: 'string', multiple: true } }, run: listChatsCommand, ui: true },
  'send-text': {
    options: { ...TARGET, ...DRIVE, ...LOG, text: { type: 'string' }, 'text-file': { type: 'string' }, key: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    run: sendTextCommand,
    ui: true,
  },
  'send-files': {
    options: {
      ...TARGET,
      ...DRIVE,
      ...LOG,
      ...EXPERIMENTAL,
      file: { type: 'string', multiple: true },
      key: { type: 'string' },
      'dry-run': { type: 'boolean' },
      via: { type: 'string' },
    },
    run: sendFilesCommand,
    ui: true,
  },
  'add-friend': {
    options: { ...TARGET, ...DRIVE, ...LOG, ...EXPERIMENTAL, key: { type: 'string' }, 'until-popup': { type: 'boolean' }, profile: { type: 'string' } },
    run: addFriendCommand,
    ui: true,
  },
  read: {
    options: { ...TARGET, ...DRIVE, ...LOG, 'scroll-pages': { type: 'string' }, last: { type: 'string' }, ocr: { type: 'boolean' }, screenshot: { type: 'boolean' } },
    run: readCommand,
    ui: true,
  },
  status: { options: { ...LOG, key: { type: 'string' } }, run: statusCommand },
  resolve: { options: { ...LOG, key: { type: 'string' }, outcome: { type: 'string' }, note: { type: 'string' } }, run: resolveCommand },
  'clear-halt': { options: { ...LOG }, run: clearHaltCommand },
  'ax-dump': {
    options: { ...LOG, window: { type: 'string' }, depth: { type: 'string' }, 'show-text': { type: 'boolean' } },
    run: axDumpCommand,
    ui: true,
  },
};

const NUMBERS = { 'min-idle': [0, 3600], wait: [0, 3600], 'keep-awake': [1, 7200], 'scroll-pages': [0, 50], last: [1, 100_000], depth: [1, 40] };

function camel(k) {
  return k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

// Parse argv for one command into camelCase options; numbers are checked here.
export function parseCommand(argv) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || name === '-h') return { name: 'help' };
  if (name === 'build-helper') return { name };
  const spec = COMMANDS[name];
  if (!spec) throw new LineError('USAGE', `unknown command: ${name}`);
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options: spec.options, strict: true, allowPositionals: false }));
  } catch (e) {
    throw new LineError('USAGE', e.message);
  }
  const opts = {};
  for (const [k, v] of Object.entries(values)) {
    if (NUMBERS[k]) {
      const n = Number(v);
      const [lo, hi] = NUMBERS[k];
      if (!Number.isFinite(n) || n < lo || n > hi) throw new LineError('USAGE', `--${k} must be a number from ${lo} to ${hi}`);
      opts[camel(k)] = n;
    } else {
      opts[camel(k)] = v;
    }
  }
  if (opts.titleMatch !== undefined && !['exact', 'prefix'].includes(opts.titleMatch)) {
    throw new LineError('USAGE', '--title-match must be exact or prefix');
  }
  return { name, opts, spec };
}

const OLDEST_NODE = 22; // as package.json says

// An older one would stop somewhere in the middle, with words that say nothing.
export function requireNode(version = process.versions.node) {
  if (Number.parseInt(version, 10) < OLDEST_NODE) throw new LineError('NODE_TOO_OLD', `this needs Node ${OLDEST_NODE} or newer, and was run with ${version}`);
}

export function defaultContext() {
  return {
    ui: null,
    stateDir: stateDir(),
    repoRoot: REPO_ROOT,
    git: undefined,
    now: nowSeconds,
    sleep: sleepMs,
    // How busy the Mac is, for guard's output and the send log (lib/load.js).
    load: systemLoad,
  };
}

async function macUI() {
  const { MacUI } = await import('./macos/ui.js');
  return new MacUI();
}

// Returns the exit status. `ctx` and `makeUI` are injectable for tests.
export async function main(argv, { stdout = process.stdout, ctx = defaultContext(), makeUI = macUI, platform = process.platform } = {}) {
  let parsed;
  let result;
  let status = 0;
  try {
    parsed = parseCommand(argv);
    if (parsed.name === 'help') {
      stdout.write(`${USAGE}\n`);
      return 0;
    }
    requireNode();
    if (parsed.name === 'build-helper') {
      if (platform !== 'darwin') throw new LineError('UNSUPPORTED_PLATFORM', 'the helper builds on macOS only');
      const { helperPath } = await import('./macos/helper.js');
      const helper = helperPath();
      (await makeUI()).readyOcr();
      result = { ok: true, helper };
    } else {
      if (parsed.spec.ui) {
        if (platform !== 'darwin') throw new LineError('UNSUPPORTED_PLATFORM', 'LINE is driven on macOS only');
        ctx = { ...ctx, ui: ctx.ui ?? (await makeUI()) };
      }
      result = parsed.spec.run(ctx, parsed.opts);
    }
    if (!result.ok) status = 1;
  } catch (e) {
    const error = errorPayload(e);
    result = { ok: false, error };
    status = error.code === 'USAGE' ? 2 : 1;
  }
  stdout.write(`${JSON.stringify({ command: parsed?.name ?? argv[0] ?? null, ...result }, null, 2)}\n`);
  return status;
}
