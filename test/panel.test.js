import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LineError } from '../lib/errors.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  cancelPanel,
  cancellingPanel,
  parseLines,
  parsePanelState,
  parseRowAt,
  parseFind,
  parseSelected,
  parseWhere,
  readWhere,
  rowPoint,
  sameSet,
  selectRows,
} from '../lib/panel.js';
import { FakeUI, makeCtx, tempDir } from './helpers/fake-ui.js';

// LINE's file panels through System Events (native/panel.applescript): the parsing and the
// decisions. Folder and file names are invented.

const HOME = tempDir('panel-home');

const TAB = '\t';
const rec = (...fields) => fields.join(TAB);

test('parseLines: one record per line, fields split by tabs', () => {
  assert.deepEqual(parseLines(`open${TAB}1\nrow${TAB}a.pdf${TAB}0\r\n\n`), [['open', '1'], ['row', 'a.pdf', '0']]);
  assert.deepEqual(parseLines(''), []);
  assert.deepEqual(parseLines(undefined), []);
});

test('parsePanelState: an open panel in list view, with its rows', () => {
  const out = parsePanelState(
    parseLines(
      [
        rec('open', '1'),
        rec('frame', '700', '420', '700', '450'),
        rec('button', 'New Folder'),
        rec('button', 'Cancel'),
        rec('button', 'Open'),
        rec('default', 'Open'),
        rec('cancel', 'Cancel'),
        rec('popup', 'Sample Folder'),
        rec('folder', 'Sample Folder'),
        rec('list', '1'),
        rec('row', 'quote.pdf', '1'),
        rec('row', 'Sub Folder', '0'),
      ].join('\n'),
    ),
  );
  assert.equal(out.open, true);
  assert.equal(out.kind, 'open');
  assert.equal(out.folder, 'Sample Folder');
  assert.equal(out.view, 'list');
  assert.equal(out.expanded, true);
  assert.deepEqual(out.frame, { x: 700, y: 420, w: 700, h: 450 });
  assert.deepEqual(out.buttons, ['New Folder', 'Cancel', 'Open']);
  assert.deepEqual(out.rows, [{ name: 'quote.pdf', selected: true }, { name: 'Sub Folder', selected: false }]);
});

test('parsePanelState: a save panel by its name field (or a Save default button); closed is closed', () => {
  const save = parsePanelState(parseLines([rec('open', '1'), rec('field', 'saveAsNameTextField', 'chat.txt'), rec('list', '0')].join('\n')));
  assert.equal(save.kind, 'save');
  assert.equal(save.name, 'chat.txt');
  assert.equal(save.expanded, false);
  assert.equal(save.view, 'other');
  const byButton = parsePanelState(parseLines([rec('open', '1'), rec('default', '儲存'), rec('field', '', 'x'), rec('list', '1')].join('\n')));
  assert.equal(byButton.kind, 'save');
  assert.equal(byButton.name, 'x');
  assert.deepEqual(parsePanelState(parseLines(rec('open', '0'))), { open: false });
  assert.deepEqual(parsePanelState([]), { open: false });
});

test('parseRowAt and rowPoint: click a row on its name, only when it shows below the column headers', () => {
  const r = parseRowAt(parseLines([rec('row', 'quote.pdf', '400', '300', '500', '20'), rec('view', '400', '170', '500', '560')].join('\n')));
  assert.deepEqual(r, { name: 'quote.pdf', frame: { x: 400, y: 300, w: 500, h: 20 }, view: { x: 400, y: 170, w: 500, h: 560 } });
  assert.deepEqual(rowPoint(r), { x: 520, y: 310 });
  // Under the column headers, or below the list: not in view.
  assert.equal(rowPoint({ ...r, frame: { x: 400, y: 180, w: 500, h: 20 } }), null);
  assert.equal(rowPoint({ ...r, frame: { x: 400, y: 726, w: 500, h: 20 } }), null);
  assert.equal(rowPoint({ name: 'x' }), null);
  assert.deepEqual(parseRowAt(parseLines(rec('changed', 'other.pdf'))), { changed: 'other.pdf' });
  assert.deepEqual(parseRowAt(parseLines(rec('open', '0'))), { closed: true });
});

test('parseWhere: the pop-ups with their frames, and file URLs; a closed panel says so', () => {
  const out = parseWhere(
    parseLines(
      [
        rec('open', '1'),
        rec('popup', 'Downloads', '900', '430', '200', '24'),
        rec('popup', 'Plain Text', '900', '700', '200', '24'),
        rec('url', 'row', 'file:///Users/sample/Downloads/a.pdf'),
        rec('url', 'sheet', ''),
      ].join('\n'),
    ),
  );
  assert.deepEqual(out, {
    open: true,
    popups: [
      { value: 'Downloads', frame: { x: 900, y: 430, w: 200, h: 24 } },
      { value: 'Plain Text', frame: { x: 900, y: 700, w: 200, h: 24 } },
    ],
    urls: [{ from: 'row', value: 'file:///Users/sample/Downloads/a.pdf' }],
  });
  assert.deepEqual(parseWhere(parseLines(rec('open', '0'))), { open: false, popups: [], urls: [] });
});

test('readWhere: the panel\'s answer; null when System Events fails or is slow; the user back still stops', () => {
  const ui = new FakeUI();
  ui.openPanel('open', HOME);
  assert.deepEqual(readWhere(makeCtx(ui)).popups.map((p) => p.value), [path.basename(HOME)]);
  for (const code of ['TIMEOUT', 'PANEL_SCRIPT_FAILED']) {
    ui.panelWhere = () => {
      throw new LineError(code, code);
    };
    assert.equal(readWhere(makeCtx(ui)), null, code);
  }
  for (const code of ['ACTIVE', 'NOAUTOMATION', 'NOPERM']) {
    ui.panelWhere = () => {
      throw new LineError(code, code);
    };
    assert.throws(() => readWhere(makeCtx(ui)), { code });
  }
  ui.panelWhere = () => ({ open: false, popups: [], urls: [] });
  assert.equal(readWhere(makeCtx(ui)), null);
});

test('selectRows: a click on the first file, a command-click on each other one; each name listed exactly once', () => {
  const dir = tempDir('work');
  for (const n of ['a.pdf', 'b.png', 'c.doc']) fs.writeFileSync(path.join(dir, n), 'invented');
  const ui = new FakeUI();
  ui.openPanel('open', dir);
  const out = selectRows(makeCtx(ui), ['c.doc', 'a.pdf']);
  assert.deepEqual(out.selected.sort(), ['a.pdf', 'c.doc']);
  const clicks = ui.calls.filter((c) => c[0] === 'panelClick').map((c) => [c[1].mods, c[1].expect]);
  // Each click only on a row the helper sees showing that name.
  assert.deepEqual(clicks, [[[], 'c.doc'], [['cmd'], 'a.pdf']]);
  assert.throws(() => selectRows(makeCtx(ui), ['missing.pdf']), { code: 'PICKER_SELECTION_MISMATCH' });
  // Rows found by `find` are used as they are: the list is not read, only the selection.
  let reads = 0;
  const state = ui.panelState.bind(ui);
  ui.panelState = (o) => {
    reads += 1;
    return state(o);
  };
  assert.deepEqual(selectRows(makeCtx(ui), ['b.png'], { at: { 'b.png': 1 } }).selected, ['b.png']);
  assert.equal(reads, 0);
  // A row that no longer shows the name it had is never clicked.
  const before = ui.calls.filter((c) => c[0] === 'panelClick').length;
  assert.throws(() => selectRows(makeCtx(ui), ['b.png'], { at: { 'b.png': 0 } }), { code: 'PICKER_SELECTION_MISMATCH' });
  assert.throws(() => selectRows(makeCtx(ui), ['b.png'], { at: {} }), { code: 'PICKER_SELECTION_MISMATCH' });
  assert.equal(ui.calls.filter((c) => c[0] === 'panelClick').length, before);
  // Two rows with one name (say, a hidden extension), read from the whole list: never a guess.
  ui.panelState = () => ({ open: true, rows: [{ name: 'a' }, { name: 'a' }] });
  assert.throws(() => selectRows(makeCtx(ui), ['a']), (e) => {
    assert.equal(e.code, 'PICKER_SELECTION_MISMATCH');
    assert.equal(e.details.listed, 2);
    return true;
  });
});

test('parseFind and parseSelected: rows from 0, the first place a name was found, rows read; selected names', () => {
  assert.deepEqual(parseFind(parseLines([rec('count', '40'), rec('at', 'a.pdf', '3'), rec('at', 'a.pdf', '9'), rec('at', 'b.pdf', '?')].join('\n'))), {
    open: true,
    list: true,
    count: 40,
    at: { 'a.pdf': 2 },
  });
  assert.equal(parseFind(parseLines([rec('count', '229'), rec('reads', '25')].join('\n'))).reads, 25);
  assert.equal(parseFind(parseLines(rec('list', '0'))).list, false);
  assert.deepEqual(parseSelected(parseLines([rec('list', '1'), rec('selected', 'a.pdf'), rec('selected', 'b c.png')].join('\n'))), ['a.pdf', 'b c.png']);
});

test('cancelPanel: Cancel on an open panel, nothing on a closed one, and says what happened', () => {
  const ui = new FakeUI();
  assert.deepEqual(cancelPanel(makeCtx(ui)), { open: false });
  ui.openPanel('open', HOME);
  assert.deepEqual(cancelPanel(makeCtx(ui)), { open: false, cancelled: true });
  const stuck = new FakeUI({ cancelIgnored: true });
  stuck.openPanel('open', HOME);
  assert.deepEqual(cancelPanel(makeCtx(stuck)), { open: true, cancelled: false });
  const broken = new FakeUI();
  broken.openPanel('open', HOME);
  broken.panelPress = () => {
    throw new LineError('PANEL_SCRIPT_FAILED', 'System Events failed');
  };
  assert.deepEqual(cancelPanel(makeCtx(broken)), { open: true, cancelled: false, why: 'PANEL_SCRIPT_FAILED' });
  assert.equal(broken.called('panelOpen'), 2);
  // A System Events that did not answer once gets a second try after a pause.
  const slow = new FakeUI();
  slow.openPanel('open', HOME);
  const press = slow.panelPress.bind(slow);
  let tries = 0;
  slow.panelPress = (which) => {
    tries += 1;
    if (tries === 1) throw new LineError('TIMEOUT', 'System Events (press) did not answer');
    return press(which);
  };
  assert.deepEqual(cancelPanel(makeCtx(slow)), { open: false, cancelled: true });
  assert.equal(tries, 2);
  // The user back: no second try.
  const back = new FakeUI();
  back.openPanel('open', HOME);
  back.panelPress = () => {
    throw new LineError('ACTIVE', 'The user used the Mac');
  };
  assert.deepEqual(cancelPanel(makeCtx(back)), { open: true, cancelled: false, why: 'ACTIVE' });
  assert.equal(back.called('panelOpen'), 1);
});

test('cancellingPanel: a failure cancels the panel and keeps a description; the user coming back touches nothing', () => {
  const ui = new FakeUI();
  ui.openPanel('open', HOME);
  assert.throws(
    () =>
      cancellingPanel(
        makeCtx(ui),
        () => {
          throw new LineError('PICKER_VIEW', 'not in list view');
        },
        { describeTo: () => '/private/log/panel.txt' },
      ),
    (e) => {
      assert.deepEqual(e.details, { panel: { open: false, cancelled: true }, panelDump: '/private/log/panel.txt' });
      return true;
    },
  );
  const back = new FakeUI();
  back.openPanel('open', HOME);
  assert.throws(
    () =>
      cancellingPanel(makeCtx(back), () => {
        throw new LineError('ACTIVE', 'The user used the Mac');
      }),
    (e) => {
      assert.deepEqual(e.details, { panel: { cancelled: false, why: 'ACTIVE' } });
      return true;
    },
  );
  assert.equal(back.panel.open, true);
  assert.equal(back.called('panelPress:cancel'), 0);
  assert.equal(cancellingPanel(makeCtx(ui), () => 7), 7);
});

test('cancellingPanel: after a System Events timeout the panel is cancelled without describing it first', () => {
  const ui = new FakeUI();
  ui.openPanel('open', HOME);
  let described = 0;
  assert.throws(
    () =>
      cancellingPanel(
        makeCtx(ui),
        () => {
          throw new LineError('TIMEOUT', 'System Events (state) did not answer');
        },
        { describeTo: () => (described += 1) },
      ),
    (e) => {
      assert.deepEqual(e.details, { panel: { open: false, cancelled: true } });
      return true;
    },
  );
  assert.equal(described, 0);
});
