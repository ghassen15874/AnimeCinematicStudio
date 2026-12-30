import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  TransitionEngine,
  encodePngRgba,
  decodePngRgba,
  resolveShotCinematography,
  CameraController,
  computeDepthOfFieldBlur,
  evaluateShakeImpulses,
  SceneComposition,
  EdlTimeline,
  AudioTimelineEngine,
  SynchronizedTimeline,
  ProductionExporter,
  DeterministicRenderer,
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
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const cb = Buffer.alloc(4); cb.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, cb]);
}
function encodeArtPng(w, h, fn) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = fn(x, y, w, h);
      const p = row + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a;
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
function writeWav48k(filePath, durationFrames, hz, gain = 0.4) {
  const totalSamples = durationFrames * 2000;
  const buf = Buffer.alloc(44 + totalSamples * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + totalSamples * 4, 4);
  buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(48000 * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(totalSamples * 4, 40);
  for (let s = 0; s < totalSamples; s++) {
    const v = Math.round(Math.sin((2 * Math.PI * hz * s) / 48000) * 32767 * gain);
    buf.writeInt16LE(v, 44 + s * 4);
    buf.writeInt16LE(v, 44 + s * 4 + 2);
  }
  fs.writeFileSync(filePath, buf);
}

function measureImageFidelity(rgba, width, height, region = null) {
  const x0 = region ? Math.max(1, region.x0) : 1;
  const x1 = region ? Math.min(width - 1, region.x1) : width - 1;
  const y0 = region ? Math.max(1, region.y0) : 1;
  const y1 = region ? Math.min(height - 1, region.y1) : height - 1;
  let edgeSum = 0;
  let count = 0;
  let lumaSum = 0;
  let lumaSq = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * width + x) * 4;
      const r = (y * width + (x + 1)) * 4;
      const d = ((y + 1) * width + x) * 4;
      const lC = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
      const lR = 0.2126 * rgba[r] + 0.7152 * rgba[r + 1] + 0.0722 * rgba[r + 2];
      const lD = 0.2126 * rgba[d] + 0.7152 * rgba[d + 1] + 0.0722 * rgba[d + 2];
      edgeSum += Math.abs(lR - lC) + Math.abs(lD - lC);
      lumaSum += lC;
      lumaSq += lC * lC;
      count++;
    }
  }
  const meanLuma = lumaSum / Math.max(1, count);
  return {
    meanEdgeGradient: Number((edgeSum / Math.max(1, count)).toFixed(3)),
    meanLuma: Number(meanLuma.toFixed(3)),
    lumaStdDev: Number(Math.sqrt(Math.max(0, lumaSq / Math.max(1, count) - meanLuma * meanLuma)).toFixed(3))
  };
}

describe('Milestone 8 — Visual Fidelity, Temporal Consistency, Cinematography & Production Benchmarks', () => {
  it('verifies linear-light premultiplied blending, smooth damped shake, and real shot cinematography presets', () => {
    const te = new TransitionEngine();
    const mk = (r, g, b, a = 255) => {
      const arr = new Uint8ClampedArray(64 * 36 * 4);
      for (let i = 0; i < arr.length; i += 4) {
        arr[i] = r; arr[i + 1] = g; arr[i + 2] = b; arr[i + 3] = a;
      }
      return encodePngRgba(64, 36, arr);
    };

    // 1. Linear-light cross_dissolve prevents sRGB gamma sag (old sRGB midpoint [120,120,125] -> brighter linear mix!)
    const blue = mk(0, 50, 230);
    const gold = mk(240, 190, 20);
    const linMid = decodePngRgba(te.composePngBuffers(blue, gold, { type: 'cross_dissolve' }, 0.5));
    assert.ok(linMid.rgba[0] > 165, `Linear midpoint R should avoid sRGB darkening (>165), got ${linMid.rgba[0]}`);
    assert.ok(linMid.rgba[2] > 155, `Linear midpoint B should avoid sRGB darkening (>155), got ${linMid.rgba[2]}`);

    // Premultiplied alpha blending prevents black halo darkening on semi-transparent edges
    const semiRed = mk(255, 40, 40, 128);
    const transparentBlack = mk(0, 0, 0, 0);
    const edgeMix = decodePngRgba(te.composePngBuffers(semiRed, transparentBlack, { type: 'cross_dissolve' }, 0.5));
    assert.ok(edgeMix.rgba[0] >= 250, `Premultiplied alpha must preserve edge color 255, got ${edgeMix.rgba[0]}`);
    assert.equal(edgeMix.rgba[3], 64);

    // 2. Cinematography preset differentiation (wide vs close_up vs extreme_close_up)
    const camWide = resolveShotCinematography({ shot_type: 'wide', camera_movement: 'static', duration_sec: 1 }, 1280, 720);
    const camCU = resolveShotCinematography({ shot_type: 'close_up', camera_movement: 'dolly_in', duration_sec: 1 }, 1280, 720);
    const camECU = resolveShotCinematography({ shot_type: 'extreme_close_up', camera_movement: 'slow_zoom_in', duration_sec: 1 }, 1280, 720);
    assert.ok(camWide.initial.fovDeg > camCU.initial.fovDeg && camCU.initial.fovDeg > camECU.initial.fovDeg);
    assert.ok(camCU.keyframes.length === 2 && camCU.keyframes[1].value.dollyZ > camCU.keyframes[0].value.dollyZ);

    // DOF separation grows tighter under close_up aperture/focalLength
    const bgBlurWide = computeDepthOfFieldBlur(-30, 0, camWide.initial.focusDistance, camWide.initial.aperture, 14, camWide.initial.focalLength);
    const bgBlurCU = computeDepthOfFieldBlur(-30, 0, camCU.initial.focusDistance, camCU.initial.aperture, 14, camCU.initial.focalLength);
    assert.ok(bgBlurCU > bgBlurWide, `Close-up shallow DOF blur (${bgBlurCU}) must exceed wide lens (${bgBlurWide})`);

    // 3. Temporally smooth impulse shake (no harsh discontinuous random flips) + exact repeatability
    const imp = [{ tStart: 0, duration: 0.5, amplitude: 14, rotDeg: 1.0, seed: 33 }];
    const s0 = evaluateShakeImpulses(imp, 2 / 24, 24);
    const s1 = evaluateShakeImpulses(imp, 2.02 / 24, 24);
    const s0Repeat = evaluateShakeImpulses(imp, 2 / 24, 24);
    assert.deepEqual(s0, s0Repeat);
    assert.ok(Math.abs(s1.dx - s0.dx) < 2.5, 'Sub-frame shake displacement must be temporally smooth');
  });

  it('executes full multi-layer painted anime benchmark at 640x360 and 1280x720 with BT.709 H.264 export and measurable quality metrics', async () => {
    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m8-bench-'));
    const assetsDir = path.join(tmpProj, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });

    // 1. Detailed painted twilight anime sky + crisp skyline silhouette BG
    fs.writeFileSync(path.join(assetsDir, 'bg_painted.png'), encodeArtPng(640, 360, (x, y, w, h) => {
      const skyT = y / h;
      let r = Math.round(14 + skyT * 36);
      let g = Math.round(28 + skyT * 48);
      let b = Math.round(88 + (1 - skyT) * 70);
      // Glowing anime crescent/moon highlights at top-right
      if (Math.hypot(x - 490, y - 75) < 28) return [242, 248, 255, 255];
      if (Math.hypot(x - 490, y - 75) < 42) return [150, 190, 245, 255];
      // Crisp horizon cityscape silhouettes
      if (y > 220 && ((x % 48) < 28 || y > 265)) {
        r = 18; g = 24; b = 46;
        if ((x % 48) > 8 && (x % 48) < 18 && (y % 18) > 4 && (y % 18) < 11) return [245, 210, 115, 255];
      }
      return [r, g, b, 255];
    }));

    // 2. Distant bridge/cloud mountain environment (transparent plate at depthZ: -24)
    fs.writeFileSync(path.join(assetsDir, 'env_distant.png'), encodeArtPng(640, 360, (x, y) => {
      const arch = Math.sin(x * 0.04) * 18 + 210;
      if (y > arch && y < 245) return [42, 62, 108, 235];
      return [0, 0, 0, 0];
    }));

    // 3. Transparent Hero anime artwork with crisp dark ink outline + golden armor + bright silver blade
    fs.writeFileSync(path.join(assetsDir, 'char_saber.png'), encodeArtPng(240, 320, (x, y) => {
      const dx = Math.abs(x - 120);
      if (y >= 40 && y <= 280 && dx < 62 - (y - 40) * 0.05) {
        const edge = Math.abs(dx - (62 - (y - 40) * 0.05));
        if (edge < 3 || y < 44) return [18, 20, 32, 255]; // Crisp ink contour
        if (x > 135 && y > 90 && y < 220) return [230, 240, 255, 255]; // Bright sword edge for bloom highlight
        return [238, 188, 68, 255];
      }
      return [0, 0, 0, 0];
    }));

    // 4. Transparent Lancer Hero for Scene 2 transition comparison
    fs.writeFileSync(path.join(assetsDir, 'char_lancer.png'), encodeArtPng(240, 320, (x, y) => {
      const dx = Math.abs(x - 120);
      if (y >= 45 && y <= 285 && dx < 55) {
        if (dx > 51 || y < 49) return [16, 18, 30, 255];
        return [72, 208, 238, 255];
      }
      return [0, 0, 0, 0];
    }));

    // 5. Foreground SVG silhouette girder/sparks
    fs.writeFileSync(path.join(assetsDir, 'fg_frame.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><path d="M0,305 L640,322 L640,360 L0,360 Z" fill="#181224" opacity="0.92"/><rect x="0" y="302" width="640" height="3" fill="#e84b5f" opacity="0.85"/></svg>');

    writeWav48k(path.join(assetsDir, 'dialogue.wav'), 8, 360, 0.35);
    writeWav48k(path.join(assetsDir, 'music.wav'), 12, 220, 0.25);

    const mkBenchScene = (sceneId, charFile, shotType, cameraMovement) => ({
      scene_id: sceneId,
      title: `${sceneId} Benchmark`,
      duration_sec: 0.5,
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001',
        scene_id: sceneId,
        start_sec: 0,
        duration_sec: 0.5,
        shot_type: shotType,
        camera_angle: 'low_angle',
        camera_movement: cameraMovement,
        composition: {},
        character_positioning: [
          { character_id: 'HERO', asset_id: `AST_${sceneId}_H`, file_path: charFile, depthZ: 0, boxWidth: 160, boxHeight: 220, fit: 'contain', renderQuality: 'smooth' }
        ],
        lighting: { key: 'moonlight', rimColor: 'rgba(130, 210, 255, 0.65)', rimBlurPx: 5 },
        atmosphere: {
          atmospheric_fog: { enabled: true, density: 0.28 },
          light_rays: { enabled: true, intensity: 0.26 },
          floating_dust: { enabled: true, count: 40 },
          bloom_prep: { enabled: true, threshold: 0.7, strength: 0.45 },
          color_grading: { enabled: true, preset: 'cinematic_moonlight' },
          camera_shake: { enabled: true, impulses: [{ tStart: 0.1, duration: 0.25, amplitude: 5, seed: 19 }] }
        },
        animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'Benchmark showcase'
      }],
      layers: [
        { id: `${sceneId}_bg`, type: 'background_plate', assetId: `AST_${sceneId}_BG`, filePath: 'assets/bg_painted.png', zIndex: 5, depthZ: -32, boxWidth: 1280, boxHeight: 720, fit: 'cover' },
        { id: `${sceneId}_env`, type: 'distant_environment', assetId: `AST_${sceneId}_ENV`, filePath: 'assets/env_distant.png', zIndex: 18, depthZ: -20, boxWidth: 960, boxHeight: 540, fit: 'contain' },
        { id: `${sceneId}_fg`, type: 'foreground_element', assetId: `AST_${sceneId}_FG`, filePath: 'assets/fg_frame.svg', zIndex: 80, depthZ: 10, fit: 'cover' }
      ],
      camera: {},
      lighting: {},
      effects: { seed: 42 },
      audio: {}
    });

    const sc1 = mkBenchScene('SC001', 'assets/char_saber.png', 'close_up', 'dolly_in');
    const sc2 = mkBenchScene('SC002', 'assets/char_lancer.png', 'medium', 'pan_right');
    const sceneMap = new Map([['SC001', sc1], ['SC002', sc2]]);

    const edl = new EdlTimeline({
      edlId: 'EDL_M8_BENCH',
      projectId: 'proj_m8_bench',
      fps: 24,
      sceneOrder: ['SC001', 'SC002'],
      clips: [
        { clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 8 },
        { clipId: 'C2', sceneId: 'SC002', shotId: 'SH001', inFrame: 0, outFrame: 8, transitionIn: { type: 'directional_wipe', durationFrames: 4, params: { angleDeg: 25, featherPx: 20 } } }
      ]
    });

    const audio = new AudioTimelineEngine({ fps: 24, sampleRate: 48000, baseDir: tmpProj });
    audio.addTrack({ trackId: 'DLG', type: 'dialogue', clips: [{ clipId: 'D1', filePath: 'assets/dialogue.wav', startFrame: 0, durationFrames: 8 }] });
    audio.addTrack({ trackId: 'MUS', type: 'music', clips: [{ clipId: 'M1', filePath: 'assets/music.wav', startFrame: 0, durationFrames: 12, fadeOutFrames: 2 }] });
    const sync = new SynchronizedTimeline({ edl, audio });

    let detRenderer = null;
    try {
      // 1. Determinism order-independence check at 640x360
      detRenderer = new DeterministicRenderer({
        projectId: 'proj_m8_bench',
        projectRoot: tmpProj,
        outputDir: path.join(tmpProj, 'det_out'),
        width: 640,
        height: 360,
        fps: 24,
        postProcessing: true
      });
      await detRenderer.prepare(sc1);
      const ordA = await detRenderer.renderFrame(3);
      await detRenderer.renderFrame(9);
      await detRenderer.renderFrame(1);
      const ordB = await detRenderer.renderFrame(3);
      assert.equal(ordA.sha256, ordB.sha256, 'Non-sequential frame order must yield byte-identical output');

      const decImg = decodePngRgba(ordA.pngBuffer);
      const imgMetrics = measureImageFidelity(decImg.rgba, decImg.width, decImg.height);
      const heroRoi = measureImageFidelity(decImg.rgba, decImg.width, decImg.height, { x0: 230, x1: 410, y0: 70, y1: 290 });
      const skyRoi = measureImageFidelity(decImg.rgba, decImg.width, decImg.height, { x0: 20, x1: 200, y0: 15, y1: 110 });
      assert.ok(heroRoi.meanEdgeGradient > 2.0, `Expected crisp anime ink/armor edges in Hero ROI, got ${heroRoi.meanEdgeGradient}`);
      assert.ok(heroRoi.meanEdgeGradient > skyRoi.meanEdgeGradient, `Sharp in-focus Hero (${heroRoi.meanEdgeGradient}) should exceed blurred distant sky (${skyRoi.meanEdgeGradient})`);
      assert.ok(imgMetrics.lumaStdDev > 20, `Expected high dynamic range contrast, got ${imgMetrics.lumaStdDev}`);
      await detRenderer.dispose();
      detRenderer = null;

      // 2. Full Controlled Benchmark Exports @ 640x360 and 1280x720 with BT.709 H.264 verification
      const exporter = new ProductionExporter();
      const tierReports = [];
      for (const tier of [{ width: 640, height: 360 }, { width: 1280, height: 720 }]) {
        const outMp4 = path.join(tmpProj, 'final', `bench_${tier.width}x${tier.height}.mp4`);
        const res = await exporter.exportSequence({
          syncOrEdl: sync,
          sceneResolver: sceneMap,
          projectId: `proj_m8_${tier.width}`,
          projectRoot: tmpProj,
          outputDir: path.join(tmpProj, 'renders'),
          finalOutPath: outMp4,
          codec: 'h264',
          width: tier.width,
          height: tier.height,
          postProcessing: true,
          validateDurationMatch: true,
          overwrite: true
        });
        assert.equal(res.status, 'completed');
        assert.equal(res.qcReport.status, 'pass');
        assert.equal(res.qcReport.videoStream.colorSpace, 'bt709');
        assert.equal(res.qcReport.videoStream.colorPrimaries, 'bt709');
        assert.equal(res.qcReport.videoStream.colorTransfer, 'bt709');
        assert.equal(res.qcReport.videoStream.frames, 12);
        assert.equal(res.qcReport.audioStream.sampleRate, 48000);
        tierReports.push({
          res: `${tier.width}x${tier.height}`,
          ...res.performance,
          mp4Bytes: res.qcReport.container.sizeBytes,
          avSyncDeltaSec: res.qcReport.avSyncDeltaSec
        });
      }

      console.log('MILESTONE_8_BENCHMARK=' + JSON.stringify({ imageFidelity640: imgMetrics, heroRoi, skyRoi, exports: tierReports }));
      assert.equal(getActiveWebGLContextCount(), 0);
    } finally {
      await detRenderer?.dispose();
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });
});
