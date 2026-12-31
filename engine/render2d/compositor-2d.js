import { createKeyframesTrack, quantizeFrameCadence, timeToFrame } from '../timeline/timeline.js';
import { compileCelClip } from '../animation/cel-sheet.js';
import { sanitizeSvgCelMarkup } from '../animation/svg-cel.js';
import { compileCharacterRig2D, renderCharacterRig2DToCanvas2D } from '../rigging/hybrid-cel-rig.js';
import { deepFreeze } from '../core/freeze.js';
import { AssetError, ValidationError } from '../core/errors.js';

const BLEND_TO_CANVAS2D = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  add: 'lighter'
};

const BLEND_TO_CSS = {
  normal: 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  add: 'plus-lighter'
};

export const COMPOSITING_STAGES = Object.freeze([
  'background_artwork',
  'distant_environment',
  'midground',
  'characters',
  'foreground',
  'atmospheric_effects',
  'lighting_post_processing',
  'final_color_output'
]);

const STAGE_ORDER = new Map(COMPOSITING_STAGES.map((s, idx) => [s, idx]));

const TYPE_TO_DEFAULT_STAGE = {
  background_plate: 'background_artwork',
  distant_environment: 'distant_environment',
  midground_element: 'midground',
  character_art: 'characters',
  character_rig_2d: 'characters',
  cel_sequence: 'characters',
  svg_cel: 'characters',
  prop: 'characters',
  foreground_element: 'foreground',
  overlay: 'atmospheric_effects',
  mask: 'atmospheric_effects',
  lighting_overlay: 'lighting_post_processing'
};

const SUPPORTED_TYPES = new Set(Object.keys(TYPE_TO_DEFAULT_STAGE));

const SUPPORTED_FITS = new Set(['cover', 'contain', 'native']);

/**
 * Compute exact aspect-preserving draw dimensions and centered offset inside viewport box.
 */
export function computeImageDrawRect(imgW, imgH, boxW, boxH, fit = 'cover', anchorX = 0.5, anchorY = 0.5) {
  if (!Number.isFinite(imgW) || !Number.isFinite(imgH) || imgW <= 0 || imgH <= 0) {
    throw new AssetError('ZERO_DIMENSION_ASSET', `Image has invalid dimensions ${imgW}x${imgH}`);
  }
  let scale = 1;
  if (fit === 'cover') {
    scale = Math.max(boxW / imgW, boxH / imgH);
  } else if (fit === 'contain') {
    scale = Math.min(boxW / imgW, boxH / imgH);
  } else if (fit === 'native') {
    scale = 1;
  } else {
    throw new ValidationError(`Unsupported image fit mode "${fit}"`);
  }
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const offsetX = -drawW * anchorX;
  const offsetY = -drawH * anchorY;
  return { drawW, drawH, offsetX, offsetY, scale };
}

function applyMask(ctx, mask, width, height) {
  if (!mask) return;
  if (mask.type === 'clip_rect') {
    ctx.beginPath();
    ctx.rect(mask.x ?? 0, mask.y ?? 0, mask.width ?? width, mask.height ?? height);
    ctx.clip();
  } else if (mask.type === 'clip_circle') {
    ctx.beginPath();
    ctx.arc(mask.cx ?? width / 2, mask.cy ?? height / 2, mask.r ?? Math.min(width, height) / 3, 0, Math.PI * 2);
    ctx.clip();
  } else if (mask.type === 'radial_vignette') {
    ctx.beginPath();
    ctx.arc(mask.cx ?? width / 2, mask.cy ?? height / 2, mask.outerR ?? Math.hypot(width, height) * 0.45, 0, Math.PI * 2);
    ctx.clip();
  }
}

/**
 * Deterministic 2D Anime Compositor supporting painted plates, character expression/pose sheets,
 * aspect-preserving fit modes, local & viewport masks, CSS/DOM output, and Canvas2D drawing.
 */
export function validateAtlasRect(rect, imgWidth = null, imgHeight = null) {
  if (!rect || typeof rect !== 'object') {
    throw new AssetError('INVALID_ATLAS_RECT', 'atlasRect must be a valid object');
  }
  const { x, y, width, height } = rect;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
    throw new AssetError('INVALID_ATLAS_RECT', `atlasRect origin (${x}, ${y}) must be non-negative integers`);
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new AssetError('INVALID_ATLAS_RECT', `atlasRect dimensions (${width}x${height}) must be positive integers`);
  }
  if (imgWidth !== null && imgHeight !== null) {
    if (x + width > imgWidth || y + height > imgHeight) {
      throw new AssetError('INVALID_ATLAS_RECT', `atlasRect [${x},${y},${width}x${height}] exceeds image bounds ${imgWidth}x${imgHeight}`);
    }
  }
  const pivotX = rect.pivotX !== undefined && rect.pivotX !== null ? rect.pivotX : null;
  const pivotY = rect.pivotY !== undefined && rect.pivotY !== null ? rect.pivotY : null;
  if (pivotX !== null && (typeof pivotX !== 'number' || !Number.isFinite(pivotX) || pivotX < 0 || pivotX > 1)) {
    throw new AssetError('INVALID_ATLAS_RECT', `Invalid normalized atlasRect pivotX=${pivotX} (expected [0..1])`);
  }
  if (pivotY !== null && (typeof pivotY !== 'number' || !Number.isFinite(pivotY) || pivotY < 0 || pivotY > 1)) {
    throw new AssetError('INVALID_ATLAS_RECT', `Invalid normalized atlasRect pivotY=${pivotY} (expected [0..1])`);
  }
  return {
    x,
    y,
    width,
    height,
    pivotX,
    pivotY,
    expression: rect.expression || null,
    pose: rect.pose || null
  };
}

/**
 * Deterministically resolve a sprite atlas frame rectangle + optional frame metadata from spriteAtlas & spriteFrame.
 */
export function resolveAtlasFrameRect(spriteAtlas, spriteFrame = 0, explicitAtlasRect = null) {
  if (explicitAtlasRect) {
    return validateAtlasRect(explicitAtlasRect);
  }
  if (!spriteAtlas) return null;

  if (spriteFrame === undefined || spriteFrame === null) {
    throw new AssetError('MISSING_ATLAS_FRAME', 'spriteAtlas requires a defined spriteFrame');
  }
  if (typeof spriteFrame === 'number' && (!Number.isInteger(spriteFrame) || spriteFrame < 0)) {
    throw new AssetError('INVALID_ATLAS_RECT', `Invalid negative or non-integer spriteFrame index ${spriteFrame}`);
  }

  const defaultPivotX = spriteAtlas.pivot?.x ?? null;
  const defaultPivotY = spriteAtlas.pivot?.y ?? null;

  if (spriteAtlas.frames) {
    let entry = null;
    if (Array.isArray(spriteAtlas.frames)) {
      if (!Number.isInteger(spriteFrame) || spriteFrame < 0 || spriteFrame >= spriteAtlas.frames.length) {
        throw new AssetError('MISSING_ATLAS_FRAME', `Atlas frame index ${spriteFrame} out of bounds [0..${spriteAtlas.frames.length - 1}]`);
      }
      entry = spriteAtlas.frames[spriteFrame];
    } else if (typeof spriteAtlas.frames === 'object') {
      const key = String(spriteFrame);
      if (!(key in spriteAtlas.frames)) {
        throw new AssetError('MISSING_ATLAS_FRAME', `Atlas frame key "${key}" not found in spriteAtlas.frames`);
      }
      entry = spriteAtlas.frames[key];
    }
    return validateAtlasRect({
      pivotX: entry?.pivotX ?? defaultPivotX,
      pivotY: entry?.pivotY ?? defaultPivotY,
      ...entry
    });
  }

  if (spriteAtlas.frameWidth && spriteAtlas.frameHeight && spriteAtlas.cols) {
    if (!Number.isInteger(spriteFrame) || spriteFrame < 0) {
      throw new AssetError('MISSING_ATLAS_FRAME', `Grid spriteAtlas requires integer spriteFrame >= 0, got ${spriteFrame}`);
    }
    const cols = spriteAtlas.cols;
    const maxCount = spriteAtlas.count ?? (spriteAtlas.rows ? cols * spriteAtlas.rows : null);
    if (maxCount !== null && spriteFrame >= maxCount) {
      throw new AssetError('MISSING_ATLAS_FRAME', `Grid atlas frame index ${spriteFrame} >= frame count ${maxCount}`);
    }
    const margin = spriteAtlas.margin ?? 0;
    const spacing = spriteAtlas.spacing ?? 0;
    const col = spriteFrame % cols;
    const row = Math.floor(spriteFrame / cols);
    return validateAtlasRect({
      x: margin + col * (spriteAtlas.frameWidth + spacing),
      y: margin + row * (spriteAtlas.frameHeight + spacing),
      width: spriteAtlas.frameWidth,
      height: spriteAtlas.frameHeight,
      pivotX: defaultPivotX,
      pivotY: defaultPivotY
    });
  }

  throw new AssetError('INVALID_ATLAS_RECT', 'spriteAtlas defines neither frames nor grid dimensions');
}

export class Compositor2D {
  constructor(options = {}) {
    this.width = options.width ?? 3840;
    this.height = options.height ?? 2160;
    this.fps = options.fps ?? 24;
    this.layers = [];
    this._tracks = new Map();
    if (Array.isArray(options.layers)) {
      options.layers.forEach(l => this.addLayer(l));
    }
  }

  addLayer(layerSpec) {
    if (!layerSpec || !layerSpec.id) {
      throw new ValidationError('2D layer must declare a unique "id"');
    }
    if (this.layers.some(l => l.id === layerSpec.id)) {
      throw new ValidationError(`Duplicate 2D layer id "${layerSpec.id}"`);
    }
    const type = layerSpec.type || 'background_plate';
    if (!SUPPORTED_TYPES.has(type)) {
      throw new ValidationError(`Unsupported 2D layer type "${type}"`);
    }
    const blendMode = layerSpec.blendMode || 'normal';
    if (!(blendMode in BLEND_TO_CANVAS2D)) {
      throw new ValidationError(`Unsupported blend mode "${blendMode}"`);
    }
    const fit = layerSpec.fit || 'cover';
    if (!SUPPORTED_FITS.has(fit)) {
      throw new ValidationError(`Unsupported fit mode "${fit}"`);
    }

    const stage = layerSpec.stage || TYPE_TO_DEFAULT_STAGE[type] || 'midground';
    if (!STAGE_ORDER.has(stage)) {
      throw new ValidationError(`Unsupported compositing stage "${stage}"`);
    }
    const exposureCadence = layerSpec.exposureCadence ?? 1;
    if (![1, 2, 3].includes(exposureCadence)) {
      throw new ValidationError(`Unsupported exposureCadence "${exposureCadence}"`);
    }

    const initialSpriteFrame = layerSpec.spriteFrame ?? 0;
    const normalizedAtlas = layerSpec.spriteAtlas ? structuredClone(layerSpec.spriteAtlas) : null;
    const initialAtlasRect = layerSpec.atlasRect ? validateAtlasRect(layerSpec.atlasRect) : null;
    if (normalizedAtlas) {
      resolveAtlasFrameRect(normalizedAtlas, initialSpriteFrame, initialAtlasRect);
    }

    const compiledCelClip = layerSpec.celClip ? compileCelClip(layerSpec.celClip) : null;
    const mergedRigSpec = layerSpec.rigSpec ? {
      ...layerSpec.rigSpec,
      ...(compiledCelClip ? { hybridCelClip: compiledCelClip } : {}),
      ...(layerSpec.facialRig ? { facialRig: layerSpec.facialRig } : {}),
      ...(layerSpec.visemeTrack ? { visemeTrack: layerSpec.visemeTrack } : {})
    } : null;
    const compiledRig = mergedRigSpec ? compileCharacterRig2D(mergedRigSpec) : null;
    const rawSvgMarkup = layerSpec.svgContent || compiledCelClip?.svgContent || null;
    let sanitizedSvg = null;
    if (rawSvgMarkup) {
      sanitizedSvg = sanitizeSvgCelMarkup(rawSvgMarkup).sanitizedSvg;
    }

    const normalized = {
      id: layerSpec.id,
      type,
      stage,
      stageOrder: STAGE_ORDER.get(stage),
      assetId: layerSpec.assetId || null,
      filePath: layerSpec.filePath || null,
      src: layerSpec.src || null,
      characterId: layerSpec.characterId || null,
      clipId: compiledCelClip?.clipId || layerSpec.clipId || null,
      celClip: compiledCelClip,
      compiledRig,
      svgContent: sanitizedSvg,
      svgGroupId: layerSpec.svgGroupId || null,
      renderQuality: layerSpec.renderQuality || 'high',
      zIndex: compiledCelClip?.layerOrder ?? (layerSpec.zIndex ?? 0),
      depthZ: layerSpec.depthZ ?? 0,
      parallaxFactor: layerSpec.parallaxFactor ?? 1,
      visible: (type === 'character_rig_2d')
        ? (layerSpec.visible ?? true)
        : (compiledCelClip ? compiledCelClip.visible : (layerSpec.visible ?? true)),
      blendMode,
      fit,
      exposureCadence,
      spriteAtlas: normalizedAtlas,
      boxWidth: layerSpec.boxWidth ?? compiledRig?.boundsWidth ?? null,
      boxHeight: layerSpec.boxHeight ?? compiledRig?.boundsHeight ?? null,
      anchorX: layerSpec.anchorX ?? 0.5,
      anchorY: layerSpec.anchorY ?? 0.5,
      flipX: Boolean(layerSpec.flipX),
      mask: layerSpec.mask ? structuredClone(layerSpec.mask) : null,
      initialState: {
        x: layerSpec.x ?? 0,
        y: layerSpec.y ?? 0,
        scaleX: layerSpec.scaleX ?? 1,
        scaleY: layerSpec.scaleY ?? 1,
        rotationDeg: layerSpec.rotationDeg ?? 0,
        opacity: layerSpec.opacity ?? 1,
        expression: layerSpec.expression || 'default',
        pose: layerSpec.pose || 'idle',
        spriteFrame: initialSpriteFrame,
        atlasRect: initialAtlasRect,
        ...(layerSpec.rigPose ? { rigPose: structuredClone(layerSpec.rigPose) } : {})
      }
    };

    if (Array.isArray(layerSpec.keyframes) && layerSpec.keyframes.length > 0) {
      this._tracks.set(
        normalized.id,
        createKeyframesTrack(
          layerSpec.keyframes.map(k => ({
            ...k,
            t: k.t,
            easing: k.easing || 'linear',
            value: { ...normalized.initialState, ...(k.value || {}) }
          })),
          { exposureCadence, fps: this.fps }
        )
      );
    }

    this.layers.push(normalized);
    this.layers.sort((a, b) => a.stageOrder - b.stageOrder || a.zIndex - b.zIndex);
    return normalized;
  }

  evaluateLayers(t, { fps = this.fps, frameIndex = null } = {}) {
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) {
      throw new ValidationError(`Invalid 2D compositor timestamp ${t}`);
    }
    const baseFrame = frameIndex !== null && Number.isInteger(frameIndex) ? frameIndex : timeToFrame(t, fps);
    const evaluated = this.layers.map(layer => {
      const track = this._tracks.get(layer.id);
      const rawFrame = baseFrame;
      const qFrame = quantizeFrameCadence(rawFrame, layer.exposureCadence);
      const evalT = layer.exposureCadence > 1 ? qFrame / fps : t;
      const state = track ? track.evaluate(evalT) : { ...layer.initialState };

      let celEval = null;
      let celActive = true;
      let activeAssetId = layer.assetId;
      let activeFilePath = layer.filePath;
      let activeSrc = layer.src;
      let activeSvgGroupId = layer.svgGroupId;
      let activeSpriteFrame = state.spriteFrame;
      let activeAtlasRect = state.atlasRect || null;
      let celOpacityMul = 1;
      let celOffsetX = 0;
      let celOffsetY = 0;
      let celScaleX = 1;
      let celScaleY = 1;
      let celRot = 0;

      if (layer.celClip) {
        celEval = layer.celClip.evaluateAtFrame(rawFrame);
        celActive = Boolean(celEval.active && celEval.cel);
        if (celActive) {
          const cel = celEval.cel;
          activeAssetId = cel.assetId ?? layer.assetId;
          activeFilePath = cel.filePath ?? layer.filePath;
          activeSrc = cel.src ?? layer.src;
          activeSvgGroupId = cel.svgGroupId ?? layer.svgGroupId;
          if (cel.spriteFrame !== null && cel.spriteFrame !== undefined) activeSpriteFrame = cel.spriteFrame;
          if (cel.atlasRect) activeAtlasRect = cel.atlasRect;
          celOpacityMul = cel.opacity ?? 1;
          celOffsetX = cel.transform?.offsetX ?? 0;
          celOffsetY = cel.transform?.offsetY ?? 0;
          celScaleX = cel.transform?.scaleX ?? 1;
          celScaleY = cel.transform?.scaleY ?? 1;
          celRot = cel.transform?.rotationDeg ?? 0;
        } else {
          activeAssetId = null;
          activeFilePath = null;
          activeSrc = null;
          activeSvgGroupId = null;
        }
      }

      let rigEval = null;
      if (layer.compiledRig) {
        const rigOverrides = {
          ...(state.rigPose || {}),
          poseName: (state.pose && state.pose !== 'idle') ? state.pose : state.rigPose?.poseName,
          ...(state.expression && state.expression !== 'default' ? { expression: state.expression } : {}),
          ...(state.gaze ? { gaze: state.gaze } : {}),
          ...(state.viseme ? { viseme: state.viseme } : {}),
          ...(state.visemeTrack ? { visemeTrack: state.visemeTrack } : {}),
          ...(state.facial ? { facial: state.facial } : {})
        };
        if (celEval) {
          rigOverrides.hybridEval = celEval;
        }
        rigEval = layer.compiledRig.evaluateAtFrame(qFrame, rigOverrides);
      }

      const clampedOpacity = (layer.type === 'character_rig_2d' ? true : celActive)
        ? Math.max(0, Math.min(1, state.opacity * celOpacityMul))
        : 0;
      const hidden = !layer.visible || (!layer.compiledRig && !celActive) || clampedOpacity <= 0;

      const resolvedRect = resolveAtlasFrameRect(
        layer.spriteAtlas,
        activeSpriteFrame,
        activeAtlasRect
      );

      const resolvedExpression = (state.expression && state.expression !== 'default')
        ? state.expression
        : (resolvedRect?.expression || state.expression || 'default');
      const resolvedPose = (state.pose && state.pose !== 'idle')
        ? state.pose
        : (resolvedRect?.pose || state.pose || 'idle');

      return {
        id: layer.id,
        type: layer.type,
        stage: layer.stage,
        stageOrder: layer.stageOrder,
        assetId: activeAssetId,
        filePath: activeFilePath,
        src: activeSrc,
        characterId: layer.characterId,
        clipId: layer.clipId,
        celActive,
        drawingId: rigEval?.drawingId || celEval?.drawingId || null,
        celId: rigEval?.celId || celEval?.celId || null,
        exposureIndex: rigEval?.exposureIndex ?? celEval?.exposureIndex ?? null,
        celIsHold: celEval?.isHold ?? false,
        rigId: layer.compiledRig?.rigId || null,
        rigEvaluation: rigEval,
        facialEvaluation: rigEval?.facialEvaluation || null,
        svgContent: layer.svgContent || null,
        svgGroupId: activeSvgGroupId,
        renderQuality: layer.renderQuality || 'high',
        zIndex: layer.zIndex,
        depthZ: layer.depthZ,
        parallaxFactor: layer.parallaxFactor,
        blendMode: layer.blendMode,
        canvasBlend: BLEND_TO_CANVAS2D[layer.blendMode],
        cssBlend: BLEND_TO_CSS[layer.blendMode],
        fit: layer.fit,
        exposureCadence: layer.exposureCadence,
        boxWidth: layer.boxWidth,
        boxHeight: layer.boxHeight,
        anchorX: resolvedRect?.pivotX ?? layer.anchorX,
        anchorY: resolvedRect?.pivotY ?? layer.anchorY,
        flipX: layer.flipX,
        mask: layer.mask,
        visible: !hidden,
        transform: {
          x: state.x + celOffsetX,
          y: state.y + celOffsetY,
          scaleX: state.scaleX * celScaleX * (layer.flipX ? -1 : 1),
          scaleY: state.scaleY * celScaleY,
          rotationDeg: state.rotationDeg + celRot
        },
        opacity: clampedOpacity,
        expression: resolvedExpression,
        pose: resolvedPose,
        spriteFrame: activeSpriteFrame,
        atlasRect: resolvedRect
      };
    });

    return deepFreeze(evaluated);
  }

  /**
   * Paint evaluated 2D (or 2.5D-projected) layers onto a Canvas2D context.
   * Throws explicit AssetError if a referenced visual asset is missing or undecoded (`0x0`).
   */
  renderToCanvas2D(ctx, width, height, evaluatedLayers, imageMap = new Map(), { useProjected = false } = {}) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, width, height);

    for (const layer of evaluatedLayers) {
      if (!layer.visible || layer.projected?.culled) continue;

      ctx.save();
      ctx.globalAlpha = layer.opacity;
      ctx.globalCompositeOperation = layer.canvasBlend || 'source-over';

      const maskSpace = layer.mask?.space || 'local';
      if (layer.mask && maskSpace === 'viewport') {
        applyMask(ctx, layer.mask, width, height);
      }

      const tx = useProjected && layer.projected ? layer.projected.screenX : layer.transform.x;
      const ty = useProjected && layer.projected ? layer.projected.screenY : layer.transform.y;
      const sx = useProjected && layer.projected ? layer.projected.scaleX : layer.transform.scaleX;
      const sy = useProjected && layer.projected ? layer.projected.scaleY : layer.transform.scaleY;
      const rot = useProjected && layer.projected ? layer.projected.rotationDeg : layer.transform.rotationDeg;

      const cx = width * layer.anchorX + tx;
      const cy = height * layer.anchorY + ty;
      ctx.translate(cx, cy);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.scale(sx, sy);

      const boxW = layer.boxWidth ?? width;
      const boxH = layer.boxHeight ?? height;

      if (layer.mask && maskSpace !== 'viewport') {
        applyMask(ctx, layer.mask, boxW, boxH);
      }

      const assetKey = layer.assetId || layer.filePath || layer.src;
      if (layer.type === 'character_rig_2d' && layer.rigEvaluation) {
        ctx.save();
        ctx.translate(-boxW * layer.anchorX, -boxH * layer.anchorY);
        renderCharacterRig2DToCanvas2D(ctx, layer.rigEvaluation, imageMap, { boxWidth: boxW, boxHeight: boxH });
        ctx.restore();
      } else if (assetKey) {
        const img = (layer.assetId && imageMap.get(layer.assetId))
          || (layer.filePath && imageMap.get(layer.filePath))
          || (layer.src && imageMap.get(layer.src));
        if (!img) {
          throw new AssetError('MISSING_RUNTIME_ASSET', `Layer "${layer.id}" requires unloaded asset "${assetKey}"`, {
            layerId: layer.id,
            assetKey
          });
        }
        const imgW = img.naturalWidth ?? img.width ?? 0;
        const imgH = img.naturalHeight ?? img.height ?? 0;
        if (img.complete === false || imgW <= 0 || imgH <= 0) {
          throw new AssetError('ASSET_NOT_DECODED', `Layer "${layer.id}" image "${assetKey}" is undecoded or 0x0 (${imgW}x${imgH})`, {
            layerId: layer.id,
            assetKey
          });
        }

        const rect = layer.atlasRect
          ? (() => {
              const crop = validateAtlasRect(layer.atlasRect, imgW, imgH);
              return computeImageDrawRect(crop.width, crop.height, boxW, boxH, layer.fit, layer.anchorX, layer.anchorY);
            })()
          : computeImageDrawRect(imgW, imgH, boxW, boxH, layer.fit, layer.anchorX, layer.anchorY);
        if (layer.fit === 'cover') {
          ctx.beginPath();
          ctx.rect(-boxW * layer.anchorX, -boxH * layer.anchorY, boxW, boxH);
          ctx.clip();
        }
        if (layer.atlasRect) {
          ctx.drawImage(
            img,
            layer.atlasRect.x,
            layer.atlasRect.y,
            layer.atlasRect.width,
            layer.atlasRect.height,
            rect.offsetX,
            rect.offsetY,
            rect.drawW,
            rect.drawH
          );
        } else {
          ctx.drawImage(img, rect.offsetX, rect.offsetY, rect.drawW, rect.drawH);
        }
      } else if (layer.mask?.fillColor) {
        ctx.fillStyle = layer.mask.fillColor;
        ctx.fillRect(-boxW * layer.anchorX, -boxH * layer.anchorY, boxW, boxH);
      }

      ctx.restore();
    }

    ctx.restore();
  }
}

/**
 * Extract a renderer-agnostic intermediate DrawList from evaluated 2D/2.5D layers.
 * Separates scene/rig evaluation cleanly from concrete Canvas2D / WebGL backend rasterization.
 */
export function buildLayerDrawList(evaluatedLayers, { width = 1920, height = 1080, useProjected = false } = {}) {
  const items = [];
  for (const layer of evaluatedLayers || []) {
    if (!layer?.visible || layer.projected?.culled) continue;
    const tx = useProjected && layer.projected ? layer.projected.screenX : layer.transform.x;
    const ty = useProjected && layer.projected ? layer.projected.screenY : layer.transform.y;
    const sx = useProjected && layer.projected ? layer.projected.scaleX : layer.transform.scaleX;
    const sy = useProjected && layer.projected ? layer.projected.scaleY : layer.transform.scaleY;
    const rot = useProjected && layer.projected ? layer.projected.rotationDeg : layer.transform.rotationDeg;

    const boxW = layer.boxWidth ?? width;
    const boxH = layer.boxHeight ?? height;
    const baseItem = {
      layerId: layer.id,
      group: layer.characterId || layer.stage,
      stageOrder: layer.stageOrder ?? 0,
      zIndex: layer.zIndex ?? 0,
      depthZ: layer.depthZ ?? 0,
      opacity: layer.opacity ?? 1,
      blendMode: layer.blendMode || 'normal',
      mask: layer.mask || null,
      transform: {
        x: width * layer.anchorX + tx,
        y: height * layer.anchorY + ty,
        scaleX: sx,
        scaleY: sy,
        rotationDeg: rot,
        boxWidth: boxW,
        boxHeight: boxH,
        anchorX: layer.anchorX,
        anchorY: layer.anchorY
      }
    };

    if (layer.type === 'character_rig_2d' && layer.rigEvaluation) {
      if (layer.rigEvaluation.mode === 'cel_drawing' && layer.rigEvaluation.celAsset) {
        items.push({
          ...baseItem,
          kind: 'cel_takeover',
          textureRef: layer.rigEvaluation.celAsset.assetId || layer.rigEvaluation.celAsset.src,
          atlasRect: layer.rigEvaluation.celAsset.atlasRect || null,
          drawingId: layer.rigEvaluation.drawingId || null
        });
      } else {
        for (const sub of layer.rigEvaluation.renderList || []) {
          if (sub.kind === 'facial_rig') {
            items.push({
              ...baseItem,
              slotId: sub.slotId,
              kind: 'facial_rig',
              opacity: baseItem.opacity * (sub.opacity ?? 1),
              subZIndex: sub.zIndex ?? 0,
              facialEvaluation: sub.facialEvaluation
            });
            continue;
          }
          items.push({
            ...baseItem,
            slotId: sub.slotId,
            kind: sub.kind === 'mesh' ? 'mesh_2d' : 'sprite',
            textureRef: sub.assetId || sub.src,
            opacity: baseItem.opacity * (sub.opacity ?? 1),
            subZIndex: sub.zIndex ?? 0,
            ...(sub.kind === 'mesh'
              ? { mesh: sub.mesh, positions: sub.positions }
              : { worldMatrix: sub.worldMatrix, pivotX: sub.pivotX, pivotY: sub.pivotY })
          });
        }
      }
    } else if (layer.svgContent) {
      items.push({
        ...baseItem,
        kind: 'svg_cel',
        svgContent: layer.svgContent,
        svgGroupId: layer.svgGroupId || null
      });
    } else if (layer.assetId || layer.filePath || layer.src) {
      items.push({
        ...baseItem,
        kind: 'sprite',
        textureRef: layer.assetId || layer.filePath || layer.src,
        atlasRect: layer.atlasRect || null,
        fit: layer.fit || 'cover'
      });
    } else if (layer.mask?.fillColor) {
      items.push({
        ...baseItem,
        kind: 'mask_fill',
        fillColor: layer.mask.fillColor
      });
    }
  }
  return deepFreeze(items);
}
