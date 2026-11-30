/**
 * Generates the Omnipos app icon (red rounded square with a white "O")
 * without any third-party tools: the shape is rasterised analytically with
 * supersampling, encoded as PNG with node's zlib, and packed into a
 * multi-size .ico (PNG-compressed entries, supported since Windows Vista).
 *
 * Output (committed, used by the app and by electron-builder):
 *   resources/icon.svg   – vector source (same geometry)
 *   resources/icon.png   – 1024 x 1024
 *   resources/icon.ico   – 16/24/32/48/64/128/256
 *
 * Run: node scripts/generate-app-icon.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT_DIR = path.join(__dirname, '..', 'resources');

// Geometry in unit space (0..1), shared by the raster and the SVG.
const MARGIN = 0.03; // inset of the rounded square
const RADIUS = 0.22; // corner radius
const RING_RX = 0.25; // "O" outer half-width
const RING_RY = 0.28; // "O" outer half-height
const RING_W = 0.1; // "O" stroke thickness
const GRAD_FROM = [0xff, 0x1e, 0x3c]; // #FF1E3C (top-left)
const GRAD_TO = [0xb3, 0x00, 0x18]; // #B30018 (bottom-right)

function insideRoundedSquare(x, y) {
  const lo = MARGIN;
  const hi = 1 - MARGIN;
  if (x < lo || x > hi || y < lo || y > hi) return false;
  const cx = Math.min(Math.max(x, lo + RADIUS), hi - RADIUS);
  const cy = Math.min(Math.max(y, lo + RADIUS), hi - RADIUS);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= RADIUS * RADIUS;
}

function insideEllipse(x, y, rx, ry) {
  const dx = (x - 0.5) / rx;
  const dy = (y - 0.5) / ry;
  return dx * dx + dy * dy <= 1;
}

function insideRing(x, y) {
  return (
    insideEllipse(x, y, RING_RX, RING_RY) &&
    !insideEllipse(x, y, RING_RX - RING_W, RING_RY - RING_W)
  );
}

function render(size) {
  const ss = size <= 64 ? 8 : 4; // samples per axis
  const px = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let pxl = 0; pxl < size; pxl++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (pxl + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          if (!insideRoundedSquare(x, y)) continue;
          if (insideRing(x, y)) {
            r += 255; g += 255; b += 255;
          } else {
            const t = Math.min(Math.max((x + y) / 2, 0), 1);
            r += GRAD_FROM[0] + (GRAD_TO[0] - GRAD_FROM[0]) * t;
            g += GRAD_FROM[1] + (GRAD_TO[1] - GRAD_FROM[1]) * t;
            b += GRAD_FROM[2] + (GRAD_TO[2] - GRAD_FROM[2]) * t;
          }
          a += 1;
        }
      }
      const i = (py * size + pxl) * 4;
      if (a > 0) {
        // Colours were summed only over covered samples (premultiplied), so
        // dividing by the covered count un-premultiplies them.
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
        px[i + 3] = Math.round((255 * a) / (ss * ss));
      }
    }
  }
  return px;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size;
    e[1] = size >= 256 ? 0 : size;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

function svg() {
  const S = 1024;
  const f = (v) => +(v * S).toFixed(2);
  const side = 1 - 2 * MARGIN;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
  <defs>
    <linearGradient id="omnipos_bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FF1E3C"/>
      <stop offset="1" stop-color="#B30018"/>
    </linearGradient>
  </defs>
  <rect x="${f(MARGIN)}" y="${f(MARGIN)}" width="${f(side)}" height="${f(side)}" rx="${f(RADIUS)}" fill="url(#omnipos_bg)"/>
  <ellipse cx="${S / 2}" cy="${S / 2}" rx="${f(RING_RX - RING_W / 2)}" ry="${f(RING_RY - RING_W / 2)}" fill="none" stroke="#FFFFFF" stroke-width="${f(RING_W)}"/>
</svg>
`;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'icon.svg'), svg());
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), encodePng(1024, render(1024)));
const icoSizes = [16, 24, 32, 48, 64, 128, 256];
fs.writeFileSync(
  path.join(OUT_DIR, 'icon.ico'),
  encodeIco(icoSizes.map((size) => ({ size, png: encodePng(size, render(size)) }))),
);
console.log(`Wrote icon.svg, icon.png (1024) and icon.ico (${icoSizes.join('/')}) to ${OUT_DIR}`);
