import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  createProject,
  registerScene,
  encodePngRgba,
  generateVisemeTrackFromText,
  applyManualVisemeEdits,
  DeterministicRenderer,
  AudioTimelineEngine,
  SynchronizedTimeline,
  EdlTimeline,
  ProductionExporter,
  DEFAULT_AUDIO_SAMPLE_RATE
} from '../../engine/index.js';
import { startStudioServer } from '../../studio/server/studio-server.js';

function writeSineWav(filePath, durationSec, freqHz, amplitude = 0.35, sampleRate = DEFAULT_AUDIO_SAMPLE_RATE) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const totalSamples = Math.round(durationSec * sampleRate);
  const channels = 2;
  const blockAlign = channels * 2;
  const dataSize = totalSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * blockAlign, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < totalSamples; i++) {
    const s = Math.sin(2 * Math.PI * freqHz * (i / sampleRate)) * amplitude;
    const i16 = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    const off = 44 + i * blockAlign;
    buf.writeInt16LE(i16, off);
    buf.writeInt16LE(i16, off + 2);
  }
  fs.writeFileSync(filePath, buf);
}

async function reqJson(baseUrl, pathname, method = 'GET', body = null) {
  return await new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(url, {
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, body: text ? JSON.parse(text) : {} });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('Milestone 9.5 — Chromium FacialRig2D + VisemeTrack Render, Non-Sequential Seek, Muxed MP4 & Studio Lipsync Undo/Redo', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m95-e2e-'));
  const projDir = path.join(tmpRoot, 'project_m95');

  try {
    createProject(projDir, {
      projectId: 'PROJ_M95_E2E',
      title: 'M9.5 Talking Facial Rig E2E',
      width: 640,
      height: 360,
      fps: 24,
      aspectRatio: '16:9',
      codec: 'h264',
      colorSpace: 'bt709'
    });

    const assetsDir = path.join(projDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });

    const bgRgba = new Uint8ClampedArray(640 * 360 * 4);
    for (let y = 0; y < 360; y++) {
      for (let x = 0; x < 640; x++) {
        const o = (y * 640 + x) * 4;
        bgRgba[o] = 36 + Math.round((y / 360) * 35);
        bgRgba[o + 1] = 52 + Math.round((y / 360) * 45);
        bgRgba[o + 2] = 98;
        bgRgba[o + 3] = 255;
      }
    }
    fs.writeFileSync(path.join(assetsDir, 'bg_sky.png'), encodePngRgba(640, 360, bgRgba));

    const headRgba = new Uint8ClampedArray(180 * 180 * 4);
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 180; x++) {
        const dx = x - 90;
        const dy = y - 90;
        if (dx * dx + dy * dy <= 78 * 78) {
          const o = (y * 180 + x) * 4;
          headRgba[o] = 247;
          headRgba[o + 1] = 216;
          headRgba[o + 2] = 194;
          headRgba[o + 3] = 255;
        }
      }
    }
    fs.writeFileSync(path.join(assetsDir, 'head_plate.png'), encodePngRgba(180, 180, headRgba));

    const bgmWav = path.join(projDir, 'audio', 'bgm.wav');
    const dlgWav = path.join(projDir, 'audio', 'voice.wav');
    writeSineWav(bgmWav, 1.0, 196, 0.3);
    writeSineWav(dlgWav, 0.75, 440, 0.45);

    let visemeTrack = generateVisemeTrackFromText({
      text: 'Hello world!',
      language: 'en',
      trackId: 'VISEME_HERO_01',
      startFrame: 0,
      durationFrames: 24,
      fps: 24,
      minHoldFrames: 2
    });
    // Explicit locked shapes on diagnostic frames
    visemeTrack = applyManualVisemeEdits(visemeTrack, [
      { startFrame: 4, endFrame: 8, viseme: 'A', locked: true },
      { startFrame: 12, endFrame: 16, viseme: 'O', locked: true },
      { startFrame: 18, endFrame: 24, viseme: 'X', locked: true }
    ]);

    const rigSpec = {
      rigId: 'RIG_FACE_HERO',
      width: 640,
      height: 360,
      skeleton: {
        bones: [
          { id: 'root', parent: null, x: 320, y: 200, length: 0 },
          { id: 'head', parent: 'root', x: 0, y: -20, length: 90 }
        ],
        sockets: [
          { id: 'head_center', boneId: 'head', x: 0, y: 0, rotationDeg: 0 }
        ]
      },
      slots: [
        {
          slotId: 'head_base',
          socketId: 'head_center',
          src: 'assets/head_plate.png',
          width: 180,
          height: 180,
          pivotX: 0.5,
          pivotY: 0.5,
          zIndex: 10
        }
      ],
      facialRig: {
        facialRigId: 'FACIAL_HERO',
        headBoneId: 'head',
        headSocketId: 'head_center',
        zIndexBase: 25,
        defaultExpression: 'neutral',
        eyes: {
          left: { offsetX: -32, offsetY: -12, scleraWidth: 38, scleraHeight: 24, irisWidth: 20, irisHeight: 20, maxGazeX: 10, maxGazeY: 5, irisColor: '#1f6ec4' },
          right: { offsetX: 32, offsetY: -12, scleraWidth: 38, scleraHeight: 24, irisWidth: 20, irisHeight: 20, maxGazeX: 10, maxGazeY: 5, irisColor: '#1f6ec4' }
        },
        brows: {
          left: { offsetX: -32, offsetY: -34, width: 34, height: 7 },
          right: { offsetX: 32, offsetY: -34, width: 34, height: 7 }
        },
        mouth: { offsetX: 0, offsetY: 34, width: 42, height: 24, defaultViseme: 'X' },
        blink: { enabled: false },
        blinkOverrides: [{ startFrame: 9, durationFrames: 3, eyeOpen: 0 }],
        expressionTrack: [
          { frame: 0, expression: 'neutral', weight: 1, easing: 'linear' },
          { frame: 12, expression: 'happy', weight: 1, easing: 'linear' },
          { frame: 20, expression: 'surprised', weight: 1, easing: 'linear' }
        ],
        gazeTrack: [
          { frame: 0, x: -0.9, y: 0, easing: 'stepped' },
          { frame: 12, x: 0.9, y: 0, easing: 'stepped' }
        ],
        visemeTrack
      }
    };

    const sceneCfg = {
      scene_id: 'SC001',
      title: 'Talking Face Shot',
      duration_sec: 1.0,
      fps: 24,
      width: 640,
      height: 360,
      camera: { initial: { zoom: 1, panX: 0, panY: 0 }, keyframes: [] },
      lighting: {},
      effects: {},
      audio: {},
      layers: [
        { id: 'bg', type: 'background_plate', src: 'assets/bg_sky.png', zIndex: 1, depthZ: -120, fit: 'cover' },
        {
          id: 'hero_face',
          type: 'character_rig_2d',
          stage: 'characters',
          rigSpec,
          boxWidth: 640,
          boxHeight: 360,
          zIndex: 40,
          depthZ: 0,
          keyframes: [
            { frame: 0, easing: 'linear', value: { rigPose: { bones: { head: { rotationDeg: -4 } } } } },
            { frame: 23, easing: 'linear', value: { rigPose: { bones: { head: { rotationDeg: 4 } } } } }
          ]
        }
      ],
      shots: [
        {
          shot_id: 'SH001',
          scene_id: 'SC001',
          start_sec: 0,
          duration_sec: 1.0,
          shot_type: 'close_up',
          camera_angle: 'eye_level',
          camera_movement: 'static',
          composition: {},
          lighting: {},
          atmosphere: {},
          animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 },
          audio: {},
          emotional_purpose: 'M9.5 talking facial rig proof'
        }
      ]
    };
    registerScene(projDir, sceneCfg);

    // 1. Render frames in Chromium with non-sequential seek invariant check
    const framesDir = path.join(projDir, 'renders', 'SC001_frames');
    const renderer = new DeterministicRenderer({ projectRoot: projDir, outputDir: framesDir, width: 640, height: 360, fps: 24 });
    await renderer.initialize();
    try {
      await renderer.prepare('SC001');
      const f05 = await renderer.renderFrame(5, { label: 'f05' });
      const f10 = await renderer.renderFrame(10, { label: 'f10' });
      const f12 = await renderer.renderFrame(12, { label: 'f12' });
      const audit = await renderer._page.evaluate(() => window.__ACS.stage.getStageAudit());
      assert.equal(audit.rigLayers.length, 1);
      assert.equal(audit.rigLayers[0].facialState.activeViseme, 'O');
      assert.equal(audit.rigLayers[0].facialState.visemeLocked, true);

      // Re-seek non-sequentially from frame 18 back to frame 12 -> byte-identical SHA-256
      await renderer.renderFrame(18, { label: 'f18' });
      const f12Replay = await renderer.renderFrame(12, { label: 'f12_replay' });
      assert.equal(f12.sha256, f12Replay.sha256, 'Non-sequential re-seek of frame 12 is byte-identical in Chromium');
      assert.notEqual(f10.sha256, f05.sha256, 'Blink/gaze/viseme frames produce distinct output');
      assert.notEqual(f12.sha256, f05.sha256, 'Locked viseme O + right gaze vs A + left gaze is distinct');
      const previewDir = path.resolve(import.meta.dirname, '..', '..', 'previews', 'm9_5_acceptance');
      fs.mkdirSync(previewDir, { recursive: true });
      fs.writeFileSync(path.join(previewDir, 'm9_5_f05_viseme_a.png'), f05.pngBuffer);
      fs.writeFileSync(path.join(previewDir, 'm9_5_f10_blink.png'), f10.pngBuffer);
      fs.writeFileSync(path.join(previewDir, 'm9_5_f12_viseme_o.png'), f12.pngBuffer);
    } finally {
      await renderer.dispose();
    }

    // 2. Mix 48kHz WAV with dialogue-triggered music ducking & export muxed H.264 MP4 via ProductionExporter
    const audioEngine = new AudioTimelineEngine({
      sampleRate: 48000,
      fps: 24,
      baseDir: projDir,
      ducking: { enabled: true, duckGainDb: -10, attackFrames: 2, releaseFrames: 4 }
    });
    audioEngine.addTrack({
      trackId: 'bgm',
      type: 'music',
      clips: [{ clipId: 'bgm_clip', filePath: 'audio/bgm.wav', startFrame: 0, inFrame: 0, durationFrames: 24 }]
    });
    audioEngine.addTrack({
      trackId: 'dlg',
      type: 'dialogue',
      clips: [{ clipId: 'dlg_clip', filePath: 'audio/voice.wav', startFrame: 2, inFrame: 0, durationFrames: 18 }]
    });

    const edl = new EdlTimeline({
      edlId: 'EDL_M95',
      projectId: 'PROJ_M95_E2E',
      fps: 24,
      clips: [{ clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 24 }]
    });
    const sync = new SynchronizedTimeline({ edl, audio: audioEngine });
    const exporter = new ProductionExporter();
    const mp4Path = path.join(projDir, 'output', 'm95_talking.mp4');
    const expRes = await exporter.exportSequence({
      syncOrEdl: sync,
      sceneResolver: new Map([['SC001', sceneCfg]]),
      projectId: 'PROJ_M95_E2E',
      projectRoot: projDir,
      outputDir: path.join(projDir, 'renders', 'export_frames'),
      finalOutPath: mp4Path,
      codec: 'h264',
      width: 640,
      height: 360,
      validateDurationMatch: true
    });
    assert.equal(expRes.status, 'completed');
    assert.equal(expRes.qcReport.status, 'pass', 'Muxed H.264 MP4 with ducked dialogue audio passes ExportQualityValidator');
    assert.equal(expRes.qcReport.videoStream.frames, 24);
    assert.equal(expRes.qcReport.audioStream.sampleRate, 48000);
    assert.ok(fs.existsSync(mp4Path));

    // 3. Exercise Studio /api/lipsync/mutate + Undo/Redo
    const studio = await startStudioServer({ projectRoot: projDir, port: 0 });
    const baseUrl = studio.url;
    try {
      const editRes = await reqJson(baseUrl, '/api/lipsync/mutate', 'POST', {
        sceneId: 'SC001',
        shotId: 'SH001',
        action: 'edit_range',
        startFrame: 12,
        endFrame: 16,
        viseme: 'U',
        locked: true
      });
      assert.equal(editRes.status, 200);
      assert.ok(editRes.body.visemeTrack.events.some(e => e.startFrame === 12 && e.endFrame === 16 && e.viseme === 'U'));

      const undoRes = await reqJson(baseUrl, '/api/history/undo', 'POST', {});
      assert.equal(undoRes.status, 200);
      assert.equal(undoRes.body.summary.canRedo, true);

      const afterUndo = await reqJson(baseUrl, '/api/lipsync?sceneId=SC001&shotId=SH001');
      assert.ok(afterUndo.body.visemeTrack.events.some(e => e.startFrame === 12 && e.endFrame === 16 && e.viseme === 'O'));

      const redoRes = await reqJson(baseUrl, '/api/history/redo', 'POST', {});
      assert.equal(redoRes.status, 200);
      const afterRedo = await reqJson(baseUrl, '/api/lipsync?sceneId=SC001&shotId=SH001');
      assert.ok(afterRedo.body.visemeTrack.events.some(e => e.startFrame === 12 && e.endFrame === 16 && e.viseme === 'U'));
    } finally {
      await studio.close();
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
