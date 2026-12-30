import { closeEnough } from './file-bubble.js';
import { ocrKey } from './ocr.js';

// The open chat's title, from its header. LINE 26.6 names a button there after the chat
// ("Keep Memo"), but OCR of the header also reads the icons beside the title: "D Keep Memo G"
// (29 Nov 2026). A button's title is the answer when the picture agrees with it:
// OCR read it whole, or all but one letter of a title of four or more, the icons beside it
// (up to two stray marks) aside: a rare last character misread next to them kept three chats
// shut on 27 Dec 2026. Otherwise OCR's reading stands, as before LINE 26.6. Buttons come left to right; icons such as "Mute chat" never
// agree with the picture of a chat's name. `named` says which of the two it is: LINE's own text
// for the name, which has no noise, or OCR's reading.
export function headerTitle(ocrTitle, buttonTitles) {
  const read = ocrKey(ocrTitle);
  if (!read) return { title: ocrTitle ?? null, named: false };
  for (const title of buttonTitles ?? []) {
    const key = ocrKey(title);
    if ([...key].length < 2) continue;
    if (read.includes(key) || ([...key].length >= 4 && closeEnough(read, key, 1))) return { title: String(title).trim(), named: true };
  }
  return { title: ocrTitle, named: false };
}

export function pickHeaderTitle(ocrTitle, buttonTitles) {
  return headerTitle(ocrTitle, buttonTitles).title;
}
