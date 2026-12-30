import { buildSceneTimeline, frameToTime } from '../timeline/timeline.js';
import { CameraController, resolveShotCinematography } from '../camera/camera-controller.js';
import { Compositor2D, COMPOSITING_STAGES } from '../render2d/compositor-2d.js';
import { MultiPlane25D } from '../render25d/multiplane-25d.js';
import { EffectsEngine } from '../effects/effects-engine.js';
import { WebGLManager } from '../webgl/webgl-manager.js';
import { AssetReadinessManager } from '../assets/runtime-loader.js';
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

    this.assetLoader = new AssetReadinessManager({
      imageLoader: options.imageLoader,
      maxCacheEntries: options.maxCacheEntries ?? Infinity,
      onEvict: options.onAssetEvict
    });
    const requiredAssetSources = [];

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

      const rawLayers = [
        ...(Array.isArray(sh.layers) && sh.layers.length > 0 ? sh.layers : config.layers || []).map(l => {
          const bound = l.assetId ? this.assetMap.get(l.assetId) : null;
          return (bound?.atlas && !l.spriteAtlas) ? { ...l, spriteAtlas: bound.atlas } : l;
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

      for (const layer of rawLayers) {
        const assetKey = layer.assetId || layer.filePath || layer.src;
        if (assetKey) {
          const bound = layer.assetId ? this.assetMap.get(layer.assetId) : null;
          const resolvedSrc = layer.src || bound?.src || bound?.file_path || layer.filePath;
          if (resolvedSrc) {
            requiredAssetSources.push({ assetId: assetKey, src: resolvedSrc });
          } else {
            // Register missing source explicitly so readiness catches broken asset refs
            this.assetLoader.registerAssetSource(assetKey, null);
          }
        }
      }

      const compositor2D = new Compositor2D({
        width: this.width,
        height: this.height,
        fps: this.fps,
        layers: rawLayers
      });

      const effects = new EffectsEngine(normalizedFx);

      this._shotRuntimes.set(sh.shot_id, {
        shot: sh,
        camera,
        compositor2D,
        effects,
        fxConfig: normalizedFx
      });
    }

    for (const srcItem of requiredAssetSources) {
      this.assetLoader.registerAssetSource(srcItem.assetId, srcItem.src);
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

  async waitUntilReady() {
    if (this.disposed) throw new StudioError('COMPOSITION_DISPOSED', `SceneComposition ${this.scene_id} is disposed`);
    return await this.assetLoader.ensureAllReady();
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
    if (strictAssetReadiness) {
      for (const layer of rt.compositor2D.layers) {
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

    const camState = rt.camera.evaluate(resolved.localTime);
    const layers2D = rt.compositor2D.evaluateLayers(resolved.localTime, { fps: this.fps });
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
