import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function renderIconPng(size, maskable = false) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const bg = [15, 23, 42]; // #0F172A slate-900
  const accent = [16, 185, 129]; // #10B981 emerald-500
  const white = [248, 250, 252]; // #F8FAFC

  const cx = size / 2;
  const cy = size / 2;
  const scale = maskable ? 0.68 : 0.84;
  const rOuter = (size * scale) / 2;
  const cornerR = size * 0.2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      let [r, g, b, a] = [bg[0], bg[1], bg[2], 255];

      if (!maskable) {
        const dx = Math.max(Math.abs(x - cx) - (cx - cornerR), 0);
        const dy = Math.max(Math.abs(y - cy) - (cy - cornerR), 0);
        if (dx * dx + dy * dy > cornerR * cornerR) {
          a = 0;
        }
      }

      if (a > 0) {
        // Draw stylized face scan brackets + center node
        const nx = (x - cx) / rOuter;
        const ny = (y - cy) / rOuter;
        const dist = Math.hypot(nx, ny);

        // Outer scan ring arc segments (corners)
        const inRing = dist >= 0.68 && dist <= 0.80 && (Math.abs(nx) > 0.25 && Math.abs(ny) > 0.25);
        // Inner face silhouette ring
        const inFace = dist >= 0.38 && dist <= 0.46;
        // Eyes
        const leftEye = Math.hypot(nx + 0.16, ny + 0.08) < 0.07;
        const rightEye = Math.hypot(nx - 0.16, ny + 0.08) < 0.07;
        // Subtle smile / scan bar
        const scanLine = Math.abs(ny - 0.16) < 0.035 && Math.abs(nx) < 0.22;

        if (inRing) {
          [r, g, b] = accent;
        } else if (inFace || leftEye || rightEye || scanLine) {
          [r, g, b] = white;
        }
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(path.resolve(process.cwd(), 'public/icons'), { recursive: true });
fs.writeFileSync('public/icons/pwa-192x192.png', renderIconPng(192, false));
fs.writeFileSync('public/icons/pwa-512x512.png', renderIconPng(512, false));
fs.writeFileSync('public/icons/pwa-maskable-512x512.png', renderIconPng(512, true));
fs.writeFileSync('public/apple-touch-icon.png', renderIconPng(180, true));
console.log('Iconos PNG generados correctamente.');
