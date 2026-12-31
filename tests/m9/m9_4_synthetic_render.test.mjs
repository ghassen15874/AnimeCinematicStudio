import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CharacterRig2D,
  buildChainStripMesh,
  renderCharacterRig2DRgba,
  encodePngRgba,
  createProject,
  registerScene,
  DeterministicRenderer
} from '../../engine/index.js';

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const PREVIEW_DIR = path.join(STUDIO_ROOT, 'previews', 'm9_4_acceptance');

/**
 * Procedural synthetic texture generator for 3 completely distinct character archetypes:
 * A (Tall Humanoid), B (Short Chibi), C (Caped Fighter + Smear Cel)
 */
function paintRoundedLimbTexture(w, h, topColor, bottomColor, cuffSplitFrac = 0.45, bandColor = null) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const vFrac = y / (h - 1);
    const col = vFrac < cuffSplitFrac ? topColor : bottomColor;
    const hw = (w * 0.42) * (1 - vFrac * 0.22);
    for (let x = 0; x < w; x++) {
      const dx = Math.abs(x - w / 2);
      // Rounded ends + smooth continuous anime contour line (NO middle joint circles!)
      const capTop = y < w * 0.35 ? Math.hypot(dx, (w * 0.35 - y)) > hw : false;
      const capBot = y > h - w * 0.3 ? Math.hypot(dx, (y - (h - w * 0.3))) > hw * 0.9 : false;
      if (dx > hw || capTop || capBot) continue;
      const o = (y * w + x) * 4;
      const isEdge = dx > hw - 2.3 || y < 2.2 || y > h - 2.5;
      const isBand = bandColor && Math.abs(vFrac - (cuffSplitFrac + 0.03)) < 0.025;
      if (isEdge) {
        rgba[o] = 20; rgba[o + 1] = 24; rgba[o + 2] = 36; rgba[o + 3] = 255;
      } else if (isBand) {
        rgba[o] = bandColor[0]; rgba[o + 1] = bandColor[1]; rgba[o + 2] = bandColor[2]; rgba[o + 3] = 255;
      } else {
        const shade = x < w * 0.4 ? 0.86 : 1.0;
        rgba[o] = Math.round(col[0] * shade);
        rgba[o + 1] = Math.round(col[1] * shade);
        rgba[o + 2] = Math.round(col[2] * shade);
        rgba[o + 3] = 255;
      }
    }
  }
  return { width: w, height: h, rgba };
}

function paintTorsoBox(w, h, mainColor, accentColor) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = y / h;
    const hw = w * 0.46 * (0.92 + 0.08 * Math.sin(t * Math.PI));
    for (let x = 0; x < w; x++) {
      const dx = Math.abs(x - w / 2);
      if (dx > hw || y < 2 || y > h - 2) continue;
      const o = (y * w + x) * 4;
      const isEdge = dx > hw - 2.4 || y < 4 || y > h - 4;
      if (isEdge) {
        rgba[o] = 20; rgba[o + 1] = 24; rgba[o + 2] = 36; rgba[o + 3] = 255;
      } else if (y < h * 0.25 && dx < w * 0.22) {
        rgba[o] = accentColor[0]; rgba[o + 1] = accentColor[1]; rgba[o + 2] = accentColor[2]; rgba[o + 3] = 255;
      } else {
        rgba[o] = mainColor[0]; rgba[o + 1] = mainColor[1]; rgba[o + 2] = mainColor[2]; rgba[o + 3] = 255;
      }
    }
  }
  return { width: w, height: h, rgba };
}

function paintHeadCircle(size, skin, hair) {
  const rgba = new Uint8ClampedArray(size * size * 4);
  const r = size * 0.42;
  const cx = size / 2, cy = size * 0.54;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d > r) continue;
      const o = (y * size + x) * 4;
      const isHair = y < cy - r * 0.15;
      const isEye = Math.abs(y - (cy + r * 0.08)) < r * 0.12 && Math.abs(Math.abs(x - cx) - r * 0.36) < r * 0.14;
      if (d > r - 2.4) {
        rgba[o] = 20; rgba[o + 1] = 24; rgba[o + 2] = 36; rgba[o + 3] = 255;
      } else if (isEye) {
        rgba[o] = 35; rgba[o + 1] = 42; rgba[o + 2] = 65; rgba[o + 3] = 255;
      } else {
        const c = isHair ? hair : skin;
        rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
      }
    }
  }
  return { width: size, height: size, rgba };
}

function paintSmearSlashCel(w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = w * 0.5 + Math.sin((y / h) * Math.PI) * (w * 0.25);
      const dist = Math.abs(x - cx);
      if (dist > 34) continue;
      const o = (y * w + x) * 4;
      rgba[o] = dist < 12 ? 255 : 90;
      rgba[o + 1] = dist < 12 ? 245 : 205;
      rgba[o + 2] = 255;
      rgba[o + 3] = 235;
    }
  }
  return { width: w, height: h, rgba };
}

describe('Milestone 9.4 — Synthetic 3-Archetype Rig & Chromium Render Acceptance Suite', () => {
  it('renders 3 character archetypes (Humanoid, Chibi, Caped+HybridCel) cleanly without engine edits & produces visual showcase', async () => {
    fs.mkdirSync(PREVIEW_DIR, { recursive: true });

    // --- Archetype A: Standard 175cm Humanoid with DQS Continuous Arms & Legs + IK ---
    const texA = new Map([
      ['head_a', paintHeadCircle(92, [247, 207, 175], [40, 62, 108])],
      ['torso_a', paintTorsoBox(100, 124, [56, 92, 148], [235, 240, 248])],
      ['arm_a', paintRoundedLimbTexture(42, 150, [56, 92, 148], [247, 207, 175], 0.38, [88, 200, 218])],
      ['leg_a', paintRoundedLimbTexture(48, 190, [48, 56, 72], [44, 52, 66], 0.9, [200, 72, 78])]
    ]);

    const rigA = new CharacterRig2D({
      rigId: 'SYNTH_ALPHA_HUMANOID',
      characterId: 'CHAR_SYNTH_ALPHA',
      baseHeightCm: 175,
      width: 320,
      height: 460,
      skeleton: {
        bones: [
          { id: 'pelvis', parent: null, x: 160, y: 215, length: 40 },
          { id: 'spine', parent: 'pelvis', x: 0, y: -62, length: 60 },
          { id: 'neck', parent: 'spine', x: 0, y: -64, length: 24 },
          { id: 'arm_r_u', parent: 'spine', x: -50, y: -48, rotationDeg: 18, length: 75 },
          { id: 'arm_r_l', parent: 'arm_r_u', x: 0, y: 75, rotationDeg: 0, length: 75 },
          { id: 'arm_l_u', parent: 'spine', x: 50, y: -48, rotationDeg: -18, length: 75 },
          { id: 'arm_l_l', parent: 'arm_l_u', x: 0, y: 75, rotationDeg: 0, length: 75 },
          { id: 'leg_r_u', parent: 'pelvis', x: -24, y: 12, rotationDeg: 2, length: 95 },
          { id: 'leg_r_l', parent: 'leg_r_u', x: 0, y: 95, rotationDeg: 0, length: 95 },
          { id: 'leg_l_u', parent: 'pelvis', x: 24, y: 12, rotationDeg: -2, length: 95 },
          { id: 'leg_l_l', parent: 'leg_l_u', x: 0, y: 95, rotationDeg: 0, length: 95 }
        ],
        ikChains: [
          { id: 'arm_l_ik', type: 'two_bone', upperBone: 'arm_l_u', lowerBone: 'arm_l_l', bendDirection: 1 },
          { id: 'leg_l_ik', type: 'two_bone', upperBone: 'leg_l_u', lowerBone: 'leg_l_l', bendDirection: 1 }
        ]
      },
      meshes: [
        buildChainStripMesh({
          meshId: 'ARM_L', slotId: 'arm_l', src: 'arm_a', zIndex: 25, deformMode: 'dqs',
          originX: 160 + 50 - 22, originY: 153 - 48 + 70, width: 42, height: 150, cols: 2, rows: 16,
          boneChain: [{ boneId: 'arm_l_u', centerFrac: 0.25, sigma: 0.22 }, { boneId: 'arm_l_l', centerFrac: 0.75, sigma: 0.22 }]
        }),
        buildChainStripMesh({
          meshId: 'ARM_R', slotId: 'arm_r', src: 'arm_a', zIndex: 25, deformMode: 'dqs',
          originX: 160 - 50 + 22, originY: 153 - 48 + 70, width: 42, height: 150, cols: 2, rows: 16,
          boneChain: [{ boneId: 'arm_r_u', centerFrac: 0.25, sigma: 0.22 }, { boneId: 'arm_r_l', centerFrac: 0.75, sigma: 0.22 }]
        }),
        buildChainStripMesh({
          meshId: 'LEG_L', slotId: 'leg_l', src: 'leg_a', zIndex: 18, deformMode: 'dqs',
          originX: 160 + 27, originY: 227 + 94, width: 48, height: 190, cols: 2, rows: 18,
          boneChain: [{ boneId: 'leg_l_u', centerFrac: 0.25, sigma: 0.22 }, { boneId: 'leg_l_l', centerFrac: 0.75, sigma: 0.22 }]
        }),
        buildChainStripMesh({
          meshId: 'LEG_R', slotId: 'leg_r', src: 'leg_a', zIndex: 18, deformMode: 'dqs',
          originX: 160 - 27, originY: 227 + 94, width: 48, height: 190, cols: 2, rows: 18,
          boneChain: [{ boneId: 'leg_r_u', centerFrac: 0.25, sigma: 0.22 }, { boneId: 'leg_r_l', centerFrac: 0.75, sigma: 0.22 }]
        })
      ],
      slots: [
        { slotId: 'torso', boneId: 'spine', src: 'torso_a', width: 100, height: 124, zIndex: 22 },
        { slotId: 'head', boneId: 'neck', src: 'head_a', width: 92, height: 92, offsetY: -22, zIndex: 30 }
      ]
    });

    // Fix bind origin placement cleanly along exact rotated bind positions using bone world locations!
    const buildExactStripFromBind = (rig, upperId, lowerId, len1, len2, w, src, meshId, zIndex) => {
      const st = rig.skeleton.evaluatePose({});
      const p0 = rig.skeleton.boneLocalToWorld(upperId, 0, 0, st);
      const p1 = rig.skeleton.boneLocalToWorld(lowerId, 0, 0, st);
      const p2 = rig.skeleton.boneLocalToWorld(lowerId, 0, len2, st);
      const rows = 18, cols = 2;
      const vertices = [], uvs = [], weights = [], triangles = [];
      for (let r = 0; r <= rows; r++) {
        const f = r / rows;
        const cx = (1 - f) * p0.x + f * p2.x;
        const cy = (1 - f) * p0.y + f * p2.y;
        const dx = p2.x - p0.x, dy = p2.y - p0.y;
        const n = Math.hypot(dx, dy) || 1;
        const nx = -dy / n, ny = dx / n;
        const wUpper = Math.exp(-0.5 * Math.pow((f - 0.25) / 0.22, 2));
        const wLower = Math.exp(-0.5 * Math.pow((f - 0.75) / 0.22, 2));
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          const sideOff = (u - 0.5) * w;
          vertices.push([cx + nx * sideOff, cy + ny * sideOff]);
          uvs.push([u, f]);
          weights.push({ [upperId]: wUpper, [lowerId]: wLower });
        }
      }
      const stride = cols + 1;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const a = r * stride + c, b = a + 1, d = a + stride, e = d + 1;
        triangles.push([a, b, e], [a, e, d]);
      }
      return { meshId, slotId: meshId.toLowerCase(), src, zIndex, deformMode: 'dqs', vertices, uvs, triangles, weights };
    };

    const skelATmp = { skeleton: rigA.skeleton };
    const rigAClean = new CharacterRig2D({
      rigId: 'SYNTH_ALPHA_HUMANOID',
      baseHeightCm: 175,
      width: 320,
      height: 460,
      skeleton: {
        bones: [
          { id: 'pelvis', parent: null, x: 160, y: 215, length: 40 },
          { id: 'spine', parent: 'pelvis', x: 0, y: -62, length: 60 },
          { id: 'neck', parent: 'spine', x: 0, y: -64, length: 24 },
          { id: 'arm_r_u', parent: 'spine', x: -48, y: -46, rotationDeg: 18, length: 75 },
          { id: 'arm_r_l', parent: 'arm_r_u', x: 0, y: 75, rotationDeg: 0, length: 75 },
          { id: 'arm_l_u', parent: 'spine', x: 48, y: -46, rotationDeg: -18, length: 75 },
          { id: 'arm_l_l', parent: 'arm_l_u', x: 0, y: 75, rotationDeg: 0, length: 75 },
          { id: 'leg_r_u', parent: 'pelvis', x: -24, y: 10, rotationDeg: 2, length: 95 },
          { id: 'leg_r_l', parent: 'leg_r_u', x: 0, y: 95, rotationDeg: 0, length: 95 },
          { id: 'leg_l_u', parent: 'pelvis', x: 24, y: 10, rotationDeg: -2, length: 95 },
          { id: 'leg_l_l', parent: 'leg_l_u', x: 0, y: 95, rotationDeg: 0, length: 95 }
        ],
        ikChains: [
          { id: 'arm_l_ik', type: 'two_bone', upperBone: 'arm_l_u', lowerBone: 'arm_l_l', bendDirection: 1 },
          { id: 'leg_l_ik', type: 'two_bone', upperBone: 'leg_l_u', lowerBone: 'leg_l_l', bendDirection: 1 }
        ]
      },
      meshes: [
        buildExactStripFromBind(skelATmp, 'arm_l_u', 'arm_l_l', 75, 75, 40, 'arm_a', 'ARM_L', 25),
        buildExactStripFromBind(skelATmp, 'arm_r_u', 'arm_r_l', 75, 75, 40, 'arm_a', 'ARM_R', 25),
        buildExactStripFromBind(skelATmp, 'leg_l_u', 'leg_l_l', 95, 95, 46, 'leg_a', 'LEG_L', 18),
        buildExactStripFromBind(skelATmp, 'leg_r_u', 'leg_r_l', 95, 95, 46, 'leg_a', 'LEG_R', 18)
      ],
      slots: [
        { slotId: 'torso', boneId: 'spine', src: 'torso_a', width: 100, height: 124, zIndex: 22 },
        { slotId: 'head', boneId: 'neck', src: 'head_a', width: 92, height: 92, offsetY: -22, zIndex: 30 }
      ]
    });

    // --- Archetype B: Chibi 115cm Stylized Character (large head, stubby IK legs & clamped joints) ---
    const texB = new Map([
      ['head_b', paintHeadCircle(126, [252, 218, 192], [208, 72, 92])],
      ['torso_b', paintTorsoBox(82, 86, [235, 168, 62], [255, 255, 255])],
      ['limb_b', paintRoundedLimbTexture(36, 94, [235, 168, 62], [252, 218, 192], 0.45, [255, 255, 255])]
    ]);
    const rigBTmp = new CharacterRig2D({
      rigId: 'TMP_B',
      skeleton: {
        bones: [
          { id: 'pelvis', parent: null, x: 160, y: 270 },
          { id: 'spine', parent: 'pelvis', x: 0, y: -44 },
          { id: 'arm_l_u', parent: 'spine', x: 40, y: -26, rotationDeg: -22, length: 47 },
          { id: 'arm_l_l', parent: 'arm_l_u', x: 0, y: 47, length: 47 },
          { id: 'arm_r_u', parent: 'spine', x: -40, y: -26, rotationDeg: 22, length: 47 },
          { id: 'arm_r_l', parent: 'arm_r_u', x: 0, y: 47, length: 47 },
          { id: 'leg_l_u', parent: 'pelvis', x: 20, y: 12, length: 47 },
          { id: 'leg_l_l', parent: 'leg_l_u', x: 0, y: 47, length: 47 },
          { id: 'leg_r_u', parent: 'pelvis', x: -20, y: 12, length: 47 },
          { id: 'leg_r_l', parent: 'leg_r_u', x: 0, y: 47, length: 47 }
        ]
      }
    });
    const rigB = new CharacterRig2D({
      rigId: 'SYNTH_BETA_CHIBI',
      characterId: 'CHAR_SYNTH_CHIBI',
      baseHeightCm: 115,
      width: 320,
      height: 460,
      skeleton: {
        bones: [
          { id: 'pelvis', parent: null, x: 160, y: 270 },
          { id: 'spine', parent: 'pelvis', x: 0, y: -44 },
          { id: 'neck', parent: 'spine', x: 0, y: -52 },
          { id: 'arm_l_u', parent: 'spine', x: 40, y: -26, rotationDeg: -22, length: 47, limits: { minDeg: -95, maxDeg: 45 } },
          { id: 'arm_l_l', parent: 'arm_l_u', x: 0, y: 47, length: 47, limits: { minDeg: -95, maxDeg: 10 } },
          { id: 'arm_r_u', parent: 'spine', x: -40, y: -26, rotationDeg: 22, length: 47 },
          { id: 'arm_r_l', parent: 'arm_r_u', x: 0, y: 47, length: 47 },
          { id: 'leg_l_u', parent: 'pelvis', x: 20, y: 12, length: 47 },
          { id: 'leg_l_l', parent: 'leg_l_u', x: 0, y: 47, length: 47 },
          { id: 'leg_r_u', parent: 'pelvis', x: -20, y: 12, length: 47 },
          { id: 'leg_r_l', parent: 'leg_r_u', x: 0, y: 47, length: 47 }
        ],
        ikChains: [
          { id: 'arm_l_ik', type: 'two_bone', upperBone: 'arm_l_u', lowerBone: 'arm_l_l', bendDirection: 1 }
        ]
      },
      meshes: [
        buildExactStripFromBind(rigBTmp, 'arm_l_u', 'arm_l_l', 47, 47, 36, 'limb_b', 'CHIBI_AL', 24),
        buildExactStripFromBind(rigBTmp, 'arm_r_u', 'arm_r_l', 47, 47, 36, 'limb_b', 'CHIBI_AR', 24),
        buildExactStripFromBind(rigBTmp, 'leg_l_u', 'leg_l_l', 47, 47, 38, 'limb_b', 'CHIBI_LL', 16),
        buildExactStripFromBind(rigBTmp, 'leg_r_u', 'leg_r_l', 47, 47, 38, 'limb_b', 'CHIBI_LR', 16)
      ],
      slots: [
        { slotId: 'torso', boneId: 'spine', src: 'torso_b', width: 82, height: 86, zIndex: 22 },
        { slotId: 'head', boneId: 'neck', src: 'head_b', width: 126, height: 126, offsetY: -22, zIndex: 30 }
      ]
    });

    // --- Archetype C: Flowing Caped Clothed Fighter (3-bone cloth chain + M9.3 Hybrid Smear Cel) ---
    const texC = new Map([
      ...texA.entries(),
      ['cape_c', paintRoundedLimbTexture(136, 220, [138, 36, 48], [108, 22, 34], 1.1)],
      ['smear_c', paintSmearSlashCel(240, 380)]
    ]);
    const rigCTmp = new CharacterRig2D({
      rigId: 'TMP_C',
      skeleton: {
        bones: [
          { id: 'pelvis', parent: null, x: 160, y: 215 },
          { id: 'spine', parent: 'pelvis', x: 0, y: -62 },
          { id: 'cape_0', parent: 'spine', x: 0, y: -50, length: 70 },
          { id: 'cape_1', parent: 'cape_0', x: 0, y: 70, length: 75 },
          { id: 'cape_2', parent: 'cape_1', x: 0, y: 75, length: 75 }
        ]
      }
    });
    const rigC = new CharacterRig2D({
      rigId: 'SYNTH_GAMMA_CAPED',
      characterId: 'CHAR_SYNTH_CAPED',
      baseHeightCm: 180,
      width: 320,
      height: 460,
      skeleton: {
        bones: [
          { id: 'pelvis', parent: null, x: 160, y: 215 },
          { id: 'spine', parent: 'pelvis', x: 0, y: -62 },
          { id: 'neck', parent: 'spine', x: 0, y: -64 },
          { id: 'cape_0', parent: 'spine', x: 0, y: -50, length: 70 },
          { id: 'cape_1', parent: 'cape_0', x: 0, y: 70, length: 75 },
          { id: 'cape_2', parent: 'cape_1', x: 0, y: 75, length: 75 }
        ]
      },
      meshes: [
        buildChainStripMesh({
          meshId: 'CAPE', slotId: 'cape', src: 'cape_c', zIndex: 10, deformMode: 'dqs',
          originX: 160, originY: 213, width: 136, height: 220, cols: 3, rows: 16,
          boneChain: [
            { boneId: 'cape_0', centerFrac: 0.15, sigma: 0.24 },
            { boneId: 'cape_1', centerFrac: 0.50, sigma: 0.24 },
            { boneId: 'cape_2', centerFrac: 0.85, sigma: 0.24 }
          ]
        })
      ],
      slots: [
        { slotId: 'torso', boneId: 'spine', src: 'torso_a', width: 100, height: 124, zIndex: 22 },
        { slotId: 'head', boneId: 'neck', src: 'head_a', width: 92, height: 92, offsetY: -22, zIndex: 30 }
      ],
      hybridCelClip: {
        clipId: 'CAPED_SMASH',
        cadence: 1,
        playbackMode: 'clamp',
        exposures: [
          { drawingId: 'RIG_POSE', exposureFrames: 2 },
          { drawingId: 'SMEAR_SLASH', src: 'smear_c', exposureFrames: 1 },
          { drawingId: 'RIG_RECOVER', exposureFrames: 4 }
        ]
      }
    });

    // Compose 4-panel visual proof strip cleanly (320x460 each => 1280x460)
    const panels = [
      renderCharacterRig2DRgba(
        rigAClean.evaluateAtFrame(0, { ikTargets: { arm_l_ik: { x: 256, y: 120 }, leg_l_ik: { x: 216, y: 365 } } }),
        texA,
        { width: 320, height: 460, background: [18, 24, 38, 255] }
      ),
      renderCharacterRig2DRgba(
        rigB.evaluateAtFrame(0, { bones: { pelvis: { dy: 15 } }, ikTargets: { arm_l_ik: { x: 245, y: 170 } } }),
        texB,
        { width: 320, height: 460, background: [18, 24, 38, 255] }
      ),
      renderCharacterRig2DRgba(
        rigC.evaluateAtFrame(0, { bones: { cape_0: { rotationDeg: -16 }, cape_1: { rotationDeg: -22 }, cape_2: { rotationDeg: -18 } } }),
        texC,
        { width: 320, height: 460, background: [18, 24, 38, 255] }
      ),
      renderCharacterRig2DRgba(
        rigC.evaluateAtFrame(2), // Triggers authoritative M9.3 smear cel switch!
        texC,
        { width: 320, height: 460, background: [18, 24, 38, 255] }
      )
    ];

    assert.equal(rigC.evaluateAtFrame(2).mode, 'cel_drawing');
    assert.equal(rigC.evaluateAtFrame(2).drawingId, 'SMEAR_SLASH');

    const totalW = 320 * 4, totalH = 460;
    const strip = new Uint8ClampedArray(totalW * totalH * 4);
    panels.forEach((p, idx) => {
      const ox = idx * 320;
      for (let y = 0; y < totalH; y++) {
        for (let x = 0; x < 320; x++) {
          const si = (y * 320 + x) * 4;
          const di = (y * totalW + ox + x) * 4;
          strip[di] = p.rgba[si]; strip[di + 1] = p.rgba[si + 1]; strip[di + 2] = p.rgba[si + 2]; strip[di + 3] = p.rgba[si + 3];
        }
      }
    });
    fs.writeFileSync(path.join(PREVIEW_DIR, 'synthetic_3_characters_showcase.png'), encodePngRgba(totalW, totalH, strip));

    // Also prove live Chromium DeterministicRenderer executes a character_rig_2d layer + 2.5D camera + seek determinism!
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m94_e2e_'));
    let renderer = null;
    try {
      createProject(tmpRoot, {
        projectId: 'm94_synth_e2e',
        title: 'M9.4 Synthetic Rig Chromium Test',
        width: 640,
        height: 460,
        fps: 24,
        aspectRatio: '16:9',
        codec: 'h264',
        colorSpace: 'bt709'
      });
      const assetsDir = path.join(tmpRoot, 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      for (const [k, tex] of texA.entries()) {
        fs.writeFileSync(path.join(assetsDir, `${k}.png`), encodePngRgba(tex.width, tex.height, tex.rgba));
      }
      fs.writeFileSync(path.join(assetsDir, 'bg.png'), encodePngRgba(640, 460, (() => {
        const b = new Uint8ClampedArray(640 * 460 * 4);
        for (let i = 0; i < b.length; i += 4) { b[i] = 16; b[i + 1] = 22; b[i + 2] = 36; b[i + 3] = 255; }
        return b;
      })()));

      // Serialize Archetype A with relative project asset paths
      const rigSpecFile = {
        rigId: 'SYNTH_ALPHA_HUMANOID',
        width: 320,
        height: 460,
        skeleton: rigAClean.skeleton.bones.reduce((acc, b) => {
          acc.bones.push({ id: b.id, parent: b.parent, x: b.x, y: b.y, rotationDeg: b.rotationDeg, length: b.length });
          return acc;
        }, { bones: [], ikChains: [...rigAClean.skeleton.ikChains.values()].map(c => ({ id: c.id, upperBone: c.upperBone, lowerBone: c.lowerBone, bendDirection: c.bendDirection })) }),
        meshes: [
          buildExactStripFromBind(skelATmp, 'arm_l_u', 'arm_l_l', 75, 75, 40, 'assets/arm_a.png', 'ARM_L', 25),
          buildExactStripFromBind(skelATmp, 'arm_r_u', 'arm_r_l', 75, 75, 40, 'assets/arm_a.png', 'ARM_R', 25),
          buildExactStripFromBind(skelATmp, 'leg_l_u', 'leg_l_l', 95, 95, 46, 'assets/leg_a.png', 'LEG_L', 18),
          buildExactStripFromBind(skelATmp, 'leg_r_u', 'leg_r_l', 95, 95, 46, 'assets/leg_a.png', 'LEG_R', 18)
        ],
        slots: [
          { slotId: 'torso', boneId: 'spine', src: 'assets/torso_a.png', width: 100, height: 124, zIndex: 22 },
          { slotId: 'head', boneId: 'neck', src: 'assets/head_a.png', width: 92, height: 92, offsetY: -22, zIndex: 30 }
        ]
      };

      const sceneCfg = {
        scene_id: 'SC001',
        title: 'Synthetic Rig Stage Test',
        duration_sec: 1.0,
        fps: 24,
        width: 640,
        height: 460,
        camera: { panX: 0, panY: 0, zoom: 1 },
        lighting: {},
        effects: {},
        audio: {},
        layers: [],
        shots: [
          {
            shot_id: 'SH001',
            scene_id: 'SC001',
            start_sec: 0,
            duration_sec: 1.0,
            shot_type: 'medium',
            camera_angle: 'eye_level',
            camera_movement: 'static',
            composition: { framing: 'center' },
            lighting: { key: 'neutral' },
            atmosphere: {},
            animation: { cadence: 1 },
            transition: { type: 'hard_cut', duration_sec: 0 },
            audio: { cues: [] },
            emotional_purpose: 'Validate rigged 2D mesh rendering',
            layers: [
              { id: 'bg', type: 'background_plate', src: 'assets/bg.png', depthZ: 0, fit: 'cover' },
              {
                id: 'hero',
                type: 'character_rig_2d',
                rigSpec: rigSpecFile,
                x: 0,
                y: 0,
                keyframes: [
                  { t: 0, value: { rigPose: { ikTargets: { arm_l_ik: { x: 240, y: 215 }, leg_l_ik: { x: 190, y: 405 } } } } },
                  { t: 1, value: { rigPose: { ikTargets: { arm_l_ik: { x: 265, y: 115 }, leg_l_ik: { x: 220, y: 355 } } } } }
                ]
              }
            ]
          }
        ]
      };
      registerScene(tmpRoot, sceneCfg);

      renderer = new DeterministicRenderer({ projectRoot: tmpRoot, width: 640, height: 460, fps: 24, outputDir: path.join(tmpRoot, 'out') });
      await renderer.initialize();
      await renderer.prepare('SC001');

      const f12 = await renderer.renderFrame(12, { label: 'pass1_f12' });
      const audit = await renderer._page.evaluate(() => window.__ACS.stage.getStageAudit());
      await renderer.renderFrame(0, { label: 'seek_f0' });
      const f12Replay = await renderer.renderFrame(12, { label: 'pass2_f12' });

      assert.equal(audit.rigLayers.length, 1);
      assert.equal(audit.rigLayers[0].rigId, 'SYNTH_ALPHA_HUMANOID');
      assert.equal(audit.rigLayers[0].hybridMode, 'skeletal_mesh');
      assert.ok(audit.rigLayers[0].bounds.width > 100 && audit.rigLayers[0].bounds.height > 100);
      assert.ok(typeof f12.sha256 === 'string' && f12.sha256.length === 64);
      assert.equal(f12.sha256, f12Replay.sha256, 'Chromium rigged seek(12)->seek(0)->seek(12) must be bit-identical');

      fs.writeFileSync(path.join(PREVIEW_DIR, 'chromium_synthetic_rig_f12.png'), f12.pngBuffer);
    } finally {
      if (renderer) await renderer.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
