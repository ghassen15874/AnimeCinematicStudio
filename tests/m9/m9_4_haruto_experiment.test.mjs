import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CharacterRig2D,
  loadImageRgba,
  blitRgbaTransformed,
  renderCharacterRig2DRgba,
  encodePngRgba,
  validateDocument
} from '../../engine/index.js';

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const HARUTO_DIR = path.join(STUDIO_ROOT, 'vault', 'characters', 'CHAR_HARUTO');
const OUT_DIR = path.join(STUDIO_ROOT, 'previews', 'm9_4_acceptance');

/**
 * Helper to create temporary experimental continuous limb strips in memory by compositing
 * Haruto's Phase 2 cleaned upper+lower parts (NEVER modifying vault originals or disk parts).
 * Exposes both continuous bending capability AND remaining source-art boundaries honestly.
 */
function buildExperimentalContinuousStrip(upperImg, lowerImg, w, h, {
  ux, uy, uRot = 0, uScale = 1,
  lx, ly, lRot = 0, lScale = 1,
  handImg = null, hx = 0, hy = 0, hScale = 1
}) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  blitRgbaTransformed(rgba, w, h, upperImg, { x: ux, y: uy, rotationDeg: uRot, scale: uScale, pivotX: 0.5, pivotY: 0.5 });
  blitRgbaTransformed(rgba, w, h, lowerImg, { x: lx, y: ly, rotationDeg: lRot, scale: lScale, pivotX: 0.5, pivotY: 0.5 });
  if (handImg) {
    blitRgbaTransformed(rgba, w, h, handImg, { x: hx, y: hy, rotationDeg: lRot, scale: hScale, pivotX: 0.5, pivotY: 0.5 });
  }
  return { width: w, height: h, rgba };
}

function buildChainMeshFromSegment(meshId, slotId, srcKey, upperBone, lowerBone, x0, y0, x1, y1, width, rows = 20, zIndex = 20, extraBone = null) {
  const cols = 3;
  const vertices = [], uvs = [], weights = [], triangles = [];
  const dx = x1 - x0, dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;

  for (let r = 0; r <= rows; r++) {
    const f = r / rows;
    const cx = x0 + dx * f;
    const cy = y0 + dy * f;
    const wU = Math.exp(-0.5 * Math.pow((f - 0.24) / 0.20, 2));
    const wL = Math.exp(-0.5 * Math.pow((f - 0.72) / 0.20, 2));
    const wMap = { [upperBone]: wU, [lowerBone]: wL };
    if (extraBone && f > 0.78) {
      wMap[extraBone] = Math.exp(-0.5 * Math.pow((f - 0.94) / 0.14, 2));
    }
    for (let c = 0; c <= cols; c++) {
      const u = c / cols;
      vertices.push([cx + nx * (u - 0.5) * width, cy + ny * (u - 0.5) * width]);
      uvs.push([u, f]);
      weights.push(wMap);
    }
  }
  const stride = cols + 1;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = r * stride + c, b = a + 1, d = a + stride, e = d + 1;
    triangles.push([a, b, e], [a, e, d]);
  }
  return { meshId, slotId, src: srcKey, zIndex, deformMode: 'dqs', vertices, uvs, triangles, weights };
}

describe('Milestone 9.4 — Controlled Experimental Haruto Rig Deformation Gate', () => {
  it('builds experimental CHAR_HARUTO DQS mesh rig without modifying disk assets and compares 5 test poses', () => {
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const charDoc = JSON.parse(fs.readFileSync(path.join(HARUTO_DIR, 'character.json'), 'utf8'));
    const loadP = (id) => loadImageRgba(path.join(HARUTO_DIR, charDoc.parts[id].filePath));

    // Experimental in-memory stitched continuous limb strips from Phase 2 parts
    const armLStrip = buildExperimentalContinuousStrip(
      loadP('upper_arm_l'), loadP('lower_arm_l'), 150, 380,
      { ux: 64, uy: 96, uRot: 22, uScale: 0.78, lx: 76, ly: 236, lRot: 0, lScale: 0.78 }
    );
    const armRStrip = buildExperimentalContinuousStrip(
      loadP('upper_arm_r'), loadP('lower_arm_r'), 150, 380,
      { ux: 86, uy: 96, uRot: -22, uScale: 0.78, lx: 74, ly: 236, lRot: 0, lScale: 0.78 }
    );
    const legLStrip = buildExperimentalContinuousStrip(
      loadP('upper_leg_l'), loadP('lower_leg_l'), 150, 500,
      { ux: 75, uy: 140, uRot: -1, uScale: 0.88, lx: 75, ly: 350, lRot: 0, lScale: 0.90 }
    );
    const legRStrip = buildExperimentalContinuousStrip(
      loadP('upper_leg_r'), loadP('lower_leg_r'), 150, 500,
      { ux: 75, uy: 140, uRot: 1, uScale: 0.88, lx: 75, ly: 350, lRot: 0, lScale: 0.90 }
    );

    const texMap = new Map([
      ['torso', loadP('torso')],
      ['hips', loadP('hips')],
      ['head', loadP('head')],
      ['hair_front', loadP('hair_front')],
      ['hair_back', loadP('hair_back')],
      ['hand_l', loadP('hand_l')],
      ['hand_r', loadP('hand_r')],
      ['foot_l', loadP('foot_l')],
      ['foot_r', loadP('foot_r')],
      ['arm_l_strip', armLStrip],
      ['arm_r_strip', armRStrip],
      ['leg_l_strip', legLStrip],
      ['leg_r_strip', legRStrip]
    ]);

    // Experimental rig in canonical 520x920 local box
    const rigSpec = {
      rigId: 'HARUTO_EXPERIMENTAL_M94',
      characterId: 'CHAR_HARUTO',
      baseHeightCm: 172,
      width: 520,
      height: 920,
      skeleton: {
        skeletonId: 'SKEL_HARUTO_EXP',
        bones: [
          { id: 'pelvis', parent: null, x: 260, y: 455, length: 50 },
          { id: 'torso', parent: 'pelvis', x: 0, y: -55, length: 180 },
          { id: 'neck', parent: 'torso', x: 0, y: -158, length: 30 },
          { id: 'shoulder_r', parent: 'torso', x: -64, y: -116, rotationDeg: 22, length: 132 },
          { id: 'elbow_r', parent: 'shoulder_r', x: 0, y: 132, rotationDeg: 0, length: 145 },
          { id: 'wrist_r', parent: 'elbow_r', x: 0, y: 145, rotationDeg: 0, length: 45 },
          { id: 'shoulder_l', parent: 'torso', x: 64, y: -116, rotationDeg: -22, length: 132 },
          { id: 'elbow_l', parent: 'shoulder_l', x: 0, y: 132, rotationDeg: 0, length: 145 },
          { id: 'wrist_l', parent: 'elbow_l', x: 0, y: 145, rotationDeg: 0, length: 45 },
          { id: 'hip_r', parent: 'pelvis', x: -38, y: 20, rotationDeg: 2.5, length: 195 },
          { id: 'knee_r', parent: 'hip_r', x: 0, y: 195, rotationDeg: 0, length: 195 },
          { id: 'ankle_r', parent: 'knee_r', x: 0, y: 195, rotationDeg: 0, length: 40 },
          { id: 'hip_l', parent: 'pelvis', x: 38, y: 20, rotationDeg: -2.5, length: 195 },
          { id: 'knee_l', parent: 'hip_l', x: 0, y: 195, rotationDeg: 0, length: 195 },
          { id: 'ankle_l', parent: 'knee_l', x: 0, y: 195, rotationDeg: 0, length: 40 }
        ],
        ikChains: [
          { id: 'arm_l_ik', type: 'two_bone', upperBone: 'shoulder_l', lowerBone: 'elbow_l', effectorBone: 'wrist_l', bendDirection: 1 },
          { id: 'leg_l_ik', type: 'two_bone', upperBone: 'hip_l', lowerBone: 'knee_l', effectorBone: 'ankle_l', bendDirection: 1 }
        ]
      },
      meshes: [],
      slots: [
        { slotId: 'hair_back', boneId: 'neck', src: 'hair_back', width: 168, height: 182, offsetY: -86, zIndex: 12 },
        { slotId: 'foot_r', boneId: 'ankle_r', src: 'foot_r', width: 106, height: 108, offsetX: -12, offsetY: -6, pivotX: 0.58, pivotY: 0.25, zIndex: 18 },
        { slotId: 'foot_l', boneId: 'ankle_l', src: 'foot_l', width: 106, height: 108, offsetX: 12, offsetY: -6, pivotX: 0.42, pivotY: 0.25, zIndex: 18 },
        { slotId: 'hips', boneId: 'pelvis', src: 'hips', width: 190, height: 126, offsetY: 12, zIndex: 32 },
        { slotId: 'torso', boneId: 'torso', src: 'torso', width: 202, height: 280, offsetY: -48, zIndex: 40 },
        { slotId: 'head', boneId: 'neck', src: 'head', width: 128, height: 200, offsetY: 6, pivotX: 0.5, pivotY: 0.88, zIndex: 38 },
        { slotId: 'hair_front', boneId: 'neck', src: 'hair_front', width: 170, height: 182, offsetY: -102, zIndex: 52 },
        { slotId: 'hand_r', boneId: 'wrist_r', src: 'hand_r', width: 48, height: 96, offsetX: 2, offsetY: -12, pivotX: 0.5, pivotY: 0.14, zIndex: 34 },
        { slotId: 'hand_l', boneId: 'wrist_l', src: 'hand_l', width: 48, height: 96, offsetX: -2, offsetY: -12, pivotX: 0.5, pivotY: 0.14, zIndex: 34 }
      ]
    };

    // Place mesh strips directly along bind skeleton world anchors cleanly
    const tmpRig = new CharacterRig2D(rigSpec);
    const st0 = tmpRig.skeleton.evaluatePose({});
    const pt = (b, lx = 0, ly = 0) => tmpRig.skeleton.boneLocalToWorld(b, lx, ly, st0);

    const pSL = pt('shoulder_l'), pWL = pt('wrist_l');
    const pSR = pt('shoulder_r'), pWR = pt('wrist_r');
    const pHL = pt('hip_l'), pAL = pt('ankle_l');
    const pHR = pt('hip_r'), pAR = pt('ankle_r');

    rigSpec.meshes = [
      buildChainMeshFromSegment('M_ARM_L', 'arm_l_mesh', 'arm_l_strip', 'shoulder_l', 'elbow_l', pSL.x - 10, pSL.y - 24, pWL.x + 4, pWL.y + 18, 128, 22, 36),
      buildChainMeshFromSegment('M_ARM_R', 'arm_r_mesh', 'arm_r_strip', 'shoulder_r', 'elbow_r', pSR.x + 10, pSR.y - 24, pWR.x - 4, pWR.y + 18, 128, 22, 36),
      buildChainMeshFromSegment('M_LEG_L', 'leg_l_mesh', 'leg_l_strip', 'hip_l', 'knee_l', pHL.x, pHL.y - 36, pAL.x, pAL.y + 24, 134, 24, 24),
      buildChainMeshFromSegment('M_LEG_R', 'leg_r_mesh', 'leg_r_strip', 'hip_r', 'knee_r', pHR.x, pHR.y - 36, pAR.x, pAR.y + 24, 134, 24, 24)
    ];

    const schemaRes = validateDocument('character_rig_2d', rigSpec);
    assert.equal(schemaRes.valid, true);

    const harutoRig = new CharacterRig2D(rigSpec);

    const poses = [
      { name: 'Neutral', overrides: {} },
      { name: 'Elbow Bend (-65°)', overrides: { bones: { elbow_l: { rotationDeg: -65 } } } },
      { name: 'Knee Stride (IK)', overrides: { ikTargets: { leg_l_ik: { x: pAL.x + 42, y: pAL.y - 68, effectorWorldDeg: 18 } } } },
      { name: 'Raised Arm (+48°)', overrides: { bones: { shoulder_l: { rotationDeg: -72 }, elbow_l: { rotationDeg: -35 } } } },
      { name: 'Hip & Leg Lift', overrides: { bones: { hip_l: { rotationDeg: -26 }, knee_l: { rotationDeg: 38 }, ankle_l: { rotationDeg: -10 }, torso: { rotationDeg: -5 } } } }
    ];

    const cellW = 540, cellH = 980;
    const sheetW = cellW * poses.length, sheetH = cellH;
    const sheet = new Uint8ClampedArray(sheetW * sheetH * 4);
    for (let i = 0; i < sheet.length; i += 4) {
      sheet[i] = 16; sheet[i + 1] = 22; sheet[i + 2] = 36; sheet[i + 3] = 255;
    }

    poses.forEach((p, idx) => {
      const ev = harutoRig.evaluateAtFrame(idx, p.overrides);
      const img = renderCharacterRig2DRgba(ev, texMap, {
        width: cellW,
        height: cellH,
        background: [22, 28, 42, 255],
        offsetX: (cellW - 520) / 2,
        offsetY: 36
      });
      // Blit cell cleanly
      for (let y = 0; y < cellH; y++) {
        for (let x = 0; x < cellW; x++) {
          const si = (y * cellW + x) * 4;
          const di = (y * sheetW + idx * cellW + x) * 4;
          sheet[di] = img.rgba[si]; sheet[di + 1] = img.rgba[si + 1]; sheet[di + 2] = img.rgba[si + 2]; sheet[di + 3] = img.rgba[si + 3];
        }
      }
    });

    // Determinism check: repeat Neutral after Pose 4
    const neutral1 = harutoRig.evaluateAtFrame(0, {});
    const neutral2 = harutoRig.evaluateAtFrame(0, {});
    assert.deepEqual(neutral1.renderList[0].positions, neutral2.renderList[0].positions);

    fs.writeFileSync(path.join(OUT_DIR, 'haruto_m94_deformation_experiment.png'), encodePngRgba(sheetW, sheetH, sheet));
  });
});
