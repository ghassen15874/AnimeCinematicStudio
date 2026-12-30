import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMAS,
  validateDocument,
  frameToTime,
  timeToFrame,
  quantizeFrameCadence,
  evaluateFrameTime,
  solveCubicBezierY,
  createKeyframesTrack,
  Compositor2D,
  resolveAtlasFrameRect,
  validateAtlasRect,
  AssetReadinessManager,
  DEFAULT_CEL_LRU_CAPACITY,
  ValidationError,
  AssetError
} from '../../engine/index.js';

describe('Milestone 9.1 — Additive Schemas, Anime Timing, Dead Hooks & Bounded LRU Cache', () => {
  it('SCHEMA: preserves legacy M1-M8 documents while validating new M9.1 metadata and rejecting malformed inputs', () => {
    // Legacy project & scene without ANY new M9.1 fields must pass cleanly
    const legacyProject = {
      projectId: 'legacy_proj_01',
      title: 'Legacy Project',
      width: 1920,
      height: 1080,
      fps: 24,
      aspectRatio: '16:9',
      codec: 'h264',
      colorSpace: 'bt709',
      activeSceneOrder: ['SC001']
    };
    assert.equal(validateDocument('project', legacyProject).valid, true);

    const legacyScene = {
      scene_id: 'SC001',
      title: 'Legacy Static Scene',
      duration_sec: 4,
      fps: 24,
      width: 1920,
      height: 1080,
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC001',
        start_sec: 0,
        duration_sec: 4,
        shot_type: 'wide',
        camera_angle: 'eye_level',
        camera_movement: 'static',
        composition: {},
        character_positioning: [{ character_id: 'CHAR_HERO', x: 100, y: 50 }],
        lighting: {},
        atmosphere: {},
        animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'Establish'
      }],
      layers: [{ id: 'bg', role: 'sky' }],
      camera: {}, lighting: {}, effects: {}, audio: {}
    };
    assert.equal(validateDocument('scene', legacyScene).valid, true);

    // Valid M9.1 schemas
    assert.equal(validateDocument('atlas_rect', { x: 0, y: 128, width: 128, height: 128, pivotX: 0.5, pivotY: 0.9, expression: 'happy', pose: 'jump' }).valid, true);
    assert.equal(validateDocument('sprite_atlas', { frameWidth: 128, frameHeight: 128, cols: 4, rows: 2, count: 8, pivot: { x: 0.5, y: 0.5 } }).valid, true);
    assert.equal(validateDocument('animation_eval', { frameIndex: 12, frameRate: 24, interpolation: 'cubic_bezier', exposureCadence: 2, cubicBezier: [0.42, 0, 0.58, 1] }).valid, true);
    assert.equal(validateDocument('character_animation', { expression: 'determined', pose: 'slash', spriteFrame: 2, exposureCadence: 2 }).valid, true);

    // Malformed atlas rectangles, pivots, frame indices, NaN, Infinity, bad timing
    assert.throws(() => validateDocument('atlas_rect', { x: -1, y: 0, width: 64, height: 64 }), ValidationError);
    assert.throws(() => validateDocument('atlas_rect', { x: 0, y: 0, width: 0, height: 64 }), ValidationError);
    assert.throws(() => validateDocument('atlas_rect', { x: 0, y: 0, width: 64, height: 64, pivotX: 1.5 }), ValidationError);
    assert.throws(() => validateDocument('animation_eval', { frameIndex: -1, frameRate: 24, interpolation: 'stepped' }), ValidationError);
    assert.throws(() => validateDocument('animation_eval', { frameIndex: 0, frameRate: 24, interpolation: 'cubic_bezier', cubicBezier: [1.2, 0, 0.5, 1] }), ValidationError);
    assert.throws(() => validateDocument('animation_eval', { frameIndex: 0, frameRate: 24, interpolation: 'linear', deterministicTimeSec: Number.NaN }), ValidationError);

    const badScene = structuredClone(legacyScene);
    badScene.shots[0].character_positioning[0] = {
      character_id: 'CHAR_HERO',
      spriteFrame: -3,
      exposureCadence: 4,
      keyframes: [{ t: Number.POSITIVE_INFINITY, value: { x: 10 } }]
    };
    assert.throws(() => validateDocument('scene', badScene), ValidationError);
    assert.ok(SCHEMAS.sprite_atlas && SCHEMAS.atlas_rect && SCHEMAS.animation_eval && SCHEMAS.character_animation);
  });

  it('TIMELINE: verifies deterministic stepped, hold, 1s/2s/3s exposures, cubic Bezier, boundaries & empty/single timelines', () => {
    // 1s / 2s / 3s quantization at 24fps (exact integer boundaries, zero off-by-one)
    assert.equal(quantizeFrameCadence(0, 2), 0);
    assert.equal(quantizeFrameCadence(1, 2), 0);
    assert.equal(quantizeFrameCadence(2, 2), 2);
    assert.equal(quantizeFrameCadence(3, 2), 2);
    assert.equal(quantizeFrameCadence(5, 3), 3);
    assert.equal(quantizeFrameCadence(6, 3), 6);
    assert.throws(() => quantizeFrameCadence(-1, 2), ValidationError);
    assert.throws(() => quantizeFrameCadence(0, 4), ValidationError);

    const fInfo = evaluateFrameTime(5, 24, 2);
    assert.equal(fInfo.effectiveFrameIndex, 4);
    assert.equal(fInfo.timeSec, 4 / 24);
    assert.equal(fInfo.exactTimeSec, 5 / 24);

    // Stepped & hold across keyframe boundaries [0, 1.0) and exact boundary t = 1.0 -> t = 2.0
    const steppedTrack = createKeyframesTrack([
      { t: 0, value: { x: 0, pose: 'ready', spriteFrame: 0 } },
      { t: 1.0, easing: 'stepped', value: { x: 100, pose: 'dash', spriteFrame: 2 } },
      { t: 2.0, easing: 'hold', value: { x: 250, pose: 'strike', spriteFrame: 3 } }
    ]);
    assert.deepEqual(steppedTrack.evaluate(0), { x: 0, pose: 'ready', spriteFrame: 0 });
    assert.deepEqual(steppedTrack.evaluate(23 / 24), { x: 0, pose: 'ready', spriteFrame: 0 });
    assert.deepEqual(steppedTrack.evaluate(24 / 24), { x: 100, pose: 'dash', spriteFrame: 2 });
    assert.deepEqual(steppedTrack.evaluate(47 / 24), { x: 100, pose: 'dash', spriteFrame: 2 });
    assert.deepEqual(steppedTrack.evaluate(48 / 24), { x: 250, pose: 'strike', spriteFrame: 3 });

    // 2s cadence track holds even values across odd frames cleanly
    const cadence2Track = createKeyframesTrack([
      { t: 0, value: { x: 0 } },
      { t: 1.0, easing: 'linear', value: { x: 240 } }
    ], { exposureCadence: 2, fps: 24 });
    assert.equal(cadence2Track.evaluateAtFrame(0).x, 0);
    assert.equal(cadence2Track.evaluateAtFrame(1).x, 0);
    assert.equal(cadence2Track.evaluateAtFrame(2).x, 20);
    assert.equal(cadence2Track.evaluateAtFrame(3).x, 20);
    assert.equal(cadence2Track.evaluateAtFrame(24).x, 240);

    // Cubic Bezier validation + monotonic curve check + determinism
    assert.equal(solveCubicBezierY(0, 0, 1, 1, 0), 0);
    assert.equal(solveCubicBezierY(0, 0, 1, 1, 1), 1);
    assert.ok(Math.abs(solveCubicBezierY(0.42, 0, 0.58, 1, 0.5) - 0.5) < 1e-6);
    assert.ok(solveCubicBezierY(0.42, 0, 0.58, 1, 0.25) < 0.25); // slow start
    assert.throws(() => solveCubicBezierY(-0.1, 0, 0.5, 1, 0.5), ValidationError);
    assert.throws(() => solveCubicBezierY(0.5, Number.NaN, 0.5, 1, 0.5), ValidationError);

    const bezTrack = createKeyframesTrack([
      { t: 0, value: { x: 0 } },
      { t: 1, easing: 'cubic_bezier', cubicBezier: [0.34, 1.56, 0.64, 1], value: { x: 100 } }
    ]);
    // Overshoot y2=1.56 pushes mid-late progress > 100 before settling cleanly at 100
    assert.ok(bezTrack.evaluate(0.75).x > 100);
    assert.equal(bezTrack.evaluate(1.0).x, 100);

    // Empty & Single-Keyframe Timelines
    assert.throws(() => createKeyframesTrack([]), ValidationError);
    const emptyTrack = createKeyframesTrack([], { allowEmpty: true, defaultValue: { x: 7, expression: 'neutral' } });
    assert.deepEqual(emptyTrack.evaluate(0), { x: 7, expression: 'neutral' });
    assert.deepEqual(emptyTrack.evaluate(5.0), { x: 7, expression: 'neutral' });

    const singleTrack = createKeyframesTrack([{ t: 1.5, value: { x: 42 } }]);
    assert.equal(singleTrack.evaluate(0).x, 42);
    assert.equal(singleTrack.evaluate(1.5).x, 42);
    assert.equal(singleTrack.evaluate(10).x, 42);
    assert.equal(frameToTime(timeToFrame(1.25, 24), 24), 1.25);
  });

  it('RENDER2D & HOOKS: evaluates expression/pose/spriteFrame/atlasRect and crops source image identically', () => {
    const atlas = {
      cols: 2,
      rows: 2,
      frameWidth: 64,
      frameHeight: 64,
      pivot: { x: 0.5, y: 0.5 }
    };
    assert.deepEqual(resolveAtlasFrameRect(atlas, 0), { x: 0, y: 0, width: 64, height: 64, pivotX: 0.5, pivotY: 0.5, expression: null, pose: null });
    assert.deepEqual(resolveAtlasFrameRect(atlas, 3), { x: 64, y: 64, width: 64, height: 64, pivotX: 0.5, pivotY: 0.5, expression: null, pose: null });
    assert.throws(() => resolveAtlasFrameRect(atlas, 4), err => err instanceof AssetError && err.code === 'MISSING_ATLAS_FRAME');
    assert.throws(() => resolveAtlasFrameRect(atlas, -1), err => err instanceof AssetError && err.code === 'INVALID_ATLAS_RECT');

    const comp = new Compositor2D({
      width: 640,
      height: 360,
      fps: 24,
      layers: [{
        id: 'hero',
        type: 'character_art',
        assetId: 'AST_SHEET',
        fit: 'contain',
        boxWidth: 128,
        boxHeight: 128,
        exposureCadence: 2,
        spriteAtlas: {
          frames: {
            0: { x: 0, y: 0, width: 64, height: 64, pivotX: 0.5, pivotY: 0.5, expression: 'calm', pose: 'stand' },
            1: { x: 64, y: 0, width: 64, height: 64, pivotX: 0.5, pivotY: 0.5, expression: 'smile', pose: 'wave' },
            2: { x: 0, y: 64, width: 64, height: 64, pivotX: 0.5, pivotY: 0.5, expression: 'shock', pose: 'dash' }
          }
        },
        keyframes: [
          { t: 0, value: { x: 0, spriteFrame: 0 } },
          { t: 0.5, easing: 'stepped', value: { x: 60, spriteFrame: 1, expression: 'joy_override', pose: 'wave_override' } },
          { t: 1.0, easing: 'hold', value: { x: 120, spriteFrame: 2 } }
        ]
      }]
    });

    // At frame 1 (held on frame 0 by 2s cadence) -> frame 0
    const sF1 = comp.evaluateLayers(1 / 24);
    assert.equal(sF1[0].spriteFrame, 0);
    assert.equal(sF1[0].expression, 'calm');
    assert.equal(sF1[0].pose, 'stand');
    assert.deepEqual(sF1[0].atlasRect, { x: 0, y: 0, width: 64, height: 64, pivotX: 0.5, pivotY: 0.5, expression: 'calm', pose: 'stand' });

    // At t = 0.5 (frame 12) -> frame 1 with explicit keyframe expression/pose
    const sF12 = comp.evaluateLayers(12 / 24);
    assert.equal(sF12[0].spriteFrame, 1);
    assert.equal(sF12[0].expression, 'joy_override');
    assert.equal(sF12[0].pose, 'wave_override');
    assert.equal(sF12[0].atlasRect.x, 64);
    assert.equal(sF12[0].atlasRect.y, 0);

    // Verify 9-arg cropped ctx.drawImage call & out-of-bounds atlasRect rejection
    const drawCalls = [];
    const mockCtx = {
      save() {}, restore() {}, clearRect() {}, beginPath() {}, rect() {}, arc() {}, clip() {},
      translate() {}, rotate() {}, scale() {}, fillRect() {},
      drawImage(...args) { drawCalls.push(args); },
      globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: ''
    };
    comp.renderToCanvas2D(mockCtx, 640, 360, sF12, new Map([['AST_SHEET', { width: 128, height: 128, complete: true }]]));
    assert.equal(drawCalls.length, 1);
    assert.equal(drawCalls[0].length, 9);
    assert.deepEqual(drawCalls[0].slice(1, 5), [64, 0, 64, 64]); // Exact source crop!
    assert.deepEqual(drawCalls[0].slice(7, 9), [128, 128]);   // Preserved box contain scale!

    // Atlas crop extending outside actual decoded image bounds throws INVALID_ATLAS_RECT
    assert.throws(
      () => comp.renderToCanvas2D(mockCtx, 640, 360, sF12, new Map([['AST_SHEET', { width: 100, height: 100, complete: true }]])),
      err => err instanceof AssetError && err.code === 'INVALID_ATLAS_RECT'
    );
    assert.throws(() => validateAtlasRect({ x: 10, y: 10, width: 50, height: 50 }, 40, 100), AssetError);
  });

  it('CACHE: verifies bounded LRU eviction order, hits/misses, concurrent load dedup, failed recovery, and cleanup', async () => {
    assert.equal(DEFAULT_CEL_LRU_CAPACITY, 24);
    let decodeCalls = 0;
    const evictedIds = [];

    const cache = new AssetReadinessManager({
      maxCacheEntries: 3,
      onEvict: (rec) => evictedIds.push(rec.assetId),
      imageLoader: async (src) => {
        decodeCalls++;
        await new Promise(r => setTimeout(r, 8));
        if (src === 'bad.png') throw new Error('network error');
        return { naturalWidth: 128, naturalHeight: 128, src, closed: false, close() { this.closed = true; } };
      }
    });

    // Concurrent load deduplication: 2 callers awaiting 'F1' simultaneously run decode ONLY ONCE
    const [r1a, r1b] = await Promise.all([
      cache.loadAsset('F1', 'f1.png'),
      cache.loadAsset('F1', 'f1.png')
    ]);
    assert.equal(r1a.element, r1b.element);
    assert.equal(decodeCalls, 1);

    await cache.loadAsset('F2', 'f2.png');
    await cache.loadAsset('F3', 'f3.png');
    // Touch F1 (cache hit -> moves F1 to MRU; oldest is now F2!)
    await cache.loadAsset('F1');
    // Load F4 -> must deterministically evict F2!
    await cache.loadAsset('F4', 'f4.png');

    assert.deepEqual(evictedIds, ['F2']);
    assert.equal(cache.hasCached('F2'), false);
    assert.equal(cache.getStatus('F2').status, 'evicted');
    assert.equal(cache.getStatus('F2').element, null);
    assert.equal(cache.hasCached('F1'), true);
    assert.equal(cache.hasCached('F3'), true);
    assert.equal(cache.hasCached('F4'), true);

    // Failed load does NOT consume cache capacity or evict healthy items, and recovers on retry with good src
    await assert.rejects(() => cache.loadAsset('BAD', 'bad.png'), AssetError);
    assert.equal(cache.getCacheStats().size, 3);
    await cache.loadAsset('BAD', 'fixed.png');
    assert.equal(cache.hasCached('BAD'), true);
    // Loading BAD evicted F3 (oldest after touching F1 and loading F4)
    assert.deepEqual(evictedIds, ['F2', 'F3']);

    const stats = cache.getCacheStats();
    assert.equal(stats.capacity, 3);
    assert.equal(stats.size, 3);
    assert.ok(stats.hits >= 2 && stats.misses >= 5 && stats.evictions === 2 && stats.failures === 1);
    assert.ok(stats.hitRate > 0);

    cache.clear();
    assert.equal(cache.getCacheStats().size, 0);
  });
});
