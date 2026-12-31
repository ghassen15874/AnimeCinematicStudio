import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CURRENT_SCHEMA_VERSIONS,
  migrateDocument,
  validateDocument,
  createKeyframesTrack,
  initCharacterPack,
  prepareCharacterAsset,
  publishCharacterVersion,
  resolveVaultAssetRef,
  resolveKinematicHierarchy,
  inspectBorderPadding,
  detectInternalJointInkRings,
  auditCharacterArtContract,
  Compositor2D,
  buildLayerDrawList,
  CommandHistory,
  createProject,
  registerScene,
  encodePngRgba,
  decodePngRgba,
  DeterministicRenderer
} from '../../engine/index.js';
import { StudioWorkspaceController } from '../../studio/server/studio-server.js';

function makeSolidPartPng(w, h, color, { pad = 4, drawJointRing = false } = {}) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = pad; y < h - pad; y++) {
    for (let x = pad; x < w - pad; x++) {
      const o = (y * w + x) * 4;
      const inRing = drawJointRing && Math.abs(y - h / 2) <= 2 && x > pad + 4 && x < w - pad - 4;
      if (inRing) {
        rgba[o] = 16; rgba[o + 1] = 20; rgba[o + 2] = 30; rgba[o + 3] = 255;
      } else {
        rgba[o] = color[0]; rgba[o + 1] = color[1]; rgba[o + 2] = color[2]; rgba[o + 3] = 255;
      }
    }
  }
  return { width: w, height: h, rgba, buf: encodePngRgba(w, h, rgba) };
}

describe('Milestone 9.4.2 — Schema Versioning, Immutable Vault Publishing, Art Contract, DrawList & Undo/Redo', () => {
  it('supports schemaVersion normalization & exact integer-frame keyframes alongside legacy t', () => {
    assert.ok(CURRENT_SCHEMA_VERSIONS.project >= 1 && CURRENT_SCHEMA_VERSIONS.scene >= 1);
    const legacy = { projectId: 'demo_01', title: 'Legacy', width: 1280, height: 720, fps: 24, aspectRatio: '16:9', codec: 'h264', colorSpace: 'bt709', activeSceneOrder: [] };
    const migrated = migrateDocument('project', legacy);
    assert.equal(migrated.schemaVersion, CURRENT_SCHEMA_VERSIONS.project);
    assert.equal(validateDocument('project', migrated).valid, true);

    const track = createKeyframesTrack([
      { frame: 0, value: 10 },
      { frame: 12, value: 110 }
    ], { fps: 24 });
    assert.equal(track.evaluateAtFrame(6, 24), 60);
    assert.equal(track.evaluateAtFrame(12, 24), 110);
  });

  it('audits border padding & catches baked interior joint ink rings on deformable parts via Art Contract', () => {
    const cleanLimb = makeSolidPartPng(40, 120, [90, 130, 190], { pad: 4, drawJointRing: false });
    const ringLimb = makeSolidPartPng(40, 120, [90, 130, 190], { pad: 0, drawJointRing: true });

    assert.equal(inspectBorderPadding(cleanLimb, { minPaddingPx: 2 }).passed, true);
    assert.equal(inspectBorderPadding(ringLimb, { minPaddingPx: 2 }).passed, false);
    assert.equal(detectInternalJointInkRings(cleanLimb).hasSuspectedJointRing, false);
    assert.equal(detectInternalJointInkRings(ringLimb).hasSuspectedJointRing, true);

    const charDoc = {
      character_id: 'CHAR_SYNTH_CONTRACT',
      parts: {
        clean_arm: { filePath: 'parts/clean_arm.png', deformType: 'mesh_dqs' },
        bad_arm: { filePath: 'parts/bad_arm.png', deformType: 'mesh_dqs' }
      }
    };
    const report = auditCharacterArtContract(charDoc, new Map([
      ['clean_arm', cleanLimb],
      ['bad_arm', ringLimb]
    ]));
    assert.equal(report.contractPassed, false);
    assert.equal(report.errorCount, 1);
    assert.ok(report.issues.some(i => i.partId === 'bad_arm' && i.code === 'BAKED_JOINT_INK_RING'));
    assert.ok(report.issues.some(i => i.partId === 'bad_arm' && i.code === 'INSUFFICIENT_BORDER_PADDING'));
  });

  it('publishes immutable CHAR@v001 snapshots, pins vault:// refs in Chromium, and detects snapshot tampering', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m942_pub_'));
    const vaultRoot = path.join(tmp, 'vault');
    const rawDir = path.join(tmp, 'raw');
    const projRoot = path.join(tmp, 'proj');
    fs.mkdirSync(rawDir, { recursive: true });

    let renderer = null;
    try {
      initCharacterPack(vaultRoot, { character_id: 'CHAR_BOT_ALPHA', name: 'Synth Bot Alpha' });

      const v1Png = makeSolidPartPng(96, 96, [80, 175, 230], { pad: 6 });
      const v2Png = makeSolidPartPng(96, 96, [235, 85, 85], { pad: 6 });
      fs.writeFileSync(path.join(rawDir, 'badge.png'), v1Png.buf);
      fs.writeFileSync(path.join(rawDir, 'plate.png'), makeSolidPartPng(120, 120, [40, 60, 110], { pad: 6 }).buf);
      fs.writeFileSync(path.join(rawDir, 'bg.png'), encodePngRgba(320, 180, (() => {
        const a = new Uint8ClampedArray(320 * 180 * 4);
        for (let i = 0; i < a.length; i += 4) { a[i] = 18; a[i + 1] = 24; a[i + 2] = 36; a[i + 3] = 255; }
        return a;
      })()));

      for (const view of ['front', 'side', 'back', 'three_quarter']) {
        prepareCharacterAsset(vaultRoot, 'CHAR_BOT_ALPHA', { id: view, group: 'turnarounds', sourceRelOrAbs: path.join(rawDir, 'plate.png'), keyMode: 'none' });
      }
      for (const exp of ['neutral', 'happy', 'angry', 'sad', 'surprised']) {
        prepareCharacterAsset(vaultRoot, 'CHAR_BOT_ALPHA', { id: exp, group: 'expressions', sourceRelOrAbs: path.join(rawDir, 'plate.png'), keyMode: 'none' });
      }
      prepareCharacterAsset(vaultRoot, 'CHAR_BOT_ALPHA', { id: 'badge', group: 'parts', sourceRelOrAbs: path.join(rawDir, 'badge.png'), keyMode: 'none' });

      const pub1 = publishCharacterVersion(vaultRoot, 'CHAR_BOT_ALPHA', { notes: 'Initial blue badge' });
      assert.equal(pub1.versionTag, 'v001');
      assert.ok(fs.existsSync(path.join(pub1.publishDir, 'manifest.json')));

      // Mutate draft part to RED v2 — published @v001 must remain immutable & render BLUE in Chromium!
      fs.writeFileSync(path.join(rawDir, 'badge.png'), v2Png.buf);
      prepareCharacterAsset(vaultRoot, 'CHAR_BOT_ALPHA', { id: 'badge', group: 'parts', sourceRelOrAbs: path.join(rawDir, 'badge.png'), keyMode: 'none' });

      const pinnedRef = resolveVaultAssetRef(vaultRoot, 'vault://CHAR_BOT_ALPHA@v001/parts/badge.png');
      assert.equal(pinnedRef.versionTag, 'v001');

      createProject(projRoot, { projectId: 'pin_test', title: 'Pin Test', width: 320, height: 180, fps: 24 });
      fs.mkdirSync(path.join(projRoot, 'assets'), { recursive: true });
      fs.copyFileSync(path.join(rawDir, 'bg.png'), path.join(projRoot, 'assets', 'bg.png'));

      registerScene(projRoot, {
        scene_id: 'SC001',
        title: 'Version Pin Test',
        duration_sec: 1,
        fps: 24,
        width: 320,
        height: 180,
        camera: {},
        lighting: {},
        effects: {},
        audio: {},
        layers: [],
        shots: [{
          shot_id: 'SH001',
          scene_id: 'SC001',
          start_sec: 0,
          duration_sec: 1,
          shot_type: 'medium',
          camera_angle: 'eye_level',
          camera_movement: 'static',
          composition: { framing: 'center' },
          lighting: {},
          atmosphere: {},
          animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 },
          audio: { cues: [] },
          emotional_purpose: 'Verify v001 immutable blue badge stays blue',
          layers: [
            { id: 'bg', type: 'background_plate', src: 'assets/bg.png', depthZ: 0 },
            { id: 'badge_pinned', type: 'character_art', src: 'vault://CHAR_BOT_ALPHA@v001/parts/badge.png', boxWidth: 100, boxHeight: 100 }
          ]
        }]
      });

      renderer = new DeterministicRenderer({ projectRoot: projRoot, vaultRoot, width: 320, height: 180, fps: 24, outputDir: path.join(projRoot, 'out') });
      await renderer.initialize();
      await renderer.prepare('SC001');
      const f0 = await renderer.renderFrame(0);
      assert.equal(f0.qc.status, 'pass');
      const dec = decodePngRgba(f0.pngBuffer);
      const midOff = (Math.floor(dec.height / 2) * dec.width + Math.floor(dec.width / 2)) * 4;
      assert.ok(dec.rgba[midOff + 2] > dec.rgba[midOff] + 40, `Expected pinned v001 badge to stay blue, got rgb(${dec.rgba[midOff]},${dec.rgba[midOff+1]},${dec.rgba[midOff+2]})`);

      // Tamper with immutable file on disk -> resolveVaultAssetRef MUST reject with PUBLISHED_HASH_MISMATCH
      fs.writeFileSync(pinnedRef.abs, v2Png.buf);
      assert.throws(() => resolveVaultAssetRef(vaultRoot, 'vault://CHAR_BOT_ALPHA@v001/parts/badge.png'), err => err.code === 'PUBLISHED_HASH_MISMATCH');
    } finally {
      if (renderer) await renderer.dispose();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('delegates affine propagation to Skeleton2D, extracts generic DrawList, and supports Studio CommandHistory Undo/Redo', () => {
    const affineRes = resolveKinematicHierarchy([
      { id: 'root', parent: null, offset: { x: 100, y: 100 }, rotationDeg: 90 },
      { id: 'child', parent: 'root', offset: { x: 50, y: 0 }, rotationDeg: 0 }
    ], { x: 0, y: 0 }, { affinePropagation: true });
    assert.ok(Math.abs(affineRes[1].worldX - 100) < 1e-6 && Math.abs(affineRes[1].worldY - 150) < 1e-6);

    const comp = new Compositor2D({
      width: 640,
      height: 360,
      layers: [
        { id: 'bg', type: 'background_plate', src: 'bg.png', zIndex: 1 },
        {
          id: 'rig',
          type: 'character_rig_2d',
          zIndex: 5,
          rigSpec: {
            rigId: 'DL_RIG',
            skeleton: { bones: [{ id: 'b0', parent: null, x: 50, y: 50 }] },
            slots: [{ slotId: 'body', boneId: 'b0', src: 'body.png', width: 40, height: 60 }]
          }
        }
      ]
    });
    const evalLayers = comp.evaluateLayers(0, { frameIndex: 0 });
    const drawList = buildLayerDrawList(evalLayers, { width: 640, height: 360 });
    assert.equal(drawList.length, 2);
    assert.equal(drawList[0].kind, 'sprite');
    assert.equal(drawList[1].kind, 'sprite');
    assert.equal(drawList[1].slotId, 'body');

    // Studio CommandHistory undo/redo round-trip on live EDL
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m942_hist_'));
    try {
      createProject(tmp, { projectId: 'hist_proj', title: 'History Test', width: 640, height: 360, fps: 24 });
      registerScene(tmp, {
        scene_id: 'SC001',
        title: 'S1',
        duration_sec: 2,
        fps: 24,
        width: 640,
        height: 360,
        camera: {}, lighting: {}, effects: {}, audio: {}, layers: [],
        shots: [{
          shot_id: 'SH001', scene_id: 'SC001', start_sec: 0, duration_sec: 2,
          shot_type: 'wide', camera_angle: 'eye_level', camera_movement: 'static',
          composition: {}, lighting: {}, atmosphere: {}, animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 }, audio: { cues: [] }, emotional_purpose: 'Test', layers: []
        }]
      });
      const ctrl = new StudioWorkspaceController({ workspaceRoot: tmp, projectRoot: tmp });
      const origTotal = ctrl.loadEdlData().totalFrames;
      assert.equal(origTotal, 48);

      ctrl.mutateEdl({ action: 'trim_clip', clipId: 'CLIP_001', inFrame: 0, outFrame: 24 });
      assert.equal(ctrl.loadEdlData().totalFrames, 24);
      assert.equal(ctrl.history.canUndo(), true);

      ctrl.history.undo();
      assert.equal(ctrl.loadEdlData().totalFrames, 48);
      assert.equal(ctrl.history.canRedo(), true);

      ctrl.history.redo();
      assert.equal(ctrl.loadEdlData().totalFrames, 24);

      const standaloneHist = new CommandHistory();
      let counter = 0;
      standaloneHist.execute({ label: 'inc', execute: () => { counter += 5; }, undo: () => { counter -= 5; } });
      assert.equal(counter, 5);
      standaloneHist.undo();
      assert.equal(counter, 0);
      standaloneHist.redo();
      assert.equal(counter, 5);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
