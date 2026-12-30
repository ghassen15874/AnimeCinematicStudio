import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ProductionExporter,
  ExportQualityValidator,
  inspectFfmpegCapabilities,
  EdlTimeline,
  AudioTimelineEngine,
  SynchronizedTimeline,
  getActiveWebGLContextCount
} from '../../engine/index.js';

const execFileAsync = promisify(execFile);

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
function makeSolidPng(w, h, r, g, b, a = 255) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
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
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + totalSamples * 4, 4);
  buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(48000 * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(totalSamples * 4, 40);
  for (let s = 0; s < totalSamples; s++) {
    const v = Math.round(Math.sin((2 * Math.PI * hz * s) / 48000) * 10000);
    buf.writeInt16LE(v, 44 + s * 4);
    buf.writeInt16LE(v, 44 + s * 4 + 2);
  }
  fs.writeFileSync(filePath, buf);
}

describe('Milestone 7 — ProductionExporter (H.264 / H.265) & ExportQualityValidator Tests', () => {
  it('validates FFmpeg encoders upfront, enforces 4K safety cap, exports resumed H.264 + H.265 MP4s, and passes Export QC', async () => {
    const caps = await inspectFfmpegCapabilities();
    assert.equal(caps.available, true);
    assert.equal(caps.encoders.libx264, true);
    assert.equal(caps.encoders.libx265, true);
    assert.equal(caps.encoders.aac, true);

    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m7-exp-'));
    const assetsDir = path.join(tmpProj, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(assetsDir, 'bg1.png'), makeSolidPng(160, 90, 22, 58, 134, 255));
    fs.writeFileSync(path.join(assetsDir, 'hero1.png'), makeSolidPng(120, 180, 238, 194, 72, 255));
    fs.writeFileSync(path.join(assetsDir, 'bg2.png'), makeSolidPng(160, 90, 108, 38, 120, 255));
    fs.writeFileSync(path.join(assetsDir, 'hero2.png'), makeSolidPng(120, 180, 72, 212, 236, 255));
    writeWav48k(path.join(assetsDir, 'audio_12f.wav'), 12, 440);

    const mkScene = (sceneId, bg, hero) => ({
      scene_id: sceneId,
      title: sceneId,
      duration_sec: 1,
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001', scene_id: sceneId, start_sec: 0, duration_sec: 1,
        shot_type: 'wide', camera_angle: 'eye_level', camera_movement: 'pan_right',
        composition: {},
        camera: { initial: { panX: -10 }, keyframes: [{ t: 0, value: { panX: -10 } }, { t: 1, value: { panX: 30 } }] },
        character_positioning: [{ character_id: 'HERO', asset_id: `AST_${sceneId}_H`, file_path: hero, depthZ: 0, boxWidth: 180, boxHeight: 210, fit: 'contain' }],
        lighting: {}, atmosphere: { atmospheric_fog: { enabled: true, density: 0.3 } }, animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 }, audio: {}, emotional_purpose: 'Export test'
      }],
      layers: [{ id: `${sceneId}_bg`, type: 'background_plate', assetId: `AST_${sceneId}_BG`, filePath: bg, zIndex: 5, depthZ: -30, boxWidth: 1280, boxHeight: 720, fit: 'cover' }],
      camera: {}, lighting: {}, effects: { seed: 5 }, audio: {}
    });

    const sceneMap = new Map([
      ['SC001', mkScene('SC001', 'assets/bg1.png', 'assets/hero1.png')],
      ['SC002', mkScene('SC002', 'assets/bg2.png', 'assets/hero2.png')]
    ]);

    const edl = new EdlTimeline({
      edlId: 'EDL_EXPORT_M7',
      projectId: 'proj_m7',
      fps: 24,
      clips: [
        { clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 8 },
        { clipId: 'C2', sceneId: 'SC002', shotId: 'SH001', inFrame: 0, outFrame: 8, transitionIn: { type: 'cross_dissolve', durationFrames: 4 } }
      ]
    });
    const audio = new AudioTimelineEngine({ fps: 24, sampleRate: 48000, baseDir: tmpProj });
    audio.addTrack({
      trackId: 'BGM',
      type: 'music',
      clips: [{ clipId: 'A1', filePath: 'assets/audio_12f.wav', startFrame: 0, durationFrames: 12, fadeOutFrames: 2 }]
    });
    const sync = new SynchronizedTimeline({ edl, audio });

    const exporter = new ProductionExporter();

    try {
      // 1. Enforce Milestone 7 4K safety block
      await assert.rejects(() => exporter.exportSequence({
        syncOrEdl: sync,
        sceneResolver: sceneMap,
        projectId: 'proj_m7',
        projectRoot: tmpProj,
        outputDir: path.join(tmpProj, 'renders'),
        finalOutPath: path.join(tmpProj, 'final', 'blocked_4k.mp4'),
        width: 3840,
        height: 2160
      }), (err) => err.code === 'RESOURCE_SAFETY_LIMIT');

      // 2. Partial interrupted export (5 of 12 frames) followed by seamless resume + H.264 mux + QC
      const h264Path = path.join(tmpProj, 'final', 'test_640x360_h264.mp4');
      const partialRes = await exporter.exportSequence({
        syncOrEdl: sync,
        sceneResolver: sceneMap,
        projectId: 'proj_m7',
        projectRoot: tmpProj,
        outputDir: path.join(tmpProj, 'renders'),
        finalOutPath: h264Path,
        codec: 'h264',
        width: 640,
        height: 360,
        maxFrames: 5
      });
      assert.equal(partialRes.status, 'in_progress');
      assert.equal(partialRes.renderResult.renderedCount, 5);
      assert.equal(fs.existsSync(h264Path), false);

      const phases = [];
      const h264Res = await exporter.exportSequence({
        syncOrEdl: sync,
        sceneResolver: sceneMap,
        projectId: 'proj_m7',
        projectRoot: tmpProj,
        outputDir: path.join(tmpProj, 'renders'),
        finalOutPath: h264Path,
        codec: 'h264',
        width: 640,
        height: 360,
        resume: true,
        validateDurationMatch: true,
        onProgress: (ev) => phases.push(ev.phase)
      });

      assert.equal(h264Res.status, 'completed');
      assert.equal(h264Res.renderResult.skippedResumeCount, 5);
      assert.equal(h264Res.renderResult.renderedCount, 7);
      assert.ok(fs.existsSync(h264Path));
      assert.ok(fs.existsSync(h264Res.manifestPath));
      assert.ok(fs.existsSync(h264Res.qcPath));
      assert.equal(h264Res.qcReport.status, 'pass');
      assert.equal(h264Res.qcReport.videoStream.codec, 'h264');
      assert.equal(h264Res.qcReport.videoStream.width, 640);
      assert.equal(h264Res.qcReport.videoStream.height, 360);
      assert.equal(h264Res.qcReport.videoStream.frames, 12);
      assert.equal(h264Res.qcReport.audioStream.codec, 'aac');
      assert.equal(h264Res.qcReport.audioStream.sampleRate, 48000);
      assert.equal(h264Res.qcReport.decodeErrorCount, 0);
      assert.ok(phases.includes('muxing_ffmpeg') && phases.includes('validating_output') && phases.includes('completed'));

      // 3. Controlled 1280x720 H.265 (HEVC) short export (6 frames) + QC
      const shortEdl = new EdlTimeline({
        edlId: 'EDL_720_H265',
        projectId: 'proj_m7',
        fps: 24,
        clips: [{ clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 6 }]
      });
      const shortAudio = new AudioTimelineEngine({ fps: 24, sampleRate: 48000, baseDir: tmpProj });
      shortAudio.addTrack({
        trackId: 'BGM', type: 'music',
        clips: [{ clipId: 'A1', filePath: 'assets/audio_12f.wav', startFrame: 0, durationFrames: 6 }]
      });
      const h265Path = path.join(tmpProj, 'final', 'test_1280x720_h265.mp4');
      const h265Res = await exporter.exportSequence({
        syncOrEdl: new SynchronizedTimeline({ edl: shortEdl, audio: shortAudio }),
        sceneResolver: sceneMap,
        projectId: 'proj_m7',
        projectRoot: tmpProj,
        outputDir: path.join(tmpProj, 'renders'),
        finalOutPath: h265Path,
        codec: 'h265',
        width: 1280,
        height: 720,
        validateDurationMatch: true
      });
      assert.equal(h265Res.status, 'completed');
      assert.equal(h265Res.qcReport.status, 'pass');
      assert.equal(h265Res.qcReport.videoStream.codec, 'hevc');
      assert.equal(h265Res.qcReport.videoStream.width, 1280);
      assert.equal(h265Res.qcReport.videoStream.height, 720);
      assert.equal(h265Res.qcReport.videoStream.frames, 6);

      // 4. Negative Export QC test: black silent MP4 fails UNEXPECTED_BLACK_INTERVAL & MISSING_AUDIO_STREAM!
      const badMp4 = path.join(tmpProj, 'final', 'bad_black.mp4');
      await execFileAsync('ffmpeg', [
        '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=24:d=0.5',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', badMp4
      ]);
      const validator = new ExportQualityValidator();
      const badQc = await validator.validate(badMp4, {
        codec: 'h264', width: 640, height: 360, fps: 24, totalFrames: 12, expectAudio: true
      });
      assert.equal(badQc.status, 'fail');
      const badCodes = new Set(badQc.blockingErrors.map(e => e.code));
      assert.ok(badCodes.has('MISSING_AUDIO_STREAM'));
      assert.ok(badCodes.has('UNEXPECTED_BLACK_INTERVAL'));

      assert.equal(getActiveWebGLContextCount(), 0);
    } finally {
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });
});
