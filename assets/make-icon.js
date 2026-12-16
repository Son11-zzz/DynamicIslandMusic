// Generates assets/icon.ico (multi-size PNG-in-ICO). Run: node assets/make-icon.js
const zlib = require('zlib'), fs = require('fs'), path = require('path');

function sdfRRect(x, y, cx, cy, hw, hh, r) {            // signed distance to rounded rect
  const dx = Math.abs(x - cx) - (hw - r), dy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}
// the mascot (same pixel map as mascot.js) on a dark squircle
const ROWS = [
  '....HHHHHHHH....', '...H........H...', '..H..........H..',
  '.AHOOOOOOOOOOHA.', '.AHOOKOOOOKOOHA.', '.AHOOKOOOOKOOHA.', '.AHOOOOOOOOOOHA.',
  '...OOOOOOOOOO...', '...DDDDDDDDDD...', '....D.D..D.D....', '....D.D..D.D....'
];
const PAL = { O: [217, 119, 87], D: [181, 88, 58], K: [23, 18, 15], H: [58, 58, 66], A: [122, 162, 255] };
const U = 0.0455, GX = 0.5 - 8 * U, GY = 0.5 - 5.5 * U;   // 16x11 grid centred
function pixel(u, v) {
  const bg = sdfRRect(u, v, .5, .5, .5, .5, .23);
  if (bg > 0) return [0, 0, 0, 0];
  let c = [0.17 - 0.05 * v, 0.17 - 0.05 * v, 0.19 - 0.05 * v];
  const gx = Math.floor((u - GX) / U), gy = Math.floor((v - GY) / U);
  if (gx >= 0 && gx < 16 && gy >= 0 && gy < 11) {
    const ch = ROWS[gy][gx];
    if (ch !== '.') { const p = PAL[ch]; c = [p[0] / 255, p[1] / 255, p[2] / 255]; }
  }
  return [c[0], c[1], c[2], 1];
}
function render(size) {
  const SS = 3, raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const p = pixel((x + (sx + .5) / SS) / size, (y + (sy + .5) / SS) / size);
        r += p[0] * p[3]; g += p[1] * p[3]; b += p[2] * p[3]; a += p[3];
      }
      const o = y * (size * 4 + 1) + 1 + x * 4, n = SS * SS;
      raw[o] = a ? Math.round(255 * r / a) : 0; raw[o + 1] = a ? Math.round(255 * g / a) : 0;
      raw[o + 2] = a ? Math.round(255 * b / a) : 0; raw[o + 3] = Math.round(255 * a / n);
    }
  }
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const sizes = [16, 24, 32, 48, 64, 128, 256], pngs = sizes.map(render);
const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let off = 6 + 16 * sizes.length; const dir = [];
sizes.forEach((s, i) => { const e = Buffer.alloc(16); e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(pngs[i].length, 8); e.writeUInt32LE(off, 12); off += pngs[i].length; dir.push(e); });
fs.writeFileSync(path.join(__dirname, 'icon.ico'), Buffer.concat([head, ...dir, ...pngs]));
fs.writeFileSync(path.join(__dirname, 'icon.png'), pngs[sizes.length - 1]);
console.log('icon written');
