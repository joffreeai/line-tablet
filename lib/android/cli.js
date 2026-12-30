import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultContext, requireNode } from '../cli.js';
import { LineError, errorPayload } from '../errors.js';
import { prepareLogDir } from '../logdir.js';
import { acquireUiLock } from '../state.js';
import { addFriend, clearHalt, listChats, read, resolve, sendFiles, sendText, status } from './commands.js';
import { Device } from './device.js';
import { createTablet, installLine, startAndWait } from './setup.js';
import { serveSignIn } from './sign-in-page.js';
import { SignIn } from './sign-in.js';

export const USAGE = `line-tablet: read and send in LINE, through its Android app on a virtual tablet on this computer. It
works at any time, also while somebody uses the computer or it is locked. Every command prints one JSON object.

  list-chats   [--query TEXT ...] [--limit N]   the newest chats, or what LINE's search finds; opens none
  read         TARGET [--last N] [--screenshot --log-dir D]
  send-text    TARGET (--text T | --text-file F) --key K --log-dir D [--dry-run]
  send-files   TARGET --file F [--file F ...] --key K --log-dir D [--inline] [--dry-run]
  add-friend   (--id ID | --link URL) (--until-popup | --key K --log-dir D)
  resolve      --log-dir D --key K --outcome sent|not-sent [--note TEXT]
  clear-halt   --log-dir D

  status       [--log-dir D [--key K]]
  start        turn the tablet on and wait until it is ready: every command that needs it does so by itself
  stop         turn it off: it does so by itself after 10 minutes without a command
  create       create the virtual tablet and set its initial settings
  install      --from PATH   check that a package is LINE's own, and install or update LINE from it: an .apk, .xapk,
               .apkm or .apks file, or a folder
  sign-in      [--port N] [--log-dir D]   print a link to a page where the user scans LINE's code; waits until LINE is signed in

TARGET is one of --chat TITLE, --id LINE_ID (@id for official accounts) or --link URL.
With --id or --link, send-text and send-files also need --expect-title (the chat title).
send-files sends each file under its own name. A video of up to 5 minutes plays in the chat, and with --inline a
photo shows there.
One command works at a time: the next one waits for its turn, up to 5 minutes. --log-dir also gets a picture of the
screen when something goes wrong, so list-chats and read take it too.
The tablet has only the messages since two weeks before it was signed in.
On Windows a message comes from --text-file, because the shells there can change one given with --text.
Not verified live yet, so it needs --experimental: add-friend without --until-popup, and on Linux and Windows
also send-text and send-files, except with --dry-run.
Exit status: 0 ok, 1 refused or failed (see error.code), 2 usage error.`;

const text = { type: 'string' };
const flag = { type: 'boolean' };
const many = { type: 'string', multiple: true };
const target = { chat: text, id: text, link: text, 'expect-title': text };
const send = { ...target, 'log-dir': text, key: text, 'dry-run': flag, experimental: flag };

const LOCK_MS = 24 * 60 * 60 * 1000; // a lock is stale only when its process is gone: a big upload can take an hour
const TURN_S = 300; // how long a command waits for the one before it

// `touches`: the command does something with the tablet, so no other one may at the same time.
export const COMMANDS = {
  'list-chats': { options: { query: many, limit: text, 'log-dir': text }, touches: true, run: listChats },
  read: { options: { ...target, last: text, screenshot: flag, 'log-dir': text }, touches: true, run: read },
  'send-text': { options: { ...send, text, 'text-file': text }, touches: true, run: sendText },
  'send-files': { options: { ...send, file: many, inline: flag }, touches: true, run: sendFiles },
  'add-friend': { options: { ...target, 'log-dir': text, key: text, 'until-popup': flag, experimental: flag }, touches: true, run: addFriend },
  resolve: { options: { 'log-dir': text, key: text, outcome: text, note: text }, run: resolve },
  'clear-halt': { options: { 'log-dir': text }, run: clearHalt },
  status: { options: { 'log-dir': text, key: text }, run: status },
  start: { options: {}, touches: true, run: async ({ device }) => ({ ok: true, ...(await startAndWait(device)) }) },
  stop: { options: {}, touches: true, run: ({ device }) => ({ ok: true, stopped: device.stop() }) },
  create: { options: {}, touches: true, run: async ({ device }) => ({ ok: true, ...(await createTablet(device)) }) },
  install: {
    options: { from: text },
    touches: true,
    async run({ device }, { from }) {
      if (!from) throw new LineError('USAGE', 'install needs --from PATH');
      return { ok: true, ...(await installLine(device, from)) };
    },
  },
  'sign-in': {
    options: { port: text, 'log-dir': text },
    touches: true,
    async run({ device, now, sleep }, opts) {
      const logDir = opts.logDir ? prepareLogDir(opts.logDir) : null;
      const signIn = new SignIn(device, { logDir });
      if (signIn.isDone({ now, sleep })) return { ok: true, status: 'signed-in' };
      device.check(); // the page can't say what is missing
      const view = await serveSignIn(signIn, {
        port: opts.port ?? 0,
        onUrl: (url) => process.stderr.write(`${url}\n`),
      });
      return { ok: true, status: view.step };
    },
  },
};

const NUMBERS = { port: [0, 65535], limit: [1, 500], last: [1, 1000] };

export function parse(name, args) {
  const spec = COMMANDS[name];
  if (!spec) throw new LineError('USAGE', `unknown command: ${name}`);
  let values;
  try {
    ({ values } = parseArgs({ args, options: spec.options, strict: true, allowPositionals: false }));
  } catch (e) {
    throw new LineError('USAGE', e.message);
  }
  const opts = {};
  for (const [option, value] of Object.entries(values)) {
    const [low, high] = NUMBERS[option] ?? [];
    if (high && !(/^\d{1,5}$/.test(value) && value >= low && value <= high)) {
      throw new LineError('USAGE', `--${option} needs a whole number from ${low} to ${high}, not ${JSON.stringify(value)}`);
    }
    opts[option.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = high ? Number(value) : value;
  }
  return { spec, opts };
}

// The lock that one command at a time holds.
function takeTurn({ stateDir, now, sleep }, command) {
  const end = now() + TURN_S;
  for (;;) {
    try {
      return acquireUiLock({ dir: path.join(stateDir, 'tablet'), command, staleMs: LOCK_MS });
    } catch (e) {
      if (e.code !== 'BUSY' || now() >= end) throw e;
      sleep(1000);
    }
  }
}

export async function main(argv, { stdout = process.stdout, device, ctx = defaultContext() } = {}) {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || name === '-h') {
    stdout.write(`${USAGE}\n`);
    return 0;
  }
  let result;
  let lock;
  try {
    const { spec, opts } = parse(name, rest);
    requireNode();
    device ??= new Device();
    if (spec.touches) lock = takeTurn(ctx, `line-tablet ${name}`);
    result = await spec.run({ ...ctx, device }, opts);
  } catch (e) {
    result = { ok: false, error: errorPayload(e) };
  } finally {
    lock?.release();
  }
  stdout.write(`${JSON.stringify({ command: name, ...result }, null, 2)}\n`);
  if (result.ok) return 0;
  return result.error.code === 'USAGE' ? 2 : 1;
}
