import { createKeyframesTrack, deterministicRandom, timeToFrame } from '../timeline/timeline.js';
import { deepFreeze } from '../core/freeze.js';
import { ValidationError } from '../core/errors.js';

const DEFAULT_CAMERA_STATE = {
  panX: 0,
  panY: 0,
  yawDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  zoom: 1,
  dollyZ: 0,
  focalLength: 50,
  focusDistance: 50, // Unified with default focalLength reference distance!
  aperture: 2.8,
  fovDeg: 45
};

/**
 * Calibrated anime cinematography shot presets mapping shot_type & camera_movement
 * into lens focal length, field of view, depth separation, and framing keyframes.
 */
export const CINEMATOGRAPHY_PRESETS = Object.freeze({
  extreme_wide:      { focalLength: 28, fovDeg: 58, focusDistance: 62, aperture: 5.6, zoom: 0.94, panYRatio: -0.02 },
  wide:              { focalLength: 35, fovDeg: 48, focusDistance: 54, aperture: 4.0, zoom: 1.0,  panYRatio: 0.0 },
  establishing:      { focalLength: 32, fovDeg: 52, focusDistance: 56, aperture: 4.5, zoom: 0.98, panYRatio: -0.02 },
  medium:            { focalLength: 50, fovDeg: 38, focusDistance: 50, aperture: 2.8, zoom: 1.06, panYRatio: -0.01 },
  over_the_shoulder: { focalLength: 65, fovDeg: 32, focusDistance: 49, aperture: 2.2, zoom: 1.12, panXRatio: 0.025, panYRatio: -0.02 },
  close_up:          { focalLength: 85, fovDeg: 25, focusDistance: 50, aperture: 1.8, zoom: 1.24, panYRatio: -0.04 },
  extreme_close_up:  { focalLength: 115, fovDeg: 18, focusDistance: 50, aperture: 1.4, zoom: 1.42, panYRatio: -0.055 },
  insert:            { focalLength: 75, fovDeg: 28, focusDistance: 50, aperture: 2.0, zoom: 1.18, panYRatio: 0.0 }
});

/**
 * Synthesize real camera initial parameters & smooth movement keyframes from shot_type/camera_movement
 * without overriding any explicit keyframes or initial coordinates defined by the scene author.
 */
export function resolveShotCinematography(shot, width = 1920, height = 1080) {
  const preset = CINEMATOGRAPHY_PRESETS[shot?.shot_type] || CINEMATOGRAPHY_PRESETS.wide;
  const userCam = shot?.camera || {};
  const autoInitial = {
    ...DEFAULT_CAMERA_STATE,
    focalLength: preset.focalLength,
    fovDeg: preset.fovDeg,
    focusDistance: preset.focusDistance,
    aperture: preset.aperture,
    zoom: preset.zoom,
    panX: Math.round((preset.panXRatio || 0) * width),
    panY: Math.round((preset.panYRatio || 0) * height),
    ...(userCam.initial || {})
  };

  let keyframes = userCam.keyframes || [];
  const dur = shot?.duration_sec || 1;
  const mv = shot?.camera_movement || 'static';

  if (keyframes.length === 0 && mv !== 'static' && mv !== 'handheld') {
    const startVal = { ...autoInitial };
    const endVal = { ...autoInitial };
    if (mv === 'slow_zoom_in') endVal.zoom = Number((startVal.zoom * 1.10).toFixed(4));
    else if (mv === 'slow_zoom_out') endVal.zoom = Number((startVal.zoom * 0.91).toFixed(4));
    else if (mv === 'dolly_in') { endVal.dollyZ = startVal.dollyZ + 6.5; endVal.focusDistance = Math.max(20, startVal.focusDistance - 6.5); }
    else if (mv === 'dolly_out') { endVal.dollyZ = startVal.dollyZ - 6.0; endVal.focusDistance = startVal.focusDistance + 6.0; }
    else if (mv === 'pan_left') endVal.panX = startVal.panX - Math.round(width * 0.05);
    else if (mv === 'pan_right') endVal.panX = startVal.panX + Math.round(width * 0.05);
    else if (mv === 'tilt_up') endVal.panY = startVal.panY - Math.round(height * 0.045);
    else if (mv === 'tilt_down') endVal.panY = startVal.panY + Math.round(height * 0.045);
    else if (mv === 'crane') { endVal.panY = startVal.panY - Math.round(height * 0.04); endVal.dollyZ = startVal.dollyZ + 4; }
    else if (mv === 'tracking') { endVal.panX = startVal.panX + Math.round(width * 0.06); endVal.dollyZ = startVal.dollyZ + 3; }

    keyframes = [
      { t: 0, easing: 'ease_in_out', value: startVal },
      { t: dur, easing: 'ease_in_out', value: endVal }
    ];
  }

  return {
    ...userCam,
    initial: autoInitial,
    keyframes,
    handheld: userCam.handheld || (mv === 'handheld' ? { amplitudePx: 3.5, freqHz: 1.6, rotDeg: 0.3, seed: 41 } : null)
  };
}

function hermiteNoise1D(seed, x) {
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = f * f * (3 - 2 * f);
  const n0 = (deterministicRandom(seed, i0) - 0.5) * 2;
  const n1 = (deterministicRandom(seed, i0 + 1) - 0.5) * 2;
  return n0 * (1 - u) + n1 * u;
}

/**
 * Compute physically damped, sub-frame temporally smooth deterministic camera shake offsets.
 */
export function evaluateShakeImpulses(impulses, t, fps = 24) {
  let dx = 0;
  let dy = 0;
  let dRot = 0;
  if (!Array.isArray(impulses) || impulses.length === 0) return { dx, dy, dRot };
  const sampleRateHz = Math.min(18, fps * 0.75);

  for (let i = 0; i < impulses.length; i++) {
    const sh = impulses[i];
    const d = t - sh.tStart;
    if (d >= 0 && d <= sh.duration) {
      const u = d / Math.max(1e-6, sh.duration);
      const decay = (1 - u) * (1 - u);
      const amp = (sh.amplitude ?? 18) * decay;
      const seed = sh.seed ?? (i + 17);
      const phase = d * sampleRateHz;
      // Blend damped multi-harmonic recoil with cubic Hermite filtered randomness (no 1-frame harsh snap)
      const n1 = 0.6 * hermiteNoise1D(seed * 3 + 1, phase) + 0.4 * Math.sin(d * 29.0 + seed);
      const n2 = 0.6 * hermiteNoise1D(seed * 3 + 2, phase * 0.92) + 0.4 * Math.cos(d * 23.5 + seed * 1.7);
      const n3 = 0.7 * hermiteNoise1D(seed * 3 + 3, phase * 0.85) + 0.3 * Math.sin(d * 17.2 + seed);
      dx += n1 * amp;
      dy += n2 * amp;
      dRot += n3 * (sh.rotDeg ?? 1.2) * decay;
    }
  }
  return { dx, dy, dRot };
}

/**
 * Deterministic 2.5D cinematic camera controller with keyframe curves, impulse shake,
 * handheld noise, FOV tracking, and unified optical Depth-of-Field calculation.
 */
export class CameraController {
  constructor(config = {}) {
    this.fps = config.fps ?? 24;
    this.base = { ...DEFAULT_CAMERA_STATE, ...(config.initial || {}) };
    if (this.base.zoom <= 0 || this.base.focalLength <= 0 || this.base.fovDeg <= 0) {
      throw new ValidationError('Camera zoom, focalLength, and fovDeg must be > 0');
    }
    this.keyframesTrack = Array.isArray(config.keyframes) && config.keyframes.length > 0
      ? createKeyframesTrack(config.keyframes.map(k => ({
          t: k.t,
          easing: k.easing || 'ease_in_out',
          value: { ...this.base, ...(k.value || {}) }
        })))
      : null;
    this.shakes = Array.isArray(config.shakes) ? config.shakes : [];
    this.handheld = config.handheld || null;
  }

  evaluate(t) {
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
      throw new ValidationError(`Invalid camera timestamp ${t}`);
    }
    const baseState = this.keyframesTrack ? this.keyframesTrack.evaluate(t) : { ...this.base };
    const frame = timeToFrame(t, this.fps);
    let { dx, dy, dRot } = evaluateShakeImpulses(this.shakes, t, this.fps);

    if (this.handheld && this.handheld.amplitudePx > 0) {
      const hz = this.handheld.freqHz ?? 1.4;
      const seedOff = (this.handheld.seed ?? 99) * 0.37;
      dx += (Math.sin(t * hz * 6.283 + seedOff) * 0.65 + Math.cos(t * hz * 2.71 + seedOff * 2) * 0.35) * this.handheld.amplitudePx;
      dy += (Math.cos(t * hz * 5.13 + seedOff) * 0.65 + Math.sin(t * hz * 2.17 + seedOff * 3) * 0.35) * this.handheld.amplitudePx * 0.7;
      dRot += Math.sin(t * hz * 3.1 + seedOff) * (this.handheld.rotDeg ?? 0.25);
    }

    return deepFreeze({
      ...baseState,
      frameIndex: frame,
      effectivePanX: baseState.panX + dx,
      effectivePanY: baseState.panY + dy,
      effectiveRollDeg: baseState.rollDeg + dRot,
      shakeOffset: { dx, dy, dRot }
    });
  }
}

/**
 * Optical Circle-of-Confusion blur approximation in pixels using the unified MultiPlane25D coordinate frame:
 * camera plane sits at `focalLength - camDollyZ`, plane at `layerDepthZ`.
 */
export function computeDepthOfFieldBlur(
  layerDepthZ,
  camDollyZ,
  focusDistance,
  aperture = 2.8,
  maxBlurPx = 14,
  focalLength = 50
) {
  const distanceFromCamera = Math.max(0.1, (focalLength - camDollyZ) - layerDepthZ);
  const delta = Math.abs(distanceFromCamera - focusDistance);
  const cocFactor = (delta / Math.max(1, focusDistance)) * (8.0 / Math.max(0.8, aperture));
  return Math.min(maxBlurPx, Math.max(0, Number((cocFactor * 3.2).toFixed(3))));
}
