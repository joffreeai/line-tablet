import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allById, byDesc, byId, byText, elements, inside, isUpright } from '../../lib/android/layout.js';
import { uiNode } from '../helpers/fake-tablet.js';

test('layout: elements() flattens nested trees for one package only, and byText/byId find matches', () => {
  const windows = [
    {
      package: 'com.android.systemui',
      content: [uiNode({ cls: 'android.widget.TextView', id: 'com.android.systemui:id/clock', text: '10:00' })],
    },
    {
      package: 'jp.naver.line.android',
      content: [
        uiNode({
          cls: 'android.widget.LinearLayout',
          id: 'jp.naver.line.android:id/root',
          bounds: [0, 0, 1280, 800],
          children: [
            uiNode({
              cls: 'android.widget.TextView',
              id: 'jp.naver.line.android:id/title',
              text: 'Log in with QR code',
              desc: 'Heading',
              state: ['focusable'],
              bounds: [100, 50, 500, 110],
              center: [300, 80],
            }),
            uiNode({
              cls: 'android.widget.Button',
              id: 'jp.naver.line.android:id/login',
              text: 'Log in',
              bounds: [200, 400, 400, 480],
              center: [300, 440],
            }),
          ],
        }),
      ],
    },
  ];

  const list = elements(windows, 'jp.naver.line.android');
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((e) => [e.cls, e.id, e.text]),
    [
      ['LinearLayout', 'root', ''],
      ['TextView', 'title', 'Log in with QR code'],
      ['Button', 'login', 'Log in'],
    ],
  );
  assert.deepEqual(list[1].bounds, [100, 50, 500, 110]);
  assert.deepEqual(list[1].center, [300, 80]);
  assert.equal(list[1].desc, 'Heading');
  assert.deepEqual(list[1].state, ['focusable']);

  assert.equal(byText(list, 'Log in')?.id, 'login');
  assert.equal(byText(list, /QR code/)?.id, 'title');
  assert.equal(byText(list, '10:00'), null);
  assert.equal(byId(list, 'login')?.text, 'Log in');
  assert.equal(byId(list, 'clock'), null);
});

test('layout: each element knows its window and depth, and inside() gives what lies in one', () => {
  const leaf = (id) => uiNode({ id: `x:id/${id}`, desc: id });
  const windows = [
    { package: 'x', content: [uiNode({ id: 'x:id/list', children: [uiNode({ id: 'x:id/row', children: [leaf('a')] }), leaf('b')] }), leaf('c')] },
    { package: 'x', content: [{ ...leaf('list'), interactions: ['SCROLLABLE'] }] },
  ];
  const list = elements(windows, 'x');
  assert.deepEqual(list.map(({ id, window, depth }) => [id, window, depth]), [['list', 0, 0], ['row', 0, 1], ['a', 0, 2], ['b', 0, 1], ['c', 0, 0], ['list', 1, 0]]);
  assert.deepEqual(inside(list, list[0]).map((e) => e.id), ['row', 'a', 'b']);
  assert.deepEqual(inside(list, list[5]), []);
  assert.deepEqual(allById(list, 'list').map((e) => e.can), [[], ['SCROLLABLE']]);
  assert.equal(byDesc(list, /^b/).id, 'b');
  assert.equal(byDesc(list, 'nothing'), null);
});

test('layout: upright is when the windows reach further down than to the right', () => {
  const windows = (...bounds) => bounds.map((b) => ({ package: 'x', bounds: b }));
  assert.equal(isUpright(windows('[0,0][800,24]', '[0,0][800,1280]')), true);
  assert.equal(isUpright(windows('[0,0][1280,24]', '[320,0][1280,800]')), false);
  assert.equal(isUpright([]), false);
});
