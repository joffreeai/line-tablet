import assert from 'node:assert/strict';
import fs from 'node:fs';

// Who may open a file or a folder, such as 0o600. Windows has no such rights: a user's own folder is closed to the
// others there.
export function assertRights(file, mode) {
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, mode);
}
