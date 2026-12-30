import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createProject,
  registerScene,
  loadScene,
  registerAsset,
  linkAssetToScene,
  SceneComposition,
  EFFECT_PRESETS,
  EffectsEngine,
  AssetError
} from '../../engine/index.js';

function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (c ^ 0xffffffff) >>> 0; }
function chunk(t, d) { const l = Buffer.alloc(4); l.writeUInt32BE(d.length, 0); const tb = Buffer.from(t, 'ascii'); const cb = Buffer.alloc(4); cb.writeUInt32BE(crc32(Buffer.concat([tb, d])), 0); return Buffer.concat([l, tb, d, cb]); }
function buildPng(w, h) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((1 + w * 4) * h);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('Milestone 4 & 4.5 — Hybrid Composition, Caching, Shake & Readiness Tests', () => {
  it('supports all 10 effects including camera_shake impulse evaluation cleanly', () => {
    const fx = new EffectsEngine({
      seed: 77,
      atmospheric_fog: { enabled: true, density: 0.4 },
      rain: { enabled: true, count: 80 },
      floating_dust: { enabled: true, count: 30 },
      wind_particles: { enabled: true, count: 20 },
      light_rays: { enabled: true, intensity: 0.4 },
      bloom_prep: { enabled: true, threshold: 0.7 },
      depth_blur_prep: { enabled: true, focusDistance: 50 },
      camera_shake: { enabled: true, impulses: [{ tStart: 1.0, duration: 0.6, amplitude: 20, seed: 9 }] },
      heat_distortion_prep: { enabled: true, amplitude: 0.01 },
      color_grading: { enabled: true, contrast: 1.12 }
    });
    assert.equal(Object.keys(EFFECT_PRESETS).length, 10);
    const s = fx.evaluate(1.25, 3840, 2160);
    assert.equal(s.rainDrops.length, 80);
    assert.equal(s.dustMotes.length, 30);
    assert.equal(s.windStreaks.length, 20);
    assert.notEqual(s.shakeOffset.dx, 0);
    assert.ok(s.cssFilter.includes('contrast(1.12)'));
  });

  it('enforces readiness barrier, caches EffectsEngine per shot, wires shot.atmosphere.camera_shake, and isolates scenes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m45-comp-'));
    try {
      createProject(root, { projectId: 'hybrid_demo_01', title: 'Hybrid Benchmark Foundation' });
      fs.writeFileSync(path.join(root, 'assets/characters/hero_4k.png'), buildPng(64, 64));
      registerAsset(root, {
        asset_id: 'AST_HERO_SHARED',
        asset_name: 'Hero Shared Plate',
        category: 'characters',
        file_path: 'assets/characters/hero_4k.png',
        source: 'curated'
      });

      const mkSceneCfg = (scId, title, depthStart, heroX) => ({
        scene_id: scId,
        title,
        duration_sec: 4,
        fps: 24,
        width: 3840,
        height: 2160,
        shots: [
          {
            shot_id: 'SH001', scene_id: scId, start_sec: 0, duration_sec: 2.0,
            shot_type: 'wide', camera_angle: 'low_angle', camera_movement: 'dolly_in',
            composition: {},
            character_positioning: [{ character_id: 'CHAR_HERO', asset_id: 'AST_HERO_SHARED', x: heroX, y: 0, depthZ: depthStart }],
            lighting: { key: 'moonlight' },
            atmosphere: {
              rain: { enabled: true, count: 60 },
              atmospheric_fog: { enabled: true, density: 0.35 },
              camera_shake: { enabled: true, impulses: [{ tStart: 0.2, duration: 0.6, amplitude: 16, seed: 5 }] }
            },
            animation: {},
            transition: { type: 'hard_cut', duration_sec: 0 },
            audio: { cues: [{ id: 'wind_swell', t: 0.5, duration_sec: 1.0 }] },
            emotional_purpose: 'Establish tension'
          },
          {
            shot_id: 'SH002', scene_id: scId, start_sec: 2.0, duration_sec: 2.0,
            shot_type: 'close_up', camera_angle: 'eye_level', camera_movement: 'slow_zoom_in',
            composition: {},
            character_positioning: [{ character_id: 'CHAR_HERO', asset_id: 'AST_HERO_SHARED', x: heroX + 80, y: -20, depthZ: depthStart + 2 }],
            lighting: { key: 'rim_gold' },
            atmosphere: { light_rays: { enabled: true, intensity: 0.45 } },
            animation: {},
            transition: { type: 'impact_flash', duration_sec: 0 },
            audio: { cues: [{ id: 'clash_sfx', t: 0.5, duration_sec: 0.4 }] },
            emotional_purpose: 'Climax'
          }
        ],
        layers: [{ id: 'bg_plate', type: 'background_plate', depthZ: -30, parallaxFactor: 0.3 }],
        camera: { initial: { panX: 0, dollyZ: 0, zoom: 1, focalLength: 50, fovDeg: 40 } },
        lighting: { ambient: 'night' },
        effects: { seed: 42 },
        audio: {}
      });

      registerScene(root, mkSceneCfg('SC001', 'Pier Scene', 0, -100));
      registerScene(root, mkSceneCfg('SC002', 'Warehouse Scene', 4, 300));
      linkAssetToScene(root, 'AST_HERO_SHARED', 'SC001', 'SH001');
      linkAssetToScene(root, 'AST_HERO_SHARED', 'SC002', 'SH001');

      const comp1 = new SceneComposition(loadScene(root, 'SC001'), {
        forceWebGLFallback: true,
        imageLoader: async src => ({ naturalWidth: 64, naturalHeight: 64, src, complete: true })
      });

      // Strict readiness MUST reject before waitUntilReady()!
      assert.throws(() => comp1.evaluateAtTime(0.4, { strictAssetReadiness: true }), err => err instanceof AssetError && err.code === 'ASSET_NOT_READY');
      await comp1.waitUntilReady();

      // Verify per-shot FX caching (configure called only on shot change)
      let configCalls = 0;
      const origCfg = comp1.webgl.configure.bind(comp1.webgl);
      comp1.webgl.configure = arg => { configCalls++; return origCfg(arg); };

      const f1 = comp1.evaluateAtFrame(10, { strictAssetReadiness: true }); // SH001
      const f2 = comp1.evaluateAtFrame(15, { strictAssetReadiness: true }); // still SH001 => NO configure()!
      assert.equal(configCalls, 1);
      // shot.atmosphere.camera_shake impulse works cleanly
      assert.notEqual(f1.camera.shakeOffset.dx, 0);
      // Camera FOV synced to WebGL camera!
      assert.equal(comp1.webgl.camera.fov, 40);

      const f60_first = comp1.evaluateAtFrame(60, { strictAssetReadiness: true }); // switches to SH002 => configure() +1
      assert.equal(configCalls, 2);
      comp1.evaluateAtFrame(15, { strictAssetReadiness: true }); // switches back to SH001 => +1
      const f60_second = comp1.evaluateAtFrame(60, { strictAssetReadiness: true });

      assert.equal(f2.shot_id, 'SH001');
      assert.equal(f60_first.shot_id, 'SH002');
      assert.deepEqual(f60_first, f60_second);
      comp1.dispose();

      const comp2 = new SceneComposition(loadScene(root, 'SC002'), {
        forceWebGLFallback: true,
        imageLoader: async src => ({ naturalWidth: 64, naturalHeight: 64, src, complete: true })
      });
      await comp2.waitUntilReady();
      const s2f60 = comp2.evaluateAtFrame(60, { strictAssetReadiness: true });
      assert.equal(s2f60.scene_id, 'SC002');
      assert.notEqual(s2f60.planes[1].projected.screenX, f60_first.planes[1].projected.screenX);
      comp2.dispose();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
