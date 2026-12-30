import fs from 'node:fs';

// How long a video is, in seconds, read from the file itself (.mp4, .m4v, .mov). LINE shows a video
// with its length and without its name, so the length is what a send is checked by
// (lib/file-bubble.js).

const VIDEO = /\.(mp4|m4v|mov)$/i;

// The content of the first box of `type` between two offsets of the file: { start, end }, or null.
function findBox(read, type, from, to) {
  for (let at = from; at + 8 <= to; ) {
    const head = read(at, 16);
    let size = head.readUInt32BE(0);
    let start = at + 8;
    if (size === 1) {
      size = Number(head.readBigUInt64BE(8)); // a box over 4 GB, or written as if it were
      start = at + 16;
    } else if (size === 0) size = to - at; // the last box, up to the end
    if (size < start - at) return null;
    if (head.toString('latin1', 4, 8) === type) return { start, end: Math.min(to, at + size) };
    at += size;
  }
  return null;
}

// The video's length, or null: not a video, or a header that says no length.
export function videoSeconds(file) {
  if (!VIDEO.test(file)) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const read = (at, bytes) => {
      const b = Buffer.alloc(bytes);
      fs.readSync(fd, b, 0, bytes, at);
      return b;
    };
    const moov = findBox(read, 'moov', 0, fs.fstatSync(fd).size);
    const mvhd = moov && findBox(read, 'mvhd', moov.start, moov.end);
    if (!mvhd) return null;
    // Units per second, then the length in those units. Version 1 of the box writes the length,
    // and the two dates before it, in 8 bytes instead of 4.
    const wide = read(mvhd.start, 1)[0] === 1;
    const b = read(mvhd.start + (wide ? 20 : 12), 12);
    const units = b.readUInt32BE(0);
    const length = wide ? Number(b.readBigUInt64BE(4)) : b.readUInt32BE(4);
    return units && length ? length / units : null;
  } finally {
    fs.closeSync(fd);
  }
}
