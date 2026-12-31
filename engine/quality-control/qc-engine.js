import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { StudioError } from '../core/errors.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_DECOMPRESSED_PNG_BYTES = 96 * 1024 * 1024;
const MAX_PNG_PIXELS = 67_108_864;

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
 * Decode an 8-bit PNG buffer (Grayscale, RGB, Grayscale+Alpha, RGBA) with CRC-32 validation
 * into normalized RGBA bytes for genuine pixel-level QC analysis.
 */
export function decodePngRgba(bufferOrPath) {
  const buf = Buffer.isBuffer(bufferOrPath) ? bufferOrPath : fs.readFileSync(bufferOrPath);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new StudioError('CORRUPT_OUTPUT', 'Invalid PNG file signature');
  }

  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idats = [];

  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const end = off + 12 + len;
    if (len > 0x7fffffff || end > buf.length) {
      throw new StudioError('CORRUPT_OUTPUT', `Truncated PNG chunk "${type}" at offset ${off}`);
    }
    const body = buf.subarray(off + 8, off + 8 + len);
    const expectedCrc = buf.readUInt32BE(off + 8 + len);
    const actualCrc = crc32(buf.subarray(off + 4, off + 8 + len));
    if (expectedCrc !== actualCrc) {
      throw new StudioError('CORRUPT_OUTPUT', `CRC-32 failure in PNG chunk "${type}"`);
    }

    if (type === 'IHDR') {
      if (len !== 13) throw new StudioError('CORRUPT_OUTPUT', 'Malformed IHDR length');
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      const interlace = body[12];
      if (width <= 0 || height <= 0 || width * height > MAX_PNG_PIXELS) {
        throw new StudioError('CORRUPT_OUTPUT', `Invalid PNG dimensions ${width}x${height}`);
      }
      if (bitDepth !== 8 || ![0, 2, 4, 6].includes(colorType) || interlace !== 0) {
        throw new StudioError('CORRUPT_OUTPUT', `Unsupported PNG format bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idats.push(body);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    off = end;
  }

  if (!sawIhdr || !sawIend || idats.length === 0) {
    throw new StudioError('CORRUPT_OUTPUT', 'PNG missing required IHDR, IDAT, or IEND chunk');
  }

  const raw = zlib.inflateSync(Buffer.concat(idats), { maxOutputLength: MAX_DECOMPRESSED_PNG_BYTES });
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const rowBytes = width * channels;
  const stride = 1 + rowBytes;
  if (raw.length < stride * height) {
    throw new StudioError('CORRUPT_OUTPUT', 'Decompressed PNG scanline buffer truncated');
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  let prev = new Uint8Array(rowBytes);
  let curr = new Uint8Array(rowBytes);

  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    const filter = raw[rowOff];
    if (filter > 4) {
      throw new StudioError('CORRUPT_OUTPUT', `Unsupported PNG scanline filter type ${filter}`);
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

    const dstRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const src = x * channels;
      const dst = dstRow + x * 4;
      if (channels === 4) {
        rgba[dst] = curr[src];
        rgba[dst + 1] = curr[src + 1];
        rgba[dst + 2] = curr[src + 2];
        rgba[dst + 3] = curr[src + 3];
      } else if (channels === 3) {
        rgba[dst] = curr[src];
        rgba[dst + 1] = curr[src + 1];
        rgba[dst + 2] = curr[src + 2];
        rgba[dst + 3] = 255;
      } else if (channels === 2) {
        rgba[dst] = curr[src];
        rgba[dst + 1] = curr[src];
        rgba[dst + 2] = curr[src];
        rgba[dst + 3] = curr[src + 1];
      } else {
        rgba[dst] = curr[src];
        rgba[dst + 1] = curr[src];
        rgba[dst + 2] = curr[src];
        rgba[dst + 3] = 255;
      }
    }

    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return { width, height, rgba };
}

function computeImageMetrics(width, height, rgba) {
  const totalPixels = width * height;
  // Subsample stride on very large frames while inspecting >= 20,000 evenly distributed pixels
  const step = Math.max(1, Math.floor(totalPixels / 24000));

  let count = 0;
  let sumLuma = 0;
  let sumLumaSq = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumRSq = 0;
  let sumGSq = 0;
  let sumBSq = 0;
  let maxLuma = 0;
  let minLuma = 255;
  let nonBlackCount = 0;
  let transparentCount = 0;
  let minAlpha = 255;

  for (let p = 0; p < totalPixels; p += step) {
    const o = p * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];

    if (a < minAlpha) minAlpha = a;
    if (a < 250) transparentCount++;

    // Premultiplied visual luma for transparency awareness
    const af = a / 255;
    const pr = r * af;
    const pg = g * af;
    const pb = b * af;
    const luma = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;

    if (luma > maxLuma) maxLuma = luma;
    if (luma < minLuma) minLuma = luma;
    if (luma > 8) nonBlackCount++;

    sumLuma += luma;
    sumLumaSq += luma * luma;
    sumR += pr; sumRSq += pr * pr;
    sumG += pg; sumGSq += pg * pg;
    sumB += pb; sumBSq += pb * pb;
    count++;
  }

  const meanLuma = sumLuma / count;
  const lumaVar = Math.max(0, sumLumaSq / count - meanLuma * meanLuma);
  const lumaStdDev = Math.sqrt(lumaVar);

  const meanR = sumR / count;
  const meanG = sumG / count;
  const meanB = sumB / count;
  const varR = Math.max(0, sumRSq / count - meanR * meanR);
  const varG = Math.max(0, sumGSq / count - meanG * meanG);
  const varB = Math.max(0, sumBSq / count - meanB * meanB);
  const rgbStdDev = Math.sqrt((varR + varG + varB) / 3);

  const nonBlackRatio = nonBlackCount / count;
  const transparentRatio = transparentCount / count;

  // Compute full decoded pixel SHA-256 for exact duplicate comparison
  const pixelHash = crypto.createHash('sha256').update(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)).digest('hex');

  return {
    sampledPixels: count,
    meanLuma: Number(meanLuma.toFixed(3)),
    minLuma: Number(minLuma.toFixed(3)),
    maxLuma: Number(maxLuma.toFixed(3)),
    lumaStdDev: Number(lumaStdDev.toFixed(3)),
    rgbStdDev: Number(rgbStdDev.toFixed(3)),
    meanRgb: [Number(meanR.toFixed(2)), Number(meanG.toFixed(2)), Number(meanB.toFixed(2))],
    nonBlackRatio: Number(nonBlackRatio.toFixed(5)),
    transparentRatio: Number(transparentRatio.toFixed(5)),
    minAlpha,
    pixelHash
  };
}

function computeNormalizedMae(rgbaA, rgbaB) {
  if (!rgbaA || !rgbaB || rgbaA.length !== rgbaB.length) return 255;
  const totalPixels = rgbaA.length / 4;
  const step = Math.max(1, Math.floor(totalPixels / 16000));
  let diffSum = 0;
  let count = 0;
  for (let p = 0; p < totalPixels; p += step) {
    const o = p * 4;
    diffSum += (
      Math.abs(rgbaA[o] - rgbaB[o]) +
      Math.abs(rgbaA[o + 1] - rgbaB[o + 1]) +
      Math.abs(rgbaA[o + 2] - rgbaB[o + 2])
    ) / 3;
    count++;
  }
  return Number((diffSum / count).toFixed(3));
}

/**
 * Automated Quality Control Pipeline for rendered frames, shots, and scenes.
 * Distinguishes blocking errors from warnings and respects intentional dark cinematic shots.
 */
export class QualityControlEngine {
  constructor(options = {}) {
    this.maxInterFrameJump = options.maxInterFrameJump ?? 92;
    this.escalateDuplicateToError = options.escalateDuplicateToError ?? false;
    this.aspectTolerance = options.aspectTolerance ?? 0.008;
  }

  evaluateFrame(input, expect = {}) {
    const blockingErrors = [];
    const warnings = [];
    const frameIndex = input.frameIndex ?? expect.frameIndex ?? 0;

    if (input.renderError) {
      blockingErrors.push({
        code: 'RENDER_FAILURE',
        frameIndex,
        message: input.renderError.message || String(input.renderError)
      });
    }

    // Check asset readiness and artwork layer audit before or alongside pixels
    const readiness = input.assetReadiness;
    if (readiness) {
      const incompleteStatic = !readiness.slidingWindow && (readiness.pending > 0 || readiness.loading > 0);
      const incompleteActiveWindow = Boolean(readiness.slidingWindow) && readiness.activeFrameReady === false;
      if (readiness.failed > 0 || incompleteStatic || incompleteActiveWindow) {
        blockingErrors.push({
          code: 'ASSET_READINESS_VIOLATION',
          frameIndex,
          message: `Asset readiness incomplete (ready=${readiness.ready}, failed=${readiness.failed}, pending=${readiness.pending}, evicted=${readiness.evicted ?? 0})`,
          details: readiness
        });
      }
    }

    const stageAudit = input.stageAudit;
    if (stageAudit) {
      if (Array.isArray(stageAudit.zeroBoundsLayers) && stageAudit.zeroBoundsLayers.length > 0) {
        blockingErrors.push({
          code: 'MISSING_ARTWORK',
          frameIndex,
          message: `Layers have zero visual bounds: ${stageAudit.zeroBoundsLayers.join(', ')}`,
          layers: stageAudit.zeroBoundsLayers
        });
      }
      if ((expect.expectedVisibleLayers ?? 0) > 0 && (stageAudit.visibleLayers?.length ?? 0) < expect.expectedVisibleLayers) {
        blockingErrors.push({
          code: 'MISSING_ARTWORK',
          frameIndex,
          message: `Expected at least ${expect.expectedVisibleLayers} visible artwork layers, found ${stageAudit.visibleLayers?.length ?? 0}`
        });
      }
    }

    let decoded = null;
    try {
      decoded = decodePngRgba(input.bufferOrPath);
    } catch (err) {
      blockingErrors.push({
        code: 'CORRUPT_OUTPUT',
        frameIndex,
        message: err.message
      });
      return {
        frameIndex,
        status: 'fail',
        blockingErrors,
        warnings,
        metrics: null
      };
    }

    const { width, height, rgba } = decoded;
    if (expect.width && expect.height && (width !== expect.width || height !== expect.height)) {
      blockingErrors.push({
        code: 'INVALID_DIMENSIONS',
        frameIndex,
        message: `Expected ${expect.width}x${expect.height}, got ${width}x${height}`
      });
    }

    const expectedAspect = expect.aspectRatio || (expect.width && expect.height ? expect.width / expect.height : 16 / 9);
    const actualAspect = width / height;
    if (Math.abs(actualAspect - expectedAspect) > this.aspectTolerance) {
      blockingErrors.push({
        code: 'ASPECT_RATIO_MISMATCH',
        frameIndex,
        message: `Expected aspect ratio ~${expectedAspect.toFixed(4)}, got ${actualAspect.toFixed(4)}`
      });
    }

    const metrics = computeImageMetrics(width, height, rgba);

    if ((expect.expectOpaque ?? true) && metrics.transparentRatio > 0.01) {
      blockingErrors.push({
        code: 'UNEXPECTED_TRANSPARENCY',
        frameIndex,
        message: `Unexpected transparent pixels in final output (${(metrics.transparentRatio * 100).toFixed(2)}% transparent, minAlpha=${metrics.minAlpha})`
      });
    }

    // Black frame vs Intentional dark cinematic shot:
    // Dead black frame has practically zero luminance & zero contrast anywhere in frame.
    const isDeadBlack = metrics.maxLuma <= 2.5 && metrics.lumaStdDev < 0.8 && metrics.rgbStdDev < 0.8;
    const isUniformBlank = metrics.lumaStdDev < 1.0 && metrics.rgbStdDev < 1.0 && !isDeadBlack;

    if (isDeadBlack && !(input.allowBlackTransitionFrame || expect.allowBlackTransitionFrame)) {
      blockingErrors.push({
        code: 'BLACK_FRAME',
        frameIndex,
        message: `Dead black frame detected (maxLuma=${metrics.maxLuma}, lumaStdDev=${metrics.lumaStdDev})`
      });
    } else if (isUniformBlank && !expect.allowUniformFrame) {
      blockingErrors.push({
        code: 'NEARLY_EMPTY_FRAME',
        frameIndex,
        message: `Nearly empty/uniform frame detected (rgbStdDev=${metrics.rgbStdDev}, meanRgb=[${metrics.meanRgb.join(',')}])`
      });
    } else if (metrics.meanLuma < 26) {
      // Intentional dark cinematic shot: pass if allowDarkScene is true, or warn softly without blocking!
      if (!expect.allowDarkScene) {
        warnings.push({
          code: 'DARK_SCENE_LOW_LUMA',
          frameIndex,
          message: `Dark cinematic exposure detected (meanLuma=${metrics.meanLuma}, maxLuma=${metrics.maxLuma}, stdDev=${metrics.lumaStdDev}); preserved as valid dark scene`
        });
      }
    }

    const status = blockingErrors.length > 0 ? 'fail' : (warnings.length > 0 ? 'warn' : 'pass');
    return {
      frameIndex,
      width,
      height,
      status,
      blockingErrors,
      warnings,
      metrics,
      _rgba: rgba
    };
  }

  /**
   * Evaluate an ordered shot frame sequence including temporal checks (duplicates & discontinuities).
   */
  evaluateShotSequence(frameInputs, expect = {}) {
    const blockingErrors = [];
    const warnings = [];
    const frameReports = [];

    let prev = null;
    let consecutiveDuplicates = 0;

    for (const item of frameInputs) {
      const res = this.evaluateFrame(item, expect);
      for (const e of res.blockingErrors) blockingErrors.push(e);
      for (const w of res.warnings) warnings.push(w);

      if (prev && res._rgba && prev._rgba) {
        const mae = computeNormalizedMae(prev._rgba, res._rgba);
        res.metrics.interFrameMae = mae;

        if (res.metrics.pixelHash === prev.metrics.pixelHash) {
          consecutiveDuplicates++;
          if (expect.expectMotion) {
            const dupIssue = {
              code: 'DUPLICATE_FRAME',
              frameIndex: res.frameIndex,
              previousFrameIndex: prev.frameIndex,
              message: `Frame ${res.frameIndex} is pixel-identical to frame ${prev.frameIndex} inside a motion shot`
            };
            if (this.escalateDuplicateToError) blockingErrors.push(dupIssue);
            else warnings.push(dupIssue);
          }
        } else if (mae > (expect.maxInterFrameJump ?? this.maxInterFrameJump) && !expect.allowDiscontinuity) {
          warnings.push({
            code: 'FRAME_DISCONTINUITY',
            frameIndex: res.frameIndex,
            previousFrameIndex: prev.frameIndex,
            mae,
            message: `Large inter-frame discontinuity detected between frames ${prev.frameIndex} and ${res.frameIndex} (MAE=${mae})`
          });
        }
      }

      // Strip raw pixel buffer before returning serializable QC report
      const { _rgba, ...cleanReport } = res;
      frameReports.push(cleanReport);
      prev = res;
    }

    if (expect.expectMotion && frameInputs.length >= 3 && consecutiveDuplicates === frameInputs.length - 1) {
      blockingErrors.push({
        code: 'FROZEN_SEQUENCE',
        message: `Entire ${frameInputs.length}-frame animated shot produced identical duplicate frames`
      });
    }

    const passedFrames = frameReports.filter(f => f.status !== 'fail').length;
    const status = blockingErrors.length > 0 ? 'fail' : (warnings.length > 0 ? 'warn' : 'pass');

    return {
      shotId: expect.shotId || null,
      sceneId: expect.sceneId || null,
      status,
      summary: {
        totalFrames: frameReports.length,
        passedFrames,
        failedFrames: frameReports.length - passedFrames,
        blockingErrorCount: blockingErrors.length,
        warningCount: warnings.length,
        consecutiveDuplicates
      },
      blockingErrors,
      warnings,
      frames: frameReports
    };
  }

  evaluateSceneQC(sceneId, shotQcReports) {
    const blockingErrors = [];
    const warnings = [];
    let totalFrames = 0;
    let passedFrames = 0;

    for (const r of shotQcReports) {
      totalFrames += r.summary.totalFrames;
      passedFrames += r.summary.passedFrames;
      for (const e of r.blockingErrors) blockingErrors.push({ ...e, shotId: r.shotId });
      for (const w of r.warnings) warnings.push({ ...w, shotId: r.shotId });
    }

    const status = blockingErrors.length > 0 ? 'fail' : (warnings.length > 0 ? 'warn' : 'pass');
    return {
      sceneId,
      status,
      summary: {
        shotCount: shotQcReports.length,
        totalFrames,
        passedFrames,
        failedFrames: totalFrames - passedFrames,
        blockingErrorCount: blockingErrors.length,
        warningCount: warnings.length
      },
      blockingErrors,
      warnings,
      shots: shotQcReports
    };
  }
}
