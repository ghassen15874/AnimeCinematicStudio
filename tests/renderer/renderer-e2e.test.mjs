import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  DeterministicRenderer,
  decodePngRgba,
  getActiveWebGLContextCount
} from '../../engine/index.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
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

function makeSolidPng(w, h, r, g, b, a = 255) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a;
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function writeSampleProjectAssets(projectRoot) {
  const assetsDir = path.join(projectRoot, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.writeFileSync(path.join(assetsDir, 'sky_sc1.png'), makeSolidPng(160, 90, 20, 56, 130, 255));
  fs.writeFileSync(path.join(assetsDir, 'hero_saber.png'), makeSolidPng(120, 180, 240, 195, 75, 255));
  fs.writeFileSync(path.join(assetsDir, 'fg_rail.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect x="0" y="138" width="320" height="42" fill="#d63a49" opacity="0.92"/></svg>');
  fs.writeFileSync(path.join(assetsDir, 'sky_sc2.png'), makeSolidPng(160, 90, 95, 34, 108, 255));
  fs.writeFileSync(path.join(assetsDir, 'hero_lancer.png'), makeSolidPng(120, 180, 75, 215, 235, 255));
}

function makeSceneConfig(sceneId, { skyRel, heroRel, heroId, shots }) {
  return {
    scene_id: sceneId,
    title: `${sceneId} Deterministic Render Test`,
    duration_sec: shots.reduce((s, x) => s + x.duration_sec, 0),
    fps: 24,
    width: 640,
    height: 360,
    shots: shots.map(sh => ({
      shot_id: sh.shot_id,
      scene_id: sceneId,
      start_sec: sh.start_sec,
      duration_sec: sh.duration_sec,
      shot_type: 'wide',
      camera_angle: 'eye_level',
      camera_movement: 'dolly_in',
      composition: {},
      camera: sh.camera,
      character_positioning: [
        { character_id: heroId, asset_id: `AST_${heroId}`, file_path: heroRel, depthZ: 0, boxWidth: 160, boxHeight: 200, fit: 'contain' }
      ],
      lighting: { key: 'moonlight' },
      atmosphere: sh.atmosphere,
      animation: {},
      transition: { type: 'hard_cut', duration_sec: 0 },
      audio: {},
      emotional_purpose: 'Milestone 5 deterministic validation'
    })),
    layers: [
      { id: `${sceneId}_bg`, type: 'background_plate', assetId: `AST_${sceneId}_BG`, filePath: skyRel, zIndex: 5, depthZ: -30, boxWidth: 1280, boxHeight: 720, fit: 'cover' },
      { id: `${sceneId}_fg`, type: 'foreground_element', assetId: `AST_${sceneId}_FG`, filePath: 'assets/fg_rail.svg', zIndex: 80, depthZ: 10, fit: 'cover' }
    ],
    camera: {},
    lighting: {},
    effects: { seed: 99 },
    audio: {}
  };
}

describe('Milestone 5 — DeterministicRenderer End-to-End Chromium + Multi-Pass + QC + Resume Tests', () => {
  it('enforces missing asset detection, renders deterministic repeatable frames with multi-pass FBO post-processing, and passes QC', async () => {
    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m5-proj1-'));
    writeSampleProjectAssets(tmpProj);

    const renderer = new DeterministicRenderer({
      projectId: 'proj_m5_det',
      projectRoot: tmpProj,
      outputDir: path.join(tmpProj, 'output'),
      width: 640,
      height: 360,
      fps: 24,
      postProcessing: true
    });

    try {
      await renderer.initialize();

      // 1. Missing disk asset must fail BEFORE rendering begins
      const badScene = makeSceneConfig('SC_MISSING', {
        skyRel: 'assets/does_not_exist.png',
        heroRel: 'assets/hero_saber.png',
        heroId: 'SABER',
        shots: [{
          shot_id: 'SH001',
          start_sec: 0,
          duration_sec: 1,
          camera: { initial: { panX: 0, dollyZ: 0 }, keyframes: [] },
          atmosphere: { rain: { enabled: false } }
        }]
      });
      await assert.rejects(() => renderer.prepare(badScene), (err) => err.code === 'MISSING_RUNTIME_ASSET');

      // 2. Prepare valid scene with multi-pass bloom & heat distortion enabled
      const sc1 = makeSceneConfig('SC001', {
        skyRel: 'assets/sky_sc1.png',
        heroRel: 'assets/hero_saber.png',
        heroId: 'SABER',
        shots: [{
          shot_id: 'SH001',
          start_sec: 0,
          duration_sec: 0.5, // 12 frames
          camera: {
            initial: { panX: -40, dollyZ: 0, focusDistance: 50, focalLength: 50 },
            keyframes: [
              { t: 0, value: { panX: -40, dollyZ: 0 } },
              { t: 0.5, value: { panX: 60, dollyZ: 8 } }
            ]
          },
          atmosphere: {
            rain: { enabled: true, count: 60 },
            atmospheric_fog: { enabled: true, density: 0.35 },
            light_rays: { enabled: true, intensity: 0.3 },
            bloom_prep: { enabled: true, threshold: 0.65, strength: 0.7 },
            heat_distortion_prep: { enabled: true, amplitude: 0.004, frequency: 14 }
          }
        }]
      });

      const prepInfo = await renderer.prepare(sc1);
      assert.equal(prepInfo.assetReadiness.ready, 3);
      assert.equal(prepInfo.compositingOrder[0], 'background_artwork');
      assert.equal(prepInfo.compositingOrder[7], 'final_color_output');

      // 3. Non-sequential determinism: frame 3 -> arbitrary t=0.35 -> frame 8 -> frame 3 again!
      const f3A = await renderer.renderFrame(3);
      const tMid = await renderer.renderAtTime(0.35);
      const f8 = await renderer.renderFrame(8);
      const f3B = await renderer.renderFrame(3);

      assert.equal(f3A.sha256, f3B.sha256, 'Repeated renderFrame(3) must produce bit-identical PNG SHA-256');
      assert.ok(Buffer.compare(f3A.pngBuffer, f3B.pngBuffer) === 0);
      assert.notEqual(f3A.sha256, f8.sha256, 'Distinct timestamps must produce distinct visual output');
      assert.notEqual(tMid.sha256, f3A.sha256);

      // Verify multi-pass post-processing active and QC passes on real decoded pixels
      assert.equal(f3A.pipelineInfo.multiPassActive, true);
      assert.equal(f3A.webgl.multiPass, true);
      assert.equal(f3A.webgl.passes, 3);
      assert.equal(f3A.qc.status, 'pass');
      assert.equal(f3A.qc.width, 640);
      assert.equal(f3A.qc.height, 360);

      const dec = decodePngRgba(f3A.pngBuffer);
      const px = (x, y) => {
        const o = (y * dec.width + x) * 4;
        return [dec.rgba[o], dec.rgba[o + 1], dec.rgba[o + 2], dec.rgba[o + 3]];
      };
      const topSky = px(40, 25);
      const midHero = px(320, 180);
      const botFg = px(320, 338);
      assert.ok(topSky[2] > topSky[0] + 20, `Expected blue BG sky at (40,25), got ${topSky}`);
      assert.ok(midHero[0] > 140 && midHero[1] > 110, `Expected golden Hero at (320,180), got ${midHero}`);
      assert.ok(botFg[0] > botFg[1] + 40, `Expected crimson FG rail at (320,338), got ${botFg}`);

      await renderer.dispose();
      assert.equal(getActiveWebGLContextCount(), 0);
    } finally {
      await renderer.dispose();
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });

  it('supports interrupted shot resume, multiple independent shots/scenes, and clean GPU disposal', async () => {
    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m5-proj2-'));
    writeSampleProjectAssets(tmpProj);

    const sc1 = makeSceneConfig('SC001', {
      skyRel: 'assets/sky_sc1.png',
      heroRel: 'assets/hero_saber.png',
      heroId: 'SABER',
      shots: [
        {
          shot_id: 'SH001',
          start_sec: 0,
          duration_sec: 4 / 24, // 4 frames
          camera: { initial: { panX: 0 }, keyframes: [{ t: 0, value: { panX: 0 } }, { t: 4 / 24, value: { panX: 30 } }] },
          atmosphere: { rain: { enabled: true, count: 40 }, atmospheric_fog: { enabled: true, density: 0.3 } }
        },
        {
          shot_id: 'SH002',
          start_sec: 4 / 24,
          duration_sec: 2 / 24, // 2 frames
          camera: { initial: { dollyZ: 4 }, keyframes: [{ t: 0, value: { dollyZ: 4 } }, { t: 2 / 24, value: { dollyZ: 7 } }] },
          atmosphere: { floating_dust: { enabled: true, count: 35 } }
        }
      ]
    });

    const sc2 = makeSceneConfig('SC002', {
      skyRel: 'assets/sky_sc2.png',
      heroRel: 'assets/hero_lancer.png',
      heroId: 'LANCER',
      shots: [{
        shot_id: 'SH001',
        start_sec: 0,
        duration_sec: 2 / 24, // 2 frames
        camera: { initial: { panX: -15 }, keyframes: [{ t: 0, value: { panX: -15 } }, { t: 2 / 24, value: { panX: 15 } }] },
        atmosphere: { wind_particles: { enabled: true, count: 30 } }
      }]
    });

    const renderer = new DeterministicRenderer({
      projectId: 'proj_m5_seq',
      projectRoot: tmpProj,
      outputDir: path.join(tmpProj, 'output'),
      width: 640,
      height: 360,
      fps: 24,
      disposeBetweenShots: true
    });

    try {
      await renderer.prepare(sc1);

      // Interrupt SH001 after 2 of 4 frames
      const partial = await renderer.renderShot('SH001', { maxFrames: 2, resume: true });
      assert.equal(partial.status, 'in_progress');
      assert.equal(partial.renderedCount, 2);
      const frame1Path = path.join(partial.shotDir, 'frame_000001.png');
      const mtimeBeforeResume = fs.statSync(frame1Path, { bigint: true }).mtimeNs;

      // Resume SH001 -> skips valid frames 0 & 1 and finishes frames 2 & 3!
      const resumed = await renderer.renderShot('SH001', { resume: true });
      assert.equal(resumed.status, 'completed');
      assert.equal(resumed.skippedResumeCount, 2);
      assert.equal(resumed.renderedCount, 2);
      assert.equal(fs.statSync(frame1Path, { bigint: true }).mtimeNs, mtimeBeforeResume, 'Completed frame 1 must not be overwritten during resume');
      assert.ok(fs.existsSync(path.join(resumed.shotDir, 'qc_report.json')));
      assert.equal(resumed.qcReport.status, 'pass');

      // Render multi-scene sequence -> SC001 skips completed SH001 cleanly and completes SH002 + independent SC002!
      const seqResult = await renderer.renderSequence([sc1, sc2], { resume: true });
      assert.equal(seqResult.sceneCount, 2);
      assert.equal(seqResult.scenes[0].status, 'completed');
      assert.equal(seqResult.scenes[1].status, 'completed');
      assert.ok(fs.existsSync(seqResult.scenes[0].manifestPath));
      assert.ok(fs.existsSync(seqResult.scenes[1].qcPath));

      // Verify SC001 vs SC002 artwork isolation via center hero pixels (Gold Saber vs Cyan Lancer)
      const fSc1 = decodePngRgba(path.join(tmpProj, 'output/proj_m5_seq/SC001/SH002/frame_000005.png'));
      const fSc2 = decodePngRgba(path.join(tmpProj, 'output/proj_m5_seq/SC002/SH001/frame_000001.png'));
      const pxCenter = (d) => {
        const o = (180 * d.width + 320) * 4;
        return [d.rgba[o], d.rgba[o + 1], d.rgba[o + 2]];
      };
      const c1 = pxCenter(fSc1);
      const c2 = pxCenter(fSc2);
      assert.ok(c1[0] > c1[2] + 60, `SC001 hero should be warm gold, got ${c1}`);
      assert.ok(c2[2] > c2[0] + 60, `SC002 hero should be cyan/blue, got ${c2}`);

      await renderer.dispose();
      assert.equal(getActiveWebGLContextCount(), 0);
    } finally {
      await renderer.dispose();
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });

  it('measures controlled performance across 640x360, 1280x720, and 1920x1080 without leaking resources', async () => {
    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m5-perf-'));
    writeSampleProjectAssets(tmpProj);
    const benchmarks = [];

    try {
      const tiers = [
        { width: 640, height: 360, frames: 4 },
        { width: 1280, height: 720, frames: 3 },
        { width: 1920, height: 1080, frames: 2 }
      ];

      for (const tier of tiers) {
        const renderer = new DeterministicRenderer({
          projectId: `perf_${tier.width}`,
          projectRoot: tmpProj,
          outputDir: path.join(tmpProj, 'output'),
          width: tier.width,
          height: tier.height,
          fps: 24,
          postProcessing: true
        });
        const sc = makeSceneConfig('SC_PERF', {
          skyRel: 'assets/sky_sc1.png',
          heroRel: 'assets/hero_saber.png',
          heroId: 'SABER',
          shots: [{
            shot_id: 'SH001',
            start_sec: 0,
            duration_sec: tier.frames / 24,
            camera: { initial: { panX: 0 }, keyframes: [{ t: 0, value: { panX: 0 } }, { t: tier.frames / 24, value: { panX: 40 } }] },
            atmosphere: { rain: { enabled: true, count: 50 }, bloom_prep: { enabled: true, strength: 0.6 }, atmospheric_fog: { enabled: true, density: 0.35 } }
          }]
        });

        sc.width = tier.width;
        sc.height = tier.height;
        sc.layers[0].boxWidth = tier.width * 2;
        sc.layers[0].boxHeight = tier.height * 2;

        try {
          await renderer.prepare(sc);
          const shotRes = await renderer.renderShot('SH001', { overwrite: true });
          assert.equal(shotRes.status, 'completed');
          assert.equal(shotRes.qcReport.status, 'pass', JSON.stringify(shotRes.qcReport.warnings));
          const snap = renderer.getResourceSnapshot();
          benchmarks.push({ res: `${tier.width}x${tier.height}`, ...snap });
        } finally {
          await renderer.dispose();
        }
        assert.equal(getActiveWebGLContextCount(), 0);
      }

      assert.equal(benchmarks.length, 3);
      for (const b of benchmarks) {
        assert.ok(b.avgFrameRenderMs > 0);
        assert.ok(b.peakRssMb > 0);
      }
      console.log('MILESTONE_5_PERF_BENCHMARK=' + JSON.stringify(benchmarks));
    } finally {
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });
});
