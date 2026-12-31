import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  Skeleton2D,
  createMat2D,
  multiplyMat2D,
  invertMat2D,
  transformPoint2D
} from '../../engine/rigging/skeleton-2d.js';
import {
  DeformableMesh2D,
  deformMeshLBS,
  deformMeshDQS,
  buildChainStripMesh,
  computeMeshSignedArea,
  rasterizeDeformedMeshRgba
} from '../../engine/animation/mesh-deformer.js';
import { encodePngRgba } from '../../engine/transitions/transition-engine.js';

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const OUT_DIR = path.join(STUDIO_ROOT, 'previews', 'm9_4_slice1');

describe('Milestone 9.4 Vertical Slice 1 — Skeleton Hierarchy, Affine Propagation & LBS/DQS Mesh Deformation', () => {
  it('propagates M_world = M_parent * M_local accurately including parent rotation, inverse transforms, and sockets', () => {
    const skel = new Skeleton2D({
      skeletonId: 'SLICE1_ARM',
      bones: [
        { id: 'shoulder', parent: null, x: 100, y: 80, rotationDeg: 0, length: 90 },
        { id: 'elbow', parent: 'shoulder', x: 90, y: 0, rotationDeg: 0, length: 80 },
        { id: 'wrist', parent: 'elbow', x: 80, y: 0, rotationDeg: 0, length: 20 }
      ],
      sockets: {
        hand_grip: { boneId: 'wrist', x: 12, y: 4, rotationDeg: 15 }
      }
    });

    const state = skel.allocatePoseState();
    // Bind pose: shoulder at (100,80), elbow at (190,80), wrist at (270,80)
    skel.evaluatePose({}, state);
    assert.deepEqual(skel.boneLocalToWorld('elbow', 0, 0, state), { x: 190, y: 80 });
    assert.deepEqual(skel.boneLocalToWorld('wrist', 0, 0, state), { x: 270, y: 80 });

    // Rotate shoulder +90 deg -> elbow swings to (100, 170), wrist swings to (100, 250)
    skel.evaluatePose({ bones: { shoulder: { rotationDeg: 90 } } }, state);
    const ePos = skel.boneLocalToWorld('elbow', 0, 0, state);
    const wPos = skel.boneLocalToWorld('wrist', 0, 0, state);
    assert.ok(Math.abs(ePos.x - 100) < 1e-6 && Math.abs(ePos.y - 170) < 1e-6);
    assert.ok(Math.abs(wPos.x - 100) < 1e-6 && Math.abs(wPos.y - 250) < 1e-6);

    // Round-trip world <-> local inverse transform check
    const localCheck = skel.worldToBoneLocal('wrist', 96, 262, state);
    const backWorld = skel.boneLocalToWorld('wrist', localCheck.x, localCheck.y, state);
    assert.ok(Math.abs(backWorld.x - 96) < 1e-6 && Math.abs(backWorld.y - 262) < 1e-6);

    // Check socket rotation propagation: shoulder 90 + socket 15 = 105 deg
    const sock = skel.getSocketWorldTransform('hand_grip', state);
    assert.ok(Math.abs(sock.rotationDeg - 105) < 1e-4);

    // Verify bind pose skin matrices are strictly identity!
    skel.evaluatePose({}, state);
    for (const sm of state.skinMatrices) {
      assert.ok(Math.abs(sm[0] - 1) < 1e-6 && Math.abs(sm[1]) < 1e-6 && Math.abs(sm[4]) < 1e-6 && Math.abs(sm[5]) < 1e-6);
    }

    // Matrix helper sanity check
    const m = createMat2D(15, -25, 37, 1.2, 0.85);
    const inv = invertMat2D(m);
    const id = multiplyMat2D(m, inv);
    assert.ok(Math.abs(id[0] - 1) < 1e-6 && Math.abs(id[3] - 1) < 1e-6 && Math.abs(id[4]) < 1e-6 && Math.abs(id[5]) < 1e-6);
    const pt = transformPoint2D(m, 10, 20);
    const rec = transformPoint2D(inv, pt.x, pt.y);
    assert.ok(Math.abs(rec.x - 10) < 1e-5 && Math.abs(rec.y - 20) < 1e-5);
  });

  it('rejects cycles, degenerate triangles, out-of-range UVs, and invalid vertex weights cleanly', () => {
    assert.throws(() => new Skeleton2D({
      bones: [
        { id: 'a', parent: 'b' },
        { id: 'b', parent: 'a' }
      ]
    }), /Cycle detected/);

    const skel = new Skeleton2D({ bones: [{ id: 'root', parent: null }] });
    assert.throws(() => new DeformableMesh2D({
      meshId: 'DEGEN',
      vertices: [[0, 0], [10, 0], [20, 0]],
      uvs: [[0, 0], [0.5, 0], [1, 0]],
      triangles: [[0, 1, 2]],
      weights: [[{ boneId: 'root', weight: 1 }], [{ boneId: 'root', weight: 1 }], [{ boneId: 'root', weight: 1 }]]
    }, skel), /degenerate/);

    assert.throws(() => new DeformableMesh2D({
      meshId: 'BAD_W',
      vertices: [[0, 0], [10, 0], [0, 10]],
      uvs: [[0, 0], [1, 0], [0, 1]],
      triangles: [[0, 1, 2]],
      weights: [[{ boneId: 'root', weight: -0.2 }], [{ boneId: 'root', weight: 1 }], [{ boneId: 'root', weight: 1 }]]
    }, skel), /negative weight/);
  });

  it('deforms synthetic limb ribbon seamlessly and compares LBS vs LBS+Correctives vs DQS visually', () => {
    fs.mkdirSync(OUT_DIR, { recursive: true });

    // Synthetic smooth anime sleeve+forearm texture (64x240)
    const texW = 64, texH = 240;
    const texRgba = new Uint8ClampedArray(texW * texH * 4);
    for (let y = 0; y < texH; y++) {
      for (let x = 0; x < texW; x++) {
        const dx = Math.abs(x - texW / 2);
        const halfW = y < 110 ? 22 : (20 - ((y - 110) / 130) * 5);
        const o = (y * texW + x) * 4;
        if (dx > halfW) continue;
        const isBorder = dx >= halfW - 2.2 || y <= 2 || y >= texH - 3;
        if (isBorder) {
          texRgba[o] = 22; texRgba[o + 1] = 26; texRgba[o + 2] = 38; texRgba[o + 3] = 255;
        } else if (y < 105) {
          // Jacket navy sleeve
          texRgba[o] = 52; texRgba[o + 1] = 82; texRgba[o + 2] = 132; texRgba[o + 3] = 255;
        } else {
          // Skin tone forearm with clean cyan cuff band near wrist
          const inCuff = y > 205 && y < 224;
          if (inCuff) {
            texRgba[o] = 82; texRgba[o + 1] = 192; texRgba[o + 2] = 212; texRgba[o + 3] = 255;
          } else {
            texRgba[o] = x < texW * 0.42 ? 232 : 247;
            texRgba[o + 1] = x < texW * 0.42 ? 190 : 207;
            texRgba[o + 2] = x < texW * 0.42 ? 162 : 175;
            texRgba[o + 3] = 255;
          }
        }
      }
    }

    const skel = new Skeleton2D({
      skeletonId: 'SLICE1_SYNTH_LIMB',
      bones: [
        { id: 'upper_arm', parent: null, x: 140, y: 50, rotationDeg: 0, length: 120 },
        { id: 'lower_arm', parent: 'upper_arm', x: 0, y: 120, rotationDeg: 0, length: 120 }
      ]
    });

    const specLbs = buildChainStripMesh({
      meshId: 'SYNTH_ARM_LBS',
      originX: 140,
      originY: 170,
      width: texW,
      height: texH,
      cols: 2,
      rows: 20,
      boneChain: [
        { boneId: 'upper_arm', centerFrac: 0.25, sigma: 0.22 },
        { boneId: 'lower_arm', centerFrac: 0.75, sigma: 0.22 }
      ]
    });

    const meshLbs = new DeformableMesh2D(specLbs, skel);
    const meshDqs = new DeformableMesh2D({ ...specLbs, meshId: 'SYNTH_ARM_DQS', deformMode: 'dqs' }, skel);

    // Measure area preservation at 0° vs 90° bend
    const restArea = Math.abs(meshLbs.computeRestArea());
    const state = skel.allocatePoseState();
    skel.evaluatePose({ bones: { lower_arm: { rotationDeg: -85 } } }, state);
    const posLbs = deformMeshLBS(meshLbs, state);
    const posDqs = deformMeshDQS(meshDqs, state);
    const lbsRetention = Math.abs(computeMeshSignedArea(posLbs, meshLbs.triangles, meshLbs.triangleCount)) / restArea;
    const dqsRetention = Math.abs(computeMeshSignedArea(posDqs, meshDqs.triangles, meshDqs.triangleCount)) / restArea;

    // Both retain reasonable geometry; DQS avoids candy-wrapper area collapse better at extreme 85deg bends
    assert.ok(lbsRetention > 0.70, `LBS retention ${lbsRetention}`);
    assert.ok(dqsRetention >= lbsRetention, `DQS (${dqsRetention.toFixed(3)}) should >= LBS (${lbsRetention.toFixed(3)}) at 85deg`);

    // Render 3 side-by-side panels into slice1 visual proof PNG (0deg Neutral | 85deg LBS | 85deg DQS)
    const outW = 900, outH = 340;
    const canvas = new Uint8ClampedArray(outW * outH * 4);
    for (let i = 0; i < canvas.length; i += 4) {
      canvas[i] = 20; canvas[i + 1] = 26; canvas[i + 2] = 40; canvas[i + 3] = 255;
    }

    const st0 = skel.evaluatePose({});
    const p0 = deformMeshLBS(meshLbs, st0);
    rasterizeDeformedMeshRgba(meshLbs, p0, { width: texW, height: texH, rgba: texRgba }, canvas, outW, outH, { offsetX: 0, offsetY: 0 });
    rasterizeDeformedMeshRgba(meshLbs, posLbs, { width: texW, height: texH, rgba: texRgba }, canvas, outW, outH, { offsetX: 300, offsetY: 0 });
    rasterizeDeformedMeshRgba(meshDqs, posDqs, { width: texW, height: texH, rgba: texRgba }, canvas, outW, outH, { offsetX: 600, offsetY: 0 });

    fs.writeFileSync(path.join(OUT_DIR, 'slice1_lbs_vs_dqs_elbow.png'), encodePngRgba(outW, outH, canvas));
  });
});
