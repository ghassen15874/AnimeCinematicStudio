import { ValidationError } from '../core/errors.js';

export const CEL_CADENCES = Object.freeze([1, 2, 3]);
export const CEL_LOOP_MODES = Object.freeze(['once', 'clamp', 'loop', 'ping_pong']);

function assertIntFrame(frame, label = 'frame') {
  if (typeof frame !== 'number' || !Number.isInteger(frame) || frame < 0) {
    throw new ValidationError(`${label} must be a non-negative integer, got ${frame}`);
  }
  return frame;
}

function assertPositiveInt(value, label) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${label} must be a positive integer >= 1, got ${value}`);
  }
  return value;
}

function resolveLoopMode(spec) {
  const explicit = spec.playbackMode ?? spec.loopMode;
  if (explicit !== undefined) {
    if (!CEL_LOOP_MODES.includes(explicit)) {
      throw new ValidationError(`Unsupported cel playbackMode "${explicit}"`);
    }
    return explicit;
  }
  if (spec.loop === true) return 'loop';
  return 'once';
}

function normalizeCelEntry(raw, index, defaultCadence) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError(`Exposure entry [${index}] must be an object`);
  }
  const drawingId = typeof raw.drawingId === 'string' && raw.drawingId.trim().length > 0
    ? raw.drawingId.trim()
    : null;
  if (!drawingId) {
    throw new ValidationError(`Exposure [${index}] missing required non-empty drawingId`);
  }
  if (raw.exposureFrames !== undefined && raw.durationFrames !== undefined && raw.exposureFrames !== raw.durationFrames) {
    throw new ValidationError(`Exposure [${index}] has conflicting exposureFrames (${raw.exposureFrames}) and durationFrames (${raw.durationFrames})`);
  }
  const expDuration = assertPositiveInt(
    raw.exposureFrames ?? raw.durationFrames ?? defaultCadence,
    `exposures[${index}].exposureFrames`
  );

  if (raw.opacity !== undefined && (typeof raw.opacity !== 'number' || !Number.isFinite(raw.opacity) || raw.opacity < 0 || raw.opacity > 1)) {
    throw new ValidationError(`exposures[${index}].opacity must be in [0, 1]`);
  }

  for (const numField of ['zIndex', 'offsetX', 'offsetY', 'scaleX', 'scaleY', 'rotationDeg']) {
    if (raw[numField] !== undefined && (typeof raw[numField] !== 'number' || !Number.isFinite(raw[numField]))) {
      throw new ValidationError(`exposures[${index}].${numField} must be a finite number`);
    }
  }

  const assetSource = raw.src ?? raw.filePath ?? raw.file_path ?? null;
  if (raw.svgGroupId !== undefined && (typeof raw.svgGroupId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(raw.svgGroupId))) {
    throw new ValidationError(`exposures[${index}].svgGroupId "${raw.svgGroupId}" contains invalid characters`);
  }

  return Object.freeze({
    exposureIndex: index,
    celId: typeof raw.celId === 'string' && raw.celId.trim() ? raw.celId.trim() : `${drawingId}_exp${index}`,
    drawingId,
    exposureFrames: expDuration,
    hold: Boolean(raw.hold),
    assetId: raw.assetId ?? null,
    src: assetSource,
    filePath: raw.filePath ?? raw.file_path ?? assetSource ?? null,
    atlasRect: raw.atlasRect ? Object.freeze({ ...raw.atlasRect }) : null,
    spriteFrame: raw.spriteFrame ?? null,
    svgGroupId: raw.svgGroupId ?? null,
    zIndex: raw.zIndex ?? null,
    opacity: raw.opacity ?? 1,
    offsetX: raw.offsetX ?? 0,
    offsetY: raw.offsetY ?? 0,
    scaleX: raw.scaleX ?? 1,
    scaleY: raw.scaleY ?? 1,
    rotationDeg: raw.rotationDeg ?? 0,
    notes: raw.notes ?? ''
  });
}

export class CelAnimationClip {
  constructor(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new ValidationError('CelAnimationClip spec must be an object');
    }
    const clipId = typeof spec.clipId === 'string' && spec.clipId.trim() ? spec.clipId.trim() : null;
    if (!clipId) {
      throw new ValidationError('CelAnimationClip requires a non-empty clipId');
    }

    const cadence = spec.cadence ?? spec.exposureCadence ?? 1;
    if (!CEL_CADENCES.includes(cadence)) {
      throw new ValidationError(`Clip "${clipId}" cadence must be 1, 2, or 3, got ${cadence}`);
    }

    const fps = spec.fps ?? 24;
    if (![24, 30, 60].includes(fps)) {
      throw new ValidationError(`Clip "${clipId}" fps must be 24, 30, or 60, got ${fps}`);
    }

    const startFrame = spec.startFrame === undefined ? 0 : assertIntFrame(spec.startFrame, `${clipId}.startFrame`);
    const rawExposures = Array.isArray(spec.exposures)
      ? spec.exposures
      : (Array.isArray(spec.cels) ? spec.cels : null);
    if (!rawExposures || rawExposures.length === 0) {
      throw new ValidationError(`Clip "${clipId}" requires non-empty exposures or cels array`);
    }

    const loopMode = resolveLoopMode(spec);
    const compiledExposures = [];
    let cursor = 0;
    for (let i = 0; i < rawExposures.length; i++) {
      const normalized = normalizeCelEntry(rawExposures[i], i, cadence);
      const start = cursor;
      const end = cursor + normalized.exposureFrames; // exclusive
      compiledExposures.push(Object.freeze({
        ...normalized,
        startFrame: start,
        endFrame: end
      }));
      cursor = end;
    }

    const naturalDurationFrames = cursor;
    const explicitDuration = spec.durationFrames !== undefined
      ? assertPositiveInt(spec.durationFrames, `${clipId}.durationFrames`)
      : naturalDurationFrames;

    this.clipId = clipId;
    this.name = spec.name ?? clipId;
    this.layerId = spec.layerId ?? clipId;
    this.layerOrder = Number.isFinite(spec.layerOrder) ? spec.layerOrder : (Number.isFinite(spec.zIndex) ? spec.zIndex : 0);
    this.fps = fps;
    this.startFrame = startFrame;
    this.cadence = cadence;
    this.loopMode = loopMode;
    this.loop = loopMode === 'loop' || loopMode === 'ping_pong';
    this.celType = spec.celType ?? null;
    this.svgSrc = spec.svgSrc ?? null;
    this.svgContent = spec.svgContent ?? null;
    this.pinned = Boolean(spec.pinned);
    this.characterId = spec.characterId ?? null;
    this.visible = spec.visible !== false;
    this.naturalDurationFrames = naturalDurationFrames;
    this.durationFrames = explicitDuration;
    this.exposures = Object.freeze(compiledExposures);

    // Precompute exact O(1) sequence lookup table (bounded by naturalDurationFrames)
    this._frameLookup = new Array(naturalDurationFrames);
    for (const exp of compiledExposures) {
      for (let f = exp.startFrame; f < exp.endFrame; f++) {
        this._frameLookup[f] = exp;
      }
    }
    Object.freeze(this._frameLookup);
  }

  getClipDurationFrames() {
    return this.durationFrames;
  }

  _mapGlobalToSequenceFrame(globalFrame) {
    assertIntFrame(globalFrame, 'frame');
    const localFrame = globalFrame - this.startFrame;
    if (localFrame < 0) {
      return { active: false, localFrame, sequenceFrame: -1, cycleIndex: 0 };
    }
    if (this.loopMode === 'once') {
      if (localFrame >= this.durationFrames || localFrame >= this.naturalDurationFrames) {
        return { active: false, localFrame, sequenceFrame: -1, cycleIndex: 0 };
      }
      return { active: true, localFrame, sequenceFrame: localFrame, cycleIndex: 0 };
    }
    if (this.loopMode === 'clamp') {
      if (localFrame >= this.durationFrames) {
        return { active: false, localFrame, sequenceFrame: -1, cycleIndex: 0 };
      }
      const clamped = Math.min(localFrame, this.naturalDurationFrames - 1);
      return { active: true, localFrame, sequenceFrame: clamped, cycleIndex: 0 };
    }
    if (this.loopMode === 'loop') {
      if (localFrame >= this.durationFrames) {
        return { active: false, localFrame, sequenceFrame: -1, cycleIndex: 0 };
      }
      const seqFrame = localFrame % this.naturalDurationFrames;
      const cycleIndex = Math.floor(localFrame / this.naturalDurationFrames);
      return { active: true, localFrame, sequenceFrame: seqFrame, cycleIndex };
    }
    // ping_pong
    if (localFrame >= this.durationFrames) {
      return { active: false, localFrame, sequenceFrame: -1, cycleIndex: 0 };
    }
    const n = this.naturalDurationFrames;
    if (n === 1) {
      return { active: true, localFrame, sequenceFrame: 0, cycleIndex: localFrame };
    }
    const span = (n - 1) * 2;
    const mod = localFrame % span;
    const cycleIndex = Math.floor(localFrame / span);
    const seqFrame = mod < n ? mod : span - mod;
    return { active: true, localFrame, sequenceFrame: seqFrame, cycleIndex };
  }

  getExposureAtFrame(frame) {
    const mapped = this._mapGlobalToSequenceFrame(frame);
    if (!mapped.active) return null;
    const exp = this._frameLookup[mapped.sequenceFrame];
    if (!exp) return null;
    const frameInExposure = mapped.sequenceFrame - exp.startFrame;
    const isHoldContinuation = frameInExposure > 0 || exp.hold;
    return {
      clipId: this.clipId,
      layerId: this.layerId,
      exposureIndex: exp.exposureIndex,
      celId: exp.celId,
      drawingId: exp.drawingId,
      startFrame: this.startFrame + exp.startFrame,
      endFrame: this.startFrame + exp.endFrame,
      sequenceStartFrame: exp.startFrame,
      sequenceEndFrame: exp.endFrame,
      durationFrames: exp.exposureFrames,
      frameInExposure,
      isKeyStart: frameInExposure === 0 && !exp.hold,
      isHold: isHoldContinuation,
      cadence: this.cadence,
      cycleIndex: mapped.cycleIndex
    };
  }

  getActiveCel(frame) {
    const mapped = this._mapGlobalToSequenceFrame(frame);
    if (!mapped.active || !this.visible) return null;
    const exp = this._frameLookup[mapped.sequenceFrame];
    if (!exp) return null;
    const frameInExposure = mapped.sequenceFrame - exp.startFrame;
    return {
      clipId: this.clipId,
      layerId: this.layerId,
      layerOrder: exp.zIndex ?? this.layerOrder,
      celId: exp.celId,
      drawingId: exp.drawingId,
      exposureIndex: exp.exposureIndex,
      frameInExposure,
      isHold: frameInExposure > 0 || exp.hold,
      assetId: exp.assetId,
      src: exp.src,
      filePath: exp.filePath,
      atlasRect: exp.atlasRect,
      spriteFrame: exp.spriteFrame,
      svgGroupId: exp.svgGroupId,
      opacity: exp.opacity,
      transform: {
        offsetX: exp.offsetX,
        offsetY: exp.offsetY,
        scaleX: exp.scaleX,
        scaleY: exp.scaleY,
        rotationDeg: exp.rotationDeg
      }
    };
  }

  evaluateAtFrame(frame) {
    const globalFrame = assertIntFrame(frame, 'frame');
    const mapped = this._mapGlobalToSequenceFrame(globalFrame);
    if (!mapped.active || !this.visible) {
      return {
        active: false,
        visible: false,
        frameIndex: globalFrame,
        clipId: this.clipId,
        layerId: this.layerId,
        layerOrder: this.layerOrder,
        clipFrame: mapped.localFrame,
        cycleIndex: mapped.cycleIndex,
        clipDurationFrames: this.durationFrames,
        naturalDurationFrames: this.naturalDurationFrames,
        loopMode: this.loopMode,
        cel: null,
        exposure: null,
        drawingId: null,
        celId: null
      };
    }
    const exp = this._frameLookup[mapped.sequenceFrame];
    const frameInExposure = mapped.sequenceFrame - exp.startFrame;
    const exposure = this.getExposureAtFrame(globalFrame);
    const cel = this.getActiveCel(globalFrame);
    return {
      active: true,
      visible: true,
      frameIndex: globalFrame,
      timeSec: globalFrame / this.fps,
      clipId: this.clipId,
      layerId: this.layerId,
      layerOrder: exp.zIndex ?? this.layerOrder,
      clipFrame: mapped.localFrame,
      sequenceFrame: mapped.sequenceFrame,
      cycleIndex: mapped.cycleIndex,
      clipDurationFrames: this.durationFrames,
      naturalDurationFrames: this.naturalDurationFrames,
      loopMode: this.loopMode,
      cadence: this.cadence,
      drawingId: exp.drawingId,
      celId: exp.celId,
      exposureIndex: exp.exposureIndex,
      frameInExposure,
      isHold: frameInExposure > 0 || exp.hold,
      cel,
      exposure
    };
  }

  getUniqueAssetSources() {
    const seen = new Map();
    for (const exp of this.exposures) {
      const ref = exp.assetId || exp.src || exp.filePath;
      if (!ref) continue;
      if (!seen.has(ref)) {
        seen.set(ref, {
          assetId: exp.assetId,
          src: exp.src,
          filePath: exp.filePath,
          drawingId: exp.drawingId,
          pinned: this.pinned
        });
      }
    }
    return [...seen.values()];
  }

  toXSheetRows() {
    const rows = [];
    for (let f = this.startFrame; f < this.startFrame + this.durationFrames; f++) {
      const evalState = this.evaluateAtFrame(f);
      rows.push({
        frame: f,
        active: evalState.active,
        clipId: this.clipId,
        layerId: this.layerId,
        drawingId: evalState.drawingId,
        celId: evalState.celId,
        exposureIndex: evalState.exposureIndex ?? null,
        isKeyStart: evalState.exposure?.isKeyStart ?? false,
        isHold: evalState.isHold ?? false,
        durationFrames: evalState.exposure?.durationFrames ?? 0,
        assetRef: evalState.cel?.assetId || evalState.cel?.src || evalState.cel?.filePath || evalState.cel?.svgGroupId || null
      });
    }
    return rows;
  }
}

export function compileCelClip(spec) {
  return spec instanceof CelAnimationClip ? spec : new CelAnimationClip(spec);
}

export class CelXSheet {
  constructor(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new ValidationError('CelXSheet spec must be an object');
    }
    this.xsheetId = typeof spec.xsheetId === 'string' && spec.xsheetId.trim() ? spec.xsheetId.trim() : 'XSHEET_MAIN';
    this.title = spec.title ?? this.xsheetId;
    this.fps = spec.fps ?? 24;
    if (![24, 30, 60].includes(this.fps)) {
      throw new ValidationError(`CelXSheet fps must be 24, 30, or 60, got ${this.fps}`);
    }

    const compiledTracks = [];
    const clipMap = new Map();

    const addClipInstance = (rawClip, fallbackLayerId, fallbackOrder, visible) => {
      const compiled = compileCelClip({
        ...rawClip,
        fps: rawClip.fps ?? this.fps,
        layerId: rawClip.layerId ?? fallbackLayerId,
        layerOrder: rawClip.layerOrder ?? fallbackOrder,
        visible: visible === false ? false : (rawClip.visible !== false)
      });
      if (clipMap.has(compiled.clipId)) {
        throw new ValidationError(`Duplicate clipId "${compiled.clipId}" in XSheet "${this.xsheetId}"`);
      }
      clipMap.set(compiled.clipId, compiled);
      return compiled;
    };

    if (Array.isArray(spec.tracks)) {
      spec.tracks.forEach((tr, ti) => {
        if (!tr || typeof tr !== 'object' || !tr.trackId) {
          throw new ValidationError(`XSheet track [${ti}] missing trackId`);
        }
        const clips = (tr.clips || []).map(c => addClipInstance(c, tr.layerId ?? tr.trackId, tr.layerOrder ?? ti, tr.visible !== false));
        compiledTracks.push(Object.freeze({
          trackId: tr.trackId,
          name: tr.name ?? tr.trackId,
          layerId: tr.layerId ?? tr.trackId,
          layerOrder: tr.layerOrder ?? ti,
          visible: tr.visible !== false,
          locked: Boolean(tr.locked),
          clips: Object.freeze(clips)
        }));
      });
    }

    if (Array.isArray(spec.clips) && spec.clips.length > 0) {
      const standalone = spec.clips.map((c, ci) => addClipInstance(c, c.layerId ?? c.clipId, c.layerOrder ?? compiledTracks.length + ci, c.visible !== false));
      compiledTracks.push(Object.freeze({
        trackId: 'DEFAULT_CLIPS',
        name: 'Clips',
        layerId: 'DEFAULT_CLIPS',
        layerOrder: compiledTracks.length,
        visible: true,
        locked: false,
        clips: Object.freeze(standalone)
      }));
    }

    compiledTracks.sort((a, b) => a.layerOrder - b.layerOrder);
    this.tracks = Object.freeze(compiledTracks);
    this.clips = clipMap;
    const maxEnd = Math.max(
      0,
      ...[...clipMap.values()].map(c => c.startFrame + c.getClipDurationFrames())
    );
    this.totalFrames = spec.totalFrames !== undefined
      ? assertPositiveInt(spec.totalFrames, 'xsheet.totalFrames')
      : Math.max(1, maxEnd);
  }

  getClipDurationFrames(clipId = null) {
    if (clipId) {
      const clip = this.clips.get(clipId);
      if (!clip) throw new ValidationError(`Unknown clipId "${clipId}"`);
      return clip.getClipDurationFrames();
    }
    return this.totalFrames;
  }

  getActiveCel(frame, filterLayerOrClipId = null) {
    const evalRes = this.evaluateAtFrame(frame);
    if (filterLayerOrClipId) {
      const match = evalRes.activeLayers.find(
        l => l.layerId === filterLayerOrClipId || l.clipId === filterLayerOrClipId || l.trackId === filterLayerOrClipId
      );
      return match ? match.cel : null;
    }
    return evalRes.activeLayers.length > 0 ? evalRes.activeLayers[evalRes.activeLayers.length - 1].cel : null;
  }

  getExposureAtFrame(frame, clipId = null) {
    assertIntFrame(frame, 'frame');
    if (clipId) {
      const clip = this.clips.get(clipId);
      if (!clip) throw new ValidationError(`Unknown clipId "${clipId}"`);
      return clip.getExposureAtFrame(frame);
    }
    const evalRes = this.evaluateAtFrame(frame);
    return evalRes.activeLayers.map(l => l.exposure).filter(Boolean);
  }

  evaluateAtFrame(frame) {
    const globalFrame = assertIntFrame(frame, 'frame');
    const activeLayers = [];
    for (const track of this.tracks) {
      if (!track.visible) continue;
      for (const clip of track.clips) {
        const state = clip.evaluateAtFrame(globalFrame);
        if (state.active) {
          activeLayers.push({
            ...state,
            trackId: track.trackId
          });
        }
      }
    }
    activeLayers.sort((a, b) => a.layerOrder - b.layerOrder);
    return {
      frameIndex: globalFrame,
      timeSec: globalFrame / this.fps,
      xsheetId: this.xsheetId,
      totalFrames: this.totalFrames,
      activeLayers
    };
  }

  toXSheetGrid({ startFrame = 0, endFrame = null } = {}) {
    const start = assertIntFrame(startFrame, 'startFrame');
    const end = endFrame === null ? this.totalFrames : assertPositiveInt(endFrame, 'endFrame');
    const rows = [];
    for (let f = start; f < end; f++) {
      const state = this.evaluateAtFrame(f);
      rows.push({
        frame: f,
        timeSec: state.timeSec,
        layers: state.activeLayers.map(l => ({
          trackId: l.trackId,
          clipId: l.clipId,
          layerId: l.layerId,
          drawingId: l.drawingId,
          celId: l.celId,
          exposureIndex: l.exposureIndex,
          isHold: l.isHold,
          durationFrames: l.exposure?.durationFrames ?? 0
        }))
      });
    }
    return rows;
  }
}

export function compileXSheet(spec) {
  return spec instanceof CelXSheet ? spec : new CelXSheet(spec);
}

// ============================================================
// Authoritative X-Sheet Editing Helpers (Mutate plain JSON spec cleanly without asset duplication)
// ============================================================

function findClipEntry(xsheetSpec, clipId) {
  for (const c of (xsheetSpec.clips || [])) {
    if (c.clipId === clipId) return { container: xsheetSpec.clips, clip: c };
  }
  for (const tr of (xsheetSpec.tracks || [])) {
    for (const c of (tr.clips || [])) {
      if (c.clipId === clipId) return { container: tr.clips, clip: c, track: tr };
    }
  }
  throw new ValidationError(`Clip "${clipId}" not found in XSheet`);
}

export function createCelClipFromSequence({
  clipId,
  name,
  layerId,
  layerOrder = 0,
  fps = 24,
  startFrame = 0,
  cadence = 2,
  playbackMode = 'once',
  celType = 'png_sequence',
  pinned = false,
  frames = []
}) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new ValidationError('createCelClipFromSequence requires a non-empty frames array');
  }
  const exposures = frames.map((item, idx) => ({
    celId: item.celId ?? `${clipId}_CEL_${String(idx + 1).padStart(3, '0')}`,
    drawingId: item.drawingId ?? `DRW_${String(idx + 1).padStart(3, '0')}`,
    exposureFrames: item.exposureFrames ?? cadence,
    hold: Boolean(item.hold),
    ...(item.assetId ? { assetId: item.assetId } : {}),
    ...(item.src ? { src: item.src } : {}),
    ...(item.filePath ? { filePath: item.filePath } : {}),
    ...(item.atlasRect ? { atlasRect: item.atlasRect } : {}),
    ...(item.spriteFrame !== undefined ? { spriteFrame: item.spriteFrame } : {}),
    ...(item.svgGroupId ? { svgGroupId: item.svgGroupId } : {})
  }));
  return {
    clipId,
    name: name ?? clipId,
    ...(layerId !== undefined ? { layerId } : {}),
    layerOrder,
    fps,
    startFrame,
    cadence,
    playbackMode,
    celType,
    pinned: Boolean(pinned),
    exposures
  };
}

export function assignDrawingToExposure(xsheetSpec, { clipId, exposureIndex, drawingId, assetId, src, filePath, svgGroupId, atlasRect, spriteFrame, hold }) {
  const { clip } = findClipEntry(xsheetSpec, clipId);
  const exposures = clip.exposures || clip.cels;
  if (!Array.isArray(exposures) || exposureIndex < 0 || exposureIndex >= exposures.length) {
    throw new ValidationError(`Exposure index ${exposureIndex} out of bounds for clip "${clipId}"`);
  }
  const entry = exposures[exposureIndex];
  if (drawingId !== undefined) {
    if (typeof drawingId !== 'string' || !drawingId.trim()) {
      throw new ValidationError('drawingId must be a non-empty string');
    }
    entry.drawingId = drawingId.trim();
  }
  if (assetId !== undefined) entry.assetId = assetId;
  if (src !== undefined) entry.src = src;
  if (filePath !== undefined) entry.filePath = filePath;
  if (svgGroupId !== undefined) entry.svgGroupId = svgGroupId;
  if (atlasRect !== undefined) entry.atlasRect = atlasRect;
  if (spriteFrame !== undefined) entry.spriteFrame = spriteFrame;
  if (hold !== undefined) entry.hold = Boolean(hold);
  return compileXSheet(xsheetSpec);
}

export function setExposureDuration(xsheetSpec, { clipId, exposureIndex, exposureFrames }) {
  assertPositiveInt(exposureFrames, 'exposureFrames');
  const { clip } = findClipEntry(xsheetSpec, clipId);
  const exposures = clip.exposures || clip.cels;
  if (!Array.isArray(exposures) || exposureIndex < 0 || exposureIndex >= exposures.length) {
    throw new ValidationError(`Exposure index ${exposureIndex} out of bounds for clip "${clipId}"`);
  }
  exposures[exposureIndex].exposureFrames = exposureFrames;
  delete exposures[exposureIndex].durationFrames;
  return compileXSheet(xsheetSpec);
}

export function duplicateCelClip(xsheetSpec, { sourceClipId, newClipId, startFrame = null, trackId = null }) {
  const { clip: srcClip, track } = findClipEntry(xsheetSpec, sourceClipId);
  if (!newClipId || typeof newClipId !== 'string') {
    throw new ValidationError('newClipId is required to duplicate cel clip');
  }
  const cloned = JSON.parse(JSON.stringify(srcClip));
  cloned.clipId = newClipId;
  cloned.name = `${srcClip.name || srcClip.clipId} (Copy)`;
  if (startFrame !== null && startFrame !== undefined) {
    cloned.startFrame = assertIntFrame(startFrame, 'startFrame');
  }
  // Shared drawing/asset references preserved without copying files on disk!
  if (trackId) {
    const destTrack = (xsheetSpec.tracks || []).find(t => t.trackId === trackId);
    if (!destTrack) throw new ValidationError(`Destination track "${trackId}" not found`);
    destTrack.clips = destTrack.clips || [];
    destTrack.clips.push(cloned);
  } else if (track) {
    track.clips.push(cloned);
  } else {
    xsheetSpec.clips = xsheetSpec.clips || [];
    xsheetSpec.clips.push(cloned);
  }
  compileXSheet(xsheetSpec);
  return cloned;
}
