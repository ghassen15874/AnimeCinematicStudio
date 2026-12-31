import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { loadProject, createProject, saveScriptAndStoryboard } from '../../engine/core/project-manager.js';
import { loadScene, listRegisteredScenes } from '../../engine/core/scene-manager.js';
import { atomicWriteJson } from '../../engine/core/fs-utils.js';
import { CommandHistory } from '../../engine/core/command-history.js';
import { browseAssets, auditAssets, approveAsset } from '../../engine/assets/asset-registry.js';
import { getStorageStats } from '../../engine/assets/media-inspector.js';
import {
  listVaultCharacters,
  loadCharacterPack,
  auditCharacterPack,
  resolveVaultAssetFile,
  linkVaultCharacterToProject
} from '../../engine/assets/character-vault.js';
import { EdlTimeline } from '../../engine/editing/edl-engine.js';
import { SynchronizedTimeline } from '../../engine/editing/av-sync.js';
import { TransitionEngine } from '../../engine/transitions/transition-engine.js';
import { AudioTimelineEngine } from '../../engine/audio/audio-engine.js';
import {
  generateVisemeTrackFromText,
  importForcedAlignment,
  applyManualVisemeEdits,
  evaluateVisemeAtFrame
} from '../../engine/audio/lipsync-engine.js';
import { DeterministicRenderer, probeNvidiaSmi } from '../../engine/renderer/deterministic-renderer.js';
import {
  compileXSheet,
  createCelClipFromSequence,
  assignDrawingToExposure,
  setExposureDuration,
  duplicateCelClip
} from '../../engine/animation/cel-sheet.js';
import { ProductionExporter, inspectFfmpegCapabilities } from '../../engine/export/production-exporter.js';
import { validateDocument } from '../../schemas/schemas.js';
import { StudioError, ValidationError } from '../../engine/core/errors.js';

const STUDIO_PUBLIC_DIR = path.resolve(import.meta.dirname, '..', 'public');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4'
};

const PREVIEW_QUALITY_MAP = {
  low: { width: 320, height: 180 },
  medium: { width: 640, height: 360 },
  high: { width: 960, height: 540 }
};

function buildWavBufferFromStereoFloat32(f32, sampleRate = 48000) {
  const sampleCount = f32.length / 2;
  const dataSize = sampleCount * 4;
  const buf = Buffer.allocUnsafe(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < f32.length; i++) {
    const clamped = Math.max(-1, Math.min(1, f32[i]));
    buf.writeInt16LE(Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767), 44 + i * 2);
  }
  return buf;
}

/**
 * Stateful Studio Workspace Controller managing real project state, EDL editing,
 * WebGL-isolated preview rendering, and serialized FFmpeg production exports.
 */
export class StudioWorkspaceController {
  constructor(options = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot || process.cwd());
    this.activeProjectRoot = options.projectRoot ? path.resolve(options.projectRoot) : null;
    this.defaultVaultRoot = options.vaultRoot ? path.resolve(options.vaultRoot) : path.resolve(this.workspaceRoot, 'vault');
    this.edlRelPath = path.join('production', 'edl.json');

    this._sseClients = new Set();
    this._jobs = [];
    this._activeExporter = null;
    this._exportBusy = false;

    this._previewRenderer = null;
    this._previewQuality = null;
    this._previewSceneCacheId = null;
    this._previewPngCache = new Map(); // Bounded LRU <= 48 preview frames
    this._gpuLock = Promise.resolve();
    this._transitionEngine = new TransitionEngine();
    this.history = new CommandHistory({ maxDepth: 100 });
  }

  _emitEvent(type, payload) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this._sseClients) {
      try { res.write(msg); } catch { this._sseClients.delete(res); }
    }
  }

  async _withGpuMutex(fn) {
    const prev = this._gpuLock;
    let release;
    this._gpuLock = new Promise(r => { release = r; });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  getEffectiveVaultRoot() {
    if (this.activeProjectRoot) {
      const pFile = path.join(this.activeProjectRoot, 'production', 'project.json');
      if (fs.existsSync(pFile)) {
        try {
          const p = JSON.parse(fs.readFileSync(pFile, 'utf8'));
          if (p.vaultRoot) return path.resolve(this.activeProjectRoot, p.vaultRoot);
        } catch { /* ignore */ }
      }
    }
    if (fs.existsSync(path.join(this.workspaceRoot, 'vault'))) {
      return path.join(this.workspaceRoot, 'vault');
    }
    const studioVault = path.resolve(import.meta.dirname, '..', '..', 'vault');
    if (fs.existsSync(studioVault)) return studioVault;
    return this.defaultVaultRoot;
  }

  discoverProjects() {
    const found = [];
    const checkCandidate = (dir) => {
      const pFile = path.join(dir, 'production', 'project.json');
      if (fs.existsSync(pFile)) {
        try {
          const data = JSON.parse(fs.readFileSync(pFile, 'utf8'));
          found.push({
            projectRoot: dir,
            projectId: data.projectId,
            title: data.title,
            width: data.width,
            height: data.height,
            fps: data.fps,
            codec: data.codec,
            sceneCount: (data.activeSceneOrder || []).length
          });
        } catch { /* ignore invalid folder */ }
      }
    };

    checkCandidate(this.workspaceRoot);
    if (fs.existsSync(this.workspaceRoot)) {
      for (const entry of fs.readdirSync(this.workspaceRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          checkCandidate(path.join(this.workspaceRoot, entry.name));
        }
      }
    }
    if (this.activeProjectRoot && !found.some(p => p.projectRoot === this.activeProjectRoot)) {
      checkCandidate(this.activeProjectRoot);
    }
    return found;
  }

  requireActiveProject() {
    if (!this.activeProjectRoot) {
      throw new ValidationError('No active project loaded in Studio Workspace');
    }
    return loadProject(this.activeProjectRoot);
  }

  openProject(projectRoot) {
    const resolved = path.resolve(projectRoot);
    const loaded = loadProject(resolved);
    this.activeProjectRoot = resolved;
    this.history.clear();
    this._clearPreviewCache();
    this._emitEvent('project_opened', { projectRoot: resolved, projectId: loaded.project.projectId });
    return loaded;
  }

  updateProjectMetadata(updates = {}) {
    const loaded = this.requireActiveProject();
    const next = {
      ...loaded.project,
      title: updates.title ?? loaded.project.title,
      width: updates.width ?? loaded.project.width,
      height: updates.height ?? loaded.project.height,
      fps: updates.fps ?? loaded.project.fps,
      codec: updates.codec ?? loaded.project.codec,
      colorSpace: updates.colorSpace ?? loaded.project.colorSpace,
      updatedAt: new Date().toISOString()
    };
    validateDocument('project', next);
    atomicWriteJson(path.join(this.activeProjectRoot, 'production', 'project.json'), next);
    return loadProject(this.activeProjectRoot);
  }

  listScenesWithDetails() {
    const loaded = this.requireActiveProject();
    const ids = listRegisteredScenes(this.activeProjectRoot);
    return ids.map(sceneId => {
      const handle = loadScene(this.activeProjectRoot, sceneId);
      return {
        sceneId,
        title: handle.config.title,
        durationSec: handle.config.duration_sec,
        fps: handle.config.fps,
        width: handle.config.width,
        height: handle.config.height,
        shots: handle.config.shots,
        layers: handle.config.layers,
        xsheet: handle.config.xsheet || null,
        bindings: handle.assets?.bindings || []
      };
    });
  }

  getSceneXSheet(sceneId, shotId = null) {
    this.requireActiveProject();
    const targetSceneId = sceneId || listRegisteredScenes(this.activeProjectRoot)[0];
    if (!targetSceneId) {
      throw new ValidationError('No registered scenes in active project');
    }
    const handle = loadScene(this.activeProjectRoot, targetSceneId);
    let targetShot = shotId
      ? (handle.config.shots || []).find(s => s.shot_id === shotId)
      : (handle.config.shots || []).find(s => Boolean(s.xsheet));
    const rawXSheet = (targetShot?.xsheet)
      || handle.config.xsheet
      || {
        xsheetId: `XS_${targetSceneId}`,
        fps: handle.config.fps || 24,
        totalFrames: Math.max(1, Math.round((handle.config.duration_sec || 1) * (handle.config.fps || 24))),
        tracks: []
      };
    const compiled = compileXSheet(rawXSheet);
    const clipsSummary = [...compiled.clips.values()].map(c => ({
      clipId: c.clipId,
      name: c.name,
      layerId: c.layerId,
      layerOrder: c.layerOrder,
      startFrame: c.startFrame,
      durationFrames: c.getClipDurationFrames(),
      naturalDurationFrames: c.naturalDurationFrames,
      cadence: c.cadence,
      playbackMode: c.loopMode,
      celType: c.celType,
      exposures: c.exposures
    }));
    return {
      sceneId: targetSceneId,
      shotId: targetShot?.shot_id || null,
      fps: compiled.fps,
      totalFrames: compiled.totalFrames,
      xsheet: rawXSheet,
      clips: clipsSummary,
      rows: compiled.toXSheetGrid({ startFrame: 0, endFrame: Math.min(240, compiled.totalFrames) })
    };
  }

  mutateSceneXSheet(payload = {}) {
    this.requireActiveProject();
    const sceneId = payload.sceneId || listRegisteredScenes(this.activeProjectRoot)[0];
    if (!sceneId) throw new ValidationError('sceneId is required for X-sheet mutation');
    const handle = loadScene(this.activeProjectRoot, sceneId);
    const sceneFile = path.join(handle.dir, 'scene.json');
    const prevScene = JSON.parse(fs.readFileSync(sceneFile, 'utf8'));
    const nextScene = structuredClone(prevScene);

    let targetContainer = nextScene;
    if (payload.shotId) {
      const sh = (nextScene.shots || []).find(s => s.shot_id === payload.shotId);
      if (!sh) throw new ValidationError(`Shot "${payload.shotId}" not found in "${sceneId}"`);
      targetContainer = sh;
    } else if (!nextScene.xsheet) {
      const shotWithXSheet = (nextScene.shots || []).find(s => Boolean(s.xsheet));
      if (shotWithXSheet) targetContainer = shotWithXSheet;
    }

    if (!targetContainer.xsheet) {
      targetContainer.xsheet = {
        xsheetId: `XS_${sceneId}`,
        fps: nextScene.fps || 24,
        totalFrames: Math.max(1, Math.round((nextScene.duration_sec || 1) * (nextScene.fps || 24))),
        tracks: []
      };
    }
    const xs = targetContainer.xsheet;
    xs.tracks = xs.tracks || [];

    const { action } = payload;
    if (action === 'create_clip' || action === 'import_sequence') {
      const trackId = payload.trackId || 'TRK_CEL_MAIN';
      let tr = xs.tracks.find(t => t.trackId === trackId);
      if (!tr) {
        tr = {
          trackId,
          name: payload.trackName || trackId,
          layerId: payload.layerId || trackId,
          layerOrder: payload.layerOrder ?? xs.tracks.length,
          visible: true,
          clips: []
        };
        xs.tracks.push(tr);
      }
      const clipSpec = createCelClipFromSequence({
        clipId: payload.clipId || `CEL_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        name: payload.name || payload.clipId,
        layerId: tr.layerId || trackId,
        layerOrder: payload.layerOrder ?? tr.layerOrder ?? 0,
        fps: nextScene.fps || 24,
        startFrame: payload.startFrame ?? 0,
        cadence: Number(payload.cadence ?? 2),
        playbackMode: payload.playbackMode || 'once',
        celType: payload.celType || 'png_sequence',
        pinned: Boolean(payload.pinned),
        frames: payload.frames || []
      });
      tr.clips = tr.clips || [];
      tr.clips.push(clipSpec);
    } else if (action === 'assign_drawing') {
      assignDrawingToExposure(xs, {
        clipId: payload.clipId,
        exposureIndex: Number(payload.exposureIndex),
        drawingId: payload.drawingId,
        assetId: payload.assetId,
        src: payload.src,
        filePath: payload.filePath,
        svgGroupId: payload.svgGroupId,
        hold: payload.hold
      });
    } else if (action === 'set_exposure_duration') {
      setExposureDuration(xs, {
        clipId: payload.clipId,
        exposureIndex: Number(payload.exposureIndex),
        exposureFrames: Number(payload.exposureFrames)
      });
    } else if (action === 'duplicate_clip') {
      duplicateCelClip(xs, {
        sourceClipId: payload.sourceClipId || payload.clipId,
        newClipId: payload.newClipId || `${payload.sourceClipId || payload.clipId}_COPY_${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        startFrame: payload.startFrame ?? 0,
        trackId: payload.trackId || null
      });
    } else if (action === 'set_playback') {
      let targetClip = null;
      for (const c of xs.clips || []) if (c.clipId === payload.clipId) targetClip = c;
      for (const tr of xs.tracks || []) for (const c of tr.clips || []) if (c.clipId === payload.clipId) targetClip = c;
      if (!targetClip) throw new ValidationError(`Clip "${payload.clipId}" not found in XSheet`);
      if (payload.playbackMode !== undefined) targetClip.playbackMode = payload.playbackMode;
      if (payload.cadence !== undefined) targetClip.cadence = Number(payload.cadence);
      if (payload.startFrame !== undefined) targetClip.startFrame = Number(payload.startFrame);
    } else {
      throw new ValidationError(`Unknown X-sheet action "${action}"`);
    }

    compileXSheet(xs);
    validateDocument('scene', nextScene);
    const applySceneSnapshot = (docSnapshot) => {
      atomicWriteJson(sceneFile, docSnapshot);
      this._clearPreviewCache();
      this._previewSceneCacheId = null;
      this._emitEvent('xsheet_updated', { sceneId, action });
      return this.getSceneXSheet(sceneId);
    };
    return this.history.execute({
      label: `xsheet:${sceneId}:${action}`,
      execute: () => applySceneSnapshot(nextScene),
      undo: () => applySceneSnapshot(prevScene)
    });
  }

  getShotVisemeTrack(sceneId, shotId = null, trackId = null) {
    const loaded = this.requireActiveProject();
    const { config } = loadScene(loaded.root, sceneId);
    const shot = shotId ? config.shots.find(s => s.shot_id === shotId) : config.shots[0];
    if (!shot) throw new ValidationError(`Shot "${shotId}" not found in scene "${sceneId}"`);
    const layers = (Array.isArray(shot.layers) && shot.layers.length > 0) ? shot.layers : (config.layers || []);
    const rigLayer = layers.find(l => l.type === 'character_rig_2d' && (!trackId || l.visemeTrack?.trackId === trackId || l.rigSpec?.visemeTrack?.trackId === trackId || l.rigSpec?.facialRig?.visemeTrack?.trackId === trackId));
    const visemeTrack = rigLayer?.visemeTrack || rigLayer?.rigSpec?.visemeTrack || rigLayer?.rigSpec?.facialRig?.visemeTrack || shot.visemeTrack || null;
    return { sceneId, shotId: shot.shot_id, layerId: rigLayer?.id || null, visemeTrack };
  }

  mutateShotVisemeTrack(payload) {
    const loaded = this.requireActiveProject();
    const sceneId = payload?.sceneId;
    if (!sceneId) throw new ValidationError('Lipsync mutation requires sceneId');
    const sceneFile = path.join(loaded.root, 'scenes', sceneId, 'scene.json');
    const { config } = loadScene(loaded.root, sceneId);
    const prevScene = JSON.parse(JSON.stringify(config));
    const nextScene = JSON.parse(JSON.stringify(config));
    const shot = payload.shotId ? nextScene.shots.find(s => s.shot_id === payload.shotId) : nextScene.shots[0];
    if (!shot) throw new ValidationError(`Shot "${payload.shotId}" not found in scene "${sceneId}"`);

    const layers = (Array.isArray(shot.layers) && shot.layers.length > 0) ? shot.layers : (nextScene.layers || []);
    const rigLayer = payload.layerId
      ? layers.find(l => l.id === payload.layerId)
      : layers.find(l => l.type === 'character_rig_2d');

    const fps = nextScene.fps || loaded.project.fps || 24;
    const action = payload.action;
    let updatedTrack = null;

    if (action === 'generate_from_text') {
      updatedTrack = generateVisemeTrackFromText({
        text: payload.text,
        language: payload.language || 'auto',
        trackId: payload.trackId || rigLayer?.visemeTrack?.trackId || `VISEME_${shot.shot_id}`,
        characterId: payload.characterId || rigLayer?.characterId || null,
        startFrame: payload.startFrame ?? 0,
        durationFrames: payload.durationFrames ?? Math.max(12, Math.round((shot.duration_sec || 2) * fps)),
        fps,
        minHoldFrames: payload.minHoldFrames ?? 2
      });
    } else if (action === 'import_alignment') {
      updatedTrack = importForcedAlignment(payload.alignmentPayload, {
        trackId: payload.trackId || rigLayer?.visemeTrack?.trackId || `VISEME_${shot.shot_id}`,
        characterId: payload.characterId || rigLayer?.characterId || null,
        language: payload.language || 'en',
        fps,
        startFrame: payload.startFrame ?? 0,
        minHoldFrames: payload.minHoldFrames ?? 2
      });
    } else if (action === 'edit_range') {
      const existing = rigLayer?.visemeTrack || rigLayer?.rigSpec?.visemeTrack || rigLayer?.rigSpec?.facialRig?.visemeTrack || shot.visemeTrack;
      if (!existing) throw new ValidationError(`No existing visemeTrack found on shot "${shot.shot_id}"`);
      updatedTrack = applyManualVisemeEdits(existing, payload.edits || [
        { startFrame: payload.startFrame, endFrame: payload.endFrame, viseme: payload.viseme, locked: payload.locked ?? true }
      ]);
    } else {
      throw new ValidationError(`Unknown lipsync action "${action}"`);
    }

    validateDocument('viseme_track', updatedTrack);
    if (rigLayer) {
      rigLayer.visemeTrack = updatedTrack;
      if (rigLayer.rigSpec) rigLayer.rigSpec.visemeTrack = updatedTrack;
      if (rigLayer.rigSpec?.facialRig) rigLayer.rigSpec.facialRig.visemeTrack = updatedTrack;
    } else {
      shot.visemeTrack = updatedTrack;
    }
    validateDocument('scene', nextScene);

    const applySnapshot = (docSnapshot) => {
      atomicWriteJson(sceneFile, docSnapshot);
      this._clearPreviewCache();
      this._previewSceneCacheId = null;
      this._emitEvent('lipsync_updated', { sceneId, shotId: shot.shot_id, action });
      return this.getShotVisemeTrack(sceneId, shot.shot_id);
    };
    return this.history.execute({
      label: `lipsync:${sceneId}:${shot.shot_id}:${action}`,
      execute: () => applySnapshot(nextScene),
      undo: () => applySnapshot(prevScene)
    });
  }

  _getEdlFilePath() {
    this.requireActiveProject();
    return path.join(this.activeProjectRoot, this.edlRelPath);
  }

  /**
   * Authoritatively load (or synthesize cleanly on first open) the project's EDL + Audio config.
   */
  loadEdlData() {
    const loaded = this.requireActiveProject();
    const edlPath = this._getEdlFilePath();
    if (!fs.existsSync(edlPath)) {
      const scenes = this.listScenesWithDetails();
      const clips = [];
      let idx = 1;
      for (const sc of scenes) {
        for (const sh of sc.shots) {
          clips.push({
            clipId: `CLIP_${String(idx++).padStart(3, '0')}`,
            sceneId: sc.sceneId,
            shotId: sh.shot_id,
            inFrame: 0,
            outFrame: Math.max(1, Math.round(sh.duration_sec * (loaded.project.fps || 24))),
            transitionIn: { type: 'hard_cut', durationFrames: 0 },
            transitionOut: { type: 'hard_cut', durationFrames: 0 }
          });
        }
      }
      const initial = {
        schema: 'edl_timeline/v1',
        edlId: 'EDL_MAIN',
        projectId: loaded.project.projectId,
        fps: loaded.project.fps || 24,
        sceneOrder: loaded.project.activeSceneOrder || [],
        clips,
        audio: { tracks: [] }
      };
      if (clips.length > 0) {
        const compiled = new EdlTimeline(initial);
        const outDoc = { ...compiled.toJSON(), audio: { tracks: [] } };
        atomicWriteJson(edlPath, outDoc);
        return outDoc;
      }
      return initial;
    }

    const raw = JSON.parse(fs.readFileSync(edlPath, 'utf8'));
    if (raw.clips && raw.clips.length > 0) {
      validateDocument('edl', {
        schema: raw.schema || 'edl_timeline/v1',
        edlId: raw.edlId,
        projectId: raw.projectId,
        fps: raw.fps,
        totalFrames: raw.totalFrames,
        totalDurationSec: raw.totalDurationSec,
        sceneOrder: raw.sceneOrder || [],
        clips: raw.clips,
        transitions: raw.transitions || [],
        audio: raw.audio || { tracks: [] }
      });
    }
    return raw;
  }

  _buildSynchronizedFromRaw(raw) {
    const edl = new EdlTimeline({
      edlId: raw.edlId || 'EDL_MAIN',
      projectId: raw.projectId,
      fps: raw.fps || 24,
      sceneOrder: raw.sceneOrder || [],
      clips: (raw.clips || []).map(c => ({
        clipId: c.clipId,
        sceneId: c.sceneId,
        shotId: c.shotId,
        inFrame: c.inFrame,
        outFrame: c.outFrame,
        transitionIn: c.transitionIn,
        transitionOut: c.transitionOut,
        metadata: c.metadata
      }))
    });

    const audioCfg = raw.audio || { tracks: [] };
    const sync = new SynchronizedTimeline({
      edl,
      audio: {
        baseDir: this.activeProjectRoot,
        tracks: audioCfg.tracks || []
      }
    });
    return { edl, sync, audioRaw: audioCfg };
  }

  /**
   * Perform deterministic integer-frame mutations strictly through EdlTimeline & AudioTimelineEngine.
   */
  mutateEdl(actionPayload = {}) {
    const raw = this.loadEdlData();
    const next = structuredClone(raw);
    next.clips = next.clips || [];
    next.audio = next.audio || { tracks: [] };
    next.audio.tracks = next.audio.tracks || [];

    const { action } = actionPayload;
    if (action === 'add_clip') {
      const sc = loadScene(this.activeProjectRoot, actionPayload.sceneId);
      const shot = sc.config.shots.find(s => s.shot_id === actionPayload.shotId);
      if (!shot) throw new ValidationError(`Shot "${actionPayload.shotId}" not found in "${actionPayload.sceneId}"`);
      const maxFrames = Math.max(1, Math.round(shot.duration_sec * (next.fps || 24)));
      const clipId = actionPayload.clipId || `CLIP_${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      next.clips.push({
        clipId,
        sceneId: actionPayload.sceneId,
        shotId: actionPayload.shotId,
        inFrame: actionPayload.inFrame ?? 0,
        outFrame: actionPayload.outFrame ?? maxFrames,
        transitionIn: actionPayload.transitionIn || { type: 'hard_cut', durationFrames: 0 },
        transitionOut: actionPayload.transitionOut || { type: 'hard_cut', durationFrames: 0 }
      });
    } else if (action === 'trim_clip') {
      const clip = next.clips.find(c => c.clipId === actionPayload.clipId);
      if (!clip) throw new ValidationError(`Clip "${actionPayload.clipId}" not found`);
      if (actionPayload.inFrame !== undefined) clip.inFrame = actionPayload.inFrame;
      if (actionPayload.outFrame !== undefined) clip.outFrame = actionPayload.outFrame;
    } else if (action === 'move_clip') {
      const fromIdx = next.clips.findIndex(c => c.clipId === actionPayload.clipId);
      if (fromIdx < 0) throw new ValidationError(`Clip "${actionPayload.clipId}" not found`);
      const toIdx = Math.max(0, Math.min(next.clips.length - 1, actionPayload.targetIndex ?? fromIdx));
      const [moved] = next.clips.splice(fromIdx, 1);
      // Clear manual timelineStartFrame so EDL placement recomputes cleanly
      for (const c of next.clips) delete c.timelineStartFrame;
      delete moved.timelineStartFrame;
      next.clips.splice(toIdx, 0, moved);
      if (next.clips.length > 0 && next.clips[0].transitionIn?.durationFrames > 0 &&
          !['fade_from_black', 'fade_through_color'].includes(next.clips[0].transitionIn.type)) {
        next.clips[0].transitionIn = { type: 'hard_cut', durationFrames: 0 };
      }
    } else if (action === 'remove_clip') {
      const idx = next.clips.findIndex(c => c.clipId === actionPayload.clipId);
      if (idx < 0) throw new ValidationError(`Clip "${actionPayload.clipId}" not found`);
      next.clips.splice(idx, 1);
      for (const c of next.clips) delete c.timelineStartFrame;
    } else if (action === 'set_transition') {
      const clip = next.clips.find(c => c.clipId === actionPayload.clipId);
      if (!clip) throw new ValidationError(`Clip "${actionPayload.clipId}" not found`);
      const edge = actionPayload.edge === 'out' ? 'transitionOut' : 'transitionIn';
      clip[edge] = {
        type: actionPayload.type || 'hard_cut',
        durationFrames: actionPayload.durationFrames ?? 0,
        params: actionPayload.params || {}
      };
      for (const c of next.clips) delete c.timelineStartFrame;
    } else if (action === 'add_audio_track') {
      next.audio.tracks.push({
        trackId: actionPayload.trackId,
        type: actionPayload.type || 'sfx',
        order: actionPayload.order ?? next.audio.tracks.length,
        gain: actionPayload.gain ?? 1.0,
        mute: Boolean(actionPayload.mute),
        solo: Boolean(actionPayload.solo),
        clips: []
      });
    } else if (action === 'set_audio_track') {
      const tr = next.audio.tracks.find(t => t.trackId === actionPayload.trackId);
      if (!tr) throw new ValidationError(`Audio track "${actionPayload.trackId}" not found`);
      if (typeof actionPayload.mute === 'boolean') tr.mute = actionPayload.mute;
      if (typeof actionPayload.solo === 'boolean') tr.solo = actionPayload.solo;
      if (typeof actionPayload.gain === 'number') tr.gain = actionPayload.gain;
    } else if (action === 'add_audio_clip') {
      const tr = next.audio.tracks.find(t => t.trackId === actionPayload.trackId);
      if (!tr) throw new ValidationError(`Audio track "${actionPayload.trackId}" not found`);
      tr.clips = tr.clips || [];
      tr.clips.push({
        clipId: actionPayload.clipId || `AUD_${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        filePath: actionPayload.filePath,
        startFrame: actionPayload.startFrame ?? 0,
        inSample: actionPayload.inSample ?? 0,
        durationFrames: actionPayload.durationFrames,
        outSample: actionPayload.outSample,
        gain: actionPayload.gain ?? 1.0,
        fadeInFrames: actionPayload.fadeInFrames ?? 0,
        fadeOutFrames: actionPayload.fadeOutFrames ?? 0,
        fadeCurve: actionPayload.fadeCurve || 'linear'
      });
    } else if (action === 'remove_audio_clip') {
      const tr = next.audio.tracks.find(t => t.trackId === actionPayload.trackId);
      if (!tr) throw new ValidationError(`Audio track "${actionPayload.trackId}" not found`);
      tr.clips = (tr.clips || []).filter(c => c.clipId !== actionPayload.clipId);
    } else if (action === 'replace_edl') {
      if (Array.isArray(actionPayload.clips)) next.clips = actionPayload.clips;
      if (actionPayload.audio) next.audio = actionPayload.audio;
      if (Array.isArray(actionPayload.sceneOrder)) next.sceneOrder = actionPayload.sceneOrder;
    } else {
      throw new ValidationError(`Unknown EDL mutation action "${action}"`);
    }

    // Authoritative validation through Milestone 6 EdlTimeline + SynchronizedTimeline
    const { edl, sync } = this._buildSynchronizedFromRaw(next);
    const saved = {
      ...edl.toJSON(),
      audio: next.audio
    };
    if (saved.clips.length > 0) {
      validateDocument('edl', saved);
    }
    const edlPath = this._getEdlFilePath();
    const applyEdlSnapshot = (docSnapshot) => {
      atomicWriteJson(edlPath, docSnapshot);
      const { sync: snapSync } = this._buildSynchronizedFromRaw(docSnapshot);
      this._clearPreviewCache();
      this._emitEvent('edl_updated', { totalFrames: docSnapshot.totalFrames, syncInfo: snapSync.validateSync() });
      return { edl: docSnapshot, syncSummary: snapSync.validateSync() };
    };
    return this.history.execute({
      label: `edl:${action}`,
      execute: () => applyEdlSnapshot(saved),
      undo: () => applyEdlSnapshot(raw)
    });
  }

  _clearPreviewCache() {
    this._previewPngCache.clear();
  }

  async _disposePreviewRendererLocked() {
    if (this._previewRenderer) {
      try { await this._previewRenderer.dispose(); } catch { /* ignore */ }
      this._previewRenderer = null;
      this._previewQuality = null;
      this._previewSceneCacheId = null;
    }
  }

  /**
   * Render an isolated preview frame without mutating production render manifests,
   * serialized strictly under the GPU mutex cleanly respecting 1 WebGL context.
   */
  async renderPreviewFrame(frameIndex, quality = 'medium') {
    if (!Number.isInteger(frameIndex) || frameIndex < 0) {
      throw new ValidationError(`Invalid preview frameIndex ${frameIndex}`);
    }
    const qSpec = PREVIEW_QUALITY_MAP[quality] || PREVIEW_QUALITY_MAP.medium;
    const rawEdl = this.loadEdlData();
    const { sync, edl } = this._buildSynchronizedFromRaw(rawEdl);
    if (frameIndex >= edl.totalFrames) {
      throw new ValidationError(`Frame ${frameIndex} out of EDL range [0, ${edl.totalFrames})`);
    }

    const cacheKey = `${quality}:${frameIndex}`;
    if (this._previewPngCache.has(cacheKey)) {
      return this._previewPngCache.get(cacheKey);
    }

    if (this._exportBusy) {
      throw new StudioError('PREVIEW_LOCKED_BY_EXPORT', 'Preview paused while production export owns the active WebGL context');
    }

    return await this._withGpuMutex(async () => {
      if (this._exportBusy) {
        throw new StudioError('PREVIEW_LOCKED_BY_EXPORT', 'Preview paused while production export owns the active WebGL context');
      }

      if (!this._previewRenderer || this._previewQuality !== quality) {
        await this._disposePreviewRendererLocked();
        this._previewRenderer = new DeterministicRenderer({
          projectId: rawEdl.projectId,
          projectRoot: this.activeProjectRoot,
          vaultRoot: this.getEffectiveVaultRoot(),
          outputDir: path.join(this.activeProjectRoot, '.studio_preview_scratch'),
          width: qSpec.width,
          height: qSpec.height,
          fps: edl.fps
        });
        await this._previewRenderer.initialize();
        this._previewQuality = quality;
        this._previewSceneCacheId = null;
      }

      const av = sync.evaluateFrame(frameIndex);
      const clips = av.video.activeClips;
      const tr = av.video.transition;

      const renderClipPng = async (clipRef) => {
        if (this._previewSceneCacheId !== clipRef.sceneId) {
          const handle = loadScene(this.activeProjectRoot, clipRef.sceneId);
          await this._previewRenderer.prepare(handle, { width: qSpec.width, height: qSpec.height });
          this._previewSceneCacheId = clipRef.sceneId;
        }
        const cap = await this._previewRenderer.renderFrame(clipRef.localFrame);
        return cap.pngBuffer;
      };

      let pngBuffer;
      if (clips.length === 2 && tr) {
        const bufA = await renderClipPng(clips[0]);
        const bufB = await renderClipPng(clips[1]);
        pngBuffer = this._transitionEngine.composePngBuffers(bufA, bufB, tr, tr.progress);
      } else if (clips.length >= 1) {
        const rawBuf = await renderClipPng(clips[0]);
        if (tr && (tr.kind === 'fade_in' || tr.kind === 'fade_out')) {
          pngBuffer = tr.kind === 'fade_in'
            ? this._transitionEngine.composePngBuffers(null, rawBuf, tr, tr.progress)
            : this._transitionEngine.composePngBuffers(rawBuf, null, tr, tr.progress);
        } else {
          pngBuffer = rawBuf;
        }
      }

      const result = {
        frameIndex,
        quality,
        width: qSpec.width,
        height: qSpec.height,
        timestampSec: av.timestampSec,
        shotId: clips[0]?.shotId || null,
        sceneId: clips[0]?.sceneId || null,
        transitionType: tr?.type || 'none',
        sha256: crypto.createHash('sha256').update(pngBuffer).digest('hex'),
        pngBuffer
      };

      if (this._previewPngCache.size >= 48) {
        const firstKey = this._previewPngCache.keys().next().value;
        this._previewPngCache.delete(firstKey);
      }
      this._previewPngCache.set(cacheKey, result);
      return result;
    });
  }

  getPreviewAudioWav(startFrame = 0, frameCount = 24) {
    const rawEdl = this.loadEdlData();
    const { sync, edl } = this._buildSynchronizedFromRaw(rawEdl);
    const clampedStart = Math.max(0, Math.min(Math.max(0, edl.totalFrames - 1), startFrame));
    const samplesStart = clampedStart * sync.samplesPerFrame;
    const countSamples = Math.max(sync.samplesPerFrame, frameCount * sync.samplesPerFrame);
    const f32 = sync.audio.mixWindowStereo(samplesStart, countSamples);
    return buildWavBufferFromStereoFloat32(f32, sync.sampleRate);
  }

  startExportJob(exportConfig = {}) {
    const loaded = this.requireActiveProject();
    const rawEdl = this.loadEdlData();
    const { sync } = this._buildSynchronizedFromRaw(rawEdl);

    const codec = exportConfig.codec || loaded.project.codec || 'h264';
    const width = exportConfig.width ?? 640;
    const height = exportConfig.height ?? 360;
    const fps = loaded.project.fps || 24;
    const jobId = `EXP_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
    const fileName = exportConfig.fileName || `${loaded.project.projectId}_${rawEdl.edlId}_${width}x${height}_${codec}.mp4`;
    const finalOutPath = path.resolve(this.activeProjectRoot, 'final', path.basename(fileName));

    const job = {
      jobId,
      projectId: loaded.project.projectId,
      edlId: rawEdl.edlId,
      codec,
      width,
      height,
      fps,
      finalOutPath,
      status: 'queued',
      progress: [],
      exportManifest: null,
      qcReport: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this._jobs.unshift(job);
    this._emitEvent('job_created', job);

    // Serialize onto GPU mutex cleanly, disposing preview renderer so max WebGL contexts stays <= 1
    this._withGpuMutex(async () => {
      this._exportBusy = true;
      await this._disposePreviewRendererLocked();

      const exporter = new ProductionExporter({ allow4K: Boolean(exportConfig.allow4K) });
      this._activeExporter = exporter;
      job.status = 'running';
      job.updatedAt = new Date().toISOString();
      this._emitEvent('job_updated', job);

      try {
        const res = await exporter.exportSequence({
          syncOrEdl: sync,
          sceneResolver: (sceneId) => loadScene(this.activeProjectRoot, sceneId),
          projectId: loaded.project.projectId,
          projectRoot: this.activeProjectRoot,
          outputDir: path.join(this.activeProjectRoot, 'renders'),
          finalOutPath,
          codec,
          width,
          height,
          fps,
          postProcessing: Boolean(exportConfig.postProcessing),
          resume: exportConfig.resume ?? true,
          overwrite: exportConfig.overwrite ?? false,
          onProgress: (ev) => {
            job.progress.push(ev);
            job.updatedAt = ev.timestamp;
            this._emitEvent('job_progress', { jobId, ...ev });
          }
        });

        job.status = res.status;
        job.exportManifest = res.exportManifest;
        job.qcReport = res.qcReport;
        job.sha256 = res.sha256 || null;
        job.performance = res.performance || null;
        job.updatedAt = new Date().toISOString();
        this._emitEvent('job_updated', job);
      } catch (err) {
        job.status = err.code === 'EXPORT_CANCELLED' ? 'cancelled' : 'failed';
        job.error = { code: err.code || 'EXPORT_ERROR', message: err.message };
        job.qcReport = err.details?.qcReport || job.qcReport;
        job.updatedAt = new Date().toISOString();
        this._emitEvent('job_updated', job);
      } finally {
        this._activeExporter = null;
        this._exportBusy = false;
      }
    });

    return job;
  }

  cancelActiveExport() {
    if (this._activeExporter) {
      this._activeExporter.cancel();
      return { cancelled: true };
    }
    return { cancelled: false, reason: 'No active export running' };
  }

  listJobs() {
    return this._jobs;
  }

  async dispose() {
    this.cancelActiveExport();
    for (const res of this._sseClients) {
      try { res.end(); } catch { /* ignore */ }
    }
    this._sseClients.clear();
    await this._disposePreviewRendererLocked();
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', c => {
      bytes += c.length;
      if (bytes > 2 * 1024 * 1024) {
        reject(new ValidationError('Request body exceeds 2 MB limit'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new ValidationError(`Invalid JSON request body: ${e.message}`)); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export async function startStudioServer(options = {}) {
  const controller = new StudioWorkspaceController(options);
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 0;

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', `http://${host}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive'
        });
        controller._sseClients.add(res);
        res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
        req.on('close', () => controller._sseClients.delete(res));
        return;
      }

      if (pathname === '/api/capabilities' && req.method === 'GET') {
        const caps = await inspectFfmpegCapabilities();
        return sendJson(res, 200, {
          ffmpeg: caps,
          gpu: probeNvidiaSmi(),
          storage: getStorageStats(controller.activeProjectRoot || controller.workspaceRoot)
        });
      }

      if (pathname === '/api/projects' && req.method === 'GET') {
        return sendJson(res, 200, {
          workspaceRoot: controller.workspaceRoot,
          activeProjectRoot: controller.activeProjectRoot,
          projects: controller.discoverProjects()
        });
      }

      if (pathname === '/api/project/open' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const loaded = controller.openProject(body.projectRoot);
        return sendJson(res, 200, loaded);
      }

      if (pathname === '/api/project/state' && req.method === 'GET') {
        const loaded = controller.requireActiveProject();
        const edl = controller.loadEdlData();
        const { sync } = controller._buildSynchronizedFromRaw(edl);
        return sendJson(res, 200, {
          ...loaded,
          scenes: controller.listScenesWithDetails(),
          assets: browseAssets(controller.activeProjectRoot),
          assetAudit: auditAssets(controller.activeProjectRoot),
          storage: getStorageStats(controller.activeProjectRoot),
          edl,
          history: controller.history.getSummary(),
          syncSummary: sync.validateSync(),
          jobs: controller.listJobs()
        });
      }

      if (pathname === '/api/project/metadata' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const updated = controller.updateProjectMetadata(body);
        return sendJson(res, 200, updated);
      }

      if (pathname === '/api/script-storyboard' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const loaded = controller.requireActiveProject();
        const saved = saveScriptAndStoryboard(loaded.root, body);
        return sendJson(res, 200, saved);
      }

      if (pathname === '/api/assets/approve' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const loaded = controller.requireActiveProject();
        const rec = approveAsset(loaded.root, body.assetId, body.options || {});
        return sendJson(res, 200, { asset: rec });
      }

      if (pathname === '/api/assets/audit' && req.method === 'GET') {
        const loaded = controller.requireActiveProject();
        return sendJson(res, 200, auditAssets(loaded.root));
      }

      if (pathname === '/api/edl' && req.method === 'GET') {
        const edl = controller.loadEdlData();
        const { sync } = controller._buildSynchronizedFromRaw(edl);
        return sendJson(res, 200, { edl, syncSummary: sync.validateSync() });
      }

      if (pathname === '/api/edl/mutate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const result = controller.mutateEdl(body);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/xsheet' && req.method === 'GET') {
        const sceneId = parsedUrl.searchParams.get('sceneId') || '';
        return sendJson(res, 200, controller.getSceneXSheet(sceneId));
      }

      if (pathname === '/api/xsheet/mutate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, controller.mutateSceneXSheet(body));
      }

      if (pathname === '/api/lipsync' && req.method === 'GET') {
        const sceneId = parsedUrl.searchParams.get('sceneId') || '';
        const shotId = parsedUrl.searchParams.get('shotId') || null;
        return sendJson(res, 200, controller.getShotVisemeTrack(sceneId, shotId));
      }

      if (pathname === '/api/lipsync/mutate' && req.method === 'POST') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, controller.mutateShotVisemeTrack(body));
      }

      if (pathname === '/api/history/status' && req.method === 'GET') {
        return sendJson(res, 200, controller.history.getSummary());
      }

      if (pathname === '/api/history/undo' && req.method === 'POST') {
        return sendJson(res, 200, { ...controller.history.undo(), summary: controller.history.getSummary() });
      }

      if (pathname === '/api/history/redo' && req.method === 'POST') {
        return sendJson(res, 200, { ...controller.history.redo(), summary: controller.history.getSummary() });
      }

      if (pathname === '/api/preview/frame' && req.method === 'GET') {
        const frameIndex = Number(parsedUrl.searchParams.get('frameIndex') || 0);
        const quality = parsedUrl.searchParams.get('quality') || 'medium';
        const frameRes = await controller.renderPreviewFrame(frameIndex, quality);
        if (parsedUrl.searchParams.get('format') === 'json') {
          return sendJson(res, 200, {
            frameIndex: frameRes.frameIndex,
            quality: frameRes.quality,
            width: frameRes.width,
            height: frameRes.height,
            timestampSec: frameRes.timestampSec,
            sceneId: frameRes.sceneId,
            shotId: frameRes.shotId,
            transitionType: frameRes.transitionType,
            sha256: frameRes.sha256,
            dataUrl: `data:image/png;base64,${frameRes.pngBuffer.toString('base64')}`
          });
        }
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          'X-Frame-Index': String(frameRes.frameIndex),
          'X-Scene-Id': String(frameRes.sceneId || ''),
          'X-Shot-Id': String(frameRes.shotId || ''),
          'X-Transition-Type': String(frameRes.transitionType || ''),
          'X-Sha256': frameRes.sha256
        });
        return res.end(frameRes.pngBuffer);
      }

      if (pathname === '/api/preview/audio' && req.method === 'GET') {
        const startFrame = Number(parsedUrl.searchParams.get('startFrame') || 0);
        const frameCount = Number(parsedUrl.searchParams.get('frameCount') || 24);
        const wavBuf = controller.getPreviewAudioWav(startFrame, frameCount);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
        return res.end(wavBuf);
      }

      if (pathname === '/api/jobs' && req.method === 'GET') {
        return sendJson(res, 200, { jobs: controller.listJobs(), exportBusy: controller._exportBusy });
      }

      if (pathname === '/api/export/start' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const job = controller.startExportJob(body);
        return sendJson(res, 202, { job });
      }

      if (pathname === '/api/export/cancel' && req.method === 'POST') {
        return sendJson(res, 200, controller.cancelActiveExport());
      }

      if (pathname === '/api/vault/characters' && req.method === 'GET') {
        const vaultRoot = controller.getEffectiveVaultRoot();
        return sendJson(res, 200, { vaultRoot, characters: listVaultCharacters(vaultRoot) });
      }

      if (pathname.startsWith('/api/vault/character/') && req.method === 'GET') {
        const vaultRoot = controller.getEffectiveVaultRoot();
        const rest = pathname.slice('/api/vault/character/'.length);
        const parts = rest.split('/').filter(Boolean);
        const charId = decodeURIComponent(parts[0] || '');
        if (parts.length === 1) {
          const pack = loadCharacterPack(vaultRoot, charId);
          const reportPath = path.join(pack.charDir, 'validation_report.json');
          const validation = fs.existsSync(reportPath)
            ? JSON.parse(fs.readFileSync(reportPath, 'utf8'))
            : auditCharacterPack(vaultRoot, charId);
          return sendJson(res, 200, { character: pack, validation });
        }
        if (parts[1] === 'audit') {
          return sendJson(res, 200, auditCharacterPack(vaultRoot, charId));
        }
        if (parts[1] === 'file') {
          const rel = parsedUrl.searchParams.get('path') || '';
          const resolved = resolveVaultAssetFile(vaultRoot, charId, rel);
          if (!fs.existsSync(resolved.abs) || !fs.statSync(resolved.abs).isFile()) {
            return sendJson(res, 404, { error: 'Vault asset file not found' });
          }
          const ext = path.extname(resolved.abs).toLowerCase();
          res.writeHead(200, { 'Content-Type': STATIC_MIME[ext] || 'application/octet-stream' });
          return fs.createReadStream(resolved.abs).pipe(res);
        }
      }

      if (pathname === '/api/vault/link' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const loaded = controller.requireActiveProject();
        const vaultRoot = controller.getEffectiveVaultRoot();
        const linked = linkVaultCharacterToProject(loaded.root, vaultRoot, body.characterId);
        return sendJson(res, 200, linked);
      }

      if (pathname === '/api/project/file' && req.method === 'GET') {
        const loaded = controller.requireActiveProject();
        const rel = parsedUrl.searchParams.get('path') || '';
        const target = path.resolve(loaded.root, rel);
        const realRoot = fs.realpathSync(loaded.root);
        if (!fs.existsSync(target) || !fs.statSync(target).isFile() || !fs.realpathSync(target).startsWith(realRoot + path.sep)) {
          return sendJson(res, 403, { error: 'Forbidden asset path' });
        }
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, { 'Content-Type': STATIC_MIME[ext] || 'application/octet-stream' });
        return fs.createReadStream(target).pipe(res);
      }

      // Serve Studio Public static frontend
      const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const staticTarget = path.resolve(STUDIO_PUBLIC_DIR, cleanRel);
      if (!staticTarget.startsWith(STUDIO_PUBLIC_DIR + path.sep) || !fs.existsSync(staticTarget) || !fs.statSync(staticTarget).isFile()) {
        return sendJson(res, 404, { error: `Not found: ${pathname}` });
      }
      const ext = path.extname(staticTarget).toLowerCase();
      res.writeHead(200, { 'Content-Type': STATIC_MIME[ext] || 'application/octet-stream' });
      return fs.createReadStream(staticTarget).pipe(res);
    } catch (err) {
      const code = err instanceof ValidationError ? 400 : (err instanceof StudioError ? 422 : 500);
      return sendJson(res, code, { error: err.message, code: err.code || 'INTERNAL_ERROR', details: err.details || null });
    }
  });

  await new Promise(resolve => server.listen(port, host, resolve));
  const addr = server.address();
  const url = `http://${host}:${addr.port}`;

  return {
    server,
    url,
    port: addr.port,
    controller,
    async close() {
      await controller.dispose();
      server.closeAllConnections?.();
      server.unref?.();
      await new Promise(resolve => server.close(resolve));
    }
  };
}
