import { ValidationError, AssetError } from '../core/errors.js';
import { Skeleton2D, decomposeMat2D, createMat2D, multiplyMat2D, transformPoint2D } from './skeleton-2d.js';
import { DeformableMesh2D, deformMesh, drawDeformedMeshCanvas2D, rasterizeDeformedMeshRgba } from '../animation/mesh-deformer.js';
import { compileCelClip } from '../animation/cel-sheet.js';
import { computeImageDrawRect } from '../render2d/compositor-2d.js';
import { compileFacialRig2D, renderFacialRigIntoRgbaBuffer, renderFacialRigToCanvas2D } from '../facial/facial-rig.js';

/**
 * Character-agnostic Hybrid 2D Skeletal Rig + Deformable Mesh + Rigid Slot + M9.3 Cel Controller.
 * Preserves M9.3 CelXSheet / CelAnimationClip as the authoritative cel frame-timing source while evaluating
 * continuous skeletal FK/IK transforms, deformable meshes, and slot variant swaps cleanly per frame.
 */
export class CharacterRig2D {
  constructor(rigSpec) {
    if (!rigSpec || typeof rigSpec !== 'object') {
      throw new ValidationError('CharacterRig2D requires a valid rig specification object');
    }
    this.rigId = typeof rigSpec.rigId === 'string' && rigSpec.rigId.trim() ? rigSpec.rigId.trim() : 'RIG_DEFAULT';
    this.characterId = rigSpec.characterId || null;
    this.baseHeightCm = rigSpec.baseHeightCm ?? null;
    this.boundsWidth = rigSpec.width ?? 800;
    this.boundsHeight = rigSpec.height ?? 1000;
    this.posePresets = rigSpec.posePresets && typeof rigSpec.posePresets === 'object' ? rigSpec.posePresets : {};

    this.skeleton = new Skeleton2D(rigSpec.skeleton);
    this._poseState = this.skeleton.allocatePoseState();

    this.meshes = [];
    this.meshesBySlot = new Map();
    this._meshVertexBuffers = new Map();
    for (const mSpec of rigSpec.meshes || []) {
      const compiled = new DeformableMesh2D(mSpec, this.skeleton);
      this.meshes.push(compiled);
      this.meshesBySlot.set(compiled.slotId, compiled);
      this._meshVertexBuffers.set(compiled.meshId, compiled.allocateOutputBuffer());
    }

    // Slots bind visual attachments (rigid parts, interchangeable hand/eye/foot banks, props) or deformable meshes cleanly
    this.slots = [];
    this.slotsById = new Map();
    for (let i = 0; i < (rigSpec.slots || []).length; i++) {
      const s = rigSpec.slots[i];
      if (!s || typeof s !== 'object' || typeof s.slotId !== 'string' || !s.slotId.trim()) {
        throw new ValidationError(`Rig slot at index ${i} requires a non-empty slotId`);
      }
      if (this.slotsById.has(s.slotId)) {
        throw new ValidationError(`Duplicate rig slotId "${s.slotId}" on rig "${this.rigId}"`);
      }
      const boneId = s.boneId || null;
      const socketId = s.socketId || null;
      if (boneId && !this.skeleton.boneIndexMap.has(boneId)) {
        throw new ValidationError(`Rig slot "${s.slotId}" references unknown bone "${boneId}"`);
      }
      if (socketId && !this.skeleton.sockets.has(socketId)) {
        throw new ValidationError(`Rig slot "${s.slotId}" references unknown socket "${socketId}"`);
      }
      const meshId = s.meshId || null;
      const boundMesh = meshId
        ? this.meshes.find(m => m.meshId === meshId)
        : this.meshesBySlot.get(s.slotId);
      if (meshId && !boundMesh) {
        throw new ValidationError(`Rig slot "${s.slotId}" references unknown mesh "${meshId}"`);
      }

      const celClip = s.celClip ? compileCelClip(s.celClip) : null;
      const variants = s.variants && typeof s.variants === 'object' ? { ...s.variants } : {};

      const normalizedSlot = {
        slotId: s.slotId,
        kind: boundMesh ? 'mesh' : 'rigid',
        boneId,
        socketId,
        mesh: boundMesh || null,
        assetId: s.assetId || null,
        src: s.src || s.filePath || null,
        width: s.width ?? null,
        height: s.height ?? null,
        pivotX: s.pivotX ?? 0.5,
        pivotY: s.pivotY ?? 0.5,
        offsetX: s.offsetX ?? 0,
        offsetY: s.offsetY ?? 0,
        rotationDeg: s.rotationDeg ?? 0,
        scaleX: s.scaleX ?? 1,
        scaleY: s.scaleY ?? 1,
        opacity: s.opacity ?? 1,
        zIndex: s.zIndex ?? i,
        visible: s.visible ?? true,
        defaultVariant: s.defaultVariant || null,
        variants,
        celClip
      };
      this.slots.push(normalizedSlot);
      this.slotsById.set(normalizedSlot.slotId, normalizedSlot);
    }

    // Backfill renderable slot records for any mesh declared without an explicit matching slot entry
    for (const m of this.meshes) {
      if (!this.slots.some(s => s.mesh === m)) {
        const autoSlot = {
          slotId: m.slotId,
          kind: 'mesh',
          boneId: null,
          socketId: null,
          mesh: m,
          assetId: m.assetId,
          src: m.src,
          width: null,
          height: null,
          pivotX: 0.5,
          pivotY: 0.5,
          offsetX: 0,
          offsetY: 0,
          rotationDeg: 0,
          scaleX: 1,
          scaleY: 1,
          opacity: 1,
          zIndex: m.zIndex,
          visible: true,
          defaultVariant: null,
          variants: {},
          celClip: null
        };
        this.slots.push(autoSlot);
        this.slotsById.set(autoSlot.slotId, autoSlot);
      }
    }

    // Optional character-level hybrid cel clip (authoritative M9.3 switch between skeletal mode vs unique action cel drawings)
    this.hybridCelClip = rigSpec.hybridCelClip ? compileCelClip(rigSpec.hybridCelClip) : null;
    this.facialRig = rigSpec.facialRig ? compileFacialRig2D(rigSpec.facialRig) : null;
    this.visemeTrack = rigSpec.visemeTrack || null;
  }

  /**
   * Collect all external texture/asset sources referenced by meshes, slots, variants, and linked cel clips
   * so AssetReadinessManager decodes them before rendering.
   */
  collectAssetDependencies() {
    const deps = [];
    const seen = new Set();
    const pushDep = (assetId, src, extra = {}) => {
      const key = assetId || src;
      if (!key || seen.has(key)) return;
      seen.add(key);
      deps.push({ assetKey: key, assetId: assetId || null, src: src || null, ...extra });
    };

    for (const m of this.meshes) {
      pushDep(m.assetId, m.src, { pinned: true, cacheGroup: 'rig_mesh' });
    }
    for (const s of this.slots) {
      pushDep(s.assetId, s.src, { pinned: true, cacheGroup: 'rig_slot' });
      for (const v of Object.values(s.variants)) {
        if (v && typeof v === 'object') {
          pushDep(v.assetId, v.src || v.filePath, { pinned: true, cacheGroup: 'rig_variant' });
        } else if (typeof v === 'string') {
          pushDep(null, v, { pinned: true, cacheGroup: 'rig_variant' });
        }
      }
      if (s.celClip) {
        for (const exp of s.celClip.exposures) {
          pushDep(exp.assetId, exp.src || exp.filePath, { pinned: Boolean(s.celClip.pinned), cacheGroup: 'cel' });
        }
      }
    }
    if (this.hybridCelClip) {
      for (const exp of this.hybridCelClip.exposures) {
        pushDep(exp.assetId, exp.src || exp.filePath, { pinned: Boolean(this.hybridCelClip.pinned), cacheGroup: 'cel' });
      }
    }
    if (this.facialRig) {
      for (const dep of this.facialRig.collectAssetDependencies()) {
        pushDep(dep.assetId, dep.src, { pinned: dep.pinned, cacheGroup: dep.cacheGroup });
      }
    }
    return deps;
  }

  /**
   * Deterministically evaluate skeletal bones, IK targets, deformable meshes, slot variants,
   * and hybrid M9.3 cel arbitration at integer frame `frameIndex`.
   */
  evaluateAtFrame(frameIndex, overrides = {}) {
    const safeFrame = Number.isInteger(frameIndex) && frameIndex >= 0 ? frameIndex : 0;

    // 1. Check authoritative M9.3 hybrid cel switch first if configured or overridden
    let hybridEval = overrides.hybridEval || null;
    if (!hybridEval && this.hybridCelClip) {
      hybridEval = this.hybridCelClip.evaluateAtFrame(safeFrame);
    }
    const hybridMode = overrides.hybridMode
      || (hybridEval?.active && hybridEval?.cel && (hybridEval.cel.src || hybridEval.cel.filePath || hybridEval.cel.assetId)
        ? 'cel_drawing'
        : 'skeletal_mesh');

    if (hybridMode === 'cel_drawing' && (overrides.celOverride || (hybridEval?.active && hybridEval?.cel))) {
      const cel = overrides.celOverride || hybridEval.cel;
      return {
        rigId: this.rigId,
        frameIndex: safeFrame,
        mode: 'cel_drawing',
        drawingId: cel.drawingId,
        celId: cel.celId || null,
        exposureIndex: hybridEval?.exposureIndex ?? null,
        celAsset: {
          assetId: cel.assetId || null,
          src: cel.src || cel.filePath || null,
          atlasRect: cel.atlasRect || null,
          opacity: cel.opacity ?? 1,
          transform: cel.transform || { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotationDeg: 0 }
        },
        poseState: null,
        renderList: []
      };
    }

    // 2. Compose pose preset + dynamic keyframed bone/IK overrides cleanly
    const preset = overrides.poseName && this.posePresets[overrides.poseName]
      ? this.posePresets[overrides.poseName]
      : null;

    const mergedBones = { ...(preset?.bones || {}), ...(overrides.bones || overrides.boneOverrides || {}) };
    const mergedIk = { ...(preset?.ikTargets || {}), ...(overrides.ikTargets || {}) };

    const poseState = this.skeleton.evaluatePose(
      { bones: mergedBones, ikTargets: mergedIk },
      this._poseState,
      {
        applyConstraints: overrides.applyConstraints ?? true,
        applyIk: overrides.applyIk ?? true
      }
    );

    // 3. Deform all active meshes using pre-allocated buffers (zero GC allocation)
    const meshPositions = new Map();
    for (const mesh of this.meshes) {
      const outBuf = this._meshVertexBuffers.get(mesh.meshId);
      deformMesh(mesh, poseState, outBuf);
      meshPositions.set(mesh.meshId, outBuf);
    }

    // 4. Resolve final sorted render items (meshes + rigid/cel slots)
    const slotOverrides = { ...(preset?.slotOverrides || {}), ...(overrides.slotOverrides || {}) };
    const renderItems = [];

    for (const slot of this.slots) {
      const ov = slotOverrides[slot.slotId] || null;
      const visible = ov?.visible ?? slot.visible;
      if (!visible) continue;

      const opacity = Math.max(0, Math.min(1, (ov?.opacity ?? slot.opacity)));
      if (opacity <= 0) continue;

      let activeAssetId = ov?.assetId ?? slot.assetId;
      let activeSrc = ov?.src ?? slot.src;
      let activeDrawingId = null;

      // M9.3 slot-level cel track overrides variant when present (facial expressions, hands, visemes)
      if (slot.celClip) {
        const celRes = slot.celClip.evaluateAtFrame(safeFrame);
        if (!celRes.active || !celRes.cel) continue;
        activeDrawingId = celRes.drawingId;
        activeAssetId = celRes.cel.assetId ?? activeAssetId;
        activeSrc = celRes.cel.src ?? celRes.cel.filePath ?? activeSrc;
      } else {
        const vKey = ov?.variant ?? slot.defaultVariant;
        if (vKey && vKey in slot.variants) {
          const varSpec = slot.variants[vKey];
          if (typeof varSpec === 'string') activeSrc = varSpec;
          else if (varSpec && typeof varSpec === 'object') {
            activeAssetId = varSpec.assetId ?? activeAssetId;
            activeSrc = varSpec.src ?? varSpec.filePath ?? activeSrc;
          }
        }
      }

      if (slot.kind === 'mesh' && slot.mesh) {
        renderItems.push({
          slotId: slot.slotId,
          kind: 'mesh',
          zIndex: ov?.zIndex ?? slot.zIndex,
          opacity,
          assetId: activeAssetId,
          src: activeSrc,
          drawingId: activeDrawingId,
          mesh: {
            meshId: slot.mesh.meshId,
            triangleCount: slot.mesh.triangleCount,
            triangles: slot.mesh.triangles,
            uvs: slot.mesh.uvs
          },
          positions: new Float32Array(meshPositions.get(slot.mesh.meshId))
        });
      } else {
        let baseMat = [1, 0, 0, 1, 0, 0];
        if (slot.socketId) {
          baseMat = poseState.socketMatrices.get(slot.socketId);
        } else if (slot.boneId) {
          const idx = this.skeleton.boneIndexMap.get(slot.boneId);
          baseMat = poseState.worldMatrices[idx];
        }
        const localMat = createMat2D(
          slot.offsetX + (ov?.offsetX ?? 0),
          slot.offsetY + (ov?.offsetY ?? 0),
          slot.rotationDeg + (ov?.rotationDeg ?? 0),
          slot.scaleX * (ov?.scaleX ?? 1),
          slot.scaleY * (ov?.scaleY ?? 1)
        );
        const worldMat = [...multiplyMat2D(baseMat, localMat)];
        const dec = decomposeMat2D(worldMat);

        renderItems.push({
          slotId: slot.slotId,
          kind: 'rigid',
          zIndex: ov?.zIndex ?? slot.zIndex,
          opacity,
          assetId: activeAssetId,
          src: activeSrc,
          drawingId: activeDrawingId,
          width: ov?.width ?? slot.width,
          height: ov?.height ?? slot.height,
          pivotX: ov?.pivotX ?? slot.pivotX,
          pivotY: ov?.pivotY ?? slot.pivotY,
          worldMatrix: worldMat,
          transform: dec
        });
      }
    }

    let facialEvaluation = null;
    if (this.facialRig) {
      let headWorldMatrix = [1, 0, 0, 1, 0, 0];
      if (this.facialRig.headSocketId && poseState.socketMatrices.has(this.facialRig.headSocketId)) {
        headWorldMatrix = poseState.socketMatrices.get(this.facialRig.headSocketId);
      } else if (this.facialRig.headBoneId && this.skeleton.boneIndexMap.has(this.facialRig.headBoneId)) {
        const hIdx = this.skeleton.boneIndexMap.get(this.facialRig.headBoneId);
        headWorldMatrix = poseState.worldMatrices[hIdx];
      }
      facialEvaluation = this.facialRig.evaluateAtFrame(safeFrame, {
        headWorldMatrix,
        visemeTrack: overrides.visemeTrack || this.visemeTrack,
        expression: overrides.expression || overrides.facial?.expression || null,
        gaze: overrides.gaze || overrides.facial?.gaze || null,
        blinkOverrides: overrides.blinkOverrides || overrides.facial?.blinkOverrides,
        viseme: overrides.viseme || overrides.facial?.viseme || null,
        eyeOpenL: overrides.eyeOpenL ?? overrides.facial?.eyeOpenL,
        eyeOpenR: overrides.eyeOpenR ?? overrides.facial?.eyeOpenR,
        overlayMultipliers: overrides.overlayMultipliers || overrides.facial?.overlayMultipliers
      });
      renderItems.push({
        slotId: '__facial__',
        kind: 'facial_rig',
        zIndex: this.facialRig.zIndexBase,
        opacity: 1,
        facialEvaluation
      });
    }

    renderItems.sort((a, b) => a.zIndex - b.zIndex);

    return {
      rigId: this.rigId,
      frameIndex: safeFrame,
      mode: 'skeletal_mesh',
      drawingId: null,
      facialEvaluation,
      poseState: {
        worldMatrices: poseState.worldMatrices.map(m => [...m]),
        ikResults: new Map(poseState.ikResults)
      },
      renderList: renderItems
    };
  }
}

export function compileCharacterRig2D(rigSpec) {
  return rigSpec instanceof CharacterRig2D ? rigSpec : new CharacterRig2D(rigSpec);
}

/**
 * Pure CPU RGBA rasterizer for an evaluated CharacterRig2D pose (skeletal+mesh OR M9.3 cel fallback).
 * Accepts Map<assetKey, { width, height, rgba }>.
 */
export function renderCharacterRig2DRgba(evaluatedRig, rgbaAssetMap, {
  width = 800,
  height = 1000,
  background = null,
  offsetX = 0,
  offsetY = 0
} = {}) {
  const out = new Uint8ClampedArray(width * height * 4);
  if (background) {
    for (let i = 0; i < out.length; i += 4) {
      out[i] = background[0]; out[i + 1] = background[1]; out[i + 2] = background[2]; out[i + 3] = background[3];
    }
  }

  const lookupImg = (assetId, src) => {
    const img = (assetId && rgbaAssetMap.get(assetId)) || (src && rgbaAssetMap.get(src));
    if (!img) {
      throw new AssetError('MISSING_RIG_ASSET', `Missing RGBA texture for rig asset "${assetId || src}"`);
    }
    return img;
  };

  if (evaluatedRig.mode === 'cel_drawing') {
    const cel = evaluatedRig.celAsset;
    const img = lookupImg(cel.assetId, cel.src);
    const scale = Math.min(width / img.width, height / img.height);
    const dx = width / 2 + (cel.transform?.offsetX ?? 0) + offsetX;
    const dy = height / 2 + (cel.transform?.offsetY ?? 0) + offsetY;
    const s = scale * (cel.transform?.scaleX ?? 1);
    const dw = img.width * s, dh = img.height * s;
    const x0 = Math.round(dx - dw / 2);
    const y0 = Math.round(dy - dh / 2);
    // Clean bilinear scaled blit centered inside rig canvas
    for (let py = Math.max(0, y0); py < Math.min(height, y0 + Math.ceil(dh)); py++) {
      const sv = ((py - y0) / dh) * (img.height - 1);
      const sy0 = Math.max(0, Math.min(img.height - 2, Math.floor(sv)));
      const fy = sv - sy0;
      for (let px = Math.max(0, x0); px < Math.min(width, x0 + Math.ceil(dw)); px++) {
        const su = ((px - x0) / dw) * (img.width - 1);
        const sx0 = Math.max(0, Math.min(img.width - 2, Math.floor(su)));
        const fx = su - sx0;
        const i00 = (sy0 * img.width + sx0) * 4;
        const sa = (img.rgba[i00 + 3] / 255) * (cel.opacity ?? 1);
        if (sa <= 0.01) continue;
        const doff = (py * width + px) * 4;
        const da = out[doff + 3] / 255;
        const outA = sa + da * (1 - sa);
        out[doff] = Math.round((img.rgba[i00] * sa + out[doff] * da * (1 - sa)) / outA);
        out[doff + 1] = Math.round((img.rgba[i00 + 1] * sa + out[doff + 1] * da * (1 - sa)) / outA);
        out[doff + 2] = Math.round((img.rgba[i00 + 2] * sa + out[doff + 2] * da * (1 - sa)) / outA);
        out[doff + 3] = Math.round(outA * 255);
      }
    }
    return { width, height, rgba: out };
  }

  for (const item of evaluatedRig.renderList) {
    if (item.kind === 'facial_rig') {
      renderFacialRigIntoRgbaBuffer(item.facialEvaluation, rgbaAssetMap, out, width, height, offsetX, offsetY);
      continue;
    }
    const img = lookupImg(item.assetId, item.src);
    if (item.kind === 'mesh') {
      rasterizeDeformedMeshRgba(item.mesh, item.positions, img, out, width, height, {
        offsetX,
        offsetY,
        opacity: item.opacity
      });
    } else {
      const m = item.worldMatrix;
      const w = item.width ?? img.width;
      const h = item.height ?? img.height;
      const det = m[0] * m[3] - m[1] * m[2];
      if (Math.abs(det) < 1e-8) continue;
      const invDet = 1 / det;
      const px = w * item.pivotX;
      const py = h * item.pivotY;

      // Bounding box from 4 local corners
      const corners = [
        transformPoint2D(m, -px, -py),
        transformPoint2D(m, w - px, -py),
        transformPoint2D(m, w - px, h - py),
        transformPoint2D(m, -px, h - py)
      ];
      const minX = Math.max(0, Math.floor(Math.min(...corners.map(c => c.x + offsetX)) - 1));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(...corners.map(c => c.x + offsetX)) + 1));
      const minY = Math.max(0, Math.floor(Math.min(...corners.map(c => c.y + offsetY)) - 1));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(...corners.map(c => c.y + offsetY)) + 1));

      for (let dy = minY; dy <= maxY; dy++) {
        const wy = dy - offsetY - m[5];
        for (let dx = minX; dx <= maxX; dx++) {
          const wx = dx - offsetX - m[4];
          const lx = (m[3] * wx - m[2] * wy) * invDet + px;
          const ly = (-m[1] * wx + m[0] * wy) * invDet + py;
          if (lx < 0 || lx >= w || ly < 0 || ly >= h) continue;
          const su = (lx / w) * (img.width - 1);
          const sv = (ly / h) * (img.height - 1);
          const sx0 = Math.max(0, Math.min(img.width - 2, Math.floor(su)));
          const sy0 = Math.max(0, Math.min(img.height - 2, Math.floor(sv)));
          const fx = su - sx0, fy = sv - sy0;
          const o00 = (sy0 * img.width + sx0) * 4;
          const o10 = (sy0 * img.width + sx0 + 1) * 4;
          const o01 = ((sy0 + 1) * img.width + sx0) * 4;
          const o11 = ((sy0 + 1) * img.width + sx0 + 1) * 4;
          const k00 = (1 - fx) * (1 - fy), k10 = fx * (1 - fy), k01 = (1 - fx) * fy, k11 = fx * fy;
          const sa = ((img.rgba[o00 + 3] * k00 + img.rgba[o10 + 3] * k10 + img.rgba[o01 + 3] * k01 + img.rgba[o11 + 3] * k11) / 255) * item.opacity;
          if (sa <= 0.01) continue;
          const a00 = img.rgba[o00 + 3], a10 = img.rgba[o10 + 3], a01 = img.rgba[o01 + 3], a11 = img.rgba[o11 + 3];
          const aSum = (a00 * k00 + a10 * k10 + a01 * k01 + a11 * k11) || 1;
          const sr = (img.rgba[o00] * a00 * k00 + img.rgba[o10] * a10 * k10 + img.rgba[o01] * a01 * k01 + img.rgba[o11] * a11 * k11) / aSum;
          const sg = (img.rgba[o00 + 1] * a00 * k00 + img.rgba[o10 + 1] * a10 * k10 + img.rgba[o01 + 1] * a01 * k01 + img.rgba[o11 + 1] * a11 * k11) / aSum;
          const sb = (img.rgba[o00 + 2] * a00 * k00 + img.rgba[o10 + 2] * a10 * k10 + img.rgba[o01 + 2] * a01 * k01 + img.rgba[o11 + 2] * a11 * k11) / aSum;

          const doff = (dy * width + dx) * 4;
          const da = out[doff + 3] / 255;
          const outA = sa + da * (1 - sa);
          if (outA > 1e-4) {
            out[doff]     = Math.round((sr * sa + out[doff]     * da * (1 - sa)) / outA);
            out[doff + 1] = Math.round((sg * sa + out[doff + 1] * da * (1 - sa)) / outA);
            out[doff + 2] = Math.round((sb * sa + out[doff + 2] * da * (1 - sa)) / outA);
            out[doff + 3] = Math.round(outA * 255);
          }
        }
      }
    }
  }

  return { width, height, rgba: out };
}

/**
 * Browser / HTML5 Canvas2D renderer for evaluated CharacterRig2D poses.
 */
export function renderCharacterRig2DToCanvas2D(ctx, evaluatedRig, imageMap, { boxWidth, boxHeight } = {}) {
  const lookupImg = (assetId, src) => {
    const img = (assetId && imageMap.get(assetId)) || (src && imageMap.get(src));
    if (!img) {
      throw new AssetError('MISSING_RIG_ASSET', `Rig cannot render before image "${assetId || src}" is decoded`);
    }
    const iw = img.naturalWidth ?? img.width ?? 0;
    const ih = img.naturalHeight ?? img.height ?? 0;
    if (iw <= 0 || ih <= 0) {
      throw new AssetError('ASSET_NOT_DECODED', `Rig texture "${assetId || src}" has 0x0 dimensions`);
    }
    return { img, iw, ih };
  };

  if (evaluatedRig.mode === 'cel_drawing') {
    const cel = evaluatedRig.celAsset;
    const { img, iw, ih } = lookupImg(cel.assetId, cel.src);
    ctx.save();
    ctx.globalAlpha = cel.opacity ?? 1;
    const w = boxWidth || iw;
    const h = boxHeight || ih;
    ctx.translate(w / 2 + (cel.transform?.offsetX ?? 0), h / 2 + (cel.transform?.offsetY ?? 0));
    ctx.rotate(((cel.transform?.rotationDeg ?? 0) * Math.PI) / 180);
    ctx.scale(cel.transform?.scaleX ?? 1, cel.transform?.scaleY ?? 1);
    const rect = computeImageDrawRect(iw, ih, w, h, 'contain', 0.5, 0.5);
    ctx.drawImage(img, rect.offsetX, rect.offsetY, rect.drawW, rect.drawH);
    ctx.restore();
    return;
  }

  for (const item of evaluatedRig.renderList) {
    if (item.kind === 'facial_rig') {
      renderFacialRigToCanvas2D(ctx, item.facialEvaluation, imageMap);
      continue;
    }
    const { img, iw, ih } = lookupImg(item.assetId, item.src);
    ctx.save();
    ctx.globalAlpha = item.opacity;
    if (item.kind === 'mesh') {
      drawDeformedMeshCanvas2D(ctx, item.mesh, item.positions, img, iw, ih, { seamBleedPx: 0.75 });
    } else {
      const m = item.worldMatrix;
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      const drawW = item.width ?? iw;
      const drawH = item.height ?? ih;
      ctx.drawImage(img, -drawW * item.pivotX, -drawH * item.pivotY, drawW, drawH);
    }
    ctx.restore();
  }
}
