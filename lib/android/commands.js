import { clearHaltCommand, resolveCommand, statusCommand } from '../commands/admin.js';
import { prepareSend, requireExpectTitle, runAttempt } from '../commands/common.js';
import { MAX_QUERIES } from '../commands/list-chats.js';
import { loadFiles } from '../commands/send-files.js';
import { loadText } from '../commands/send-text.js';
import { LineError } from '../errors.js';
import { requireVerified } from '../experimental.js';
import { prepareLogDir } from '../logdir.js';
import { parseTarget, targetLabel } from '../targets.js';
import { normalizeTitle } from '../text.js';
import { waitUntil } from '../time.js';
import { LONGEST_VIDEO, Line } from './line.js';
import { whenOf } from './rows.js';
import { startAndWait } from './setup.js';

// line-tablet's commands that drive LINE. Each checks its arguments and the send log first, so that a
// mistake, or a message that has gone out, never starts the tablet. The log and its keys are those of
// `line-desktop`: what one of the two has sent is a duplicate for the other.

const ONLINE_MS = 120_000; // after a start it takes some 10 s
const RENEW_MS = 30_000;
const PHOTO = /\.(png|jpe?g)$/i;

const logDirOf = (ctx, opts) => (opts.logDir ? prepareLogDir(opts.logDir, { repoRoot: ctx.repoRoot, git: ctx.git }) : null);

// Waits for the internet. When it does not come by itself, the tablet's Wi-Fi is turned off and on, once.
function goOnline({ device, now, sleep }) {
  const isOnline = (timeoutMs) => waitUntil(() => device.isOnline(), { timeoutMs, now, sleep });
  if (isOnline(RENEW_MS)) return;
  device.renewWifi();
  if (!isOnline(ONLINE_MS - RENEW_MS)) throw new LineError('TABLET_OFFLINE', 'the tablet has no internet');
}

// Runs `use` with LINE on the tablet, which is started if it is off. It stays on for the next command, for a while.
async function withLine(ctx, opts, use) {
  const { device, now, sleep } = ctx;
  const logDir = logDirOf(ctx, opts);
  await startAndWait(device);
  device.setClock();
  if (!device.lineVersion()) throw new LineError('TABLET_NO_LINE', 'LINE is not installed on the tablet');
  goOnline(ctx);
  const line = new Line(device, { logDir, now, sleep });
  try {
    return { ok: true, ...use(line) };
  } finally {
    line.leave();
  }
}

function targetOf(opts) {
  const target = parseTarget(opts);
  if (target.kind === 'title' && opts.expectTitle) throw new LineError('USAGE', '--expect-title goes with --id or --link; --chat is the title already');
  return target;
}

function open(line, target, opts) {
  return target.kind === 'title' ? line.openByTitle(target.title) : line.openByLink(target.url, normalizeTitle(opts.expectTitle));
}

// The chats with their last message, the newest first, or what LINE's search finds for each query.
// It opens no chat, so nothing is marked as read.
export async function listChats(ctx, opts) {
  const queries = [...new Set((opts.query ?? []).map(normalizeTitle).filter(Boolean))];
  if (opts.query && !queries.length) throw new LineError('USAGE', '--query needs some text');
  if (queries.length > MAX_QUERIES) throw new LineError('USAGE', `list-chats takes at most ${MAX_QUERIES} queries at a time`);
  const chat = (today) => ({ top, bottom, center, when, ...row }) => ({ ...row, ...(when ? whenOf(when, today) : {}) });
  return withLine(ctx, opts, (line) => {
    if (!queries.length) return line.withinOneDay((today) => ({ chats: line.recentChats(opts.limit ?? 20).map(chat(today)) }));
    const results = queries.map((query) => {
      line.search(query);
      const found = (tab) => line.results(tab).rows.map(chat());
      return { query, chats: found('Chats'), messages: found('Messages'), friends: found('Friends') };
    });
    return { results };
  });
}

// The newest messages of a chat. Opening it marks its messages as read, on the phone too, so an error after that
// still says which chat it was, and how many were unread.
export async function read(ctx, opts) {
  const target = targetOf(opts);
  if (opts.screenshot && !opts.logDir) throw new LineError('LOG_DIR_REQUIRED', '--screenshot needs --log-dir for the picture');
  return withLine(ctx, opts, (line) => {
    const chat = open(line, target, opts);
    try {
      const picture = opts.screenshot && line.toNewest() ? line.picture() : {};
      return { chat, ...picture, ...line.messages(opts.last ?? 20) };
    } catch (e) {
      e.details = { ...e.details, chat };
      throw e;
    }
  });
}

// So far messages have gone out only from a Mac.
function requireSeenLive({ device }, opts) {
  if (device.host.name !== 'macOS' && !opts.dryRun) requireVerified(opts, 'sendOffMac');
}

export async function sendText(ctx, opts) {
  requireSeenLive(ctx, opts);
  if (ctx.device.host.name === 'Windows' && opts.text !== undefined) {
    throw new LineError('USAGE', 'on Windows give the message with --text-file: PowerShell takes the quotation marks out of --text, and Git Bash can take it for a path');
  }
  const target = targetOf(opts);
  requireExpectTitle(target, opts, 'send-text');
  const text = loadText(opts);
  const job = prepareSend(ctx, opts, 'send-text', { target: targetLabel(target), text }, { text, via: 'tablet' });
  if (job.duplicate) return job.duplicate;
  return withLine(ctx, opts, (line) =>
    runAttempt(job, (attempt) => {
      const chat = open(line, target, opts);
      const sent = line.sendText(text, attempt && (() => attempt.commit('send')));
      if (!attempt) return { status: 'dry-run', chat };
      attempt.sent({ chat: chat.title, time: sent.time });
      return { status: 'sent', key: job.key, chat, time: sent.time };
    }),
  );
}

// Sends files one by one, each under its own name. A video plays in the chat, as from the Mac, unless it is too
// long for that, and with --inline a photo shows there. Of several files, each has a key of its own (KEY#1,
// KEY#2, …), so that a second try with the same key goes on after the last one that went out.
export async function sendFiles(ctx, opts) {
  requireSeenLive(ctx, opts);
  const target = targetOf(opts);
  requireExpectTitle(target, opts, 'send-files');
  const { files } = loadFiles(opts.file);
  const names = files.map((file) => file.name);
  const other = opts.inline && files.find((file) => !file.seconds && !PHOTO.test(file.name));
  if (other) throw new LineError('USAGE', `--inline is for photos (.png, .jpg), not for ${other.name}`);
  const prepare = (some, key) => {
    const list = some.map(({ name, size, sha256 }) => ({ name, size, sha256 }));
    return prepareSend(ctx, { ...opts, key }, 'send-files', { target: targetLabel(target), files: list }, { files: list, via: 'tablet' });
  };
  const job = prepare(files, opts.key);
  if (job.duplicate) return job.duplicate;
  const parts = files.length === 1 ? [job] : files.map((file, i) => prepare([file], `${opts.key}#${i + 1}`));
  const all = files.length > 1 ? job.attempt : null;

  return withLine(ctx, opts, (line) => {
    let chat;
    const send = (file, part) =>
      runAttempt(part, (attempt) => {
        const out = { ...file, name: file.name.normalize('NFC') }; // as LINE shows it
        ctx.device.putFile(file.path, out.name);
        chat = open(line, target, opts);
        const commit = attempt && (() => attempt.commit('send'));
        const isShown = file.seconds ? file.seconds <= LONGEST_VIDEO : opts.inline;
        const sent = isShown ? line.sendPicture(out, commit) : line.sendFile(out, commit);
        attempt?.sent({ chat: chat.title, time: sent.time });
      });
    all?.start(job.attemptNo);
    files.forEach((file, i) => {
      if (parts[i].duplicate) return;
      try {
        send(file, parts[i]);
      } catch (e) {
        if (all) {
          all.fail(e);
          e.details = { ...e.details, sent: names.slice(0, i) };
        }
        throw e;
      }
    });
    all?.sent({ files: names });
    try {
      ctx.device.clearFiles(); // not after an error above: LINE may still be sending the file
    } catch {
      // all of them went out, and the next send clears the tablet first
    }
    return { status: job.attempt ? 'sent' : 'dry-run', ...(job.key ? { key: job.key } : {}), chat, files: names };
  });
}

// Adds a friend by LINE ID or link. With --until-popup it only says who that is.
export async function addFriend(ctx, opts) {
  if (opts.chat) throw new LineError('USAGE', 'add-friend takes --id or --link, not --chat');
  const { url } = targetOf(opts);
  if (!opts.untilPopup) requireVerified(opts, 'addFriendOnTablet');
  const job = opts.untilPopup ? {} : prepareSend(ctx, opts, 'add-friend', { target: url, profile: null }, {});
  if (job.duplicate) return job.duplicate;
  return withLine(ctx, opts, (line) =>
    runAttempt(job, (attempt) => {
      const account = line.account(url);
      const { name } = account;
      if (account.friend) {
        attempt?.sent({ already: true, name });
        return { status: 'already-friend', name };
      }
      if (!attempt) return { status: 'stopped-at-popup', name };
      attempt.commit('add');
      ctx.device.tap(account.button.center);
      ctx.sleep(5000);
      if (!line.account(url).friend) throw new LineError('SEND_UNCONFIRMED', 'after Add, LINE still offers to add this account', line.picture());
      attempt.sent({ name });
      return { status: 'added', key: job.key, name };
    }),
  );
}

// The tablet's state, and with --log-dir also that of the send log.
export function status(ctx, opts) {
  const { device } = ctx;
  const ready = device.isBooted();
  return {
    ok: true,
    running: device.isRunning(),
    ready,
    ...(ready ? { line: device.lineVersion(), front: device.frontActivity() } : {}),
    ...(opts.logDir ? statusCommand(ctx, opts) : {}),
  };
}

export { clearHaltCommand as clearHalt, resolveCommand as resolve };
