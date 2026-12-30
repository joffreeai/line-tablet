import fs from 'node:fs';
import path from 'node:path';
import { openChat } from '../chat.js';
import { LineError } from '../errors.js';
import { prepareLogDir, stampedName } from '../logdir.js';
import { messagesFromOcr } from '../ocr-read.js';
import { parseChatText } from '../parse-chat.js';
import { readExport, saveChat } from '../save-chat.js';
import { parseTarget } from '../targets.js';
import { withSession } from './common.js';

const NO_PICTURE = new Set(['ACTIVE', 'LOCKED', 'DISPLAY_ASLEEP', 'NOPERM', 'NOSCREEN']);

// Read a chat. By default LINE saves the chat as a text file ("Save chat" in the chat's
// menu) wherever its save panel shows; the file is moved into the log dir and parsed into
// messages. --ocr reads the visible messages from the screen instead: approximate, no log dir
// needed.
export function readCommand(ctx, opts) {
  const target = parseTarget(opts);
  const logDir = opts.logDir ? prepareLogDir(opts.logDir, { repoRoot: ctx.repoRoot, git: ctx.git }) : null;
  if (!opts.ocr && !logDir) throw new LineError('LOG_DIR_REQUIRED', 'read saves the chat into --log-dir; pass one (or use --ocr)');
  if (opts.screenshot && !logDir) throw new LineError('LOG_DIR_REQUIRED', '--screenshot needs --log-dir for the picture');
  const pages = opts.scrollPages ?? 0;
  const last = opts.last ?? 100;

  return withSession(ctx, 'read', opts, () => {
    const { ui } = ctx;
    const chat = openChat(ctx, target, { expectTitle: opts.expectTitle, titleMatch: opts.titleMatch });
    if (pages > 0) ui.scrollMessagesUp(pages);
    const out = { ok: true, chat };
    if (opts.screenshot) {
      const pane = ui.chatPaneFrame();
      if (pane) out.screenshot = ui.screenshot(pane, path.join(logDir, stampedName('read', 'png')));
    }

    if (opts.ocr) {
      const area = ui.messageArea();
      const messages = messagesFromOcr(area.lines, area.frame, { title: chat.title });
      if (logDir) {
        out.ocrFile = path.join(logDir, stampedName('read-ocr', 'json'));
        fs.writeFileSync(out.ocrFile, JSON.stringify({ frame: area.frame, lines: area.lines }, null, 1), { mode: 0o600 });
      }
      if (!messages.length) throw new LineError('READ_EMPTY', 'no message text was read from the screen');
      return { ...out, method: 'ocr', format: 'ocr', approximate: true, total: messages.length, messages: messages.slice(-last) };
    }

    let saved;
    try {
      saved = saveChat(ctx, { logDir, title: chat.title, likely: ctx.likelyDirs, home: ctx.home });
    } catch (e) {
      // A picture of LINE at the moment it went wrong, for whoever fixes it (log dir only).
      if (e instanceof LineError && !NO_PICTURE.has(e.code)) {
        try {
          const shot = ui.windowShot(path.join(logDir, stampedName('read-failed', 'png')));
          if (shot) e.details = { ...(e.details ?? {}), screenshot: shot };
        } catch {
          // the error itself matters more
        }
      }
      throw e;
    }
    const text = readExport(saved.file);
    if (!text.trim()) throw new LineError('READ_EMPTY', 'the saved chat file is empty', { file: saved.file });
    // The chat partner's name, for LINE 26.5's space-separated layout (lib/parse-chat.js).
    const names = [opts.expectTitle, target.kind === 'title' ? target.title : null, chat.title];
    const parsed = parseChatText(text, { names });
    const result = {
      ...out,
      method: 'save-chat',
      file: saved.file,
      format: parsed.format,
      ...(parsed.format === 'space' ? { approximate: true } : {}),
      total: parsed.messages.length,
      messages: parsed.messages.slice(-last),
      unparsedLines: parsed.unparsedLines,
    };
    if (saved.savedIn) result.savedIn = saved.savedIn;
    if (saved.moved) result.moved = saved.moved;
    return result;
  });
}
