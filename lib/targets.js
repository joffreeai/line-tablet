import { LineError } from './errors.js';
import { normalizeTitle } from './text.js';

// A chat is named by exactly one of: its title in the chat list (--chat), a LINE ID (--id)
// or a friend link (--link). IDs and links become a line://ti/p/ URL, which LINE opens itself.

const REST = /^[@~]?[A-Za-z0-9._-]{1,64}$/;

export function idToUrl(id) {
  let s = String(id ?? '').trim();
  if (!s) throw new LineError('USAGE', 'empty LINE ID');
  // Official accounts start with @; personal IDs go in the link as ~id.
  if (!s.startsWith('@') && !s.startsWith('~')) s = `~${s}`;
  if (!REST.test(s)) throw new LineError('USAGE', 'a LINE ID has only letters, digits, ".", "-" and "_"');
  return `line://ti/p/${s}`;
}

export function linkToUrl(link) {
  const s = String(link ?? '').trim();
  let rest = null;
  let m = s.match(/^line:\/\/ti\/p\/([^?#]+)/i);
  if (m) rest = m[1];
  m = s.match(/^https?:\/\/line\.me\/(?:R\/)?ti\/p\/([^?#]+)/i);
  if (m) rest = m[1];
  if (rest === null) {
    throw new LineError('LINK_UNSUPPORTED', `not a LINE friend link: ${s}`);
  }
  try {
    rest = decodeURIComponent(rest).replace(/\/+$/, '');
  } catch {
    throw new LineError('LINK_UNSUPPORTED', `bad escape in link: ${s}`);
  }
  if (!REST.test(rest)) throw new LineError('LINK_UNSUPPORTED', `unexpected characters in link: ${s}`);
  return `line://ti/p/${rest}`;
}

export function parseTarget({ chat, id, link } = {}) {
  const given = [chat, id, link].filter((v) => v !== undefined && v !== null && v !== '');
  if (given.length !== 1) {
    throw new LineError('USAGE', 'name the chat with exactly one of --chat TITLE, --id LINE_ID or --link URL');
  }
  if (chat !== undefined && chat !== null && chat !== '') {
    const title = normalizeTitle(chat);
    if (!title) throw new LineError('USAGE', 'empty chat title');
    return { kind: 'title', title };
  }
  if (id !== undefined && id !== null && id !== '') return { kind: 'url', url: idToUrl(id) };
  return { kind: 'url', url: linkToUrl(link) };
}

// Official accounts have an ID that starts with @. A link with a token in place of an ID may lead
// to a person, so it does not count as one.
export function isOfficialAccount(target) {
  return target.kind === 'url' && target.url.startsWith('line://ti/p/@');
}

// What goes into logs and the idempotency hash: the title or the URL, never both.
export function targetLabel(target) {
  return target.kind === 'title' ? `chat:${target.title}` : target.url;
}
