import { readsAsName } from './file-bubble.js';
import { findLabel, newLines } from './ocr.js';
import { SEND_DIALOG, TEXT } from './ui-map.js';

// What LINE shows after files are dropped on a chat, read from OCR lines of LINE's main window
// (global points), against the lines before the drop: its "Send files" dialog (the title, a row
// per file, a "Send (N)" button and an X), LINE's words about a file it will not take, or another
// dialog. Pure functions: lib/commands/send-files.js reads the screen and clicks.

// A line's words as OCR read them, without stray marks around them; brackets stay ("Send (1)").
export function dialogLabel(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^[^\p{L}\p{N}(]+|[^\p{L}\p{N})]+$/gu, '')
    .replace(/\s+/g, ' ');
}

// N in "Send (N)", with the digits OCR takes for letters folded back; null for any other line.
export function sendCount(text, cfg = SEND_DIALOG) {
  const m = dialogLabel(text).match(cfg.sendButton);
  if (!m) return null;
  const n = Number(m[1].replace(/[lI|]/g, '1').replace(/[oO]/g, '0'));
  return Number.isInteger(n) ? n : null;
}

const usable = (lines, cfg) => (lines ?? []).filter((l) => l?.box && l.text && l.confidence >= cfg.minConfidence);

// The dialog's title and its "Send (N)" button among these lines: the button below the title,
// the pair nearest each other. { title, button, count, paired }, with null parts when missing.
export function findSendDialog(lines, cfg = SEND_DIALOG) {
  const all = usable(lines, cfg);
  const titles = all.filter((l) => cfg.title.test(dialogLabel(l.text)));
  const buttons = all.filter((l) => sendCount(l.text, cfg) !== null);
  let best = null;
  for (const button of buttons) {
    for (const title of titles) {
      const gap = button.box.y - (title.box.y + title.box.h);
      if (gap > 0 && (!best || gap < best.gap)) best = { title, button, gap };
    }
  }
  const title = best?.title ?? titles[0] ?? null;
  const button = best?.button ?? buttons[0] ?? null;
  return { title, button, count: button ? sendCount(button.text, cfg) : null, paired: Boolean(best) };
}

// Does the screen show a Send files dialog already (its title above its Send button)?
export function sendDialogShown(lines, cfg = SEND_DIALOG) {
  return findSendDialog(lines, cfg).paired;
}

// The file rows' texts: the lines between the title and the button, and inside the dialog's
// width, cut to the name when a size follows it. The title starts at the dialog's left padding
// and the button spans the dialog, so the rows lie between the title's left edge and its mirror
// around the button's centre (the OCR box of "Send (N)" holds only its words), `rowPad` points
// either way. Chat text showing beside the dialog is not a row (OCR has read parts of links on both
// sides of it). Only spaces are tidied: an ellipsis must stay (it says LINE cut the name short),
// and readsAsName takes care of stray marks. The icons OCR reads as letters are left to the name
// check.
function rowTexts(lines, { title, button }, cfg) {
  const top = title.box.y + title.box.h;
  const bottom = button.box.y;
  const cx = button.box.x + button.box.w / 2;
  const half = Math.abs(cx - title.box.x) + cfg.rowPad;
  return lines
    .filter((l) => l !== title && l !== button)
    .filter((l) => {
      const cy = l.box.y + l.box.h / 2;
      return cy > top && cy < bottom && l.box.x >= cx - half && l.box.x + l.box.w <= cx + half;
    })
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
    .map((l) => String(l.text).normalize('NFKC').trim().replace(/\s+/g, ' ').replace(cfg.sizeAfterName, ''))
    .filter((t) => t && !cfg.size.test(t));
}

// Give each file name a row of its own that reads as it (LINE may cut a long name short:
// "a-long-file-na…", "a-long…me.pdf"; lib/file-bubble.js readsAsName). Returns { ok, missing,
// matched: { name: row text } }.
export function matchNames(texts, names) {
  const options = names.map((n) => texts.flatMap((t, i) => (readsAsName(t, n) ? [i] : [])));
  const owner = new Array(texts.length).fill(-1);
  const place = (j, seen) => {
    for (const i of options[j]) {
      if (seen.has(i)) continue;
      seen.add(i);
      if (owner[i] === -1 || place(owner[i], seen)) {
        owner[i] = j;
        return true;
      }
    }
    return false;
  };
  const missing = names.filter((_, j) => !place(j, new Set()));
  const matched = {};
  owner.forEach((j, i) => {
    if (j >= 0) matched[names[j]] = texts[i];
  });
  return { ok: missing.length === 0, missing, matched };
}

// Is a line well inside the message area (where a dialog's buttons sit), not along its edges
// (where chat bubbles sit)? Without the area it cannot be told: yes.
function inMiddle(l, area, cfg) {
  if (!area?.w) return true;
  return l.box.x >= area.x + cfg.edge && l.box.x + l.box.w <= area.x + area.w - cfg.edge;
}

// The title nearest above a button: the pair a dialog makes.
function titleAbove(titles, button) {
  let best = null;
  for (const t of titles) {
    const gap = button.box.y - (t.box.y + t.box.h);
    if (gap > 0 && (!best || gap < best.gap)) best = { t, gap };
  }
  return best?.t ?? null;
}

// What LINE shows after the drop. `lines` are OCR lines of LINE's window now, `before` the same
// before the drop; only lines that are new count. `area` is the chat's message area. Returns
// { kind, texts, ... }:
//   'send-files'  the Send files dialog: { dialog: { title, button, count, rows }, ok, check }.
//                 `ok` only when the count is the number of files and every name has a row.
//   'offer'       LINE offers to zip a file it does not send as it is; `label`: its Cancel.
//   'refused'     LINE says a file cannot be sent (too large, a limit); `label`: its OK.
//   'other'       another dialog (for photos, say); `dialog: { title, button }` for the X.
//   null          nothing new that looks like a dialog.
// A "Send (N)" line, with any title above it, is a dialog wherever it is. Words a chat message
// may also say (OK, Cancel, a lone title) count only well inside the message area, and LINE's
// words about a file only with a dialog's button: a reply that comes in during the drop is never
// taken for a dialog. `texts` are the new lines, top to bottom (at most `maxTexts`), to report
// and calibrate with.
export function readDropScreen(lines, before, names, { area = null, cfg = SEND_DIALOG } = {}) {
  const fresh = usable(newLines(before ?? [], lines ?? []), cfg).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const texts = fresh.map((l) => l.text.trim()).slice(0, cfg.maxTexts);
  const mid = fresh.filter((l) => inMiddle(l, area, cfg));
  const d = findSendDialog(fresh, cfg);
  const buttonWord = mid.find((l) => cfg.buttonWord.test(dialogLabel(l.text))) ?? null;
  // LINE's words about a file it will not take come first: such a dialog never sends.
  if (d.button || buttonWord) {
    const words = fresh.map((l) => l.text).join('\n');
    if (TEXT.fileOffer.test(words)) return { kind: 'offer', texts, label: findLabel(fresh, TEXT.declineButton) };
    if (TEXT.fileRefused.test(words)) return { kind: 'refused', texts, label: findLabel(fresh, cfg.okButton) };
  }
  if (d.paired) {
    const rows = rowTexts(fresh, d, cfg);
    const match = matchNames(rows, names);
    const count = d.count === names.length;
    return {
      kind: 'send-files',
      ok: count && match.ok,
      dialog: { title: d.title, button: d.button, count: d.count, rows },
      check: { count, names: match.ok, missing: match.missing },
      texts,
    };
  }
  // Another dialog: a title (Send files without its button yet, or another dialog's) above a
  // button, or on its own well inside the message area; or a button.
  const titles = fresh.filter((l) => cfg.title.test(dialogLabel(l.text)) || cfg.otherTitle.test(dialogLabel(l.text)));
  const button = d.button ?? buttonWord;
  const title = (button ? titleAbove(titles, button) : null) ?? titles.find((t) => mid.includes(t)) ?? null;
  if (button || title) return { kind: 'other', texts, dialog: { title, button } };
  return { kind: null, texts };
}

// Where to click a dialog's X (it has no text and no AX entry): at the title's height, at the
// mirror of the title's left edge around the button's centre, `closeInset` points further in.
// Null when there is no title above a button, when that point would land on the title itself (a
// centred title), or when it would come within `closeGap` points of the button.
export function closePoint(dialog, cfg = SEND_DIALOG) {
  const { title, button } = dialog ?? {};
  if (!title?.box || !button?.box) return null;
  const cx = button.box.x + button.box.w / 2;
  const x = Math.round(2 * cx - title.box.x - cfg.closeInset);
  const y = Math.round(title.box.y + title.box.h / 2);
  if (x <= title.box.x + title.box.w + cfg.closeInset) return null;
  if (y >= button.box.y - cfg.closeGap) return null;
  return { x, y };
}

// The dialog's description for the output: what OCR read, not the boxes.
export function describeDialog(seen) {
  const d = seen?.dialog ?? {};
  return {
    title: d.title?.text ?? null,
    button: d.button?.text ?? null,
    ...(d.count !== undefined ? { count: d.count } : {}),
    ...(d.rows ? { rows: d.rows } : {}),
    texts: seen?.texts ?? [],
  };
}
