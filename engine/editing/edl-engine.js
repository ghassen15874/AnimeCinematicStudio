import { deepFreeze } from '../core/freeze.js';
import { ValidationError } from '../core/errors.js';

const SCENE_ID_RE = /^SC[0-9]{3,}$/;
const SHOT_ID_RE = /^SH[0-9]{3,}$/;
const CLIP_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;

/**
 * Convert non-negative seconds or integer frames strictly into an integer frame index.
 */
export function normalizeToFrames(framesVal, secVal, fps = 24, label = 'frames') {
  if (framesVal !== undefined && framesVal !== null) {
    if (!Number.isInteger(framesVal) || framesVal < 0) {
      throw new ValidationError(`EDL ${label} must be a non-negative integer frame index, got ${framesVal}`);
    }
    return framesVal;
  }
  if (secVal !== undefined && secVal !== null) {
    if (typeof secVal !== 'number' || !Number.isFinite(secVal) || secVal < 0) {
      throw new ValidationError(`EDL ${label} seconds must be >= 0, got ${secVal}`);
    }
    return Math.round(secVal * fps);
  }
  return null;
}

/**
 * Build a deterministic, integer-frame-accurate Edit Decision List (EDL) across multiple scenes & shots.
 * At 24 FPS every timestamp is computed solely as frameIndex / fps (no cumulative float drift).
 */
export class EdlTimeline {
  constructor(config = {}) {
    this.edlId = config.edlId || 'EDL_MAIN';
    this.projectId = config.projectId || 'default_project';
    this.fps = config.fps ?? 24;
    if (![24, 30, 60].includes(this.fps)) {
      throw new ValidationError(`Unsupported EDL fps ${this.fps}`);
    }
    this.sceneOrder = Array.isArray(config.sceneOrder) ? [...config.sceneOrder] : [];
    for (const sid of this.sceneOrder) {
      if (!SCENE_ID_RE.test(sid)) {
        throw new ValidationError(`Invalid sceneId "${sid}" in EDL sceneOrder`);
      }
    }

    this.clips = [];
    this.transitions = [];
    this.totalFrames = 0;

    if (Array.isArray(config.clips)) {
      this._buildClips(config.clips);
    }
  }

  _buildClips(rawClips) {
    const seenIds = new Set();
    let cursorFrame = 0;

    for (let i = 0; i < rawClips.length; i++) {
      const c = rawClips[i];
      if (!c || !CLIP_ID_RE.test(String(c.clipId || ''))) {
        throw new ValidationError(`Invalid EDL clipId "${c?.clipId}" at index ${i}`);
      }
      if (seenIds.has(c.clipId)) {
        throw new ValidationError(`Duplicate EDL clipId "${c.clipId}"`);
      }
      seenIds.add(c.clipId);

      if (!SCENE_ID_RE.test(String(c.sceneId || ''))) {
        throw new ValidationError(`Invalid EDL clip sceneId "${c.sceneId}"`);
      }
      if (!SHOT_ID_RE.test(String(c.shotId || ''))) {
        throw new ValidationError(`Invalid EDL clip shotId "${c.shotId}"`);
      }
      if (this.sceneOrder.length > 0 && !this.sceneOrder.includes(c.sceneId)) {
        throw new ValidationError(`Clip "${c.clipId}" references scene "${c.sceneId}" outside sceneOrder`);
      }

      const inFrame = normalizeToFrames(c.inFrame, c.inSec, this.fps, `${c.clipId}.inFrame`) ?? 0;
      const explicitOut = normalizeToFrames(c.outFrame, c.outSec, this.fps, `${c.clipId}.outFrame`);
      const explicitDur = normalizeToFrames(c.durationFrames, c.durationSec, this.fps, `${c.clipId}.durationFrames`);

      let outFrame;
      if (explicitOut !== null) {
        outFrame = explicitOut;
      } else if (explicitDur !== null) {
        outFrame = inFrame + explicitDur;
      } else {
        throw new ValidationError(`Clip "${c.clipId}" must specify outFrame/outSec or durationFrames/durationSec`);
      }

      if (outFrame <= inFrame) {
        throw new ValidationError(`Clip "${c.clipId}" has invalid in/out bounds [${inFrame}, ${outFrame})`);
      }
      const clipFrames = outFrame - inFrame;

      if (c.sourceDurationFrames !== undefined) {
        if (!Number.isInteger(c.sourceDurationFrames) || outFrame > c.sourceDurationFrames) {
          throw new ValidationError(`Clip "${c.clipId}" outFrame ${outFrame} exceeds sourceDurationFrames ${c.sourceDurationFrames}`);
        }
      }

      // Incoming transition overlap onto the previous clip
      const transIn = c.transitionIn ? {
        type: c.transitionIn.type || 'hard_cut',
        durationFrames: normalizeToFrames(
          c.transitionIn.durationFrames,
          c.transitionIn.durationSec,
          this.fps,
          `${c.clipId}.transitionIn`
        ) ?? 0,
        params: c.transitionIn.params ? structuredClone(c.transitionIn.params) : {}
      } : { type: 'hard_cut', durationFrames: 0, params: {} };

      if (i === 0 && transIn.durationFrames > 0 && !['fade_from_black', 'fade_through_color'].includes(transIn.type)) {
        throw new ValidationError(`First clip "${c.clipId}" cannot have overlap transition "${transIn.type}" without outgoing clip`);
      }

      if (transIn.durationFrames > clipFrames) {
        throw new ValidationError(`Clip "${c.clipId}" transitionIn (${transIn.durationFrames}f) exceeds clip length (${clipFrames}f)`);
      }

      let timelineStartFrame;
      const explicitStart = normalizeToFrames(c.timelineStartFrame, c.timelineStartSec, this.fps, `${c.clipId}.timelineStartFrame`);

      const prev = this.clips[i - 1] || null;
      const isOverlapTransition = i > 0 && transIn.durationFrames > 0 &&
        !['fade_from_black'].includes(transIn.type);

      if (explicitStart !== null) {
        timelineStartFrame = explicitStart;
        if (i === 0 && timelineStartFrame !== 0) {
          throw new ValidationError(`First EDL clip "${c.clipId}" must start at frame 0, got ${timelineStartFrame}`);
        }
        if (prev) {
          if (timelineStartFrame < prev.timelineStartFrame) {
            throw new ValidationError(`Clip "${c.clipId}" starts at frame ${timelineStartFrame} before previous clip start ${prev.timelineStartFrame}`);
          }
          if (isOverlapTransition) {
            const expectedOverlapStart = prev.timelineEndFrame - transIn.durationFrames;
            if (timelineStartFrame !== expectedOverlapStart) {
              throw new ValidationError(`Clip "${c.clipId}" overlap start ${timelineStartFrame} does not match previous clip end ${prev.timelineEndFrame} minus transition ${transIn.durationFrames} (${expectedOverlapStart})`);
            }
          } else if (timelineStartFrame !== cursorFrame) {
            throw new ValidationError(`Clip "${c.clipId}" leaves invalid gap or unintended overlap (${timelineStartFrame} != ${cursorFrame})`);
          }
        }
      } else {
        timelineStartFrame = (prev && isOverlapTransition)
          ? prev.timelineEndFrame - transIn.durationFrames
          : cursorFrame;
      }

      if (timelineStartFrame < 0) {
        throw new ValidationError(`Clip "${c.clipId}" resolved negative timelineStartFrame ${timelineStartFrame}`);
      }

      if (prev && isOverlapTransition) {
        const prevTransOut = prev.transitionOut?.durationFrames || 0;
        if (transIn.durationFrames > prev.clipFrames - prevTransOut) {
          throw new ValidationError(`Transition overlap (${transIn.durationFrames}f) into "${c.clipId}" overlaps prior transition inside "${prev.clipId}"`);
        }
      }

      const transOut = c.transitionOut ? {
        type: c.transitionOut.type || 'hard_cut',
        durationFrames: normalizeToFrames(
          c.transitionOut.durationFrames,
          c.transitionOut.durationSec,
          this.fps,
          `${c.clipId}.transitionOut`
        ) ?? 0,
        params: c.transitionOut.params ? structuredClone(c.transitionOut.params) : {}
      } : { type: 'hard_cut', durationFrames: 0, params: {} };

      if (transOut.durationFrames > clipFrames) {
        throw new ValidationError(`Clip "${c.clipId}" transitionOut (${transOut.durationFrames}f) exceeds clip length (${clipFrames}f)`);
      }

      const timelineEndFrame = timelineStartFrame + clipFrames;
      const clipRecord = {
        index: i,
        clipId: c.clipId,
        sceneId: c.sceneId,
        shotId: c.shotId,
        inFrame,
        outFrame,
        clipFrames,
        timelineStartFrame,
        timelineEndFrame,
        timelineStartSec: timelineStartFrame / this.fps,
        timelineEndSec: timelineEndFrame / this.fps,
        transitionIn: transIn,
        transitionOut: transOut,
        metadata: c.metadata ? structuredClone(c.metadata) : {}
      };

      this.clips.push(clipRecord);

      if (prev && isOverlapTransition) {
        this.transitions.push({
          transitionId: `TR_${prev.clipId}_TO_${clipRecord.clipId}`,
          kind: 'overlap',
          type: transIn.type,
          fromClipId: prev.clipId,
          toClipId: clipRecord.clipId,
          startFrame: timelineStartFrame,
          endFrame: prev.timelineEndFrame,
          durationFrames: transIn.durationFrames,
          params: transIn.params
        });
      }

      // Standalone single-clip entry transitions (e.g. fade_from_black at start of clip)
      if (transIn.durationFrames > 0 && (!prev || transIn.type === 'fade_from_black')) {
        this.transitions.push({
          transitionId: `TR_IN_${clipRecord.clipId}`,
          kind: 'fade_in',
          type: transIn.type,
          fromClipId: null,
          toClipId: clipRecord.clipId,
          startFrame: timelineStartFrame,
          endFrame: timelineStartFrame + transIn.durationFrames,
          durationFrames: transIn.durationFrames,
          params: transIn.params
        });
      }

      // Standalone outgoing transitions (e.g. fade_to_black at tail of clip)
      if (transOut.durationFrames > 0 && ['fade_to_black', 'fade_through_color'].includes(transOut.type)) {
        this.transitions.push({
          transitionId: `TR_OUT_${clipRecord.clipId}`,
          kind: 'fade_out',
          type: transOut.type,
          fromClipId: clipRecord.clipId,
          toClipId: null,
          startFrame: timelineEndFrame - transOut.durationFrames,
          endFrame: timelineEndFrame,
          durationFrames: transOut.durationFrames,
          params: transOut.params
        });
      }

      cursorFrame = Math.max(cursorFrame, timelineEndFrame);
    }

    // Validate scene order consistency across consecutive scene appearances if sceneOrder is declared
    if (this.sceneOrder.length > 0 && this.clips.length > 0) {
      let lastOrderIdx = -1;
      for (const clip of this.clips) {
        const idx = this.sceneOrder.indexOf(clip.sceneId);
        if (idx < lastOrderIdx) {
          throw new ValidationError(`Clip "${clip.clipId}" (scene ${clip.sceneId}) violates declared sceneOrder progression`);
        }
        lastOrderIdx = idx;
      }
    }

    this.totalFrames = cursorFrame;
  }

  getTotalDurationSec() {
    return this.totalFrames / this.fps;
  }

  /**
   * Resolve exact deterministic clip(s) and transition state at integer globalFrameIndex.
   */
  resolveAtFrame(globalFrameIndex) {
    if (!Number.isInteger(globalFrameIndex) || globalFrameIndex < 0 || globalFrameIndex >= this.totalFrames) {
      return null;
    }

    const activeClips = [];
    for (const clip of this.clips) {
      if (globalFrameIndex >= clip.timelineStartFrame && globalFrameIndex < clip.timelineEndFrame) {
        const offset = globalFrameIndex - clip.timelineStartFrame;
        const localFrame = clip.inFrame + offset;
        activeClips.push({
          clip,
          clipId: clip.clipId,
          sceneId: clip.sceneId,
          shotId: clip.shotId,
          offsetFrames: offset,
          localFrame,
          localTimeSec: localFrame / this.fps
        });
      }
    }

    const activeTransition = this.transitions.find(
      tr => globalFrameIndex >= tr.startFrame && globalFrameIndex < tr.endFrame
    ) || null;

    let transitionState = null;
    if (activeTransition) {
      const k = globalFrameIndex - activeTransition.startFrame;
      const n = activeTransition.durationFrames;
      const progress = n <= 1 ? 0.5 : k / (n - 1);
      transitionState = {
        ...activeTransition,
        transitionFrameIndex: k,
        isFirstTransitionFrame: k === 0,
        isLastTransitionFrame: k === n - 1,
        progress: Number(progress.toFixed(6))
      };
    }

    return deepFreeze({
      frameIndex: globalFrameIndex,
      timestampSec: globalFrameIndex / this.fps,
      fps: this.fps,
      activeClips,
      transition: transitionState
    });
  }

  toJSON() {
    return {
      schema: 'edl_timeline/v1',
      edlId: this.edlId,
      projectId: this.projectId,
      fps: this.fps,
      totalFrames: this.totalFrames,
      totalDurationSec: this.getTotalDurationSec(),
      sceneOrder: [...this.sceneOrder],
      clips: this.clips.map(c => ({ ...c })),
      transitions: this.transitions.map(t => ({ ...t }))
    };
  }
}

export function buildEdlTimeline(config) {
  return new EdlTimeline(config);
}
