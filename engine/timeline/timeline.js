import { ValidationError } from '../core/errors.js';
import { deepFreeze } from '../core/freeze.js';

/**
 * Deterministic timeline utilities for frame-accurate 24fps animation evaluation.
 */

export const EXPOSURE_CADENCES = Object.freeze({
  ON_1S: 1,
  ON_2S: 2,
  ON_3S: 3
});

export const SUPPORTED_FRAME_RATES = Object.freeze([24, 30, 60]);

export const EASINGS = {
  linear: u => u,
  ease_in_out: u => u * u * (3 - 2 * u),
  ease_in: u => u * u * u,
  ease_out: u => 1 - Math.pow(1 - u, 3),
  snap: u => (u < 0.35 ? 0 : Math.pow((u - 0.35) / 0.65, 0.55)),
  stepped: u => (u >= 1 ? 1 : 0),
  hold: u => (u >= 1 ? 1 : 0)
};

export function quantizeFrameCadence(frameIndex, cadence = 1) {
  if (!Number.isInteger(frameIndex) || frameIndex < 0) {
    throw new ValidationError(`Invalid frameIndex ${frameIndex} for cadence quantization`);
  }
  if (![1, 2, 3].includes(cadence)) {
    throw new ValidationError(`Invalid exposure cadence ${cadence} — expected 1, 2, or 3`);
  }
  return cadence === 1 ? frameIndex : Math.floor(frameIndex / cadence) * cadence;
}

export function evaluateFrameTime(frameIndex, fps = 24, cadence = 1) {
  if (!SUPPORTED_FRAME_RATES.includes(fps)) {
    throw new ValidationError(`Unsupported frameRate ${fps}`);
  }
  const effectiveFrameIndex = quantizeFrameCadence(frameIndex, cadence);
  return {
    frameIndex,
    effectiveFrameIndex,
    fps,
    cadence,
    timeSec: effectiveFrameIndex / fps,
    exactTimeSec: frameIndex / fps
  };
}

export function validateCubicBezierControlPoints(ctrl) {
  if (!Array.isArray(ctrl) || ctrl.length !== 4 || !ctrl.every(v => typeof v === 'number' && Number.isFinite(v))) {
    throw new ValidationError('cubicBezier requires 4 finite numbers [x1, y1, x2, y2]');
  }
  const [x1, , x2] = ctrl;
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    throw new ValidationError(`cubicBezier x1 (${x1}) and x2 (${x2}) must be in [0, 1]`);
  }
  return ctrl;
}

function sampleCubicBezier1D(p1, p2, s) {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return ((a * s + b) * s + c) * s;
}

function sampleCubicBezierDerivative(p1, p2, s) {
  const c = 3 * p1;
  const b = 3 * (p2 - p1) - c;
  const a = 1 - c - b;
  return (3 * a * s + 2 * b) * s + c;
}

/**
 * Deterministic cubic-bezier easing solver (Newton-Raphson + monotonic bisection fallback).
 */
export function solveCubicBezierY(x1, y1, x2, y2, u) {
  validateCubicBezierControlPoints([x1, y1, x2, y2]);
  if (typeof u !== 'number' || !Number.isFinite(u)) {
    throw new ValidationError(`Invalid cubicBezier progress u=${u}`);
  }
  if (u <= 0) return 0;
  if (u >= 1) return 1;

  let lo = 0;
  let hi = 1;
  let s = u;
  for (let i = 0; i < 8; i++) {
    const err = sampleCubicBezier1D(x1, x2, s) - u;
    if (Math.abs(err) <= 1e-7) return sampleCubicBezier1D(y1, y2, s);
    if (err < 0) lo = Math.max(lo, s);
    else hi = Math.min(hi, s);
    const slope = sampleCubicBezierDerivative(x1, x2, s);
    if (Math.abs(slope) < 1e-6) break;
    const next = s - err / slope;
    s = next > lo && next < hi ? next : 0.5 * (lo + hi);
  }
  for (let i = 0; i < 16; i++) {
    s = 0.5 * (lo + hi);
    const err = sampleCubicBezier1D(x1, x2, s) - u;
    if (Math.abs(err) <= 1e-7) break;
    if (err < 0) lo = s;
    else hi = s;
  }
  return sampleCubicBezier1D(y1, y2, s);
}

export function frameToTime(frameIndex, fps = 24) {
  if (!Number.isInteger(frameIndex) || frameIndex < 0) {
    throw new ValidationError(`Invalid frameIndex ${frameIndex}`);
  }
  if (!SUPPORTED_FRAME_RATES.includes(fps)) {
    throw new ValidationError(`Unsupported frameRate ${fps}`);
  }
  return frameIndex / fps;
}

export function timeToFrame(tSec, fps = 24) {
  if (typeof tSec !== 'number' || !Number.isFinite(tSec) || tSec < 0) {
    throw new ValidationError(`Invalid timestamp ${tSec}`);
  }
  if (!SUPPORTED_FRAME_RATES.includes(fps)) {
    throw new ValidationError(`Unsupported frameRate ${fps}`);
  }
  return Math.floor(tSec * fps + 1e-9);
}

/**
 * Deterministic platform-invariant 32-bit SplitMix/Mulberry integer hash PRNG in [0, 1).
 */
export function deterministicRandom(seed, index = 0) {
  let z = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(index | 0, 0x85ebca6b)) >>> 0;
  z = (z + 0x6d2b79f5) >>> 0;
  let t = Math.imul(z ^ (z >>> 15), 1 | z);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function cloneVal(v) {
  return v && typeof v === 'object' ? structuredClone(v) : v;
}

export function createKeyframesTrack(keyframes, options = {}) {
  const {
    allowEmpty = false,
    defaultValue = null,
    exposureCadence = 1,
    fps = 24
  } = options;

  if (![1, 2, 3].includes(exposureCadence)) {
    throw new ValidationError(`Invalid exposureCadence ${exposureCadence} — expected 1, 2, or 3`);
  }
  if (!SUPPORTED_FRAME_RATES.includes(fps)) {
    throw new ValidationError(`Unsupported frameRate ${fps}`);
  }

  if (!Array.isArray(keyframes)) {
    throw new ValidationError('Keyframe track must be an array');
  }
  if (keyframes.length === 0) {
    if (!allowEmpty) {
      throw new ValidationError('Keyframe track must be a non-empty array');
    }
    return {
      isEmpty: true,
      keyframeCount: 0,
      exposureCadence,
      evaluate(t) {
        if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
          throw new ValidationError(`Invalid evaluation time ${t}`);
        }
        return cloneVal(defaultValue);
      },
      evaluateAtFrame(frameIndex, overrideFps = fps) {
        const info = evaluateFrameTime(frameIndex, overrideFps, exposureCadence);
        return this.evaluate(info.timeSec);
      }
    };
  }

  const sorted = keyframes.map((k, idx) => {
    if (!k || typeof k !== 'object') {
      throw new ValidationError(`Invalid keyframe entry at index ${idx}`);
    }
    let resolvedT = k.t;
    if (k.frame !== undefined) {
      if (!Number.isInteger(k.frame) || k.frame < 0) {
        throw new ValidationError(`Invalid integer keyframe frame at index ${idx}: ${k.frame}`);
      }
      resolvedT = k.frame / fps;
    } else if (typeof resolvedT !== 'number' || !Number.isFinite(resolvedT) || resolvedT < 0) {
      throw new ValidationError(`Invalid keyframe time t at index ${idx}: ${k?.t}`);
    }
    const easing = k.easing || 'linear';
    if (easing === 'cubic_bezier') {
      validateCubicBezierControlPoints(k.cubicBezier);
    } else if (!(easing in EASINGS)) {
      throw new ValidationError(`Unsupported easing "${easing}" at keyframe index ${idx}`);
    }
    return cloneVal({ ...k, t: resolvedT, easing });
  }).sort((a, b) => a.t - b.t);

function interpolateStructuredValue(va, vb, e, keyName = '') {
  if (keyName === 'spriteFrame' && typeof va === 'number' && typeof vb === 'number') {
    return Math.floor(va + (vb - va) * e + 1e-9);
  }
  if (typeof va === 'number' && typeof vb === 'number') {
    return va + (vb - va) * e;
  }
  if (
    va && typeof va === 'object' && !Array.isArray(va) &&
    vb && typeof vb === 'object' && !Array.isArray(vb) &&
    !['atlasRect', 'slotOverrides', 'celOverride'].includes(keyName)
  ) {
    const out = {};
    const keys = new Set([...Object.keys(va), ...Object.keys(vb)]);
    for (const k of keys) {
      if (k in va && k in vb) {
        out[k] = interpolateStructuredValue(va[k], vb[k], e, k);
      } else {
        out[k] = cloneVal(e < 0.5 ? (va[k] ?? vb[k]) : (vb[k] ?? va[k]));
      }
    }
    return out;
  }
  return cloneVal(e < 0.5 ? (va ?? vb) : (vb ?? va));
}

  const evaluateRaw = (t) => {
    if (sorted.length === 1 || t <= sorted[0].t + 1e-9) {
      return cloneVal(sorted[0].value);
    }
    if (t >= sorted[sorted.length - 1].t - 1e-9) {
      return cloneVal(sorted[sorted.length - 1].value);
    }
    let i = 0;
    while (i < sorted.length - 2 && t >= sorted[i + 1].t - 1e-9) i++;
    const a = sorted[i];
    const b = sorted[i + 1];
    const span = Math.max(1e-9, b.t - a.t);
    const u = Math.max(0, Math.min(1, (t - a.t) / span));

    let e;
    if (b.easing === 'cubic_bezier') {
      const [x1, y1, x2, y2] = b.cubicBezier;
      e = solveCubicBezierY(x1, y1, x2, y2, u);
    } else {
      const easeFn = EASINGS[b.easing || 'linear'] || EASINGS.linear;
      e = easeFn(u);
    }

    if (typeof a.value === 'number' && typeof b.value === 'number') {
      return a.value + (b.value - a.value) * e;
    }
    if (a.value && typeof a.value === 'object' && b.value && typeof b.value === 'object') {
      const out = {};
      const keys = new Set([...Object.keys(a.value), ...Object.keys(b.value)]);
      for (const k of keys) {
        out[k] = interpolateStructuredValue(a.value[k], b.value[k], e, k);
      }
      return out;
    }
    return cloneVal(e < 0.5 ? a.value : b.value);
  };

  return {
    isEmpty: false,
    keyframeCount: sorted.length,
    exposureCadence,
    evaluate(t) {
      if (typeof t !== 'number' || !Number.isFinite(t)) {
        throw new ValidationError(`Invalid evaluation time ${t}`);
      }
      if (t <= 0) return evaluateRaw(t);
      const evalT = exposureCadence > 1
        ? quantizeFrameCadence(timeToFrame(t, fps), exposureCadence) / fps
        : t;
      return evaluateRaw(evalT);
    },
    evaluateAtFrame(frameIndex, overrideFps = fps) {
      const info = evaluateFrameTime(frameIndex, overrideFps, exposureCadence);
      return evaluateRaw(info.timeSec);
    }
  };
}

/**
 * Compile and validate an ordered shot timeline for a single scene.
 * Enforces: zero duplicate shot IDs, zero overlaps, exact shot coverage (`allowGaps=false` default),
 * and frame-exact boundary resolution including the final boundary frame (`t = duration_sec`).
 */
export function buildSceneTimeline(sceneDoc, options = {}) {
  const { allowGaps = false } = options;
  const fps = sceneDoc.fps || 24;
  const totalFrames = Math.round(sceneDoc.duration_sec * fps);
  const shots = [...sceneDoc.shots].sort((a, b) => a.start_sec - b.start_sec);

  const issues = [];
  const slots = [];
  const seenIds = new Set();
  let cursor = 0;

  for (let i = 0; i < shots.length; i++) {
    const sh = shots[i];
    if (seenIds.has(sh.shot_id)) {
      issues.push({
        path: `$.shots[${i}].shot_id`,
        code: 'DUPLICATE_SHOT_ID',
        message: `Duplicate shot_id "${sh.shot_id}" inside scene ${sceneDoc.scene_id}`
      });
    }
    seenIds.add(sh.shot_id);

    const endSec = sh.start_sec + sh.duration_sec;
    if (sh.start_sec < cursor - 1e-4) {
      issues.push({
        path: `$.shots[${i}].start_sec`,
        code: 'SHOT_OVERLAP',
        message: `Shot ${sh.shot_id} starts at ${sh.start_sec}s before previous shot ends (${cursor}s)`
      });
    } else if (!allowGaps && sh.start_sec > cursor + 1e-4) {
      issues.push({
        path: `$.shots[${i}].start_sec`,
        code: 'SHOT_GAP',
        message: `Shot ${sh.shot_id} leaves an unaddressed timeline gap [${cursor}s, ${sh.start_sec}s]`
      });
    }

    if (endSec > sceneDoc.duration_sec + 1e-4) {
      issues.push({
        path: `$.shots[${i}].duration_sec`,
        code: 'SHOT_EXCEEDS_SCENE',
        message: `Shot ${sh.shot_id} ends at ${endSec}s beyond scene duration ${sceneDoc.duration_sec}s`
      });
    }

    const startFrame = Math.round(sh.start_sec * fps);
    const endFrame = Math.round(endSec * fps);
    slots.push({
      shot_id: sh.shot_id,
      scene_id: sh.scene_id,
      start_sec: sh.start_sec,
      end_sec: endSec,
      duration_sec: sh.duration_sec,
      startFrame,
      endFrame,
      shot: sh
    });
    cursor = Math.max(cursor, endSec);
  }

  if (!allowGaps && slots.length > 0 && Math.abs(cursor - sceneDoc.duration_sec) > 1e-4) {
    issues.push({
      path: '$.duration_sec',
      code: 'SCENE_DURATION_MISMATCH',
      message: `Shots cover [0, ${cursor}s] instead of full scene duration ${sceneDoc.duration_sec}s`
    });
  }

  if (issues.length > 0) {
    throw new ValidationError(`Timeline validation failed for ${sceneDoc.scene_id}: ${issues[0].message}`, issues);
  }

  const timeline = {
    scene_id: sceneDoc.scene_id,
    fps,
    duration_sec: sceneDoc.duration_sec,
    totalFrames,
    slots,
    resolveShotAtTime(tSec) {
      if (typeof tSec !== 'number' || !Number.isFinite(tSec) || tSec < 0 || tSec > sceneDoc.duration_sec + 1e-6) {
        return null;
      }
      // Quantize cleanly if sitting right on final boundary t = duration_sec
      const isAtSceneEnd = tSec >= sceneDoc.duration_sec - 1e-7;
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        const isLast = i === slots.length - 1;
        if (isAtSceneEnd && isLast && Math.abs(s.end_sec - sceneDoc.duration_sec) <= 1e-4) {
          return {
            shot: s.shot,
            shot_id: s.shot_id,
            localTime: s.duration_sec,
            progress: 1,
            frameIndex: Math.max(0, totalFrames - 1)
          };
        }
        if (tSec >= s.start_sec - 1e-7 && tSec < s.end_sec - 1e-7) {
          const clampedLocal = Math.max(0, Math.min(s.duration_sec, tSec - s.start_sec));
          return {
            shot: s.shot,
            shot_id: s.shot_id,
            localTime: clampedLocal,
            progress: Math.max(0, Math.min(1, clampedLocal / s.duration_sec)),
            frameIndex: Math.min(totalFrames - 1, timeToFrame(Math.max(0, tSec), fps))
          };
        }
      }
      return null;
    }
  };

  return deepFreeze(timeline);
}
