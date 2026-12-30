import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  DeterministicRenderer,
  EdlTimeline,
  AudioTimelineEngine,
  SynchronizedTimeline,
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
function writeWav48k(filePath, durationFrames, hz) {
  const totalSamples = durationFrames * 2000;
  const buf = Buffer.alloc(44 + totalSamples * 4);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + totalSamples * 4, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(48000, 24);
  buf.writeUInt32LE(48000 * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(totalSamples * 4, 40);
  for (let s = 0; s < totalSamples; s++) {
    const v = Math.round(Math.sin((2 * Math.PI * hz * s) / 48000) * 12000);
    buf.writeInt16LE(v, 44 + s * 4);
    buf.writeInt16LE(v, 44 + s * 4 + 2);
  }
  fs.writeFileSync(filePath, buf);
}

describe('Milestone 6 — End-to-End EDL + Transitions + 48kHz Audio Sync Chromium Integration Test', () => {
  it('renders a multi-scene EDL with cross-dissolve transition, 48kHz synced audio, strict 1-WebGL-context discipline, and passing QC', async () => {
    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m6-e2e-'));
    const assetsDir = path.join(tmpProj, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });

    fs.writeFileSync(path.join(assetsDir, 'bg_sc1.png'), makeSolidPng(160, 90, 20, 56, 130, 255));
    fs.writeFileSync(path.join(assetsDir, 'hero_sc1.png'), makeSolidPng(120, 180, 240, 195, 75, 255));
    fs.writeFileSync(path.join(assetsDir, 'bg_sc2.png'), makeSolidPng(160, 90, 105, 36, 118, 255));
    fs.writeFileSync(path.join(assetsDir, 'hero_sc2.png'), makeSolidPng(120, 180, 75, 215, 235, 255));
    writeWav48k(path.join(assetsDir, 'voice_line.wav'), 8, 360);
    writeWav48k(path.join(assetsDir, 'sfx_transition.wav'), 6, 780);
    writeWav48k(path.join(assetsDir, 'music_bed.wav'), 12, 220);

    const sc1 = {
      scene_id: 'SC001',
      title: 'Saber Harbor Opening',
      duration_sec: 1,
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC001',
        start_sec: 0,
        duration_sec: 1,
        shot_type: 'wide',
        camera_angle: 'eye_level',
        camera_movement: 'dolly_in',
        composition: {},
        camera: {
          initial: { panX: -10, dollyZ: 0 },
          keyframes: [{ t: 0, value: { panX: -10, dollyZ: 0 } }, { t: 1, value: { panX: 30, dollyZ: 6 } }]
        },
        character_positioning: [
          { character_id: 'SABER', asset_id: 'AST_SABER', file_path: 'assets/hero_sc1.png', depthZ: 0, boxWidth: 160, boxHeight: 200, fit: 'contain' }
        ],
        lighting: { key: 'moonlight' },
        atmosphere: { rain: { enabled: true, count: 40 }, atmospheric_fog: { enabled: true, density: 0.3 } },
        animation: {},
        transition: { type: 'cross_dissolve', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'Scene 1'
      }],
      layers: [
        { id: 'sc1_bg', type: 'background_plate', assetId: 'AST_BG1', filePath: 'assets/bg_sc1.png', zIndex: 5, depthZ: -30, boxWidth: 1280, boxHeight: 720, fit: 'cover' }
      ],
      camera: {},
      lighting: {},
      effects: { seed: 11 },
      audio: {}
    };

    const sc2 = {
      scene_id: 'SC002',
      title: 'Lancer Counter Response',
      duration_sec: 1,
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC002',
        start_sec: 0,
        duration_sec: 1,
        shot_type: 'medium',
        camera_angle: 'low_angle',
        camera_movement: 'pan_right',
        composition: {},
        camera: {
          initial: { panX: -20, dollyZ: 2 },
          keyframes: [{ t: 0, value: { panX: -20, dollyZ: 2 } }, { t: 1, value: { panX: 25, dollyZ: 5 } }]
        },
        character_positioning: [
          { character_id: 'LANCER', asset_id: 'AST_LANCER', file_path: 'assets/hero_sc2.png', depthZ: 0, boxWidth: 160, boxHeight: 200, fit: 'contain' }
        ],
        lighting: { key: 'harbor_sodium' },
        atmosphere: { floating_dust: { enabled: true, count: 30 } },
        animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'Scene 2'
      }],
      layers: [
        { id: 'sc2_bg', type: 'background_plate', assetId: 'AST_BG2', filePath: 'assets/bg_sc2.png', zIndex: 5, depthZ: -30, boxWidth: 1280, boxHeight: 720, fit: 'cover' }
      ],
      camera: {},
      lighting: {},
      effects: { seed: 22 },
      audio: {}
    };

    // Total timeline: 8f + 8f with 4f cross_dissolve overlap -> exact 12 frames = 24,000 samples @ 48 kHz
    const edl = new EdlTimeline({
      edlId: 'EDL_HARBOR',
      projectId: 'proj_m6_e2e',
      fps: 24,
      sceneOrder: ['SC001', 'SC002'],
      clips: [
        { clipId: 'CLIP_A', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 8 },
        { clipId: 'CLIP_B', sceneId: 'SC002', shotId: 'SH001', inFrame: 2, outFrame: 10, transitionIn: { type: 'cross_dissolve', durationFrames: 4 } }
      ]
    });
    assert.equal(edl.totalFrames, 12);

    const audio = new AudioTimelineEngine({ fps: 24, sampleRate: 48000, baseDir: tmpProj });
    audio.addTrack({
      trackId: 'DLG',
      type: 'dialogue',
      order: 0,
      gain: 0.9,
      clips: [{ clipId: 'V1', filePath: 'assets/voice_line.wav', startFrame: 0, durationFrames: 6, fadeOutFrames: 1 }]
    });
    audio.addTrack({
      trackId: 'SFX',
      type: 'sfx',
      order: 1,
      gain: 0.75,
      clips: [{ clipId: 'SX1', filePath: 'assets/sfx_transition.wav', startFrame: 4, durationFrames: 4 }]
    });
    audio.addTrack({
      trackId: 'BGM',
      type: 'music',
      order: 2,
      gain: 0.5,
      clips: [{ clipId: 'BG1', filePath: 'assets/music_bed.wav', startFrame: 0, durationFrames: 12, fadeOutFrames: 2 }]
    });

    const sync = new SynchronizedTimeline({ edl, audio });

    const renderer = new DeterministicRenderer({
      projectId: 'proj_m6_e2e',
      projectRoot: tmpProj,
      outputDir: path.join(tmpProj, 'output'),
      width: 640,
      height: 360,
      fps: 24
    });

    const sceneMap = new Map([['SC001', sc1], ['SC002', sc2]]);

    try {
      const tStart = performance.now();
      const res = await renderer.renderEdlSequence(sync, sceneMap, { validateDurationMatch: true });
      const totalMs = Number((performance.now() - tStart).toFixed(2));

      assert.equal(res.status, 'completed');
      assert.equal(res.totalFrames, 12);
      assert.equal(res.qcReport.status, 'pass');
      assert.equal(res.qcReport.summary.blockingErrorCount, 0);
      assert.equal(res.masterAudio.sampleRate, 48000);
      assert.equal(res.masterAudio.totalSamples, 12 * 2000);
      assert.equal(getActiveWebGLContextCount(), 0);

      // Verify genuine blended pixel transition across overlapping frames [4, 5, 6, 7]:
      // At frame 1 (pure SC001): center Hero is gold (R > B); frame 6 (dissolve p=0.667): transitions toward cyan; frame 10 (pure SC002): cyan (B > R)!
      const fPureA = decodePngRgba(path.join(res.shotDir, 'frame_000002.png'));
      const fBlend = decodePngRgba(path.join(res.shotDir, 'frame_000007.png'));
      const fPureB = decodePngRgba(path.join(res.shotDir, 'frame_000011.png'));
      const midPx = (d) => {
        const o = (180 * d.width + 320) * 4;
        return [d.rgba[o], d.rgba[o + 1], d.rgba[o + 2]];
      };
      const cA = midPx(fPureA);
      const cBlend = midPx(fBlend);
      const cB = midPx(fPureB);

      assert.ok(cA[0] > cA[2] + 50, `Expected SC001 gold hero at frame 1, got ${cA}`);
      assert.ok(cB[2] > cB[0] + 50, `Expected SC002 cyan hero at frame 10, got ${cB}`);
      assert.ok(cBlend[2] > cA[2] + 40 && cBlend[0] > cB[0] + 20, `Expected genuine blended midpoint between gold & cyan at frame 6, got ${cBlend}`);

      const perfSnap = renderer.getResourceSnapshot();
      console.log('MILESTONE_6_E2E_PERF=' + JSON.stringify({ totalMs, ...perfSnap }));

      await renderer.dispose();
      assert.equal(getActiveWebGLContextCount(), 0);
    } finally {
      await renderer.dispose();
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });
});
