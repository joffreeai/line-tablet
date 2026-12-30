import { classifyWindows, closeLeftoverPopup, dialogError, focusPopup, pressWindowButton } from '../chat.js';
import { LineError } from '../errors.js';
import { requireVerified } from '../experimental.js';
import { isOfficialAccount, parseTarget } from '../targets.js';
import { waitUntil } from '../time.js';
import { FRIEND_POPUP_TITLES, TEXT } from '../ui-map.js';
import { definitelyNotPosted, prepareSend, runAttempt, withSession } from './common.js';

// What LINE shows after a friend link opens: the popup, a chat (already a friend) or a dialog.
function waitForLinkOutcome(ctx, before) {
  const { ui } = ctx;
  ctx.sleep(2500);
  return waitUntil(
    () => {
      const c = classifyWindows(ui.windows(), { friendTitles: FRIEND_POPUP_TITLES, before });
      if (c.popup || c.dialogs.length) return c;
      return null;
    },
    { timeoutMs: 6000, intervalMs: 400, sleep: ctx.sleep, now: ctx.now },
  );
}

// Press the popup's Add: on the word itself (accessibility, else read from the screen), or on
// LINE's green when no word was read. The colour alone is not enough: an external wide-gamut
// screen shifted it past its tolerance (25 Dec 2026).
function pressAdd(ctx, popup, session) {
  const method = pressWindowButton(ctx, popup, TEXT.addButton);
  return method ? { method } : ctx.ui.pressAdd(popup.index, { screenRecording: session.screenRecording });
}

// Add a friend by LINE ID or link. --until-popup stops at the Friend search popup and
// closes it (nothing is added). A CAPTCHA stops everything: it is never solved here.
export function addFriendCommand(ctx, opts) {
  if (opts.chat) throw new LineError('USAGE', 'add-friend takes --id or --link, not --chat');
  const target = parseTarget(opts);
  if (!opts.untilPopup && !isOfficialAccount(target)) requireVerified(opts, 'addPersonalFriend');
  const job = opts.untilPopup
    ? { dryRun: true }
    : prepareSend(ctx, opts, 'add-friend', { target: target.url, profile: opts.profile ?? null }, { profile: opts.profile ?? null });
  if (job.duplicate) return job.duplicate;

  return withSession(ctx, 'add-friend', opts, (session) =>
    runAttempt(job, (attempt) => {
      const { ui } = ctx;
      closeLeftoverPopup(ctx);
      const before = ui.windows();
      ui.openUrl(target.url);
      const outcome = waitForLinkOutcome(ctx, before);

      if (!outcome) {
        // No popup: for an existing friend the link opens the chat directly.
        const title = ui.chatTitle();
        attempt?.sent({ already: true, chat: title });
        return { ok: true, status: 'already-friend', chat: title ? { title } : null };
      }
      if (!outcome.popup) {
        const d = outcome.dialogs[0];
        const err = dialogError([d.title ?? '', ...ui.windowTexts(d.index).texts]);
        if (err.code === 'USER_NOT_FOUND') ui.dismissDialog(d.index);
        throw err;
      }

      const popup = outcome.popup;
      const seen = ui.windowTexts(popup.index);
      const all = [...seen.texts, ...seen.buttons].join(' \n ');
      if (TEXT.alreadyFriend.test(all)) {
        ui.closeWindow(popup.index);
        attempt?.sent({ already: true });
        return { ok: true, status: 'already-friend', popup: seen };
      }
      if (TEXT.captcha.test(all)) {
        throw new LineError('CAPTCHA', 'LINE asks for a CAPTCHA in the Friend search popup; left open for the user', { popup: seen });
      }
      if (!attempt) {
        ui.closeWindow(popup.index);
        return { ok: true, status: 'stopped-at-popup', popup: seen };
      }

      focusPopup(ctx, popup);
      session.checkpoint();
      attempt.commit('add');
      let pressed;
      try {
        pressed = pressAdd(ctx, popup, session);
      } catch (e) {
        if (definitelyNotPosted(e) || e.code === 'ADD_BUTTON_NOT_FOUND') attempt.rollback();
        throw e;
      }
      ctx.sleep(2500);

      // What came next: the popup closed (added), a CAPTCHA, a limit, or the profile question.
      const after = classifyWindows(ui.windows(), { friendTitles: FRIEND_POPUP_TITLES, before });
      if (after.popup) {
        const now = ui.windowTexts(after.popup.index);
        const words = [...now.texts, ...now.buttons].join(' \n ');
        if (now.textFields > (seen.textFields ?? 0) || TEXT.captcha.test(words)) {
          throw new LineError('CAPTCHA', 'LINE asks for a CAPTCHA after Add; left open for the user', { popup: now });
        }
        // Only what Add made appear: an account's own name may hold the word "Limited".
        const fresh = [...now.texts, ...now.buttons].filter((t) => ![...seen.texts, ...seen.buttons].includes(t));
        if (TEXT.limit.test(fresh.join(' \n '))) throw new LineError('RATE_LIMIT', 'LINE reports a friend-add limit', { popup: now });
      }
      const profileDialog = after.dialogs.find((d) => TEXT.selectProfile.test([d.title ?? '', ...ui.windowTexts(d.index).texts].join(' ')));
      if (profileDialog) {
        if (!opts.profile || !ui.chooseProfile(profileDialog.index, opts.profile)) {
          throw new LineError('PROFILE_CHOICE', 'LINE asks which profile to show this friend', {
            dialog: ui.windowTexts(profileDialog.index),
          });
        }
        ctx.sleep(2000);
      } else if (after.dialogs.length) {
        const d = after.dialogs[0];
        throw dialogError([d.title ?? '', ...ui.windowTexts(d.index).texts]);
      }

      // Check: the link now opens the chat instead of the popup.
      const check = classifyWindows(ui.windows(), { friendTitles: FRIEND_POPUP_TITLES, before });
      if (check.popup) ui.closeWindow(check.popup.index);
      const again = ui.windows();
      ui.openUrl(target.url);
      const reopened = waitForLinkOutcome(ctx, again);
      if (reopened?.popup) {
        const words = ui.windowTexts(reopened.popup.index);
        if (TEXT.alreadyFriend.test([...words.texts, ...words.buttons].join(' '))) {
          ui.closeWindow(reopened.popup.index);
        } else {
          throw new LineError('SEND_UNCONFIRMED', 'after Add, the link still opens the Friend search popup', { popup: words });
        }
      } else if (reopened?.dialogs?.length) {
        const d = reopened.dialogs[0];
        throw dialogError([d.title ?? '', ...ui.windowTexts(d.index).texts]);
      }
      const title = ui.chatTitle();
      attempt.sent({ method: pressed.method, chat: title });
      return { ok: true, status: 'added', key: job.key, method: pressed.method, chat: title ? { title } : null };
    }),
  );
}
