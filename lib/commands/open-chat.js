import { openChat } from '../chat.js';
import { parseTarget } from '../targets.js';
import { withSession } from './common.js';

// Open a chat by its title in the chat list, or by LINE ID / link, and report the title.
export function openChatCommand(ctx, opts) {
  const target = parseTarget(opts);
  return withSession(ctx, 'open-chat', opts, () => ({
    ok: true,
    chat: openChat(ctx, target, { expectTitle: opts.expectTitle, titleMatch: opts.titleMatch }),
  }));
}
