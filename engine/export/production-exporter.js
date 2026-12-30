import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { DeterministicRenderer } from '../renderer/deterministic-renderer.js';
import { sha256Buffer } from '../output/output-manager.js';
import { atomicWriteJson } from '../core/fs-utils.js';
import { ExportQualityValidator } from './export-qc.js';
import { StudioError, ValidationError } from '../core/errors.js';

const execFileAsync = promisify(execFile);

/**
 * Inspect installed ffmpeg / ffprobe capabilities and supported encoders upfront.
 */
export async function inspectFfmpegCapabilities({ ffmpegBin = 'ffmpeg', ffprobeBin = 'ffprobe' } = {}) {
  try {
    const [{ stdout: verOut }, { stdout: encOut }, { stdout: probeOut }] = await Promise.all([
      execFileAsync(ffmpegBin, ['-version']),
      execFileAsync(ffmpegBin, ['-hide_banner', '-encoders']),
      execFileAsync(ffprobeBin, ['-version'])
    ]);
    const encoders = {
      libx264: /\blibx264\b/.test(encOut),
      libx265: /\blibx265\b/.test(encOut),
      aac: /\baac\b/.test(encOut),
      pcm_s16le: /\bpcm_s16le\b/.test(encOut)
    };
    return {
      available: true,
      ffmpegVersion: verOut.split(/\r?\n/)[0]?.trim() || 'unknown',
      ffprobeVersion: probeOut.split(/\r?\n/)[0]?.trim() || 'unknown',
      encoders
    };
  } catch (err) {
    return {
      available: false,
      error: err.message,
      encoders: { libx264: false, libx265: false, aac: false, pcm_s16le: false }
    };
  }
}

/**
 * Orchestrates deterministic PNG + 48kHz WAV rendering, FFmpeg H.264/H.265 muxing,
 * cancellation/resume, SHA-256 verification, and mandatory post-export validation.
 */
export class ProductionExporter {
  constructor(options = {}) {
    this.ffmpegBin = options.ffmpegBin || 'ffmpeg';
    this.ffprobeBin = options.ffprobeBin || 'ffprobe';
    this.allow4K = Boolean(options.allow4K);
    this.validator = new ExportQualityValidator({ ffmpegBin: this.ffmpegBin, ffprobeBin: this.ffprobeBin });

    this._activeRenderer = null;
    this._activeFfmpegProc = null;
    this._cancelled = false;
  }

  cancel() {
    this._cancelled = true;
    this._activeRenderer?.cancel();
    if (this._activeFfmpegProc && !this._activeFfmpegProc.killed) {
      try { this._activeFfmpegProc.kill('SIGTERM'); } catch { /* ignore */ }
    }
  }

  async _runFfmpegMux({
    shotDir,
    wavPath,
    outPath,
    codec,
    fps,
    crf,
    preset,
    audioBitrate
  }) {
    const encoderName = codec === 'h265' ? 'libx265' : 'libx264';
    const args = [
      '-y',
      '-v', 'warning',
      '-framerate', String(fps),
      '-start_number', '1',
      '-i', path.join(shotDir, 'frame_%06d.png')
    ];

    const hasWav = Boolean(wavPath && fs.existsSync(wavPath));
    if (hasWav) {
      args.push('-i', wavPath);
    }

    args.push(
      '-vf', 'scale=out_color_matrix=bt709:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p',
      '-c:v', encoderName,
      '-pix_fmt', 'yuv420p',
      '-colorspace', 'bt709',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-color_range', 'tv'
    );
    if (codec === 'h265') {
      args.push('-tag:v', 'hvc1', '-x265-params', 'log-level=error');
    } else {
      args.push('-profile:v', 'high');
    }
    args.push(
      '-crf', String(crf ?? (codec === 'h265' ? 20 : 18)),
      '-preset', preset || 'fast',
      '-r', String(fps),
      '-movflags', '+faststart'
    );

    if (hasWav) {
      args.push('-c:a', 'aac', '-b:a', audioBitrate || '192k', '-ar', '48000', '-ac', '2', '-shortest');
    }
    args.push(outPath);

    await new Promise((resolve, reject) => {
      const proc = spawn(this.ffmpegBin, args);
      this._activeFfmpegProc = proc;
      let errText = '';
      proc.stderr.on('data', chunk => { errText += chunk.toString(); });
      proc.on('error', reject);
      proc.on('close', (code, signal) => {
        this._activeFfmpegProc = null;
        if (this._cancelled || signal) {
          reject(new StudioError('EXPORT_CANCELLED', `FFmpeg mux cancelled (${signal || code})`));
        } else if (code !== 0) {
          reject(new StudioError('FFMPEG_MUX_FAILED', `FFmpeg exited with code ${code}: ${errText.trim()}`));
        } else {
          resolve();
        }
      });
    });
  }

  async exportSequence({
    syncOrEdl,
    sceneResolver,
    projectId = 'default_project',
    projectRoot = null,
    outputDir,
    finalOutPath,
    codec = 'h264',
    width = 1280,
    height = 720,
    fps = 24,
    crf,
    preset = 'fast',
    audioBitrate = '192k',
    postProcessing = false,
    resume = true,
    overwrite = false,
    maxFrames,
    validateDurationMatch = false,
    onProgress
  }) {
    this._cancelled = false;
    if (!['h264', 'h265'].includes(codec)) {
      throw new ValidationError(`Unsupported export codec "${codec}" (expected h264 or h265)`);
    }
    if ((width > 1920 || height > 1080) && !this.allow4K) {
      throw new StudioError('RESOURCE_SAFETY_LIMIT', `Resolution ${width}x${height} exceeds Milestone 7 safety cap (1920x1080); full 4K requires Milestone 8 authorization`);
    }
    if (!finalOutPath) {
      throw new ValidationError('exportSequence requires finalOutPath');
    }

    const caps = await inspectFfmpegCapabilities({ ffmpegBin: this.ffmpegBin, ffprobeBin: this.ffprobeBin });
    const requiredEnc = codec === 'h265' ? 'libx265' : 'libx264';
    if (!caps.available || !caps.encoders[requiredEnc] || !caps.encoders.aac) {
      throw new StudioError('CODEC_UNAVAILABLE', `Required FFmpeg codecs missing (${requiredEnc}/aac)`, caps);
    }

    const reportProgress = (phase, detail = {}) => {
      if (typeof onProgress === 'function') {
        onProgress({ phase, ...detail, timestamp: new Date().toISOString() });
      }
    };

    reportProgress('preparing', { codec, width, height, fps });

    const renderer = new DeterministicRenderer({
      projectId,
      projectRoot,
      outputDir,
      width,
      height,
      fps,
      postProcessing
    });
    this._activeRenderer = renderer;

    try {
      const renderRes = await renderer.renderEdlSequence(syncOrEdl, sceneResolver, {
        resume,
        overwrite,
        maxFrames,
        validateDurationMatch
      });

      if (renderRes.status !== 'completed' || this._cancelled) {
        reportProgress(this._cancelled ? 'cancelled' : 'incomplete', {
          renderedCount: renderRes.renderedCount,
          totalFrames: renderRes.totalFrames
        });
        return {
          status: this._cancelled ? 'cancelled' : 'in_progress',
          renderResult: renderRes,
          outputPath: null,
          qcReport: null
        };
      }

      if (renderRes.qcReport?.status === 'fail') {
        throw new StudioError('PRE_MUX_QC_FAILED', 'Sequence frame QC failed prior to FFmpeg muxing', {
          qcReport: renderRes.qcReport
        });
      }

      reportProgress('muxing_ffmpeg', { codec, totalFrames: renderRes.totalFrames, shotDir: renderRes.shotDir });
      fs.mkdirSync(path.dirname(finalOutPath), { recursive: true });

      const wavPath = renderRes.masterAudio ? renderRes.masterAudio.filePath : null;
      await this._runFfmpegMux({
        shotDir: renderRes.shotDir,
        wavPath,
        outPath: finalOutPath,
        codec,
        fps,
        crf,
        preset,
        audioBitrate
      });

      reportProgress('validating_output', { finalOutPath });

      // Build authorized black frame time windows from EDL fade_to_black / fade_from_black markers
      const edlObj = syncOrEdl.edl || syncOrEdl;
      const allowedBlackWindows = [];
      for (const tr of edlObj.transitions || []) {
        if (tr.type === 'fade_to_black') {
          allowedBlackWindows.push({
            startSec: (tr.endFrame - 1) / fps,
            endSec: tr.endFrame / fps
          });
        } else if (tr.type === 'fade_from_black') {
          allowedBlackWindows.push({
            startSec: tr.startFrame / fps,
            endSec: (tr.startFrame + 1) / fps
          });
        }
      }

      const qcReport = await this.validator.validate(finalOutPath, {
        codec,
        width,
        height,
        fps,
        totalFrames: renderRes.totalFrames,
        expectedDurationSec: renderRes.totalFrames / fps,
        expectAudio: Boolean(wavPath),
        sampleRate: 48000,
        allowedBlackWindows
      });

      const exportSha256 = sha256Buffer(fs.readFileSync(finalOutPath));
      const exportManifest = {
        schema: 'production_export_manifest/v1',
        projectId,
        edlId: renderRes.edlId,
        outputPath: path.resolve(finalOutPath),
        sha256: exportSha256,
        codec,
        width,
        height,
        fps,
        totalFrames: renderRes.totalFrames,
        durationSec: renderRes.totalFrames / fps,
        shotDir: renderRes.shotDir,
        wavPath,
        sourceRenderManifestPath: path.join(renderRes.shotDir, 'render_manifest.json'),
        qcStatus: qcReport.status,
        exportedAt: new Date().toISOString()
      };

      const manifestPath = `${finalOutPath}.export_manifest.json`;
      const qcPath = `${finalOutPath}.export_qc.json`;
      atomicWriteJson(manifestPath, exportManifest);
      atomicWriteJson(qcPath, qcReport);

      if (qcReport.status === 'fail') {
        throw new StudioError('EXPORT_QC_FAILED', `Exported video failed quality validation: ${qcReport.blockingErrors[0]?.message}`, {
          qcReport,
          exportManifest
        });
      }

      reportProgress('completed', { finalOutPath, sha256: exportSha256, qcStatus: qcReport.status });

      return {
        status: 'completed',
        outputPath: path.resolve(finalOutPath),
        sha256: exportSha256,
        manifestPath,
        qcPath,
        exportManifest,
        qcReport,
        renderResult: renderRes,
        performance: renderer.getResourceSnapshot()
      };
    } finally {
      await renderer.dispose();
      if (this._activeRenderer === renderer) this._activeRenderer = null;
    }
  }
}
