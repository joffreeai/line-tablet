import { LineError } from './errors.js';

// Paths that have not passed a live test yet. Each one refuses unless the
// caller passes --experimental. When a path passes a live test, delete its entry and its
// requireVerified call, and change what SKILL.md or docs/mac-app.md says about it, in the same PR.
export const UNVERIFIED = {
  sendFilesPicker: 'send-files --via picker (LINE\'s file picker)',
  addPersonalFriend: 'add-friend that presses Add for a personal account (a LINE ID without @, or a link that does not name one)',
  addFriendOnTablet: 'add-friend on the virtual tablet that presses Add',
  sendOffMac: 'send-text and send-files on Linux and Windows',
};

// The refusal for an unverified path, or null when it may run.
export function refusal(opts, name) {
  if (opts?.experimental || !UNVERIFIED[name]) return null;
  return new LineError('EXPERIMENTAL', `not verified live yet: ${UNVERIFIED[name]}. Pass --experimental to run it anyway.`, {
    unverified: name,
  });
}

export function requireVerified(opts, name) {
  const r = refusal(opts, name);
  if (r) throw r;
}
