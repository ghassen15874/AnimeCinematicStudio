import fs from 'node:fs';
import path from 'node:path';
import { deepFreeze } from '../core/freeze.js';
import { AssetError, StudioError, ValidationError } from '../core/errors.js';

export const AUDIO_TRACK_TYPES = Object.freeze([
  'dialogue',
  'narration',
  'sfx',
  'ambience',
  'music'
]);

export const DEFAULT_AUDIO_SAMPLE_RATE = 48000;
export const DEFAULT_VIDEO_FPS = 24;
export const SAMPLES_PER_FRAME_24FPS = DEFAULT_AUDIO_SAMPLE_RATE / DEFAULT_VIDEO_FPS; // Exact 2000 samples

export function assertExactSamplesPerFrame(sampleRate = DEFAULT_AUDIO_SAMPLE_RATE, fps = DEFAULT_VIDEO_FPS) {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || !Number.isInteger(fps) || fps <= 0) {
    throw new ValidationError(`Invalid sampleRate=${sampleRate} or fps=${fps}`);
  }
  if (sampleRate % fps !== 0) {
    throw new ValidationError(`Sample rate ${sampleRate} is not an integer multiple of ${fps} FPS`);
  }
  return sampleRate / fps;
}

export function frameToSample(frameIndex, samplesPerFrame = SAMPLES_PER_FRAME_24FPS) {
  if (!Number.isInteger(frameIndex) || frameIndex < 0) {
    throw new ValidationError(`frameIndex must be a non-negative integer, got ${frameIndex}`);
  }
  return frameIndex * samplesPerFrame;
}

export function sampleToFrame(sampleIndex, samplesPerFrame = SAMPLES_PER_FRAME_24FPS) {
  if (!Number.isInteger(sampleIndex) || sampleIndex < 0) {
    throw new ValidationError(`sampleIndex must be a non-negative integer, got ${sampleIndex}`);
  }
  return Math.floor(sampleIndex / samplesPerFrame);
}

/**
 * Streaming RIFF/WAVE inspector using file descriptors only (constant tiny memory footprint).
 * Validates PCM format (1), bit depth (16/24), expected sampleRate (48000), byteRate, blockAlign, and data bounds.
 */
export function inspectWavStream(absPath, options = {}) {
  const expectedSampleRate = options.expectedSampleRate ?? DEFAULT_AUDIO_SAMPLE_RATE;
  const enforceSampleRate = options.enforceSampleRate ?? true;

  if (!absPath || typeof absPath !== 'string' || !fs.existsSync(absPath)) {
    throw new AssetError('MISSING_AUDIO_ASSET', `Missing WAV audio asset: "${absPath}"`, { filePath: absPath });
  }
  const st = fs.statSync(absPath);
  if (!st.isFile() || st.size < 44) {
    throw new AssetError('CORRUPT_MEDIA', `WAV file missing header or truncated (< 44 bytes): "${absPath}"`, {
      filePath: absPath,
      size: st.size
    });
  }

  const fd = fs.openSync(absPath, 'r');
  try {
    const hdr = Buffer.allocUnsafe(12);
    fs.readSync(fd, hdr, 0, 12, 0);
    if (hdr.subarray(0, 4).toString('ascii') !== 'RIFF' || hdr.subarray(8, 12).toString('ascii') !== 'WAVE') {
      throw new AssetError('INVALID_MEDIA', `Invalid RIFF/WAVE header in "${absPath}"`, { filePath: absPath });
    }
    const riffSize = hdr.readUInt32LE(4);
    if (riffSize + 8 > st.size) {
      throw new AssetError('TRUNCATED_AUDIO', `WAV RIFF payload truncated (declared ${riffSize + 8} > file ${st.size})`, {
        filePath: absPath, declared: riffSize + 8, actual: st.size
      });
    }

    let off = 12;
    let fmtSeen = false;
    let audioFormat = 0;
    let channels = 0;
    let sampleRate = 0;
    let byteRate = 0;
    let blockAlign = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataSize = 0;
    const chunkHdr = Buffer.allocUnsafe(8);

    while (off + 8 <= st.size) {
      fs.readSync(fd, chunkHdr, 0, 8, off);
      const id = chunkHdr.subarray(0, 4).toString('ascii');
      const size = chunkHdr.readUInt32LE(4);
      if (off + 8 + size > st.size) {
        throw new AssetError('TRUNCATED_AUDIO', `Truncated WAV chunk "${id}" at offset ${off}`, {
          filePath: absPath, chunkId: id, declaredEnd: off + 8 + size, fileSize: st.size
        });
      }

      if (id === 'fmt ') {
        if (size < 16) {
          throw new AssetError('CORRUPT_MEDIA', `Malformed WAV fmt chunk size ${size}`, { filePath: absPath });
        }
        const fmt = Buffer.allocUnsafe(16);
        fs.readSync(fd, fmt, 0, 16, off + 8);
        audioFormat = fmt.readUInt16LE(0);
        channels = fmt.readUInt16LE(2);
        sampleRate = fmt.readUInt32LE(4);
        byteRate = fmt.readUInt32LE(8);
        blockAlign = fmt.readUInt16LE(12);
        bitsPerSample = fmt.readUInt16LE(14);
        fmtSeen = true;
      } else if (id === 'data') {
        dataOffset = off + 8;
        dataSize = size;
      }
      off += 8 + size + (size % 2);
    }

    if (!fmtSeen || dataOffset < 0) {
      throw new AssetError('CORRUPT_MEDIA', `WAV missing fmt or data chunk: "${absPath}"`, { filePath: absPath });
    }
    if (audioFormat !== 1) {
      throw new AssetError('UNSUPPORTED_AUDIO_FORMAT', `Unsupported WAV audioFormat=${audioFormat} (expected uncompressed PCM=1)`, {
        filePath: absPath, audioFormat
      });
    }
    if (![16, 24].includes(bitsPerSample)) {
      throw new AssetError('UNSUPPORTED_AUDIO_FORMAT', `Unsupported WAV bitsPerSample=${bitsPerSample} (expected 16 or 24)`, {
        filePath: absPath, bitsPerSample
      });
    }
    if (channels < 1 || channels > 8) {
      throw new AssetError('UNSUPPORTED_AUDIO_FORMAT', `Unsupported WAV channel count ${channels}`, { filePath: absPath, channels });
    }
    if (enforceSampleRate && sampleRate !== expectedSampleRate) {
      throw new AssetError('INVALID_SAMPLE_RATE', `WAV sampleRate ${sampleRate} Hz does not match expected ${expectedSampleRate} Hz`, {
        filePath: absPath, sampleRate, expectedSampleRate
      });
    }

    const expectedBlockAlign = channels * (bitsPerSample / 8);
    const expectedByteRate = sampleRate * expectedBlockAlign;
    if (blockAlign !== expectedBlockAlign || byteRate !== expectedByteRate) {
      throw new AssetError('CORRUPT_MEDIA', `WAV fmt consistency failure (blockAlign=${blockAlign}, byteRate=${byteRate})`, {
        filePath: absPath, blockAlign, expectedBlockAlign, byteRate, expectedByteRate
      });
    }
    if (dataSize <= 0 || dataSize % blockAlign !== 0) {
      throw new AssetError('TRUNCATED_AUDIO', `WAV data chunk misaligned or empty (dataSize=${dataSize}, blockAlign=${blockAlign})`, {
        filePath: absPath, dataSize, blockAlign
      });
    }

    const totalSamples = dataSize / blockAlign;
    return deepFreeze({
      filePath: path.resolve(absPath),
      audioFormat,
      channels,
      sampleRate,
      byteRate,
      blockAlign,
      bitsPerSample,
      dataOffset,
      dataSize,
      totalSamples,
      durationSec: Number((totalSamples / sampleRate).toFixed(6))
    });
  } finally {
    fs.closeSync(fd);
  }
}

function evalFadeWeight(posInClip, clipSamples, fadeInSamples, fadeOutSamples, curve = 'linear') {
  let gain = 1;
  if (fadeInSamples > 0 && posInClip < fadeInSamples) {
    const t = Math.max(0, Math.min(1, posInClip / fadeInSamples));
    gain *= curve === 'equal_power' ? Math.sin(t * Math.PI * 0.5) : (curve === 's_curve' ? t * t * (3 - 2 * t) : t);
  }
  if (fadeOutSamples > 0 && posInClip >= clipSamples - fadeOutSamples) {
    const rem = Math.max(0, clipSamples - 1 - posInClip);
    const t = Math.max(0, Math.min(1, rem / Math.max(1, fadeOutSamples)));
    gain *= curve === 'equal_power' ? Math.sin(t * Math.PI * 0.5) : (curve === 's_curve' ? t * t * (3 - 2 * t) : t);
  }
  return gain;
}

/**
 * Multi-track, sample-accurate Audio Timeline Engine (48 kHz locked to 24 FPS = 2,000 samples/frame).
 * Supports streaming PCM window mixing without loading complete WAV assets into RAM.
 */
export class AudioTimelineEngine {
  constructor(options = {}) {
    this.sampleRate = options.sampleRate ?? DEFAULT_AUDIO_SAMPLE_RATE;
    this.fps = options.fps ?? DEFAULT_VIDEO_FPS;
    this.samplesPerFrame = assertExactSamplesPerFrame(this.sampleRate, this.fps);
    this.enforceSampleRate = options.enforceSampleRate ?? true;
    this.baseDir = options.baseDir ? path.resolve(options.baseDir) : null;
    this.tracks = [];
    this._wavCache = new Map();
    this.ducking = this._normalizeDuckingConfig(options.ducking || { enabled: false });
  }

  _normalizeDuckingConfig(cfg = {}) {
    const enabled = Boolean(cfg.enabled);
    const duckGain = cfg.duckGain !== undefined
      ? Math.max(0, Math.min(1, cfg.duckGain))
      : (cfg.duckGainDb !== undefined
        ? Math.max(0, Math.min(1, Math.pow(10, cfg.duckGainDb / 20)))
        : 0.35);
    const attackSamples = cfg.attackSamples !== undefined
      ? Math.max(0, Math.round(cfg.attackSamples))
      : (cfg.attackFrames !== undefined
        ? Math.max(0, Math.round(cfg.attackFrames * this.samplesPerFrame))
        : Math.round(2 * this.samplesPerFrame));
    const releaseSamples = cfg.releaseSamples !== undefined
      ? Math.max(0, Math.round(cfg.releaseSamples))
      : (cfg.releaseFrames !== undefined
        ? Math.max(0, Math.round(cfg.releaseFrames * this.samplesPerFrame))
        : Math.round(6 * this.samplesPerFrame));
    return {
      enabled,
      triggerTypes: Array.isArray(cfg.triggerTypes) ? [...cfg.triggerTypes] : ['dialogue', 'narration'],
      targetTypes: Array.isArray(cfg.targetTypes) ? [...cfg.targetTypes] : ['music', 'ambience'],
      duckGain,
      attackSamples,
      releaseSamples
    };
  }

  configureDucking(cfg = {}) {
    this.ducking = this._normalizeDuckingConfig({ enabled: true, ...cfg });
    return this.ducking;
  }

  getDuckingGainAtSample(trackType, globalSample) {
    if (!this.ducking?.enabled || !this.ducking.targetTypes.includes(trackType)) {
      return 1.0;
    }
    const { triggerTypes, duckGain, attackSamples, releaseSamples } = this.ducking;
    let maxDuckAmount = 0;

    for (const tr of this.tracks) {
      if (!triggerTypes.includes(tr.type) || !this.isTrackActive(tr)) continue;
      for (const c of tr.clips) {
        if (globalSample >= c.startSample && globalSample < c.endSample) {
          maxDuckAmount = 1;
          break;
        }
        if (attackSamples > 0 && globalSample >= c.startSample - attackSamples && globalSample < c.startSample) {
          const t = (globalSample - (c.startSample - attackSamples)) / attackSamples;
          const ease = t * t * (3 - 2 * t);
          if (ease > maxDuckAmount) maxDuckAmount = ease;
        }
        if (releaseSamples > 0 && globalSample >= c.endSample && globalSample < c.endSample + releaseSamples) {
          const t = (globalSample - c.endSample) / releaseSamples;
          const ease = 1 - t * t * (3 - 2 * t);
          if (ease > maxDuckAmount) maxDuckAmount = ease;
        }
      }
      if (maxDuckAmount >= 1) break;
    }

    return 1.0 - maxDuckAmount * (1.0 - duckGain);
  }

  _resolveFilePath(src) {
    if (!src || typeof src !== 'string') {
      throw new AssetError('MISSING_AUDIO_ASSET', 'Audio clip must specify a valid filePath/src');
    }
    if (path.isAbsolute(src)) return src;
    return this.baseDir ? path.resolve(this.baseDir, src) : path.resolve(src);
  }

  _normalizeSampleParam(sampleVal, frameVal, secVal, label) {
    if (sampleVal !== undefined && sampleVal !== null) {
      if (!Number.isInteger(sampleVal)) {
        throw new ValidationError(`Audio ${label} sample position must be an integer, got ${sampleVal}`);
      }
      if (sampleVal < 0) {
        throw new ValidationError(`Audio ${label} sample position cannot be negative (${sampleVal})`, { code: 'INVALID_CLIP_OFFSET' });
      }
      return sampleVal;
    }
    if (frameVal !== undefined && frameVal !== null) {
      if (!Number.isInteger(frameVal) || frameVal < 0) {
        throw new ValidationError(`Audio ${label} frame index cannot be negative or non-integer (${frameVal})`);
      }
      return frameVal * this.samplesPerFrame;
    }
    if (secVal !== undefined && secVal !== null) {
      if (typeof secVal !== 'number' || !Number.isFinite(secVal) || secVal < 0) {
        throw new ValidationError(`Audio ${label} seconds cannot be negative (${secVal})`);
      }
      return Math.round(secVal * this.sampleRate);
    }
    return null;
  }

  addTrack(trackSpec) {
    if (!trackSpec || !trackSpec.trackId) {
      throw new ValidationError('Audio track must specify trackId');
    }
    if (this.tracks.some(t => t.trackId === trackSpec.trackId)) {
      throw new ValidationError(`Duplicate audio trackId "${trackSpec.trackId}"`);
    }
    const type = trackSpec.type || 'sfx';
    if (!AUDIO_TRACK_TYPES.includes(type)) {
      throw new ValidationError(`Unsupported audio track type "${type}"`);
    }

    const track = {
      trackId: trackSpec.trackId,
      type,
      order: trackSpec.order ?? this.tracks.length,
      gain: trackSpec.gain ?? 1.0,
      mute: Boolean(trackSpec.mute),
      solo: Boolean(trackSpec.solo),
      allowOverlap: trackSpec.allowOverlap ?? !['dialogue', 'narration'].includes(type),
      clips: []
    };

    if (typeof track.gain !== 'number' || !Number.isFinite(track.gain) || track.gain < 0) {
      throw new ValidationError(`Track "${track.trackId}" gain must be >= 0`);
    }

    this.tracks.push(track);
    this.tracks.sort((a, b) => a.order - b.order);

    if (Array.isArray(trackSpec.clips)) {
      for (const c of trackSpec.clips) {
        this.addClip(track.trackId, c);
      }
    }
    return track;
  }

  setTrackState(trackId, updates = {}) {
    const t = this.tracks.find(tr => tr.trackId === trackId);
    if (!t) throw new ValidationError(`Audio track "${trackId}" not found`);
    if (typeof updates.mute === 'boolean') t.mute = updates.mute;
    if (typeof updates.solo === 'boolean') t.solo = updates.solo;
    if (typeof updates.gain === 'number') {
      if (updates.gain < 0) throw new ValidationError('Track gain must be >= 0');
      t.gain = updates.gain;
    }
    if (Number.isInteger(updates.order)) {
      t.order = updates.order;
      this.tracks.sort((a, b) => a.order - b.order);
    }
    return t;
  }

  addClip(trackId, clipSpec) {
    const track = this.tracks.find(t => t.trackId === trackId);
    if (!track) throw new ValidationError(`Audio track "${trackId}" does not exist`);
    if (!clipSpec || !clipSpec.clipId) {
      throw new ValidationError('Audio clip must specify clipId');
    }
    if (track.clips.some(c => c.clipId === clipSpec.clipId)) {
      throw new ValidationError(`Duplicate clipId "${clipSpec.clipId}" on track "${trackId}"`);
    }

    const absPath = this._resolveFilePath(clipSpec.filePath || clipSpec.src);
    let wavInfo = this._wavCache.get(absPath);
    if (!wavInfo) {
      wavInfo = inspectWavStream(absPath, {
        expectedSampleRate: this.sampleRate,
        enforceSampleRate: this.enforceSampleRate
      });
      this._wavCache.set(absPath, wavInfo);
    }

    const inSample = this._normalizeSampleParam(clipSpec.inSample, clipSpec.inFrame, clipSpec.inSec, `${clipSpec.clipId}.in`) ?? 0;
    const explicitOut = this._normalizeSampleParam(clipSpec.outSample, clipSpec.outFrame, clipSpec.outSec, `${clipSpec.clipId}.out`);
    const explicitDur = this._normalizeSampleParam(clipSpec.durationSamples, clipSpec.durationFrames, clipSpec.durationSec, `${clipSpec.clipId}.duration`);

    if ((explicitDur !== null && explicitDur <= 0)) {
      throw new StudioError('NEGATIVE_DURATION', `Clip "${clipSpec.clipId}" must have positive duration`, { durationSamples: explicitDur });
    }

    const outSample = explicitOut !== null
      ? explicitOut
      : (explicitDur !== null ? inSample + explicitDur : wavInfo.totalSamples);

    if (outSample <= inSample) {
      throw new StudioError('NEGATIVE_DURATION', `Clip "${clipSpec.clipId}" outSample (${outSample}) must exceed inSample (${inSample})`);
    }
    if (outSample > wavInfo.totalSamples) {
      throw new AssetError('TRUNCATED_AUDIO', `Clip "${clipSpec.clipId}" requests sample ${outSample} beyond WAV total ${wavInfo.totalSamples}`, {
        clipId: clipSpec.clipId, outSample, totalSamples: wavInfo.totalSamples
      });
    }

    const startSample = this._normalizeSampleParam(clipSpec.startSample, clipSpec.startFrame, clipSpec.startSec, `${clipSpec.clipId}.start`) ?? 0;
    const clipSamples = outSample - inSample;
    const endSample = startSample + clipSamples;

    const fadeInSamples = this._normalizeSampleParam(clipSpec.fadeInSamples, clipSpec.fadeInFrames, clipSpec.fadeInSec, `${clipSpec.clipId}.fadeIn`) ?? 0;
    const fadeOutSamples = this._normalizeSampleParam(clipSpec.fadeOutSamples, clipSpec.fadeOutFrames, clipSpec.fadeOutSec, `${clipSpec.clipId}.fadeOut`) ?? 0;

    if (!track.allowOverlap) {
      for (const existing of track.clips) {
        if (startSample < existing.endSample && endSample > existing.startSample) {
          throw new ValidationError(
            `Overlapping clip "${clipSpec.clipId}" [${startSample}, ${endSample}) conflicts with "${existing.clipId}" [${existing.startSample}, ${existing.endSample}) on track "${trackId}"`
          );
        }
      }
    }

    const normalized = {
      clipId: clipSpec.clipId,
      trackId,
      filePath: absPath,
      wavInfo,
      inSample,
      outSample,
      startSample,
      endSample,
      clipSamples,
      gain: clipSpec.gain ?? 1.0,
      fadeInSamples,
      fadeOutSamples,
      fadeCurve: clipSpec.fadeCurve || 'linear',
      metadata: clipSpec.metadata ? structuredClone(clipSpec.metadata) : {}
    };

    track.clips.push(normalized);
    track.clips.sort((a, b) => a.startSample - b.startSample);
    return normalized;
  }

  getTotalSamples() {
    let maxEnd = 0;
    for (const tr of this.tracks) {
      for (const c of tr.clips) {
        if (c.endSample > maxEnd) maxEnd = c.endSample;
      }
    }
    return maxEnd;
  }

  getTotalDurationSec() {
    return this.getTotalSamples() / this.sampleRate;
  }

  isTrackActive(track) {
    if (track.mute) return false;
    const anySolo = this.tracks.some(t => t.solo);
    return anySolo ? track.solo : true;
  }

  validateDurationMatch(expectedVideoFrames, { toleranceFrames = 0 } = {}) {
    const expectedSamples = expectedVideoFrames * this.samplesPerFrame;
    const audioSamples = this.getTotalSamples();
    const diffSamples = Math.abs(audioSamples - expectedSamples);
    const maxDiffSamples = toleranceFrames * this.samplesPerFrame;
    if (diffSamples > maxDiffSamples) {
      throw new ValidationError(
        `Audio duration (${audioSamples} samples) mismatches video (${expectedSamples} samples) beyond tolerance ${maxDiffSamples}`,
        { audioSamples, expectedSamples, diffSamples }
      );
    }
    return { audioSamples, expectedSamples, diffSamples, matched: true };
  }

  evaluateAtSample(globalSample) {
    if (!Number.isInteger(globalSample) || globalSample < 0) {
      throw new ValidationError(`Invalid globalSample ${globalSample}`);
    }
    const activeTracks = [];
    for (const track of this.tracks) {
      if (!this.isTrackActive(track)) continue;
      for (const clip of track.clips) {
        if (globalSample >= clip.startSample && globalSample < clip.endSample) {
          const offset = globalSample - clip.startSample;
          const fade = evalFadeWeight(offset, clip.clipSamples, clip.fadeInSamples, clip.fadeOutSamples, clip.fadeCurve);
          const duck = this.getDuckingGainAtSample(track.type, globalSample);
          activeTracks.push({
            trackId: track.trackId,
            type: track.type,
            clipId: clip.clipId,
            sourceSample: clip.inSample + offset,
            duckingGain: Number(duck.toFixed(6)),
            effectiveGain: Number((track.gain * clip.gain * fade * duck).toFixed(6))
          });
        }
      }
    }
    return { globalSample, activeTracks };
  }

  /**
   * Stream-mix only [startSample, startSample + sampleCount) into interleaved stereo Float32Array [L, R, ...]
   * using bounded file-descriptor chunk reads (never buffering complete WAV files).
   */
  mixWindowStereo(startSample, sampleCount) {
    if (!Number.isInteger(startSample) || startSample < 0 || !Number.isInteger(sampleCount) || sampleCount <= 0) {
      throw new ValidationError(`Invalid mix window [${startSample}, +${sampleCount})`);
    }
    const out = new Float32Array(sampleCount * 2);
    const endSample = startSample + sampleCount;

    for (const track of this.tracks) {
      if (!this.isTrackActive(track)) continue;
      for (const clip of track.clips) {
        const winStart = Math.max(startSample, clip.startSample);
        const winEnd = Math.min(endSample, clip.endSample);
        if (winStart >= winEnd) continue;

        const count = winEnd - winStart;
        const srcStart = clip.inSample + (winStart - clip.startSample);
        const { wavInfo } = clip;
        const byteOffset = wavInfo.dataOffset + srcStart * wavInfo.blockAlign;
        const byteLen = count * wavInfo.blockAlign;

        const fd = fs.openSync(wavInfo.filePath, 'r');
        const pcmBuf = Buffer.allocUnsafe(byteLen);
        try {
          fs.readSync(fd, pcmBuf, 0, byteLen, byteOffset);
        } finally {
          fs.closeSync(fd);
        }

        const bps = wavInfo.bitsPerSample;
        const ch = wavInfo.channels;
        for (let i = 0; i < count; i++) {
          const absSample = winStart + i;
          const clipPos = (winStart - clip.startSample) + i;
          const fade = evalFadeWeight(clipPos, clip.clipSamples, clip.fadeInSamples, clip.fadeOutSamples, clip.fadeCurve);
          const duck = this.getDuckingGainAtSample(track.type, absSample);
          const gain = track.gain * clip.gain * fade * duck;

          let sL = 0;
          let sR = 0;
          const base = i * wavInfo.blockAlign;
          if (bps === 16) {
            sL = pcmBuf.readInt16LE(base) / 32768;
            sR = ch >= 2 ? pcmBuf.readInt16LE(base + 2) / 32768 : sL;
          } else {
            // 24-bit signed little-endian PCM
            const rawL = pcmBuf[base] | (pcmBuf[base + 1] << 8) | (pcmBuf[base + 2] << 16);
            sL = ((rawL & 0x800000) ? rawL | ~0xffffff : rawL) / 8388608;
            if (ch >= 2) {
              const bR = base + 3;
              const rawR = pcmBuf[bR] | (pcmBuf[bR + 1] << 8) | (pcmBuf[bR + 2] << 16);
              sR = ((rawR & 0x800000) ? rawR | ~0xffffff : rawR) / 8388608;
            } else {
              sR = sL;
            }
          }

          const dstIdx = (winStart - startSample + i) * 2;
          out[dstIdx] += sL * gain;
          out[dstIdx + 1] += sR * gain;
        }
      }
    }

    // Clamp cleanly to [-1.0, 1.0]
    for (let i = 0; i < out.length; i++) {
      if (out[i] > 1) out[i] = 1;
      else if (out[i] < -1) out[i] = -1;
    }
    return out;
  }

  /**
   * Stream-render a complete 48kHz 16-bit Stereo PCM WAV file in fixed sample windows (no large RAM buffers).
   */
  renderMixedWavStream(outPath, totalSamples = this.getTotalSamples(), windowSamples = this.samplesPerFrame * 24) {
    if (!Number.isInteger(totalSamples) || totalSamples <= 0) {
      throw new ValidationError(`totalSamples must be positive, got ${totalSamples}`);
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const channels = 2;
    const bitsPerSample = 16;
    const blockAlign = channels * (bitsPerSample / 8);
    const byteRate = this.sampleRate * blockAlign;
    const dataSize = totalSamples * blockAlign;

    const hdr = Buffer.alloc(44);
    hdr.write('RIFF', 0);
    hdr.writeUInt32LE(36 + dataSize, 4);
    hdr.write('WAVE', 8);
    hdr.write('fmt ', 12);
    hdr.writeUInt32LE(16, 16);
    hdr.writeUInt16LE(1, 20);
    hdr.writeUInt16LE(channels, 22);
    hdr.writeUInt32LE(this.sampleRate, 24);
    hdr.writeUInt32LE(byteRate, 28);
    hdr.writeUInt16LE(blockAlign, 32);
    hdr.writeUInt16LE(bitsPerSample, 34);
    hdr.write('data', 36);
    hdr.writeUInt32LE(dataSize, 40);

    const fd = fs.openSync(outPath, 'w');
    try {
      fs.writeSync(fd, hdr);
      let cursor = 0;
      while (cursor < totalSamples) {
        const chunkSamples = Math.min(windowSamples, totalSamples - cursor);
        const f32 = this.mixWindowStereo(cursor, chunkSamples);
        const pcmChunk = Buffer.allocUnsafe(chunkSamples * blockAlign);
        for (let i = 0; i < f32.length; i++) {
          const val = Math.max(-1, Math.min(1, f32[i]));
          pcmChunk.writeInt16LE(Math.round(val < 0 ? val * 32768 : val * 32767), i * 2);
        }
        fs.writeSync(fd, pcmChunk);
        cursor += chunkSamples;
      }
    } finally {
      fs.closeSync(fd);
    }

    return inspectWavStream(outPath, { expectedSampleRate: this.sampleRate, enforceSampleRate: true });
  }
}
