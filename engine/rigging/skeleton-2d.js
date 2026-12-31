import { ValidationError } from '../core/errors.js';

/**
 * 2D Affine Matrix representation in column-major 6-float tuple:
 * [a, b, c, d, tx, ty] representing:
 *   [ a  c  tx ] [ x ]   [ a*x + c*y + tx ]
 *   [ b  d  ty ] [ y ] = [ b*x + d*y + ty ]
 *   [ 0  0   1 ] [ 1 ]
 *
 * Strictly character-agnostic 2D skeletal hierarchy, coordinate conversion,
 * constraint solver, and analytical 2-bone IK engine.
 */

export const IDENTITY_MAT2D = Object.freeze([1, 0, 0, 1, 0, 0]);

export function createMat2D(tx = 0, ty = 0, rotationDeg = 0, sx = 1, sy = 1) {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [
    cos * sx,
    sin * sx,
    -sin * sy,
    cos * sy,
    tx,
    ty
  ];
}

export function multiplyMat2D(m1, m2, out = [1, 0, 0, 1, 0, 0]) {
  const a1 = m1[0], b1 = m1[1], c1 = m1[2], d1 = m1[3], tx1 = m1[4], ty1 = m1[5];
  const a2 = m2[0], b2 = m2[1], c2 = m2[2], d2 = m2[3], tx2 = m2[4], ty2 = m2[5];
  out[0] = a1 * a2 + c1 * b2;
  out[1] = b1 * a2 + d1 * b2;
  out[2] = a1 * c2 + c1 * d2;
  out[3] = b1 * c2 + d1 * d2;
  out[4] = a1 * tx2 + c1 * ty2 + tx1;
  out[5] = b1 * tx2 + d1 * ty2 + ty1;
  return out;
}

export function invertMat2D(m, out = [1, 0, 0, 1, 0, 0]) {
  const a = m[0], b = m[1], c = m[2], d = m[3], tx = m[4], ty = m[5];
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
    throw new ValidationError(`Singular 2D transform matrix cannot be inverted (det=${det})`);
  }
  const invDet = 1 / det;
  out[0] = d * invDet;
  out[1] = -b * invDet;
  out[2] = -c * invDet;
  out[3] = a * invDet;
  out[4] = (c * ty - d * tx) * invDet;
  out[5] = (b * tx - a * ty) * invDet;
  return out;
}

export function transformPoint2D(m, x, y) {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5]
  };
}

export function decomposeMat2D(m) {
  const a = m[0], b = m[1], c = m[2], d = m[3];
  const det = a * d - b * c;
  const scaleX = Math.hypot(a, b);
  const scaleY = (det < 0 ? -1 : 1) * Math.hypot(c, d);
  const rotationDeg = (Math.atan2(b, a) * 180) / Math.PI;
  return {
    x: m[4],
    y: m[5],
    rotationDeg,
    scaleX,
    scaleY
  };
}

function assertFiniteNum(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new ValidationError(`${label} must be a finite number, got ${val}`);
  }
  return val;
}

function normalizeAngleDeg(deg) {
  let d = deg;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

function normalizeJointLimits(rawLimits, boneId) {
  if (!rawLimits || typeof rawLimits !== 'object') return null;
  const out = {};
  if (rawLimits.minDeg !== undefined || rawLimits.maxDeg !== undefined) {
    const minDeg = rawLimits.minDeg !== undefined ? assertFiniteNum(rawLimits.minDeg, `${boneId}.limits.minDeg`) : -180;
    const maxDeg = rawLimits.maxDeg !== undefined ? assertFiniteNum(rawLimits.maxDeg, `${boneId}.limits.maxDeg`) : 180;
    if (minDeg > maxDeg) {
      throw new ValidationError(`Bone "${boneId}" limits minDeg (${minDeg}) > maxDeg (${maxDeg})`);
    }
    out.minDeg = minDeg;
    out.maxDeg = maxDeg;
  }
  for (const k of ['minScaleX', 'maxScaleX', 'minScaleY', 'maxScaleY']) {
    if (rawLimits[k] !== undefined) {
      out[k] = assertFiniteNum(rawLimits[k], `${boneId}.limits.${k}`);
    }
  }
  if (rawLimits.minX !== undefined || rawLimits.maxX !== undefined) {
    out.minX = rawLimits.minX !== undefined ? assertFiniteNum(rawLimits.minX, `${boneId}.limits.minX`) : -Infinity;
    out.maxX = rawLimits.maxX !== undefined ? assertFiniteNum(rawLimits.maxX, `${boneId}.limits.maxX`) : Infinity;
  }
  if (rawLimits.minY !== undefined || rawLimits.maxY !== undefined) {
    out.minY = rawLimits.minY !== undefined ? assertFiniteNum(rawLimits.minY, `${boneId}.limits.minY`) : -Infinity;
    out.maxY = rawLimits.maxY !== undefined ? assertFiniteNum(rawLimits.maxY, `${boneId}.limits.maxY`) : Infinity;
  }
  return Object.freeze(out);
}

/**
 * Compile and topologically sort an arbitrary 2D skeleton definition.
 * Rejects cycles, duplicate IDs, unknown parents, negative lengths, and invalid limits.
 */
export class Skeleton2D {
  constructor(skeletonSpec) {
    if (!skeletonSpec || typeof skeletonSpec !== 'object') {
      throw new ValidationError('Skeleton2D requires a valid skeleton specification object');
    }
    const rawBones = Array.isArray(skeletonSpec.bones) ? skeletonSpec.bones : null;
    if (!rawBones || rawBones.length === 0) {
      throw new ValidationError('Skeleton2D requires a non-empty bones array');
    }

    this.skeletonId = typeof skeletonSpec.skeletonId === 'string' && skeletonSpec.skeletonId.trim()
      ? skeletonSpec.skeletonId.trim()
      : 'SKEL_DEFAULT';
    this.coordinateSpace = skeletonSpec.coordinateSpace || 'y_down';

    const byIdRaw = new Map();
    for (let i = 0; i < rawBones.length; i++) {
      const b = rawBones[i];
      if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !b.id.trim()) {
        throw new ValidationError(`Bone at index ${i} must declare a non-empty string id`);
      }
      if (byIdRaw.has(b.id)) {
        throw new ValidationError(`Duplicate bone id "${b.id}" in skeleton "${this.skeletonId}"`);
      }
      byIdRaw.set(b.id, b);
    }

    // Topological sort so parents strictly precede children
    const orderedIds = [];
    const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
    const visit = (id) => {
      const st = state.get(id) || 0;
      if (st === 1) throw new ValidationError(`Cycle detected in skeleton "${this.skeletonId}" at bone "${id}"`);
      if (st === 2) return;
      state.set(id, 1);
      const b = byIdRaw.get(id);
      if (b.parent !== undefined && b.parent !== null) {
        if (!byIdRaw.has(b.parent)) {
          throw new ValidationError(`Bone "${id}" references unknown parent bone "${b.parent}"`);
        }
        visit(b.parent);
      }
      state.set(id, 2);
      orderedIds.push(id);
    };
    for (const id of byIdRaw.keys()) visit(id);

    this.bones = [];
    this.boneIndexMap = new Map();

    orderedIds.forEach((id, idx) => {
      const raw = byIdRaw.get(id);
      const parentId = raw.parent ?? null;
      const parentIndex = parentId ? this.boneIndexMap.get(parentId) : -1;
      const x = assertFiniteNum(raw.x ?? 0, `${id}.x`);
      const y = assertFiniteNum(raw.y ?? 0, `${id}.y`);
      const rotationDeg = assertFiniteNum(raw.rotationDeg ?? 0, `${id}.rotationDeg`);
      const scaleX = assertFiniteNum(raw.scaleX ?? 1, `${id}.scaleX`);
      const scaleY = assertFiniteNum(raw.scaleY ?? 1, `${id}.scaleY`);
      if (Math.abs(scaleX) < 1e-6 || Math.abs(scaleY) < 1e-6) {
        throw new ValidationError(`Bone "${id}" scaleX/scaleY cannot be zero`);
      }
      const length = raw.length !== undefined ? assertFiniteNum(raw.length, `${id}.length`) : 0;
      if (length < 0) {
        throw new ValidationError(`Bone "${id}" length (${length}) cannot be negative`);
      }

      const limits = normalizeJointLimits(raw.limits, id);
      const bone = Object.freeze({
        index: idx,
        id,
        parent: parentId,
        parentIndex,
        x,
        y,
        rotationDeg,
        scaleX,
        scaleY,
        length,
        inheritRotation: raw.inheritRotation ?? true,
        inheritScale: raw.inheritScale ?? true,
        limits
      });
      this.bones.push(bone);
      this.boneIndexMap.set(id, idx);
    });

    // Named sockets anchored cleanly to arbitrary parent bones
    this.sockets = new Map();
    const rawSockets = skeletonSpec.sockets || {};
    const socketEntries = Array.isArray(rawSockets)
      ? rawSockets.map(s => [s.id, s])
      : Object.entries(rawSockets);
    for (const [sockId, sock] of socketEntries) {
      if (!sock || typeof sock !== 'object' || !sockId) {
        throw new ValidationError(`Invalid socket definition "${sockId}"`);
      }
      const boneId = sock.boneId ?? sock.bone;
      if (!this.boneIndexMap.has(boneId)) {
        throw new ValidationError(`Socket "${sockId}" references unknown bone "${boneId}"`);
      }
      this.sockets.set(sockId, Object.freeze({
        id: sockId,
        boneId,
        boneIndex: this.boneIndexMap.get(boneId),
        x: assertFiniteNum(sock.x ?? 0, `socket.${sockId}.x`),
        y: assertFiniteNum(sock.y ?? 0, `socket.${sockId}.y`),
        rotationDeg: assertFiniteNum(sock.rotationDeg ?? 0, `socket.${sockId}.rotationDeg`),
        scaleX: assertFiniteNum(sock.scaleX ?? 1, `socket.${sockId}.scaleX`),
        scaleY: assertFiniteNum(sock.scaleY ?? 1, `socket.${sockId}.scaleY`)
      }));
    }

    // Validate & store optional IK chains
    this.ikChains = new Map();
    for (const chain of skeletonSpec.ikChains || []) {
      const normalizedChain = this._validateIkChain(chain);
      this.ikChains.set(normalizedChain.id, normalizedChain);
    }

    // Precompute deterministic bind pose world & inverse bind pose matrices
    this._bindState = this.allocatePoseState();
    this.evaluatePose({}, this._bindState, { applyConstraints: false, applyIk: false });
    this.bindWorldMatrices = this._bindState.worldMatrices.map(m => Object.freeze([...m]));
    this.bindInverseMatrices = this.bindWorldMatrices.map(m => Object.freeze(invertMat2D(m)));
  }

  _validateIkChain(chain) {
    if (!chain || typeof chain !== 'object') {
      throw new ValidationError('IK chain entry must be an object');
    }
    const id = typeof chain.id === 'string' && chain.id.trim() ? chain.id.trim() : null;
    if (!id) throw new ValidationError('IK chain requires non-empty id');
    if (this.ikChains.has(id)) throw new ValidationError(`Duplicate IK chain id "${id}"`);

    const type = chain.type || 'two_bone';
    if (type !== 'two_bone') {
      throw new ValidationError(`Unsupported IK chain type "${type}" on "${id}"`);
    }
    const upperIdx = this.boneIndexMap.get(chain.upperBone);
    const lowerIdx = this.boneIndexMap.get(chain.lowerBone);
    if (upperIdx === undefined || lowerIdx === undefined) {
      throw new ValidationError(`IK chain "${id}" references missing upperBone "${chain.upperBone}" or lowerBone "${chain.lowerBone}"`);
    }
    const upperBone = this.bones[upperIdx];
    const lowerBone = this.bones[lowerIdx];
    if (lowerBone.parentIndex !== upperIdx) {
      throw new ValidationError(`IK chain "${id}": lowerBone "${chain.lowerBone}" must be a direct child of upperBone "${chain.upperBone}"`);
    }
    let effectorIdx = -1;
    if (chain.effectorBone) {
      effectorIdx = this.boneIndexMap.get(chain.effectorBone);
      if (effectorIdx === undefined) {
        throw new ValidationError(`IK chain "${id}" references missing effectorBone "${chain.effectorBone}"`);
      }
      if (this.bones[effectorIdx].parentIndex !== lowerIdx) {
        throw new ValidationError(`IK chain "${id}": effectorBone "${chain.effectorBone}" must be a direct child of lowerBone "${chain.lowerBone}"`);
      }
    }
    const upperLen = chain.upperLength !== undefined
      ? assertFiniteNum(chain.upperLength, `${id}.upperLength`)
      : (upperBone.length > 0 ? upperBone.length : Math.hypot(lowerBone.x, lowerBone.y));
    const lowerLen = chain.lowerLength !== undefined
      ? assertFiniteNum(chain.lowerLength, `${id}.lowerLength`)
      : (lowerBone.length > 0 ? lowerBone.length : (effectorIdx >= 0 ? Math.hypot(this.bones[effectorIdx].x, this.bones[effectorIdx].y) : 0));

    if (upperLen <= 0 || lowerLen <= 0) {
      throw new ValidationError(`IK chain "${id}" requires positive upperLen (${upperLen}) and lowerLen (${lowerLen})`);
    }

    const bendDirection = chain.bendDirection ?? 1;
    if (bendDirection !== 1 && bendDirection !== -1) {
      throw new ValidationError(`IK chain "${id}" bendDirection must be 1 or -1`);
    }

    return Object.freeze({
      id,
      type,
      upperBone: chain.upperBone,
      lowerBone: chain.lowerBone,
      effectorBone: chain.effectorBone ?? null,
      upperIndex: upperIdx,
      lowerIndex: lowerIdx,
      effectorIndex: effectorIdx,
      upperLength: upperLen,
      lowerLength: lowerLen,
      bendDirection,
      lockEffectorRotation: Boolean(chain.lockEffectorRotation),
      targetBone: chain.targetBone ?? null
    });
  }

  allocatePoseState() {
    const n = this.bones.length;
    return {
      localParams: Array.from({ length: n }, (_, i) => ({
        x: this.bones[i].x,
        y: this.bones[i].y,
        rotationDeg: this.bones[i].rotationDeg,
        scaleX: this.bones[i].scaleX,
        scaleY: this.bones[i].scaleY
      })),
      localMatrices: Array.from({ length: n }, () => [1, 0, 0, 1, 0, 0]),
      worldMatrices: Array.from({ length: n }, () => [1, 0, 0, 1, 0, 0]),
      skinMatrices: Array.from({ length: n }, () => [1, 0, 0, 1, 0, 0]),
      ikResults: new Map(),
      socketMatrices: new Map()
    };
  }

  getBone(boneId) {
    const idx = this.boneIndexMap.get(boneId);
    if (idx === undefined) throw new ValidationError(`Unknown bone "${boneId}"`);
    return this.bones[idx];
  }

  getBindWorldMatrix(boneId) {
    const idx = this.boneIndexMap.get(boneId);
    if (idx === undefined) throw new ValidationError(`Unknown bone "${boneId}"`);
    return this.bindWorldMatrices[idx];
  }

  getBindInverseMatrix(boneId) {
    const idx = this.boneIndexMap.get(boneId);
    if (idx === undefined) throw new ValidationError(`Unknown bone "${boneId}"`);
    return this.bindInverseMatrices[idx];
  }

  _clampBoneParams(bone, params) {
    const lim = bone.limits;
    if (!lim) return;
    if (lim.minDeg !== undefined && lim.maxDeg !== undefined) {
      params.rotationDeg = Math.max(lim.minDeg, Math.min(lim.maxDeg, params.rotationDeg));
    }
    if (lim.minScaleX !== undefined) params.scaleX = Math.max(lim.minScaleX, params.scaleX);
    if (lim.maxScaleX !== undefined) params.scaleX = Math.min(lim.maxScaleX, params.scaleX);
    if (lim.minScaleY !== undefined) params.scaleY = Math.max(lim.minScaleY, params.scaleY);
    if (lim.maxScaleY !== undefined) params.scaleY = Math.min(lim.maxScaleY, params.scaleY);
    if (lim.minX !== undefined) params.x = Math.max(lim.minX, params.x);
    if (lim.maxX !== undefined) params.x = Math.min(lim.maxX, params.x);
    if (lim.minY !== undefined) params.y = Math.max(lim.minY, params.y);
    if (lim.maxY !== undefined) params.y = Math.min(lim.maxY, params.y);
  }

  _updateWorldMatricesFrom(startIndex, state, endIndex = this.bones.length - 1) {
    for (let i = startIndex; i <= endIndex; i++) {
      const bone = this.bones[i];
      const lp = state.localParams[i];
      const rad = (lp.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const lm = state.localMatrices[i];
      lm[0] = cos * lp.scaleX;
      lm[1] = sin * lp.scaleX;
      lm[2] = -sin * lp.scaleY;
      lm[3] = cos * lp.scaleY;
      lm[4] = lp.x;
      lm[5] = lp.y;

      const wm = state.worldMatrices[i];
      if (bone.parentIndex < 0) {
        wm[0] = lm[0]; wm[1] = lm[1]; wm[2] = lm[2];
        wm[3] = lm[3]; wm[4] = lm[4]; wm[5] = lm[5];
      } else {
        const pm = state.worldMatrices[bone.parentIndex];
        if (bone.inheritRotation && bone.inheritScale) {
          multiplyMat2D(pm, lm, wm);
        } else {
          const pDec = decomposeMat2D(pm);
          const pPos = transformPoint2D(pm, lp.x, lp.y);
          const effRot = (bone.inheritRotation ? pDec.rotationDeg : 0) + lp.rotationDeg;
          const effSx = (bone.inheritScale ? pDec.scaleX : 1) * lp.scaleX;
          const effSy = (bone.inheritScale ? pDec.scaleY : 1) * lp.scaleY;
          const tmp = createMat2D(pPos.x, pPos.y, effRot, effSx, effSy);
          for (let k = 0; k < 6; k++) wm[k] = tmp[k];
        }
      }
    }
  }

  /**
   * Solve an analytical 2-bone IK chain in 2D with pole/bend direction control and optional joint limits.
   * Uses the law of cosines around the chain's local axis directions so it works for arbitrary bone orientations.
   */
  _solveChain(chain, targetSpec, state, applyConstraints) {
    if (!targetSpec || targetSpec.mix === 0) return;
    const mix = targetSpec.mix === undefined ? 1 : Math.max(0, Math.min(1, targetSpec.mix));
    const upperBone = this.bones[chain.upperIndex];
    const lowerBone = this.bones[chain.lowerIndex];

    const uWorld = state.worldMatrices[chain.upperIndex];
    const rootOrigin = { x: uWorld[4], y: uWorld[5] };

    const tx = assertFiniteNum(targetSpec.x, `ikTargets.${chain.id}.x`);
    const ty = assertFiniteNum(targetSpec.y, `ikTargets.${chain.id}.y`);

    const bendSign = (targetSpec.bendDirection === 1 || targetSpec.bendDirection === -1)
      ? targetSpec.bendDirection
      : chain.bendDirection;

    const L1 = chain.upperLength;
    const L2 = chain.lowerLength;
    const dx = tx - rootOrigin.x;
    const dy = ty - rootOrigin.y;
    const rawDist = Math.hypot(dx, dy);
    const minDist = Math.max(1e-4, Math.abs(L1 - L2) + 1e-3);
    const maxDist = Math.max(minDist, L1 + L2 - 1e-3);
    const clampedDist = Math.max(minDist, Math.min(maxDist, rawDist));

    const targetWorldAngle = Math.atan2(dy, dx);
    const cosAlpha = Math.max(-1, Math.min(1, (L1 * L1 + clampedDist * clampedDist - L2 * L2) / (2 * L1 * clampedDist)));
    const cosBeta = Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - clampedDist * clampedDist) / (2 * L1 * L2)));
    const alpha = Math.acos(cosAlpha);
    const interior = Math.acos(cosBeta);

    // Measure rest angle of child bone along upper bone's local vector so arbitrary rigs (vertical Y-down legs vs horizontal arms) align!
    const upperAxisRad = Math.atan2(lowerBone.y, lowerBone.x);
    let effLocalAngle = 0;
    if (chain.effectorIndex >= 0) {
      const eff = this.bones[chain.effectorIndex];
      effLocalAngle = Math.atan2(eff.y, eff.x);
    } else {
      effLocalAngle = upperAxisRad;
    }

    const desiredUpperWorldAxisRad = targetWorldAngle - bendSign * alpha;
    const desiredLowerWorldAxisRad = desiredUpperWorldAxisRad + bendSign * (Math.PI - interior);

    // Parent world rotation for upperBone
    const pRotDeg = upperBone.parentIndex >= 0 && upperBone.inheritRotation
      ? decomposeMat2D(state.worldMatrices[upperBone.parentIndex]).rotationDeg
      : 0;

    const solvedUpperLocalDeg = normalizeAngleDeg(((desiredUpperWorldAxisRad - upperAxisRad) * 180) / Math.PI - pRotDeg);
    const solvedLowerLocalDeg = normalizeAngleDeg((((desiredLowerWorldAxisRad - effLocalAngle) - (desiredUpperWorldAxisRad - upperAxisRad)) * 180) / Math.PI);

    const uParams = state.localParams[chain.upperIndex];
    const lParams = state.localParams[chain.lowerIndex];

    const fkU = uParams.rotationDeg;
    const fkL = lParams.rotationDeg;
    const deltaU = normalizeAngleDeg(solvedUpperLocalDeg - fkU);
    const deltaL = normalizeAngleDeg(solvedLowerLocalDeg - fkL);

    uParams.rotationDeg = normalizeAngleDeg(fkU + deltaU * mix);
    lParams.rotationDeg = normalizeAngleDeg(fkL + deltaL * mix);

    if (applyConstraints) {
      this._clampBoneParams(upperBone, uParams);
      this._clampBoneParams(lowerBone, lParams);
    }

    // Optional effector orientation lock (e.g., flat foot locked parallel to groundPlaneY)
    if (chain.effectorIndex >= 0 && (targetSpec.effectorWorldDeg !== undefined || chain.lockEffectorRotation)) {
      this._updateWorldMatricesFrom(chain.upperIndex, state, chain.lowerIndex);
      const effBone = this.bones[chain.effectorIndex];
      const lowerWorldRot = decomposeMat2D(state.worldMatrices[chain.lowerIndex]).rotationDeg;
      const desiredEffWorldDeg = targetSpec.effectorWorldDeg ?? effBone.rotationDeg;
      const eParams = state.localParams[chain.effectorIndex];
      eParams.rotationDeg = normalizeAngleDeg(desiredEffWorldDeg - lowerWorldRot);
      if (applyConstraints) this._clampBoneParams(effBone, eParams);
    }

    // Repropagate chain & downstream descendants
    this._updateWorldMatricesFrom(chain.upperIndex, state);

    const effPos = chain.effectorIndex >= 0
      ? { x: state.worldMatrices[chain.effectorIndex][4], y: state.worldMatrices[chain.effectorIndex][5] }
      : transformPoint2D(state.worldMatrices[chain.lowerIndex], L2 * Math.cos(effLocalAngle), L2 * Math.sin(effLocalAngle));

    state.ikResults.set(chain.id, {
      chainId: chain.id,
      target: { x: tx, y: ty },
      achievedEnd: effPos,
      errorPx: Number(Math.hypot(effPos.x - tx, effPos.y - ty).toFixed(4)),
      clamped: rawDist > maxDist || rawDist < minDist,
      bendDirection: bendSign,
      mix
    });
  }

  /**
   * Deterministically evaluate the full skeletal pose for a given override map & IK targets.
   * Reuses optional `outState` to guarantee zero heap churn during animation loops.
   */
  evaluatePose(poseSpec = {}, outState = null, { applyConstraints = true, applyIk = true } = {}) {
    const state = outState || this.allocatePoseState();
    state.ikResults.clear();

    const boneOverrides = poseSpec.bones || poseSpec.boneOverrides || {};
    const ikTargets = poseSpec.ikTargets || {};

    for (let i = 0; i < this.bones.length; i++) {
      const bone = this.bones[i];
      const ov = boneOverrides[bone.id];
      const lp = state.localParams[i];
      lp.x = bone.x + (ov?.dx ?? 0);
      lp.y = bone.y + (ov?.dy ?? 0);
      if (ov?.x !== undefined) lp.x = assertFiniteNum(ov.x, `${bone.id}.x`);
      if (ov?.y !== undefined) lp.y = assertFiniteNum(ov.y, `${bone.id}.y`);

      lp.rotationDeg = ov?.rotationDeg !== undefined
        ? assertFiniteNum(ov.rotationDeg, `${bone.id}.rotationDeg`)
        : bone.rotationDeg + assertFiniteNum(ov?.dRotationDeg ?? 0, `${bone.id}.dRotationDeg`);

      lp.scaleX = ov?.scaleX !== undefined ? assertFiniteNum(ov.scaleX, `${bone.id}.scaleX`) : bone.scaleX;
      lp.scaleY = ov?.scaleY !== undefined ? assertFiniteNum(ov.scaleY, `${bone.id}.scaleY`) : bone.scaleY;

      if (applyConstraints) {
        this._clampBoneParams(bone, lp);
      }
    }

    // Pass 1: FK propagation
    this._updateWorldMatricesFrom(0, state);

    // Pass 2: Analytical 2-bone IK chains in declaration order
    if (applyIk) {
      for (const chain of this.ikChains.values()) {
        const tgt = ikTargets[chain.id];
        if (tgt) {
          this._solveChain(chain, tgt, state, applyConstraints);
        }
      }
    }

    // Pass 3: Skinning delta matrices (M_world * inv(M_bind)) for deformer consumption
    if (this.bindInverseMatrices) {
      for (let i = 0; i < this.bones.length; i++) {
        multiplyMat2D(state.worldMatrices[i], this.bindInverseMatrices[i], state.skinMatrices[i]);
      }
    }

    // Pass 4: Evaluate world transforms of named sockets
    for (const sock of this.sockets.values()) {
      const sm = createMat2D(sock.x, sock.y, sock.rotationDeg, sock.scaleX, sock.scaleY);
      const wm = state.socketMatrices.get(sock.id) || [1, 0, 0, 1, 0, 0];
      multiplyMat2D(state.worldMatrices[sock.boneIndex], sm, wm);
      state.socketMatrices.set(sock.id, wm);
    }

    return state;
  }

  /**
   * Convert a local point on a bone into world space using the current evaluated pose.
   */
  boneLocalToWorld(boneId, localX, localY, poseState) {
    const idx = this.boneIndexMap.get(boneId);
    if (idx === undefined) throw new ValidationError(`Unknown bone "${boneId}"`);
    return transformPoint2D(poseState.worldMatrices[idx], localX, localY);
  }

  /**
   * Convert a world-space point into a bone's local coordinate system.
   */
  worldToBoneLocal(boneId, worldX, worldY, poseState) {
    const idx = this.boneIndexMap.get(boneId);
    if (idx === undefined) throw new ValidationError(`Unknown bone "${boneId}"`);
    const inv = invertMat2D(poseState.worldMatrices[idx]);
    return transformPoint2D(inv, worldX, worldY);
  }

  getSocketWorldTransform(socketId, poseState) {
    const m = poseState.socketMatrices.get(socketId);
    if (!m) throw new ValidationError(`Unknown socket "${socketId}"`);
    return { matrix: m, ...decomposeMat2D(m) };
  }
}

export function compileSkeleton2D(spec) {
  return spec instanceof Skeleton2D ? spec : new Skeleton2D(spec);
}
