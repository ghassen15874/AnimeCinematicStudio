import { ValidationError, AssetError } from '../core/errors.js';
import { deepFreeze } from '../core/freeze.js';
import { deterministicRandom } from '../timeline/timeline.js';
import { CANONICAL_VISEMES, evaluateVisemeAtFrame, normalizeViseme } from '../audio/viseme-core.js';
import { createMat2D, multiplyMat2D, transformPoint2D, decomposeMat2D } from '../rigging/skeleton-2d.js';

export const FACIAL_EXPRESSION_PRESETS = deepFreeze({
  neutral: {
    browLiftL: 0, browLiftR: 0, browTiltL: 0, browTiltR: 0,
    eyeOpenL: 1.0, eyeOpenR: 1.0, irisScale: 1.0,
    mouthScaleX: 1.0, mouthScaleY: 1.0,
    blushOpacity: 0, sweatOpacity: 0, shockOpacity: 0, veinOpacity: 0
  },
  happy: {
    browLiftL: -4, browLiftR: -4, browTiltL: -5, browTiltR: 5,
    eyeOpenL: 0.86, eyeOpenR: 0.86, irisScale: 1.04,
    mouthScaleX: 1.12, mouthScaleY: 1.08,
    blushOpacity: 0.35, sweatOpacity: 0, shockOpacity: 0, veinOpacity: 0
  },
  angry: {
    browLiftL: 6, browLiftR: 6, browTiltL: 16, browTiltR: -16,
    eyeOpenL: 0.78, eyeOpenR: 0.78, irisScale: 0.9,
    mouthScaleX: 1.05, mouthScaleY: 0.95,
    blushOpacity: 0, sweatOpacity: 0, shockOpacity: 0, veinOpacity: 0.85
  },
  sad: {
    browLiftL: -3, browLiftR: -3, browTiltL: -15, browTiltR: 15,
    eyeOpenL: 0.72, eyeOpenR: 0.72, irisScale: 1.08,
    mouthScaleX: 0.9, mouthScaleY: 0.88,
    blushOpacity: 0, sweatOpacity: 0.35, shockOpacity: 0, veinOpacity: 0
  },
  surprised: {
    browLiftL: -10, browLiftR: -10, browTiltL: -4, browTiltR: 4,
    eyeOpenL: 1.15, eyeOpenR: 1.15, irisScale: 0.82,
    mouthScaleX: 0.95, mouthScaleY: 1.25,
    blushOpacity: 0, sweatOpacity: 0, shockOpacity: 0.9, veinOpacity: 0
  },
  determined: {
    browLiftL: 4, browLiftR: 4, browTiltL: 11, browTiltR: -11,
    eyeOpenL: 0.84, eyeOpenR: 0.84, irisScale: 0.96,
    mouthScaleX: 1.0, mouthScaleY: 0.96,
    blushOpacity: 0, sweatOpacity: 0, shockOpacity: 0, veinOpacity: 0
  },
  shy: {
    browLiftL: -4, browLiftR: -4, browTiltL: -10, browTiltR: 10,
    eyeOpenL: 0.82, eyeOpenR: 0.82, irisScale: 1.05,
    mouthScaleX: 0.88, mouthScaleY: 0.9,
    blushOpacity: 0.9, sweatOpacity: 0.4, shockOpacity: 0, veinOpacity: 0
  },
  tired: {
    browLiftL: 2, browLiftR: 2, browTiltL: -6, browTiltR: 6,
    eyeOpenL: 0.56, eyeOpenR: 0.56, irisScale: 0.96,
    mouthScaleX: 0.95, mouthScaleY: 0.82,
    blushOpacity: 0, sweatOpacity: 0.5, shockOpacity: 0, veinOpacity: 0
  }
});

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function resolveExpressionState(spec, frameIndex, expressionOverride = null, fps = 24) {
  const presets = { ...FACIAL_EXPRESSION_PRESETS, ...(spec.expressions || {}) };
  const baseName = expressionOverride || spec.defaultExpression || 'neutral';
  const base = presets[baseName] || presets.neutral;

  const track = spec.expressionTrack;
  if (!Array.isArray(track) || track.length === 0) {
    return { expression: baseName, ...base };
  }

  // Evaluate integer-frame expression keyframes cleanly
  const kfs = [...track]
    .map(k => ({
      frame: Number.isInteger(k.frame) ? k.frame : Math.round((k.t ?? 0) * fps),
      expression: k.expression || 'neutral',
      weight: k.weight ?? 1,
      easing: k.easing || 'linear'
    }))
    .sort((a, b) => a.frame - b.frame);

  if (frameIndex <= kfs[0].frame || expressionOverride) {
    const k = expressionOverride ? { expression: baseName, weight: 1 } : kfs[0];
    const p = presets[k.expression] || presets.neutral;
    const w = clamp(k.weight ?? 1, 0, 1);
    const out = { expression: k.expression };
    for (const key of Object.keys(FACIAL_EXPRESSION_PRESETS.neutral)) {
      out[key] = lerp(FACIAL_EXPRESSION_PRESETS.neutral[key], p[key] ?? FACIAL_EXPRESSION_PRESETS.neutral[key], w);
    }
    return out;
  }

  if (frameIndex >= kfs[kfs.length - 1].frame) {
    const k = kfs[kfs.length - 1];
    const p = presets[k.expression] || presets.neutral;
    const w = clamp(k.weight ?? 1, 0, 1);
    const out = { expression: k.expression };
    for (const key of Object.keys(FACIAL_EXPRESSION_PRESETS.neutral)) {
      out[key] = lerp(FACIAL_EXPRESSION_PRESETS.neutral[key], p[key] ?? FACIAL_EXPRESSION_PRESETS.neutral[key], w);
    }
    return out;
  }

  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (frameIndex >= a.frame && frameIndex <= b.frame) {
      const span = Math.max(1, b.frame - a.frame);
      const rawT = (frameIndex - a.frame) / span;
      const t = a.easing === 'stepped' ? 0 : (a.easing === 'ease_in_out' ? rawT * rawT * (3 - 2 * rawT) : rawT);
      const pA = presets[a.expression] || presets.neutral;
      const pB = presets[b.expression] || presets.neutral;
      const out = { expression: t < 0.5 ? a.expression : b.expression };
      for (const key of Object.keys(FACIAL_EXPRESSION_PRESETS.neutral)) {
        const va = lerp(FACIAL_EXPRESSION_PRESETS.neutral[key], pA[key] ?? FACIAL_EXPRESSION_PRESETS.neutral[key], a.weight);
        const vb = lerp(FACIAL_EXPRESSION_PRESETS.neutral[key], pB[key] ?? FACIAL_EXPRESSION_PRESETS.neutral[key], b.weight);
        out[key] = lerp(va, vb, t);
      }
      return out;
    }
  }
  return { expression: baseName, ...base };
}

function evaluateAutoBlink(blinkCfg, frameIndex, blinkOverrides = []) {
  // Check explicit manual blink overrides first (win over automatic schedule)
  for (const ov of blinkOverrides || []) {
    const s = ov.startFrame ?? 0;
    const d = ov.durationFrames ?? 4;
    if (frameIndex >= s && frameIndex < s + d) {
      const local = frameIndex - s;
      const mid = Math.floor(d / 2);
      const minOpen = ov.eyeOpen ?? 0;
      if (d <= 2) return minOpen;
      const dist = Math.abs(local - mid) / Math.max(1, mid);
      return clamp(lerp(minOpen, 1.0, dist), 0, 1);
    }
  }

  if (!blinkCfg || blinkCfg.enabled === false) return 1.0;

  const nominalInterval = Math.max(12, blinkCfg.intervalFrames ?? 96);
  const dur = Math.max(2, blinkCfg.durationFrames ?? 4);
  const seed = blinkCfg.seed ?? 701;

  // Deterministic pseudo-randomized interval per blink cycle (no Math.random, stateless O(N_cycles))
  let cycleStart = 0;
  let cycleIdx = 0;
  while (cycleStart <= frameIndex + nominalInterval) {
    const jitter = Math.round((deterministicRandom(seed, cycleIdx) - 0.5) * nominalInterval * 0.35);
    const cycleLen = Math.max(dur + 8, nominalInterval + jitter);
    const blinkStart = cycleStart + Math.max(4, cycleLen - dur - 2);
    const blinkEnd = blinkStart + dur;

    if (frameIndex >= blinkStart && frameIndex < blinkEnd) {
      const local = frameIndex - blinkStart;
      // Smooth trapezoid: close -> hold closed frame(s) -> open
      const norm = local / Math.max(1, dur - 1);
      if (norm > 0.25 && norm < 0.75) return 0.0;
      if (norm <= 0.25) return lerp(1.0, 0.0, norm / 0.25);
      return lerp(0.0, 1.0, (norm - 0.75) / 0.25);
    }

    // Optional natural double-blink on deterministic cycles
    if (blinkCfg.doubleBlinkEvery && (cycleIdx % blinkCfg.doubleBlinkEvery) === (blinkCfg.doubleBlinkEvery - 1)) {
      const b2Start = blinkEnd + 3;
      const b2End = b2Start + Math.max(2, dur - 1);
      if (frameIndex >= b2Start && frameIndex < b2End) {
        return 0.0;
      }
    }

    cycleStart += cycleLen;
    if (cycleStart > frameIndex) break;
    cycleIdx += 1;
  }

  return 1.0;
}

function evaluateGaze(spec, frameIndex, gazeOverride = null, fps = 24) {
  if (gazeOverride && Number.isFinite(gazeOverride.x) && Number.isFinite(gazeOverride.y)) {
    return { x: clamp(gazeOverride.x, -1, 1), y: clamp(gazeOverride.y, -1, 1) };
  }
  const track = spec.gazeTrack;
  if (!Array.isArray(track) || track.length === 0) {
    return { x: clamp(spec.defaultGaze?.x ?? 0, -1, 1), y: clamp(spec.defaultGaze?.y ?? 0, -1, 1) };
  }
  const kfs = [...track]
    .map(k => ({
      frame: Number.isInteger(k.frame) ? k.frame : Math.round((k.t ?? 0) * fps),
      x: clamp(k.x ?? 0, -1, 1),
      y: clamp(k.y ?? 0, -1, 1),
      easing: k.easing || 'linear'
    }))
    .sort((a, b) => a.frame - b.frame);

  if (frameIndex <= kfs[0].frame) return { x: kfs[0].x, y: kfs[0].y };
  if (frameIndex >= kfs[kfs.length - 1].frame) return { x: kfs[kfs.length - 1].x, y: kfs[kfs.length - 1].y };

  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (frameIndex >= a.frame && frameIndex <= b.frame) {
      const span = Math.max(1, b.frame - a.frame);
      const rawT = (frameIndex - a.frame) / span;
      const t = a.easing === 'stepped' ? 0 : (a.easing === 'ease_in_out' ? rawT * rawT * (3 - 2 * rawT) : rawT);
      return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
    }
  }
  return { x: 0, y: 0 };
}

/**
 * Character-agnostic 2D Facial Acting Rig supporting sclera-clipped iris gaze, upper/lower eyelids,
 * deterministic auto-blink with overrides, independent brow presets, canonical 9-viseme lip-sync,
 * and anime emotion FX overlays (blush, sweat, shock lines, anger vein).
 */
export class FacialRig2D {
  constructor(spec) {
    if (!spec || typeof spec !== 'object' || !spec.facialRigId) {
      throw new ValidationError('FacialRig2D requires a valid spec object with facialRigId');
    }
    this.spec = structuredClone(spec);
    this.facialRigId = spec.facialRigId;
    this.characterId = spec.characterId || null;
    this.headBoneId = spec.headBoneId || 'head';
    this.headSocketId = spec.headSocketId || null;
    this.zIndexBase = spec.zIndexBase ?? 50;
    this.fps = spec.fps ?? 24;
  }

  collectAssetDependencies() {
    const deps = [];
    const seen = new Set();
    const push = (assetId, src, group) => {
      const key = assetId || src;
      if (!key || seen.has(key)) return;
      seen.add(key);
      deps.push({ assetKey: key, assetId: assetId || null, src: src || null, pinned: true, cacheGroup: group });
    };

    for (const side of ['left', 'right']) {
      const eye = this.spec.eyes?.[side];
      if (eye) {
        push(eye.scleraAssetId, eye.scleraSrc, 'facial_eye');
        push(eye.irisAssetId, eye.irisSrc, 'facial_eye');
        push(eye.catchlightAssetId, eye.catchlightSrc, 'facial_eye');
        push(eye.eyelidUpperAssetId, eye.eyelidUpperSrc, 'facial_eye');
        push(eye.eyelidLowerAssetId, eye.eyelidLowerSrc, 'facial_eye');
      }
      const brow = this.spec.brows?.[side];
      if (brow) push(brow.assetId, brow.src, 'facial_brow');
    }

    const visemes = this.spec.mouth?.visemes || {};
    for (const vKey of CANONICAL_VISEMES) {
      const v = visemes[vKey];
      if (v && typeof v === 'object') push(v.assetId, v.src || v.filePath, 'facial_mouth');
      else if (typeof v === 'string') push(null, v, 'facial_mouth');
    }

    for (const ov of Object.values(this.spec.overlays || {})) {
      if (ov && typeof ov === 'object') push(ov.assetId, ov.src || ov.filePath, 'facial_overlay');
    }
    return deps;
  }

  evaluateAtFrame(frameIndex, options = {}) {
    const safeFrame = Number.isInteger(frameIndex) && frameIndex >= 0 ? frameIndex : 0;
    const headMatrix = options.headWorldMatrix || createMat2D(options.headOffsetX ?? 0, options.headOffsetY ?? 0, 0, 1, 1);

    const exprState = resolveExpressionState(this.spec, safeFrame, options.expression || null, this.fps);
    const blinkOpen = evaluateAutoBlink(
      this.spec.blink,
      safeFrame,
      options.blinkOverrides ?? this.spec.blinkOverrides
    );
    const gaze = evaluateGaze(this.spec, safeFrame, options.gaze || null, this.fps);

    const eyeOpenL = clamp(exprState.eyeOpenL * blinkOpen * (options.eyeOpenL ?? 1), 0, 1.25);
    const eyeOpenR = clamp(exprState.eyeOpenR * blinkOpen * (options.eyeOpenR ?? 1), 0, 1.25);

    // Viseme resolution: explicit frame override > passed visemeTrack > rig embedded visemeTrack
    const activeTrack = options.visemeTrack || this.spec.visemeTrack || null;
    const visemeEval = options.viseme
      ? { frameIndex: safeFrame, viseme: normalizeViseme(options.viseme), locked: true, phoneme: null, word: null }
      : (activeTrack
        ? evaluateVisemeAtFrame(activeTrack, safeFrame)
        : { frameIndex: safeFrame, viseme: this.spec.mouth?.defaultViseme || 'X', locked: false, phoneme: null, word: null });

    const eyesOut = {};
    for (const [side, eyeOpen] of [['left', eyeOpenL], ['right', eyeOpenR]]) {
      const cfg = this.spec.eyes?.[side];
      if (!cfg) continue;
      const maxGX = cfg.maxGazeX ?? 10;
      const maxGY = cfg.maxGazeY ?? 6;
      const sw = cfg.scleraWidth ?? 48;
      const sh = cfg.scleraHeight ?? 28;
      const iw = cfg.irisWidth ?? 24;
      const ih = cfg.irisHeight ?? 24;
      const eyeMat = multiplyMat2D(headMatrix, createMat2D(cfg.offsetX ?? 0, cfg.offsetY ?? 0, 0, 1, 1));
      const irisLocalX = clamp(gaze.x * maxGX, -(sw * 0.5), sw * 0.5);
      const irisLocalY = clamp(gaze.y * maxGY, -(sh * 0.5), sh * 0.5);
      const irisMat = multiplyMat2D(eyeMat, createMat2D(irisLocalX, irisLocalY, 0, exprState.irisScale, exprState.irisScale));

      eyesOut[side] = {
        side,
        eyeOpen,
        blinkActive: blinkOpen < 0.99,
        scleraWidth: sw,
        scleraHeight: sh,
        scleraColor: cfg.scleraColor || '#f9fbff',
        scleraAssetId: cfg.scleraAssetId || null,
        scleraSrc: cfg.scleraSrc || null,
        irisWidth: iw,
        irisHeight: ih,
        irisColor: cfg.irisColor || '#1e6496',
        irisAssetId: cfg.irisAssetId || null,
        irisSrc: cfg.irisSrc || null,
        catchlightAssetId: cfg.catchlightAssetId || null,
        catchlightSrc: cfg.catchlightSrc || null,
        catchlightOffsetX: cfg.catchlightOffsetX ?? -iw * 0.18,
        catchlightOffsetY: cfg.catchlightOffsetY ?? -ih * 0.22,
        catchlightRadius: cfg.catchlightRadius ?? Math.max(2, iw * 0.16),
        eyelidColor: cfg.eyelidColor || '#f3d5be',
        eyelidInkColor: cfg.eyelidInkColor || '#262133',
        eyelidUpperAssetId: cfg.eyelidUpperAssetId || null,
        eyelidUpperSrc: cfg.eyelidUpperSrc || null,
        eyelidLowerAssetId: cfg.eyelidLowerAssetId || null,
        eyelidLowerSrc: cfg.eyelidLowerSrc || null,
        gazeOffsetX: irisLocalX,
        gazeOffsetY: irisLocalY,
        irisScale: exprState.irisScale,
        worldMatrix: [...eyeMat],
        irisWorldMatrix: [...irisMat],
        worldCenter: transformPoint2D(eyeMat, 0, 0)
      };
    }

    const browsOut = {};
    for (const [side, lift, tilt] of [
      ['left', exprState.browLiftL, exprState.browTiltL],
      ['right', exprState.browLiftR, exprState.browTiltR]
    ]) {
      const cfg = this.spec.brows?.[side];
      if (!cfg) continue;
      const mat = multiplyMat2D(
        headMatrix,
        createMat2D(cfg.offsetX ?? 0, (cfg.offsetY ?? 0) + lift, (cfg.rotationDeg ?? 0) + tilt, 1, 1)
      );
      browsOut[side] = {
        side,
        assetId: cfg.assetId || null,
        src: cfg.src || null,
        color: cfg.color || '#222638',
        width: cfg.width ?? 44,
        height: cfg.height ?? 10,
        liftPx: lift,
        tiltDeg: tilt,
        worldMatrix: [...mat]
      };
    }

    const mouthCfg = this.spec.mouth || {};
    const vSpec = mouthCfg.visemes?.[visemeEval.viseme] || null;
    const mouthAssetId = (vSpec && typeof vSpec === 'object') ? (vSpec.assetId || null) : null;
    const mouthSrc = typeof vSpec === 'string' ? vSpec : (vSpec?.src || vSpec?.filePath || null);
    const mouthMat = multiplyMat2D(
      headMatrix,
      createMat2D(mouthCfg.offsetX ?? 0, mouthCfg.offsetY ?? 0, 0, exprState.mouthScaleX, exprState.mouthScaleY)
    );

    const overlaysOut = [];
    const ovCfg = this.spec.overlays || {};
    const ovMap = [
      ['blush', exprState.blushOpacity],
      ['sweat', exprState.sweatOpacity],
      ['shock_lines', exprState.shockOpacity],
      ['vein', exprState.veinOpacity]
    ];
    for (const [key, op] of ovMap) {
      const c = ovCfg[key];
      const finalOp = clamp(op * (options.overlayMultipliers?.[key] ?? 1), 0, 1);
      if (finalOp <= 0.01) continue;
      const oMat = multiplyMat2D(headMatrix, createMat2D(c?.offsetX ?? 0, c?.offsetY ?? 0, c?.rotationDeg ?? 0, 1, 1));
      overlaysOut.push({
        key,
        opacity: finalOp,
        assetId: c?.assetId || null,
        src: c?.src || null,
        width: c?.width ?? 42,
        height: c?.height ?? 20,
        color: c?.color || (key === 'blush' ? '#f27c8e' : key === 'sweat' ? '#8ad3ff' : '#d9384a'),
        worldMatrix: [...oMat]
      });
    }

    return deepFreeze({
      facialRigId: this.facialRigId,
      frameIndex: safeFrame,
      expression: exprState.expression,
      gaze,
      blinkOpen,
      eyeOpenL,
      eyeOpenR,
      activeViseme: visemeEval.viseme,
      visemeLocked: Boolean(visemeEval.locked),
      visemeWord: visemeEval.word ?? null,
      zIndexBase: this.zIndexBase,
      eyes: eyesOut,
      brows: browsOut,
      mouth: {
        viseme: visemeEval.viseme,
        locked: Boolean(visemeEval.locked),
        assetId: mouthAssetId,
        src: mouthSrc,
        width: mouthCfg.width ?? 44,
        height: mouthCfg.height ?? 26,
        scaleX: exprState.mouthScaleX,
        scaleY: exprState.mouthScaleY,
        worldMatrix: [...mouthMat],
        worldCenter: transformPoint2D(mouthMat, 0, 0)
      },
      overlays: overlaysOut
    });
  }
}

export function compileFacialRig2D(spec) {
  return spec instanceof FacialRig2D ? spec : new FacialRig2D(spec);
}

function lookupOptionalImg(assetId, src, assetMap) {
  if (!assetMap) return null;
  if (assetId && assetMap.has(assetId)) return assetMap.get(assetId);
  if (src && assetMap.has(src)) return assetMap.get(src);
  return null;
}

/**
 * Pure CPU RGBA rasterizer for evaluated FacialRig2D (used for deterministic Node/headless QC and unit proof).
 */
export function renderFacialRigRgba(facialEval, rgbaAssetMap, width, height) {
  const out = new Uint8ClampedArray(width * height * 4);
  renderFacialRigIntoRgbaBuffer(facialEval, rgbaAssetMap, out, width, height);
  return { width, height, rgba: out };
}

function parseHexRgba(hex, alpha = 255) {
  const clean = String(hex || '#000000').replace('#', '');
  const r = parseInt(clean.slice(0, 2) || '00', 16);
  const g = parseInt(clean.slice(2, 4) || '00', 16);
  const b = parseInt(clean.slice(4, 6) || '00', 16);
  return [r, g, b, alpha];
}

function blendPixel(out, width, height, x, y, r, g, b, a01) {
  if (x < 0 || y < 0 || x >= width || y >= height || a01 <= 0.004) return;
  const off = (y * width + x) * 4;
  const da = out[off + 3] / 255;
  const outA = a01 + da * (1 - a01);
  if (outA <= 1e-4) return;
  out[off] = Math.round((r * a01 + out[off] * da * (1 - a01)) / outA);
  out[off + 1] = Math.round((g * a01 + out[off + 1] * da * (1 - a01)) / outA);
  out[off + 2] = Math.round((b * a01 + out[off + 2] * da * (1 - a01)) / outA);
  out[off + 3] = Math.round(outA * 255);
}

function blitTransformedSprite(out, width, height, m, img, drawW, drawH, opacity = 1) {
  if (!img || !img.rgba) return;
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-8) return;
  const invDet = 1 / det;
  const hx = drawW * 0.5;
  const hy = drawH * 0.5;
  const corners = [
    transformPoint2D(m, -hx, -hy),
    transformPoint2D(m, hx, -hy),
    transformPoint2D(m, hx, hy),
    transformPoint2D(m, -hx, hy)
  ];
  const minX = Math.max(0, Math.floor(Math.min(...corners.map(c => c.x)) - 1));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(...corners.map(c => c.x)) + 1));
  const minY = Math.max(0, Math.floor(Math.min(...corners.map(c => c.y)) - 1));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(...corners.map(c => c.y)) + 1));

  for (let py = minY; py <= maxY; py++) {
    const wy = py - m[5];
    for (let px = minX; px <= maxX; px++) {
      const wx = px - m[4];
      const lx = (m[3] * wx - m[2] * wy) * invDet + hx;
      const ly = (-m[1] * wx + m[0] * wy) * invDet + hy;
      if (lx < 0 || lx >= drawW || ly < 0 || ly >= drawH) continue;
      const sx = clamp(Math.floor((lx / drawW) * img.width), 0, img.width - 1);
      const sy = clamp(Math.floor((ly / drawH) * img.height), 0, img.height - 1);
      const off = (sy * img.width + sx) * 4;
      const sa = (img.rgba[off + 3] / 255) * opacity;
      blendPixel(out, width, height, px, py, img.rgba[off], img.rgba[off + 1], img.rgba[off + 2], sa);
    }
  }
}

export function renderFacialRigIntoRgbaBuffer(facialEval, rgbaAssetMap, out, width, height, offsetX = 0, offsetY = 0) {
  const shiftMat = (m) => [m[0], m[1], m[2], m[3], m[4] + offsetX, m[5] + offsetY];

  // 1. Overlays underneath line art (e.g. blush)
  for (const ov of facialEval.overlays || []) {
    const m = shiftMat(ov.worldMatrix);
    const img = lookupOptionalImg(ov.assetId, ov.src, rgbaAssetMap);
    if (img) {
      blitTransformedSprite(out, width, height, m, img, ov.width, ov.height, ov.opacity);
    } else {
      const [r, g, b] = parseHexRgba(ov.color);
      const rx = ov.width * 0.5;
      const ry = ov.height * 0.5;
      const det = m[0] * m[3] - m[1] * m[2];
      if (Math.abs(det) < 1e-8) continue;
      const invDet = 1 / det;
      const minX = clamp(Math.floor(m[4] - rx - 4), 0, width - 1);
      const maxX = clamp(Math.ceil(m[4] + rx + 4), 0, width - 1);
      const minY = clamp(Math.floor(m[5] - ry - 4), 0, height - 1);
      const maxY = clamp(Math.ceil(m[5] + ry + 4), 0, height - 1);
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const lx = (m[3] * (px - m[4]) - m[2] * (py - m[5])) * invDet;
          const ly = (-m[1] * (px - m[4]) + m[0] * (py - m[5])) * invDet;
          const d2 = (lx / rx) ** 2 + (ly / ry) ** 2;
          if (d2 <= 1) blendPixel(out, width, height, px, py, r, g, b, ov.opacity * (1 - d2 * 0.5));
        }
      }
    }
  }

  // 2. Sclera-clipped eyes (iris strictly bounded inside sclera!)
  for (const eye of Object.values(facialEval.eyes || {})) {
    const m = shiftMat(eye.worldMatrix);
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-8) continue;
    const invDet = 1 / det;
    const rx = eye.scleraWidth * 0.5;
    const ry = Math.max(1.5, eye.scleraHeight * 0.5 * clamp(eye.eyeOpen, 0.04, 1.2));
    const [sr, sg, sb] = parseHexRgba(eye.scleraColor);
    const [ir, ig, ib] = parseHexRgba(eye.irisColor);
    const [er, eg, eb] = parseHexRgba(eye.eyelidInkColor);

    const irisImg = lookupOptionalImg(eye.irisAssetId, eye.irisSrc, rgbaAssetMap);
    const minX = clamp(Math.floor(m[4] - rx - 6), 0, width - 1);
    const maxX = clamp(Math.ceil(m[4] + rx + 6), 0, width - 1);
    const minY = clamp(Math.floor(m[5] - eye.scleraHeight * 0.65 - 6), 0, height - 1);
    const maxY = clamp(Math.ceil(m[5] + eye.scleraHeight * 0.65 + 6), 0, height - 1);

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const lx = (m[3] * (px - m[4]) - m[2] * (py - m[5])) * invDet;
        const ly = (-m[1] * (px - m[4]) + m[0] * (py - m[5])) * invDet;
        const scleraNorm = (lx / rx) ** 2 + (ly / ry) ** 2;
        if (scleraNorm <= 1.0) {
          // Inside sclera clip mask
          if (eye.eyeOpen < 0.08) {
            blendPixel(out, width, height, px, py, er, eg, eb, 1.0);
          } else {
            blendPixel(out, width, height, px, py, sr, sg, sb, 1.0);
            const ix = lx - eye.gazeOffsetX;
            const iy = ly - eye.gazeOffsetY;
            if (irisImg && Math.abs(ix) <= eye.irisWidth * 0.5 && Math.abs(iy) <= eye.irisHeight * 0.5) {
              const su = clamp(Math.floor(((ix + eye.irisWidth * 0.5) / eye.irisWidth) * irisImg.width), 0, irisImg.width - 1);
              const sv = clamp(Math.floor(((iy + eye.irisHeight * 0.5) / eye.irisHeight) * irisImg.height), 0, irisImg.height - 1);
              const off = (sv * irisImg.width + su) * 4;
              blendPixel(out, width, height, px, py, irisImg.rgba[off], irisImg.rgba[off + 1], irisImg.rgba[off + 2], irisImg.rgba[off + 3] / 255);
            } else {
              const irNorm = (ix / (eye.irisWidth * 0.5)) ** 2 + (iy / (eye.irisHeight * 0.5)) ** 2;
              if (irNorm <= 1.0) {
                blendPixel(out, width, height, px, py, ir, ig, ib, 1.0);
                // Catchlight clipped safely inside eye opening too
                const clx = ix - eye.catchlightOffsetX;
                const cly = iy - eye.catchlightOffsetY;
                if (clx * clx + cly * cly <= eye.catchlightRadius * eye.catchlightRadius) {
                  blendPixel(out, width, height, px, py, 255, 255, 255, 0.95);
                }
              }
            }
          }
        } else if (scleraNorm <= 1.18 && ly <= 0) {
          // Crisp upper eyelash ink stroke
          blendPixel(out, width, height, px, py, er, eg, eb, 1.0);
        }
      }
    }
  }

  // 3. Brows
  for (const brow of Object.values(facialEval.brows || {})) {
    const m = shiftMat(brow.worldMatrix);
    const img = lookupOptionalImg(brow.assetId, brow.src, rgbaAssetMap);
    if (img) {
      blitTransformedSprite(out, width, height, m, img, brow.width, brow.height, 1.0);
    } else {
      const [br, bg, bb] = parseHexRgba(brow.color);
      const det = m[0] * m[3] - m[1] * m[2];
      if (Math.abs(det) < 1e-8) continue;
      const invDet = 1 / det;
      const hx = brow.width * 0.5;
      const hy = brow.height * 0.5;
      const minX = clamp(Math.floor(m[4] - brow.width - 4), 0, width - 1);
      const maxX = clamp(Math.ceil(m[4] + brow.width + 4), 0, width - 1);
      const minY = clamp(Math.floor(m[5] - brow.width - 4), 0, height - 1);
      const maxY = clamp(Math.ceil(m[5] + brow.width + 4), 0, height - 1);
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const lx = (m[3] * (px - m[4]) - m[2] * (py - m[5])) * invDet;
          const ly = (-m[1] * (px - m[4]) + m[0] * (py - m[5])) * invDet;
          if (Math.abs(lx) <= hx && Math.abs(ly) <= hy) {
            blendPixel(out, width, height, px, py, br, bg, bb, 1.0);
          }
        }
      }
    }
  }

  // 4. Mouth viseme
  if (facialEval.mouth) {
    const mSpec = facialEval.mouth;
    const m = shiftMat(mSpec.worldMatrix);
    const img = lookupOptionalImg(mSpec.assetId, mSpec.src, rgbaAssetMap);
    if (img) {
      blitTransformedSprite(out, width, height, m, img, mSpec.width, mSpec.height, 1.0);
    } else {
      const shapeMap = {
        X: [0.35, 0.08], M: [0.42, 0.09], A: [0.65, 0.82], I: [0.85, 0.42],
        U: [0.34, 0.48], E: [0.72, 0.56], O: [0.52, 0.72], FV: [0.62, 0.25], TH_L: [0.68, 0.45]
      };
      const [sxRatio, syRatio] = shapeMap[mSpec.viseme] || shapeMap.X;
      const rx = mSpec.width * 0.5 * sxRatio;
      const ry = Math.max(1.2, mSpec.height * 0.5 * syRatio);
      const det = m[0] * m[3] - m[1] * m[2];
      if (Math.abs(det) >= 1e-8) {
        const invDet = 1 / det;
        const minX = clamp(Math.floor(m[4] - mSpec.width), 0, width - 1);
        const maxX = clamp(Math.ceil(m[4] + mSpec.width), 0, width - 1);
        const minY = clamp(Math.floor(m[5] - mSpec.height), 0, height - 1);
        const maxY = clamp(Math.ceil(m[5] + mSpec.height), 0, height - 1);
        for (let py = minY; py <= maxY; py++) {
          for (let px = minX; px <= maxX; px++) {
            const lx = (m[3] * (px - m[4]) - m[2] * (py - m[5])) * invDet;
            const ly = (-m[1] * (px - m[4]) + m[0] * (py - m[5])) * invDet;
            const d2 = (lx / rx) ** 2 + (ly / ry) ** 2;
            if (d2 <= 1) {
              // Mouth interior vs lip outline
              if (d2 > 0.72 || syRatio <= 0.12) blendPixel(out, width, height, px, py, 38, 22, 32, 1.0);
              else if (ly < -ry * 0.25 && ['A', 'E', 'I', 'TH_L', 'FV'].includes(mSpec.viseme)) {
                blendPixel(out, width, height, px, py, 248, 248, 252, 1.0); // upper teeth highlight
              } else if (ly > ry * 0.35 && mSpec.viseme === 'TH_L') {
                blendPixel(out, width, height, px, py, 214, 112, 128, 1.0); // tongue hint
              } else {
                blendPixel(out, width, height, px, py, 142, 48, 66, 1.0); // mouth cavity
              }
            }
          }
        }
      }
    }
  }
}

/**
 * Browser HTML5 Canvas2D renderer for FacialRig2D with real sclera `ctx.clip()` masking.
 */
export function renderFacialRigToCanvas2D(ctx, facialEval, imageMap = new Map()) {
  if (!facialEval) return;
  const resolveCanvasImg = (assetId, src) => {
    const img = (assetId && imageMap.get(assetId)) || (src && imageMap.get(src));
    if (!img) return null;
    const iw = img.naturalWidth ?? img.width ?? 0;
    const ih = img.naturalHeight ?? img.height ?? 0;
    if (iw <= 0 || ih <= 0) {
      throw new AssetError('ASSET_NOT_DECODED', `Facial rig texture "${assetId || src}" is undecoded (0x0)`);
    }
    return { img, iw, ih };
  };

  // 1. Overlays (blush, sweat, vein, shock lines)
  for (const ov of facialEval.overlays || []) {
    ctx.save();
    ctx.globalAlpha = ov.opacity;
    const m = ov.worldMatrix;
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    const resolved = resolveCanvasImg(ov.assetId, ov.src);
    if (resolved) {
      ctx.drawImage(resolved.img, -ov.width * 0.5, -ov.height * 0.5, ov.width, ov.height);
    } else {
      ctx.fillStyle = ov.color;
      ctx.beginPath();
      ctx.ellipse(0, 0, ov.width * 0.5, ov.height * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 2. Sclera-clipped eyes + iris + catchlight + eyelid
  for (const eye of Object.values(facialEval.eyes || {})) {
    ctx.save();
    const m = eye.worldMatrix;
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);

    const rx = eye.scleraWidth * 0.5;
    const ry = Math.max(1.5, eye.scleraHeight * 0.5 * clamp(eye.eyeOpen, 0.04, 1.2));

    // Clip region strictly matching eye aperture (sclera mask)
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.clip();

    if (eye.eyeOpen < 0.08) {
      ctx.fillStyle = eye.eyelidInkColor;
      ctx.fillRect(-rx - 2, -ry - 2, rx * 2 + 4, ry * 2 + 4);
    } else {
      const sclImg = resolveCanvasImg(eye.scleraAssetId, eye.scleraSrc);
      if (sclImg) {
        ctx.drawImage(sclImg.img, -rx, -eye.scleraHeight * 0.5, eye.scleraWidth, eye.scleraHeight);
      } else {
        ctx.fillStyle = eye.scleraColor;
        ctx.fillRect(-rx - 2, -ry - 2, rx * 2 + 4, ry * 2 + 4);
      }

      // Draw iris inside sclera clip mask at gaze offset
      ctx.save();
      ctx.translate(eye.gazeOffsetX, eye.gazeOffsetY);
      ctx.scale(eye.irisScale ?? 1, eye.irisScale ?? 1);
      const irisImg = resolveCanvasImg(eye.irisAssetId, eye.irisSrc);
      if (irisImg) {
        ctx.drawImage(irisImg.img, -eye.irisWidth * 0.5, -eye.irisHeight * 0.5, eye.irisWidth, eye.irisHeight);
      } else {
        ctx.fillStyle = eye.irisColor;
        ctx.beginPath();
        ctx.ellipse(0, 0, eye.irisWidth * 0.5, eye.irisHeight * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#111524';
        ctx.beginPath();
        ctx.ellipse(0, 0, eye.irisWidth * 0.22, eye.irisHeight * 0.22, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      const clImg = resolveCanvasImg(eye.catchlightAssetId, eye.catchlightSrc);
      if (clImg) {
        ctx.drawImage(clImg.img, eye.catchlightOffsetX - eye.catchlightRadius, eye.catchlightOffsetY - eye.catchlightRadius, eye.catchlightRadius * 2, eye.catchlightRadius * 2);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        ctx.beginPath();
        ctx.arc(eye.catchlightOffsetX, eye.catchlightOffsetY, eye.catchlightRadius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore(); // End sclera clip

    // Crisp upper eyelid ink curve outside clip
    ctx.strokeStyle = eye.eyelidInkColor;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, Math.PI, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  }

  // 3. Brows
  for (const brow of Object.values(facialEval.brows || {})) {
    ctx.save();
    const m = brow.worldMatrix;
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    const browImg = resolveCanvasImg(brow.assetId, brow.src);
    if (browImg) {
      ctx.drawImage(browImg.img, -brow.width * 0.5, -brow.height * 0.5, brow.width, brow.height);
    } else {
      ctx.fillStyle = brow.color;
      ctx.beginPath();
      ctx.roundRect(-brow.width * 0.5, -brow.height * 0.5, brow.width, brow.height, 4);
      ctx.fill();
    }
    ctx.restore();
  }

  // 4. Mouth viseme
  if (facialEval.mouth) {
    const mSpec = facialEval.mouth;
    ctx.save();
    const m = mSpec.worldMatrix;
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
    const mImg = resolveCanvasImg(mSpec.assetId, mSpec.src);
    if (mImg) {
      ctx.drawImage(mImg.img, -mSpec.width * 0.5, -mSpec.height * 0.5, mSpec.width, mSpec.height);
    } else {
      const shapeMap = {
        X: [0.35, 0.08], M: [0.42, 0.09], A: [0.65, 0.82], I: [0.85, 0.42],
        U: [0.34, 0.48], E: [0.72, 0.56], O: [0.52, 0.72], FV: [0.62, 0.25], TH_L: [0.68, 0.45]
      };
      const [sxRatio, syRatio] = shapeMap[mSpec.viseme] || shapeMap.X;
      const rx = mSpec.width * 0.5 * sxRatio;
      const ry = Math.max(1.2, mSpec.height * 0.5 * syRatio);
      ctx.fillStyle = syRatio <= 0.12 ? '#261620' : '#8e3042';
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      if (syRatio > 0.12) {
        ctx.save();
        ctx.clip();
        if (['A', 'E', 'I', 'TH_L', 'FV'].includes(mSpec.viseme)) {
          ctx.fillStyle = '#f8f8fc';
          ctx.fillRect(-rx, -ry, rx * 2, ry * 0.45);
        }
        if (mSpec.viseme === 'TH_L') {
          ctx.fillStyle = '#d67080';
          ctx.beginPath();
          ctx.ellipse(0, ry * 0.65, rx * 0.65, ry * 0.45, 0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
        ctx.strokeStyle = '#261620';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
