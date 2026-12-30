import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { StudioError, ValidationError } from '../core/errors.js';

const execFileAsync = promisify(execFile);

/**
 * Parse FFmpeg fractional frame rate like "24/1" or "24000/1001" accurately.
 */
export function parseRationalFps(raw) {
  if (typeof raw !== 'string' || !raw.includes('/')) return Number(raw) || 0;
  const [n, d] = raw.split('/').map(Number);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return 0;
  return n / d;
}

/**
 * Run ffprobe + FFmpeg bitstream/blackdetect/audio-peak validation against a final exported MP4.
 */
export class ExportQualityValidator {
  constructor(options = {}) {
    this.ffmpegBin = options.ffmpegBin || 'ffmpeg';
    this.ffprobeBin = options.ffprobeBin || 'ffprobe';
  }

  async probe(mediaPath) {
    if (!fs.existsSync(mediaPath)) {
      throw new StudioError('EXPORT_NOT_FOUND', `Exported media file does not exist: ${mediaPath}`);
    }
    const { stdout } = await execFileAsync(this.ffprobeBin, [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      '-count_packets',
      mediaPath
    ], { maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  }

  async validate(mediaPath, expect = {}) {
    const blockingErrors = [];
    const warnings = [];

    if (!fs.existsSync(mediaPath)) {
      return {
        status: 'fail',
        mediaPath,
        blockingErrors: [{ code: 'EXPORT_MISSING', message: `Missing output file: ${mediaPath}` }],
        warnings: [],
        videoStream: null,
        audioStream: null,
        container: null
      };
    }

    let probeData;
    try {
      probeData = await this.probe(mediaPath);
    } catch (err) {
      return {
        status: 'fail',
        mediaPath,
        blockingErrors: [{ code: 'INVALID_CONTAINER', message: `ffprobe failed: ${err.message}` }],
        warnings: [],
        videoStream: null,
        audioStream: null,
        container: null
      };
    }

    const streams = probeData.streams || [];
    const vStream = streams.find(s => s.codec_type === 'video') || null;
    const aStream = streams.find(s => s.codec_type === 'audio') || null;
    const format = probeData.format || {};

    if (!vStream) {
      blockingErrors.push({ code: 'MISSING_VIDEO_STREAM', message: 'Exported container has no video stream' });
    } else {
      const expectedCodec = expect.codec === 'h265' ? 'hevc' : (expect.codec || 'h264');
      if (expect.codec && vStream.codec_name !== expectedCodec) {
        blockingErrors.push({
          code: 'WRONG_VIDEO_CODEC',
          message: `Expected video codec "${expectedCodec}", got "${vStream.codec_name}"`
        });
      }
      if (expect.width && expect.height && (vStream.width !== expect.width || vStream.height !== expect.height)) {
        blockingErrors.push({
          code: 'INVALID_EXPORT_DIMENSIONS',
          message: `Expected ${expect.width}x${expect.height}, got ${vStream.width}x${vStream.height}`
        });
      }

      const fps = parseRationalFps(vStream.r_frame_rate || vStream.avg_frame_rate);
      if (expect.fps && Math.abs(fps - expect.fps) > 0.05) {
        blockingErrors.push({
          code: 'INVALID_EXPORT_FPS',
          message: `Expected ${expect.fps} FPS, got ${fps.toFixed(3)} FPS`
        });
      }

      const packetCount = Number(vStream.nb_read_packets || vStream.nb_frames || 0);
      if (expect.totalFrames && packetCount !== expect.totalFrames) {
        blockingErrors.push({
          code: 'FRAME_COUNT_MISMATCH',
          message: `Expected ${expect.totalFrames} encoded video frames, got ${packetCount}`
        });
      }
    }

    const expectAudio = expect.expectAudio ?? false;
    if (expectAudio && !aStream) {
      blockingErrors.push({ code: 'MISSING_AUDIO_STREAM', message: 'Expected synchronized audio stream is missing from export' });
    } else if (aStream) {
      const sr = Number(aStream.sample_rate || 0);
      if (expect.sampleRate && sr !== expect.sampleRate) {
        blockingErrors.push({
          code: 'AUDIO_SAMPLE_RATE_MISMATCH',
          message: `Expected ${expect.sampleRate} Hz audio stream, got ${sr} Hz`
        });
      }
    }

    const containerDuration = Number(format.duration || 0);
    if (expect.expectedDurationSec) {
      const durDiff = Math.abs(containerDuration - expect.expectedDurationSec);
      const maxDurDiff = expect.durationToleranceSec ?? (2 / (expect.fps || 24));
      if (durDiff > maxDurDiff) {
        blockingErrors.push({
          code: 'DURATION_MISMATCH',
          message: `Exported duration ${containerDuration.toFixed(4)}s differs from expected ${expect.expectedDurationSec.toFixed(4)}s by ${durDiff.toFixed(4)}s`
        });
      }
    }

    let avSyncDeltaSec = 0;
    if (vStream && aStream) {
      const vDur = Number(vStream.duration || containerDuration);
      const aDur = Number(aStream.duration || containerDuration);
      avSyncDeltaSec = Number(Math.abs(vDur - aDur).toFixed(5));
      if (avSyncDeltaSec > (expect.maxAvDriftSec ?? 0.085)) {
        blockingErrors.push({
          code: 'AV_SYNC_DRIFT',
          message: `Video (${vDur}s) vs audio (${aDur}s) drift ${avSyncDeltaSec}s exceeds tolerance`
        });
      }
    }

    // Full bitstream decode + blackdetect inspection
    let decodeErrors = [];
    const blackIntervals = [];
    try {
      const { stderr } = await execFileAsync(this.ffmpegBin, [
        '-v', 'info',
        '-i', mediaPath,
        '-vf', 'blackdetect=d=0.02:pic_th=0.98:pix_th=0.03',
        '-f', 'null',
        '-'
      ], { maxBuffer: 8 * 1024 * 1024 });

      const lines = stderr.split(/\r?\n/);
      for (const line of lines) {
        if (/error|corrupt|invalid|truncated/i.test(line) && !/non-existing/i.test(line)) {
          decodeErrors.push(line.trim());
        }
        const m = line.match(/black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/);
        if (m) {
          blackIntervals.push({
            startSec: Number(m[1]),
            endSec: Number(m[2]),
            durationSec: Number(m[3])
          });
        }
      }
    } catch (err) {
      decodeErrors.push(err.message);
    }

    if (decodeErrors.length > 0) {
      blockingErrors.push({
        code: 'DECODE_ERROR',
        message: `FFmpeg bitstream decode reported errors: ${decodeErrors[0]}`,
        details: decodeErrors
      });
    }

    // Flag unexpected black intervals not explained by authorized fade-to/from-black intervals
    const allowedWindows = expect.allowedBlackWindows || [];
    for (const blk of blackIntervals) {
      const isAuthorized = allowedWindows.some(w => blk.startSec >= w.startSec - 0.05 && blk.endSec <= w.endSec + 0.05);
      if (!isAuthorized) {
        blockingErrors.push({
          code: 'UNEXPECTED_BLACK_INTERVAL',
          message: `Unexpected black frames from ${blk.startSec}s to ${blk.endSec}s`,
          interval: blk
        });
      }
    }

    // Audio peak & volume inspection if audio stream exists
    let audioStats = null;
    if (aStream) {
      try {
        const { stderr } = await execFileAsync(this.ffmpegBin, [
          '-v', 'info',
          '-i', mediaPath,
          '-af', 'volumedetect',
          '-vn',
          '-f', 'null',
          '-'
        ], { maxBuffer: 4 * 1024 * 1024 });
        const maxM = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
        const meanM = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
        audioStats = {
          maxVolumeDb: maxM ? Number(maxM[1]) : null,
          meanVolumeDb: meanM ? Number(meanM[1]) : null
        };
        if (audioStats.maxVolumeDb !== null && audioStats.maxVolumeDb > -0.05) {
          warnings.push({
            code: 'AUDIO_NEAR_CLIPPING',
            message: `Exported audio peak is ${audioStats.maxVolumeDb} dB (near 0 dBFS ceiling)`
          });
        }
      } catch (err) {
        warnings.push({ code: 'AUDIO_STATS_UNAVAILABLE', message: err.message });
      }
    }

    const status = blockingErrors.length > 0 ? 'fail' : (warnings.length > 0 ? 'warn' : 'pass');
    return {
      status,
      mediaPath,
      blockingErrors,
      warnings,
      videoStream: vStream ? {
        codec: vStream.codec_name,
        width: vStream.width,
        height: vStream.height,
        colorSpace: vStream.color_space || null,
        colorPrimaries: vStream.color_primaries || null,
        colorTransfer: vStream.color_transfer || null,
        fps: Number(parseRationalFps(vStream.r_frame_rate || vStream.avg_frame_rate).toFixed(4)),
        frames: Number(vStream.nb_read_packets || vStream.nb_frames || 0),
        durationSec: Number(vStream.duration || containerDuration)
      } : null,
      audioStream: aStream ? {
        codec: aStream.codec_name,
        sampleRate: Number(aStream.sample_rate || 0),
        channels: Number(aStream.channels || 0),
        durationSec: Number(aStream.duration || containerDuration)
      } : null,
      container: {
        formatName: format.format_name || null,
        durationSec: containerDuration,
        sizeBytes: Number(format.size || fs.statSync(mediaPath).size)
      },
      avSyncDeltaSec,
      blackIntervals,
      audioStats,
      decodeErrorCount: decodeErrors.length
    };
  }
}
