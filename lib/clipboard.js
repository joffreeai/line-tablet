import { LineError } from './errors.js';

// Run fn with the user's clipboard saved first and put back afterwards, also when fn throws.
// The snapshot (every item and type) stays in memory; it is never written to disk.
// A failed restore wins over fn's own error, because a lost clipboard is what the user notices.

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

export function withClipboardSaved(ui, fn) {
  const snapshot = ui.clipboardSave();
  // Signals arrive between synchronous steps; with a listener installed they no longer kill
  // the process mid-step, so the restore below still runs. Exit afterwards.
  let caught = null;
  const onSignal = (sig) => {
    caught = sig;
  };
  for (const s of SIGNALS) process.on(s, onSignal);

  let result;
  let failure = null;
  try {
    result = fn(snapshot);
  } catch (e) {
    failure = e;
  }

  let restoreError = null;
  try {
    const after = ui.clipboardRestore(snapshot);
    if (snapshot.digest && after?.digest && after.digest !== snapshot.digest) {
      restoreError = new LineError('CLIPBOARD_RESTORE_FAILED', 'the clipboard differs from the saved copy after restoring');
    }
  } catch (e) {
    restoreError = new LineError('CLIPBOARD_RESTORE_FAILED', `restoring the clipboard failed: ${e.message}`);
  } finally {
    for (const s of SIGNALS) process.off(s, onSignal);
  }

  if (restoreError) {
    if (failure) restoreError.details = { during: failure.code ?? String(failure.message ?? failure) };
    throw restoreError;
  }
  if (failure) throw failure;
  if (caught) throw new LineError('INTERRUPTED', `stopped by ${caught}; the clipboard was restored`);
  return result;
}
