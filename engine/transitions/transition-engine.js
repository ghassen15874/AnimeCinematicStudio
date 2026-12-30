import zlib from 'node:zlib';
import { decodePngRgba } from '../quality-control/qc-engine.js';
import { ValidationError } from '../core/errors.js';

export const TRANSITION_TYPES = Object.freeze([
  'hard_cut',
  'cross_dissolve',
  'fade_to_black',
  'fade_from_black',
  'fade_through_color',
  'wipe',
  'directional_wipe',
  'mask',
  'depth_aware'
]);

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
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const cb = Buffer.alloc(4);
  cb.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, cb]);
}

/**
 * Deterministically encode normalized RGBA bytes back into a valid CRC-verified PNG buffer.
 */
export function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const srcOff = y * width * 4;
    const dstOff = y * stride;
    raw[dstOff] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + srcOff, width * 4).copy(raw, dstOff + 1);
  }

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function smoothstep(edge0, edge1, x) {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Fast IEC 61966-2-1 sRGB <-> Linear-Light lookup tables (eliminates dark sRGB dissolve sag & alpha fringing)
const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const LIN_TO_SRGB_LUT_SIZE = 4096;
const LIN_TO_SRGB = new Uint8Array(LIN_TO_SRGB_LUT_SIZE + 1);
for (let i = 0; i <= LIN_TO_SRGB_LUT_SIZE; i++) {
  const l = i / LIN_TO_SRGB_LUT_SIZE;
  const s = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055;
  LIN_TO_SRGB[i] = Math.max(0, Math.min(255, Math.round(s * 255)));
}
function linearToSrgbByte(lin) {
  const clamped = Math.max(0, Math.min(1, lin));
  return LIN_TO_SRGB[Math.round(clamped * LIN_TO_SRGB_LUT_SIZE)];
}

/**
 * Evaluate per-pixel transition blend weight w(x, y) or color-fade factors deterministically.
 */
export function evaluateTransitionPixelRule({
  type,
  progress,
  params = {},
  x,
  y,
  width,
  height,
  rgbaA,
  rgbaB,
  pixelIndex
}) {
  const p = Math.max(0, Math.min(1, progress));
  const nx = width > 1 ? x / (width - 1) : 0.5;
  const ny = height > 1 ? y / (height - 1) : 0.5;

  if (type === 'hard_cut') {
    return { mode: 'mix', w: p >= 0.5 ? 1 : 0 };
  }
  if (type === 'cross_dissolve') {
    return { mode: 'mix', w: p };
  }
  if (type === 'fade_to_black') {
    const col = params.color || [0, 0, 0];
    return { mode: 'tint', t: p, color: col, target: 'A' };
  }
  if (type === 'fade_from_black') {
    const col = params.color || [0, 0, 0];
    return { mode: 'tint', t: 1 - p, color: col, target: 'B' };
  }
  if (type === 'fade_through_color') {
    const col = params.color || [245, 240, 232]; // Warm non-black flash/color default
    if (p <= 0.5) {
      return { mode: 'tint', t: p * 2, color: col, target: 'A' };
    }
    return { mode: 'tint', t: (1 - p) * 2, color: col, target: 'B' };
  }
  if (type === 'wipe') {
    if (p <= 0) return { mode: 'mix', w: 0 };
    if (p >= 1) return { mode: 'mix', w: 1 };
    const feather = (params.featherPx ?? 16) / Math.max(1, width);
    const edge = p * (1 + feather * 2) - feather;
    const w = 1 - smoothstep(edge - feather, edge + feather, nx);
    return { mode: 'mix', w };
  }
  if (type === 'directional_wipe') {
    if (p <= 0) return { mode: 'mix', w: 0 };
    if (p >= 1) return { mode: 'mix', w: 1 };
    const angleRad = ((params.angleDeg ?? 35) * Math.PI) / 180;
    const dx = Math.cos(angleRad);
    const dy = Math.sin(angleRad);
    const span = Math.max(1e-6, Math.abs(dx) + Math.abs(dy));
    const proj = ((nx - 0.5) * dx + (ny - 0.5) * dy) / span + 0.5;
    const feather = (params.featherPx ?? 24) / Math.max(1, Math.hypot(width, height));
    const edge = p * (1 + feather * 2) - feather;
    const w = 1 - smoothstep(edge - feather, edge + feather, proj);
    return { mode: 'mix', w };
  }
  if (type === 'mask') {
    if (p <= 0) return { mode: 'mix', w: 0 };
    if (p >= 1) return { mode: 'mix', w: 1 };
    const shape = params.shape || 'circle_iris';
    const feather = params.feather ?? 0.06;
    let field = 0;
    if (shape === 'diamond') {
      field = (Math.abs(nx - 0.5) + Math.abs(ny - 0.5));
    } else if (shape === 'luma' && rgbaA) {
      const o = pixelIndex * 4;
      field = (0.2126 * rgbaA[o] + 0.7152 * rgbaA[o + 1] + 0.0722 * rgbaA[o + 2]) / 255;
    } else {
      field = Math.hypot(nx - 0.5, ny - 0.5) * Math.SQRT2;
    }
    const threshold = p * (1 + feather * 2) - feather;
    const w = 1 - smoothstep(threshold - feather, threshold + feather, field);
    return { mode: 'mix', w };
  }
  if (type === 'depth_aware') {
    // Background transitions earlier than mid/foreground character depth bands;
    // optionally accepts an explicit per-pixel normalized depthMap [0..1] (0=far BG, 1=near FG).
    const depth = params.depthMap
      ? params.depthMap[pixelIndex]
      : smoothstep(0.05, 0.95, 1 - ny * 0.65 - Math.abs(nx - 0.5) * 0.35);
    const localProgress = Math.max(0, Math.min(1, p * 1.45 - depth * 0.45));
    return { mode: 'mix', w: localProgress };
  }

  throw new ValidationError(`Unsupported transition type "${type}"`);
}

/**
 * Pixel-accurate Visual Transition Compositor operating on real rendered RGBA frames/PNG buffers.
 */
export class TransitionEngine {
  /**
   * Compose two decoded RGBA buffers ({ width, height, rgba }) cleanly at normalized progress [0..1].
   */
  composeRgba(frameA, frameB, transitionSpec, progress) {
    const type = transitionSpec?.type || 'hard_cut';
    if (!TRANSITION_TYPES.includes(type)) {
      throw new ValidationError(`Unsupported transition type "${type}"`);
    }
    const params = transitionSpec?.params || {};
    const ref = frameA || frameB;
    if (!ref) {
      throw new ValidationError('Transition requires at least one rendered frame');
    }
    const { width, height } = ref;
    if (frameA && frameB && (frameA.width !== frameB.width || frameA.height !== frameB.height)) {
      throw new ValidationError(`Transition frame dimension mismatch ${frameA.width}x${frameA.height} vs ${frameB.width}x${frameB.height}`);
    }

    const out = new Uint8ClampedArray(width * height * 4);
    const rgbaA = frameA?.rgba || null;
    const rgbaB = frameB?.rgba || null;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pi = y * width + x;
        const o = pi * 4;
        const rule = evaluateTransitionPixelRule({
          type, progress, params, x, y, width, height, rgbaA, rgbaB, pixelIndex: pi
        });

        if (rule.mode === 'tint') {
          const src = rule.target === 'B' ? (rgbaB || rgbaA) : (rgbaA || rgbaB);
          const t = rule.t;
          const [cr, cg, cb] = rule.color;
          const lCr = SRGB_TO_LIN[Math.max(0, Math.min(255, cr))];
          const lCg = SRGB_TO_LIN[Math.max(0, Math.min(255, cg))];
          const lCb = SRGB_TO_LIN[Math.max(0, Math.min(255, cb))];
          out[o]     = linearToSrgbByte(SRGB_TO_LIN[src[o]]     * (1 - t) + lCr * t);
          out[o + 1] = linearToSrgbByte(SRGB_TO_LIN[src[o + 1]] * (1 - t) + lCg * t);
          out[o + 2] = linearToSrgbByte(SRGB_TO_LIN[src[o + 2]] * (1 - t) + lCb * t);
          out[o + 3] = src[o + 3];
        } else {
          const w = rule.w;
          if (!rgbaA) {
            out[o] = rgbaB[o]; out[o + 1] = rgbaB[o + 1]; out[o + 2] = rgbaB[o + 2]; out[o + 3] = rgbaB[o + 3];
          } else if (!rgbaB) {
            out[o] = rgbaA[o]; out[o + 1] = rgbaA[o + 1]; out[o + 2] = rgbaA[o + 2]; out[o + 3] = rgbaA[o + 3];
          } else {
            const aA = rgbaA[o + 3] / 255;
            const aB = rgbaB[o + 3] / 255;
            const outA = aA * (1 - w) + aB * w;
            if (outA <= 1e-6) {
              out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0;
            } else {
              const wA = (aA * (1 - w)) / outA;
              const wB = (aB * w) / outA;
              out[o]     = linearToSrgbByte(SRGB_TO_LIN[rgbaA[o]]     * wA + SRGB_TO_LIN[rgbaB[o]]     * wB);
              out[o + 1] = linearToSrgbByte(SRGB_TO_LIN[rgbaA[o + 1]] * wA + SRGB_TO_LIN[rgbaB[o + 1]] * wB);
              out[o + 2] = linearToSrgbByte(SRGB_TO_LIN[rgbaA[o + 2]] * wA + SRGB_TO_LIN[rgbaB[o + 2]] * wB);
              out[o + 3] = Math.round(outA * 255);
            }
          }
        }
      }
    }

    return { width, height, rgba: out };
  }

  /**
   * Compose two rendered PNG buffers cleanly into a deterministic PNG output buffer.
   */
  composePngBuffers(pngBufA, pngBufB, transitionSpec, progress) {
    const frameA = pngBufA ? decodePngRgba(pngBufA) : null;
    const frameB = pngBufB ? decodePngRgba(pngBufB) : null;
    const composited = this.composeRgba(frameA, frameB, transitionSpec, progress);
    return encodePngRgba(composited.width, composited.height, composited.rgba);
  }

  /**
   * Generate reusable WebGL shader transition uniforms compatible with SceneComposition / WebGLManager.
   */
  getWebGLTransitionUniforms(transitionSpec, progress) {
    return {
      uTransitionType: TRANSITION_TYPES.indexOf(transitionSpec?.type || 'hard_cut'),
      uTransitionProgress: Math.max(0, Math.min(1, progress)),
      uFeatherPx: transitionSpec?.params?.featherPx ?? 16,
      uAngleRad: ((transitionSpec?.params?.angleDeg ?? 35) * Math.PI) / 180
    };
  }
}
