import { writeFileSync, mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "extension", "icons");
mkdirSync(outDir, { recursive: true });
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 4294967295;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ c >>> 8;
  return (c ^ 4294967295) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
}
const inRoundRect = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= 0 && x <= 1 && y >= 0 && y <= 1;
};
const inBubble = (x, y) => {
  const body = ((x - 0.5) / 0.32) ** 2 + ((y - 0.46) / 0.25) ** 2 <= 1;
  const tail = y >= 0.6 && y <= 0.8 && x >= 0.3 && x <= 0.44 && x - 0.3 <= (0.8 - y) * 0.9;
  return body || tail;
};
const inDot = (x, y) => [0.37, 0.5, 0.63].some((cx) => (x - cx) ** 2 + (y - 0.46) ** 2 <= 0.045 ** 2);
const RED = [255, 36, 66];
for (const size of [16, 32, 48, 128]) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bg = 0, white = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size, y = (py + (sy + 0.5) / ss) / size;
          if (inRoundRect(x, y, 0.22)) {
            bg++;
            if (inBubble(x, y) && (size < 32 || !inDot(x, y))) white++;
          }
        }
      }
      const n = ss * ss, a = bg / n, w = bg ? white / bg : 0;
      const i = (py * size + px) * 4;
      for (let k = 0; k < 3; k++) buf[i + k] = Math.round(RED[k] * (1 - w) + 255 * w);
      buf[i + 3] = Math.round(255 * a);
    }
  }
  writeFileSync(join(outDir, `icon${size}.png`), png(size, buf));
}
console.log("icons written to", outDir);
