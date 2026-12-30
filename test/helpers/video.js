import fs from 'node:fs';

// An invented video file: an MP4's boxes with a header that says how long it is, and no pictures.

const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};

// A box whose size is written in 8 bytes, as for one over 4 GB.
const wideBox = (type, body) => {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(1, 0);
  head.write(type, 4, 'latin1');
  head.writeBigUInt64BE(BigInt(body.length + 16), 8);
  return Buffer.concat([head, body]);
};

function mvhd(seconds, { units = 1000, version = 0 } = {}) {
  const b = Buffer.alloc(version === 1 ? 32 : 20);
  b[0] = version;
  const at = version === 1 ? 20 : 12;
  b.writeUInt32BE(units, at);
  if (version === 1) b.writeBigUInt64BE(BigInt(Math.round(seconds * units)), at + 4);
  else b.writeUInt32BE(Math.round(seconds * units), at + 4);
  return box('mvhd', b);
}

export function writeVideo(file, seconds, { units, version, headerLast = false, wideData = false, header = true } = {}) {
  const data = Buffer.from('invented video data');
  const mdat = wideData ? wideBox('mdat', data) : box('mdat', data);
  const moov = box('moov', box('udta', Buffer.from('x')), ...(header ? [mvhd(seconds, { units, version })] : []));
  fs.writeFileSync(file, Buffer.concat([box('ftyp', Buffer.from('isom')), ...(headerLast ? [mdat, moov] : [moov, mdat])]));
  return file;
}
