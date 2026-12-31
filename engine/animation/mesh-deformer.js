import { ValidationError } from '../core/errors.js';
import { Skeleton2D } from '../rigging/skeleton-2d.js';

function assertFinite(v, label) {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new ValidationError(`${label} must be finite, got ${v}`);
  }
  return v;
}

function triangleArea2(x0, y0, x1, y1, x2, y2) {
  return (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
}

/**
 * Compile and validate a 2D triangulated deformable mesh bound to a Skeleton2D.
 * Enforces:
 * - Finite 2D vertex positions & UVs
 * - Non-degenerate triangles with valid vertex indices
 * - Strict bone weight normalization (each vertex total weight > 0, normalized to 1.0)
 * - Zero dynamic allocations inside deform() by preallocating scratch buffers
 */
export class DeformableMesh2D {
  constructor(meshSpec, skeleton) {
    if (!meshSpec || typeof meshSpec !== 'object') {
      throw new ValidationError('DeformableMesh2D requires a valid mesh specification object');
    }
    if (!(skeleton instanceof Skeleton2D)) {
      throw new ValidationError('DeformableMesh2D requires a compiled Skeleton2D instance');
    }
    this.meshId = typeof meshSpec.meshId === 'string' && meshSpec.meshId.trim()
      ? meshSpec.meshId.trim()
      : 'MESH_DEFAULT';
    this.skeleton = skeleton;
    this.slotId = meshSpec.slotId ?? this.meshId;
    this.assetId = meshSpec.assetId ?? null;
    this.src = meshSpec.src ?? meshSpec.filePath ?? null;
    this.zIndex = assertFinite(meshSpec.zIndex ?? 0, `${this.meshId}.zIndex`);
    this.deformMode = meshSpec.deformMode || 'lbs'; // 'lbs' | 'dqs' | 'rigid'
    if (!['lbs', 'dqs', 'rigid'].includes(this.deformMode)) {
      throw new ValidationError(`Unsupported deformMode "${this.deformMode}" on mesh "${this.meshId}"`);
    }

    const rawVerts = meshSpec.vertices;
    if (!Array.isArray(rawVerts) || rawVerts.length < 3) {
      throw new ValidationError(`Mesh "${this.meshId}" requires at least 3 vertices`);
    }
    this.vertexCount = rawVerts.length;
    this.restPositions = new Float32Array(this.vertexCount * 2);
    this.uvs = new Float32Array(this.vertexCount * 2);

    const rawUvs = meshSpec.uvs;
    if (!Array.isArray(rawUvs) || rawUvs.length !== this.vertexCount) {
      throw new ValidationError(`Mesh "${this.meshId}" uvs length must match vertices length (${this.vertexCount})`);
    }
    const uvScaleX = meshSpec.uvScaleX ?? 1;
    const uvScaleY = meshSpec.uvScaleY ?? 1;

    for (let i = 0; i < this.vertexCount; i++) {
      const v = rawVerts[i];
      const vx = Array.isArray(v) ? v[0] : v?.x;
      const vy = Array.isArray(v) ? v[1] : v?.y;
      this.restPositions[i * 2] = assertFinite(vx, `${this.meshId}.vertices[${i}].x`);
      this.restPositions[i * 2 + 1] = assertFinite(vy, `${this.meshId}.vertices[${i}].y`);

      const uv = rawUvs[i];
      const u = Array.isArray(uv) ? uv[0] : uv?.u ?? uv?.x;
      const w = Array.isArray(uv) ? uv[1] : uv?.v ?? uv?.y;
      const nu = assertFinite(u, `${this.meshId}.uvs[${i}].u`) / uvScaleX;
      const nv = assertFinite(w, `${this.meshId}.uvs[${i}].v`) / uvScaleY;
      if (nu < -0.05 || nu > 1.05 || nv < -0.05 || nv > 1.05) {
        throw new ValidationError(`Mesh "${this.meshId}" vertex ${i} UV (${nu}, ${nv}) out of normalized [0..1] range`);
      }
      this.uvs[i * 2] = nu;
      this.uvs[i * 2 + 1] = nv;
    }

    // Validate triangles (non-empty, bounds, non-degenerate area)
    const rawTris = meshSpec.triangles;
    if (!Array.isArray(rawTris) || rawTris.length === 0) {
      throw new ValidationError(`Mesh "${this.meshId}" requires non-empty triangles array`);
    }
    const flatTris = [];
    if (typeof rawTris[0] === 'number') {
      if (rawTris.length % 3 !== 0) {
        throw new ValidationError(`Mesh "${this.meshId}" flat triangles length must be divisible by 3`);
      }
      for (let i = 0; i < rawTris.length; i += 3) {
        flatTris.push([rawTris[i], rawTris[i + 1], rawTris[i + 2]]);
      }
    } else {
      for (const t of rawTris) {
        if (!Array.isArray(t) || t.length !== 3) {
          throw new ValidationError(`Mesh "${this.meshId}" each triangle must be [i0, i1, i2]`);
        }
        flatTris.push(t);
      }
    }

    this.triangleCount = flatTris.length;
    this.triangles = new Uint32Array(this.triangleCount * 3);
    for (let t = 0; t < this.triangleCount; t++) {
      const [i0, i1, i2] = flatTris[t];
      for (const idx of [i0, i1, i2]) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.vertexCount) {
          throw new ValidationError(`Mesh "${this.meshId}" triangle ${t} index ${idx} out of range [0..${this.vertexCount - 1}]`);
        }
      }
      if (i0 === i1 || i1 === i2 || i0 === i2) {
        throw new ValidationError(`Mesh "${this.meshId}" triangle ${t} has duplicate vertex indices`);
      }
      const area2 = Math.abs(triangleArea2(
        this.restPositions[i0 * 2], this.restPositions[i0 * 2 + 1],
        this.restPositions[i1 * 2], this.restPositions[i1 * 2 + 1],
        this.restPositions[i2 * 2], this.restPositions[i2 * 2 + 1]
      ));
      if (area2 < 1e-4) {
        throw new ValidationError(`Mesh "${this.meshId}" triangle ${t} [${i0},${i1},${i2}] is degenerate (area=${area2 * 0.5})`);
      }
      this.triangles[t * 3] = i0;
      this.triangles[t * 3 + 1] = i1;
      this.triangles[t * 3 + 2] = i2;
    }

    // Validate & normalize vertex weights (up to 4 influences per vertex packed cleanly)
    const rawWeights = meshSpec.weights;
    if (!Array.isArray(rawWeights) || rawWeights.length !== this.vertexCount) {
      throw new ValidationError(`Mesh "${this.meshId}" weights length must match vertices length (${this.vertexCount})`);
    }
    this.maxInfluences = 4;
    this.boneIndices = new Int32Array(this.vertexCount * this.maxInfluences).fill(-1);
    this.boneWeights = new Float32Array(this.vertexCount * this.maxInfluences);

    for (let v = 0; v < this.vertexCount; v++) {
      const row = rawWeights[v];
      let pairs = [];
      if (Array.isArray(row)) {
        pairs = row.map(entry => ({
          boneIndex: entry.boneIndex !== undefined
            ? entry.boneIndex
            : skeleton.boneIndexMap.get(entry.boneId ?? entry.bone),
          boneId: entry.boneId ?? entry.bone,
          weight: entry.weight
        }));
      } else if (row && typeof row === 'object') {
        pairs = Object.entries(row).map(([boneId, weight]) => ({
          boneIndex: skeleton.boneIndexMap.get(boneId),
          boneId,
          weight
        }));
      } else {
        throw new ValidationError(`Mesh "${this.meshId}" invalid weight entry at vertex ${v}`);
      }

      if (pairs.length === 0) {
        throw new ValidationError(`Mesh "${this.meshId}" vertex ${v} has zero bone influences`);
      }

      let sum = 0;
      const validPairs = [];
      for (const p of pairs) {
        if (p.boneIndex === undefined || !Number.isInteger(p.boneIndex) || p.boneIndex < 0 || p.boneIndex >= skeleton.bones.length) {
          throw new ValidationError(`Mesh "${this.meshId}" vertex ${v} references unknown bone "${p.boneId ?? p.boneIndex}"`);
        }
        const w = assertFinite(p.weight, `${this.meshId}.weights[${v}]`);
        if (w < 0) {
          throw new ValidationError(`Mesh "${this.meshId}" vertex ${v} has negative weight ${w}`);
        }
        if (w > 0) {
          sum += w;
          validPairs.push({ boneIndex: p.boneIndex, weight: w });
        }
      }

      if (sum <= 1e-6 || validPairs.length === 0) {
        throw new ValidationError(`Mesh "${this.meshId}" vertex ${v} weights sum to zero`);
      }

      // Keep top 4 weights sorted descending and renormalize strictly to sum == 1.0
      validPairs.sort((a, b) => b.weight - a.weight);
      const top = validPairs.slice(0, this.maxInfluences);
      const topSum = top.reduce((acc, it) => acc + it.weight, 0);
      for (let k = 0; k < top.length; k++) {
        this.boneIndices[v * this.maxInfluences + k] = top[k].boneIndex;
        this.boneWeights[v * this.maxInfluences + k] = top[k].weight / topSum;
      }
    }

    // Optional Pose-Space Corrective Deltas (preserve elbow/knee volume on extreme flexion)
    this.correctives = [];
    for (let ci = 0; ci < (meshSpec.correctives || []).length; ci++) {
      const c = meshSpec.correctives[ci];
      const boneIdx = skeleton.boneIndexMap.get(c.boneId);
      if (boneIdx === undefined) {
        throw new ValidationError(`Corrective ${ci} in "${this.meshId}" references unknown bone "${c.boneId}"`);
      }
      const startDeg = assertFinite(c.startDeg ?? 15, `correctives[${ci}].startDeg`);
      const peakDeg = assertFinite(c.peakDeg ?? 90, `correctives[${ci}].peakDeg`);
      if (Math.abs(peakDeg - startDeg) < 1e-4) {
        throw new ValidationError(`Corrective ${ci} peakDeg (${peakDeg}) cannot equal startDeg (${startDeg})`);
      }
      const deltas = [];
      for (const d of c.deltas || []) {
        if (!Number.isInteger(d.vertexIndex) || d.vertexIndex < 0 || d.vertexIndex >= this.vertexCount) {
          throw new ValidationError(`Corrective ${ci} invalid vertexIndex ${d.vertexIndex}`);
        }
        deltas.push({
          vertexIndex: d.vertexIndex,
          dx: assertFinite(d.dx, `correctives[${ci}].dx`),
          dy: assertFinite(d.dy, `correctives[${ci}].dy`)
        });
      }
      this.correctives.push(Object.freeze({
        id: c.id || `corr_${ci}`,
        boneIndex: boneIdx,
        boneId: c.boneId,
        startDeg,
        peakDeg,
        deltas: Object.freeze(deltas)
      }));
    }

    // Reusable pre-allocated scratch buffers
    this._scratchRestWithCorrectives = new Float32Array(this.vertexCount * 2);
  }

  allocateOutputBuffer() {
    return new Float32Array(this.vertexCount * 2);
  }

  computeRestArea() {
    return computeMeshSignedArea(this.restPositions, this.triangles, this.triangleCount);
  }

  /**
   * Apply pose-space corrective offsets in rest space before skinning, returning buffer to skin.
   */
  _prepareSourcePositions(poseState) {
    if (this.correctives.length === 0) {
      return this.restPositions;
    }
    const buf = this._scratchRestWithCorrectives;
    buf.set(this.restPositions);
    for (const corr of this.correctives) {
      const bindRot = this.skeleton.bones[corr.boneIndex].rotationDeg;
      const curRot = poseState.localParams[corr.boneIndex].rotationDeg;
      let deltaRot = curRot - bindRot;
      while (deltaRot > 180) deltaRot -= 360;
      while (deltaRot < -180) deltaRot += 360;
      const t = (deltaRot - corr.startDeg) / (corr.peakDeg - corr.startDeg);
      const w = Math.max(0, Math.min(1, t));
      if (w <= 0) continue;
      for (const d of corr.deltas) {
        buf[d.vertexIndex * 2] += d.dx * w;
        buf[d.vertexIndex * 2 + 1] += d.dy * w;
      }
    }
    return buf;
  }
}

export function compileDeformableMesh2D(meshSpec, skeleton) {
  return meshSpec instanceof DeformableMesh2D ? meshSpec : new DeformableMesh2D(meshSpec, skeleton);
}

/**
 * Signed (positive for standard CW/CCW depending on winding) total triangle mesh area for volume/collapse QA.
 */
export function computeMeshSignedArea(positions, triangles, triangleCount = Math.floor(triangles.length / 3)) {
  let areaSum = 0;
  for (let t = 0; t < triangleCount; t++) {
    const i0 = triangles[t * 3];
    const i1 = triangles[t * 3 + 1];
    const i2 = triangles[t * 3 + 2];
    areaSum += 0.5 * triangleArea2(
      positions[i0 * 2], positions[i0 * 2 + 1],
      positions[i1 * 2], positions[i1 * 2 + 1],
      positions[i2 * 2], positions[i2 * 2 + 1]
    );
  }
  return areaSum;
}

export function computeMeshBoundingBox(positions) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < positions.length; i += 2) {
    const x = positions[i], y = positions[i + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * Zero-allocation deterministic CPU Linear Blend Skinning (LBS).
 * Computes: v'_i = sum_k w_{ik} * (M_skin[b_{ik}] * v_rest_i)
 */
export function deformMeshLBS(mesh, poseState, outPositions = null) {
  const out = outPositions || mesh.allocateOutputBuffer();
  const src = mesh._prepareSourcePositions(poseState);
  const skinMats = poseState.skinMatrices;
  const nVerts = mesh.vertexCount;
  const maxInf = mesh.maxInfluences;
  const indices = mesh.boneIndices;
  const weights = mesh.boneWeights;

  for (let v = 0; v < nVerts; v++) {
    const rx = src[v * 2];
    const ry = src[v * 2 + 1];
    let ox = 0;
    let oy = 0;
    const base = v * maxInf;
    for (let k = 0; k < maxInf; k++) {
      const bIdx = indices[base + k];
      if (bIdx < 0) break;
      const w = weights[base + k];
      const m = skinMats[bIdx];
      ox += w * (m[0] * rx + m[2] * ry + m[4]);
      oy += w * (m[1] * rx + m[3] * ry + m[5]);
    }
    out[v * 2] = ox;
    out[v * 2 + 1] = oy;
  }
  return out;
}

/**
 * Zero-allocation 2D Dual Quaternion / Unit-Rotor Blend Skinning (DQS).
 * Converts each rigid-similarity skin matrix M_skin into a 2D dual quaternion (q_real = cos(t/2)+i*sin(t/2), q_dual)
 * or rigid rotor+translation, aligns hemispheres cleanly (dot >= 0), normalizes, and transforms v_rest,
 * avoiding pinching / volume collapse under sharp 90°-160° bends or twists.
 */
export function deformMeshDQS(mesh, poseState, outPositions = null) {
  const out = outPositions || mesh.allocateOutputBuffer();
  const src = mesh._prepareSourcePositions(poseState);
  const skinMats = poseState.skinMatrices;
  const nVerts = mesh.vertexCount;
  const maxInf = mesh.maxInfluences;
  const indices = mesh.boneIndices;
  const weights = mesh.boneWeights;

  for (let v = 0; v < nVerts; v++) {
    const rx = src[v * 2];
    const ry = src[v * 2 + 1];
    const base = v * maxInf;

    // Accumulate weighted rigid spinor (cos(theta/2), sin(theta/2)) + residual vector per vertex
    let qr0 = 0, qr1 = 0; // 2D unit rotor half-angle (cos(a/2), sin(a/2))
    let qd0 = 0, qd1 = 0; // Weighted translation encoded as (tx, ty) blended smoothly in dual form
    let sxSum = 0;
    let sySum = 0;
    let refC = 0, refS = 0, hasRef = false;

    for (let k = 0; k < maxInf; k++) {
      const bIdx = indices[base + k];
      if (bIdx < 0) break;
      const w = weights[base + k];
      const m = skinMats[bIdx];

      const sx = Math.hypot(m[0], m[1]);
      const sy = Math.hypot(m[2], m[3]);
      const theta = Math.atan2(m[1], m[0]);
      const cHalf = Math.cos(theta * 0.5);
      const sHalf = Math.sin(theta * 0.5);

      let sign = 1;
      if (!hasRef) {
        refC = cHalf; refS = sHalf; hasRef = true;
      } else if (refC * cHalf + refS * sHalf < 0) {
        sign = -1;
      }

      const sw = w * sign;
      const qc = cHalf * sign;
      const qs = sHalf * sign;
      qr0 += w * qc;
      qr1 += w * qs;

      // Exact 3D XY-plane dual quaternion (rotation around Z axis k):
      // q_r = c + s*k ; q_d = 0.5 * (tx*i + ty*j) * q_r lies strictly in {i, j}:
      //   d_i = 0.5 * (tx * q_c + ty * q_s),  d_j = 0.5 * (ty * q_c - tx * q_s)
      const tx = m[4], ty = m[5];
      qd0 += w * 0.5 * (tx * qc + ty * qs);
      qd1 += w * 0.5 * (ty * qc - tx * qs);
      sxSum += w * sx;
      sySum += w * sy;
    }

    const rNorm = Math.hypot(qr0, qr1) || 1;
    const u0 = qr0 / rNorm;
    const u1 = qr1 / rNorm;
    const d0 = qd0 / rNorm;
    const d1 = qd1 / rNorm;

    // Recover exact rigid rotation and translation: T = 2 * U_d * conj(U_r)
    const cosT = u0 * u0 - u1 * u1;
    const sinT = 2 * u0 * u1;
    const outTx = 2 * (d0 * u0 - d1 * u1);
    const outTy = 2 * (d1 * u0 + d0 * u1);

    const px = rx * sxSum;
    const py = ry * sySum;
    out[v * 2] = cosT * px - sinT * py + outTx;
    out[v * 2 + 1] = sinT * px + cosT * py + outTy;
  }
  return out;
}

export function deformMesh(mesh, poseState, outPositions = null) {
  if (mesh.deformMode === 'dqs') {
    return deformMeshDQS(mesh, poseState, outPositions);
  }
  if (mesh.deformMode === 'rigid') {
    const out = outPositions || mesh.allocateOutputBuffer();
    const bIdx = mesh.boneIndices[0];
    const m = poseState.skinMatrices[bIdx];
    const src = mesh.restPositions;
    for (let v = 0; v < mesh.vertexCount; v++) {
      const rx = src[v * 2], ry = src[v * 2 + 1];
      out[v * 2] = m[0] * rx + m[2] * ry + m[4];
      out[v * 2 + 1] = m[1] * rx + m[3] * ry + m[5];
    }
    return out;
  }
  return deformMeshLBS(mesh, poseState, outPositions);
}

/**
 * Helper to generate a clean segmented quad-strip mesh (triangulated cleanly along alternating diagonals)
 * bound smoothly across an ordered bone chain (e.g., upper_arm -> lower_arm, or spine -> chest, or thigh -> calf).
 */
export function buildChainStripMesh({
  meshId,
  slotId,
  assetId = null,
  src = null,
  zIndex = 0,
  deformMode = 'lbs',
  originX = 0,
  originY = 0,
  width,
  height,
  cols = 2,
  rows = 12,
  boneChain = [], // [{ boneId, centerYFrac, falloffFrac }]
  correctives = []
}) {
  if (!Array.isArray(boneChain) || boneChain.length === 0) {
    throw new ValidationError('buildChainStripMesh requires at least one bone entry in boneChain');
  }
  const vertices = [];
  const uvs = [];
  const weights = [];
  const triangles = [];

  for (let r = 0; r <= rows; r++) {
    const vFrac = r / rows;
    const vy = originY + (vFrac - 0.5) * height;
    for (let c = 0; c <= cols; c++) {
      const uFrac = c / cols;
      const vx = originX + (uFrac - 0.5) * width;
      vertices.push([vx, vy]);
      uvs.push([uFrac, vFrac]);

      // Smooth Gaussian/raised-cosine influence blend along axis vFrac across boneChain
      const rawW = {};
      let sum = 0;
      for (const b of boneChain) {
        const sigma = Math.max(0.05, b.sigma ?? 0.22);
        const dist = (vFrac - b.centerFrac) / sigma;
        const w = Math.exp(-0.5 * dist * dist);
        rawW[b.boneId] = (rawW[b.boneId] || 0) + w;
        sum += w;
      }
      if (sum < 1e-6) {
        rawW[boneChain[0].boneId] = 1;
      }
      weights.push(rawW);
    }
  }

  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i00 = r * stride + c;
      const i10 = i00 + 1;
      const i01 = i00 + stride;
      const i11 = i01 + 1;
      if ((r + c) % 2 === 0) {
        triangles.push([i00, i10, i11], [i00, i11, i01]);
      } else {
        triangles.push([i00, i10, i01], [i10, i11, i01]);
      }
    }
  }

  return {
    meshId,
    slotId: slotId || meshId,
    assetId,
    src,
    zIndex,
    deformMode,
    vertices,
    uvs,
    triangles,
    weights,
    correctives
  };
}

/**
 * Rasterize a deformed textured mesh cleanly onto a pure CPU RGBA framebuffer.
 * Uses strict pixel ownership per mesh pass so adjacent triangles never double-blend over semi-transparent pixels!
 */
export function rasterizeDeformedMeshRgba(mesh, positions, srcRgba, dstRgba, dstW, dstH, { offsetX = 0, offsetY = 0, opacity = 1 } = {}) {
  const sw = srcRgba.width;
  const sh = srcRgba.height;
  const sBuf = srcRgba.rgba;
  const uvs = mesh.uvs;
  const tris = mesh.triangles;
  const visited = new Uint8Array(dstW * dstH);

  for (let t = 0; t < mesh.triangleCount; t++) {
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];

    const x0 = positions[i0 * 2] + offsetX, y0 = positions[i0 * 2 + 1] + offsetY;
    const x1 = positions[i1 * 2] + offsetX, y1 = positions[i1 * 2 + 1] + offsetY;
    const x2 = positions[i2 * 2] + offsetX, y2 = positions[i2 * 2 + 1] + offsetY;

    const u0 = uvs[i0 * 2] * (sw - 1), v0 = uvs[i0 * 2 + 1] * (sh - 1);
    const u1 = uvs[i1 * 2] * (sw - 1), v1 = uvs[i1 * 2 + 1] * (sh - 1);
    const u2 = uvs[i2 * 2] * (sw - 1), v2 = uvs[i2 * 2 + 1] * (sh - 1);

    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(denom) < 1e-6) continue;
    const invDenom = 1 / denom;

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(dstW - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(dstH - 1, Math.ceil(Math.max(y0, y1, y2)));

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      for (let px = minX; px <= maxX; px++) {
        const pIdx = py * dstW + px;
        if (visited[pIdx]) continue;
        const cx = px + 0.5;
        const w0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) * invDenom;
        const w1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) * invDenom;
        const w2 = 1 - w0 - w1;
        if (w0 < -0.002 || w1 < -0.002 || w2 < -0.002) continue;

        const su = Math.max(0, Math.min(sw - 1.001, w0 * u0 + w1 * u1 + w2 * u2));
        const sv = Math.max(0, Math.min(sh - 1.001, w0 * v0 + w1 * v1 + w2 * v2));
        const sx0 = Math.floor(su), sy0 = Math.floor(sv);
        const fx = su - sx0, fy = sv - sy0;
        const o00 = (sy0 * sw + sx0) * 4;
        const o10 = (sy0 * sw + sx0 + 1) * 4;
        const o01 = ((sy0 + 1) * sw + sx0) * 4;
        const o11 = ((sy0 + 1) * sw + sx0 + 1) * 4;
        const k00 = (1 - fx) * (1 - fy), k10 = fx * (1 - fy), k01 = (1 - fx) * fy, k11 = fx * fy;

        const a00 = sBuf[o00 + 3] / 255, a10 = sBuf[o10 + 3] / 255, a01 = sBuf[o01 + 3] / 255, a11 = sBuf[o11 + 3] / 255;
        const sa = (a00 * k00 + a10 * k10 + a01 * k01 + a11 * k11) * opacity;
        if (sa <= 0.01) continue;

        visited[pIdx] = 1;
        const sr = (sBuf[o00] * a00 * k00 + sBuf[o10] * a10 * k10 + sBuf[o01] * a01 * k01 + sBuf[o11] * a11 * k11) / (sa / opacity);
        const sg = (sBuf[o00 + 1] * a00 * k00 + sBuf[o10 + 1] * a10 * k10 + sBuf[o01 + 1] * a01 * k01 + sBuf[o11 + 1] * a11 * k11) / (sa / opacity);
        const sb = (sBuf[o00 + 2] * a00 * k00 + sBuf[o10 + 2] * a10 * k10 + sBuf[o01 + 2] * a01 * k01 + sBuf[o11 + 2] * a11 * k11) / (sa / opacity);

        const doff = pIdx * 4;
        const da = dstRgba[doff + 3] / 255;
        const outA = sa + da * (1 - sa);
        if (outA > 1e-4) {
          dstRgba[doff]     = Math.round((sr * sa + dstRgba[doff]     * da * (1 - sa)) / outA);
          dstRgba[doff + 1] = Math.round((sg * sa + dstRgba[doff + 1] * da * (1 - sa)) / outA);
          dstRgba[doff + 2] = Math.round((sb * sa + dstRgba[doff + 2] * da * (1 - sa)) / outA);
          dstRgba[doff + 3] = Math.round(outA * 255);
        }
      }
    }
  }
}

/**
 * Draw a deformed textured mesh onto an HTML5 Canvas2D context using affine UV-to-XY triangle projection.
 */
function expandTriangleUniform(x0, y0, x1, y1, x2, y2, bleedPx) {
  if (bleedPx <= 0) return [x0, y0, x1, y1, x2, y2];
  // Ensure consistent CCW orientation in screen space so outward normals always point away from triangle interior
  const area2 = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  const sign = area2 >= 0 ? 1 : -1;
  const edgeNormal = (ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    // Outward right-hand normal for CCW winding in screen Y-down = sign * (dy/len, -dx/len)
    return [(dy / len) * sign, (-dx / len) * sign];
  };
  const n01 = edgeNormal(x0, y0, x1, y1);
  const n12 = edgeNormal(x1, y1, x2, y2);
  const n20 = edgeNormal(x2, y2, x0, y0);
  const miter = (x, y, nA, nB) => {
    const mx = nA[0] + nB[0], my = nA[1] + nB[1];
    const denom = 1 + (nA[0] * nB[0] + nA[1] * nB[1]);
    if (denom < 0.25) {
      const mlen = Math.hypot(mx, my) || 1;
      return [x + (mx / mlen) * bleedPx * 1.5, y + (my / mlen) * bleedPx * 1.5];
    }
    const scale = Math.min(2.5, 1 / denom) * bleedPx;
    return [x + mx * scale, y + my * scale];
  };
  const [px0, py0] = miter(x0, y0, n20, n01);
  const [px1, py1] = miter(x1, y1, n01, n12);
  const [px2, py2] = miter(x2, y2, n12, n20);
  return [px0, py0, px1, py1, px2, py2];
}

export function drawDeformedMeshCanvas2D(ctx, mesh, positions, img, imgW, imgH, { seamBleedPx = 0.6 } = {}) {
  const uvs = mesh.uvs;
  const tris = mesh.triangles;

  for (let t = 0; t < mesh.triangleCount; t++) {
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];

    const x0 = positions[i0 * 2], y0 = positions[i0 * 2 + 1];
    const x1 = positions[i1 * 2], y1 = positions[i1 * 2 + 1];
    const x2 = positions[i2 * 2], y2 = positions[i2 * 2 + 1];

    const u0 = uvs[i0 * 2] * imgW, v0 = uvs[i0 * 2 + 1] * imgH;
    const u1 = uvs[i1 * 2] * imgW, v1 = uvs[i1 * 2 + 1] * imgH;
    const u2 = uvs[i2 * 2] * imgW, v2 = uvs[i2 * 2 + 1] * imgH;

    const du1 = u1 - u0, dv1 = v1 - v0;
    const du2 = u2 - u0, dv2 = v2 - v0;
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-6) continue;

    const dx1 = x1 - x0, dy1 = y1 - y0;
    const dx2 = x2 - x0, dy2 = y2 - y0;

    const a = (dx1 * dv2 - dx2 * dv1) / det;
    const b = (dy1 * dv2 - dy2 * dv1) / det;
    const c = (dx2 * du1 - dx1 * du2) / det;
    const d = (dy2 * du1 - dy1 * du2) / det;
    const e = x0 - a * u0 - c * v0;
    const f = y0 - b * u0 - d * v0;

    const [px0, py0, px1, py1, px2, py2] = expandTriangleUniform(x0, y0, x1, y1, x2, y2, seamBleedPx);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(px0, py0);
    ctx.lineTo(px1, py1);
    ctx.lineTo(px2, py2);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0, imgW, imgH);
    ctx.restore();
  }
}
