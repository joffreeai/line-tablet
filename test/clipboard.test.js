import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withClipboardSaved } from '../lib/clipboard.js';
import { LineError } from '../lib/errors.js';
import { FakeUI } from './helpers/fake-ui.js';

test('the clipboard is put back after the step', () => {
  const ui = new FakeUI();
  const got = withClipboardSaved(ui, () => {
    ui.pasteIntoInput('pasted text');
    return ui.clipboard.text;
  });
  assert.equal(got, 'pasted text');
  assert.equal(ui.clipboard.text, 'saved clipboard');
  assert.equal(ui.called('clipboardRestore'), 1);
});

test('the clipboard is put back when the step fails, and the step error is kept', () => {
  const ui = new FakeUI();
  assert.throws(
    () =>
      withClipboardSaved(ui, () => {
        ui.pasteIntoInput('pasted text');
        throw new LineError('TEXT_MISMATCH', 'boom');
      }),
    { code: 'TEXT_MISMATCH' },
  );
  assert.equal(ui.clipboard.text, 'saved clipboard');
});

test('a restore that fails wins over the step result', () => {
  const ui = new FakeUI({ restoreThrows: true });
  assert.throws(() => withClipboardSaved(ui, () => 'fine'), { code: 'CLIPBOARD_RESTORE_FAILED' });
});

test('a restore that leaves different content is reported', () => {
  const ui = new FakeUI({ restoreDigest: 'something-else' });
  assert.throws(() => withClipboardSaved(ui, () => 'fine'), { code: 'CLIPBOARD_RESTORE_FAILED' });
});

test('a failed restore during a failed step names both', () => {
  const ui = new FakeUI({ restoreThrows: true });
  try {
    withClipboardSaved(ui, () => {
      throw new LineError('READ_EMPTY', 'nothing');
    });
    assert.fail('should throw');
  } catch (e) {
    assert.equal(e.code, 'CLIPBOARD_RESTORE_FAILED');
    assert.deepEqual(e.details, { during: 'READ_EMPTY' });
  }
});

test('signal listeners are removed afterwards', () => {
  const before = process.listenerCount('SIGTERM');
  withClipboardSaved(new FakeUI(), () => null);
  assert.equal(process.listenerCount('SIGTERM'), before);
});
