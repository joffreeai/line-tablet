// Where LINE's controls sit in its accessibility tree, and the words its windows use.
// LINE for Mac 26.x is a Qt app. When LINE changes, fix this file: run
// `line-desktop ax-dump --log-dir <private dir>` and compare.
//
// A path is a list of steps from a window. { role, nth } picks the nth child (from 0) with
// that role, like AppleScript's "text area 1 of splitter group 1 of window".

export const MAIN_WINDOW = { title: 'LINE' };

export const PATHS = {
  // the right-hand split group: header, messages and the input box
  chatPane: [{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }],
  input: [{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }, { role: 'AXTextArea' }],
  messages: [{ role: 'AXSplitGroup' }, { role: 'AXSplitGroup' }, { role: 'AXList' }],
  // the chat list on the left and its search box
  chatList: [{ role: 'AXSplitGroup' }, { role: 'AXList' }],
  chatSearch: [{ role: 'AXSplitGroup' }, { role: 'AXTextField' }],
};

// LINE 26.5 exposes no text for chat titles, chat-list rows or messages (checked 13 Nov 2026). LINE 26.6
// (22 Nov) puts the text of a chat-list cell in its AX title, but only for rows it has made available (a
// search's rows come and go), so the picture is still the reliable source:
// the title is read by OCR from the header, between the top of the outer split group and
// the top of the message list (or this many points above the list).
export const HEADER_BAND = 56;
export const OCR_LANGUAGES = ['zh-Hant', 'en-US'];
// The first recognition of a new helper build waits while macOS compiles its models: 45 s to 126 s
// on a busy Mac (27 Dec 2026). It keeps them per helper build and per macOS build. A run killed
// meanwhile keeps nothing, so a short limit fails every time. Less than the UI lock's (state.js).
export const OCR_READY_TIMEOUT_MS = 8 * 60_000;

// The file (paperclip) icon is not in the AX tree either. It sits in the toolbar under the
// input box, this many points from the chat pane's left and bottom edges (the window's
// point 396,835 in a window of 1126 x 858).
export const ATTACH_ICON = { fromLeft: 26, fromBottom: 23 };

// The chat-list search box is in the AX tree only while it has focus (dumps of 13 and 15 Nov
// 2026). Otherwise it is found by its placeholder text, or by where it sits: 12 points below
// the top of the left column, 38 points tall, across most of the chat list's width.
export const SEARCH_BOX = { fromTop: 12, height: 38, xFraction: 0.4 };

// What a click may land on, checked just before it: the spot for the search box (never a row,
// button or link), a chat-list row, and a label in a popup (never its text field).
export const SEARCH_CLICK_ROLES = new Set(['AXTextField', 'AXGroup', 'AXSplitGroup', 'AXScrollArea', 'AXStaticText', 'AXUnknown', 'AXWindow']);
export const ROW_CLICK_ROLES = new Set(['AXRow', 'AXCell', 'AXStaticText']);
// LINE 26.6 shows the rows of a chat-list search to accessibility only some of the time: the
// element under such a row then has no role, or is the list itself (29 Nov 2026).
// A row read from the screen may therefore be clicked on its name with those too, and only
// there: the point is on text OCR read as the chat's name, inside the chat list, a list under it
// must be the chat list (same frame), and the chat's header title is checked afterwards. LINE 26.7
// reports a whole row as a button without a name about one time in six (27 Dec 2026): a button
// as wide as the list and of a row's height is the row. Any other button (Create chat, a section's
// header, See more) is refused.
export const SEARCH_ROW_CLICK_ROLES = new Set([...ROW_CLICK_ROLES, '', 'AXList', 'AXButton']);
export const SEARCH_ROW_BUTTON = { minH: 50, maxH: 100 };
export const POPUP_CLICK_ROLES = new Set(['AXButton', 'AXGroup', 'AXStaticText', 'AXUnknown', 'AXWindow', 'AXScrollArea']);
// The chat menu button and its menu's items: LINE's own window, never a text box or link.
export const MENU_BUTTON_ROLES = new Set(['AXButton', 'AXMenuButton', 'AXGroup', 'AXSplitGroup', 'AXUnknown', 'AXImage', 'AXWindow']);
export const MENU_ITEM_ROLES = new Set([
  'AXMenuItem', 'AXMenu', 'AXButton', 'AXGroup', 'AXUnknown', 'AXWindow', 'AXStaticText',
  'AXList', 'AXRow', 'AXCell', 'AXSplitGroup', 'AXImage', 'AXScrollArea', 'AXPopover',
]);
// A click that closes a menu read from the screen lands in the chat's input box: LINE does
// nothing with it but put the caret there. A click that focuses a popup lands on its title bar.
export const INPUT_CLICK_ROLES = new Set(['AXTextArea']);
export const TITLE_BAR_ROLES = new Set(['AXWindow', 'AXStaticText', 'AXGroup', 'AXUnknown']);

// The result of a chat-list search, as LINE 26.6 draws it: sections ("Chats 8", "Messages 13"),
// five rows each before "See more", and per row an avatar, the chat's name on the first line of
// a text column, a preview under it and a time at the right. In points from the list's left
// edge (29 Nov 2026): section headers at 16 to 18, names at 84, rows 71 tall and
// at least 40 between the last line of one row and the name of the next.
export const SEARCH_ROWS = {
  headerMaxX: 45,
  textMinX: 55,
  textMaxX: 120,
  // A line more than this far below the line above it starts a new row.
  rowGap: 30,
  // How much of a name LINE must show before a cut-off name (ending in "…") may stand for it.
  minPrefix: 4,
  minConfidence: 0.3,
  maxRows: 40,
  // How large the list's picture is read, in the order tried: larger only when no name matches.
  scales: [1, 2, 3],
  // How much of a name OCR may misread and still be it: one character in five, three at most.
  charsPerSlip: 5,
  maxSlips: 3,
};

// Menu-bar items, as title patterns: View > Chats shows the chat list (and its search box).
export const MENU = {
  chats: ['^(view|顯示|檢視|表示)$', '^(chats?|聊天|トーク)$'],
};

// The button that opens the file picker, tried in order.
export const ATTACH_BUTTONS = [
  { role: 'AXButton', descriptionRe: '^(file|files|send files?|attach|attachment|檔案|傳送檔案|ファイル)$' },
  { role: 'AXButton', helpRe: '^(file|send files?|檔案|ファイル)' },
];

export const FRIEND_POPUP_TITLES = ['Friend search', '搜尋好友', '友だち検索'];
export const ADD_BUTTON = { role: 'AXButton', titleRe: '^(add|加入|新增|追加)$' };
export const CONTINUE_BUTTON = { role: 'AXButton', titleRe: '^(continue|ok|確定|繼續|続ける)$' };

// LINE green, for finding the Add button in a screenshot when AX shows no button.
export const LINE_GREEN = { rgb: [6, 199, 85], tolerance: [40, 35, 40] };

// Sending files by drag and drop (send-files, the default way), as a file is dragged from Finder
// onto the open chat (lib/drop.js, native/line-ax.swift drag-files).
export const DROP = {
  // The drop point: in the message area (below the chat header, above the input box), at these
  // fractions of its width and height, at least `margin` points inside it.
  xFraction: 0.6,
  yFraction: 0.5,
  margin: 24,
  // The drag starts `offset` points left of the drop point, on the helper's panel (`panel`
  // points a side, centred on the start), so the panel never covers the drop point.
  offset: 160,
  panel: 56,
  // The helper's mouse events: `steps` moves of `stepMs` to the drop point, then `hoverMs` there
  // with moves of a point (Qt takes a drop only after a few drag-move events). It waits up to
  // `startTimeoutMs` for the drag to start and `endTimeoutMs` for it to end after the button is
  // let go, and stops whatever happens after `timeoutMs`. Node waits `helperTimeoutMs` for it:
  // more than `timeoutMs`, so the helper always lets go of the button itself.
  steps: 12,
  stepMs: 25,
  hoverMs: 400,
  startTimeoutMs: 4000,
  endTimeoutMs: 8000,
  timeoutMs: 30_000,
  helperTimeoutMs: 60_000,
  // After the drop: how long to look for LINE's dialog (a drag that never reached LINE: only a
  // short look), how long a dialog that does not pass its checks yet may take to settle, and
  // the pause between two reads of the screen (each read is a screenshot and OCR of LINE's
  // window, slow on a busy Mac).
  dialogTimeoutMs: 15_000,
  shortTimeoutMs: 4000,
  settleMs: 3000,
  pollMs: 1200,
  // Closing a dialog without sending (its X, then Escape), and after Send.
  closeTimeoutMs: 4000,
  sentTimeoutMs: 10_000,
};

// LINE's dialog after a drop, read by OCR (LINE draws it inside its main window, with no text
// in the AX tree): the title "Send files", an X at the top right,
// one row per file (an icon, the name, the size such as "1KB") and a full-width green "Send (N)"
// button, N the number of files. `send-files --dry-run` returns the text of the real one
// (`dialog.texts`): when LINE changes it, fix these strings here.
export const SEND_DIALOG = {
  title: /^(send files?|傳送檔案|ファイルを送信)$/i,
  // "Send (N)". OCR may read the digit 1 as l, I or |, and 0 as O; the count is read back as digits.
  sendButton: /^(?:send|傳送|送信)\s*\(\s*([0-9lI|oO]{1,3})\s*\)$/i,
  // A row's size, on a line of its own or after the name: "1KB", "58 B", "1.2 MB".
  size: /^\d+(?:[.,]\d+)?\s*(?:[KMGT]i?B|B|bytes?)$/i,
  sizeAfterName: /\s+\d+(?:[.,]\d+)?\s*(?:[KMGT]i?B|B|bytes?)$/i,
  // Another dialog a drop may open (for photos or videos, say), and the words on any dialog's
  // buttons: either one, new after the drop, means a dialog that is not "Send files".
  otherTitle: /^send\s+(photos?|images?|pictures?|videos?|media|albums?)\b|^傳送(照片|圖片|相片|影片)|^(写真|画像|動画)を送信/i,
  buttonWord: /^(send|cancel|close|ok|傳送|取消|關閉|確定|送信|キャンセル|閉じる)$/i,
  // The button that closes a notice (a refusal): OK or Close.
  okButton: /^(ok|close|確定|關閉|好|閉じる)$/i,
  // The X has no text and no AX entry. It is clicked at the title's height, at the mirror of the
  // title's left edge around the Send button's centre (the dialog is about symmetric around its
  // full-width button), `closeInset` points further in; never within `closeGap` points of the
  // Send button. If that does not close the dialog, Escape does (only while it is on screen).
  closeInset: 10,
  closeGap: 40,
  // A file row lies inside the dialog: between the title's left edge and its mirror around the
  // Send button's centre, with this many points to spare either way. The dialog
  // is about 310 points wide, with 15 points between its edges and the title or the button.
  rowPad: 20,
  // Chat bubbles hug the message area's edges (theirs start near its left edge, after the
  // avatar; mine end near its right edge); a dialog's buttons sit well inside. Words a chat
  // message may also say ("OK", "Cancel", a lone "Send files") count only on a line at least this
  // many points inside both edges, and a refusal (such as 使用中) only with such a button, so a
  // reply that comes in during the drop is never taken for a dialog (closing it would end in
  // Escape, which closes the chat).
  edge: 100,
  minConfidence: 0.3,
  maxTexts: 40,
};

// What a click in a dialog LINE drew may land on (its X, its Send button, its OK): LINE's own
// window, never a text box, a link or a menu item. Qt may expose the dialog as buttons, or not
// at all (then the hit is the part of the chat behind it).
export const DIALOG_CLICK_ROLES = new Set([
  'AXButton', 'AXGroup', 'AXStaticText', 'AXUnknown', 'AXWindow', 'AXSheet', 'AXImage',
  'AXScrollArea', 'AXSplitGroup', 'AXList', 'AXRow', 'AXCell', 'AXLayoutArea',
]);

export const TEXT = {
  userNotFound: /user not found|找不到|見つかりません/i,
  alreadyFriend: /already (your )?friend|is \S{4,9} your friend|已(經)?是(您|你)?的?好友|すでに友だち|既に友だち/i,
  captcha: /captcha|verification code|security code|enter the (number|code)|驗證碼|認証コード|画像認証/i,
  limit: /too many|limit|try again later|稍後再試|上限|しばらくして/i,
  selectProfile: /select (a )?profile|選擇個人檔案|プロフィールを選択/i,
  // The profile popup of an existing friend has a "Chats" button that opens the chat.
  chatsButton: /^(chats?|聊天|トーク)$/i,
  // The Friend search popup's button that adds the account.
  addButton: /^(add|加入|新增|追加)$/i,
  searchPlaceholder: /search|搜尋|搜索|検索/i,
  menuButton: /menu|more|選單|更多|メニュー/i,
  // The chat menu's item that saves the chat as a text file: the specific wording first,
  // then any single "save" or "export" item.
  saveChat: /save\s*chat|export\s*chat|儲存聊天|保存聊天|匯出聊天|トーク.{0,4}保存/i,
  saveAny: /\bsave\b|\bexport\b|儲存|保存|匯出/i,
  readMark: /^(read|已讀|既読)(\s*\d+)?$/i,
  dayWord: /^(today|yesterday|今天|昨天|今日|昨日)$/i,
  // What LINE says about files it will not send as they are (its own strings, LINE 26.5): it
  // offers to zip a format it does not take ("Compress and send the file?", "Zip and send it?",
  // "Send the rest of the files?"), or refuses a file (too large, in use, over a limit). For a
  // supported file it asks nothing. The offer is checked first: it may also say "can't be sent".
  fileOffer: /(compress|zip) and send|send the rest of the files|壓縮(再|並)傳送|傳送其餘的檔案|圧縮して送信/i,
  fileRefused:
    /unable to send|can'?t be sent|cannot be sent|exceeds the limit|you can (only )?send (up to|audio|video)|file is in use|無法傳送|最多可傳送|檔案上限|使用中|送信できません|までしか送信/i,
  declineButton: /^(cancel|no|取消|否|キャンセル|いいえ)$/i,
  // A chat-list search (LINE 26.6): its section headers, of which only Chats lists chats by
  // name (Messages lists chats whose messages match), its "See more" row, and "No results".
  searchSection: /^(chats|messages|friends|groups|open\s?chats|official accounts|聊天|訊息|好友|群組|トーク|メッセージ)(?![a-z])/i,
  chatsSection: /^(chats|聊天|トーク)(?![a-z])/i,
  messagesSection: /^(messages|訊息|メッセージ)(?![a-z])/i,
  seeMore: /^(see\s?more|顯示更多|查看更多|もっと見る)/i,
  noResults: /^(no results|找不到|沒有結果|該当なし|検索結果はありません)/i,
  // LINE 26.6 puts a row of actions under the newest file bubble, "Save | Save as... | Share"
  // and LINE 26.7 adds "Send to Keep Memo" to it. OCR reads it as one
  // line or a line per word, and a bar now and then as "I" or "1"; it is no message text.
  fileActions:
    /^\s*(?:(?:save(?:\s*as)?(?:\s*(?:\.{2,}|…))?|share|send\s*to\s*keep\s*memo|儲存|另存(?:新檔)?(?:\s*(?:\.{2,}|…))?|分享|保存|名前を付けて保存|共有)\s*(?:[|｜]|\b[Il1]\b)?\s*)+$/i,
};

