import fs from 'node:fs';
import path from 'node:path';
import { deterministicRandom } from '../../../engine/timeline/timeline.js';

const SAMPLE_RATE = 48000;
const TOTAL_FRAMES = 360; // 15 seconds @ 24 fps
const TOTAL_SAMPLES = TOTAL_FRAMES * 2000; // Exact 720,000 samples

function writeStereo16Wav(outPath, samplesL, samplesR) {
  const count = samplesL.length;
  const dataSize = count * 4;
  const buf = Buffer.allocUnsafe(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(SAMPLE_RATE * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < count; i++) {
    const l = Math.max(-1, Math.min(1, samplesL[i]));
    const r = Math.max(-1, Math.min(1, samplesR[i]));
    buf.writeInt16LE(Math.round(l < 0 ? l * 32768 : l * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(r < 0 ? r * 32768 : r * 32767), 44 + i * 4 + 2);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
}

// Fast deterministic PRNG
function mkPrng(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x9e3779b9) >>> 0;
    let z = x;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return ((z ^ (z >>> 16)) >>> 0) / 4294967296 - 0.5;
  };
}

// 1. Rain ambience + delicate droplet sparkles
function buildRainStem(outPath) {
  const L = new Float32Array(TOTAL_SAMPLES);
  const R = new Float32Array(TOTAL_SAMPLES);
  const rnd = mkPrng(101);
  let lpL = 0, lpR = 0, hpL = 0, hpR = 0;
  let dropEnvL = 0, dropEnvR = 0, dropPhaseL = 0, dropPhaseR = 0, dropFreq = 1800;

  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const t = i / SAMPLE_RATE;
    // Steady light blue-hour post-storm patter tapering gently near end
    const macro = 0.72 + 0.18 * Math.sin(t * 0.45) - (t > 13.0 ? ((t - 13.0) / 2.0) * 0.35 : 0);
    const nL = rnd() * 2;
    const nR = rnd() * 2;
    // Pinkish bed + airy hiss
    lpL = lpL * 0.94 + nL * 0.06;
    lpR = lpR * 0.94 + nR * 0.06;
    hpL = 0.78 * (hpL + nL - lpL) * 0.18;
    hpR = 0.78 * (hpR + nR - lpR) * 0.18;

    // Occasional deterministic rooftop puddle drops
    if (i % 7351 === 0) {
      dropEnvL = 0.25 + (deterministicRandom(77, i) * 0.3);
      dropFreq = 1400 + deterministicRandom(88, i) * 1600;
    }
    if ((i + 3917) % 8111 === 0) {
      dropEnvR = 0.25 + (deterministicRandom(99, i) * 0.3);
      dropFreq = 1500 + deterministicRandom(66, i) * 1500;
    }
    dropPhaseL += (2 * Math.PI * dropFreq) / SAMPLE_RATE;
    dropPhaseR += (2 * Math.PI * (dropFreq * 1.07)) / SAMPLE_RATE;
    dropEnvL *= 0.996;
    dropEnvR *= 0.996;

    L[i] = (lpL * 0.32 + hpL * 0.45) * macro + Math.sin(dropPhaseL) * dropEnvL * 0.12;
    R[i] = (lpR * 0.32 + hpR * 0.45) * macro + Math.sin(dropPhaseR) * dropEnvR * 0.12;
  }
  writeStereo16Wav(outPath, L, R);
}

// 2. Wind ambience peaking gently during approach/close-up (4s - 12s)
function buildWindStem(outPath) {
  const L = new Float32Array(TOTAL_SAMPLES);
  const R = new Float32Array(TOTAL_SAMPLES);
  const rnd = mkPrng(202);
  let f1L = 0, f2L = 0, f1R = 0, f2R = 0;

  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const t = i / SAMPLE_RATE;
    // Two slow gusts around 5.5s (dolly approach) and 10.2s (emotional close-up)
    const gust1 = Math.exp(-Math.pow((t - 5.5) / 1.9, 2)) * 0.65;
    const gust2 = Math.exp(-Math.pow((t - 10.2) / 1.7, 2)) * 0.55;
    const bed = 0.22 + gust1 + gust2;

    const cutoff = 0.015 + 0.025 * (gust1 + gust2);
    f1L += cutoff * (rnd() * 2 - f1L);
    f2L += cutoff * (f1L - f2L);
    f1R += cutoff * (rnd() * 2 - f1R);
    f2R += cutoff * (f1R - f2R);

    L[i] = f2L * bed * 1.4;
    R[i] = f2R * bed * 1.4;
  }
  writeStereo16Wav(outPath, L, R);
}

// 3. Original Twilight Ambient Anime Piano + String Pad Underscore (Copyright-free DSP)
function buildMusicScore(outPath) {
  const L = new Float32Array(TOTAL_SAMPLES);
  const R = new Float32Array(TOTAL_SAMPLES);

  // Poignant F minor / Ab major arpeggio progression synchronized to 4 shots:
  // Shot A (0-4s): F3 - C4 - Ab4 - G4
  // Shot B (4-9s): Db3 - Ab3 - F4 - Eb4 -> Eb3 - Bb3 - G4
  // Shot C (9-13s): C4 - Eb4 - Ab4 - Bb4 - C5 (emotional lift!)
  // Shot D (13-15s): F4 sustained resolve + F2 bass
  const notes = [
    { t: 0.2, hz: 174.61, dur: 2.2, amp: 0.26, pan: -0.2 },  // F3
    { t: 1.0, hz: 261.63, dur: 1.8, amp: 0.20, pan: 0.15 },  // C4
    { t: 1.9, hz: 415.30, dur: 2.0, amp: 0.22, pan: -0.1 },  // Ab4
    { t: 3.0, hz: 392.00, dur: 1.6, amp: 0.18, pan: 0.25 },  // G4

    { t: 4.1, hz: 138.59, dur: 2.8, amp: 0.28, pan: 0.0 },   // Db3
    { t: 4.8, hz: 207.65, dur: 2.0, amp: 0.20, pan: -0.25 }, // Ab3
    { t: 5.6, hz: 349.23, dur: 2.0, amp: 0.24, pan: 0.2 },   // F4
    { t: 6.6, hz: 311.13, dur: 1.8, amp: 0.20, pan: -0.15 }, // Eb4
    { t: 7.4, hz: 155.56, dur: 2.0, amp: 0.26, pan: 0.0 },   // Eb3
    { t: 8.1, hz: 392.00, dur: 1.8, amp: 0.22, pan: 0.2 },   // G4

    { t: 9.0, hz: 261.63, dur: 2.2, amp: 0.25, pan: -0.2 },  // C4 (Shot C peak)
    { t: 9.7, hz: 311.13, dur: 2.0, amp: 0.22, pan: 0.15 },  // Eb4
    { t: 10.4, hz: 415.30, dur: 2.5, amp: 0.28, pan: -0.1 }, // Ab4
    { t: 11.2, hz: 466.16, dur: 2.2, amp: 0.26, pan: 0.25 }, // Bb4
    { t: 12.0, hz: 523.25, dur: 2.6, amp: 0.28, pan: 0.0 },  // C5

    { t: 13.0, hz: 349.23, dur: 2.0, amp: 0.26, pan: 0.0 },  // F4 (Shot D final hold)
    { t: 13.05, hz: 174.61, dur: 2.0, amp: 0.22, pan: -0.1 } // F3
  ];

  for (const n of notes) {
    const startSample = Math.round(n.t * SAMPLE_RATE);
    const len = Math.min(TOTAL_SAMPLES - startSample, Math.round(n.dur * SAMPLE_RATE));
    const gL = Math.cos(((n.pan + 1) * Math.PI) / 4);
    const gR = Math.sin(((n.pan + 1) * Math.PI) / 4);
    for (let k = 0; k < len; k++) {
      const lt = k / SAMPLE_RATE;
      const env = Math.min(1, lt / 0.018) * Math.exp(-lt * 1.45);
      // Bell-like warm electric piano partials
      const sig = (
        Math.sin(2 * Math.PI * n.hz * lt) * 0.72 +
        Math.sin(2 * Math.PI * n.hz * 2 * lt) * 0.22 * Math.exp(-lt * 3.0) +
        Math.sin(2 * Math.PI * n.hz * 3 * lt) * 0.08 * Math.exp(-lt * 5.0)
      ) * env * n.amp;
      L[startSample + k] += sig * gL;
      R[startSample + k] += sig * gR;
    }
  }

  // Warm lush string pad across 0..15s fading cleanly at end
  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const t = i / SAMPLE_RATE;
    const fadeIn = Math.min(1, t / 1.5);
    const fadeOut = t > 13.2 ? Math.max(0, 1 - (t - 13.2) / 1.8) : 1;
    const chordHz = t < 4 ? 174.61 : (t < 9 ? 138.59 : (t < 13 ? 207.65 : 174.61));
    const pad = (
      Math.sin(2 * Math.PI * chordHz * t) * 0.45 +
      Math.sin(2 * Math.PI * (chordHz * 1.498) * t) * 0.30 +
      Math.sin(2 * Math.PI * (chordHz * 2.002) * t) * 0.15
    ) * 0.14 * fadeIn * fadeOut;

    L[i] = Math.tanh((L[i] + pad) * 0.9);
    R[i] = Math.tanh((R[i] + pad) * 0.9);
  }
  writeStereo16Wav(outPath, L, R);
}

// 4. Transition & Environmental Subtle Air Swells (Shot boundaries 4.0s, 9.0s, 13.0s)
function buildTransitionSfx(outPath) {
  const L = new Float32Array(TOTAL_SAMPLES);
  const R = new Float32Array(TOTAL_SAMPLES);
  const cues = [
    { tCenter: 4.0, widthSec: 0.7, freq: 110, amp: 0.22 },
    { tCenter: 9.0, widthSec: 0.85, freq: 523.25, amp: 0.16 }, // Soft shimmer chime on emotional close-up cut
    { tCenter: 13.0, widthSec: 0.9, freq: 174.61, amp: 0.14 }
  ];

  for (const cue of cues) {
    const start = Math.max(0, Math.round((cue.tCenter - cue.widthSec) * SAMPLE_RATE));
    const end = Math.min(TOTAL_SAMPLES, Math.round((cue.tCenter + cue.widthSec) * SAMPLE_RATE));
    for (let i = start; i < end; i++) {
      const dt = (i / SAMPLE_RATE) - cue.tCenter;
      const env = Math.exp(-Math.pow(dt / (cue.widthSec * 0.45), 2));
      const s = Math.sin(2 * Math.PI * cue.freq * (i / SAMPLE_RATE)) * env * cue.amp;
      L[i] += s;
      R[i] += s * 0.95;
    }
  }
  writeStereo16Wav(outPath, L, R);
}

const audioDir = path.resolve(import.meta.dirname, '..', 'assets', 'audio');
buildRainStem(path.join(audioDir, 'rain_ambience_48k.wav'));
buildWindStem(path.join(audioDir, 'wind_ambience_48k.wav'));
buildMusicScore(path.join(audioDir, 'music_score_48k.wav'));
buildTransitionSfx(path.join(audioDir, 'transition_swells_48k.wav'));
console.log('Generated 4x 48kHz 15s (720,000 samples) stereo WAV stems in:', audioDir);
