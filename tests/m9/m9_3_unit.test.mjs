import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SCHEMAS,
  validateDocument,
  CelAnimationClip,
  CelXSheet,
  compileCelClip,
  compileXSheet,
  createCelClipFromSequence,
  assignDrawingToExposure,
  setExposureDuration,
  duplicateCelClip,
  AssetReadinessManager,
  SceneComposition,
  Compositor2D,
  DeterministicRenderer,
  sanitizeSvgCelMarkup,
  renderSvgMarkupForCel,
  ValidationError,
  AssetError,
  StudioError
} from '../../engine/index.js';

describe('Milestone 9.3 — Frame-by-Frame Cel Animation Engine Unit Suite', () => {
  it('M9.3A: validates additive cel_frame / cel_clip / cel_xsheet schemas & preserves legacy scenes', () => {
    assert.ok(SCHEMAS.cel_frame);
    assert.ok(SCHEMAS.cel_clip);
    assert.ok(SCHEMAS.cel_xsheet);

    const legacyScene = {
      scene_id: 'SC001',
      title: 'Legacy Unmodified Scene',
      duration_sec: 3,
      fps: 24,
      width: 1280,
      height: 720,
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC001',
        start_sec: 0,
        duration_sec: 3,
        shot_type: 'wide',
        camera_angle: 'eye_level',
        camera_movement: 'static',
        composition: {},
        lighting: {},
        atmosphere: {},
        animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'Establish'
      }],
      layers: [],
      camera: {},
      lighting: {},
      effects: {},
      audio: {}
    };
    assert.equal(validateDocument('scene', legacyScene).valid, true);

    const validClip = createCelClipFromSequence({
      clipId: 'CLIP_WALK',
      name: 'Haruto Walk',
      layerId: 'CHAR_HARUTO',
      cadence: 2,
      playbackMode: 'loop',
      frames: [
        { drawingId: 'DRW_A', src: 'frames/f01.png' },
        { drawingId: 'DRW_B', src: 'frames/f02.png', exposureFrames: 3 },
        { drawingId: 'DRW_A', src: 'frames/f01.png', hold: true } // drawing reuse
      ]
    });
    assert.equal(validateDocument('cel_clip', validClip).valid, true);

    const validXSheet = {
      xsheetId: 'XS_SC001',
      fps: 24,
      tracks: [
        {
          trackId: 'TRK_CHAR',
          layerId: 'CHAR_HARUTO',
          layerOrder: 10,
          clips: [validClip]
        }
      ]
    };
    assert.equal(validateDocument('cel_xsheet', validXSheet).valid, true);

    // Scene with attached xsheet also validates cleanly
    const sceneWithXSheet = { ...legacyScene, xsheet: validXSheet };
    assert.equal(validateDocument('scene', sceneWithXSheet).valid, true);

    // Reject empty exposures & negative duration/exposure & duplicate clipIds
    assert.throws(
      () => validateDocument('cel_clip', { clipId: 'BAD_EMPTY', exposures: [] }),
      ValidationError
    );
    assert.throws(
      () => validateDocument('cel_clip', { clipId: 'BAD_NEG', exposures: [{ drawingId: 'D1', exposureFrames: 0 }] }),
      ValidationError
    );
    assert.throws(
      () => validateDocument('cel_xsheet', {
        xsheetId: 'XS_DUP',
        clips: [validClip, { ...validClip }]
      }),
      ValidationError
    );
  });

  it('M9.3A: evaluates 1s/2s/3s exposure cadences, hold frames, loop modes & arbitrary-frame determinism', () => {
    // 1s cadence
    const clip1s = compileCelClip({
      clipId: 'C1S',
      cadence: 1,
      exposures: [
        { drawingId: 'D1', svgGroupId: 'cel_1' },
        { drawingId: 'D2', svgGroupId: 'cel_2' },
        { drawingId: 'D3', svgGroupId: 'cel_3' }
      ]
    });
    assert.equal(clip1s.getClipDurationFrames(), 3);
    assert.equal(clip1s.getActiveCel(0).drawingId, 'D1');
    assert.equal(clip1s.getActiveCel(1).drawingId, 'D2');
    assert.equal(clip1s.getActiveCel(2).drawingId, 'D3');
    assert.equal(clip1s.getActiveCel(3), null);

    // 2s cadence with hold + 3s override
    const clip2s3s = compileCelClip({
      clipId: 'C2S3S',
      startFrame: 10,
      cadence: 2,
      playbackMode: 'once',
      exposures: [
        { drawingId: 'KEY_01', src: 'k1.png' },                 // frames 10, 11 (2s)
        { drawingId: 'KEY_02', src: 'k2.png', exposureFrames: 3 }, // frames 12, 13, 14 (3s)
        { drawingId: 'KEY_01', src: 'k1.png', hold: true }      // frames 15, 16 (drawing reuse + hold)
      ]
    });
    assert.equal(clip2s3s.getClipDurationFrames(), 7);
    assert.equal(clip2s3s.evaluateAtFrame(9).active, false);
    assert.equal(clip2s3s.getExposureAtFrame(9), null);
    assert.equal(clip2s3s.evaluateAtFrame(10).drawingId, 'KEY_01');
    assert.equal(clip2s3s.getExposureAtFrame(10).isHold, false);
    assert.equal(clip2s3s.getExposureAtFrame(11).isHold, true);
    assert.equal(clip2s3s.getExposureAtFrame(11).frameInExposure, 1);
    assert.equal(clip2s3s.getActiveCel(14).drawingId, 'KEY_02');
    assert.equal(clip2s3s.getExposureAtFrame(14).durationFrames, 3);
    assert.equal(clip2s3s.getExposureAtFrame(15).isHold, true);
    assert.equal(clip2s3s.getActiveCel(16).src, 'k1.png');
    assert.equal(clip2s3s.evaluateAtFrame(17).active, false);

    // Loop mode vs Clamp mode vs Ping-pong mode + out-of-order determinism
    const loopClip = new CelAnimationClip({
      clipId: 'LOOP_2S',
      cadence: 2,
      playbackMode: 'loop',
      durationFrames: 12,
      exposures: [
        { drawingId: 'A', src: 'a.png' },
        { drawingId: 'B', src: 'b.png' }
      ]
    });
    // naturalDuration=4; frame 5 -> localFrame=5 -> seqFrame=1 -> drawing 'A' hold
    assert.deepEqual(loopClip.evaluateAtFrame(5), loopClip.evaluateAtFrame(5));
    const at7First = loopClip.evaluateAtFrame(7);
    const at0Mid = loopClip.evaluateAtFrame(0);
    const at7Second = loopClip.evaluateAtFrame(7);
    assert.deepEqual(at7First, at7Second);
    assert.equal(at0Mid.drawingId, 'A');
    assert.equal(at7First.drawingId, 'B');
    assert.equal(at7First.cycleIndex, 1);

    const clampClip = new CelAnimationClip({
      clipId: 'CLAMP_1S',
      cadence: 1,
      playbackMode: 'clamp',
      durationFrames: 6,
      exposures: [
        { drawingId: 'IN_01', src: '1.png' },
        { drawingId: 'END_HOLD', src: '2.png' }
      ]
    });
    assert.equal(clampClip.getActiveCel(4).drawingId, 'END_HOLD');
    assert.equal(clampClip.getActiveCel(5).drawingId, 'END_HOLD');
    assert.equal(clampClip.getActiveCel(6), null);

    // Ping-pong over 3 single-frame cels: 0,1,2,1,0,1
    const pingClip = new CelAnimationClip({
      clipId: 'PP',
      cadence: 1,
      playbackMode: 'ping_pong',
      durationFrames: 6,
      exposures: [
        { drawingId: 'F0' },
        { drawingId: 'F1' },
        { drawingId: 'F2' }
      ]
    });
    assert.deepEqual([0, 1, 2, 3, 4, 5].map(f => pingClip.getActiveCel(f).drawingId), ['F0', 'F1', 'F2', 'F1', 'F0', 'F1']);

    // Invalid frames fail safely
    assert.throws(() => loopClip.evaluateAtFrame(-1), ValidationError);
    assert.throws(() => loopClip.evaluateAtFrame(1.5), ValidationError);
    assert.throws(() => loopClip.evaluateAtFrame(NaN), ValidationError);
  });

  it('M9.3A: edits X-sheet exposures & duplicates clips sharing asset refs without duplication', () => {
    const xsheetSpec = {
      xsheetId: 'XS_EDIT',
      fps: 24,
      tracks: [
        {
          trackId: 'T_CHAR',
          layerId: 'CHAR_MAIN',
          layerOrder: 5,
          clips: [
            createCelClipFromSequence({
              clipId: 'CLIP_MAIN',
              cadence: 2,
              frames: [
                { drawingId: 'POSE_IDLE', assetId: 'AST_IDLE_01', src: 'poses/idle.png' },
                { drawingId: 'POSE_RUN', assetId: 'AST_RUN_01', src: 'poses/run.png' }
              ]
            })
          ]
        }
      ]
    };

    // Edit exposure duration from 2 -> 4 frames
    let sheet = setExposureDuration(xsheetSpec, { clipId: 'CLIP_MAIN', exposureIndex: 0, exposureFrames: 4 });
    assert.equal(sheet.getClipDurationFrames('CLIP_MAIN'), 6);
    assert.equal(sheet.getActiveCel(3, 'CHAR_MAIN').drawingId, 'POSE_IDLE');
    assert.equal(sheet.getActiveCel(4, 'CHAR_MAIN').drawingId, 'POSE_RUN');

    // Reassign drawing on exposure 1
    sheet = assignDrawingToExposure(xsheetSpec, {
      clipId: 'CLIP_MAIN',
      exposureIndex: 1,
      drawingId: 'POSE_JUMP',
      src: 'poses/jump.png'
    });
    assert.equal(sheet.getActiveCel(4, 'CHAR_MAIN').drawingId, 'POSE_JUMP');
    assert.equal(sheet.getActiveCel(4, 'CHAR_MAIN').src, 'poses/jump.png');

    // Duplicate clip without duplicating underlying asset references
    const cloned = duplicateCelClip(xsheetSpec, {
      sourceClipId: 'CLIP_MAIN',
      newClipId: 'CLIP_ECHO',
      startFrame: 6
    });
    assert.equal(cloned.exposures[0].src, 'poses/idle.png');
    assert.equal(cloned.exposures[0].assetId, 'AST_IDLE_01');
    const compiled = compileXSheet(xsheetSpec);
    assert.equal(compiled.getClipDurationFrames(), 12);
    assert.equal(compiled.getActiveCel(6, 'CHAR_MAIN').clipId, 'CLIP_ECHO');
    assert.equal(compiled.getActiveCel(10, 'CHAR_MAIN').drawingId, 'POSE_JUMP');
  });

  it('M9.3B: sliding-window preloader handles 36+ PNG frames under bounded cache with pinned BG & race safety', async () => {
    const loads = [];
    const evictions = [];
    const scene = {
      scene_id: 'SC93B',
      title: '36-frame Cel Window Test',
      duration_sec: 1.5, // 36 frames @ 24fps
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC93B',
        start_sec: 0,
        duration_sec: 1.5,
        shot_type: 'wide',
        camera_angle: 'eye_level',
        camera_movement: 'static',
        composition: {},
        lighting: {},
        atmosphere: {},
        animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'Sliding window test',
        layers: [
          { id: 'bg_plate', type: 'background_plate', src: 'bg_rooftop.png', zIndex: 0 }
        ],
        xsheet: {
          xsheetId: 'XS_36',
          fps: 24,
          clips: [
            createCelClipFromSequence({
              clipId: 'CEL_RUN_36',
              cadence: 1,
              playbackMode: 'once',
              frames: Array.from({ length: 36 }, (_, i) => ({
                drawingId: `RUN_${String(i + 1).padStart(2, '0')}`,
                src: `cels/run_${String(i + 1).padStart(2, '0')}.png`
              }))
            })
          ]
        }
      }],
      layers: [],
      camera: {},
      lighting: {},
      effects: {},
      audio: {}
    };

    const comp = new SceneComposition(scene, {
      forceWebGLFallback: true,
      maxCacheEntries: 8,
      lookaheadFrames: 2,
      onAssetEvict: (rec) => evictions.push(rec.assetId),
      imageLoader: async (src) => {
        loads.push(src);
        await new Promise(r => setTimeout(r, 2));
        return { naturalWidth: 320, naturalHeight: 180, src, complete: true };
      }
    });

    // waitUntilReady MUST NOT load all 37 images upfront!
    const initReport = await comp.waitUntilReady();
    assert.ok(initReport.ready <= 8, `Expected bounded initial load <= 8, got ${initReport.ready}`);
    assert.ok(initReport.pending >= 28, `Expected deferred pending cel frames, got ${initReport.pending}`);
    assert.equal(comp.assetLoader.getStatus('bg_rooftop.png').pinned, true);
    assert.equal(comp.assetLoader.getStatus('bg_rooftop.png').status, 'ready');

    // Step across all 36 frames and seek back to frame 0 deterministically
    for (let f = 0; f < 36; f++) {
      await comp.prepareAtFrame(f, { awaitLookahead: true });
      const evalState = comp.evaluateAtFrame(f, { strictAssetReadiness: true });
      assert.equal(evalState.frameIndex, f);
      // BG must ALWAYS stay pinned and never get evicted
      assert.equal(comp.assetLoader.hasCached('bg_rooftop.png'), true);
      assert.ok(comp.assetLoader.getCacheStats().size <= 8);
    }

    assert.ok(evictions.length >= 20, `Expected LRU evictions across 36 frames, got ${evictions.length}`);
    assert.ok(!evictions.includes('bg_rooftop.png'), 'Pinned background must never be evicted');

    // Rapid non-sequential overlapping seeks should resolve cleanly without corrupting active frame
    await Promise.all([
      comp.prepareAtFrame(2),
      comp.prepareAtFrame(25),
      comp.prepareAtFrame(12)
    ]);
    await comp.prepareAtFrame(12, { awaitLookahead: true });
    const seekBack = comp.evaluateAtFrame(12, { strictAssetReadiness: true });
    assert.equal(seekBack.planes.find(p => p.clipId === 'CEL_RUN_36').drawingId, 'RUN_13');
    assert.ok(comp.assetLoader.getCacheStats().estimatedBytes > 0);
    comp.dispose();
  });

  it('M9.3C: enforces secure external Character Vault path confinement, symlink escape blocking & Haruto integrity', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m93c_'));
    const externalProj = path.join(tmp, 'external_proj');
    const outsideSecret = path.join(tmp, 'outside_secret.png');
    const fakeVault = path.join(tmp, 'vault');
    const vaultChar = path.join(fakeVault, 'characters', 'CHAR_TEST');
    fs.mkdirSync(path.join(externalProj, 'production'), { recursive: true });
    fs.mkdirSync(path.join(vaultChar, 'poses'), { recursive: true });

    const miniPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+4fQAAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(outsideSecret, miniPng);
    const validPose = path.join(vaultChar, 'poses', 'standing.png');
    fs.writeFileSync(validPose, miniPng);
    const symlinkEscape = path.join(vaultChar, 'poses', 'escape_link.png');
    fs.symlinkSync(outsideSecret, symlinkEscape);

    const studioVault = path.resolve('vault');
    fs.writeFileSync(path.join(externalProj, 'production', 'project.json'), JSON.stringify({
      projectId: 'ext_proj_vault',
      title: 'External Vault Test',
      width: 640,
      height: 360,
      fps: 24,
      vaultRoot: fakeVault
    }));

    const renderer = new DeterministicRenderer({ projectRoot: externalProj, vaultRoot: fakeVault });
    // Valid Vault URI resolves to /__vault__/...
    const resolvedUri = renderer._resolveDiskOrUrlSource({ src: 'vault://CHAR_TEST/poses/standing.png' });
    assert.equal(resolvedUri, '/__vault__/characters/CHAR_TEST/poses/standing.png');

    // Valid relative Vault path also resolves
    const resolvedRel = renderer._resolveDiskOrUrlSource({ src: 'characters/CHAR_TEST/poses/standing.png' });
    assert.equal(resolvedRel, '/__vault__/characters/CHAR_TEST/poses/standing.png');

    // Traversal & backslash attempts throw PATH_TRAVERSAL
    assert.throws(
      () => renderer._resolveDiskOrUrlSource({ src: 'vault://../../outside_secret.png' }),
      err => err instanceof StudioError && err.code === 'PATH_TRAVERSAL'
    );
    assert.throws(
      () => renderer._resolveDiskOrUrlSource({ src: 'vault://CHAR_TEST\\poses\\standing.png' }),
      err => err instanceof StudioError && err.code === 'PATH_TRAVERSAL'
    );
    assert.throws(
      () => renderer._resolveDiskOrUrlSource({ src: '../outside_secret.png' }),
      err => err instanceof StudioError && err.code === 'PATH_TRAVERSAL'
    );

    // Symlink escape inside vaultRoot fails loudly!
    assert.throws(
      () => renderer._resolveDiskOrUrlSource({ src: 'vault://CHAR_TEST/poses/escape_link.png' }),
      err => err instanceof AssetError && err.code === 'SYMLINK_OUTSIDE_VAULT'
    );

    // Missing Vault asset throws MISSING_RUNTIME_ASSET
    assert.throws(
      () => renderer._resolveDiskOrUrlSource({ src: 'vault://CHAR_TEST/poses/missing.png' }),
      err => err instanceof AssetError && err.code === 'MISSING_RUNTIME_ASSET'
    );

    // Start renderer's HTTP server only (without Chromium needed) to verify live /__vault__/ HTTP confinement
    await renderer._startServer();
    try {
      const okRes = await fetch(`${renderer._baseUrl}/__vault__/characters/CHAR_TEST/poses/standing.png`);
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('content-type'), 'image/png');

      // HTTP raw traversal (%2f avoids client URL dot-collapse) & symlink escape MUST be 403 Forbidden
      const travRes = await fetch(`${renderer._baseUrl}/__vault__/characters/CHAR_TEST/poses/..%2f..%2f..%2foutside_secret.png`);
      assert.equal(travRes.status, 403);
      const symRes = await fetch(`${renderer._baseUrl}/__vault__/characters/CHAR_TEST/poses/escape_link.png`);
      assert.equal(symRes.status, 403);
      const extRes = await fetch(`${renderer._baseUrl}/__vault__/characters/CHAR_TEST/poses/script.js`);
      assert.equal(extRes.status, 403);
    } finally {
      if (renderer._server) {
        renderer._server.closeAllConnections?.();
        await new Promise(r => renderer._server.close(r));
        renderer._server = null;
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }

    // Also confirm Haruto real vault file resolves cleanly from an external project
    if (fs.existsSync(path.join(studioVault, 'characters', 'CHAR_HARUTO', 'poses', 'standing.png'))) {
      const harutoRenderer = new DeterministicRenderer({ projectRoot: externalProj, vaultRoot: studioVault });
      assert.equal(
        harutoRenderer._resolveDiskOrUrlSource({ src: 'vault://CHAR_HARUTO/poses/standing.png' }),
        '/__vault__/characters/CHAR_HARUTO/poses/standing.png'
      );
    }
  });

  it('M9.3D: sanitizes SVG cel markup, switches exclusive <g data-cel-id> groups, and drives Compositor2D cel layers', () => {
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
      <g data-cel-id="pose_a"><circle cx="50" cy="50" r="20" fill="#4cc9f0"/></g>
      <g data-cel-id="pose_b"><rect x="30" y="30" width="40" height="40" fill="#f72585"/></g>
    </svg>`;

    const sanitized = sanitizeSvgCelMarkup(rawSvg);
    assert.deepEqual(sanitized.celIds, ['pose_a', 'pose_b']);

    const celA = renderSvgMarkupForCel(rawSvg, 'pose_a');
    assert.ok(celA.includes('data-cel-id="pose_a" data-cel-active="true" display="inline"'));
    assert.ok(celA.includes('data-cel-id="pose_b" data-cel-active="false" display="none"'));

    const celB = renderSvgMarkupForCel(rawSvg, 'pose_b');
    assert.ok(celB.includes('data-cel-id="pose_a" data-cel-active="false" display="none"'));
    assert.ok(celB.includes('data-cel-id="pose_b" data-cel-active="true" display="inline"'));

    assert.throws(() => renderSvgMarkupForCel(rawSvg, 'missing_pose'), AssetError);

    // Reject unsafe SVG injection
    assert.throws(
      () => sanitizeSvgCelMarkup('<svg><script>alert(1)</script><g data-cel-id="x"/></svg>'),
      err => err instanceof AssetError && err.code === 'UNSAFE_SVG_CEL'
    );
    assert.throws(
      () => sanitizeSvgCelMarkup('<svg><g data-cel-id="x" onclick="steal()"/></svg>'),
      err => err instanceof AssetError && err.code === 'UNSAFE_SVG_CEL'
    );
    assert.throws(
      () => sanitizeSvgCelMarkup('<svg><foreignObject><body/></foreignObject></svg>'),
      err => err instanceof AssetError && err.code === 'UNSAFE_SVG_CEL'
    );
    assert.throws(
      () => sanitizeSvgCelMarkup('<svg><image href="https://evil.example/x.png"/></svg>'),
      err => err instanceof AssetError && err.code === 'UNSAFE_SVG_CEL'
    );

    // Compositor2D cel_sequence + svg_cel evaluation determinism
    const comp = new Compositor2D({
      width: 640,
      height: 360,
      fps: 24,
      layers: [{
        id: 'svg_haruto',
        type: 'svg_cel',
        svgContent: rawSvg,
        celClip: {
          clipId: 'SVG_CLIP',
          cadence: 2,
          exposures: [
            { drawingId: 'D1', svgGroupId: 'pose_a' },
            { drawingId: 'D2', svgGroupId: 'pose_b' }
          ]
        }
      }]
    });
    const f0 = comp.evaluateLayers(0, { fps: 24, frameIndex: 0 });
    const f1 = comp.evaluateLayers(1 / 24, { fps: 24, frameIndex: 1 });
    const f2 = comp.evaluateLayers(2 / 24, { fps: 24, frameIndex: 2 });
    const f4 = comp.evaluateLayers(4 / 24, { fps: 24, frameIndex: 4 });

    assert.equal(f0[0].svgGroupId, 'pose_a');
    assert.equal(f1[0].svgGroupId, 'pose_a');
    assert.equal(f1[0].celIsHold, true);
    assert.equal(f2[0].svgGroupId, 'pose_b');
    assert.equal(f4[0].visible, false);
    assert.equal(f4[0].celActive, false);
  });
});
