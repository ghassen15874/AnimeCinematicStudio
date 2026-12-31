import { buildSceneTimeline, frameToTime, timeToFrame } from '../timeline/timeline.js';
import { compileXSheet } from '../animation/cel-sheet.js';
import { CameraController, resolveShotCinematography } from '../camera/camera-controller.js';
import { Compositor2D, COMPOSITING_STAGES } from '../render2d/compositor-2d.js';
import { MultiPlane25D } from '../render25d/multiplane-25d.js';
import { EffectsEngine } from '../effects/effects-engine.js';
import { WebGLManager } from '../webgl/webgl-manager.js';
import { AssetReadinessManager, DEFAULT_CEL_LRU_CAPACITY } from '../assets/runtime-loader.js';
import { deepFreeze } from '../core/freeze.js';
import { AssetError, StudioError, ValidationError } from '../core/errors.js';

/**
 * Unifies 2D compositing, 2.5D multi-plane depth projection, WebGL atmospheric pipeline,
 * deterministic asset readiness, cached per-shot EffectsEngine, and audio cue timing.
 */
export class SceneComposition {
  constructor(sceneHandleOrConfig, options = {}) {
    const config = sceneHandleOrConfig?.config ? sceneHandleOrConfig.config : sceneHandleOrConfig;
    if (!config || !config.scene_id || !Array.isArray(config.shots)) {
      throw new ValidationError('SceneComposition requires a valid scene config or loadScene() handle');
    }

    this.scene_id = config.scene_id;
    this.config = config;
    this.fps = config.fps ?? 24;
    this.width = options.width ?? config.width ?? 3840;
    this.height = options.height ?? config.height ?? 2160;
    this.timeline = sceneHandleOrConfig?.timeline || buildSceneTimeline(config);
    this.sceneAssets = options.assets || sceneHandleOrConfig?.assets || { scene_id: this.scene_id, bindings: [] };
    this.disposed = false;
    this._activeConfiguredShotId = null;

    this.assetMap = new Map();
    for (const b of this.sceneAssets.bindings || []) {
      this.assetMap.set(b.asset_id, b);
    }

    this.lookaheadFrames = Number.isInteger(options.lookaheadFrames) && options.lookaheadFrames >= 0
      ? options.lookaheadFrames
      : 4;
    this.hasCelAssets = false;

    const requiredAssetSources = [];
    const registerSourceSpec = (assetKey, src, meta = {}) => {
      requiredAssetSources.push({ assetId: assetKey, src, ...meta });
    };

    const sceneXSheet = config.xsheet ? compileXSheet(config.xsheet) : null;

    this._shotRuntimes = new Map();
    for (const slot of this.timeline.slots) {
      const sh = slot.shot;
      const fxCfg = {
        ...(config.effects || {}),
        ...(sh.effects || {}),
        ...(sh.atmosphere || {}),
        seed: sh.effects?.seed ?? config.effects?.seed ?? 1337,
        fps: this.fps
      };

      const normalizedFx = { seed: fxCfg.seed, fps: this.fps };
      const allowedFxKeys = [
        'atmospheric_fog', 'rain', 'floating_dust', 'wind_particles',
        'light_rays', 'bloom_prep', 'depth_blur_prep', 'camera_shake',
        'heat_distortion_prep', 'color_grading'
      ];
      for (const k of allowedFxKeys) {
        if (k === 'rain' && typeof fxCfg.rain === 'boolean') {
          normalizedFx.rain = { enabled: fxCfg.rain };
        } else if (fxCfg[k] && typeof fxCfg[k] === 'object') {
          normalizedFx[k] = fxCfg[k];
        }
      }

      const baseCamCfg = sh.camera || config.camera || {};
      const synthCam = resolveShotCinematography({ ...sh, camera: baseCamCfg }, this.width, this.height);
      const mergedShakes = [
        ...(synthCam.shakes || []),
        ...(normalizedFx.camera_shake?.impulses || [])
      ];

      const camera = new CameraController({
        fps: this.fps,
        initial: synthCam.initial || {},
        keyframes: synthCam.keyframes || [],
        shakes: mergedShakes,
        handheld: synthCam.handheld || null
      });

      const shotXSheet = sh.xsheet ? compileXSheet(sh.xsheet) : sceneXSheet;
      const boundClipIds = new Set();

      const rawLayers = [
        ...(Array.isArray(sh.layers) && sh.layers.length > 0 ? sh.layers : config.layers || []).map(l => {
          const bound = l.assetId ? this.assetMap.get(l.assetId) : null;
          let nextLayer = (bound?.atlas && !l.spriteAtlas) ? { ...l, spriteAtlas: bound.atlas } : { ...l };
          if (!nextLayer.celClip && nextLayer.clipId && shotXSheet?.clips.has(nextLayer.clipId)) {
            nextLayer.celClip = shotXSheet.clips.get(nextLayer.clipId);
          }
          if (nextLayer.celClip?.clipId) boundClipIds.add(nextLayer.celClip.clipId);
          return nextLayer;
        }),
        ...((sh.character_positioning || []).map((cp, idx) => {
          const bound = cp.asset_id ? this.assetMap.get(cp.asset_id) : null;
          return {
            id: cp.layerId || `char_${cp.character_id}_${idx}`,
            type: 'character_art',
            characterId: cp.character_id,
            assetId: cp.asset_id || null,
            filePath: cp.file_path || null,
            src: cp.src || null,
            zIndex: cp.zIndex ?? (40 + idx),
            depthZ: cp.depthZ ?? 0,
            parallaxFactor: cp.parallaxFactor ?? 1,
            x: cp.x ?? 0,
            y: cp.y ?? 0,
            anchorX: cp.anchorX ?? 0.5,
            anchorY: cp.anchorY ?? 0.5,
            flipX: Boolean(cp.flipX),
            boxWidth: cp.boxWidth ?? null,
            boxHeight: cp.boxHeight ?? null,
            fit: cp.fit || 'contain',
            scaleX: cp.scaleX ?? 1,
            scaleY: cp.scaleY ?? 1,
            rotationDeg: cp.rotationDeg ?? 0,
            opacity: cp.opacity ?? 1,
            exposureCadence: cp.exposureCadence ?? 1,
            expression: cp.expression || 'default',
            pose: cp.pose || 'idle',
            spriteFrame: cp.spriteFrame ?? 0,
            atlasRect: cp.atlasRect || null,
            spriteAtlas: cp.spriteAtlas || bound?.atlas || null,
            keyframes: cp.keyframes || []
          };
        }))
      ];

      // Auto-materialize any X-sheet clips not explicitly attached to a layer
      if (shotXSheet) {
        for (const tr of shotXSheet.tracks) {
          for (const clip of tr.clips) {
            if (boundClipIds.has(clip.clipId)) continue;
            boundClipIds.add(clip.clipId);
            rawLayers.push({
              id: `xsheet_${clip.clipId}`,
              type: clip.celType === 'svg_groups' ? 'svg_cel' : 'cel_sequence',
              stage: 'characters',
              clipId: clip.clipId,
              celClip: clip,
              svgContent: clip.svgContent || null,
              characterId: clip.characterId || null,
              zIndex: 50 + (clip.layerOrder ?? tr.layerOrder ?? 0),
              depthZ: 0,
              fit: 'contain',
              anchorX: 0.5,
              anchorY: 0.5,
              visible: tr.visible && clip.visible
            });
          }
        }
      }

      const compositor2D = new Compositor2D({
        width: this.width,
        height: this.height,
        fps: this.fps,
        layers: rawLayers
      });

      for (const layer of compositor2D.layers) {
        if (layer.celClip) {
          const clip = layer.celClip;
          for (const exp of clip.exposures) {
            const key = exp.assetId || exp.filePath || exp.src;
            if (!key) continue;
            const bound = exp.assetId ? this.assetMap.get(exp.assetId) : null;
            const resolvedSrc = exp.src || bound?.src || bound?.file_path || exp.filePath;
            if (!clip.pinned) this.hasCelAssets = true;
            registerSourceSpec(key, resolvedSrc || null, {
              pinned: Boolean(clip.pinned),
              cacheGroup: 'cel'
            });
          }
        } else if (layer.compiledRig) {
          for (const dep of layer.compiledRig.collectAssetDependencies()) {
            const bound = dep.assetId ? this.assetMap.get(dep.assetId) : null;
            const resolvedSrc = dep.src || bound?.src || bound?.file_path || null;
            registerSourceSpec(dep.assetKey, resolvedSrc, {
              pinned: dep.pinned,
              cacheGroup: dep.cacheGroup
            });
          }
          if (layer.compiledRig.hybridCelClip && !layer.compiledRig.hybridCelClip.pinned) {
            this.hasCelAssets = true;
          }
        } else {
          const assetKey = layer.assetId || layer.filePath || layer.src;
          if (assetKey) {
            const bound = layer.assetId ? this.assetMap.get(layer.assetId) : null;
            const resolvedSrc = layer.src || bound?.src || bound?.file_path || layer.filePath;
            registerSourceSpec(assetKey, resolvedSrc || null, {
              pinned: true,
              cacheGroup: 'static'
            });
          }
        }
      }

      const effects = new EffectsEngine(normalizedFx);

      this._shotRuntimes.set(sh.shot_id, {
        shot: sh,
        camera,
        compositor2D,
        effects,
        fxConfig: normalizedFx
      });
    }

    const uniquePinned = new Set(requiredAssetSources.filter(s => s.pinned).map(s => s.assetId)).size;
    const defaultCap = this.hasCelAssets
      ? uniquePinned + (options.celCacheCapacity ?? DEFAULT_CEL_LRU_CAPACITY)
      : Infinity;

    this.assetLoader = new AssetReadinessManager({
      imageLoader: options.imageLoader,
      maxCacheEntries: options.maxCacheEntries ?? defaultCap,
      lookaheadFrames: this.lookaheadFrames,
      onEvict: options.onAssetEvict
    });

    for (const srcItem of requiredAssetSources) {
      this.assetLoader.registerAssetSource(srcItem.assetId, srcItem.src, srcItem);
    }

    this.multiPlane = new MultiPlane25D({ width: this.width, height: this.height });
    this.webgl = new WebGLManager({
      width: this.width,
      height: this.height,
      canvas: options.canvas || null,
      postProcessing: Boolean(options.postProcessing),
      forceFallback: options.forceWebGLFallback ?? !options.canvas,
      allowFallbackOnLimit: options.allowFallbackOnLimit ?? false,
      allowFallbackOnContextLoss: options.allowFallbackOnContextLoss ?? true,
      effects: config.effects?.presets || {}
    });
    this.webgl.initialize();
  }

  getFrameAssetWindow(t, lookaheadFrames = this.lookaheadFrames) {
    const resolved = this.timeline.resolveShotAtTime(t);
    if (!resolved) return { frameIndex: 0, requiredIds: [], lookaheadIds: [] };
    const rt = this._shotRuntimes.get(resolved.shot_id);
    const frameIndex = resolved.frameIndex;

    const collectAt = (fIdx) => {
      const ids = [];
      const evalT = frameToTime(fIdx, this.fps);
      const layers = rt.compositor2D.evaluateLayers(evalT, { fps: this.fps, frameIndex: fIdx });
      for (const l of layers) {
        if (!l.visible) continue;
        if (l.compiledRig) {
          if (l.rigEvaluation?.mode === 'cel_drawing' && l.rigEvaluation.celAsset) {
            const ck = l.rigEvaluation.celAsset.assetId || l.rigEvaluation.celAsset.src;
            if (ck) ids.push(ck);
          } else if (l.rigEvaluation?.renderList) {
            for (const item of l.rigEvaluation.renderList) {
              const ik = item.assetId || item.src;
              if (ik) ids.push(ik);
            }
          }
          continue;
        }
        const key = l.assetId || l.filePath || l.src;
        if (key) ids.push(key);
      }
      return ids;
    };

    const pinnedIds = [];
    for (const [id, rec] of this.assetLoader.records.entries()) {
      if (rec.pinned) pinnedIds.push(id);
    }

    const requiredIds = [...new Set([...pinnedIds, ...collectAt(frameIndex)])];
    const reqSet = new Set(requiredIds);
    const lookaheadIds = [];
    for (let offset = 1; offset <= lookaheadFrames; offset++) {
      for (const id of collectAt(frameIndex + offset)) {
        if (!reqSet.has(id) && !lookaheadIds.includes(id)) {
          lookaheadIds.push(id);
        }
      }
    }
    return { frameIndex, requiredIds, lookaheadIds };
  }

  async waitUntilReady() {
    if (this.disposed) throw new StudioError('COMPOSITION_DISPOSED', `SceneComposition ${this.scene_id} is disposed`);
    if (!this.hasCelAssets) {
      return await this.assetLoader.ensureAllReady();
    }
    const win0 = this.getFrameAssetWindow(0, this.lookaheadFrames);
    return await this.assetLoader.ensurePinnedAndWindowReady(win0.requiredIds, win0.lookaheadIds, {
      awaitLookahead: true
    });
  }

  async prepareAtFrame(frameIndex, options = {}) {
    return await this.prepareAtTime(frameToTime(frameIndex, this.fps), options);
  }

  async prepareAtTime(t, options = {}) {
    if (this.disposed) throw new StudioError('COMPOSITION_DISPOSED', `SceneComposition ${this.scene_id} is disposed`);
    const lookahead = options.lookaheadFrames ?? this.lookaheadFrames;
    const win = this.getFrameAssetWindow(t, lookahead);
    return await this.assetLoader.ensureWindowReady(win.requiredIds, win.lookaheadIds, options);
  }

  resolveAudioCuesAtTime(t, shotInfo) {
    const active = [];
    const sceneCues = this.config.audio?.cues || [];
    const shotCues = shotInfo?.shot?.audio?.cues || [];
    for (const c of sceneCues) {
      const start = c.t ?? c.start_sec ?? 0;
      const dur = c.duration_sec ?? 0.5;
      if (t >= start - 1e-6 && t <= start + dur) {
        active.push({ ...c, scope: 'scene', localOffset: t - start });
      }
    }
    if (shotInfo) {
      for (const c of shotCues) {
        const start = c.t ?? c.start_sec ?? 0;
        const dur = c.duration_sec ?? 0.5;
        if (shotInfo.localTime >= start - 1e-6 && shotInfo.localTime <= start + dur) {
          active.push({ ...c, scope: 'shot', shot_id: shotInfo.shot_id, localOffset: shotInfo.localTime - start });
        }
      }
    }
    return active;
  }

  evaluateAtFrame(frameIndex, options = {}) {
    return this.evaluateAtTime(frameToTime(frameIndex, this.fps), options);
  }

  evaluateAtTime(t, { strictAssetReadiness = false } = {}) {
    if (this.disposed) {
      throw new StudioError('COMPOSITION_DISPOSED', `SceneComposition ${this.scene_id} is disposed`);
    }
    const resolved = this.timeline.resolveShotAtTime(t);
    if (!resolved) return null;

    const rt = this._shotRuntimes.get(resolved.shot_id);
    const camState = rt.camera.evaluate(resolved.localTime);
    const layers2D = rt.compositor2D.evaluateLayers(resolved.localTime, { fps: this.fps, frameIndex: resolved.frameIndex });

    if (strictAssetReadiness) {
      for (const layer of layers2D) {
        if (!layer.visible) continue;
        if (layer.rigEvaluation) {
          const rigKeys = layer.rigEvaluation.mode === 'cel_drawing'
            ? [layer.rigEvaluation.celAsset?.assetId || layer.rigEvaluation.celAsset?.src].filter(Boolean)
            : (layer.rigEvaluation.renderList || []).map(it => it.assetId || it.src).filter(Boolean);
          for (const rk of rigKeys) {
            const st = this.assetLoader.getStatus(rk);
            if (!st || st.status !== 'ready') {
              throw new AssetError('ASSET_NOT_READY', `Required rig asset "${rk}" is in state "${st?.status || 'unregistered'}" at seek(${t})`, {
                assetId: rk,
                status: st?.status || 'unregistered'
              });
            }
          }
          continue;
        }
        const key = layer.assetId || layer.filePath || layer.src;
        if (key) {
          const st = this.assetLoader.getStatus(key);
          if (!st || st.status !== 'ready') {
            throw new AssetError('ASSET_NOT_READY', `Required asset "${key}" is in state "${st?.status || 'unregistered'}" at seek(${t})`, {
              assetId: key,
              status: st?.status || 'unregistered'
            });
          }
        }
      }
    }

    const planes25D = this.multiPlane.project(layers2D, camState);

    // Cache active shot FX config: never recreate EffectsEngine per frame inside the same shot!
    if (this._activeConfiguredShotId !== resolved.shot_id) {
      this.webgl.configure({ effects: rt.fxConfig });
      this._activeConfiguredShotId = resolved.shot_id;
    }
    const fxState = this.webgl.seek(t, camState);

    const assetIdSet = new Set(resolved.shot.asset_refs || []);
    for (const l of layers2D) {
      if (l.assetId) assetIdSet.add(l.assetId);
    }
    const assetRefs = [...assetIdSet].map(id => this.assetMap.get(id) || { asset_id: id, bound: false });

    return deepFreeze({
      scene_id: this.scene_id,
      shot_id: resolved.shot_id,
      frameIndex: resolved.frameIndex,
      time: t,
      localTime: resolved.localTime,
      progress: resolved.progress,
      camera: camState,
      planes: planes25D,
      effects: fxState,
      lighting: resolved.shot.lighting || this.config.lighting,
      compositingOrder: COMPOSITING_STAGES,
      pipelineInfo: this.webgl.getPipelineInfo(),
      assetRefs,
      assetReadiness: this.assetLoader.getReport(),
      assetCacheStats: this.assetLoader.getCacheStats(),
      audioCues: this.resolveAudioCuesAtTime(t, resolved),
      webglStats: this.webgl.getResourceStats()
    });
  }

  renderAtTime(t, options = {}) {
    const state = this.evaluateAtTime(t, options);
    const glResult = this.webgl.render();
    if (options.ctx2d && state) {
      const rt = this._shotRuntimes.get(state.shot_id);
      rt.compositor2D.renderToCanvas2D(
        options.ctx2d,
        this.width,
        this.height,
        state.planes,
        this.assetLoader.getReadyImageMap(),
        { useProjected: true }
      );
    }
    return { state, webgl: glResult };
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    this.multiPlane.width = width;
    this.multiPlane.height = height;
    this.webgl.resize(width, height);
  }

  dispose() {
    if (this.disposed) return;
    this.webgl.dispose();
    this.assetLoader.clear();
    this._shotRuntimes.clear();
    this.assetMap.clear();
    this._activeConfiguredShotId = null;
    this.disposed = true;
  }
}

export function composeSceneAtTime(sceneHandleOrConfig, t, options = {}) {
  const comp = new SceneComposition(sceneHandleOrConfig, options);
  try {
    return comp.evaluateAtTime(t, options);
  } finally {
    comp.dispose();
  }
}
