import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINE_PACKAGE } from '../../lib/android/device.js';
import { elements } from '../../lib/android/layout.js';
import { chatRows, dateOf, dated, doubtful, follow, foundRows, foundUnder, isStrip, isWhole, messageRows, newRows, placeAfter, placeAmong, placeFirst, put, standing, stepOf, trailFrom, whenOf } from '../../lib/android/rows.js';
import { lineWindow, uiNode } from '../helpers/fake-tablet.js';

// The rows that LINE's lists show, from invented layouts. Whole chats are read in line.test.js.

const node = (name, bounds, more = {}) => uiNode({ id: `${LINE_PACKAGE}:id/${name}`, bounds, ...more });
const listOf = (name, bounds, children) => elements(lineWindow([node(name, bounds, { children })]), LINE_PACKAGE);
const messagesOf = (...children) => messageRows(listOf('chathistory_message_list', [320, 78, 800, 1169], children));

const behind = (top, bottom) => node('chat_ui_row_clicktarget', [320, top, 800, bottom]);
const time = (text, top) => node('chat_ui_row_timestamp', [430, top, 490, top + 18], { text });
const face = (name, top) => node('chat_ui_row_thumbnail', [332, top, 372, top + 40], { desc: `${name}'s profile` });

test('chatRows and foundRows: only the fields that are there, with counts as numbers and clean titles', () => {
  const chats = chatRows(
    listOf('chat_list_recycler_view', [0, 78, 320, 1160], [
      node('main_tab_search_bar_hint_text', [16, 80, 300, 110], { text: 'Search' }),
      node('root', [0, 120, 320, 188], {
        children: [
          node('name', [78, 130, 180, 150], { text: 'Print  shop' }),
          node('member_count', [180, 130, 220, 150], { text: '(2,407)' }),
          node('date', [260, 130, 310, 150], { text: 'Yesterday' }),
          node('last_message', [78, 156, 250, 180], { text: 'See you\nthen' }),
          node('unread_message_count', [280, 156, 310, 176], { text: '999+' }),
        ],
      }),
      node('root', [0, 188, 320, 256], { children: [node('name', [78, 198, 180, 218], { text: 'Lee' })] }),
      node('root', [0, 256, 320, 324], { children: [node('name', [78, 266, 180, 286], { text: 'Open to all' }), node('square_chat_unread_message_count', [280, 292, 310, 312], { text: '12' })] }),
      node('root', [0, 324, 320, 392], { children: [node('name', [78, 334, 180, 354])] }),
    ]),
  );
  assert.deepEqual(chats, [
    { title: 'Print shop', members: 2407, unread: 999, when: 'Yesterday', preview: 'See you\nthen', top: 120, bottom: 188, center: [160, 154] },
    { title: 'Lee', top: 188, bottom: 256, center: [160, 222] },
    { title: 'Open to all', unread: 12, top: 256, bottom: 324, center: [160, 290] },
  ]);

  const found = foundRows(
    listOf('content_recycler_view', [0, 126, 800, 1220], [
      node('title_text_view', [16, 141, 92, 160], { text: 'Messages 9' }),
      node('item_container', [0, 168, 800, 238], {
        children: [node('name_text_view', [84, 183, 164, 204], { text: 'Lee' }), node('description_text_view', [84, 205, 772, 223], { text: '9 messages found.' })],
      }),
      node('item_container', [0, 240, 800, 300], { children: [node('content_text_view', [73, 250, 246, 271], { text: 'Search for LINE ID lee' })] }),
    ]),
  );
  assert.deepEqual(found, [{ title: 'Lee', about: '9 messages found.', top: 168, bottom: 238, center: [400, 203] }]);
  assert.deepEqual([chatRows([]), foundRows([]), messageRows([])], [[], [], []], 'another screen');
});

test('foundUnder: the tab that the rows of a search belong to', () => {
  const heading = (words) => node('title_text_view', [16, 141, 92, 160], { text: words });
  const row = (about) => node('item_container', [0, 168, 800, 238], {
    children: [node('name_text_view', [84, 183, 164, 204], { text: 'Lee' }), ...(about ? [node('description_text_view', [84, 205, 772, 223], { text: about })] : [])],
  });
  const under = (...children) => foundUnder(listOf('content_recycler_view', [0, 126, 800, 1220], children));
  assert.equal(under(heading('Friends 1'), row(), heading('Groups 12'), row()), 'Friends');
  assert.equal(under(heading('Groups 12'), row()), 'Friends');
  assert.equal(under(row('1 message found.')), 'Messages');
  assert.equal(under(row('12 messages found.'), row('1 message found.')), 'Messages');
  assert.equal(under(row(), row()), 'Chats');
  assert.equal(under(heading('Chats 2'), row(), heading('Friends 1'), row()), null, 'the tab "All"');
});

test('messageRows: whose a message is, by its sender or by the side it stands on', () => {
  const rows = messagesOf(
    behind(90, 146), face('Lee', 94), time('9:49 PM', 120), node('chat_ui_message_text', [384, 94, 500, 142], { text: 'Hello' }),
    behind(146, 202), node('chat_ui_message_text', [384, 150, 500, 198], { text: 'again' }),
    behind(202, 258), node('chat_ui_row_read_count', [430, 206, 490, 220], { text: 'Read 3' }), time('9:50 PM', 230), node('chat_ui_message_text', [700, 206, 792, 254], { text: 'Hi' }),
    behind(258, 314), node('chat_ui_row_sender', [384, 260, 500, 274], { text: 'Kim' }), node('chat_ui_message_text', [384, 276, 700, 310], { text: 'Hey' }),
  );
  assert.deepEqual(rows.map(({ text, sender, mine, time: at }) => [text, sender, mine, at]), [
    ['Hello', 'Lee', false, '21:49'],
    ['again', undefined, false, undefined],
    ['Hi', undefined, true, '21:50'],
    ['Hey', 'Kim', false, undefined],
  ]);
});

test('messageRows: days, system messages, replies, and kinds it does not know with all their words', () => {
  const rows = messagesOf(
    node('chat_ui_date_indicator_text', [520, 86, 600, 110], { text: 'Today' }),
    behind(118, 150), node('chat_ui_row_system_msg_text', [420, 122, 700, 146], { text: 'Kim unsent a message.' }), node('chat_ui_row_system_msg_date', [710, 122, 760, 146], { text: '9:40 PM' }),
    node('chat_ui_message_unread_mark_text', [420, 150, 700, 170], { text: 'Unread messages below' }),
    behind(170, 270),
    node('chat_ui_replied_original', [500, 174, 792, 210], {
      children: [node('chat_ui_sender_name', [510, 176, 600, 190], { text: 'Lee' }), node('chat_ui_content_text', [510, 192, 780, 208], { text: 'When?' })],
    }),
    node('chat_ui_message_text', [500, 212, 792, 266], { text: 'At nine' }),
    behind(270, 370), face('Lee', 274), node('chat_ui_row_location', [384, 274, 660, 366], { desc: 'Location', children: [node('chat_ui_row_location_message_name', [390, 330, 600, 350], { text: 'Taipei 101' })] }),
  );
  assert.deepEqual(rows.map(({ top, bottom, ...row }) => row), [
    { kind: 'day', text: 'Today' },
    { kind: 'system', text: 'Kim unsent a message.', time: '21:40' },
    { kind: 'text', text: 'At nine', reply: { sender: 'Lee', text: 'When?' }, mine: true },
    { kind: 'other', text: 'Location\nTaipei 101', sender: 'Lee', mine: false },
  ]);
});

test('messageRows: a row that the edge cuts off has no place there, and gives only what is in sight', () => {
  const quote = node('chat_ui_row_replied_original', [500, 1100, 792, 1169], { children: [node('chat_ui_sender_name', [510, 1110, 600, 1124], { text: 'Lee' })] });
  const cases = [
    [behind(78, 200), node('chat_ui_message_text', [500, 78, 792, 196], { text: 'long' })],
    [behind(1100, 1169), node('chat_ui_row_location', [500, 1104, 792, 1169], { desc: 'Location' })],
    [behind(1100, 1169), node('chat_ui_row_file_size', [500, 1104, 792, 1169], { text: '2 MB' })],
    [behind(1100, 1169), quote],
    [behind(1165, 1169)],
  ].map((elements) => messagesOf(...elements)[0]);
  assert.deepEqual(cases, [
    { bottom: 200, kind: 'text', text: 'long', mine: true },
    { top: 1100, kind: 'other', part: 'Location', mine: true },
    { top: 1100, kind: 'file', mine: true },
    { top: 1100, mine: true }, // what it replies to is no word of its own
    { top: 1165 },
  ]);
  assert.deepEqual(cases.map(isWhole), Array(5).fill(false));
  assert.deepEqual(cases.map(isStrip), [false, true, false, true, true]);
});

test('messageRows: a text has all its words also when only a strip of its frame is on the screen', () => {
  const frame = (at, words, ...children) => node('chat_ui_row_text_message', at, { desc: words, children });
  const preview = (top) => node('chat_ui_url_content_preview_title', [510, top, 780, top + 20], { text: 'A page' });
  const rows = messagesOf(
    behind(78, 200), frame([500, 78, 792, 196], 'see example.com', preview(150)),
    behind(210, 400), frame([500, 214, 792, 396], 'Hi', node('chat_ui_message_text', [500, 214, 792, 250], { text: 'Hi' }), preview(300)),
    behind(1161, 1169), frame([500, 1165, 792, 1169], 'At nine'),
  );
  assert.deepEqual(rows.map(({ kind, text, mine }) => [kind, text, mine]), [['text', 'see example.com', true], ['text', 'Hi', true], ['text', 'At nine', true]]);
});

test('messageRows: stickers, replies, who has read it, and reactions', () => {
  const said = (name, words) => [node('chat_ui_sender_name', [390, 100, 500, 114], { text: name }), node('chat_ui_content_text', [390, 114, 500, 128], { text: words })];
  const reactions = (top, ...names) =>
    node('', [384, top, 480, top + 20], {
      id: '',
      desc: "There's a thumbs up reaction on this message.",
      children: [
        node('chat_ui_reaction_list_react_button', [384, top, 410, top + 20], { desc: 'Open reaction options' }),
        ...names.map((name, i) => node(`chat_ui_reaction_list_item_${i}`, [412 + i * 21, top, 432 + i * 21, top + 20], { desc: name })),
      ],
    });
  const rows = messagesOf(
    behind(90, 290), face('Lee', 94), node('chat_ui_row_replied_original', [384, 94, 500, 130], { desc: 'A reply', children: said('Kim', 'When?') }),
    node('chat_ui_row_sticker_view', [384, 134, 500, 250], { desc: 'A reply' }), time('9:00 AM', 236), reactions(260, 'Awesome', ''),
    behind(300, 380), node('chat_ui_row_read_count', [430, 330, 490, 344], { text: 'Read' }), time('9:01 AM', 346),
    node('chat_ui_replied_original', [500, 304, 792, 330], { children: [node('chat_ui_unavailable_message', [510, 306, 780, 326], { text: 'Message unavailable.' })] }), node('chat_ui_message_text', [500, 332, 792, 376], { text: 'Fine' }),
    behind(390, 440), node('chat_ui_row_read_count', [430, 400, 490, 414], { text: 'Read 1,064' }), node('chat_ui_message_text', [500, 394, 792, 436], { text: 'Hi all' }),
    behind(450, 550), node('chat_ui_row_location', [384, 454, 660, 520], { desc: 'Location' }), reactions(526, 'Like'),
    behind(1000, 1169), node('chat_ui_replied_original', [500, 1004, 792, 1100], { children: said('Kim', 'When?').slice(0, 1) }),
  );
  assert.deepEqual(rows.map(({ top, bottom, ...row }) => row), [
    { kind: 'sticker', time: '09:00', reply: { sender: 'Kim', text: 'When?' }, reactions: ['Awesome', 'unnamed'], sender: 'Lee', mine: false },
    { kind: 'text', text: 'Fine', time: '09:01', reply: { text: 'Message unavailable.' }, readBy: 1, mine: true },
    { kind: 'text', text: 'Hi all', readBy: 1064, mine: true },
    { kind: 'other', text: 'Location', reactions: ['Like'], mine: false },
    { mine: true },
  ]);
});

const EDGES = [78, 1169];
const row = (text, top, more = {}) => ({ kind: 'text', text, top, bottom: top + 50, ...more });
const above = (text, bottom) => ({ kind: 'text', text, bottom }); // a row that the upper edge of the list cuts off,
const below = (text, top) => ({ kind: 'text', text, top }); // and one that the lower edge does
const photo = (time, top, height = 50) => ({ kind: 'photo', time, top, bottom: top + height });
const LONG = 'We will all be there at nine.';

test('placeAfter: equal rows are told apart by where they stand', () => {
  const edges = [78, 270];
  const page = [above('OK', 100), row('OK', 100), row('OK', 150), row('OK', 200), below('OK', 250)];
  assert.equal(placeAfter(page, page, [100], edges), -2);
  assert.equal(placeAfter(page, page, [-100], edges), 2, 'the other way');
  assert.equal(placeAfter(page, page, [125], edges), null, 'between two of them');
  assert.equal(placeAfter(page, [row('new', 100)], [100], edges), null);
  assert.equal(placeAfter([], page, [100], edges), null);

  const video = (more) => ({ kind: 'video', length: '00:20', time: '21:49', top: 100, bottom: 300, ...more });
  assert.equal(placeAfter([video()], [video({ time: undefined })], [0], EDGES), 0, 'cut off, so without its time');
  for (const other of [{ length: '00:40' }, { time: '21:50' }, { mine: false }]) assert.equal(placeAfter([video({ mine: true })], [video(other)], [0], EDGES), null);
  const chat = { title: 'Lee', members: 3, about: '2 messages found.', unread: 1, preview: 'Hi', top: 100, bottom: 168 };
  for (const other of [{ title: 'Kim' }, { members: 4 }, { about: '1 message found.' }]) assert.equal(placeAfter([chat], [{ ...chat, ...other }], [0], EDGES), null);
  assert.equal(placeAfter([chat], [{ ...chat, unread: 2, preview: 'Hi again' }], [0], EDGES), 0, 'a new message came in between');
});

test('placeAfter: the place counts only when both pages show an edge that is where it should be', () => {
  const some = { kind: 'photo', mine: true };
  const cut = (top, bottom) => placeAfter([row('x', 600), { ...some, top }], [{ ...some, bottom }, row('y', bottom)], [682], EDGES);
  assert.equal(cut(700, 400), null, 'one is the head and the other the foot, of one photo or of two');
  const foot = { ...some, bottom: 400 };
  assert.equal(placeAfter([{ ...some, top: 700, bottom: 1082 }, row('y', 1082)], [foot, row('y', 400)], [682], EDGES), 0);
  assert.equal(placeAfter([{ ...some, top: 700, bottom: 1110 }, row('y', 1110)], [foot, row('y', 400)], [682], EDGES), null, 'it has grown');
  assert.equal(placeAfter([{ ...some, top: 800, bottom: 1082 }, row('y', 1082)], [foot, row('y', 400)], [682], EDGES), null, 'its head was in sight before');
  assert.equal(placeAfter([row('x', 100), { ...some, top: 500 }], [some], [682], EDGES), -1, 'taller than the screen, so it shows none');
  assert.equal(placeAfter([row('x', 900), { ...some, top: 1000 }], [some], [682], EDGES), null, 'but not this far down');
});

test('placeAfter: when a second drag was made, the list can have gone by either of them or by both', () => {
  const before = [row('OK', 100), row('OK', 150), row('OK', 200)];
  const moved = (by) => [above('x', 100 + by), ...before.map((one) => ({ ...one, top: one.top + by, bottom: one.bottom + by }))];
  for (const by of [132, 682, 814]) assert.equal(placeAfter(moved(by), before, [132, 682, 814], EDGES), -1, `by ${by}`);
  assert.equal(placeAfter(moved(400), before, [132, 682, 814], EDGES), null);
  assert.equal(placeAfter(moved(50).slice(1), before, [50, 100], EDGES), null, 'by one row or by two');
});

test('placeAfter: at its end a list goes by less, which counts once what grows has grown, if only one place fits', () => {
  const [some, sticker] = ['photo', 'sticker'].map((kind) => ({ kind, mine: true }));
  const at = (which, top, height) => ({ ...which, top, bottom: top + height });
  const before = [{ ...some, bottom: 200 }, at(sticker, 200, 246), at(some, 446, 320)];
  const first = [at({ kind: 'system', text: 'Lee joined.' }, 86, 40), at(some, 126, 320), at(sticker, 446, 246), at(some, 692, 320)];
  assert.equal(placeAfter(first, before, [682], EDGES), null, 'a preview may have loaded');
  assert.equal(placeAfter(first, before, [682], EDGES, true), -1);
  const isCut = [{ ...first[0], top: undefined }, ...first.slice(1)];
  assert.equal(placeAfter(isCut, before, [682], EDGES, true), null, 'more is above it, so this is not the end');
  const equal = [at(some, 86, 320), at(some, 406, 320), at(some, 726, 320)];
  assert.equal(placeAfter(equal, [{ ...some, bottom: 300 }, at(some, 300, 320), at(some, 620, 320)], [682], EDGES, true), null, 'two places fit');
  // Two days that begin with the same photos, the second one as far down as the drag should have gone.
  const day = (top) => [photo('09:00', top), photo('09:01', top + 50)];
  const start = [...day(86), row('OK', 186), ...day(768), row('OK', 868)];
  for (const isLoaded of [false, true]) assert.equal(placeAfter(start, [...day(86), row('OK', 186)], [682], EDGES, isLoaded), null, 'the first day or the second');
});

test('placeAfter: telling words rule out every place without them, but do not prove one that is far off', () => {
  const words = (top) => row(LONG, top, { time: '09:00' });
  const before = [row('OK', 100), words(150)];
  assert.equal(placeAfter([above('x', 782), row('OK', 782), words(832)], before, [682], EDGES), -1);
  assert.equal(placeAfter([above('x', 742), row('OK', 742), words(792)], before, [682], EDGES), null, 'a reminder that comes every day');
  assert.equal(placeAfter([above('x', 782), row('OK', 782)], before, [682], EDGES), -1, 'they may be out of sight');
  assert.equal(placeAfter([above('x', 200), row('OK', 200), words(250), row('y', 300), row('OK', 782)], before, [682], EDGES), null, 'but not in another place');
});

test('placeAfter: the label of a day and two titles prove a place, whatever has grown or come in between', () => {
  const day = (text, top) => ({ kind: 'day', text, top, bottom: top + 24 });
  assert.equal(placeAfter([above('x', 300), day('Fri, Dec 25', 308), below('OK', 340)], [day('Fri, Dec 25', 86), row('OK', 118)], [682], EDGES), -1);
  assert.equal(placeAfter([above('x', 300), day('Thu, Dec 24', 308), below('OK', 340)], [day('Fri, Dec 25', 86), row('OK', 118)], [682], EDGES), null);
  const [kim, lee, wu, chen] = ['Kim', 'Lee', 'Wu', 'Chen'].map((title) => (top) => ({ title, top, bottom: top + 68 }));
  const chats = [kim(800), lee(868), wu(936)];
  assert.equal(placeAfter([lee(186), wu(254), chen(322)], chats, [-682], EDGES), 1, 'where they should be');
  assert.equal(placeAfter([lee(254), wu(322), chen(390)], chats, [-682], EDGES), 1, 'another chat has gone to the top');
  assert.equal(placeAfter([wu(86), chen(154)], chats, [-682], EDGES), null, 'one name can be that of two people');
});

test('a card that is cut off is not another card, of which something else is in sight', () => {
  const before = [{ kind: 'other', text: 'Winter sale\nOpen', top: 157, bottom: 557 }, row('x', 557)];
  const page = (part) => [above('y', 700), { kind: 'other', part, top: 839 }];
  assert.equal(placeAfter(page('Winter sale'), before, [682], EDGES), -1);
  assert.equal(placeAfter(page('A new shop'), before, [682], EDGES), null);
});

test('a page never stands where its list cannot have gone', () => {
  const rows = Array.from({ length: 6 }, (_, i) => row(`line ${i}`, 100 + i * 50, { time: `09:0${i}` }));
  const page = [...rows.slice(1).map((one) => ({ ...one, top: one.top - 50, bottom: one.bottom - 50 })), below('x', 350)];
  assert.equal(placeAfter(page, rows, [-50], EDGES), 1);
  assert.equal(placeAfter(page, rows, [50], EDGES), null, 'up, although it went down');
});

const alone = (page, rows) => placeAmong(page, trailFrom(page), rows); // with nothing else read since

test('placeAmong: only for a page of which every row is known, by what hardly comes twice', () => {
  const among = (...same) => {
    const page = same.map((one, i) => ({ ...one, top: 600 + i * 50, bottom: 650 + i * 50 }));
    const places = [alone(page, [row('before', 50), ...same, row('after', 900)]), alone([...page, row('new', 1000)], [row('before', 50), ...same])];
    assert.equal(places[1], null, 'a part of it is new');
    return places[0];
  };
  const times = (count) => Array.from({ length: count }, (_, i) => ({ kind: 'photo', time: `09:0${i}` }));
  const unsure = [
    [row('OK', 0), row('OK', 0), row('OK', 0)],
    [row('OK', 0, { time: '09:00' }), row('OK', 0, { time: '09:00' })],
    [{ kind: 'video', length: '00:20', time: '09:00' }],
    Array(5).fill({ kind: 'system', text: 'Lee unsent a message.' }),
    times(4), // two days can both have photos at 9:00 and at 9:01
  ];
  for (const same of unsure) assert.equal(among(...same), null, JSON.stringify(same));
  const sure = [[row(LONG, 0)], [{ kind: 'day', text: 'Fri, Dec 25' }], [{ kind: 'other', part: `Shop\n${LONG}` }], times(5), [row('Good morning', 0, { time: '09:00' }), ...times(2).slice(1)]];
  for (const same of sure) assert.equal(among(...same), 1, JSON.stringify(same));

  assert.equal(alone([{ kind: 'other', part: `Shop\n${LONG}`, top: 600 }], [{ kind: 'other', text: `Shop\n${LONG}\nOpen` }, row('x', 150)]), 0, 'a part of the other');
  assert.equal(alone([row(LONG, 600)], [row('Another one that is long, too', 100)]), null);
  assert.equal(alone([row(LONG, 600)], [row(LONG, 100), row('x', 150), row(LONG, 200)]), null, 'known twice');
  assert.equal(alone([], [row(LONG, 100)]), null);
  const [kim, lee, wu] = ['Kim', 'Lee', 'Wu'].map((title) => ({ title }));
  assert.deepEqual([alone([lee], [kim, lee, wu]), alone([lee, wu], [kim, lee])], [1, null]);
});

test('placeAmong: what was read while the list turned back can say that a page is from another day', () => {
  const day = (text) => ({ kind: 'day', text });
  const page = [row(LONG, 600, { time: '09:00' }), row('OK', 650)];
  const rows = [day('Dec 25'), ...page, row('x', 700)];
  assert.equal(alone(page, rows), 1);
  const after = (...before) => placeAmong(page, follow(trailFrom(before), page, before.length - 1), rows);
  assert.equal(after(day('Dec 24'), page[0]), null, 'the same reminder came the day before');
  assert.equal(after(day('Dec 25'), page[0]), 1);
  assert.equal(after(row('new', 100), rows[0], page[0]), 1, 'the trail may begin above all that is known');
  const twice = [...rows, day('Dec 26'), ...page];
  assert.deepEqual([alone(page, twice), placeAmong(page, follow(trailFrom([day('Dec 26'), page[0]]), page, 1), twice)], [null, 5], 'or tell two places apart');
});

test('placeAmong: a doubtful place is not taken, but proves no other one either', () => {
  const page = [row(LONG, 600, { time: '09:00' }), row('OK', 650)];
  assert.equal(placeAmong(page, trailFrom(page, [1]), [row('x', 50), ...page]), null);
  assert.equal(placeAmong(page, trailFrom(page, [1]), [row('x', 50), ...page, row('x', 700), ...page]), null);
  assert.equal(placeAmong(page, trailFrom(page, [0]), [row('x', 50), ...page]), 1);
});

test('follow: a trail grows with each page that surely follows on the last one, and begins anew with any other', () => {
  const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((words, i) => row(words, 100 + i * 50));
  const trail = trailFrom([b, c], [3]);
  assert.deepEqual(trail, { rows: [b, c], at: 0, first: 2, doubts: [3] });
  const next = follow(trail, [c, d], 1);
  assert.deepEqual(next, { rows: [b, c, d], at: 1, first: 2, doubts: [3] });
  assert.deepEqual(follow(next, [b, c], -1), { rows: [b, c, d], at: 0, first: 2, doubts: [3] });
  assert.deepEqual(follow(next, [d, e], 1), { rows: [b, c, d, e], at: 2, first: 2, doubts: [] }, 'none of the first page is in sight');
  assert.deepEqual(follow(trail, [a, b], -1).doubts, [], 'another row is the first one now');
  assert.deepEqual(follow(trail, [d], null), { rows: [d], at: 0, first: 1, doubts: [] });
});

test('doubtful: a list that shows a new row has gone by the drag or further, unless it is at its end', () => {
  const page = (top, ...first) => [...first, row('OK', top), row(LONG, top + 50, { time: '09:00' })];
  const before = page(100);
  assert.deepEqual(doubtful(page(200, above('x', 200)), before, [682]), [-1], 'the same words, but of another day');
  for (const top of [777, 782, 1000]) assert.deepEqual(doubtful(page(top, above('x', top)), before, [682]), [], `${top}: where the drag has put it, or a preview pushed it on`);
  assert.deepEqual(doubtful(page(200, above('x', 200)), before, [100, 682, 782]), [], 'one of two drags got lost');
  assert.deepEqual(doubtful(page(200, row('x', 150)), before, [682]), [], 'it may be at its end');
  assert.deepEqual(doubtful([above('OK', 150), page(100)[1]], before, [682]), [], 'nothing new: it may not have moved at all');
  const goingOn = (top) => doubtful([...page(top), below('x', top + 100)], page(900), [-682]);
  assert.deepEqual([goingOn(800), goingOn(218)], [[0], []], 'the other way');
});

test('placeFirst: the page where the reading began needs no other proof', () => {
  const rows = ['a', 'b', 'c', 'd'].map((words, i) => row(words, 100 + i * 50));
  assert.equal(alone(rows.slice(2), rows), null);
  assert.equal(placeFirst(rows.slice(2), rows, 1), 2, 'read back from the newest: the last ones');
  assert.equal(placeFirst(rows.slice(0, 2), rows, -1), 0, 'read on from the first');
  assert.equal(placeFirst(rows.slice(0, 2), rows, 1), null, 'another page');
  assert.equal(placeFirst(rows, rows.slice(1), 1), -1, 'something has become smaller, so there is one more above');
});

test('standing: the same for a list that has not moved, whoever has read or liked its messages by now', () => {
  const rows = [row('OK', 100, { time: '21:49' }), { kind: 'other', part: 'half a card', top: 150 }];
  assert.equal(standing(rows), standing([{ ...rows[0], readBy: 2, reactions: ['Like'] }, rows[1]]));
  for (const other of [[row('OK', 101, { time: '21:49' }), rows[1]], [rows[0], { ...rows[1], part: 'half' }], [rows[0]], [row('OK', 100), rows[1]]]) {
    assert.notEqual(standing(rows), standing(other));
  }
});

test('stepOf: moves a list by less when its outermost row is tall, so that the row\'s inner edge stays in sight', () => {
  const steps = (first, last) => [stepOf([first, last], 700, EDGES), stepOf([first, last], -700, EDGES)];
  assert.deepEqual(steps({ bottom: 200 }, { top: 1000 }), [700, -700]);
  assert.deepEqual(steps({ bottom: 700 }, { top: 500 }), [469, -422]);
  assert.deepEqual(steps({ top: 300, bottom: 700 }, { top: 700, bottom: 1100 }), [469, -622], 'also when all of it is in sight');
  assert.equal(stepOf([{ bottom: 1100 }, { top: 1100 }], 700, EDGES), 350, 'it takes up nearly all of the list');
  assert.deepEqual(steps({}, {}), [350, -350]);
});

test('newRows: the messages that came since, also when equal ones were there', () => {
  const at = (top) => photo('21:49', top, 200);
  assert.deepEqual(newRows([at(100), at(300)], [at(100), at(300)]), []);
  assert.deepEqual(newRows([at(100), at(300)], [at(100), at(300), at(500)]), [at(500)]);
  assert.deepEqual(newRows([], [at(100)]), [at(100)]);
});

test('newRows: when an old message has changed, only those that are like none of the old ones', () => {
  const [wait, ok, unsent] = [row('Wait', 1000, { time: '21:48' }), row('OK', 1050, { time: '21:49' }), { kind: 'system', text: 'Lee unsent a message.', top: 1000, bottom: 1040 }];
  assert.deepEqual(newRows([wait, ok], [unsent, ok]), [unsent], 'the "OK" was there before');
  assert.deepEqual(newRows([wait, ok], [unsent, ok, row('OK', 1100, { time: '21:50' })]), [unsent, row('OK', 1100, { time: '21:50' })]);
  assert.deepEqual(newRows([wait, { ...ok, time: undefined }], [unsent, ok]), [unsent], 'it was still on its way');
  assert.deepEqual(newRows([{ bottom: 100 }, wait], [unsent, ok]), [unsent, ok], 'a strip of a message is like anything');
});

test('put: a page goes where it stands, and a row that was cut off gets the rest from the other reading', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((words, i) => row(words, 100 + i * 50));
  assert.deepEqual(put([a, b], [b, c], -1), [a, b, c]);
  assert.deepEqual(put([c, d], [b, c], 1), [b, c, d]);
  assert.deepEqual(put([b, c], [a, b, c, d], 1), [a, b, c, d]);

  const cutOff = { kind: 'video', length: '00:20', bottom: 160 };
  const whole = { kind: 'video', length: '00:20', time: '21:49', top: 600, bottom: 800 };
  assert.deepEqual(put([a, whole], [cutOff, b], -1), [a, whole, b]);
  assert.deepEqual(put([cutOff], [whole], 0), [whole]);
  assert.deepEqual(put([{ kind: 'text', top: 1100 }], [{ kind: 'text', text: 'long', time: '21:49', bottom: 300 }], 0), [{ kind: 'text', text: 'long', time: '21:49', top: 1100, bottom: 300 }]);

  const head = { kind: 'other', part: 'Shop\nWinter sale', top: 500 };
  const foot = { kind: 'other', part: 'Winter sale\nOpen', bottom: 300 };
  const card = { kind: 'other', part: 'Shop\nWinter sale\nOpen', top: 500, bottom: 300 };
  assert.deepEqual([put([head], [foot], 0), put([foot], [head], 0)], [[card], [card]], 'its words in the order in which they stand');
});

test('dates: LINE\'s labels, the last such day when they name no year', () => {
  const today = '2026-12-27';
  const cases = [
    ['Today', '2026-12-27'],
    ['Yesterday', '2026-12-26'],
    ['Fri, Dec 25', '2026-12-25'],
    ['Dec 28', '2025-12-28'],
    ['Wed, Dec 3, 2025', '2025-12-03'],
    ['12/9', '2026-12-09'],
    ['1/2/2025', '2025-01-02'],
    ['Smarch 3', null],
    ['', null],
  ];
  for (const [label, date] of cases) assert.equal(dateOf(label, today), date, label);
  assert.equal(dateOf('Yesterday', '2027-01-01'), '2026-12-31');
  assert.deepEqual(whenOf('9:50 PM', today), { date: today, time: '21:50' });
  assert.deepEqual(whenOf('12/14', today), { date: '2026-12-14' });
  assert.deepEqual(whenOf('a while ago', today), { date: 'a while ago' });
});

test('dated: messages get the date above them; the ones above the first date, and unknown labels, stay as they are', () => {
  const rows = [row('x', 100), { kind: 'day', text: 'Yesterday', top: 150 }, row('y', 180), { kind: 'day', text: 'Someday' }, { kind: 'other', part: 'half a card', top: 300, mine: true }, { top: 400 }];
  assert.deepEqual(dated(rows, '2026-12-27'), [
    { kind: 'text', text: 'x' },
    { date: '2026-12-26', kind: 'text', text: 'y' },
    { date: 'Someday', kind: 'other', text: 'half a card', mine: true },
    { date: 'Someday', kind: 'other' },
  ]);
});

test('dated: a message has the name that LINE shows at the first one of that minute, and never a guess', () => {
  const from = (sender, time, text, more = {}) => ({ kind: 'text', text, time, mine: false, ...(sender ? { sender } : {}), ...more });
  const names = (...rows) => dated(rows, '2026-12-27').map(({ text, sender }) => [text, sender]);
  assert.deepEqual(
    names(from('Lee', '09:00', 'a'), from(null, '09:00', 'b'), from(null, '09:00', 'c'), from('Kim', '09:00', 'd'), from(null, '09:00', 'e'), from(null, '09:01', 'f'), from(null, undefined, 'g')),
    [['a', 'Lee'], ['b', 'Lee'], ['c', 'Lee'], ['d', 'Kim'], ['e', 'Kim'], ['f', undefined], ['g', undefined]],
  );
  for (const between of [{ kind: 'text', text: 'x', time: '09:00', mine: true }, { kind: 'system', text: 'x', time: '09:00' }]) {
    assert.deepEqual(names(from('Lee', '09:00', 'a'), between, from(null, '09:00', 'b')), [['a', 'Lee'], ['x', undefined], ['b', undefined]]);
  }
  assert.deepEqual(names(from('Lee', '09:00', 'a'), { kind: 'day', text: 'Today' }, from(null, '09:00', 'b')), [['a', 'Lee'], ['b', undefined]]);
  assert.deepEqual(names(from(null, '09:00', 'a'), from(null, '09:00', 'b')), [['a', undefined], ['b', undefined]], 'the first one is out of sight');
});
