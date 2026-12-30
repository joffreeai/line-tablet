import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTHING_DROPPED, NOTHING_POSTED, dragArgs, dropPoints, toAppKit } from '../lib/drop.js';
import { DROP } from '../lib/ui-map.js';

// Where the drag starts and drops, and what the helper is told. Frames follow the redacted tree
// dump of LINE 26.5 (13 Nov 2026): the message list sits between the chat header and the input.

const LAYOUT = {
  messages: { x: 374, y: 151, w: 756, h: 627 },
  header: { x: 374, y: 96, w: 756, h: 55 },
  input: { x: 384, y: 785, w: 738, h: 76 },
  window: { x: 66, y: 68, w: 1064, h: 831 },
};
const MAIN = { x: 0, y: 0, w: 1512, h: 982, main: true };
const inside = (p, f) => p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h;

test('dropPoints: the drop point in the message area, the start 160 points to its left, both clear of header and input', () => {
  const { from, to, area } = dropPoints(LAYOUT);
  assert.deepEqual(to, { x: Math.round(374 + 756 * 0.6), y: Math.round(151 + 24 + (627 - 48) / 2) });
  assert.deepEqual(from, { x: to.x - 160, y: to.y });
  assert.ok(inside(to, LAYOUT.messages) && inside(from, LAYOUT.messages));
  assert.ok(to.y > LAYOUT.header.y + LAYOUT.header.h + DROP.margin);
  assert.ok(to.y < LAYOUT.input.y - DROP.margin);
  // The panel around the start point stays inside the area and never reaches the drop point.
  const half = DROP.panel / 2;
  assert.ok(from.x - half >= area.x && from.y - half >= area.y && from.y + half <= area.y + area.h);
  assert.ok(from.x + half < to.x);
});

test('dropPoints: a list that reaches under the input box or above the header is cut to the space between them', () => {
  const tall = { ...LAYOUT, messages: { x: 374, y: 60, w: 756, h: 840 } };
  const { to, area } = dropPoints(tall);
  assert.equal(area.y, LAYOUT.header.y + LAYOUT.header.h + DROP.margin);
  assert.equal(area.y + area.h, LAYOUT.input.y - DROP.margin);
  assert.ok(to.y > area.y && to.y < area.y + area.h);
});

test('dropPoints: a narrow window moves the drop point right so the start still fits; too narrow or short is DRAG_FAILED', () => {
  const narrow = { messages: { x: 300, y: 100, w: 300, h: 400 } };
  const { from, to } = dropPoints(narrow);
  assert.equal(from.x - DROP.panel / 2, 300 + DROP.margin);
  assert.equal(to.x - from.x, DROP.offset);
  assert.throws(() => dropPoints({ messages: { x: 300, y: 100, w: 220, h: 400 } }), (e) => e.code === 'DRAG_FAILED' && e.details.reason === 'area-too-small');
  assert.throws(() => dropPoints({ messages: { x: 300, y: 100, w: 700, h: 90 } }), (e) => e.code === 'DRAG_FAILED' && e.details.reason === 'area-too-small');
  assert.throws(() => dropPoints({}), (e) => e.code === 'DRAG_FAILED' && e.details.reason === 'no-message-area');
  assert.throws(() => dropPoints(LAYOUT, { ...DROP, offset: 20 }), { code: 'USAGE' });
});

test('toAppKit: y measured up from the bottom of the main display; applied twice it gives the rect back', () => {
  assert.deepEqual(toAppKit({ x: 100, y: 200, w: 56, h: 56 }, MAIN), { x: 100, y: 982 - 256, w: 56, h: 56 });
  // The top left corner of the main display is the top of AppKit's space there.
  assert.deepEqual(toAppKit({ x: 0, y: 0, w: 10, h: 10 }, MAIN), { x: 0, y: 972, w: 10, h: 10 });
  // A display above the main one has negative CG y and AppKit y above the main display's height.
  assert.deepEqual(toAppKit({ x: 40, y: -500, w: 56, h: 56 }, MAIN), { x: 40, y: 982 + 444, w: 56, h: 56 });
  const r = { x: 312, y: 455, w: 56, h: 56 };
  assert.deepEqual(toAppKit(toAppKit(r, MAIN), MAIN), r);
});

test('dragArgs: files, the two points, the panel centred on the start (AppKit), timing and the guards', () => {
  const { from, to } = dropPoints(LAYOUT);
  const paths = ['/tmp/invented/quote.pdf', '/tmp/invented/card.png'];
  const args = dragArgs(paths, from, to, { main: MAIN, pid: 777, bundles: ['jp.naver.line.mac'] });
  assert.deepEqual(args.files, paths);
  assert.notEqual(args.files, paths);
  assert.deepEqual(args.from, from);
  assert.deepEqual(args.to, to);
  const half = DROP.panel / 2;
  assert.deepEqual(args.panel, { x: from.x - half, y: MAIN.h - (from.y + half), w: DROP.panel, h: DROP.panel });
  // Back in CG points, the panel is centred on the start point.
  const cg = toAppKit(args.panel, MAIN);
  assert.deepEqual({ x: cg.x + cg.w / 2, y: cg.y + cg.h / 2 }, from);
  assert.equal(args.requireFrontPid, 777);
  assert.deepEqual(args.requireBundleIds, ['jp.naver.line.mac']);
  for (const k of ['steps', 'stepMs', 'hoverMs', 'startTimeoutMs', 'endTimeoutMs', 'timeoutMs']) assert.equal(args[k], DROP[k], k);
  // The helper stops itself well before Node gives up on it, so it always lets go of the button;
  // and its own limit leaves room for its longest normal run (waits for the panel, the press and
  // the drag to start, the steps there and back, the hover, and the end).
  assert.ok(DROP.helperTimeoutMs >= DROP.timeoutMs + 15_000);
  assert.ok(DROP.timeoutMs > DROP.startTimeoutMs * 3 + DROP.endTimeoutMs + 2 * DROP.steps * DROP.stepMs + DROP.hoverMs + 1000);
});

test('dragArgs refuses what the helper could not use', () => {
  const p = { x: 10, y: 10 };
  assert.throws(() => dragArgs([], p, p, { main: MAIN, pid: 1 }), { code: 'USAGE' });
  assert.throws(() => dragArgs(['relative/quote.pdf'], p, p, { main: MAIN, pid: 1 }), { code: 'USAGE' });
  assert.throws(() => dragArgs(['/a.pdf'], { x: Number.NaN, y: 1 }, p, { main: MAIN, pid: 1 }), { code: 'USAGE' });
  assert.throws(() => dragArgs(['/a.pdf'], p, p, { main: null, pid: 1 }), (e) => e.code === 'DRAG_FAILED' && e.details.reason === 'no-display');
  assert.throws(() => dragArgs(['/a.pdf'], p, p, { main: MAIN, pid: null }), (e) => e.code === 'DRAG_FAILED' && e.details.reason === 'no-pid');
});

test('the helper errors that mean nothing was dropped, and those before any event was posted', () => {
  for (const code of ['DRAG_COVERED', 'DRAG_NOT_STARTED', 'DRAG_ABORTED', 'NOT_LINE']) assert.ok(NOTHING_DROPPED.has(code), code);
  for (const code of ['DRAG_NOT_ENDED', 'DRAG_TIMEOUT', 'TIMEOUT', 'INTERRUPTED']) assert.ok(!NOTHING_DROPPED.has(code), code);
  // Every refusal before posting is also a "nothing dropped", except NOT_FRONT (hands off).
  for (const code of NOTHING_POSTED) if (code !== 'NOT_FRONT') assert.ok(NOTHING_DROPPED.has(code), code);
  for (const code of ['EVENT_FAILED', 'DRAG_NOT_STARTED', 'DRAG_ABORTED', 'DRAG_NOT_ENDED']) assert.ok(!NOTHING_POSTED.has(code), code);
});
