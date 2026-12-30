import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyWindows, dialogError } from '../lib/chat.js';
import { addFriendCommand } from '../lib/commands/add-friend.js';
import { openChatCommand } from '../lib/commands/open-chat.js';
import { sendTextCommand } from '../lib/commands/send-text.js';
import { readHalt, readRecords } from '../lib/sendlog.js';
import { FakeUI, makeCtx, tempDir } from './helpers/fake-ui.js';

const statuses = (dir, key) => readRecords(dir).filter((r) => r.key === key).map((r) => r.status);
const SHOP = 'line://ti/p/@shop1';
const PERSON = 'line://ti/p/~sample.person';

test('classifyWindows: the friend popup, and dialogs that were not there before', () => {
  const main = { title: 'LINE', subrole: 'AXStandardWindow', main: true };
  const chatWindow = { title: 'Sample Shop', subrole: 'AXStandardWindow' };
  const before = [main, chatWindow];
  const now = [main, chatWindow, { title: 'Friend search' }, { title: 'LINE', subrole: 'AXDialog', modal: true }];
  const c = classifyWindows(now, { friendTitles: ['Friend search'], before });
  assert.equal(c.popup.title, 'Friend search');
  assert.deepEqual(c.dialogs.map((d) => d.subrole), ['AXDialog']);
});

test('dialogError: not found, CAPTCHA, limit, anything else', () => {
  assert.equal(dialogError(['User not found.']).code, 'USER_NOT_FOUND');
  assert.equal(dialogError(['Enter the verification code']).code, 'CAPTCHA');
  assert.equal(dialogError(['Too many requests. Try again later.']).code, 'RATE_LIMIT');
  assert.equal(dialogError(['Something new']).code, 'UNEXPECTED_DIALOG');
});

test('open-chat by title: View > Chats, search, click the matching row, check the title', () => {
  const ui = new FakeUI({ title: 'Other' });
  const out = openChatCommand(makeCtx(ui), { chat: 'Keep Memo' });
  assert.equal(out.chat.title, 'Keep Memo');
  assert.equal(out.chat.via, 'list');
  assert.deepEqual(out.chat.search, { chatsView: true, via: 'ax', method: 'ax', cleared: true });
  assert.equal(ui.called('showChats'), 1);
  assert.deepEqual(ui.searchValues, ['', 'Keep Memo', '']);
  assert.equal(ui.search.value, '');
  assert.equal(ui.called('restoreFront'), 1);
});

test('open-chat by title: a hidden search box is clicked on its placeholder first', () => {
  const ui = new FakeUI({ title: 'Other', searchExposed: false, searchHideAfterRow: true });
  const out = openChatCommand(makeCtx(ui), { chat: 'Keep Memo' });
  assert.equal(out.chat.title, 'Keep Memo');
  assert.equal(out.chat.search.via, 'ocr');
  assert.equal(out.chat.search.cleared, true);
  // Two clicks on the box (before typing, and again to clear it after the row) and one on the row.
  assert.equal(ui.called('clickAt'), 3);
  assert.equal(ui.search.value, '');
});

test('open-chat by title: with no placeholder read, the box is clicked where LINE draws it', () => {
  const ui = new FakeUI({ title: 'Other', searchExposed: false, searchPlaceholder: false });
  const out = openChatCommand(makeCtx(ui), { chat: 'Keep Memo' });
  assert.equal(out.chat.search.via, 'layout');
  assert.equal(out.chat.title, 'Keep Memo');
});

test('open-chat by title: a search box that never shows stops before anything is typed', () => {
  const ui = new FakeUI({ title: 'Other', searchExposed: false, searchRevealOnClick: false });
  assert.throws(() => openChatCommand(makeCtx(ui), { chat: 'Keep Memo' }), (e) => {
    assert.equal(e.code, 'SEARCH_FAILED');
    assert.equal(e.details.spot.via, 'ocr');
    return true;
  });
  assert.equal(ui.called('setSearchText'), 0);
  assert.equal(ui.title, 'Other');
});

test('open-chat by title: when text set through AX does not start the search, it is typed', () => {
  const ui = new FakeUI({ title: 'Other', chats: ['Jane Doe', 'Sample Shop', 'Keep Memo'], visibleRows: 2, searchAxFilters: false });
  const out = openChatCommand(makeCtx(ui), { chat: 'Keep Memo' });
  assert.equal(out.chat.title, 'Keep Memo');
  assert.equal(out.chat.search.method, 'keys');
  assert.equal(out.chat.search.cleared, true);
  assert.equal(ui.search.value, '');
  assert.equal(ui.search.filter, '');
});

test('open-chat by title: old text in the box is cleared before typing', () => {
  const ui = new FakeUI({ title: 'Other', searchValue: 'left over' });
  openChatCommand(makeCtx(ui), { chat: 'Keep Memo' });
  assert.deepEqual(ui.searchValues, ['', 'Keep Memo', '']);
});

test('open-chat by title: a box that cannot be cleared stops; the title is never typed', () => {
  const ui = new FakeUI({ title: 'Other', searchValue: 'left over', searchSticky: true });
  assert.throws(() => openChatCommand(makeCtx(ui), { chat: 'Keep Memo' }), { code: 'SEARCH_FAILED' });
  assert.equal(ui.calls.filter((c) => c[0] === 'setSearchText' && c[1] === 'Keep Memo').length, 0);
});

test('open-chat by title: a failed search leaves the box empty', () => {
  const ui = new FakeUI({ title: 'Other' });
  assert.throws(() => openChatCommand(makeCtx(ui), { chat: 'Nobody Here' }), (e) => {
    assert.equal(e.code, 'CHAT_NOT_FOUND');
    assert.equal(e.details.search.cleared, true);
    return true;
  });
  assert.equal(ui.search.value, '');
  assert.equal(ui.title, 'Other');
});

test('open-chat by title: a row that has no role yet at the first look is clicked on a second look', () => {
  const ui = new FakeUI({ title: 'Other', rowHitBlank: 1 });
  assert.equal(openChatCommand(makeCtx(ui), { chat: 'Keep Memo' }).chat.title, 'Keep Memo');
  assert.equal(ui.calls.filter((c) => c[0] === 'clickAt').length >= 2, true);
  // Still nothing there after the pause: stop, nothing clicked.
  const stuck = new FakeUI({ title: 'Other', rowHitBlank: 5 });
  assert.throws(() => openChatCommand(makeCtx(stuck), { chat: 'Keep Memo' }), (e) => {
    assert.equal(e.code, 'SEARCH_FAILED');
    assert.equal(e.details.hit, '');
    return true;
  });
  assert.equal(stuck.title, 'Other');
});

test('open-chat by title: an exact row wins over a longer title', () => {
  const ui = new FakeUI({ title: 'Other', chats: ['Keep Memo 2', 'Keep Memo'] });
  assert.equal(openChatCommand(makeCtx(ui), { chat: 'Keep Memo' }).chat.title, 'Keep Memo');
});

test('open-chat when the chat is already open does not click', () => {
  const ui = new FakeUI({ title: 'Keep Memo' });
  const out = openChatCommand(makeCtx(ui), { chat: 'Keep Memo', stay: true });
  assert.equal(out.chat.via, 'already-open');
  assert.equal(ui.called('click'), 0);
  assert.equal(ui.called('restoreFront'), 0);
});

const person = (extra = {}) => ({ links: { [PERSON]: { title: 'Sample Person', personalFriend: true } }, ...extra });
// The profile popup's Chats button has worked in the real LINE: no --experimental needed.
const openPerson = (ui, opts = {}) => openChatCommand(makeCtx(ui), { id: 'sample.person', expectTitle: 'Sample Person', ...opts });

test('a link of unknown kind that opens the profile popup goes through Chats too', () => {
  const link = 'line://ti/p/AbCdEf12';
  const ui = new FakeUI({ links: { [link]: { title: 'Sample Person', personalFriend: true } } });
  const out = openChatCommand(makeCtx(ui), { link: 'https://line.me/ti/p/AbCdEf12', expectTitle: 'Sample Person' });
  assert.equal(out.chat.title, 'Sample Person');
  assert.equal(out.chat.via, 'link-chats');
  assert.equal(ui.chatsPresses, 1);
  assert.equal(ui.extraWindows.length, 0);
});

test('open-chat by ID, existing friend (personal account): Chats opens the chat behind the popup, which is closed', () => {
  // LINE 26.5 leaves the popup open after Chats: the title decides, not the popup.
  const ui = new FakeUI(person());
  const out = openPerson(ui);
  assert.deepEqual(out.chat, { title: 'Sample Person', via: 'link-chats', pressed: 'ocr', tries: 1 });
  assert.equal(ui.chatsPresses, 1);
  assert.equal(ui.called('focusWindow'), 1);
  assert.equal(ui.called('popupTitleBar'), 1);
  assert.equal(ui.called('closeWindow'), 1);
  assert.equal(ui.extraWindows.length, 0);
  assert.equal(ui.called('openUrl'), 1);
});

test('open-chat by ID, existing friend: a popup that closes by itself after Chats works too', () => {
  const ui = new FakeUI(person({ popupStaysOpen: false }));
  assert.equal(openPerson(ui).chat.title, 'Sample Person');
  assert.equal(ui.called('closeWindow'), 0);
});

test('open-chat by ID, existing friend: an AX Chats button is pressed instead', () => {
  const ui = new FakeUI(person({ popupAxChats: true }));
  const out = openPerson(ui);
  assert.equal(out.chat.pressed, 'ax');
  assert.equal(ui.called('pressButton'), 1);
  assert.equal(ui.chatsPresses, 1);
});

test('open-chat by ID, existing friend: a press that opens nothing gets one more try through the link', () => {
  const ui = new FakeUI(person({ chatsPressesIgnored: 1 }));
  const out = openPerson(ui);
  assert.equal(out.chat.title, 'Sample Person');
  assert.equal(out.chat.tries, 2);
  assert.equal(ui.called('openUrl'), 2);
  assert.equal(ui.extraWindows.length, 0);
});

test('open-chat by ID, existing friend: presses that never open the chat stop with UI_NOT_FOUND, popup closed', () => {
  const ui = new FakeUI(person({ chatsPressesIgnored: 5, title: 'Other' }));
  assert.throws(() => openPerson(ui), (e) => {
    assert.equal(e.code, 'UI_NOT_FOUND');
    assert.equal(e.details.tries.length, 2);
    return true;
  });
  assert.equal(ui.chatsPresses, 2);
  assert.equal(ui.extraWindows.length, 0);
});

test('open-chat by ID, existing friend: no Chats label closes the popup and stops', () => {
  const ui = new FakeUI(person({ chatsLabel: 'Chat history' }));
  assert.throws(() => openPerson(ui), { code: 'UI_NOT_FOUND' });
  assert.equal(ui.chatsPresses, 0);
  assert.equal(ui.called('closeWindow'), 1);
  assert.equal(ui.extraWindows.length, 0);
});

test('open-chat by ID, existing friend: Chats opening another chat is WRONG_CHAT, with no second try', () => {
  const ui = new FakeUI(person({ chatsOpens: 'Someone Else' }));
  assert.throws(() => openPerson(ui), (e) => {
    assert.equal(e.code, 'WRONG_CHAT');
    assert.equal(e.details.seen, 'Someone Else');
    return true;
  });
  assert.equal(ui.called('openUrl'), 1);
  assert.equal(ui.extraWindows.length, 0);
});

test('open-chat by ID without --expect-title: the chat titled like the popup\'s name counts, even if it was open already', () => {
  const ui = new FakeUI(person({ title: 'Sample Person' }));
  const out = openChatCommand(makeCtx(ui), { id: 'sample.person' });
  assert.equal(out.chat.title, 'Sample Person');
  assert.equal(out.chat.via, 'link-chats');
});

test('send-text to an existing personal friend by ID goes through Chats', () => {
  const ui = new FakeUI(person());
  const out = sendTextCommand(makeCtx(ui), { id: 'sample.person', expectTitle: 'Sample Person', text: 'hello', key: 'p1', logDir: tempDir('log') });
  assert.equal(out.status, 'sent');
  assert.deepEqual(ui.sent, [{ chat: 'Sample Person', text: 'hello' }]);
});

test('a Friend search popup left open by an earlier run is closed before a link is opened', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop', friend: true } } });
  ui.showWindow('Friend search', { texts: ['Someone Else', 'This user is already your friend.'], buttons: [], textFields: 1 });
  const out = openChatCommand(makeCtx(ui), { id: '@shop1', expectTitle: 'Sample Shop' });
  assert.equal(out.chat.title, 'Sample Shop');
  assert.deepEqual(ui.calls.filter((c) => c[0] === 'closeWindow'), [['closeWindow', 'Friend search']]);
});

test('a leftover popup that shows a CAPTCHA is left for the user, and nothing is opened', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop', friend: true } } });
  ui.showWindow('Friend search', { texts: ['Enter the number in the image'], buttons: [], textFields: 1 });
  assert.throws(() => openChatCommand(makeCtx(ui), { id: '@shop1', expectTitle: 'Sample Shop' }), { code: 'CAPTCHA' });
  assert.equal(ui.called('openUrl'), 0);
  assert.equal(ui.called('closeWindow'), 0);
});

test('open-chat by ID for a non-friend closes the popup and says NOT_FRIEND', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } } });
  assert.throws(() => openChatCommand(makeCtx(ui), { id: '@shop1' }), { code: 'NOT_FRIEND' });
  assert.equal(ui.called('closeWindow'), 1);
});

test('open-chat by ID: "User not found." is dismissed and reported', () => {
  const ui = new FakeUI({ links: { [SHOP]: { notFound: true } } });
  assert.throws(() => openChatCommand(makeCtx(ui), { id: '@shop1' }), { code: 'USER_NOT_FOUND' });
  assert.equal(ui.called('dismissDialog'), 1);
});

test('open-chat stops on a modal dialog that was already open', () => {
  const ui = new FakeUI();
  ui.showWindow('', { texts: ['Enter the verification code'], buttons: ['OK'], textFields: 1 }, { modal: true });
  assert.throws(() => openChatCommand(makeCtx(ui), { chat: 'Keep Memo' }), { code: 'CAPTCHA' });
});

test('add-friend --until-popup reads the popup and closes it; nothing is added or logged', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } } });
  const out = addFriendCommand(makeCtx(ui), { id: '@shop1', untilPopup: true });
  assert.equal(out.status, 'stopped-at-popup');
  assert.deepEqual(out.popup.texts, ['Sample Shop', 'Some status line']);
  assert.equal(ui.addPresses, 0);
  assert.equal(ui.called('closeWindow'), 1);
});

test('add-friend for a personal account is refused until it passes a live test; --until-popup is not', () => {
  // Official accounts (an ID with @) passed on 26 Dec 2026. A link with a token may lead to a person.
  const token = 'line://ti/p/AbCdEf12';
  for (const [url, target] of [[PERSON, { id: 'sample.person' }], [token, { link: 'https://line.me/ti/p/AbCdEf12' }]]) {
    const ui = new FakeUI({ links: { [url]: { title: 'Sample Person' } } });
    const logDir = tempDir('log');
    assert.throws(() => addFriendCommand(makeCtx(ui), { ...target, key: 'a1', logDir }), (e) => {
      assert.equal(e.code, 'EXPERIMENTAL');
      assert.equal(e.details.unverified, 'addPersonalFriend');
      return true;
    });
    assert.equal(ui.probeCount, 0);
    assert.deepEqual(readRecords(logDir), []);
    assert.equal(addFriendCommand(makeCtx(ui), { ...target, untilPopup: true }).status, 'stopped-at-popup');
    assert.equal(ui.addPresses, 0);
    assert.equal(addFriendCommand(makeCtx(ui), { ...target, experimental: true, key: 'a1', logDir }).status, 'added');
  }
});

test('add-friend: the word Add is pressed, then the link opens the chat; logged once', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } }, addGreen: false });
  const logDir = tempDir('log');
  const out = addFriendCommand(makeCtx(ui), { id: '@shop1', key: 'a1', logDir });
  assert.equal(out.status, 'added');
  assert.equal(out.method, 'ocr');
  assert.equal(ui.addPresses, 1);
  // The popup is brought to the front first, so the click on Add is a press.
  assert.equal(ui.called('popupTitleBar'), 1);
  assert.deepEqual(statuses(logDir, 'a1'), ['started', 'committing', 'sent']);
  const again = addFriendCommand(makeCtx(new FakeUI()), { id: '@shop1', key: 'a1', logDir });
  assert.equal(again.status, 'duplicate');
});

test('add-friend: with no word read, LINE\'s green is pressed', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } }, addLabel: null });
  const out = addFriendCommand(makeCtx(ui), { id: '@shop1', key: 'a1', logDir: tempDir('log') });
  assert.equal(out.status, 'added');
  assert.equal(out.method, 'colour');
  assert.equal(ui.addPresses, 1);
});

test('add-friend: no Add by word or colour presses nothing, so the same key may try again', () => {
  const links = { [SHOP]: { title: 'Sample Shop' } };
  const ui = new FakeUI({ links, addLabel: null, addGreen: false });
  const logDir = tempDir('log');
  assert.throws(() => addFriendCommand(makeCtx(ui), { id: '@shop1', key: 'a1', logDir }), { code: 'ADD_BUTTON_NOT_FOUND' });
  assert.equal(ui.addPresses, 0);
  assert.deepEqual(statuses(logDir, 'a1'), ['started', 'committing', 'failed']);
  assert.equal(readHalt(logDir), null);
  assert.equal(addFriendCommand(makeCtx(new FakeUI({ links })), { id: '@shop1', key: 'a1', logDir }).status, 'added');
});

test('add-friend: a limit is what Add brings up, not a word in the account\'s own name', () => {
  const links = { [SHOP]: { title: 'Sample Unlimited' } };
  const named = new FakeUI({ links, addOutcome: 'stays' });
  assert.equal(addFriendCommand(makeCtx(named), { id: '@shop1', key: 'a1', logDir: tempDir('log') }).status, 'added');
  assert.equal(named.extraWindows.length, 0);

  const limited = new FakeUI({ links, addOutcome: 'limit' });
  const logDir = tempDir('log');
  assert.throws(() => addFriendCommand(makeCtx(limited), { id: '@shop1', key: 'a1', logDir }), { code: 'RATE_LIMIT' });
  assert.equal(readHalt(logDir).code, 'RATE_LIMIT');
  assert.deepEqual(statuses(logDir, 'a1'), ['started', 'committing', 'uncertain']);
});

test('add-friend stops at a CAPTCHA, never solves it, leaves it open and halts', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } }, addOutcome: 'captcha' });
  const logDir = tempDir('log');
  assert.throws(() => addFriendCommand(makeCtx(ui), { id: '@shop1', key: 'a1', logDir }), { code: 'CAPTCHA' });
  assert.equal(ui.addPresses, 1);
  assert.equal(ui.called('closeWindow'), 0);
  assert.equal(readHalt(logDir).code, 'CAPTCHA');
  assert.deepEqual(statuses(logDir, 'a1'), ['started', 'committing', 'uncertain']);
});

test('add-friend: a CAPTCHA already in the popup stops before Add', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } } });
  const realOpen = ui.openUrl.bind(ui);
  ui.openUrl = (url) => {
    realOpen(url);
    ui.texts['Friend search'] = { texts: ['Enter the number in the image'], buttons: ['OK'], textFields: 1 };
  };
  const logDir = tempDir('log');
  assert.throws(() => addFriendCommand(makeCtx(ui), { id: '@shop1', key: 'a1', logDir }), { code: 'CAPTCHA' });
  assert.equal(ui.addPresses, 0);
  assert.deepEqual(statuses(logDir, 'a1'), ['started', 'failed']);
  assert.equal(readHalt(logDir).code, 'CAPTCHA');
});

test('add-friend: the profile question without --profile stops', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } }, addOutcome: 'profile' });
  assert.throws(() => addFriendCommand(makeCtx(ui), { id: '@shop1', key: 'a1', logDir: tempDir('log') }), { code: 'PROFILE_CHOICE' });
});

test('add-friend for an existing friend: the link opens the chat', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop', friend: true } } });
  const out = addFriendCommand(makeCtx(ui), { id: '@shop1', untilPopup: true });
  assert.equal(out.status, 'already-friend');
  assert.equal(out.chat.title, 'Sample Shop');
});

test('add-friend takes no --chat', () => {
  assert.throws(() => addFriendCommand(makeCtx(new FakeUI()), { chat: 'A', untilPopup: true }), { code: 'USAGE' });
});

test('add-friend: the popup\'s own search box is not a CAPTCHA, and a misspelled "already your friend" is recognised', () => {
  const ui = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } } });
  const out = addFriendCommand(makeCtx(ui), { id: '@shop1', untilPopup: true });
  assert.equal(out.status, 'stopped-at-popup');

  const ui2 = new FakeUI({ links: { [SHOP]: { title: 'Sample Shop' } } });
  const realOpen = ui2.openUrl.bind(ui2);
  ui2.openUrl = (url) => {
    realOpen(url);
    ui2.texts['Friend search'] = { texts: ['Sample Shop', 'This user is aready your friend.'], buttons: ['Cancel', 'Chats'], textFields: 1 };
  };
  const out2 = addFriendCommand(makeCtx(ui2), { id: '@shop1', untilPopup: true });
  assert.equal(out2.status, 'already-friend');
});
