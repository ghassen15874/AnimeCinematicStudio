import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWriteFile, atomicWriteJson } from '../core/fs-utils.js';
import { StudioError, ValidationError } from '../core/errors.js';

const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function assertSafePathSegment(val, label = 'segment') {
  if (typeof val !== 'string' || !SAFE_SEGMENT_RE.test(val) || val.includes('..')) {
    throw new ValidationError(`Invalid ${label} "${val}": unsafe path characters`);
  }
  return val;
}

export function formatFrameFileName(frameIndex) {
  if (!Number.isInteger(frameIndex) || frameIndex < 0) {
    throw new ValidationError(`Invalid frameIndex ${frameIndex}`);
  }
  return `frame_${String(frameIndex + 1).padStart(6, '0')}.png`;
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Deterministic Output, Frame Sequence, Checksum, and Interrupt/Resume Manager.
 * Directory layout: <outputRoot>/<projectId>/<sceneId>/<shotId>/frame_000001.png + render_manifest.json + qc_report.json
 */
export class OutputManager {
  constructor(outputRoot) {
    if (!outputRoot || typeof outputRoot !== 'string') {
      throw new ValidationError('OutputManager requires an explicit outputRoot directory');
    }
    this.outputRoot = path.resolve(outputRoot);
  }

  resolveShotDir(projectId, sceneId, shotId) {
    assertSafePathSegment(projectId, 'projectId');
    assertSafePathSegment(sceneId, 'sceneId');
    assertSafePathSegment(shotId, 'shotId');
    const dir = path.resolve(this.outputRoot, projectId, sceneId, shotId);
    if (!dir.startsWith(this.outputRoot + path.sep)) {
      throw new StudioError('PATH_TRAVERSAL', `Resolved shot output escapes outputRoot: ${dir}`);
    }
    return dir;
  }

  resolveSceneDir(projectId, sceneId) {
    assertSafePathSegment(projectId, 'projectId');
    assertSafePathSegment(sceneId, 'sceneId');
    const dir = path.resolve(this.outputRoot, projectId, sceneId);
    if (!dir.startsWith(this.outputRoot + path.sep)) {
      throw new StudioError('PATH_TRAVERSAL', `Resolved scene output escapes outputRoot: ${dir}`);
    }
    return dir;
  }

  initShotOutput({ projectId, sceneId, shotId, fps = 24, width, height, totalFrames, startFrame = 0 }) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    fs.mkdirSync(shotDir, { recursive: true });
    const manifestPath = path.join(shotDir, 'render_manifest.json');

    let manifest = null;
    if (fs.existsSync(manifestPath)) {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    }

    if (!manifest) {
      manifest = {
        schema: 'shot_render_manifest/v1',
        projectId,
        sceneId,
        shotId,
        fps,
        width,
        height,
        startFrame,
        totalFrames,
        status: 'in_progress',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        frames: {},
        failedFrames: []
      };
      atomicWriteJson(manifestPath, manifest);
    } else {
      manifest.fps = fps;
      manifest.width = width;
      manifest.height = height;
      manifest.totalFrames = totalFrames;
      manifest.startFrame = startFrame;
      manifest.status = 'in_progress';
      manifest.updatedAt = new Date().toISOString();
      atomicWriteJson(manifestPath, manifest);
    }

    return { shotDir, manifestPath, manifest };
  }

  loadShotManifest(projectId, sceneId, shotId) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    const manifestPath = path.join(shotDir, 'render_manifest.json');
    if (!fs.existsSync(manifestPath)) return null;
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  }

  /**
   * Inspect existing PNGs + manifest SHA-256 checksums to plan safe resume vs overwrite protection.
   */
  planShotFrames({ projectId, sceneId, shotId, frameIndices, resume = true, overwrite = false }) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    const manifest = this.loadShotManifest(projectId, sceneId, shotId);
    const toRender = [];
    const skippedCompleted = [];

    for (const idx of frameIndices) {
      const fileName = formatFrameFileName(idx);
      const filePath = path.join(shotDir, fileName);
      const entry = manifest?.frames?.[String(idx)];
      const existsOnDisk = fs.existsSync(filePath);

      if (existsOnDisk && !overwrite && !resume) {
        throw new StudioError('OUTPUT_EXISTS', `Refusing to overwrite completed frame "${filePath}" without overwrite: true`, {
          frameIndex: idx,
          filePath
        });
      }

      if (resume && !overwrite && existsOnDisk && entry?.status === 'completed' && entry.sha256) {
        const diskHash = sha256Buffer(fs.readFileSync(filePath));
        if (diskHash === entry.sha256) {
          skippedCompleted.push({ frameIndex: idx, fileName, filePath, sha256: diskHash, entry });
          continue;
        }
      }

      toRender.push({ frameIndex: idx, fileName, filePath });
    }

    return { shotDir, toRender, skippedCompleted };
  }

  writeFrame({ projectId, sceneId, shotId, frameIndex, timestampSec, pngBuffer, width, height, renderMs, overwrite = false }) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    fs.mkdirSync(shotDir, { recursive: true });
    const fileName = formatFrameFileName(frameIndex);
    const filePath = path.join(shotDir, fileName);
    const manifestPath = path.join(shotDir, 'render_manifest.json');

    const manifest = this.loadShotManifest(projectId, sceneId, shotId) || {
      schema: 'shot_render_manifest/v1',
      projectId,
      sceneId,
      shotId,
      frames: {},
      failedFrames: []
    };

    const existingEntry = manifest.frames?.[String(frameIndex)];
    if (!overwrite && fs.existsSync(filePath) && existingEntry?.status === 'completed' && existingEntry.sha256) {
      const diskHash = sha256Buffer(fs.readFileSync(filePath));
      if (diskHash === existingEntry.sha256) {
        throw new StudioError('OUTPUT_EXISTS', `Frame ${fileName} already completed cleanly; pass overwrite: true or use resume skip`, {
          frameIndex,
          filePath
        });
      }
    }

    const sha256 = sha256Buffer(pngBuffer);
    atomicWriteFile(filePath, pngBuffer);

    const record = {
      frameIndex,
      fileName,
      filePath,
      timestampSec: Number(timestampSec.toFixed(6)),
      sha256,
      bytes: pngBuffer.length,
      width,
      height,
      renderMs: Number((renderMs ?? 0).toFixed(3)),
      status: 'completed',
      renderedAt: new Date().toISOString()
    };

    manifest.frames[String(frameIndex)] = record;
    manifest.failedFrames = (manifest.failedFrames || []).filter(f => f.frameIndex !== frameIndex);
    manifest.updatedAt = new Date().toISOString();
    atomicWriteJson(manifestPath, manifest);
    return record;
  }

  recordFailedFrame({ projectId, sceneId, shotId, frameIndex, timestampSec, error }) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    fs.mkdirSync(shotDir, { recursive: true });
    const manifestPath = path.join(shotDir, 'render_manifest.json');
    const manifest = this.loadShotManifest(projectId, sceneId, shotId) || {
      schema: 'shot_render_manifest/v1',
      projectId,
      sceneId,
      shotId,
      frames: {},
      failedFrames: []
    };

    const failEntry = {
      frameIndex,
      fileName: formatFrameFileName(frameIndex),
      timestampSec: Number((timestampSec ?? 0).toFixed(6)),
      status: 'failed',
      error: error?.message || String(error),
      failedAt: new Date().toISOString()
    };

    manifest.frames[String(frameIndex)] = failEntry;
    manifest.failedFrames = [
      ...(manifest.failedFrames || []).filter(f => f.frameIndex !== frameIndex),
      failEntry
    ];
    manifest.updatedAt = new Date().toISOString();
    atomicWriteJson(manifestPath, manifest);
    return failEntry;
  }

  finalizeShotOutput({ projectId, sceneId, shotId, status, metrics = null }) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    const manifestPath = path.join(shotDir, 'render_manifest.json');
    const manifest = this.loadShotManifest(projectId, sceneId, shotId);
    if (!manifest) return null;

    manifest.status = status;
    manifest.updatedAt = new Date().toISOString();
    if (metrics) manifest.performance = metrics;
    atomicWriteJson(manifestPath, manifest);
    return manifest;
  }

  writeShotQCReport({ projectId, sceneId, shotId, qcReport }) {
    const shotDir = this.resolveShotDir(projectId, sceneId, shotId);
    fs.mkdirSync(shotDir, { recursive: true });
    const qcPath = path.join(shotDir, 'qc_report.json');
    atomicWriteJson(qcPath, qcReport);
    return qcPath;
  }

  writeSceneOutputs({ projectId, sceneId, sceneManifest, sceneQcReport }) {
    const sceneDir = this.resolveSceneDir(projectId, sceneId);
    fs.mkdirSync(sceneDir, { recursive: true });
    const manifestPath = path.join(sceneDir, 'scene_manifest.json');
    const qcPath = path.join(sceneDir, 'scene_qc_report.json');
    atomicWriteJson(manifestPath, sceneManifest);
    if (sceneQcReport) atomicWriteJson(qcPath, sceneQcReport);
    return { sceneDir, manifestPath, qcPath };
  }
}
