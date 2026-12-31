import { ValidationError } from '../core/errors.js';
import { deepFreeze } from '../core/freeze.js';
import { transformPoint2D } from '../rigging/skeleton-2d.js';
import { renderCharacterRig2DRgba, renderCharacterRig2DToCanvas2D } from '../rigging/hybrid-cel-rig.js';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Resolve proportional scene placement so characters with distinct `baseHeightCm` align cleanly
 * on a shared `groundPlaneY` (or angled floor function `groundSlopeYPerX`) without floating or sinking.
 */
export function resolveSceneCharacterPlacement({
  characterId,
  baseHeightCm = 170,
  referenceHeightCm = 170,
  rigBoundsHeight = 400,
  footAnchorYRatio = 0.9,
  x = 0,
  groundPlaneY = 600,
  groundSlopeYPerX = 0,
  facing = 1,
  scaleOverride = null
} = {}) {
  if (!Number.isFinite(baseHeightCm) || baseHeightCm <= 0) {
    throw new ValidationError(`baseHeightCm must be > 0 for character "${characterId}"`);
  }
  if (!Number.isFinite(referenceHeightCm) || referenceHeightCm <= 0) {
    throw new ValidationError(`referenceHeightCm must be > 0`);
  }
  const heightScale = scaleOverride ?? (baseHeightCm / referenceHeightCm);
  const floorY = groundPlaneY + groundSlopeYPerX * x;
  const footLocalY = rigBoundsHeight * footAnchorYRatio;
  const rootY = floorY - footLocalY * heightScale;

  return deepFreeze({
    characterId: characterId || 'CHAR_UNKNOWN',
    x,
    y: Number(rootY.toFixed(4)),
    floorY: Number(floorY.toFixed(4)),
    scaleX: Number((heightScale * (facing < 0 ? -1 : 1)).toFixed(6)),
    scaleY: Number(heightScale.toFixed(6)),
    facing: facing < 0 ? -1 : 1,
    heightScale: Number(heightScale.toFixed(6))
  });
}

/**
 * Compute normalized gaze `{ x, y }` in [-1..1] and optional head pitch/yaw bias so Character A's eyes
 * lock directly onto a world target position (e.g. Character B's eye socket or prop).
 */
export function solveEyeLineGaze({
  viewerEyeWorld,
  targetWorld,
  facing = 1,
  maxYawPx = 220,
  maxPitchPx = 120,
  headTiltWeight = 0.12
} = {}) {
  if (!viewerEyeWorld || !targetWorld) {
    return { gaze: { x: 0, y: 0 }, headTiltDeg: 0, distancePx: 0 };
  }
  const dx = (targetWorld.x - viewerEyeWorld.x) * (facing < 0 ? -1 : 1);
  const dy = targetWorld.y - viewerEyeWorld.y;
  const dist = Math.hypot(dx, dy);
  const gazeX = clamp(dx / Math.max(1, maxYawPx), -1, 1);
  const gazeY = clamp(dy / Math.max(1, maxPitchPx), -1, 1);
  const rawPitchDeg = (Math.atan2(dy, Math.max(20, Math.abs(dx))) * 180) / Math.PI;
  const headTiltDeg = clamp(rawPitchDeg * headTiltWeight * (facing < 0 ? -1 : 1), -12, 12);

  return {
    gaze: { x: Number(gazeX.toFixed(4)), y: Number(gazeY.toFixed(4)) },
    headTiltDeg: Number(headTiltDeg.toFixed(3)),
    distancePx: Number(dist.toFixed(3))
  };
}

/**
 * Map a local position on a character's rig space `(lx, ly)` into scene world space using placement `{ x, y, scaleX, scaleY }`.
 */
export function rigLocalToWorld(pt, placement) {
  if (!pt || !placement) return { x: 0, y: 0 };
  return {
    x: placement.x + pt.x * placement.scaleX,
    y: placement.y + pt.y * placement.scaleY
  };
}

/**
 * Inverse transform from scene world `(wx, wy)` back into a character rig's local coordinate space
 * so an external target (like another character's hand socket) can drive local Two-Bone IK accurately.
 */
export function worldToRigLocal(worldPt, placement) {
  if (!worldPt || !placement) return { x: 0, y: 0 };
  const sx = Math.abs(placement.scaleX) < 1e-6 ? 1 : placement.scaleX;
  const sy = Math.abs(placement.scaleY) < 1e-6 ? 1 : placement.scaleY;
  return {
    x: (worldPt.x - placement.x) / sx,
    y: (worldPt.y - placement.y) / sy
  };
}

/**
 * Topologically sort character evaluation order for cross-character attachments (`attach` / `lookAt`)
 * and reject cyclic dependency graphs explicitly.
 */
function resolveEvaluationOrder(entries, interactions) {
  const ids = entries.map(e => e.id);
  const idSet = new Set(ids);
  const deps = new Map(ids.map(id => [id, new Set()]));

  for (const intr of interactions || []) {
    if (!intr || !intr.targetCharacter || !intr.sourceCharacter) continue;
    if (intr.targetCharacter === intr.sourceCharacter) continue;
    if (idSet.has(intr.sourceCharacter) && idSet.has(intr.targetCharacter)) {
      if (intr.type === 'ik_attach' || intr.type === 'prop_attach' || intr.type === 'look_at') {
        deps.get(intr.targetCharacter).add(intr.sourceCharacter);
      }
    }
  }

  const ordered = [];
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const visit = (id) => {
    const st = state.get(id) || 0;
    if (st === 1) {
      throw new ValidationError(`Cyclic character interaction dependency involving "${id}"`, { code: 'INTERACTION_CYCLE' });
    }
    if (st === 2) return;
    state.set(id, 1);
    for (const d of deps.get(id)) visit(d);
    state.set(id, 2);
    ordered.push(id);
  };
  for (const id of ids) visit(id);
  return ordered;
}

/**
 * Evaluate synchronized hitstop windows (`[{ startFrame, endFrame, freezeFrame?, characterIds? }]`).
 * Returns effective sample frame per character so impact frames hold cleanly while camera/VFX proceed.
 */
export function evaluateHitstopWindow(frameIndex, characterId, hitstops = []) {
  const safeFrame = Number.isInteger(frameIndex) && frameIndex >= 0 ? frameIndex : 0;
  for (const h of hitstops || []) {
    if (!h) continue;
    const s = h.startFrame ?? 0;
    const e = h.endFrame ?? (s + 1);
    if (safeFrame >= s && safeFrame < e) {
      if (!Array.isArray(h.characterIds) || h.characterIds.includes(characterId)) {
        return {
          inHitstop: true,
          rigFrame: Number.isInteger(h.freezeFrame) ? h.freezeFrame : s,
          hitstopId: h.id || null
        };
      }
    }
  }
  return { inHitstop: false, rigFrame: safeFrame, hitstopId: null };
}

/**
 * Merge and Z-interleave evaluated render items from multiple characters cleanly using scene world coordinates
 * and explicit per-slot `zOverrides` (`{ "CHAR_A:arm_r": 95, "CHAR_B:torso": 60 }`), avoiding flat blob layering.
 */
export function interleaveMultiCharacterDrawList(characterResults, zOverrides = {}) {
  const merged = [];
  for (const charRes of characterResults || []) {
    const p = charRes.placement;
    const baseZ = charRes.baseZIndex ?? 0;
    for (const item of charRes.evaluation.renderList || []) {
      const overrideKey = `${charRes.id}:${item.slotId}`;
      const explicitZ = zOverrides[overrideKey];
      const worldZ = explicitZ !== undefined ? explicitZ : (baseZ + (item.zIndex ?? 0));
      merged.push({
        characterId: charRes.id,
        slotId: item.slotId,
        kind: item.kind,
        worldZ,
        placement: p,
        item
      });
    }
  }
  merged.sort((a, b) => a.worldZ - b.worldZ);
  return merged;
}

function getWorldSocketPoint(entry, evaluation, socketId) {
  // Check bone socket first, then named facial feature center
  const sockMatrices = evaluation?.poseState?.worldMatrices;
  const socketMap = entry.rig.skeleton.sockets;
  if (socketMap.has(socketId) && sockMatrices) {
    const sDef = socketMap.get(socketId);
    const bIdx = entry.rig.skeleton.boneIndexMap.get(sDef.boneId);
    if (bIdx !== undefined && sockMatrices[bIdx]) {
      const pt = transformPoint2D(sockMatrices[bIdx], sDef.x, sDef.y);
      return rigLocalToWorld(pt, entry.placement);
    }
  }
  // Check head/eyes from facial evaluation if socketId matches 'eyes_center' / 'face_center'
  if (evaluation?.facialEvaluation?.eyes) {
    const left = evaluation.facialEvaluation.eyes.left?.worldCenter;
    const right = evaluation.facialEvaluation.eyes.right?.worldCenter;
    if (socketId === 'eye_l' && left) return rigLocalToWorld(left, entry.placement);
    if (socketId === 'eye_r' && right) return rigLocalToWorld(right, entry.placement);
    if ((socketId === 'eyes_center' || socketId === 'face_center') && (left || right)) {
      const cx = left && right ? (left.x + right.x) * 0.5 : (left || right).x;
      const cy = left && right ? (left.y + right.y) * 0.5 : (left || right).y;
      return rigLocalToWorld({ x: cx, y: cy }, entry.placement);
    }
  }
  // Fallback to matching bone world tail/origin
  const bIdx = entry.rig.skeleton.boneIndexMap.get(socketId);
  if (bIdx !== undefined && sockMatrices?.[bIdx]) {
    const m = sockMatrices[bIdx];
    return rigLocalToWorld({ x: m[4], y: m[5] }, entry.placement);
  }
  return null;
}

/**
 * Evaluate a complete multi-character interaction scene deterministically at integer `frameIndex`.
 * Resolves height normalization, ground locks, topological cross-character IK + lookAt, hitstops,
 * and slot-level z-interleaving across N characters without modifying engine code per character pair.
 */
export function evaluateMultiCharacterScene({
  frameIndex = 0,
  referenceHeightCm = 170,
  groundPlaneY = 500,
  groundSlopeYPerX = 0,
  characters = [],
  interactions = [],
  hitstops = [],
  zOverrides = {}
} = {}) {
  const safeFrame = Number.isInteger(frameIndex) && frameIndex >= 0 ? frameIndex : 0;

  const entryMap = new Map();
  const normalizedList = characters.map((c, idx) => {
    if (!c || !c.id || !c.rig) {
      throw new ValidationError(`Character entry at index ${idx} requires id and compiled rig`);
    }
    if (entryMap.has(c.id)) {
      throw new ValidationError(`Duplicate scene character interaction id "${c.id}"`);
    }
    const placement = c.placement || resolveSceneCharacterPlacement({
      characterId: c.id,
      baseHeightCm: c.baseHeightCm ?? c.rig.baseHeightCm ?? referenceHeightCm,
      referenceHeightCm,
      rigBoundsHeight: c.rig.boundsHeight,
      footAnchorYRatio: c.footAnchorYRatio ?? 0.9,
      x: c.x ?? 0,
      groundPlaneY,
      groundSlopeYPerX,
      facing: c.facing ?? 1,
      scaleOverride: c.scaleOverride ?? null
    });
    const hitstop = evaluateHitstopWindow(safeFrame, c.id, hitstops);
    const entry = {
      id: c.id,
      rig: c.rig,
      placement,
      hitstop,
      baseZIndex: c.baseZIndex ?? (idx * 20),
      baseOverrides: c.overrides || {}
    };
    entryMap.set(c.id, entry);
    return entry;
  });

  const order = resolveEvaluationOrder(normalizedList, interactions);
  const resultsMap = new Map();

  for (const charId of order) {
    const entry = entryMap.get(charId);
    const overrides = {
      ...entry.baseOverrides,
      bones: { ...(entry.baseOverrides.bones || {}) },
      ikTargets: { ...(entry.baseOverrides.ikTargets || {}) }
    };

    // Apply incoming interactions from already-evaluated source characters
    for (const intr of interactions || []) {
      if (!intr || intr.targetCharacter !== charId) continue;
      const srcRes = resultsMap.get(intr.sourceCharacter);
      if (!srcRes) continue;

      if (intr.type === 'ik_attach' || intr.type === 'prop_attach') {
        const srcWorld = getWorldSocketPoint(entryMap.get(intr.sourceCharacter), srcRes.evaluation, intr.sourceSocket);
        if (srcWorld) {
          const localTarget = worldToRigLocal(srcWorld, entry.placement);
          overrides.ikTargets[intr.ikChainId] = {
            x: localTarget.x + (intr.localOffsetX ?? 0),
            y: localTarget.y + (intr.localOffsetY ?? 0)
          };
        }
      } else if (intr.type === 'look_at') {
        // Compute rough viewer eye position prior to lookAt override, using current source target world socket
        const targetWorld = getWorldSocketPoint(
          entryMap.get(intr.sourceCharacter),
          srcRes.evaluation,
          intr.sourceSocket || 'eyes_center'
        );
        const preEval = entry.rig.evaluateAtFrame(entry.hitstop.rigFrame, overrides);
        const viewerEyeWorld = getWorldSocketPoint(entry, preEval, intr.viewerSocket || 'eyes_center')
          || { x: entry.placement.x, y: entry.placement.y + 80 * entry.placement.scaleY };

        if (targetWorld) {
          const eyeSol = solveEyeLineGaze({
            viewerEyeWorld,
            targetWorld,
            facing: entry.placement.facing,
            maxYawPx: intr.maxYawPx ?? 220,
            maxPitchPx: intr.maxPitchPx ?? 120,
            headTiltWeight: intr.headTiltWeight ?? 0.12
          });
          overrides.gaze = eyeSol.gaze;
          if (intr.applyHeadTilt !== false && intr.headBoneId !== null) {
            const hBone = intr.headBoneId || entry.rig.facialRig?.headBoneId || 'head';
            const prevHead = overrides.bones[hBone] || {};
            overrides.bones[hBone] = {
              ...prevHead,
              rotationDeg: (prevHead.rotationDeg ?? 0) + eyeSol.headTiltDeg
            };
          }
        }
      }
    }

    const evaluation = entry.rig.evaluateAtFrame(entry.hitstop.rigFrame, overrides);
    resultsMap.set(charId, {
      id: charId,
      placement: entry.placement,
      hitstop: entry.hitstop,
      baseZIndex: entry.baseZIndex,
      appliedOverrides: overrides,
      evaluation
    });
  }

  const orderedResults = normalizedList.map(e => resultsMap.get(e.id));
  const interleavedDrawList = interleaveMultiCharacterDrawList(orderedResults, zOverrides);

  return deepFreeze({
    frameIndex: safeFrame,
    groundPlaneY,
    groundSlopeYPerX,
    evaluationOrder: order,
    characters: orderedResults,
    interleavedDrawList
  });
}

/**
 * Pure CPU RGBA compositor for evaluated multi-character scenes respecting slot-level `worldZ` interleaving
 * and character placement transforms (`scaleX` flip + `scaleY` height scaling).
 */
export function renderMultiCharacterRgba(sceneEval, rgbaAssetMap, {
  width = 640,
  height = 360,
  background = [18, 22, 34, 255]
} = {}) {
  const out = new Uint8ClampedArray(width * height * 4);
  if (background) {
    for (let i = 0; i < out.length; i += 4) {
      out[i] = background[0]; out[i + 1] = background[1]; out[i + 2] = background[2]; out[i + 3] = background[3];
    }
  }

  // Group contiguous interleaved items with same characterId to reuse renderCharacterRig2DRgba cleanly,
  // or render single-item mini-evaluations so interleaved arm/torso ordering across characters is exact!
  for (const entry of sceneEval.interleavedDrawList || []) {
    const p = entry.placement;
    const subEval = {
      rigId: entry.characterId,
      mode: 'skeletal_mesh',
      renderList: [entry.item]
    };
    const bw = Math.max(64, Math.ceil(width / Math.max(0.25, Math.abs(p.scaleX))));
    const bh = Math.max(64, Math.ceil(height / Math.max(0.25, Math.abs(p.scaleY))));
    const halfW = Math.floor(bw / 2);
    const rendered = renderCharacterRig2DRgba(subEval, rgbaAssetMap, {
      width: bw,
      height: bh,
      background: null,
      offsetX: halfW,
      offsetY: 0
    });

    // Blit subEval RGBA onto scene buffer with rig origin (0,0) anchored at world (p.x, p.y)
    const dstHalfW = halfW * Math.abs(p.scaleX);
    const dstH = bh * Math.abs(p.scaleY);
    const xStart = clamp(Math.floor(p.x - dstHalfW), 0, width - 1);
    const xEnd = clamp(Math.ceil(p.x + dstHalfW), 0, width - 1);
    const yStart = clamp(Math.floor(p.y), 0, height - 1);
    const yEnd = clamp(Math.ceil(p.y + dstH), 0, height - 1);

    for (let dy = yStart; dy <= yEnd; dy++) {
      const sy = Math.floor((dy - p.y) / p.scaleY);
      if (sy < 0 || sy >= bh) continue;
      for (let dx = xStart; dx <= xEnd; dx++) {
        const sx = Math.floor((dx - p.x) / p.scaleX + halfW);
        if (sx < 0 || sx >= bw) continue;
        const soff = (sy * bw + sx) * 4;
        const sa = rendered.rgba[soff + 3] / 255;
        if (sa <= 0.01) continue;
        const doff = (dy * width + dx) * 4;
        const da = out[doff + 3] / 255;
        const outA = sa + da * (1 - sa);
        out[doff] = Math.round((rendered.rgba[soff] * sa + out[doff] * da * (1 - sa)) / outA);
        out[doff + 1] = Math.round((rendered.rgba[soff + 1] * sa + out[doff + 1] * da * (1 - sa)) / outA);
        out[doff + 2] = Math.round((rendered.rgba[soff + 2] * sa + out[doff + 2] * da * (1 - sa)) / outA);
        out[doff + 3] = Math.round(outA * 255);
      }
    }
  }
  return { width, height, rgba: out };
}

/**
 * Browser Canvas2D renderer for interleaved multi-character interaction scenes.
 */
export function renderMultiCharacterToCanvas2D(ctx, sceneEval, imageMap = new Map()) {
  for (const entry of sceneEval.interleavedDrawList || []) {
    const p = entry.placement;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(p.scaleX, p.scaleY);
    renderCharacterRig2DToCanvas2D(ctx, {
      mode: 'skeletal_mesh',
      renderList: [entry.item]
    }, imageMap, {});
    ctx.restore();
  }
}
