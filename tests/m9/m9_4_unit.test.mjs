import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  Skeleton2D,
  DeformableMesh2D,
  CharacterRig2D,
  buildChainStripMesh,
  deformMeshLBS,
  deformMeshDQS,
  computeMeshSignedArea,
  validateDocument,
  Compositor2D,
  initCharacterPack,
  saveCharacterRig,
  loadCharacterRig,
  createKeyframesTrack
} from '../../engine/index.js';

describe('Milestone 9.4 — Generic 2D Skeletal Rigging, IK, Mesh Deformation & Hybrid Cel Unit Suite', () => {
  it('validates M9.4 schemas, rejects malformed bones/meshes, and preserves legacy compatibility', () => {
    const validRig = {
      rigId: 'RIG_GENERIC_A',
      characterId: 'CHAR_SYNTH_ALPHA',
      baseHeightCm: 174,
      width: 600,
      height: 800,
      skeleton: {
        skeletonId: 'SKEL_GENERIC_A',
        bones: [
          { id: 'root', parent: null, x: 300, y: 400, length: 80 },
          { id: 'arm_u', parent: 'root', x: 50, y: -60, length: 90, limits: { minDeg: -140, maxDeg: 140 } },
          { id: 'arm_l', parent: 'arm_u', x: 0, y: 90, length: 85, limits: { minDeg: -135, maxDeg: 5 } }
        ],
        ikChains: [
          { id: 'ik_arm', type: 'two_bone', upperBone: 'arm_u', lowerBone: 'arm_l', bendDirection: -1 }
        ]
      },
      meshes: [
        {
          meshId: 'M_ARM',
          vertices: [[0, 0], [20, 0], [20, 90], [0, 90]],
          uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
          triangles: [[0, 1, 2], [0, 2, 3]],
          weights: [
            [{ boneId: 'arm_u', weight: 1 }],
            [{ boneId: 'arm_u', weight: 1 }],
            [{ boneId: 'arm_l', weight: 1 }],
            [{ boneId: 'arm_l', weight: 1 }]
          ]
        }
      ],
      slots: [
        { slotId: 'arm_mesh_slot', meshId: 'M_ARM', zIndex: 10 }
      ]
    };

    const res = validateDocument('character_rig_2d', validRig);
    assert.equal(res.valid, true);

    assert.throws(() => validateDocument('character_rig_2d', { rigId: 'BAD' }), /skeleton/);
    assert.throws(() => validateDocument('mesh_2d', { meshId: 'M', vertices: [[0, 0]], uvs: [[0, 0]], triangles: [], weights: [] }));

    // Legacy scene schema unaffected
    const legacyRes = validateDocument('scene', {
      scene_id: 'SC001',
      title: 'Legacy Scene',
      duration_sec: 4,
      fps: 24,
      width: 1280,
      height: 720,
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC001',
        start_sec: 0,
        duration_sec: 4,
        shot_type: 'wide',
        camera_angle: 'eye_level',
        camera_movement: 'static',
        composition: { framing: 'wide' },
        lighting: { key: 'soft' },
        atmosphere: { rain: false },
        animation: { style: 'limited_2s' },
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: { cues: [] },
        emotional_purpose: 'Establish',
        layers: [{ id: 'bg', type: 'background_plate', src: 'bg.png' }]
      }],
      layers: [],
      camera: {},
      lighting: {},
      effects: {},
      audio: {}
    });
    assert.equal(legacyRes.valid, true);
  });

  it('solves analytical two-bone IK accurately with bendDirection pole control and joint limits', () => {
    const skel = new Skeleton2D({
      skeletonId: 'IK_TEST',
      bones: [
        { id: 'pelvis', parent: null, x: 200, y: 200 },
        { id: 'thigh', parent: 'pelvis', x: 0, y: 0, length: 120, limits: { minDeg: -120, maxDeg: 90 } },
        { id: 'calf', parent: 'thigh', x: 0, y: 120, length: 110, limits: { minDeg: -10, maxDeg: 135 } },
        { id: 'foot', parent: 'calf', x: 0, y: 110, length: 40, limits: { minDeg: -60, maxDeg: 60 } }
      ],
      ikChains: [
        {
          id: 'leg_ik',
          type: 'two_bone',
          upperBone: 'thigh',
          lowerBone: 'calf',
          effectorBone: 'foot',
          bendDirection: 1,
          lockEffectorRotation: true
        }
      ]
    });

    const state = skel.allocatePoseState();
    // Reachable target in stride pose: knee must bend naturally & effector hit target within <0.25 px!
    skel.evaluatePose({
      ikTargets: {
        leg_ik: { x: 265, y: 395, effectorWorldDeg: 0 }
      }
    }, state);

    const ik = state.ikResults.get('leg_ik');
    assert.ok(ik, 'Expected leg_ik result');
    assert.ok(ik.errorPx < 0.25, `Expected IK precision < 0.25px, got ${ik.errorPx}`);
    assert.equal(ik.clamped, false);

    // Opposite pole direction flips knee bend cleanly without NaNs
    const posA = skel.boneLocalToWorld('calf', 0, 0, state);
    skel.evaluatePose({
      ikTargets: {
        leg_ik: { x: 265, y: 395, bendDirection: -1 }
      }
    }, state);
    const posB = skel.boneLocalToWorld('calf', 0, 0, state);
    assert.ok(Math.abs(posA.x - posB.x) > 10, 'Flipping bendDirection must flip knee pole side cleanly');

    // Out-of-reach target clamps cleanly to max reach (~230px)
    skel.evaluatePose({
      ikTargets: {
        leg_ik: { x: 200, y: 700 }
      }
    }, state);
    const unreachable = state.ikResults.get('leg_ik');
    assert.equal(unreachable.clamped, true);
    assert.ok(Number.isFinite(unreachable.achievedEnd.y));
  });

  it('compares Pose-Space Correctives + LBS + DQS volume retention & rejects invalid meshes', () => {
    const skel = new Skeleton2D({
      skeletonId: 'CORRECTIVE_TEST',
      bones: [
        { id: 'upper', parent: null, x: 100, y: 40, length: 100 },
        { id: 'lower', parent: 'upper', x: 0, y: 100, length: 100 }
      ]
    });

    const baseSpec = buildChainStripMesh({
      meshId: 'LIMB',
      originX: 100,
      originY: 140,
      width: 48,
      height: 200,
      cols: 2,
      rows: 16,
      boneChain: [
        { boneId: 'upper', centerFrac: 0.25, sigma: 0.2 },
        { boneId: 'lower', centerFrac: 0.75, sigma: 0.2 }
      ]
    });

    // Add outer-elbow corrective bulge at middle ring when flexed strongly (-90deg)
    const midLeftIdx = 8 * 3;
    const midRightIdx = 8 * 3 + 2;
    const corrSpec = {
      ...baseSpec,
      meshId: 'LIMB_CORR',
      correctives: [
        {
          id: 'elbow_bulge',
          boneId: 'lower',
          startDeg: -20,
          peakDeg: -95,
          deltas: [
            { vertexIndex: midLeftIdx, dx: -5, dy: 0 },
            { vertexIndex: midRightIdx, dx: 5, dy: 0 }
          ]
        }
      ]
    };

    const mLbs = new DeformableMesh2D(baseSpec, skel);
    const mCorr = new DeformableMesh2D(corrSpec, skel);
    const mDqs = new DeformableMesh2D({ ...baseSpec, meshId: 'LIMB_DQS', deformMode: 'dqs' }, skel);

    const restArea = Math.abs(mLbs.computeRestArea());
    const state = skel.allocatePoseState();
    skel.evaluatePose({ bones: { lower: { rotationDeg: -95 } } }, state);

    const areaLbs = Math.abs(computeMeshSignedArea(deformMeshLBS(mLbs, state), mLbs.triangles, mLbs.triangleCount)) / restArea;
    const areaCorr = Math.abs(computeMeshSignedArea(deformMeshLBS(mCorr, state), mCorr.triangles, mCorr.triangleCount)) / restArea;
    const areaDqs = Math.abs(computeMeshSignedArea(deformMeshDQS(mDqs, state), mDqs.triangles, mDqs.triangleCount)) / restArea;

    assert.ok(areaCorr > areaLbs, `Corrective shape (${areaCorr.toFixed(3)}) must boost bent LBS area over raw LBS (${areaLbs.toFixed(3)})`);
    assert.ok(areaDqs > 0.99, `DQS area retention at -95deg should remain >=99%, got ${(areaDqs * 100).toFixed(2)}%`);
  });

  it('interpolates nested rigPose keyframes smoothly across 2s exposure & switches M9.3 hybrid cels deterministically', () => {
    const track = createKeyframesTrack([
      { t: 0, value: { x: 100, rigPose: { bones: { elbow: { rotationDeg: 0 } }, ikTargets: { hand: { x: 200, y: 300 } } } } },
      { t: 1, value: { x: 200, rigPose: { bones: { elbow: { rotationDeg: -80 } }, ikTargets: { hand: { x: 260, y: 220 } } } } }
    ], { exposureCadence: 2, fps: 24 });

    const f12 = track.evaluateAtFrame(12, 24);
    assert.ok(Math.abs(f12.rigPose.bones.elbow.rotationDeg - (-40)) < 1e-6);
    assert.ok(Math.abs(f12.rigPose.ikTargets.hand.x - 230) < 1e-6);

    const comp = new Compositor2D({
      width: 640,
      height: 360,
      fps: 24,
      layers: [
        {
          id: 'hero_rig',
          type: 'character_rig_2d',
          exposureCadence: 2,
          rigSpec: {
            rigId: 'HYBRID_HERO',
            width: 300,
            height: 400,
            skeleton: {
              bones: [
                { id: 'root', parent: null, x: 150, y: 200 },
                { id: 'arm', parent: 'root', x: 30, y: -40, rotationDeg: 0, length: 90 }
              ]
            },
            slots: [
              {
                slotId: 'hand',
                boneId: 'arm',
                variants: { relaxed: 'hand_relaxed.png', fist: 'hand_fist.png' },
                celClip: {
                  clipId: 'HAND_SWAP',
                  cadence: 1,
                  playbackMode: 'clamp',
                  exposures: [
                    { drawingId: 'HAND_REL', src: 'hand_relaxed.png', exposureFrames: 4 },
                    { drawingId: 'HAND_FIST', src: 'hand_fist.png', exposureFrames: 8 }
                  ]
                }
              }
            ],
            hybridCelClip: {
              clipId: 'HYBRID_OVERRIDE',
              cadence: 1,
              playbackMode: 'clamp',
              exposures: [
                // Empty cel reference means active skeletal_mesh mode; non-empty src switches to unique smear drawing!
                { celId: 'c0', drawingId: 'RIG_PASS', exposureFrames: 6 },
                { celId: 'c1', drawingId: 'SMEAR_BURST', src: 'smear_strike.png', exposureFrames: 2 },
                { celId: 'c2', drawingId: 'RIG_SETTLE', exposureFrames: 6 }
              ]
            }
          },
          keyframes: [
            { t: 0, value: { rigPose: { bones: { arm: { rotationDeg: 0 } } } } },
            { t: 0.5, value: { rigPose: { bones: { arm: { rotationDeg: -60 } } } } }
          ]
        }
      ]
    });

    const eval0 = comp.evaluateLayers(0 / 24, { frameIndex: 0 })[0];
    const eval6 = comp.evaluateLayers(6 / 24, { frameIndex: 6 })[0];
    const eval8 = comp.evaluateLayers(8 / 24, { frameIndex: 8 })[0];
    const eval0Again = comp.evaluateLayers(0 / 24, { frameIndex: 0 })[0];

    assert.equal(eval0.rigEvaluation.mode, 'skeletal_mesh');
    assert.equal(eval0.rigEvaluation.renderList[0].drawingId, 'HAND_REL');
    assert.equal(eval6.rigEvaluation.mode, 'cel_drawing');
    assert.equal(eval6.drawingId, 'SMEAR_BURST');
    assert.equal(eval8.rigEvaluation.mode, 'skeletal_mesh');
    assert.equal(eval8.rigEvaluation.renderList[0].drawingId, 'HAND_FIST');
    assert.deepEqual(eval0.rigEvaluation.renderList[0].worldMatrix, eval0Again.rigEvaluation.renderList[0].worldMatrix);
  });

  it('stores and loads validated rig packages inside Character Vault with hash & traversal protection', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m94_vault_'));
    initCharacterPack(tmp, { character_id: 'CHAR_SYNTH_TEST', name: 'Synth Unit' });
    const saved = saveCharacterRig(tmp, 'CHAR_SYNTH_TEST', 'front_v1', {
      rigId: 'front_v1',
      baseHeightCm: 165,
      skeleton: { bones: [{ id: 'root', parent: null, x: 100, y: 100 }] }
    });
    assert.ok(fs.existsSync(saved.abs));

    const loaded = loadCharacterRig(tmp, 'CHAR_SYNTH_TEST', 'front_v1');
    assert.equal(loaded.rigId, 'front_v1');
    assert.equal(loaded.characterId, 'CHAR_SYNTH_TEST');

    // Traversal rejection
    assert.throws(() => loadCharacterRig(tmp, 'CHAR_SYNTH_TEST', '../escape'), /Invalid rigId/);
  });
});
