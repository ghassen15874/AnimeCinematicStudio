import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { AssetError } from '../core/errors.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_IMAGE_FILE_BYTES = 128 * 1024 * 1024;
const MAX_DECOMPRESSED_PNG_BYTES = 64 * 1024 * 1024;
const MAX_PNG_PIXELS = 67_108_864; // 8K x 4K upper sanity limit
const SHA_CHUNK_SIZE = 65536;

// Precomputed IEEE 802.3 CRC-32 lookup table for PNG chunk verification
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Unfilter PNG scanlines (filter types 0..4) and check if any sampled pixel has alpha < 255.
 */
function scanUnfilteredAlpha(raw, width, height, channels) {
  const rowBytes = width * channels;
  const stride = 1 + rowBytes;
  if (raw.length < stride * height) {
    throw new AssetError('CORRUPT_MEDIA', 'Decompressed PNG IDAT shorter than expected scanline byte count');
  }
  let prev = new Uint8Array(rowBytes);
  let curr = new Uint8Array(rowBytes);
  let alphaOpaque = true;

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const filter = raw[rowOff];
    if (filter > 4) {
      throw new AssetError('CORRUPT_MEDIA', `Invalid PNG scanline filter type ${filter}`);
    }
    for (let i = 0; i < rowBytes; i++) {
      const x = raw[rowOff + 1 + i];
      const a = i >= channels ? curr[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let val;
      if (filter === 0) val = x;
      else if (filter === 1) val = (x + a) & 0xff;
      else if (filter === 2) val = (x + b) & 0xff;
      else if (filter === 3) val = (x + ((a + b) >> 1)) & 0xff;
      else val = (x + paethPredictor(a, b, c)) & 0xff;
      curr[i] = val;
    }
    // Alpha byte is the last channel of each pixel (index channels - 1)
    for (let p = channels - 1; p < rowBytes; p += channels) {
      if (curr[p] < 255) {
        alphaOpaque = false;
        break;
      }
    }
    if (!alphaOpaque) break;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return !alphaOpaque;
}

function parsePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new AssetError('INVALID_MEDIA', 'Not a valid PNG signature');
  }
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  if (ihdrType !== 'IHDR' || ihdrLen !== 13 || buf.length < 33) {
    throw new AssetError('INVALID_MEDIA', 'Malformed PNG IHDR chunk');
  }
  if (crc32(buf.subarray(12, 29)) !== buf.readUInt32BE(29)) {
    throw new AssetError('CORRUPT_MEDIA', 'CRC-32 mismatch in PNG chunk "IHDR"');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  const interlace = buf[28];

  if (width === 0 || height === 0 || width > 32768 || height > 32768 || width * height > MAX_PNG_PIXELS) {
    throw new AssetError('INVALID_MEDIA', `Unsupported or unsafe PNG dimensions ${width}x${height}`);
  }
  if (![0, 2, 3, 4, 6].includes(colorType) || ![1, 2, 4, 8, 16].includes(bitDepth) || interlace > 1) {
    throw new AssetError('INVALID_MEDIA', `Unsupported PNG IHDR encoding colorType=${colorType} bitDepth=${bitDepth} interlace=${interlace}`);
  }

  let off = 8;
  let hasTrns = false;
  let sawIend = false;
  const idats = [];

  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    if (off + 12 + len > buf.length) {
      throw new AssetError('CORRUPT_MEDIA', `Truncated PNG chunk "${type}"`);
    }
    const typeAndData = buf.subarray(off + 4, off + 8 + len);
    const expectedCrc = buf.readUInt32BE(off + 8 + len);
    if (crc32(typeAndData) !== expectedCrc) {
      throw new AssetError('CORRUPT_MEDIA', `CRC-32 mismatch in PNG chunk "${type}"`);
    }
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'tRNS') hasTrns = true;
    if (type === 'IDAT') idats.push(data);
    off += 12 + len;
    if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }

  if (!sawIend || idats.length === 0) {
    throw new AssetError('CORRUPT_MEDIA', 'PNG missing IEND terminator or IDAT payload');
  }

  let hasAlpha = false;
  let mode = 'opaque';
  if (colorType === 6) { hasAlpha = true; mode = 'rgba'; }
  else if (colorType === 4) { hasAlpha = true; mode = 'grayscale_alpha'; }
  else if (hasTrns) { hasAlpha = true; mode = 'palette_trns'; }

  let variableAlphaDetected = null;
  if ((colorType === 6 || colorType === 4) && bitDepth === 8 && interlace === 0) {
    const channels = colorType === 6 ? 4 : 2;
    const expectedBytes = (1 + width * channels) * height;
    if (expectedBytes <= MAX_DECOMPRESSED_PNG_BYTES) {
      let raw;
      try {
        raw = zlib.inflateSync(Buffer.concat(idats), { maxOutputLength: expectedBytes + 1024 });
      } catch (err) {
        throw new AssetError('CORRUPT_MEDIA', `PNG IDAT zlib decompression failed or exceeded safety bound: ${err.message}`);
      }
      variableAlphaDetected = scanUnfilteredAlpha(raw, width, height, channels);
    }
  }

  return {
    format: 'png',
    width,
    height,
    transparency: {
      hasAlpha,
      mode,
      inspected: true,
      variableAlphaDetected
    }
  };
}

function isJpegSofMarker(m) {
  return (m >= 0xc0 && m <= 0xc3) || (m >= 0xc5 && m <= 0xc7) || (m >= 0xc9 && m <= 0xcb) || (m >= 0xcd && m <= 0xcf);
}

function parseJpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new AssetError('INVALID_MEDIA', 'Not a valid JPEG header');
  }
  let off = 2;
  let width = 0, height = 0;
  let sawSof = false, sawSos = false, sawEoi = false;

  while (off + 2 <= buf.length) {
    if (buf[off] !== 0xff) {
      throw new AssetError('CORRUPT_MEDIA', 'Malformed JPEG marker alignment');
    }
    while (off < buf.length && buf[off] === 0xff) off++;
    if (off >= buf.length) break;
    const marker = buf[off++];

    if (marker === 0xd9) {
      sawEoi = true;
      break;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (off + 2 > buf.length) {
      throw new AssetError('CORRUPT_MEDIA', 'Truncated JPEG marker length');
    }
    const segLen = buf.readUInt16BE(off);
    if (segLen < 2 || off + segLen > buf.length) {
      throw new AssetError('CORRUPT_MEDIA', 'Truncated JPEG marker segment');
    }

    if (isJpegSofMarker(marker)) {
      if (segLen < 7) throw new AssetError('CORRUPT_MEDIA', 'Truncated JPEG SOF frame');
      height = buf.readUInt16BE(off + 3);
      width = buf.readUInt16BE(off + 5);
      sawSof = true;
    }

    off += segLen;
    if (marker === 0xda) {
      sawSos = true;
      // Scan entropy-coded payload safely respecting stuffed 0xFF 0x00 & RSTn until EOI (0xFF 0xD9)
      while (off < buf.length - 1) {
        if (buf[off] === 0xff) {
          const next = buf[off + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            off += next === 0xff ? 1 : 2;
            continue;
          }
          if (next === 0xd9) {
            sawEoi = true;
            off += 2;
            break;
          }
          break;
        }
        off++;
      }
      break;
    }
  }

  if (!sawSof || width === 0 || height === 0) {
    throw new AssetError('CORRUPT_MEDIA', 'JPEG missing valid SOF dimension frame');
  }
  if (!sawSos || !sawEoi) {
    throw new AssetError('CORRUPT_MEDIA', 'Truncated JPEG: missing SOS scan or EOI terminator');
  }

  return {
    format: 'jpg',
    width,
    height,
    transparency: { hasAlpha: false, mode: 'opaque', inspected: true }
  };
}

function parseWebp(buf) {
  if (buf.length < 20 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    throw new AssetError('INVALID_MEDIA', 'Not a valid RIFF WEBP file');
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 12 || riffSize + 8 > buf.length) {
    throw new AssetError('CORRUPT_MEDIA', 'Truncated WEBP RIFF payload');
  }
  const limit = riffSize + 8;
  const firstChunk = buf.subarray(12, 16).toString('ascii');
  const firstLen = buf.readUInt32LE(16);
  if (20 + firstLen > limit) {
    throw new AssetError('CORRUPT_MEDIA', `Truncated WEBP "${firstChunk}" chunk`);
  }

  if (firstChunk === 'VP8X') {
    if (firstLen < 10) throw new AssetError('CORRUPT_MEDIA', 'Malformed WEBP VP8X header');
    const flags = buf[20];
    const hasAlpha = Boolean(flags & 0x10);
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    // Validate subsequent RIFF sub-chunks do not truncate cleanly inside VP8X container
    let pos = 20 + firstLen + (firstLen % 2);
    let sawImageChunk = false;
    while (pos + 8 <= limit) {
      const subId = buf.subarray(pos, pos + 4).toString('ascii');
      const subLen = buf.readUInt32LE(pos + 4);
      if (pos + 8 + subLen > limit) {
        throw new AssetError('CORRUPT_MEDIA', `Truncated WEBP sub-chunk "${subId}"`);
      }
      if (subId === 'VP8 ' || subId === 'VP8L' || subId === 'ANIM') sawImageChunk = true;
      pos += 8 + subLen + (subLen % 2);
    }
    if (!sawImageChunk) {
      throw new AssetError('CORRUPT_MEDIA', 'WEBP VP8X container missing VP8/VP8L/ANIM image data');
    }
    return { format: 'webp', width, height, transparency: { hasAlpha, mode: hasAlpha ? 'rgba' : 'opaque', inspected: true } };
  }
  if (firstChunk === 'VP8L') {
    if (firstLen < 5 || buf[20] !== 0x2f) {
      throw new AssetError('CORRUPT_MEDIA', 'Invalid WEBP VP8L signature');
    }
    const b1 = buf[21], b2 = buf[22], b3 = buf[23], b4 = buf[24];
    const width = 1 + (((b2 & 0x3f) << 8) | b1);
    const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
    const hasAlpha = Boolean((b4 >> 4) & 1);
    return { format: 'webp', width, height, transparency: { hasAlpha, mode: hasAlpha ? 'rgba' : 'opaque', inspected: true } };
  }
  if (firstChunk === 'VP8 ') {
    if (firstLen < 10 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      throw new AssetError('CORRUPT_MEDIA', 'Invalid WEBP VP8 keyframe sync bytes');
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { format: 'webp', width, height, transparency: { hasAlpha: false, mode: 'opaque', inspected: true } };
  }
  throw new AssetError('CORRUPT_MEDIA', `Unsupported or corrupt WEBP chunk "${firstChunk}"`);
}

function parseSvg(buf) {
  const txt = buf.toString('utf8');
  const stripped = txt.replace(/<!--[\s\S]*?-->/g, '');
  // Strict XSS / XXE / SSRF / foreign-network safety inspection before Chromium mount
  const unsafePatterns = [
    [/(<\s*script\b)/i, '<script> tags are forbidden in studio SVG assets'],
    [/(<\s*!ENTITY\b|<\s*!DOCTYPE\b)/i, 'XML DOCTYPE/ENTITY declarations are forbidden'],
    [/(<\s*foreignObject\b)/i, '<foreignObject> is forbidden in studio SVG assets'],
    [/(\bon[a-z]+\s*=)/i, 'Inline DOM event handlers (on*) are forbidden in SVG assets'],
    [/(javascript\s*:)/i, 'javascript: URIs are forbidden in SVG assets'],
    [/((?:xlink:)?href|src)\s*=\s*["']\s*(?:https?:)?\/\//i, 'External HTTP/network URLs are forbidden in deterministic SVG assets']
  ];
  for (const [re, reason] of unsafePatterns) {
    if (re.test(stripped)) {
      throw new AssetError('UNSAFE_SVG_CONTENT', reason);
    }
  }

  const openMatch = stripped.match(/<svg\b([^>]*)>/i);
  if (!openMatch || !/<\/svg\s*>/i.test(stripped)) {
    throw new AssetError('INVALID_MEDIA', 'Invalid or truncated SVG XML');
  }
  const attrs = openMatch[1];
  const vb = attrs.match(/viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)\s*["']/i);
  const wAttr = attrs.match(/\bwidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
  const hAttr = attrs.match(/\bheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i);
  const width = Math.round(Number(wAttr?.[1] || vb?.[1] || 0));
  const height = Math.round(Number(hAttr?.[1] || vb?.[2] || 0));
  if (width <= 0 || height <= 0 || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new AssetError('INVALID_MEDIA', 'SVG missing positive numeric width/height or viewBox dimensions');
  }
  return {
    format: 'svg',
    width,
    height,
    transparency: { hasAlpha: true, mode: 'vector_alpha', inspected: true }
  };
}

/**
 * Stream-parse WAV headers cleanly via file descriptor without loading PCM payload into RAM.
 */
function parseWavFromFd(absPath, fileSize) {
  if (fileSize < 44) {
    throw new AssetError('CORRUPT_MEDIA', 'WAV file shorter than 44-byte RIFF header');
  }
  const fd = fs.openSync(absPath, 'r');
  try {
    const hdr = Buffer.alloc(12);
    fs.readSync(fd, hdr, 0, 12, 0);
    if (hdr.subarray(0, 4).toString('ascii') !== 'RIFF' || hdr.subarray(8, 12).toString('ascii') !== 'WAVE') {
      throw new AssetError('INVALID_MEDIA', 'Not a valid RIFF WAVE file');
    }

    let off = 12;
    let sampleRate = 0, channels = 0, bitsPerSample = 0, byteRate = 0, dataSize = 0, dataEnd = 0;
    const chunkHdr = Buffer.alloc(8);

    while (off + 8 <= fileSize) {
      fs.readSync(fd, chunkHdr, 0, 8, off);
      const id = chunkHdr.subarray(0, 4).toString('ascii');
      const size = chunkHdr.readUInt32LE(4);
      if (off + 8 + size > fileSize) {
        throw new AssetError('CORRUPT_MEDIA', `Truncated WAV chunk "${id}"`);
      }
      if (id === 'fmt ' && size >= 16) {
        const fmtBuf = Buffer.alloc(Math.min(size, 64));
        fs.readSync(fd, fmtBuf, 0, fmtBuf.length, off + 8);
        channels = fmtBuf.readUInt16LE(2);
        sampleRate = fmtBuf.readUInt32LE(4);
        byteRate = fmtBuf.readUInt32LE(8);
        bitsPerSample = fmtBuf.readUInt16LE(14);
      } else if (id === 'data') {
        dataSize = size;
        dataEnd = off + 8 + size;
      }
      off += 8 + size + (size % 2);
    }

    if (sampleRate <= 0 || channels <= 0 || bitsPerSample <= 0 || byteRate <= 0 || dataSize <= 0 || dataEnd > fileSize) {
      throw new AssetError('CORRUPT_MEDIA', 'WAV invalid audio parameters or missing PCM data', {
        sampleRate, channels, bitsPerSample, byteRate, dataSize
      });
    }

    return {
      format: 'wav',
      width: 0,
      height: 0,
      audio: { sampleRate, channels, bitsPerSample, durationSec: Number((dataSize / byteRate).toFixed(3)) },
      transparency: { hasAlpha: false, mode: 'audio_none', inspected: true }
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Compute streaming SHA-256 over fixed 64 KB chunks (constant heap overhead for multi-GB media).
 */
export function streamSha256(absPath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(absPath, 'r');
  const chunk = Buffer.allocUnsafe(SHA_CHUNK_SIZE);
  try {
    let pos = 0;
    while (true) {
      const readBytes = fs.readSync(fd, chunk, 0, SHA_CHUNK_SIZE, pos);
      if (readBytes === 0) break;
      hash.update(readBytes === SHA_CHUNK_SIZE ? chunk : chunk.subarray(0, readBytes));
      pos += readBytes;
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Inspect real filesystem asset: verifies existence, non-empty size, streaming SHA-256,
 * magic headers, CRCs/truncation, security rules, real dimensions, and transparency.
 */
export function inspectAssetFile(absPath) {
  if (!fs.existsSync(absPath)) {
    throw new AssetError('MISSING_ASSET_FILE', `Asset file does not exist: ${absPath}`, { file: absPath });
  }
  const st = fs.statSync(absPath);
  if (!st.isFile() || st.size === 0) {
    throw new AssetError('INVALID_MEDIA', `Asset is empty or not a regular file: ${absPath}`, { file: absPath, size: st.size });
  }

  const ext = path.extname(absPath).toLowerCase().replace('.', '');
  if (!['png', 'jpg', 'jpeg', 'webp', 'svg', 'wav'].includes(ext)) {
    throw new AssetError('UNSUPPORTED_FORMAT', `Unsupported asset extension ".${ext}"`, { ext, file: absPath });
  }

  const sha256 = streamSha256(absPath);
  let parsed;

  if (ext === 'wav') {
    parsed = parseWavFromFd(absPath, st.size);
  } else {
    if (st.size > MAX_IMAGE_FILE_BYTES) {
      throw new AssetError('ASSET_TOO_LARGE', `Image file (${st.size} bytes) exceeds safe inspection limit ${MAX_IMAGE_FILE_BYTES}`);
    }
    const buf = fs.readFileSync(absPath);
    if (ext === 'png') parsed = parsePng(buf);
    else if (ext === 'jpg' || ext === 'jpeg') parsed = parseJpeg(buf);
    else if (ext === 'webp') parsed = parseWebp(buf);
    else if (ext === 'svg') parsed = parseSvg(buf);
  }

  return {
    file: absPath,
    byte_size: st.size,
    sha256,
    ext,
    resolution: { width: parsed.width, height: parsed.height },
    format: parsed.format,
    transparency: parsed.transparency,
    audio: parsed.audio || null
  };
}

export function getStorageStats(targetPath) {
  const s = fs.statfsSync(targetPath);
  const blockSize = s.bsize;
  const availableBytes = Number(s.bavail) * blockSize;
  const totalBytes = Number(s.blocks) * blockSize;
  return {
    path: targetPath,
    availableBytes,
    totalBytes,
    freeGiB: Number((availableBytes / (1024 ** 3)).toFixed(2)),
    totalGiB: Number((totalBytes / (1024 ** 3)).toFixed(2))
  };
}
