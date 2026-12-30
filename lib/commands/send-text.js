import fs from 'node:fs';
import { openChat } from '../chat.js';
import { withClipboardSaved } from '../clipboard.js';
import { LineError } from '../errors.js';
import { parseTarget, targetLabel } from '../targets.js';
import { compareText, normalizeText } from '../text.js';
import { waitUntil } from '../time.js';
import { checkNoNewDialog, definitelyNotPosted, prepareSend, requireExpectTitle, runAttempt, withSession } from './common.js';

export function loadText(opts) {
  if ((opts.text === undefined) === (opts.textFile === undefined)) {
    throw new LineError('USAGE', 'give the message with exactly one of --text or --text-file');
  }
  let raw = opts.text;
  if (opts.textFile !== undefined) {
    try {
      // A file in another encoding, as some of Windows' own tools write it, is an error and not a garbled message.
      raw = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(opts.textFile));
    } catch (e) {
      const isOther = e.code === 'ERR_ENCODING_INVALID_ENCODED_DATA';
      throw new LineError('USAGE', `cannot read --text-file: ${isOther ? 'it is not in UTF-8' : (e.code ?? e.message)}`);
    }
  }
  const text = normalizeText(raw);
  if (!text) throw new LineError('USAGE', 'the message is empty');
  return text;
}

// Send exactly `text` to one chat: type it, check the input box holds exactly it, press Enter
// in the same helper call, then check the box emptied. Never twice for one key.
export function sendTextCommand(ctx, opts) {
  const target = parseTarget(opts);
  requireExpectTitle(target, opts, 'send-text');
  const text = loadText(opts);
  const job = prepareSend(ctx, opts, 'send-text', { target: targetLabel(target), text }, { text });
  if (job.duplicate) return job.duplicate;

  return withSession(ctx, 'send-text', opts, (session) =>
    runAttempt(job, (attempt) => {
      const { ui } = ctx;
      const chat = openChat(ctx, target, { expectTitle: opts.expectTitle, titleMatch: opts.titleMatch });
      if (normalizeText(ui.inputValue())) {
        throw new LineError('INPUT_NOT_EMPTY', 'the chat input already has text; nothing was changed');
      }

      let typed = false;
      let entered = false;
      try {
        // Set the text through AX; if LINE does not take it, paste it (clipboard saved and restored).
        let method = 'ax';
        let raw = null;
        try {
          typed = true;
          ui.setInputValue(text);
          raw = ui.inputValue();
        } catch {
          raw = null;
        }
        if (raw === null || !compareText(raw, text).match) {
          if (raw !== null && normalizeText(raw)) ui.clearInput();
          method = 'paste';
          withClipboardSaved(ui, () => ui.pasteIntoInput(text));
          raw = ui.inputValue();
        }
        const check = compareText(raw, text);
        if (!check.match) {
          const cleared = ui.clearInput();
          typed = !cleared;
          throw new LineError('TEXT_MISMATCH', 'the input box does not hold exactly the text', { ...check, cleared });
        }

        if (!attempt) {
          typed = !ui.clearInput();
          return { ok: true, status: 'dry-run', chat, method, chars: check.expectedLength };
        }

        session.checkpoint();
        attempt.commit('enter');
        let pressed;
        try {
          pressed = ui.enterIfInputEquals(raw);
        } catch (e) {
          if (definitelyNotPosted(e)) attempt.rollback();
          throw e;
        }
        if (!pressed.pressed) {
          attempt.rollback();
          throw new LineError('TEXT_MISMATCH', 'the input changed between the check and Enter; Enter was not pressed');
        }
        entered = true;

        const cleared = waitUntil(() => normalizeText(ui.inputValue()) === '', {
          timeoutMs: 4000,
          intervalMs: 300,
          sleep: ctx.sleep,
          now: ctx.now,
        });
        if (!cleared) throw new LineError('SEND_UNCONFIRMED', 'Enter was pressed but the input still has text');
        checkNoNewDialog(ctx, session);
        attempt.sent({ chat: chat.title, method });
        return { ok: true, status: 'sent', key: job.key, chat, method, chars: check.expectedLength };
      } catch (e) {
        // Leave the input as we found it (empty) when Enter never happened. AX only: no keys
        // while something is wrong.
        if (typed && !entered) {
          try {
            ui.clearInput({ useKeys: false });
          } catch {
            // nothing more to do
          }
        }
        throw e;
      }
    }),
  );
}
