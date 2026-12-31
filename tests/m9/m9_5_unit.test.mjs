import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CANONICAL_VISEMES,
  textToPhonemeVisemes,
  generateVisemeTrackFromText,
  importForcedAlignment,
  extractCoarseAmplitudeDraft,
  smoothVisemeEvents,
  applyManualVisemeEdits,
  evaluateVisemeAtFrame,
  generateSrtSubtitles,
  parseSrtSubtitles,
  FacialRig2D,
  CharacterRig2D,
  renderCharacterRig2DRgba,
  AudioTimelineEngine,
  validateDocument,
  DEFAULT_AUDIO_SAMPLE_RATE
} from '../../engine/index.js';

function writeToneWav(filePath, durationSec, freqHz, amplitude = 0.4, sampleRate = DEFAULT_AUDIO_SAMPLE_RATE, { envelopeFn = null } = {}) {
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
    const t = i / sampleRate;
    const env = envelopeFn ? envelopeFn(t, i, sampleRate) : 1.0;
    const s = Math.sin(2 * Math.PI * freqHz * t) * amplitude * env;
    const i16 = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    const off = 44 + i * blockAlign;
    buf.writeInt16LE(i16, off);
    buf.writeInt16LE(i16, off + 2);
  }
  fs.writeFileSync(filePath, buf);
}

test('Milestone 9.5 — Multilingual Lip-Sync (ar/en/ja), Forced Aligners, Manual Lock & Coarse RMS Draft', () => {
  const validSet = new Set(CANONICAL_VISEMES);

  // 1. Arabic, English, Japanese text-to-viseme with auto-detection & minHoldFrames >= 2
  const arTrack = generateVisemeTrackFromText({
    text: 'مَرحَباً بِكُم يا أَصدِقاء',
    language: 'auto',
    durationFrames: 36,
    minHoldFrames: 2
  });
  const enTrack = generateVisemeTrackFromText({
    text: 'Follow my voice now!',
    language: 'en',
    durationFrames: 32,
    minHoldFrames: 2
  });
  const jaTrack = generateVisemeTrackFromText({
    text: 'おはようございます',
    language: 'auto',
    durationFrames: 30,
    minHoldFrames: 2
  });

  assert.equal(arTrack.language, 'ar');
  assert.equal(enTrack.language, 'en');
  assert.equal(jaTrack.language, 'ja');
  for (const tr of [arTrack, enTrack, jaTrack]) {
    validateDocument('viseme_track', tr);
    assert.ok(tr.events.length >= 3);
    for (const ev of tr.events) {
      assert.ok(validSet.has(ev.viseme), `Canonical viseme check: ${ev.viseme}`);
      assert.ok(ev.endFrame - ev.startFrame >= 2, `Unlocked event respects minHoldFrames=2 (${ev.endFrame - ev.startFrame})`);
    }
  }
  // Confirm bilabial M opening on Arabic/Japanese bilabials (م / ま / b / p / m)
  assert.equal(textToPhonemeVisemes('mama', 'en').sequence[0].viseme, 'M');
  assert.equal(textToPhonemeVisemes('まみ', 'ja').sequence[0].viseme, 'M');
  assert.equal(textToPhonemeVisemes('باب', 'ar').sequence[0].viseme, 'M');

  // 2. Forced aligner importers (Rhubarb, MFA, WhisperX)
  const rhubarb = importForcedAlignment({
    mouthCues: [
      { start: 0.0, end: 0.25, value: 'X' },
      { start: 0.25, end: 0.5, value: 'D' },
      { start: 0.5, end: 0.75, value: 'A' },
      { start: 0.75, end: 1.0, value: 'G' }
    ]
  }, { fps: 24, minHoldFrames: 2 });
  assert.equal(rhubarb.sourceType, 'forced_aligner');
  assert.equal(evaluateVisemeAtFrame(rhubarb, 7).viseme, 'A');   // Rhubarb D -> A
  assert.equal(evaluateVisemeAtFrame(rhubarb, 13).viseme, 'M');  // Rhubarb A -> M
  assert.equal(evaluateVisemeAtFrame(rhubarb, 20).viseme, 'FV'); // Rhubarb G -> FV

  const mfa = importForcedAlignment({
    tiers: {
      phones: {
        entries: [
          [0.0, 0.2, 'M'],
          [0.2, 0.45, 'IY1'],
          [0.45, 0.7, 'OW1']
        ]
      }
    }
  }, { fps: 24 });
  assert.equal(evaluateVisemeAtFrame(mfa, 1).viseme, 'M');
  assert.equal(evaluateVisemeAtFrame(mfa, 6).viseme, 'I');
  assert.equal(evaluateVisemeAtFrame(mfa, 12).viseme, 'O');

  const whisperx = importForcedAlignment({
    segments: [{ start: 0, end: 1.0, words: [{ word: 'foo', start: 0.0, end: 0.5 }, { word: 'ba', start: 0.5, end: 1.0 }] }]
  }, { language: 'en', fps: 24 });
  assert.ok(whisperx.events.some(e => e.viseme === 'FV'));
  assert.ok(whisperx.events.some(e => e.viseme === 'M'));

  // 3. Manual edit + lock preservation across smoothing
  const edited = applyManualVisemeEdits(enTrack, [
    { startFrame: 8, endFrame: 10, viseme: 'O', locked: true, word: 'manual_o' }
  ]);
  const resmoothed = smoothVisemeEvents(edited.events, { minHoldFrames: 4, preserveLocked: true });
  const lockedSeg = resmoothed.find(e => e.startFrame === 8 && e.endFrame === 10);
  assert.ok(lockedSeg, 'Locked 2-frame manual segment survives minHoldFrames=4 smoothing');
  assert.equal(lockedSeg.viseme, 'O');
  assert.equal(lockedSeg.locked, true);

  // 4. Coarse amplitude draft on actual WAV (explicitly labeled coarse_amplitude_draft)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m95-unit-'));
  try {
    const wavPath = path.join(tmpDir, 'speech_burst.wav');
    writeToneWav(wavPath, 1.0, 240, 0.45, DEFAULT_AUDIO_SAMPLE_RATE, {
      envelopeFn: (t) => (t >= 0.25 && t <= 0.75) ? 1.0 : 0.0
    });
    const draft = extractCoarseAmplitudeDraft(wavPath, { fps: 24, minHoldFrames: 2 });
    assert.equal(draft.sourceType, 'coarse_amplitude_draft');
    assert.match(draft.draftWarning, /RMS amplitude cannot recognize phonemes/i);
    assert.equal(evaluateVisemeAtFrame(draft, 1).viseme, 'X');   // Silence
    assert.equal(evaluateVisemeAtFrame(draft, 12).viseme, 'A');  // Loud burst

    // 5. SRT roundtrip
    const srt = generateSrtSubtitles([
      { startFrame: 0, endFrame: 24, speaker: 'Haruto', text: 'Follow my lead.' },
      { startFrame: 24, endFrame: 48, text: 'Watch the rooftop edge!' }
    ], 24);
    const parsed = parseSrtSubtitles(srt);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].text, 'Haruto: Follow my lead.');
    assert.equal(parsed[1].startSec, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Milestone 9.5 — FacialRig2D Sclera Clipping, Deterministic Auto-Blink, Gaze & CharacterRig2D Attachment', () => {
  const visemeTrack = generateVisemeTrackFromText({
    text: 'a i u o',
    language: 'ja',
    durationFrames: 24,
    minHoldFrames: 3
  });

  const rig = new CharacterRig2D({
    rigId: 'RIG_FACE_SYNTH',
    width: 300,
    height: 300,
    skeleton: {
      bones: [
        { id: 'root', parent: null, x: 150, y: 200, length: 0 },
        { id: 'head', parent: 'root', x: 0, y: -60, length: 80 }
      ],
      sockets: [
        { id: 'face_center', boneId: 'head', x: 0, y: 0, rotationDeg: 0 }
      ]
    },
    slots: [],
    facialRig: {
      facialRigId: 'FACIAL_SYNTH',
      headBoneId: 'head',
      headSocketId: 'face_center',
      zIndexBase: 40,
      defaultExpression: 'neutral',
      eyes: {
        left: { offsetX: -36, offsetY: -10, scleraWidth: 46, scleraHeight: 28, irisWidth: 26, irisHeight: 26, maxGazeX: 16, maxGazeY: 8, irisColor: '#1b64c2' },
        right: { offsetX: 36, offsetY: -10, scleraWidth: 46, scleraHeight: 28, irisWidth: 26, irisHeight: 26, maxGazeX: 16, maxGazeY: 8, irisColor: '#1b64c2' }
      },
      brows: {
        left: { offsetX: -36, offsetY: -34, width: 42, height: 8 },
        right: { offsetX: 36, offsetY: -34, width: 42, height: 8 }
      },
      mouth: { offsetX: 0, offsetY: 36, width: 48, height: 28, defaultViseme: 'X' },
      blink: { enabled: true, intervalFrames: 24, durationFrames: 4, seed: 101 },
      overlays: {
        blush: { offsetX: -40, offsetY: 16, width: 32, height: 14 },
        vein: { offsetX: 48, offsetY: -44, width: 22, height: 22 }
      },
      visemeTrack
    }
  });

  // Evaluate deterministic auto-blink frame & seek invariance (0 -> 45 -> blinkFrame -> 10 -> blinkFrame)
  let detectedBlinkFrame = null;
  for (let f = 0; f < 40; f++) {
    const ev = rig.evaluateAtFrame(f);
    if (ev.facialEvaluation.blinkOpen === 0) {
      detectedBlinkFrame = f;
      break;
    }
  }
  assert.ok(detectedBlinkFrame !== null, 'Deterministic auto-blink closes cleanly within nominal interval');
  const blinkAtA = rig.evaluateAtFrame(detectedBlinkFrame);
  rig.evaluateAtFrame(35);
  rig.evaluateAtFrame(2);
  const blinkAtB = rig.evaluateAtFrame(detectedBlinkFrame);
  assert.deepEqual(blinkAtA.facialEvaluation, blinkAtB.facialEvaluation, 'Random seek produces bit-identical facial state');

  // Verify head bone tilt rotates eye sockets hierarchically
  const upright = rig.evaluateAtFrame(6, { expression: 'neutral', bones: { head: { rotationDeg: 0 } } });
  const tilted = rig.evaluateAtFrame(6, { expression: 'angry', bones: { head: { rotationDeg: 25 } } });
  assert.ok(Math.abs(tilted.facialEvaluation.eyes.left.worldCenter.y - upright.facialEvaluation.eyes.left.worldCenter.y) > 5);
  assert.equal(tilted.facialEvaluation.overlays[0].key, 'vein');

  // Verify CPU RGBA sclera clipping: even at extreme gaze (x: 1, y: 0), iris blue pixels NEVER leak beyond sclera width!
  const extremeLeft = rig.evaluateAtFrame(5, {
    expression: 'neutral',
    gaze: { x: 1, y: 0 },
    blinkOverrides: [] // ensure open
  });
  const rgbaBuf = renderCharacterRig2DRgba(extremeLeft, new Map(), { width: 300, height: 300 });
  // Check outside sclera right edge of right eye: head is (150, 140), right eye center (186, 130), sclera half-width = 23 -> x=212 is OUTSIDE sclera!
  const checkX = 213;
  const checkY = 130;
  const off = (checkY * 300 + checkX) * 4;
  assert.equal(rgbaBuf.rgba[off + 3], 0, 'Extreme gaze iris pixels are clipped strictly inside sclera boundary');

  // Verify blink closes eyes visually in CPU RGBA output
  const closedEval = rig.evaluateAtFrame(5, {
    blinkOverrides: [{ startFrame: 4, durationFrames: 4, eyeOpen: 0 }]
  });
  const closedRgba = renderCharacterRig2DRgba(closedEval, new Map(), { width: 300, height: 300 });
  // Right eye center (186, 130) must NOT show bright white sclera when closed!
  const eyeCenterOff = (130 * 300 + 186) * 4;
  assert.ok(closedRgba.rgba[eyeCenterOff] < 100, 'Closed blink frame draws eyelid ink instead of sclera white');
});

test('Milestone 9.5 — AudioTimelineEngine Sample-Accurate Dialogue Music Ducking', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m95-duck-'));
  try {
    const musicPath = path.join(tmpDir, 'bgm.wav');
    const dlgPath = path.join(tmpDir, 'dialogue.wav');
    writeToneWav(musicPath, 2.0, 220, 0.5);
    writeToneWav(dlgPath, 0.5, 440, 0.4); // 12 frames = 24,000 samples

    const engine = new AudioTimelineEngine({
      sampleRate: 48000,
      fps: 24,
      ducking: {
        enabled: true,
        duckGain: 0.25,
        attackFrames: 2,
        releaseFrames: 4
      }
    });
    engine.addTrack({
      trackId: 'bgm',
      type: 'music',
      clips: [{ clipId: 'bgm_01', filePath: musicPath, startFrame: 0, inFrame: 0, durationFrames: 48 }]
    });
    engine.addTrack({
      trackId: 'voice',
      type: 'dialogue',
      clips: [{ clipId: 'dlg_01', filePath: dlgPath, startFrame: 12, inFrame: 0, durationFrames: 12 }]
    });

    // Full gain well before dialogue (frame 2 -> sample 4000)
    assert.equal(engine.getDuckingGainAtSample('music', 4000), 1.0);
    // Exact ducking inside dialogue (frame 16 -> sample 32000)
    assert.equal(engine.getDuckingGainAtSample('music', 32000), 0.25);
    // Mid-release recovery (frame 26 -> sample 52000, halfway through 4-frame release)
    const midRel = engine.getDuckingGainAtSample('music', 52000);
    assert.ok(midRel > 0.25 && midRel < 1.0, `Expected mid-release ducking gain in (0.25, 1), got ${midRel}`);
    // Full recovery after release (frame 32 -> sample 64000)
    assert.equal(engine.getDuckingGainAtSample('music', 64000), 1.0);

    // Streaming window boundary invariance across attack/dialogue/release
    const whole = engine.mixWindowStereo(18000, 16000);
    const partA = engine.mixWindowStereo(18000, 7321);
    const partB = engine.mixWindowStereo(18000 + 7321, 16000 - 7321);
    const combined = new Float32Array(whole.length);
    combined.set(partA, 0);
    combined.set(partB, partA.length);
    assert.deepEqual(whole, combined, 'Dialogue ducking must be sample-exact and chunk-boundary invariant');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
