import fs from 'node:fs';
import { deepFreeze } from '../core/freeze.js';
import { inspectWavStream, DEFAULT_AUDIO_SAMPLE_RATE, DEFAULT_VIDEO_FPS } from './audio-engine.js';
import { smoothVisemeEvents } from './viseme-core.js';

export * from './viseme-core.js';

/**
 * Node-only streaming WAV RMS draft generator.
 * Explicitly tagged `coarse_amplitude_draft`: RMS energy distinguishes silence vs. speech energy only,
 * never phonetic visemes. Refine with forced alignment or manual edits.
 */
export function extractCoarseAmplitudeDraft(wavPath, {
  trackId = 'lipsync_rms_draft',
  characterId = null,
  language = 'auto',
  fps = DEFAULT_VIDEO_FPS,
  startFrame = 0,
  silenceThreshold = 0.02,
  highEnergyThreshold = 0.14,
  minHoldFrames = 2
} = {}) {
  const info = inspectWavStream(wavPath, { expectedSampleRate: DEFAULT_AUDIO_SAMPLE_RATE, enforceSampleRate: false });
  const samplesPerFrame = Math.floor(info.sampleRate / fps);
  const totalFrames = Math.ceil(info.totalSamples / samplesPerFrame);
  const rawEvents = [];

  const fd = fs.openSync(info.filePath, 'r');
  try {
    const chunkBuf = Buffer.allocUnsafe(samplesPerFrame * info.blockAlign);
    for (let f = 0; f < totalFrames; f++) {
      const sampleStart = f * samplesPerFrame;
      const sampleCount = Math.min(samplesPerFrame, info.totalSamples - sampleStart);
      if (sampleCount <= 0) break;
      const bytePos = info.dataOffset + sampleStart * info.blockAlign;
      const byteLen = sampleCount * info.blockAlign;
      fs.readSync(fd, chunkBuf, 0, byteLen, bytePos);

      let sumSq = 0;
      for (let i = 0; i < sampleCount; i++) {
        const base = i * info.blockAlign;
        let s = 0;
        if (info.bitsPerSample === 16) {
          s = chunkBuf.readInt16LE(base) / 32768;
        } else {
          const raw = chunkBuf[base] | (chunkBuf[base + 1] << 8) | (chunkBuf[base + 2] << 16);
          s = ((raw & 0x800000) ? raw | ~0xffffff : raw) / 8388608;
        }
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / sampleCount);
      const viseme = rms < silenceThreshold ? 'X' : (rms >= highEnergyThreshold ? 'A' : 'E');
      rawEvents.push({
        startFrame: startFrame + f,
        endFrame: startFrame + f + 1,
        viseme,
        phoneme: null,
        word: null,
        locked: false
      });
    }
  } finally {
    fs.closeSync(fd);
  }

  const events = smoothVisemeEvents(rawEvents, { minHoldFrames, preserveLocked: true });
  return deepFreeze({
    schema: 'viseme_track/v1',
    schemaVersion: 1,
    trackId,
    characterId,
    language,
    sourceType: 'coarse_amplitude_draft',
    draftWarning: 'RMS amplitude cannot recognize phonemes; refine with forced aligner or manual viseme edits.',
    fps,
    minHoldFrames,
    startFrame,
    endFrame: startFrame + totalFrames,
    events
  });
}
