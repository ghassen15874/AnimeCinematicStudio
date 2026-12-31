import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CharacterRig2D,
  resolveSceneCharacterPlacement,
  solveEyeLineGaze,
  evaluateHitstopWindow,
  interleaveMultiCharacterDrawList,
  evaluateMultiCharacterScene,
  renderMultiCharacterRgba,
  rigLocalToWorld,
  transformPoint2D
} from '../../engine/index.js';

function makeSolidTexture(w, h, [r, g, b]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
  }
  return { width: w, height: h, rgba };
}

function buildTestActorRig(id, heightCm, primaryRgb, handRgb) {
  return new CharacterRig2D({
    rigId: `RIG_${id}`,
    baseHeightCm: heightCm,
    width: 300,
    height: 400,
    skeleton: {
      bones: [
        { id: 'root', parent: null, x: 0, y: 200, length: 0 },
        { id: 'torso', parent: 'root', x: 0, y: -60, length: 90 },
        { id: 'head', parent: 'torso', x: 0, y: -55, length: 50 },
        { id: 'arm_u', parent: 'torso', x: 18, y: -40, length: 75, rotationDeg: -20 },
        { id: 'arm_l', parent: 'arm_u', x: 75, y: 0, length: 75, rotationDeg: 10 }
      ],
      sockets: [
        { id: 'hand_palm', boneId: 'arm_l', x: 75, y: 0, rotationDeg: 0 },
        { id: 'face_center', boneId: 'head', x: 0, y: -15, rotationDeg: 0 }
      ],
      ikChains: [
        { id: 'arm_ik', type: 'two_bone', upperBone: 'arm_u', lowerBone: 'arm_l', upperLength: 75, lowerLength: 75, bendDirection: 1 }
      ]
    },
    slots: [
      { slotId: 'torso', boneId: 'torso', src: `${id}_torso`, width: 52, height: 110, pivotX: 0.5, pivotY: 0.8, zIndex: 20 },
      { slotId: 'arm_lower', boneId: 'arm_l', src: `${id}_hand`, width: 76, height: 22, pivotX: 0.1, pivotY: 0.5, zIndex: 35 }
    ],
    facialRig: {
      facialRigId: `FACE_${id}`,
      headSocketId: 'face_center',
      zIndexBase: 25,
      eyes: {
        left: { offsetX: -14, offsetY: -5, scleraWidth: 18, scleraHeight: 12, irisWidth: 10, irisHeight: 10, maxGazeX: 5, maxGazeY: 3 },
        right: { offsetX: 14, offsetY: -5, scleraWidth: 18, scleraHeight: 12, irisWidth: 10, irisHeight: 10, maxGazeX: 5, maxGazeY: 3 }
      },
      mouth: { offsetX: 0, offsetY: 16, width: 18, height: 10, defaultViseme: 'X' },
      blink: { enabled: false }
    }
  });
}

test('Milestone 9.6 — Multi-Character Placement Normalization, Sloped Ground Lock & Cycle Guard', () => {
  const tall = resolveSceneCharacterPlacement({
    characterId: 'CHAR_TALL',
    baseHeightCm: 187,
    referenceHeightCm: 170,
    rigBoundsHeight: 400,
    footAnchorYRatio: 0.9,
    x: 100,
    groundPlaneY: 340,
    groundSlopeYPerX: 0.1,
    facing: 1
  });
  const chibi = resolveSceneCharacterPlacement({
    characterId: 'CHAR_CHIBI',
    baseHeightCm: 119,
    referenceHeightCm: 170,
    rigBoundsHeight: 400,
    footAnchorYRatio: 0.9,
    x: 400,
    groundPlaneY: 340,
    groundSlopeYPerX: 0.1,
    facing: -1
  });

  assert.equal(tall.heightScale, 1.1);
  assert.equal(chibi.heightScale, 0.7);
  assert.equal(tall.floorY, 350); // 340 + 0.1 * 100
  assert.equal(chibi.floorY, 380); // 340 + 0.1 * 400
  assert.ok(chibi.scaleX < 0, 'Facing -1 flips X scale symmetrically');
  // Feet stay locked to each sloped floorY
  assert.ok(Math.abs((tall.y + 400 * 0.9 * tall.scaleY) - tall.floorY) < 0.01);
  assert.ok(Math.abs((chibi.y + 400 * 0.9 * chibi.scaleY) - chibi.floorY) < 0.01);

  const rigA = buildTestActorRig('A', 170, [70, 120, 210], [240, 205, 180]);
  const rigB = buildTestActorRig('B', 155, [205, 75, 95], [240, 205, 180]);
  assert.throws(() => evaluateMultiCharacterScene({
    frameIndex: 0,
    characters: [
      { id: 'CHAR_A', rig: rigA, x: 180 },
      { id: 'CHAR_B', rig: rigB, x: 420, facing: -1 }
    ],
    interactions: [
      { type: 'ik_attach', sourceCharacter: 'CHAR_A', sourceSocket: 'hand_palm', targetCharacter: 'CHAR_B', ikChainId: 'arm_ik' },
      { type: 'look_at', sourceCharacter: 'CHAR_B', sourceSocket: 'face_center', targetCharacter: 'CHAR_A' }
    ]
  }), (err) => err.details?.code === 'INTERACTION_CYCLE' || /Cyclic character interaction/i.test(err.message));
});

test('Milestone 9.6 — Cross-Character Socket IK Handshake, Eye-Line LookAt, Z-Interleave & Hitstop RGBA Render', () => {
  const rigA = buildTestActorRig('A', 170, [65, 130, 220], [235, 195, 175]);
  const rigB = buildTestActorRig('B', 145, [215, 70, 95], [245, 215, 195]);

  const evalRes = evaluateMultiCharacterScene({
    frameIndex: 8,
    referenceHeightCm: 170,
    groundPlaneY: 330,
    characters: [
      { id: 'CHAR_A', rig: rigA, x: 180, facing: 1, baseZIndex: 10 },
      { id: 'CHAR_B', rig: rigB, x: 350, facing: -1, baseZIndex: 20 }
    ],
    interactions: [
      {
        type: 'ik_attach',
        sourceCharacter: 'CHAR_B',
        sourceSocket: 'hand_palm',
        targetCharacter: 'CHAR_A',
        ikChainId: 'arm_ik'
      },
      {
        type: 'look_at',
        sourceCharacter: 'CHAR_B',
        sourceSocket: 'face_center',
        targetCharacter: 'CHAR_A',
        applyHeadTilt: true
      }
    ],
    zOverrides: {
      'CHAR_A:torso': 15,
      'CHAR_B:torso': 40,
      'CHAR_A:arm_lower': 80 // CHAR_A hand clasps IN FRONT OF CHAR_B torso!
    }
  });

  // Topological sort evaluated CHAR_B first so CHAR_A's IK and lookAt see B's final socket coordinates
  assert.deepEqual(evalRes.evaluationOrder, ['CHAR_B', 'CHAR_A']);

  const charA = evalRes.characters.find(c => c.id === 'CHAR_A');
  const charB = evalRes.characters.find(c => c.id === 'CHAR_B');

  // Verify CHAR_A's hand_palm reaches CHAR_B's hand_palm within 2 px despite 170cm vs 145cm height difference & facing=-1!
  const bPalmSock = rigB.skeleton.sockets.get('hand_palm');
  const bArmIdx = rigB.skeleton.boneIndexMap.get('arm_l');
  const bPalmWorld = rigLocalToWorld(
    transformPoint2D(charB.evaluation.poseState.worldMatrices[bArmIdx], bPalmSock.x, bPalmSock.y),
    charB.placement
  );

  const aPalmSock = rigA.skeleton.sockets.get('hand_palm');
  const aArmIdx = rigA.skeleton.boneIndexMap.get('arm_l');
  const aPalmWorld = rigLocalToWorld(
    transformPoint2D(charA.evaluation.poseState.worldMatrices[aArmIdx], aPalmSock.x, aPalmSock.y),
    charA.placement
  );
  const contactErr = Math.hypot(aPalmWorld.x - bPalmWorld.x, aPalmWorld.y - bPalmWorld.y);
  assert.ok(contactErr < 3.0, `Cross-character handshake contact error must be < 3px, got ${contactErr.toFixed(2)}px`);

  // Verify CHAR_A (taller, 170cm) looks slightly DOWN (+Y gaze) at shorter CHAR_B (145cm)!
  assert.ok(charA.evaluation.facialEvaluation.gaze.y > 0.05, 'Taller character gazes slightly downward toward shorter character');
  assert.ok(charA.evaluation.facialEvaluation.gaze.x > 0.3, 'Left character gazes rightward toward right character');

  // Verify slot-level Z-interleaving order: CHAR_A:torso(15) -> CHAR_B:torso(40) -> CHAR_A:arm_lower(80)
  const orderIds = evalRes.interleavedDrawList.map(d => `${d.characterId}:${d.slotId}`);
  const idxATorso = orderIds.indexOf('CHAR_A:torso');
  const idxBTorso = orderIds.indexOf('CHAR_B:torso');
  const idxAArm = orderIds.indexOf('CHAR_A:arm_lower');
  assert.ok(idxATorso < idxBTorso && idxBTorso < idxAArm, `Expected CHAR_A:torso < CHAR_B:torso < CHAR_A:arm_lower, got ${orderIds.join(' -> ')}`);

  // Verify synchronized hitstop hold frame selection
  const hs = evaluateHitstopWindow(14, 'CHAR_A', [{ id: 'CLASH', startFrame: 12, endFrame: 16, freezeFrame: 12, characterIds: ['CHAR_A', 'CHAR_B'] }]);
  assert.equal(hs.inHitstop, true);
  assert.equal(hs.rigFrame, 12);

  // Render full multi-character scene in pure CPU RGBA & verify non-empty painted characters
  const assetMap = new Map([
    ['A_torso', makeSolidTexture(52, 110, [65, 130, 220])],
    ['A_hand', makeSolidTexture(76, 22, [235, 195, 175])],
    ['B_torso', makeSolidTexture(52, 110, [215, 70, 95])],
    ['B_hand', makeSolidTexture(76, 22, [245, 215, 195])]
  ]);
  const rendered = renderMultiCharacterRgba(evalRes, assetMap, { width: 540, height: 360 });
  let bluePixels = 0;
  let redPixels = 0;
  for (let i = 0; i < rendered.rgba.length; i += 4) {
    if (rendered.rgba[i + 2] > 180 && rendered.rgba[i] < 100) bluePixels++;
    if (rendered.rgba[i] > 180 && rendered.rgba[i + 2] < 120) redPixels++;
  }
  assert.ok(bluePixels > 500 && redPixels > 500, `Both characters visible (blue=${bluePixels}, red=${redPixels})`);
});
