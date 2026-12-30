import { EdlTimeline } from './edl-engine.js';
import { AudioTimelineEngine, DEFAULT_AUDIO_SAMPLE_RATE, DEFAULT_VIDEO_FPS, frameToSample } from '../audio/audio-engine.js';
import { deepFreeze } from '../core/freeze.js';
import { ValidationError } from '../core/errors.js';

/**
 * Unified Frame-Accurate Audio-Visual Synchronization Controller.
 * Maps 24 FPS integer video frames to exact 2,000-sample audio intervals at 48,000 Hz
 * without accumulated timing drift across arbitrary durations.
 */
export class SynchronizedTimeline {
  constructor({ edl, audio = null, fps = DEFAULT_VIDEO_FPS, sampleRate = DEFAULT_AUDIO_SAMPLE_RATE } = {}) {
    if (!edl) throw new ValidationError('SynchronizedTimeline requires an EDL or EdlTimeline config');
    this.edl = edl instanceof EdlTimeline ? edl : new EdlTimeline({ ...edl, fps });
    this.fps = this.edl.fps;
    this.sampleRate = sampleRate;
    this.audio = audio instanceof AudioTimelineEngine
      ? audio
      : (audio ? this._buildAudio(audio) : new AudioTimelineEngine({ fps: this.fps, sampleRate: this.sampleRate }));

    if (this.audio.fps !== this.fps) {
      throw new ValidationError(`Audio FPS (${this.audio.fps}) does not match EDL FPS (${this.fps})`);
    }
    this.samplesPerFrame = this.audio.samplesPerFrame;
  }

  _buildAudio(audioConfig) {
    const eng = new AudioTimelineEngine({
      fps: this.fps,
      sampleRate: this.sampleRate,
      baseDir: audioConfig.baseDir,
      enforceSampleRate: audioConfig.enforceSampleRate ?? true
    });
    for (const tr of audioConfig.tracks || []) {
      eng.addTrack(tr);
    }
    return eng;
  }

  validateSync({ requireDurationMatch = false, toleranceFrames = 0 } = {}) {
    const issues = [];
    if (this.sampleRate % this.fps !== 0) {
      issues.push({ code: 'NON_INTEGER_SAMPLES_PER_FRAME', message: `${this.sampleRate} / ${this.fps} is not an integer` });
    }
    const expectedSamples = this.edl.totalFrames * this.samplesPerFrame;
    const audioSamples = this.audio.getTotalSamples();

    if (requireDurationMatch) {
      this.audio.validateDurationMatch(this.edl.totalFrames, { toleranceFrames });
    }

    return {
      ok: issues.length === 0,
      fps: this.fps,
      sampleRate: this.sampleRate,
      samplesPerFrame: this.samplesPerFrame,
      totalVideoFrames: this.edl.totalFrames,
      expectedTotalAudioSamples: expectedSamples,
      actualAudioMaxSamples: audioSamples,
      videoDurationSec: this.edl.getTotalDurationSec(),
      audioDurationSec: this.audio.getTotalDurationSec(),
      issues
    };
  }

  /**
   * Evaluate synchronized A/V state cleanly at integer globalFrameIndex.
   * Zero cumulative float drift: video time = frame / fps, audio sample window = [frame*2000, (frame+1)*2000).
   */
  evaluateFrame(globalFrameIndex) {
    const video = this.edl.resolveAtFrame(globalFrameIndex);
    if (!video) return null;

    const startSample = frameToSample(globalFrameIndex, this.samplesPerFrame);
    const endSample = startSample + this.samplesPerFrame;
    const midSample = startSample + Math.floor(this.samplesPerFrame / 2);

    const startAudio = this.audio.evaluateAtSample(startSample);
    const midAudio = this.audio.evaluateAtSample(midSample);

    return deepFreeze({
      frameIndex: globalFrameIndex,
      timestampSec: globalFrameIndex / this.fps,
      video,
      audio: {
        startSample,
        endSample,
        sampleCount: this.samplesPerFrame,
        startSec: startSample / this.sampleRate,
        endSec: endSample / this.sampleRate,
        activeAtStart: startAudio.activeTracks,
        activeAtMid: midAudio.activeTracks
      }
    });
  }
}
