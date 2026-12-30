// Error codes, with what the caller (or the user) has to do about each one.
// `stop: true` means: stop the whole batch and tell the user; do not try the next item.

export const CODES = {
  USAGE: { action: 'Fix the command line: `help` lists the options.' },
  EXPERIMENTAL: {
    action:
      'Nobody has seen this work in the real LINE yet (details.unverified says what). Take another way if there is one. Pass --experimental only when the user agrees, and send first to a chat that only the user reads, such as Keep Memo.',
  },

  // guard
  NOPERM: {
    stop: true,
    action:
      'Ask the user to open System Settings > Privacy & Security > Accessibility and turn on ' +
      'the app that runs this agent. Never click a macOS permission prompt yourself.',
  },
  LOCKED: { action: 'The Mac is locked. Skip LINE this run; it works again once the user unlocks the Mac.' },
  DISPLAY_ASLEEP: {
    action:
      'The display is asleep. Run guard again with --wake (wakes the display if the Mac is not locked), or skip LINE this run.',
  },
  ACTIVE: {
    action: 'The user is using the Mac. Skip LINE this run, or wait until the Mac is idle (guard --wait SECONDS).',
  },
  NOLINE: { action: 'LINE is not running or has no window. Ask the user to open LINE and log in.' },
  AX_STUCK: {
    action:
      'macOS has stopped describing windows to accessibility: LINE\'s windows read as apps. LINE is running, so do not ask the user to open it or log in. It clears when the display goes off and comes on again: wait for that with `guard --wait SECONDS --wake`, with nothing holding the display on, or skip LINE this run and tell the user.',
  },
  BUSY: { action: 'Another command is driving LINE. Wait for it to finish, then try again.' },
  NOT_FRONT: { action: 'LINE could not be brought to the front, or another app took over. Run guard and try again.' },

  // chats
  CHAT_NOT_FOUND: { action: 'No chat with that title. Check the title as LINE shows it, or open the chat by LINE ID.' },
  CHAT_AMBIGUOUS: { action: 'More than one chat or contact has that title, so none was opened. Use --id or --link with --expect-title.' },
  SEARCH_FAILED: {
    action:
      'The chat-list search box could not be used, so nothing was typed in any chat. Open the chat by --id or --link with --expect-title, or run ax-dump and update lib/ui-map.js.',
  },
  WRONG_CHAT: { stop: true, action: 'The open chat is not the expected one. Nothing was typed. Check the title and try again.' },
  TITLE_UNVERIFIED: {
    action: 'The chat title could not be read, so nothing was typed. Run ax-dump and update lib/ui-map.js.',
  },
  NOT_FRIEND: { action: 'This account is not a friend yet. The user can add it on the phone, and then it is one here too; or use add-friend.' },
  USER_NOT_FOUND: {
    action: 'LINE shows no account for this link. Check it; if it is right, ask the user to add the account on the phone: it then shows here too.',
  },
  LINK_UNSUPPORTED: { action: 'Use a LINE ID (@id for official accounts) or a line://ti/p/ or https://line.me/ti/p/ link.' },

  // sending
  INPUT_NOT_EMPTY: {
    stop: true,
    action: 'The chat input already has text (maybe a draft of the user\'s). Nothing was changed. Ask the user to send or clear it.',
  },
  TEXT_MISMATCH: { stop: true, action: 'The input did not match the text, so Enter was not pressed and the input was cleared.' },
  SEND_UNCONFIRMED: {
    stop: true,
    action:
      'The send step ran (Enter, Open in the file picker, or Send), or LINE may have sent on its own, but the chat did not show the result. Read the chat. The message is there with its time: it has gone out, so run `resolve --outcome sent` with the key in details.key. It is there without a time: LINE is still sending it, by itself, so do not send it again, and look later. It is not there: tell the user.',
  },
  UI_NOT_FOUND: { action: 'A LINE control was not found. LINE may have changed; run ax-dump and update lib/ui-map.js.' },
  IDEMPOTENCY_CONFLICT: { action: 'This key was already used with other arguments. Use a new key for a new message.' },
  UNCERTAIN_PREVIOUS: {
    stop: true,
    action:
      'An earlier attempt with the key in details.key may have sent. Read the chat, then run `resolve --key KEY --outcome sent|not-sent` with that key. A message without a time is still on its way: do not send it again.',
  },
  HALTED: {
    stop: true,
    action:
      'An earlier command in this log dir stopped on a problem: details.halt names it. Solve it with the user, unless the chat now shows that its message has gone out. Then run `clear-halt`.',
  },
  LOG_DIR_REQUIRED: { action: 'Pass --log-dir with a private folder (for example: a git-ignored _private/ folder).' },
  LOG_DIR_IN_REPO: { action: 'Logs and chat text never go into this tool\'s own folder. Pass a --log-dir outside it.' },
  LOG_DIR_NOT_IGNORED: {
    action: 'The --log-dir is inside a git repo and not ignored. Use a git-ignored folder (such as _private/).',
  },

  // files
  FILE_MISSING: { action: 'Check the file paths; every file must exist and not be empty.' },
  ATTACH_BUTTON_NOT_FOUND: { action: 'The file button was not found. Run ax-dump and update lib/ui-map.js.' },
  PICKER_NOT_OPEN: { action: 'The file picker did not open. Try again; if it repeats, run ax-dump.' },
  PICKER_ALREADY_OPEN: { stop: true, action: 'A file picker is already open in LINE. Ask the user to close it.' },
  PICKER_VIEW: { action: 'Ask the user to switch LINE\'s file picker to list view once (it remembers the view).' },
  PANEL_FOLDER_UNKNOWN: {
    action:
      'The file panel opened in a folder this tool could not find on disk (details.shown is the name it showed), or did not list the staging folder made there, so it was cancelled: nothing was sent or saved, and no staging folder was left behind. LINE opens its panels where they were last used; tell the user which folder it showed.',
  },
  PANEL_FOLDER_TRACKED: {
    stop: true,
    action:
      'The save panel opened in a folder that a git repo tracks (details.folder), so it was cancelled before the chat was saved there. Ask the user to save one LINE chat by hand into Downloads (or a git-ignored folder), so the panel opens there next time.',
  },
  PICKER_SELECTION_MISMATCH: { action: 'The picker did not list or select exactly the staged files, so it was cancelled. Nothing was sent.' },
  PICKER_FOLDER_NOT_OPENED: {
    action:
      'The picker did not open the staging folder (or not only it), so it was cancelled and the folder deleted. Nothing was sent. Check LINE on screen; if it repeats, tell the user.',
  },
  NOT_TARGET: { action: 'The row under the pointer did not show the expected name, so nothing was clicked. Check LINE on screen.' },
  FILE_UNSUPPORTED: {
    stop: true,
    action:
      'LINE does not send this file type as it is: it offered to zip it, and the offer was declined (details.declined says how; null means the question is still on screen). If details.phase is "drop", it came before anything was sent: nothing went out. Otherwise most likely nothing went out: read the chat, then run resolve. To send it anyway, zip the file yourself and send the .zip, with the workflow\'s approval.',
  },
  FILE_REJECTED: {
    stop: true,
    action:
      'LINE refused the file (details.texts says why: too large, in use, a limit). If details.phase is "drop", it came before anything was sent: nothing went out. Otherwise most likely nothing went out: read the chat, then run resolve. Tell the user.',
  },

  // send-files by drag and drop (the default)
  SEND_DIALOG_OPEN: {
    stop: true,
    action: 'LINE already shows a "Send files" dialog (maybe the user\'s). Nothing was dragged or clicked. Ask the user to close it, then try again.',
  },
  DRAG_FAILED: {
    action:
      'The files could not be dragged onto the chat (details.reason, or details.drag.error from the helper: the start or drop point covered, the drag did not start, LINE not in front at the drop point, the message area too small). Nothing was dropped or sent. Check LINE on screen and try again; if it repeats, tell the user.',
  },
  DROP_REFUSED: {
    action:
      'LINE did not take the dropped files (the drag ended with no operation) and showed no dialog. Nothing was sent. Check that the chat is open with its messages showing, then try again; if it repeats, the drop point needs recalibrating (lib/ui-map.js DROP).',
  },
  SEND_DIALOG_MISSING: {
    action:
      'The drag went through, but LINE showed no "Send files" dialog and no new file bubble. Nothing was sent. Check LINE on screen; if it repeats, the dialog\'s words may differ (lib/ui-map.js SEND_DIALOG).',
  },
  SEND_DIALOG_MISMATCH: {
    action:
      'LINE\'s "Send files" dialog did not hold exactly these files (details.mismatch: count, names or changed; details.dialog: what OCR read). It was closed without sending (details.closed), so nothing was sent. Check the files; if OCR misread them, recalibrate lib/ui-map.js SEND_DIALOG from details.dialog.texts.',
  },
  SEND_DIALOG_UNKNOWN: {
    action:
      'LINE showed another dialog after the drop (for photos, say; details.texts is its text, read by OCR). It was closed without sending, so nothing was sent. Recalibrate lib/ui-map.js SEND_DIALOG from details.texts with the user.',
  },
  SEND_BUTTON_UNSAFE: {
    action:
      'The "Send (N)" button read by OCR was not on a LINE control that may be clicked (details.hit), so it was not clicked. The dialog was closed and nothing was sent. Run ax-dump and update lib/ui-map.js DIALOG_CLICK_ROLES.',
  },
  SEND_DIALOG_STUCK: {
    stop: true,
    action:
      'A dialog LINE showed after the drop could NOT be closed (details.tried; details.afterSend says whether Send had been clicked). Tell the user now: it is still on screen with its Send button. Never press Send; the user closes it with its X. Then read the chat, and run resolve if the key is uncertain.',
  },
  PICKER_STILL_OPEN: { stop: true, action: 'The picker stayed open after Open. Check LINE on screen and tell the user.' },
  PICKER_BUTTON: { action: 'The panel\'s Open, Save or Cancel button was not found or was disabled. Check LINE on screen (details.panel says whether it was cancelled).' },
  PANEL_NO_NAME: { action: 'The save panel had no file-name field, so it was cancelled. Run read --ocr instead.' },
  PANEL_SCRIPT_FAILED: {
    action: 'System Events could not read or press LINE\'s file panel. Check LINE on screen: details.panel says whether the panel was cancelled.',
  },
  NOAUTOMATION: {
    stop: true,
    action:
      'Ask the user to allow the app that runs this agent to control System Events: System Settings > Privacy & Security > Automation. Never click a macOS permission prompt yourself.',
  },

  // friends
  CAPTCHA: { stop: true, action: 'LINE asks for a CAPTCHA. Never solve it: the user adds the remaining friends by hand.' },
  RATE_LIMIT: { stop: true, action: 'LINE reports a limit. Stop for now and tell the user.' },
  PROFILE_CHOICE: { stop: true, action: 'LINE asks which profile to use for this friend. Pass --profile NAME, or let the user choose.' },
  ADD_BUTTON_NOT_FOUND: { action: 'The Add button was not found in the Friend search popup. Nothing was added.' },

  // reading
  READ_EMPTY: { action: 'The saved chat (or the screen, with --ocr) had no messages. Try --screenshot for a picture of the chat.' },
  CHAT_MENU_NOT_FOUND: {
    action:
      'The chat menu (⋮ at the right of the chat header) was not found, did not open, or could not be read; it was closed again. Use read --ocr, and see the pictures saved in the log dir.',
  },
  SAVE_ITEM_NOT_FOUND: {
    action: 'The chat menu had no save-chat item (details list what it had); the menu was closed. Use read --ocr.',
  },
  SAVE_PANEL_NOT_OPEN: { action: 'No save panel opened. Check LINE on screen; use read --ocr for now.' },
  SAVE_PANEL_UNEXPECTED: {
    stop: true,
    action: 'The save panel was not as expected, so it was cancelled. Look at LINE with the user before trying again.',
  },
  EXPORT_NOT_FOUND: {
    stop: true,
    action:
      'Save was pressed, but the export (details.name) was not in any folder searched (details.searched). Tell the user: it is in the folder the save panel showed (details.shown), and holds chat text, so it should be moved into a private folder or deleted.',
  },
  CLIPBOARD_RESTORE_FAILED: { stop: true, action: 'The user\'s clipboard could not be restored. Tell the user that what it held may be lost.' },
  NOSCREEN: {
    stop: true,
    action:
      'Screen Recording is off, and chat titles can only be read from the screen. Ask the user to turn on the app that runs the agent under System Settings > Privacy & Security > Screen & System Audio Recording. Never click the prompt yourself.',
  },

  // the virtual tablet (line-tablet)
  TABLET_TOOLS_MISSING: {
    action:
      'A program that this tool needs is not there: the message says which. docs/setup.md installs Java under "Before you start", and Android\'s tools in step 2. If it is in another folder, set JAVA_HOME or ANDROID_HOME to that.',
  },
  TABLET_START_FAILED: {
    action:
      'The virtual tablet did not start. The end of details.said is why, in the emulator\'s own words. If it is about hardware acceleration, KVM or a hypervisor, docs/setup.md says how to turn that on, under "Before you start".',
  },
  TABLET_MISSING: { action: 'There is no virtual tablet yet: make it, as step 3 of docs/setup.md says.' },
  TABLET_FAILED: {
    action:
      'The virtual tablet did not do what it was told (details), as can happen when the computer is very busy: try again. If it repeats, run `line-tablet stop` first; the next command starts the tablet anew.',
  },
  TABLET_NO_LINE: { action: 'LINE is not on the virtual tablet yet: install it, as step 4 of docs/setup.md says.' },
  TABLET_OFFLINE: { action: 'Check that the computer is online. If it is, run `line-tablet stop`: the next command starts the tablet again.' },
  TABLET_SIGNED_OUT: {
    stop: true,
    action:
      'Run `line-tablet sign-in` in the background, and give the user the link that it prints: it opens on this computer, and shows a code to scan with LINE on the phone. Step 5 of docs/setup.md has the details.',
  },
  TABLET_SCREEN: {
    action:
      'LINE on the tablet showed a screen this tool does not know. With --log-dir, details.screenshot is a picture of it: look at it, then try again. If it repeats, run `line-tablet stop` first. If it still repeats, see docs/troubleshooting.md.',
  },
  TABLET_EXISTS: {
    action:
      'There is a virtual tablet already. It was left as it is, because LINE may be signed in there. docs/setup.md says what comes next, under "Where to go on".',
  },
  TABLET_IMAGE_MISSING: { action: 'The Android for the tablet is not there: install it, as step 2 of docs/setup.md says.' },
  LINE_PACKAGE_REFUSED: {
    action:
      'This is not a package of LINE\'s own that runs on the tablet: details say which file, and why. Nothing was installed. Step 4 of docs/setup.md says which one to get.',
  },

  // anything else
  NODE_TOO_OLD: { action: 'Run it with a newer Node, or install one: docs/setup.md says how, under "Before you start".' },
  UNEXPECTED_DIALOG: { stop: true, action: 'LINE showed a window this tool does not know. Look at it with the user before going on.' },
  HELPER_BUILD_FAILED: { action: 'Install the Xcode command line tools (xcode-select --install), then try again.' },
  HELPER_FAILED: { action: 'The native helper failed. Run the command again; if it repeats, report the details.' },
  TIMEOUT: { action: 'LINE did not answer in time. Check that it is responsive, then try again.' },
  UNSUPPORTED_PLATFORM: {
    action:
      'This tool can\'t run here. line-tablet needs a Mac with Apple silicon (and a Node made for that), or Linux or Windows with an Intel or AMD processor. line-desktop drives LINE\'s Mac app, so it needs a Mac.',
  },
  INTERRUPTED: { action: 'The command was stopped by a signal. Check LINE on screen before trying again.' },
};

const BUG = 'This is a bug in this tool. Report it at https://github.com/joffreeai/line-tablet/issues, without a name or any text from a chat.';

export class LineError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'LineError';
    this.code = code;
    this.details = details;
  }
}

export function errorPayload(err) {
  if (!(err instanceof LineError)) {
    return { code: 'INTERNAL', message: String(err?.message ?? err), action: BUG };
  }
  let info = CODES[err.code] ?? {};
  // After the step that sends, no error means "try again".
  if (err.details?.logged === 'uncertain' && !info.stop) info = CODES.SEND_UNCONFIRMED;
  const out = { code: err.code, message: err.message, action: info.action ?? '' };
  if (info.stop) out.stop = true;
  if (err.details !== undefined) out.details = err.details;
  return out;
}
