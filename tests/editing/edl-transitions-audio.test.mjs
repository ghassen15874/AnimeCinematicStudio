import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EdlTimeline,
  TransitionEngine,
  TRANSITION_TYPES,
  encodePngRgba,
  AudioTimelineEngine,
  inspectWavStream,
  SynchronizedTimeline,
  SAMPLES_PER_FRAME_24FPS,
  frameToSample,
  QualityControlEngine,
  decodePngRgba,
  validateDocument,
  SCHEMAS
} from '../../engine/index.js';

function writeTestWav(filePath, { sampleRate = 48000, channels = 2, bitsPerSample = 16, durationFrames = 24, toneHz = 440, amplitude = 0.5, audioFormat = 1, truncateBytes = 0 } = {}) {
  const totalSamples = Math.round((durationFrames / 24) * sampleRate);
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const dataSize = totalSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(audioFormat, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  if (audioFormat === 1) {
    for (let s = 0; s < totalSamples; s++) {
      const v = Math.sin((2 * Math.PI * toneHz * s) / sampleRate) * amplitude;
      for (let c = 0; c < channels; c++) {
        const off = 44 + s * blockAlign + c * (bitsPerSample / 8);
        if (bitsPerSample === 16) {
          buf.writeInt16LE(Math.round(v * 32767), off);
        } else if (bitsPerSample === 24) {
          const val24 = Math.round(v * 8388607);
          buf[off] = val24 & 0xff;
          buf[off + 1] = (val24 >> 8) & 0xff;
          buf[off + 2] = (val24 >> 16) & 0xff;
        }
      }
    }
  }

  const out = truncateBytes > 0 ? buf.subarray(0, buf.length - truncateBytes) : buf;
  fs.writeFileSync(filePath, out);
  return { totalSamples, filePath };
}

describe('Milestone 6 — EDL, Cinematic Transitions, Streaming WAV Audio & A/V Sync Unit Tests', () => {
  it('validates multi-scene EDL placement, trimming, in/out points, exact frame accuracy, and invalid boundaries', () => {
    const edl = new EdlTimeline({
      edlId: 'EDL_M6_TEST',
      projectId: 'proj_m6',
      fps: 24,
      sceneOrder: ['SC001', 'SC002'],
      clips: [
        {
          clipId: 'CLIP_01',
          sceneId: 'SC001',
          shotId: 'SH001',
          inFrame: 4,
          outFrame: 24, // 20f [0..20)
          sourceDurationFrames: 48,
          transitionIn: { type: 'fade_from_black', durationFrames: 4 }
        },
        {
          clipId: 'CLIP_02',
          sceneId: 'SC001',
          shotId: 'SH002',
          inFrame: 0,
          durationFrames: 18,
          transitionIn: { type: 'cross_dissolve', durationFrames: 6 } // starts at 20 - 6 = 14, ends 32
        },
        {
          clipId: 'CLIP_03',
          sceneId: 'SC002',
          shotId: 'SH001',
          inFrame: 2,
          outFrame: 20, // 18f
          transitionIn: { type: 'directional_wipe', durationFrames: 6 }, // starts at 32 - 6 = 26, ends 44
          transitionOut: { type: 'fade_to_black', durationFrames: 4 }
        }
      ]
    });

    assert.equal(edl.totalFrames, 44);
    assert.equal(edl.clips[0].timelineStartFrame, 0);
    assert.equal(edl.clips[1].timelineStartFrame, 14);
    assert.equal(edl.clips[1].timelineEndFrame, 32);
    assert.equal(edl.clips[2].timelineStartFrame, 26);
    assert.equal(edl.clips[2].timelineEndFrame, 44);

    // Exact trim & timestamp accuracy
    const f15 = edl.resolveAtFrame(15);
    assert.equal(f15.timestampSec, 15 / 24);
    assert.equal(f15.activeClips.length, 2);
    assert.equal(f15.activeClips[0].localFrame, 19); // inFrame(4) + offset(15)
    assert.equal(f15.activeClips[1].localFrame, 1);  // inFrame(0) + offset(1)
    assert.equal(f15.transition.type, 'cross_dissolve');
    assert.equal(f15.transition.fromClipId, 'CLIP_01');
    assert.equal(f15.transition.toClipId, 'CLIP_02');

    // Schema validation for edl JSON
    const schemaCheck = validateDocument('edl', edl.toJSON());
    assert.equal(schemaCheck.valid, true);

    // Invalid EDL boundary tests
    assert.throws(() => new EdlTimeline({
      clips: [{ clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 10, outFrame: 10 }]
    }), { name: 'ValidationError' });
    assert.throws(() => new EdlTimeline({
      sceneOrder: ['SC001', 'SC002'],
      clips: [
        { clipId: 'C1', sceneId: 'SC002', shotId: 'SH001', inFrame: 0, outFrame: 10 },
        { clipId: 'C2', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 10 }
      ]
    }), { name: 'ValidationError' });
    assert.throws(() => new EdlTimeline({
      clips: [
        { clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 8 },
        { clipId: 'C2', sceneId: 'SC001', shotId: 'SH002', inFrame: 0, outFrame: 10, transitionIn: { type: 'wipe', durationFrames: 12 } }
      ]
    }), { name: 'ValidationError' });
  });

  it('renders all 9 transition types deterministically with exact endpoint frames and prevents unintended black frames', () => {
    const te = new TransitionEngine();
    const qc = new QualityControlEngine();

    const makePlate = (r, g, b, stripeR, stripeG, stripeB) => {
      const rgba = new Uint8ClampedArray(128 * 72 * 4);
      for (let y = 0; y < 72; y++) {
        for (let x = 0; x < 128; x++) {
          const o = (y * 128 + x) * 4;
          const isHero = x >= 40 && x <= 88 && y >= 18 && y <= 54;
          rgba[o]     = isHero ? stripeR : r;
          rgba[o + 1] = isHero ? stripeG : g;
          rgba[o + 2] = isHero ? stripeB : b;
          rgba[o + 3] = 255;
        }
      }
      return encodePngRgba(128, 72, rgba);
    };
    const pngA = makePlate(25, 65, 160, 235, 195, 70);  // Blue sky + Gold Saber block
    const pngB = makePlate(110, 40, 125, 75, 220, 235); // Violet sky + Cyan Lancer block

    // Verify every supported transition type cleanly + midpoint non-blackness
    assert.equal(TRANSITION_TYPES.length, 9);
    for (const type of TRANSITION_TYPES) {
      const midA = te.composePngBuffers(pngA, pngB, { type }, 0.5);
      const midB = te.composePngBuffers(pngA, pngB, { type }, 0.5);
      assert.ok(Buffer.compare(midA, midB) === 0, `Transition ${type} must be bit-deterministic`);

      if (type !== 'fade_to_black' && type !== 'fade_from_black') {
        const resQc = qc.evaluateFrame({ frameIndex: 0, bufferOrPath: midA }, { width: 128, height: 72 });
        assert.ok(resQc.blockingErrors.every(e => e.code !== 'BLACK_FRAME'), `Transition ${type} midpoint must not produce a black frame`);
      }
    }

    // Verify exact first frame (p=0 -> A) and exact last frame (p=1 -> B) for cross_dissolve, wipe, directional_wipe, mask
    for (const type of ['cross_dissolve', 'wipe', 'directional_wipe', 'mask']) {
      const first = decodePngRgba(te.composePngBuffers(pngA, pngB, { type }, 0));
      const last = decodePngRgba(te.composePngBuffers(pngA, pngB, { type }, 1));
      const rawA = decodePngRgba(pngA);
      const rawB = decodePngRgba(pngB);
      assert.equal(first.rgba[0], rawA.rgba[0], `${type} p=0 corner should match A`);
      assert.equal(last.rgba[0], rawB.rgba[0], `${type} p=1 corner should match B`);
    }

    // Depth-aware transition: far BG (depth=0) reaches B faster than near FG (depth=1)
    const depthMap = new Float32Array(128 * 72);
    for (let y = 0; y < 72; y++) {
      for (let x = 0; x < 128; x++) {
        depthMap[y * 128 + x] = x < 64 ? 0.0 : 1.0; // Left half far BG, Right half near FG
      }
    }
    const depthMid = decodePngRgba(te.composePngBuffers(pngA, pngB, { type: 'depth_aware', params: { depthMap } }, 0.5));
    // At p=0.5: far BG weight = clamp(0.5*1.45 - 0) = 0.725 (mostly B), near FG weight = clamp(0.725 - 0.45) = 0.275 (mostly A)
    const leftPixelR = depthMid.rgba[(36 * 128 + 10) * 4];
    const rightPixelR = depthMid.rgba[(36 * 128 + 110) * 4];
    assert.ok(leftPixelR > rightPixelR + 20, `Far depth band must transition ahead of near foreground band (${leftPixelR} vs ${rightPixelR})`);
  });

  it('validates WAV headers/rates/truncation, multi-track mute/solo/gain/fades, streaming mix, and 2000-samples/frame sync', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m6-aud-'));
    try {
      const dlgPath = path.join(tmpDir, 'dialogue_48k.wav');
      const sfxPath = path.join(tmpDir, 'sword_48k.wav');
      const musPath = path.join(tmpDir, 'bgm_48k_24bit.wav');
      const badRatePath = path.join(tmpDir, 'bad_44k.wav');
      const adpcmPath = path.join(tmpDir, 'bad_adpcm.wav');
      const truncPath = path.join(tmpDir, 'bad_trunc.wav');

      writeTestWav(dlgPath, { sampleRate: 48000, channels: 1, bitsPerSample: 16, durationFrames: 12, toneHz: 320, amplitude: 0.5 });
      writeTestWav(sfxPath, { sampleRate: 48000, channels: 2, bitsPerSample: 16, durationFrames: 8, toneHz: 880, amplitude: 0.4 });
      writeTestWav(musPath, { sampleRate: 48000, channels: 2, bitsPerSample: 24, durationFrames: 24, toneHz: 220, amplitude: 0.25 });
      writeTestWav(badRatePath, { sampleRate: 44100, durationFrames: 12 });
      writeTestWav(adpcmPath, { sampleRate: 48000, durationFrames: 6, audioFormat: 2 });
      writeTestWav(truncPath, { sampleRate: 48000, durationFrames: 6, truncateBytes: 500 });

      const info24 = inspectWavStream(musPath);
      assert.equal(info24.sampleRate, 48000);
      assert.equal(info24.bitsPerSample, 24);
      assert.equal(info24.totalSamples, 24 * 2000);

      // Invalid audio inspections
      assert.throws(() => inspectWavStream(path.join(tmpDir, 'missing.wav')), (e) => e.code === 'MISSING_AUDIO_ASSET');
      assert.throws(() => inspectWavStream(badRatePath), (e) => e.code === 'INVALID_SAMPLE_RATE');
      assert.throws(() => inspectWavStream(adpcmPath), (e) => e.code === 'UNSUPPORTED_AUDIO_FORMAT');
      assert.throws(() => inspectWavStream(truncPath), (e) => e.code === 'TRUNCATED_AUDIO');

      const aud = new AudioTimelineEngine({ fps: 24, sampleRate: 48000, baseDir: tmpDir });
      aud.addTrack({
        trackId: 'TR_DLG',
        type: 'dialogue',
        order: 0,
        gain: 1.0,
        clips: [
          { clipId: 'DLG_1', filePath: 'dialogue_48k.wav', startFrame: 2, inSample: 0, durationFrames: 10, fadeInFrames: 1, fadeOutFrames: 1, fadeCurve: 'equal_power' }
        ]
      });
      aud.addTrack({
        trackId: 'TR_SFX',
        type: 'sfx',
        order: 1,
        gain: 0.8,
        clips: [
          { clipId: 'SFX_1', filePath: 'sword_48k.wav', startFrame: 12, durationFrames: 6 }
        ]
      });
      aud.addTrack({
        trackId: 'TR_MUSIC',
        type: 'music',
        order: 2,
        gain: 0.6,
        clips: [
          { clipId: 'MUS_1', filePath: 'bgm_48k_24bit.wav', startFrame: 0, durationFrames: 24, fadeOutFrames: 4 }
        ]
      });

      // Reject invalid audio timeline conditions
      assert.throws(() => aud.addClip('TR_DLG', { clipId: 'BAD_OFF', filePath: 'dialogue_48k.wav', startSample: -10 }), { name: 'ValidationError' });
      assert.throws(() => aud.addClip('TR_DLG', { clipId: 'BAD_DUR', filePath: 'dialogue_48k.wav', startFrame: 15, durationFrames: 0 }), (e) => e.code === 'NEGATIVE_DURATION');
      assert.throws(() => aud.addClip('TR_DLG', { clipId: 'BAD_OVL', filePath: 'dialogue_48k.wav', startFrame: 6, durationFrames: 4 }), { name: 'ValidationError' });

      // Mute & solo controls
      const atFrame5 = aud.evaluateAtSample(frameToSample(5, SAMPLES_PER_FRAME_24FPS));
      assert.equal(atFrame5.activeTracks.length, 2); // TR_DLG + TR_MUSIC
      aud.setTrackState('TR_DLG', { solo: true });
      assert.equal(aud.evaluateAtSample(frameToSample(5)).activeTracks.length, 1);
      aud.setTrackState('TR_DLG', { solo: false, mute: true });
      assert.equal(aud.evaluateAtSample(frameToSample(5)).activeTracks[0].trackId, 'TR_MUSIC');
      aud.setTrackState('TR_DLG', { mute: false });

      // Streaming mix output at 48kHz
      const mixOut = path.join(tmpDir, 'mixed_out.wav');
      const mixedInfo = aud.renderMixedWavStream(mixOut, 24 * 2000);
      assert.equal(mixedInfo.sampleRate, 48000);
      assert.equal(mixedInfo.totalSamples, 48000);

      // SynchronizedTimeline: exact 2000 samples/frame mapping and zero drift over long 1-hour horizon
      assert.equal(frameToSample(86400, SAMPLES_PER_FRAME_24FPS), 172_800_000);

      const edl = new EdlTimeline({
        edlId: 'EDL_SYNC',
        projectId: 'proj_sync',
        fps: 24,
        clips: [
          { clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 12 },
          { clipId: 'C2', sceneId: 'SC002', shotId: 'SH001', inFrame: 0, outFrame: 12 }
        ]
      });
      const sync = new SynchronizedTimeline({ edl, audio: aud });
      const check = sync.validateSync({ requireDurationMatch: true });
      assert.equal(check.samplesPerFrame, 2000);
      assert.equal(check.expectedTotalAudioSamples, 48000);

      const frameEval = sync.evaluateFrame(12);
      assert.equal(frameEval.audio.startSample, 24000);
      assert.equal(frameEval.audio.endSample, 26000);
      assert.equal(frameEval.audio.sampleCount, 2000);
      assert.equal(frameEval.video.activeClips[0].clipId, 'C2');

      // Duration mismatch detection
      const shortEdl = new EdlTimeline({
        edlId: 'EDL_SHORT',
        projectId: 'proj_sync',
        clips: [{ clipId: 'C1', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 10 }]
      });
      const badSync = new SynchronizedTimeline({ edl: shortEdl, audio: aud });
      assert.throws(() => badSync.validateSync({ requireDurationMatch: true }), { name: 'ValidationError' });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
