import { listChats } from '../chat.js';
import { LineError } from '../errors.js';
import { normalizeTitle } from '../text.js';
import { withSession } from './common.js';

export const MAX_QUERIES = 30;

// Read-only: the chat titles LINE's chat-list search shows for each query, read from the screen:
// the chats whose name matches (its Chats section) and those whose messages do (Messages).
// Opens no chat, so nothing is marked read. For finding the exact title to pass to --chat, such
// as a contact's alias, or whose chat mentions a company or an event.
export function listChatsCommand(ctx, opts) {
  const queries = [...new Set([].concat(opts.query ?? []).map(normalizeTitle).filter(Boolean))];
  if (!queries.length) throw new LineError('USAGE', 'list-chats needs at least one --query TEXT');
  if (queries.length > MAX_QUERIES) throw new LineError('USAGE', `list-chats takes at most ${MAX_QUERIES} queries at a time`);
  return withSession(ctx, 'list-chats', opts, () => ({ ok: true, ...listChats(ctx, queries) }));
}
