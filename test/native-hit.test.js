import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { helperPath } from '../lib/macos/helper.js';
import { OCR_READY_TIMEOUT_MS } from '../lib/ui-map.js';

// drag-files posts nothing until the window server says a press at the start point would go to
// its panel and one at the drop point to LINE (windowHit in native/line-ax.swift). The front of
// the window list is not that: Notification Center keeps a layer that lets clicks through over
// the whole main display, and a live run stopped on it. This builds the real helper and runs
// its self-test, which puts two all-but-invisible windows on screen for a moment and posts no
// event. So it runs only on macOS with LINE_DESKTOP_NATIVE_TESTS=1, as in CI, and never in a
// plain `npm test`.
const enabled = process.platform === 'darwin' && process.env.LINE_DESKTOP_NATIVE_TESTS === '1';
const skip = enabled ? false : 'macOS only, with LINE_DESKTOP_NATIVE_TESTS=1';

test(
  'a press goes past a layer that lets clicks through, asked from any thread (helper hit-selftest)',
  { skip, timeout: 400_000 },
  () => {
    const bin = helperPath();
    const r = spawnSync(bin, ['hit-selftest'], { encoding: 'utf8', timeout: 30_000 });
    let out;
    assert.doesNotThrow(() => {
      out = JSON.parse(r.stdout);
    }, `helper output: ${r.stdout}${r.stderr}`);
    const detail = JSON.stringify(out);
    // A locked Mac or a sleeping display puts a Window Server shield over everything.
    assert.ok(
      !(out.listFront?.owner === 'Window Server' && out.listFront.layer >= 1000),
      `the Mac is locked or its display asleep (a Window Server shield is in front); unlock it and run again: ${detail}`,
    );
    assert.equal(out.listFront?.number, out.layer, `the click-through layer is the front of the window list: ${detail}`);
    assert.equal(out.hit?.number, out.panel, `asked from another thread, the press goes to the panel: ${detail}`);
    assert.equal(out.mainHit?.number, out.panel, `asked from the main thread too: ${detail}`);
    assert.ok(out.belowPanel, `with the panel skipped, the window server names the window below: ${detail}`);
    assert.notEqual(out.belowPanel.pid, r.pid, `and it is not the helper's own: ${detail}`);
    assert.equal(out.ok, true, detail);
    assert.equal(r.status, 0, detail);
  },
);

test('the helper reads the line it draws itself, in both languages (ocr-ready)', { skip, timeout: 900_000 }, () => {
  const r = spawnSync(helperPath(), ['ocr-ready'], { encoding: 'utf8', timeout: OCR_READY_TIMEOUT_MS });
  const { ok, read } = JSON.parse(r.stdout);
  assert.equal(ok, true);
  assert.match(read.join(' ').replace(/\s/g, ''), /測試文字Test9:41/);
});
