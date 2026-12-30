import { deterministicRandom } from '../timeline/timeline.js';
import { evaluateShakeImpulses } from '../camera/camera-controller.js';
import { deepFreeze } from '../core/freeze.js';
import { ValidationError } from '../core/errors.js';

/**
 * Modular Effects Registry.
 * Classification:
 * - Rendered (DOM/Canvas2D + WebGL): atmospheric_fog, rain, floating_dust, light_rays, color_grading
 * - Rendered (2D/2.5D + Canvas2D + Camera): wind_particles, camera_shake
 * - Rendered (Multi-pass WebGL FBO when enabled, shader composite + Canvas2D fallback): bloom_prep, heat_distortion_prep
 * - Hybrid / Partial: depth_blur_prep (per-plane optical CoC CSS blur active; edge-softening post uniform active; full Z-buffer bokeh deferred)
 */
export const COLOR_GRADING_PRESETS = Object.freeze({
  neutral:               { brightness: 1.0,  contrast: 1.02, saturate: 1.03, hueRotateDeg: 0,  filmic: 0.25 },
  cinematic_moonlight:   { brightness: 0.98, contrast: 1.08, saturate: 1.05, hueRotateDeg: -4, filmic: 0.45 },
  warm_dusk:             { brightness: 1.03, contrast: 1.06, saturate: 1.12, hueRotateDeg: 6,  filmic: 0.40 },
  high_contrast_action:  { brightness: 1.02, contrast: 1.14, saturate: 1.10, hueRotateDeg: 0,  filmic: 0.55 }
});

export const EFFECT_PRESETS = {
  atmospheric_fog:      { enabled: true, stage: 'atmospheric_effects', color: '#142a4f', density: 0.35, minY: 0.45, maxY: 1.0 },
  rain:                 { enabled: false, stage: 'atmospheric_effects', count: 160, angleRad: 0.22, speed: 1850, color: '#d4ebff', opacity: 0.46 },
  floating_dust:        { enabled: false, stage: 'atmospheric_effects', count: 90, speed: 45, sizePx: 3.2, color: '#cce4ff', opacity: 0.5 },
  wind_particles:       { enabled: false, stage: 'atmospheric_effects', count: 48, speedX: 920, dir: 1, color: '#a8f4ff', opacity: 0.55 },
  light_rays:           { enabled: false, stage: 'lighting_post_processing', angleDeg: -18, intensity: 0.32, color: '#cbe8ff', beams: 4 },
  bloom_prep:           { enabled: false, stage: 'lighting_post_processing', threshold: 0.65, strength: 0.72, radius: 1.5 },
  depth_blur_prep:      { enabled: false, stage: 'lighting_post_processing', focusDistance: 50, aperture: 2.8, maxBlurPx: 12 },
  camera_shake:         { enabled: false, stage: 'camera', impulses: [] },
  heat_distortion_prep: { enabled: false, stage: 'lighting_post_processing', amplitude: 0.006, frequency: 16, speed: 3.5 },
  color_grading:        { enabled: true, stage: 'final_color_output', preset: 'neutral', brightness: 1.0, contrast: 1.04, saturate: 1.06, hueRotateDeg: 0, filmic: 0.3, tintColor: '#0e1d3b', tintAlpha: 0.08 }
};

export class EffectsEngine {
  constructor(config = {}) {
    this.seed = config.seed ?? 1337;
    this.fps = config.fps ?? 24;
    this.effects = {};
    for (const [k, def] of Object.entries(EFFECT_PRESETS)) {
      this.effects[k] = { ...def, ...(config[k] || {}) };
    }
    for (const key of Object.keys(config)) {
      if (key !== 'seed' && key !== 'fps' && !(key in EFFECT_PRESETS)) {
        throw new ValidationError(`Unknown effect module "${key}"`);
      }
    }
  }

  evaluate(t, width = 3840, height = 2160) {
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
      throw new ValidationError(`Invalid effect timestamp ${t}`);
    }

    const rainCfg = this.effects.rain;
    const rainDrops = [];
    if (rainCfg.enabled) {
      const count = rainCfg.count;
      const dxFactor = Math.sin(rainCfg.angleRad);
      for (let i = 0; i < count; i++) {
        const spd = rainCfg.speed * (0.82 + deterministicRandom(this.seed + 1, i * 3) * 0.42);
        const rawX = deterministicRandom(this.seed + 2, i * 7) * (width + 400) - t * spd * dxFactor;
        const rawY = deterministicRandom(this.seed + 3, i * 11) * (height + 400) + t * spd;
        const x = ((rawX % (width + 400)) + (width + 400)) % (width + 400) - 200;
        const y = ((rawY % (height + 400)) + (height + 400)) % (height + 400) - 200;
        const len = (60 + deterministicRandom(this.seed + 4, i * 13) * 70) * (height / 1080);
        rainDrops.push({ x, y, x2: x - len * dxFactor, y2: y + len });
      }
    }

    const dustCfg = this.effects.floating_dust;
    const dustMotes = [];
    if (dustCfg.enabled) {
      for (let i = 0; i < dustCfg.count; i++) {
        const bx = deterministicRandom(this.seed + 11, i * 5) * width;
        const by = deterministicRandom(this.seed + 12, i * 7) * height;
        const ph = deterministicRandom(this.seed + 13, i * 9) * 6.283;
        const x = (bx + Math.sin(t * 0.9 + ph) * 32 + t * dustCfg.speed * 0.4) % width;
        const y = ((by - t * dustCfg.speed * (0.6 + deterministicRandom(this.seed + 14, i) * 0.6)) % height + height) % height;
        const r = dustCfg.sizePx * (0.5 + deterministicRandom(this.seed + 15, i));
        dustMotes.push({ x, y, r });
      }
    }

    const windCfg = this.effects.wind_particles;
    const windStreaks = [];
    if (windCfg.enabled) {
      for (let i = 0; i < windCfg.count; i++) {
        const spd = windCfg.speedX * (0.7 + deterministicRandom(this.seed + 21, i) * 0.6) * windCfg.dir;
        const rawX = deterministicRandom(this.seed + 22, i * 17) * (width + 400) + t * spd;
        const x = ((rawX % (width + 400)) + (width + 400)) % (width + 400) - 200;
        const y = deterministicRandom(this.seed + 23, i * 19) * height + Math.sin(t * 5 + i) * 14;
        const len = (90 + deterministicRandom(this.seed + 24, i) * 140) * (width / 1920);
        windStreaks.push({ x, y, len, dir: windCfg.dir });
      }
    }

    const shakeCfg = this.effects.camera_shake;
    const shakeOffset = shakeCfg.enabled && Array.isArray(shakeCfg.impulses)
      ? evaluateShakeImpulses(shakeCfg.impulses, t, this.fps)
      : { dx: 0, dy: 0, dRot: 0 };

    const rawGrade = this.effects.color_grading;
    const presetGrade = (rawGrade.preset && COLOR_GRADING_PRESETS[rawGrade.preset]) || {};
    const grade = { ...presetGrade, ...rawGrade };
    const cssFilter = grade.enabled
      ? `brightness(${grade.brightness}) contrast(${grade.contrast}) saturate(${grade.saturate}) hue-rotate(${grade.hueRotateDeg}deg)`
      : 'none';

    const fog = this.effects.atmospheric_fog;
    const rays = this.effects.light_rays;
    const bloom = this.effects.bloom_prep;
    const blur = this.effects.depth_blur_prep;
    const heat = this.effects.heat_distortion_prep;

    const uniforms = {
      uTime: t,
      uFogEnabled: fog.enabled ? 1 : 0,
      uFogDensity: fog.enabled ? fog.density : 0,
      uLightRayIntensity: rays.enabled ? rays.intensity : 0,
      uBloomThreshold: bloom.threshold,
      uBloomStrength: bloom.enabled ? bloom.strength : 0,
      uBloomRadius: bloom.radius ?? 1.5,
      uFocusDistance: blur.focusDistance,
      uAperture: blur.aperture,
      uHeatAmplitude: heat.enabled ? heat.amplitude : 0,
      uHeatFrequency: heat.frequency,
      uGradeContrast: grade.contrast,
      uGradeBrightness: grade.brightness,
      uGradeSaturate: grade.saturate ?? 1.0,
      uFilmicStrength: grade.filmic ?? 0.3
    };

    const stageAssignments = {};
    for (const [k, v] of Object.entries(this.effects)) {
      stageAssignments[k] = v.stage;
    }

    return deepFreeze({
      time: t,
      config: this.effects,
      stageAssignments,
      rainDrops,
      dustMotes,
      windStreaks,
      shakeOffset,
      cssFilter,
      uniforms
    });
  }

  renderCanvas2D(ctx, width, height, state) {
    ctx.save();
    if (state.config.atmospheric_fog.enabled) {
      const f = state.config.atmospheric_fog;
      const g = ctx.createLinearGradient(0, height * f.minY, 0, height * f.maxY);
      g.addColorStop(0, 'rgba(20,42,79,0)');
      g.addColorStop(1, f.color);
      ctx.globalAlpha = Math.min(0.8, f.density);
      ctx.fillStyle = g;
      ctx.fillRect(0, height * f.minY, width, height * (f.maxY - f.minY));
    }

    if (state.config.light_rays.enabled) {
      const lr = state.config.light_rays;
      ctx.globalAlpha = lr.intensity;
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < lr.beams; i++) {
        const bx = (width / (lr.beams + 1)) * (i + 1);
        const grad = ctx.createLinearGradient(bx, 0, bx + 220, height);
        grad.addColorStop(0, lr.color);
        grad.addColorStop(1, 'rgba(203,232,255,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(bx - 35, 0);
        ctx.lineTo(bx + 35, 0);
        ctx.lineTo(bx + 320, height);
        ctx.lineTo(bx + 40, height);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    if (state.rainDrops.length > 0) {
      ctx.globalAlpha = state.config.rain.opacity;
      ctx.strokeStyle = state.config.rain.color;
      ctx.lineWidth = Math.max(1.5, (height / 1080) * 2);
      ctx.beginPath();
      for (const r of state.rainDrops) {
        ctx.moveTo(r.x, r.y);
        ctx.lineTo(r.x2, r.y2);
      }
      ctx.stroke();
    }

    if (state.dustMotes.length > 0) {
      ctx.globalAlpha = state.config.floating_dust.opacity;
      ctx.fillStyle = state.config.floating_dust.color;
      for (const d of state.dustMotes) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (state.windStreaks.length > 0) {
      ctx.globalAlpha = state.config.wind_particles.opacity;
      ctx.strokeStyle = state.config.wind_particles.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (const w of state.windStreaks) {
        ctx.moveTo(w.x, w.y);
        ctx.lineTo(w.x + w.len * w.dir, w.y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}
