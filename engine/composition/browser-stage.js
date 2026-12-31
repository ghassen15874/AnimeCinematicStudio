import { SceneComposition } from './scene-composer.js';
import { computeImageDrawRect, validateAtlasRect } from '../render2d/compositor-2d.js';
import { sanitizeSvgCelMarkup, switchDomSvgCelGroup } from '../animation/svg-cel.js';
import { renderCharacterRig2DToCanvas2D } from '../rigging/hybrid-cel-rig.js';
import { AssetError } from '../core/errors.js';

function maskToCssClip(mask) {
  if (!mask) return 'none';
  if (mask.type === 'clip_rect') {
    const x = mask.x ?? 0;
    const y = mask.y ?? 0;
    return `inset(${y}px 0px 0px ${x}px)`;
  }
  if (mask.type === 'clip_circle') {
    return `circle(${mask.r ?? 200}px at ${mask.cx ?? '50%'} ${mask.cy ?? '50%'})`;
  }
  if (mask.type === 'radial_vignette') {
    return `circle(${mask.outerR ?? '65%'} at ${mask.cx ?? '50%'} ${mask.cy ?? '50%'})`;
  }
  return 'none';
}

/**
 * Browser / Headless Chromium Hybrid Stage Driver.
 * Hydrates real <img> artwork elements cleanly inside transformed 2.5D planes (no empty 0x0 divs!),
 * awaits deterministic image.decode() readiness, and composites Three.js WebGL / Canvas2D VFX on top.
 */
export function mountHybridStage(rootEl, sceneConfig, options = {}) {
  const width = options.width ?? sceneConfig.width ?? 1920;
  const height = options.height ?? sceneConfig.height ?? 1080;

  rootEl.style.position = 'relative';
  rootEl.style.width = `${width}px`;
  rootEl.style.height = `${height}px`;
  rootEl.style.overflow = 'hidden';
  rootEl.style.background = options.background || '#060a14';

  const layersHost = rootEl.ownerDocument.createElement('div');
  layersHost.className = 'acs-25d-layers';
  layersHost.style.position = 'absolute';
  layersHost.style.inset = '0';
  layersHost.style.overflow = 'hidden';
  layersHost.style.pointerEvents = 'none';

  const fxCanvas = rootEl.ownerDocument.createElement('canvas');
  fxCanvas.className = 'acs-webgl-fx';
  fxCanvas.width = width;
  fxCanvas.height = height;
  fxCanvas.style.position = 'absolute';
  fxCanvas.style.inset = '0';
  fxCanvas.style.width = '100%';
  fxCanvas.style.height = '100%';
  fxCanvas.style.pointerEvents = 'none';
  fxCanvas.style.zIndex = '1000';

  rootEl.innerHTML = '';
  rootEl.appendChild(layersHost);
  rootEl.appendChild(fxCanvas);

  const composition = new SceneComposition(sceneConfig, {
    ...options,
    width,
    height,
    canvas: fxCanvas
  });

  const domCache = new Map();

  function hydratePlaneMedia(el, plane) {
    if (!plane.visible) {
      return;
    }

    // Inline sanitized SVG cel group switching (no unsafe HTML/script injection)
    if (plane.svgContent) {
      const boxW = plane.boxWidth ?? composition.width;
      const boxH = plane.boxHeight ?? composition.height;
      el.style.width = `${boxW}px`;
      el.style.height = `${boxH}px`;
      el.style.marginLeft = `${-boxW * plane.anchorX}px`;
      el.style.marginTop = `${-boxH * plane.anchorY}px`;
      el.style.overflow = plane.fit === 'cover' ? 'hidden' : 'visible';

      if (el.dataset.svgSignature !== plane.svgContent) {
        const { sanitizedSvg } = sanitizeSvgCelMarkup(plane.svgContent);
        el.innerHTML = '';
        const parser = new rootEl.ownerDocument.defaultView.DOMParser();
        const doc = parser.parseFromString(sanitizedSvg, 'image/svg+xml');
        const parserErr = doc.querySelector('parsererror');
        if (parserErr) {
          throw new AssetError('INVALID_SVG_CEL', `SVG XML parse error on layer "${plane.id}"`);
        }
        const importedSvg = rootEl.ownerDocument.importNode(doc.documentElement, true);
        importedSvg.style.width = '100%';
        importedSvg.style.height = '100%';
        importedSvg.style.display = 'block';
        importedSvg.style.pointerEvents = 'none';
        el.appendChild(importedSvg);
        el.dataset.svgSignature = plane.svgContent;
      }

      if (plane.svgGroupId) {
        switchDomSvgCelGroup(el, plane.svgGroupId);
        el.dataset.svgGroupId = plane.svgGroupId;
      }
      return;
    }

    // M9.4 Hybrid 2D Skeletal Rig & Mesh Deformation Layer
    if (plane.type === 'character_rig_2d' && plane.rigEvaluation) {
      const boxW = plane.boxWidth ?? composition.width;
      const boxH = plane.boxHeight ?? composition.height;
      el.style.width = `${boxW}px`;
      el.style.height = `${boxH}px`;
      el.style.marginLeft = `${-boxW * plane.anchorX}px`;
      el.style.marginTop = `${-boxH * plane.anchorY}px`;
      el.style.overflow = 'visible';

      let rigCanvas = el.querySelector('canvas.acs-rig-canvas');
      if (!rigCanvas) {
        el.innerHTML = '';
        rigCanvas = rootEl.ownerDocument.createElement('canvas');
        rigCanvas.className = 'acs-rig-canvas';
        rigCanvas.style.position = 'absolute';
        rigCanvas.style.left = '0';
        rigCanvas.style.top = '0';
        rigCanvas.style.pointerEvents = 'none';
        el.appendChild(rigCanvas);
      }
      const cw = Math.max(1, Math.ceil(boxW));
      const ch = Math.max(1, Math.ceil(boxH));
      if (rigCanvas.width !== cw || rigCanvas.height !== ch) {
        rigCanvas.width = cw;
        rigCanvas.height = ch;
      }
      rigCanvas.style.width = `${cw}px`;
      rigCanvas.style.height = `${ch}px`;
      const ctx = rigCanvas.getContext('2d');
      ctx.clearRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
      renderCharacterRig2DToCanvas2D(ctx, plane.rigEvaluation, composition.assetLoader.getReadyImageMap(), {
        boxWidth: cw,
        boxHeight: ch
      });
      el.dataset.rigId = plane.rigId || '';
      el.dataset.hybridMode = plane.rigEvaluation.mode;
      el.dataset.activeSlots = (plane.rigEvaluation.renderList || []).map(r => r.slotId).join(',');
      if (plane.rigEvaluation.facialEvaluation) {
        const f = plane.rigEvaluation.facialEvaluation;
        el.dataset.facialState = JSON.stringify({
          facialRigId: f.facialRigId,
          expression: f.expression,
          eyeOpenL: Number(f.eyeOpenL.toFixed(3)),
          eyeOpenR: Number(f.eyeOpenR.toFixed(3)),
          gaze: f.gaze,
          activeViseme: f.activeViseme,
          visemeLocked: f.visemeLocked
        });
      } else {
        delete el.dataset.facialState;
      }
      return;
    }

    const assetKey = plane.assetId || plane.filePath || plane.src;
    if (!assetKey) {
      if (plane.mask?.fillColor) {
        el.style.background = plane.mask.fillColor;
      }
      return;
    }

    const readyRec = composition.assetLoader.getStatus(assetKey);
    if (!readyRec || readyRec.status !== 'ready' || !readyRec.element) {
      throw new AssetError('MISSING_RUNTIME_ASSET', `Plane "${plane.id}" cannot render before asset "${assetKey}" is decoded`, {
        planeId: plane.id,
        assetKey,
        status: readyRec?.status || 'unregistered'
      });
    }

    let imgEl = el.querySelector('img');
    if (!imgEl || imgEl.dataset.assetKey !== assetKey) {
      el.innerHTML = '';
      imgEl = rootEl.ownerDocument.createElement('img');
      imgEl.dataset.assetKey = assetKey;
      imgEl.src = readyRec.element.src || readyRec.src;
      imgEl.alt = plane.id;
      imgEl.style.display = 'block';
      imgEl.style.pointerEvents = 'none';
      el.appendChild(imgEl);
    }

    const boxW = plane.boxWidth ?? composition.width;
    const boxH = plane.boxHeight ?? composition.height;

    el.style.width = `${boxW}px`;
    el.style.height = `${boxH}px`;
    el.style.marginLeft = `${-boxW * plane.anchorX}px`;
    el.style.marginTop = `${-boxH * plane.anchorY}px`;
    el.style.overflow = plane.fit === 'cover' ? 'hidden' : 'visible';

    if (plane.atlasRect) {
      const crop = validateAtlasRect(plane.atlasRect, readyRec.width, readyRec.height);
      const rect = computeImageDrawRect(crop.width, crop.height, boxW, boxH, plane.fit, plane.anchorX, plane.anchorY);
      let viewport = el.querySelector('.acs-atlas-viewport');
      if (!viewport) {
        el.innerHTML = '';
        viewport = rootEl.ownerDocument.createElement('div');
        viewport.className = 'acs-atlas-viewport';
        viewport.style.position = 'absolute';
        viewport.style.overflow = 'hidden';
        viewport.style.pointerEvents = 'none';
        viewport.appendChild(imgEl);
        el.appendChild(viewport);
      }
      viewport.style.left = `${boxW * plane.anchorX + rect.offsetX}px`;
      viewport.style.top = `${boxH * plane.anchorY + rect.offsetY}px`;
      viewport.style.width = `${rect.drawW}px`;
      viewport.style.height = `${rect.drawH}px`;

      imgEl.style.width = `${readyRec.width * rect.scale}px`;
      imgEl.style.height = `${readyRec.height * rect.scale}px`;
      imgEl.style.position = 'absolute';
      imgEl.style.left = `${-crop.x * rect.scale}px`;
      imgEl.style.top = `${-crop.y * rect.scale}px`;
      imgEl.style.imageRendering = plane.renderQuality === 'crisp' ? 'crisp-edges' : 'auto';
    } else {
      const existingViewport = el.querySelector('.acs-atlas-viewport');
      if (existingViewport) {
        el.innerHTML = '';
        el.appendChild(imgEl);
      }
      const rect = computeImageDrawRect(readyRec.width, readyRec.height, boxW, boxH, plane.fit, plane.anchorX, plane.anchorY);
      imgEl.style.width = `${rect.drawW}px`;
      imgEl.style.height = `${rect.drawH}px`;
      imgEl.style.position = 'absolute';
      imgEl.style.left = `${boxW * plane.anchorX + rect.offsetX}px`;
      imgEl.style.top = `${boxH * plane.anchorY + rect.offsetY}px`;
      imgEl.style.imageRendering = plane.renderQuality === 'crisp' ? 'crisp-edges' : 'auto';
    }

    // For multi-frame cel_sequence switching, Chromium Skia GPU texture-tile caching across DOM <img>
    // swaps introduces history-dependent +-1..3 LSB subpixel rounding drift. Painting onto a deterministic
    // plane <canvas> eliminates compositor tile jitter while preserving <img> bounds & CSS transforms/filters.
    if (plane.type === 'cel_sequence') {
      imgEl.style.visibility = 'hidden';
      const cw = Math.max(1, Math.ceil(boxW));
      const ch = Math.max(1, Math.ceil(boxH));
      let celCanvas = el.querySelector('canvas.acs-plane-canvas');
      if (!celCanvas) {
        celCanvas = rootEl.ownerDocument.createElement('canvas');
        celCanvas.className = 'acs-plane-canvas';
        celCanvas.style.position = 'absolute';
        celCanvas.style.left = '0';
        celCanvas.style.top = '0';
        celCanvas.style.pointerEvents = 'none';
        el.appendChild(celCanvas);
      }
      if (celCanvas.width !== cw || celCanvas.height !== ch) {
        celCanvas.width = cw;
        celCanvas.height = ch;
        celCanvas.dataset.renderSig = '';
      }
      celCanvas.style.width = `${cw}px`;
      celCanvas.style.height = `${ch}px`;
      const sig = `${assetKey}:${cw}x${ch}:${plane.fit}:${plane.atlasRect ? `${plane.atlasRect.x},${plane.atlasRect.y},${plane.atlasRect.width},${plane.atlasRect.height}` : ''}`;
      if (celCanvas.dataset.renderSig !== sig) {
        const ctx = celCanvas.getContext('2d');
        ctx.clearRect(0, 0, cw, ch);
        ctx.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = plane.renderQuality === 'crisp' ? 'low' : 'high';
        if (plane.atlasRect) {
          const crop = validateAtlasRect(plane.atlasRect, readyRec.width, readyRec.height);
          const rect = computeImageDrawRect(crop.width, crop.height, boxW, boxH, plane.fit, plane.anchorX, plane.anchorY);
          ctx.drawImage(
            readyRec.element,
            crop.x, crop.y, crop.width, crop.height,
            boxW * plane.anchorX + rect.offsetX,
            boxH * plane.anchorY + rect.offsetY,
            rect.drawW, rect.drawH
          );
        } else {
          const rect = computeImageDrawRect(readyRec.width, readyRec.height, boxW, boxH, plane.fit, plane.anchorX, plane.anchorY);
          ctx.drawImage(
            readyRec.element,
            boxW * plane.anchorX + rect.offsetX,
            boxH * plane.anchorY + rect.offsetY,
            rect.drawW, rect.drawH
          );
        }
        celCanvas.dataset.renderSig = sig;
      }
    } else {
      imgEl.style.visibility = 'visible';
      const staleCanvas = el.querySelector('canvas.acs-plane-canvas');
      if (staleCanvas) staleCanvas.remove();
    }
  }

  function syncDomPlanes(frameState, { requireVisualMedia = true } = {}) {
    if (!frameState) return;
    // Apply consistent color grading across both DOM artwork and WebGL overlay
    rootEl.style.filter = frameState.effects.cssFilter;
    const lighting = frameState.lighting || {};
    const rimColor = lighting.rimColor || null;
    const rimBlur = lighting.rimBlurPx ?? 4;
    const seen = new Set();

    for (const plane of frameState.planes) {
      seen.add(plane.id);
      let el = domCache.get(plane.id);
      if (!el) {
        el = rootEl.ownerDocument.createElement('div');
        el.dataset.layerId = plane.id;
        el.dataset.layerType = plane.type;
        el.style.position = 'absolute';
        el.style.left = `${plane.anchorX * 100}%`;
        el.style.top = `${plane.anchorY * 100}%`;
        el.style.transformOrigin = 'center center';
        layersHost.appendChild(el);
        domCache.set(plane.id, el);
      } else {
        el.style.left = `${plane.anchorX * 100}%`;
        el.style.top = `${plane.anchorY * 100}%`;
      }

      el.style.transformOrigin = `${plane.anchorX * 100}% ${plane.anchorY * 100}%`;
      el.dataset.expression = plane.expression || 'default';
      el.dataset.pose = plane.pose || 'idle';
      el.dataset.spriteFrame = String(plane.spriteFrame ?? 0);
      if (plane.drawingId) el.dataset.drawingId = plane.drawingId;
      else delete el.dataset.drawingId;
      if (plane.celId) el.dataset.celId = plane.celId;
      else delete el.dataset.celId;
      if (plane.atlasRect) {
        el.dataset.atlasRect = JSON.stringify({
          x: plane.atlasRect.x,
          y: plane.atlasRect.y,
          width: plane.atlasRect.width,
          height: plane.atlasRect.height
        });
      } else {
        delete el.dataset.atlasRect;
      }

      if (requireVisualMedia) {
        hydratePlaneMedia(el, plane);
      }

      el.style.display = (plane.projected.culled || !plane.visible) ? 'none' : 'block';
      el.style.opacity = String(plane.opacity);
      el.style.mixBlendMode = plane.cssBlend;
      el.style.clipPath = maskToCssClip(plane.mask);
      el.style.transform = plane.projected.cssTransform;

      const filters = [];
      if (plane.projected.blurPx > 0) filters.push(`blur(${plane.projected.blurPx}px)`);
      if (plane.projected.aerialHaze > 0) {
        const cDrop = (1 - plane.projected.aerialHaze * 0.25).toFixed(3);
        const bLift = (1 + plane.projected.aerialHaze * 0.14).toFixed(3);
        filters.push(`contrast(${cDrop}) brightness(${bLift})`);
      }
      if (rimColor && plane.type === 'character_art') {
        filters.push(`drop-shadow(0px 0px ${rimBlur}px ${rimColor})`);
      }
      el.style.filter = filters.length > 0 ? filters.join(' ') : 'none';
      el.style.zIndex = String(plane.zIndex);
    }

    for (const [id, el] of domCache.entries()) {
      if (!seen.has(id)) {
        el.remove();
        domCache.delete(id);
      }
    }
  }

  return {
    composition,
    canvas: fxCanvas,
    layersHost,
    async waitUntilReady() {
      if (rootEl.ownerDocument?.fonts?.ready) {
        await rootEl.ownerDocument.fonts.ready;
      }
      return await composition.waitUntilReady();
    },
    getStageAudit() {
      const imgs = [...layersHost.querySelectorAll('img')]
        .filter(img => img.closest('[data-layer-id]')?.style.display !== 'none')
        .map(img => {
        const layerEl = img.closest('[data-layer-id]');
        const viewportEl = img.closest('.acs-atlas-viewport');
        const rect = (viewportEl || img).getBoundingClientRect();
        return {
          assetKey: img.dataset.assetKey || null,
          layerId: layerEl?.dataset.layerId || null,
          drawingId: layerEl?.dataset.drawingId || null,
          celId: layerEl?.dataset.celId || null,
          expression: layerEl?.dataset.expression || 'default',
          pose: layerEl?.dataset.pose || 'idle',
          spriteFrame: layerEl?.dataset.spriteFrame ?? '0',
          atlasRect: layerEl?.dataset.atlasRect ? JSON.parse(layerEl.dataset.atlasRect) : null,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        };
      });
      const svgs = [...layersHost.querySelectorAll('svg')].map(svg => {
        const layerEl = svg.closest('[data-layer-id]');
        const rect = svg.getBoundingClientRect();
        const activeGroups = [...svg.querySelectorAll('[data-cel-id][data-cel-active="true"]')].map(g => g.getAttribute('data-cel-id'));
        return {
          layerId: layerEl?.dataset.layerId || null,
          svgGroupId: layerEl?.dataset.svgGroupId || null,
          activeGroups,
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        };
      });
      const rigCanvases = [...layersHost.querySelectorAll('canvas.acs-rig-canvas')].map(cv => {
        const layerEl = cv.closest('[data-layer-id]');
        const rect = cv.getBoundingClientRect();
        return {
          layerId: layerEl?.dataset.layerId || null,
          rigId: layerEl?.dataset.rigId || null,
          hybridMode: layerEl?.dataset.hybridMode || null,
          activeSlots: layerEl?.dataset.activeSlots ? layerEl.dataset.activeSlots.split(',').filter(Boolean) : [],
          facialState: layerEl?.dataset.facialState ? JSON.parse(layerEl.dataset.facialState) : null,
          bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        };
      });
      return {
        fontStatus: rootEl.ownerDocument?.fonts?.status || 'loaded',
        assetReadiness: {
          ...composition.assetLoader.getReport(),
          slidingWindow: Boolean(composition.hasCelAssets),
          activeFrameReady: true
        },
        assetCacheStats: composition.assetLoader.getCacheStats(),
        visibleLayers: imgs,
        svgCelLayers: svgs,
        rigLayers: rigCanvases,
        zeroBoundsLayers: imgs.filter(i => i.bounds.width <= 0 || i.bounds.height <= 0).map(i => i.layerId),
        webglStats: composition.webgl.getResourceStats(),
        pipelineInfo: composition.webgl.getPipelineInfo()
      };
    },
    seek(t, seekOpts = {}) {
      const strict = seekOpts.strictAssetReadiness ?? true;
      const { state, webgl } = composition.renderAtTime(t, { strictAssetReadiness: strict });
      syncDomPlanes(state, { requireVisualMedia: strict });
      return { state, webgl };
    },
    async seekAsync(t, seekOpts = {}) {
      await composition.prepareAtTime(t, seekOpts);
      return this.seek(t, seekOpts);
    },
    seekFrame(frameIndex, seekOpts = {}) {
      return this.seek(frameIndex / composition.fps, seekOpts);
    },
    async seekFrameAsync(frameIndex, seekOpts = {}) {
      return await this.seekAsync(frameIndex / composition.fps, seekOpts);
    },
    resize(newW, newH) {
      rootEl.style.width = `${newW}px`;
      rootEl.style.height = `${newH}px`;
      fxCanvas.width = newW;
      fxCanvas.height = newH;
      composition.resize(newW, newH);
    },
    dispose() {
      composition.dispose();
      domCache.clear();
      rootEl.innerHTML = '';
    }
  };
}
