import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { videoSeconds } from '../lib/video-length.js';
import { tempDir } from './helpers/fake-ui.js';
import { writeVideo } from './helpers/video.js';

// The length of a video, from its header. Every file here is invented.

const at = (name) => path.join(tempDir('video'), name);

test('videoSeconds: the length in an .mp4, .m4v or .mov, whichever way its header is written', () => {
  assert.equal(videoSeconds(writeVideo(at('a.mp4'), 58.4)), 58.4);
  assert.equal(videoSeconds(writeVideo(at('A.MP4'), 138.3, { units: 90_000 })), 138.3);
  assert.equal(videoSeconds(writeVideo(at('b.m4v'), 12.5, { version: 1 })), 12.5);
  // The header after the video's data, whose size may be written in 8 bytes.
  assert.equal(videoSeconds(writeVideo(at('c.mov'), 7, { headerLast: true })), 7);
  assert.equal(videoSeconds(writeVideo(at('d.mp4'), 3723, { headerLast: true, wideData: true })), 3723);
});

test('videoSeconds: null for other files, and for a video that says no length', () => {
  assert.equal(videoSeconds(writeVideo(at('video.pdf'), 58.4)), null);
  assert.equal(videoSeconds(writeVideo(at('none.mp4'), 5, { header: false })), null);
  assert.equal(videoSeconds(writeVideo(at('zero.mp4'), 0)), null);
  // Broken boxes: too small to hold their own header, in 4 bytes or in 8 (which must not loop).
  const small = Buffer.from('\0\0\0\x03moov', 'latin1');
  const none = Buffer.concat([Buffer.from('\0\0\0\x01free', 'latin1'), Buffer.alloc(24)]);
  for (const content of ['', 'not a video', '\0\0\0\0', Buffer.alloc(64), small, none]) {
    const file = at('broken.mp4');
    fs.writeFileSync(file, content);
    assert.equal(videoSeconds(file), null);
  }
});
