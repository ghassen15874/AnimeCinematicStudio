import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { decodePngRgba } from '../quality-control/qc-engine.js';
import { encodePngRgba } from '../transitions/transition-engine.js';
import { AssetError, ValidationError } from '../core/errors.js';
import { Skeleton2D } from '../rigging/skeleton-2d.js';

/**
 * Compute SHA-256 hex digest for a raw Buffer or file path.
 */
export function sha256BufferOrFile(bufOrPath) {
  const hash = crypto.createHash('sha256');
  if (Buffer.isBuffer(bufOrPath)) {
    hash.update(bufOrPath);
    return hash.digest('hex');
  }
  hash.update(fs.readFileSync(bufOrPath));
  return hash.digest('hex');
}

/**
 * Decode PNG, JPEG, or WebP into normalized 8-bit RGBA `{ width, height, rgba }`.
 * Pure Node for PNG; delegates JPEG/WebP to existing Python Pillow without extra deps.
 */
export function loadImageRgba(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new AssetError('MISSING_ASSET_FILE', `Source image not found: ${filePath}`, { filePath });
  }
  const head = Buffer.alloc(12);
  const fd = fs.openSync(filePath, 'r');
  try { fs.readSync(fd, head, 0, 12, 0); } finally { fs.closeSync(fd); }

  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  if (isPng) {
    return decodePngRgba(filePath);
  }

  const pyScript = `
import sys, json
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGBA')
w, h = im.size
sys.stdout.buffer.write(w.to_bytes(4,'big') + h.to_bytes(4,'big') + im.tobytes())
`;
  try {
    const out = execFileSync('python3', ['-c', pyScript, filePath], { maxBuffer: 64 * 1024 * 1024 });
    const width = out.readUInt32BE(0);
    const height = out.readUInt32BE(4);
    const rgba = new Uint8ClampedArray(out.buffer, out.byteOffset + 8, width * height * 4);
    return { width, height, rgba: new Uint8ClampedArray(rgba) };
  } catch (err) {
    throw new AssetError('CORRUPT_MEDIA', `Failed decoding non-PNG image "${filePath}": ${err.message}`, { filePath });
  }
}

/**
 * Spill-suppressed chroma keying & ink-safe edge defringing.
 * Supports green (#00FF00), magenta (#FF00FF), or auto (corner pixel classification).
 */
export function chromaMatteRgba(src, options = {}) {
  const { width, height, rgba } = src;
  let keyMode = options.keyMode || 'auto';
  const lowThresh = options.lowThreshold ?? 16;
  const highThresh = options.highThreshold ?? 82;

  if (keyMode === 'auto') {
    const r0 = rgba[0], g0 = rgba[1], b0 = rgba[2], a0 = rgba[3];
    if (a0 < 16) keyMode = 'none';
    else if (g0 - Math.max(r0, b0) > 35) keyMode = 'green';
    else if (Math.min(r0, b0) - g0 > 35) keyMode = 'magenta';
    else if (r0 > 240 && g0 > 240 && b0 > 240) keyMode = 'white';
    else keyMode = 'green';
  }

  const out = new Uint8ClampedArray(rgba);
  if (keyMode === 'none') {
    return { width, height, rgba: out, keyMode };
  }

  for (let i = 0; i < out.length; i += 4) {
    const r = out[i], g = out[i + 1], b = out[i + 2], a = out[i + 3];
    if (a === 0) continue;

    if (keyMode === 'green') {
      const rbMax = Math.max(r, b);
      const excess = g - rbMax;
      if (excess <= lowThresh) {
        if (excess > 0) out[i + 1] = Math.min(g, rbMax + 8);
      } else if (excess >= highThresh && g >= 105) {
        out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
      } else {
        const t = Math.max(0, Math.min(1, (excess - lowThresh) / Math.max(1, highThresh - lowThresh)));
        const newA = Math.round((a / 255) * (1 - t) * 255);
        if (newA <= 4) {
          out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
        } else {
          out[i + 1] = Math.min(g, rbMax);
          out[i + 3] = newA;
        }
      }
    } else if (keyMode === 'magenta') {
      const rbMin = Math.min(r, b);
      const excess = rbMin - g;
      if (excess <= lowThresh) {
        if (excess > 0) {
          out[i] = Math.min(r, g + 12);
          out[i + 2] = Math.min(b, g + 12);
        }
      } else if (excess >= highThresh && rbMin >= 110) {
        out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
      } else {
        const t = Math.max(0, Math.min(1, (excess - lowThresh) / Math.max(1, highThresh - lowThresh)));
        const newA = Math.round((a / 255) * (1 - t) * 255);
        if (newA <= 4) {
          out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
        } else {
          out[i] = Math.min(r, g + 4);
          out[i + 2] = Math.min(b, g + 4);
          out[i + 3] = newA;
        }
      }
    } else if (keyMode === 'white') {
      const minC = Math.min(r, g, b);
      const sat = Math.max(r, g, b) - minC;
      if (minC >= 242 && sat <= 14) {
        out[i] = 0; out[i + 1] = 0; out[i + 2] = 0; out[i + 3] = 0;
      }
    }
  }

  return { width, height, rgba: out, keyMode };
}

/**
 * Resize RGBA image using clean bilinear / box resampling in pure Node.
 */
export function resizeRgba(src, dstW, dstH) {
  if (!Number.isInteger(dstW) || !Number.isInteger(dstH) || dstW <= 0 || dstH <= 0) {
    throw new ValidationError(`Invalid target size ${dstW}x${dstH}`);
  }
  const { width: srcW, height: srcH, rgba } = src;
  if (srcW === dstW && srcH === dstH) {
    return { width: dstW, height: dstH, rgba: new Uint8ClampedArray(rgba) };
  }
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = ((y + 0.5) * srcH) / dstH - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = Math.max(0, sy - y0);
    for (let x = 0; x < dstW; x++) {
      const sx = ((x + 0.5) * srcW) / dstW - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = Math.max(0, sx - x0);

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const a = rgba[i00 + 3] * w00 + rgba[i10 + 3] * w10 + rgba[i01 + 3] * w01 + rgba[i11 + 3] * w11;
      const dst = (y * dstW + x) * 4;
      if (a <= 1) {
        out[dst] = 0; out[dst + 1] = 0; out[dst + 2] = 0; out[dst + 3] = 0;
      } else {
        // Premultiplied interpolation avoids dark/green background bleeding into transparent edges
        for (let c = 0; c < 3; c++) {
          const premul = (
            rgba[i00 + c] * (rgba[i00 + 3] / 255) * w00 +
            rgba[i10 + c] * (rgba[i10 + 3] / 255) * w10 +
            rgba[i01 + c] * (rgba[i01 + 3] / 255) * w01 +
            rgba[i11 + c] * (rgba[i11 + 3] / 255) * w11
          );
          out[dst + c] = Math.max(0, Math.min(255, Math.round(premul / (a / 255))));
        }
        out[dst + 3] = Math.max(0, Math.min(255, Math.round(a)));
      }
    }
  }
  return { width: dstW, height: dstH, rgba: out };
}

/**
 * Find tight non-transparent bounding box, crop cleanly, and map optional pixel pivot to normalized [0..1].
 */
export function trimRgbaBounds(src, { padding = 2, alphaThreshold = 8, pivotPx = null, normalizedPivot = null } = {}) {
  const { width, height, rgba } = src;
  let minX = width, minY = height, maxX = -1, maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    throw new AssetError('EMPTY_PREPARED_ASSET', 'Image has zero visible pixels above alpha threshold after matting');
  }

  const x0 = Math.max(0, minX - padding);
  const y0 = Math.max(0, minY - padding);
  const x1 = Math.min(width - 1, maxX + padding);
  const y1 = Math.min(height - 1, maxY + padding);
  const tw = x1 - x0 + 1;
  const th = y1 - y0 + 1;

  const cropped = new Uint8ClampedArray(tw * th * 4);
  for (let row = 0; row < th; row++) {
    const srcStart = ((y0 + row) * width + x0) * 4;
    const dstStart = row * tw * 4;
    cropped.set(rgba.subarray(srcStart, srcStart + tw * 4), dstStart);
  }

  let pivotX = 0.5;
  let pivotY = 0.5;
  if (normalizedPivot) {
    pivotX = Math.max(0, Math.min(1, Number(normalizedPivot.x ?? 0.5)));
    pivotY = Math.max(0, Math.min(1, Number(normalizedPivot.y ?? 0.5)));
  } else if (pivotPx) {
    pivotX = Math.max(0, Math.min(1, Number(((pivotPx.x - x0) / tw).toFixed(4))));
    pivotY = Math.max(0, Math.min(1, Number(((pivotPx.y - y0) / th).toFixed(4))));
  }

  return {
    width: tw,
    height: th,
    rgba: cropped,
    trimBox: { x: x0, y: y0, width: tw, height: th, origWidth: width, origHeight: height },
    pivot: { x: pivotX, y: pivotY }
  };
}

/**
 * Extract an explicit sub-rectangle crop from RGBA buffer cleanly.
 */
export function cropRgbaRect(src, rect) {
  const rx = Math.max(0, Math.floor(rect.x));
  const ry = Math.max(0, Math.floor(rect.y));
  const rw = Math.min(src.width - rx, Math.floor(rect.width));
  const rh = Math.min(src.height - ry, Math.floor(rect.height));
  if (rw <= 0 || rh <= 0) {
    throw new AssetError('INVALID_ATLAS_RECT', `Crop rectangle out of bounds: ${JSON.stringify(rect)}`);
  }
  const rgba = new Uint8ClampedArray(rw * rh * 4);
  for (let y = 0; y < rh; y++) {
    const srcOff = ((ry + y) * src.width + rx) * 4;
    rgba.set(src.rgba.subarray(srcOff, srcOff + rw * 4), y * rw * 4);
  }
  return { width: rw, height: rh, rgba };
}

/**
 * Segment connected opaque regions on a matted sprite/part sheet into isolated bounding boxes.
 * Filters speck noise below minArea pixels and optionally merges boxes closer than mergeGapPx.
 */
export function detectConnectedRegions(src, { alphaThreshold = 20, minArea = 400, mergeGapPx = 6, padding = 4 } = {}) {
  const { width, height, rgba } = src;
  const visited = new Uint8Array(width * height);
  const rawBoxes = [];
  const stack = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (visited[idx] || rgba[idx * 4 + 3] <= alphaThreshold) continue;
      visited[idx] = 1;
      stack.push(idx);
      let minX = x, maxX = x, minY = y, maxY = y, area = 0;

      while (stack.length > 0) {
        const cur = stack.pop();
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const neighbors = [
          cx > 0 ? cur - 1 : -1,
          cx + 1 < width ? cur + 1 : -1,
          cy > 0 ? cur - width : -1,
          cy + 1 < height ? cur + width : -1
        ];
        for (const n of neighbors) {
          if (n >= 0 && !visited[n] && rgba[n * 4 + 3] > alphaThreshold) {
            visited[n] = 1;
            stack.push(n);
          }
        }
      }

      if (area >= minArea) {
        rawBoxes.push({ x: minX, y: minY, maxX, maxY, area });
      }
    }
  }

  // Iteratively merge boxes overlapping within mergeGapPx (useful for eyes/disconnected highlights near a limb)
  let merged = rawBoxes.map(b => ({ ...b }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < merged.length && !changed; i++) {
      for (let j = i + 1; j < merged.length; j++) {
        const a = merged[i], b = merged[j];
        const overlapX = a.x - mergeGapPx <= b.maxX && b.x - mergeGapPx <= a.maxX;
        const overlapY = a.y - mergeGapPx <= b.maxY && b.y - mergeGapPx <= a.maxY;
        if (overlapX && overlapY) {
          a.x = Math.min(a.x, b.x);
          a.y = Math.min(a.y, b.y);
          a.maxX = Math.max(a.maxX, b.maxX);
          a.maxY = Math.max(a.maxY, b.maxY);
          a.area += b.area;
          merged.splice(j, 1);
          changed = true;
          break;
        }
      }
    }
  }

  return merged
    .map(b => {
      const x = Math.max(0, b.x - padding);
      const y = Math.max(0, b.y - padding);
      const w = Math.min(width - x, (b.maxX - x + 1) + padding);
      const h = Math.min(height - y, (b.maxY - y + 1) + padding);
      return { x, y, width: w, height: h, area: b.area };
    })
    .sort((a, b) => (Math.abs(a.y - b.y) > 48 ? a.y - b.y : a.x - b.x));
}

/**
 * Inspect prepared RGBA asset quality: transparency presence, edge halo spill ratio, bounds.
 */
export function inspectPreparedQuality(src, expectedPaletteHex = []) {
  const { width, height, rgba } = src;
  let opaqueCount = 0;
  let transparentCount = 0;
  let greenFringeCount = 0;
  let magentaFringeCount = 0;
  let borderSemiCount = 0;

  const paletteRgb = expectedPaletteHex.map(hex => {
    const clean = hex.replace('#', '');
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)];
  });
  let paletteMatchedSamples = 0;
  let colorSamples = 0;

  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
    if (a <= 4) {
      transparentCount++;
    } else if (a >= 245) {
      opaqueCount++;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (paletteRgb.length > 0 && luma > 28 && (i / 4) % 7 === 0) {
        colorSamples++;
        const near = paletteRgb.some(([pr, pg, pb]) => Math.hypot(r - pr, g - pg, b - pb) < 75);
        if (near) paletteMatchedSamples++;
      }
    } else {
      borderSemiCount++;
      if (g - Math.max(r, b) > 35) greenFringeCount++;
      if (Math.min(r, b) - g > 35) magentaFringeCount++;
    }
  }

  const totalPx = width * height;
  const transparentRatio = Number((transparentCount / totalPx).toFixed(4));
  const fringeCount = greenFringeCount + magentaFringeCount;
  const haloFringeRatio = borderSemiCount > 0 ? Number((fringeCount / borderSemiCount).toFixed(4)) : 0;
  const paletteMatchRatio = colorSamples > 0 ? Number((paletteMatchedSamples / colorSamples).toFixed(4)) : 1;

  return {
    width,
    height,
    hasTransparency: transparentCount > 0,
    opaqueCount,
    transparentCount,
    transparentRatio,
    borderSemiCount,
    haloFringeCount: fringeCount,
    haloFringeRatio,
    paletteMatchRatio,
    passed: opaqueCount > 100 && haloFringeRatio <= 0.15
  };
}

/**
 * Shelf-pack prepared RGBA items into a bounded <=2048x2048 RGBA sprite atlas + M9.1 metadata.
 */
export function packSpriteAtlas(items, { maxWidth = 2048, maxHeight = 2048, padding = 4, atlasAssetId = null } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError('packSpriteAtlas requires at least one RGBA item');
  }

  const sorted = [...items].sort((a, b) => b.height - a.height || b.width - a.width);
  const targetWidth = Math.min(maxWidth, Math.max(256, nextPow2(Math.max(...sorted.map(i => i.width + padding * 2), 1024))));

  let cursorX = padding;
  let cursorY = padding;
  let rowH = 0;
  const placements = [];

  for (const item of sorted) {
    if (item.width + padding * 2 > targetWidth || item.height + padding * 2 > maxHeight) {
      throw new AssetError('ATLAS_ITEM_TOO_LARGE', `Atlas item "${item.id}" (${item.width}x${item.height}) exceeds max atlas bounds ${targetWidth}x${maxHeight}`);
    }
    if (cursorX + item.width + padding > targetWidth) {
      cursorX = padding;
      cursorY += rowH + padding;
      rowH = 0;
    }
    if (cursorY + item.height + padding > maxHeight) {
      throw new AssetError('ATLAS_OVERFLOW', `Packed atlas exceeded maxHeight=${maxHeight} while placing "${item.id}"`);
    }
    placements.push({ item, x: cursorX, y: cursorY });
    cursorX += item.width + padding;
    rowH = Math.max(rowH, item.height);
  }

  const atlasHeight = Math.min(maxHeight, cursorY + rowH + padding);
  const atlasRgba = new Uint8ClampedArray(targetWidth * atlasHeight * 4);
  const frames = {};

  for (const { item, x, y } of placements) {
    for (let row = 0; row < item.height; row++) {
      const srcOff = row * item.width * 4;
      const dstOff = ((y + row) * targetWidth + x) * 4;
      atlasRgba.set(item.rgba.subarray(srcOff, srcOff + item.width * 4), dstOff);
    }
    frames[item.id] = {
      x,
      y,
      width: item.width,
      height: item.height,
      pivotX: item.pivot?.x ?? 0.5,
      pivotY: item.pivot?.y ?? 0.5,
      ...(item.expression ? { expression: item.expression } : {}),
      ...(item.pose ? { pose: item.pose } : {})
    };
  }

  const pngBuffer = encodePngRgba(targetWidth, atlasHeight, atlasRgba);
  return {
    width: targetWidth,
    height: atlasHeight,
    rgba: atlasRgba,
    pngBuffer,
    sha256: sha256BufferOrFile(pngBuffer),
    atlasMeta: {
      ...(atlasAssetId ? { atlasAssetId } : {}),
      imageWidth: targetWidth,
      imageHeight: atlasHeight,
      pivot: { x: 0.5, y: 0.5 },
      frames
    }
  };
}

function nextPow2(v) {
  let p = 1;
  while (p < v) p *= 2;
  return p;
}

/**
 * Alpha-over blend rotated/scaled RGBA part onto destination RGBA canvas cleanly for reconstruction & contact sheets.
 */
export function blitRgbaTransformed(dstRgba, dstW, dstH, src, { x = 0, y = 0, scale = 1, rotationDeg = 0, pivotX = 0.5, pivotY = 0.5 } = {}) {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const px = src.width * pivotX;
  const py = src.height * pivotY;
  const boundR = Math.ceil(Math.hypot(src.width, src.height) * scale) + 2;

  const minDx = Math.max(0, Math.floor(x - boundR));
  const maxDx = Math.min(dstW - 1, Math.ceil(x + boundR));
  const minDy = Math.max(0, Math.floor(y - boundR));
  const maxDy = Math.min(dstH - 1, Math.ceil(y + boundR));

  for (let dy = minDy; dy <= maxDy; dy++) {
    const ry = dy - y;
    for (let dx = minDx; dx <= maxDx; dx++) {
      const rx = dx - x;
      const sx = (rx * cos + ry * sin) / scale + px;
      const sy = (-rx * sin + ry * cos) / scale + py;
      if (sx < 0 || sx >= src.width - 1 || sy < 0 || sy >= src.height - 1) continue;

      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x0 + 1) * 4;
      const i01 = ((y0 + 1) * src.width + x0) * 4;
      const i11 = ((y0 + 1) * src.width + x0 + 1) * 4;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;

      const sa = (src.rgba[i00 + 3] * w00 + src.rgba[i10 + 3] * w10 + src.rgba[i01 + 3] * w01 + src.rgba[i11 + 3] * w11) / 255;
      if (sa <= 0.01) continue;

      const sr = (src.rgba[i00] * (src.rgba[i00 + 3] / 255) * w00 + src.rgba[i10] * (src.rgba[i10 + 3] / 255) * w10 + src.rgba[i01] * (src.rgba[i01 + 3] / 255) * w01 + src.rgba[i11] * (src.rgba[i11 + 3] / 255) * w11) / sa;
      const sg = (src.rgba[i00 + 1] * (src.rgba[i00 + 3] / 255) * w00 + src.rgba[i10 + 1] * (src.rgba[i10 + 3] / 255) * w10 + src.rgba[i01 + 1] * (src.rgba[i01 + 3] / 255) * w01 + src.rgba[i11 + 1] * (src.rgba[i11 + 3] / 255) * w11) / sa;
      const sb = (src.rgba[i00 + 2] * (src.rgba[i00 + 3] / 255) * w00 + src.rgba[i10 + 2] * (src.rgba[i10 + 3] / 255) * w10 + src.rgba[i01 + 2] * (src.rgba[i01 + 3] / 255) * w01 + src.rgba[i11 + 2] * (src.rgba[i11 + 3] / 255) * w11) / sa;

      const doff = (dy * dstW + dx) * 4;
      const da = dstRgba[doff + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA > 1e-4) {
        dstRgba[doff]     = Math.round((sr * sa + dstRgba[doff]     * da * (1 - sa)) / outA);
        dstRgba[doff + 1] = Math.round((sg * sa + dstRgba[doff + 1] * da * (1 - sa)) / outA);
        dstRgba[doff + 2] = Math.round((sb * sa + dstRgba[doff + 2] * da * (1 - sa)) / outA);
        dstRgba[doff + 3] = Math.round(outA * 255);
      }
    }
  }
}

/**
 * Resolve hierarchical parent-child joint attachments deterministically into flat canvas world coordinates.
 * Entries without `parent` keep their explicit `{ worldX, worldY }` or `{ x, y }` placement unchanged.
 */
export function resolveKinematicHierarchy(partEntries = [], rootOrigin = { x: 0, y: 0 }, { affinePropagation = false } = {}) {
  if (affinePropagation && partEntries.some(e => e?.id)) {
    const bones = partEntries.map((e, i) => ({
      id: e.id || `__idx_${i}`,
      parent: e.parent || null,
      x: (e.parent ? (e.offset?.x ?? 0) : (e.worldX ?? (rootOrigin.x + (e.offset?.x ?? 0)))),
      y: (e.parent ? (e.offset?.y ?? 0) : (e.worldY ?? (rootOrigin.y + (e.offset?.y ?? 0)))),
      rotationDeg: e.rotationDeg ?? 0,
      scaleX: e.scale ?? e.scaleX ?? 1,
      scaleY: e.scale ?? e.scaleY ?? 1
    }));
    const skel = new Skeleton2D({ skeletonId: 'KINEMATIC_TEMP', bones });
    const pose = skel.evaluatePose({});
    return partEntries.map((entry, idx) => {
      const id = entry.id || `__idx_${idx}`;
      const bIdx = skel.boneIndexMap.get(id);
      const wm = pose.worldMatrices[bIdx];
      return { ...entry, worldX: wm[4], worldY: wm[5], worldMatrix: [...wm] };
    });
  }
  const byId = new Map();
  for (const entry of partEntries) {
    if (entry?.id) byId.set(entry.id, entry);
  }
  const resolved = new Map();
  const visiting = new Set();

  const resolveOne = (entry, idx) => {
    const key = entry.id || `__idx_${idx}`;
    if (resolved.has(key)) return resolved.get(key);
    if (visiting.has(key)) {
      throw new ValidationError(`Cycle detected in kinematic part hierarchy at "${key}"`);
    }
    visiting.add(key);

    let worldX = entry.worldX ?? rootOrigin.x;
    let worldY = entry.worldY ?? rootOrigin.y;
    if (entry.parent) {
      const parentEntry = byId.get(entry.parent);
      if (!parentEntry) {
        throw new ValidationError(`Part "${key}" references unknown parent "${entry.parent}"`);
      }
      const pPos = resolveOne(parentEntry, -1);
      worldX = pPos.worldX + (entry.offset?.x ?? 0);
      worldY = pPos.worldY + (entry.offset?.y ?? 0);
    } else if (entry.worldX === undefined && entry.offset) {
      worldX = rootOrigin.x + (entry.offset.x ?? 0);
      worldY = rootOrigin.y + (entry.offset.y ?? 0);
    }

    visiting.delete(key);
    const out = { ...entry, worldX, worldY };
    resolved.set(key, out);
    return out;
  };

  return partEntries.map((entry, idx) => resolveOne(entry, idx));
}

/**
 * Reconstruct an assembled character PNG from separated prepared body parts + socket attachments.
 */
export function reconstructCharacterFromParts(partEntries, { width = 960, height = 1200, background = [24, 30, 44, 255], rootOrigin = { x: 0, y: 0 } } = {}) {
  const canvas = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = background[0];
    canvas[i + 1] = background[1];
    canvas[i + 2] = background[2];
    canvas[i + 3] = background[3];
  }

  const hierarchical = resolveKinematicHierarchy(partEntries, rootOrigin);
  const ordered = [...hierarchical].sort((a, b) => (a.zOrder ?? 0) - (b.zOrder ?? 0));
  for (const part of ordered) {
    if (!part.rgba) continue;
    blitRgbaTransformed(canvas, width, height, part.rgba, {
      x: part.worldX,
      y: part.worldY,
      scale: part.scale ?? 1,
      rotationDeg: part.rotationDeg ?? 0,
      pivotX: part.pivot?.x ?? 0.5,
      pivotY: part.pivot?.y ?? 0.5
    });
  }

  return { width, height, rgba: canvas, pngBuffer: encodePngRgba(width, height, canvas) };
}

/**
 * Build a clean grid contact sheet PNG from prepared RGBA entries for visual QC inspection.
 */
export function buildVisualContactSheet(tiles, { cols = 4, cellWidth = 320, cellHeight = 320, padding = 12, background = [16, 22, 34, 255], cellBg = [28, 36, 52, 255] } = {}) {
  const rows = Math.max(1, Math.ceil(tiles.length / cols));
  const width = cols * cellWidth + (cols + 1) * padding;
  const height = rows * cellHeight + (rows + 1) * padding;
  const rgba = new Uint8ClampedArray(width * height * 4);

  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = background[0]; rgba[i + 1] = background[1]; rgba[i + 2] = background[2]; rgba[i + 3] = background[3];
  }

  tiles.forEach((tile, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const ox = padding + col * (cellWidth + padding);
    const oy = padding + row * (cellHeight + padding);

    for (let y = oy; y < oy + cellHeight; y++) {
      for (let x = ox; x < ox + cellWidth; x++) {
        const o = (y * width + x) * 4;
        rgba[o] = cellBg[0]; rgba[o + 1] = cellBg[1]; rgba[o + 2] = cellBg[2]; rgba[o + 3] = cellBg[3];
      }
    }

    if (tile?.rgba) {
      const scale = Math.min((cellWidth - 16) / tile.rgba.width, (cellHeight - 16) / tile.rgba.height);
      blitRgbaTransformed(rgba, width, height, tile.rgba, {
        x: ox + cellWidth / 2,
        y: oy + cellHeight / 2,
        scale,
        pivotX: 0.5,
        pivotY: 0.5
      });
    }
  });

  return { width, height, rgba, pngBuffer: encodePngRgba(width, height, rgba) };
}
