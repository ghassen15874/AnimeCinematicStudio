import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Compositor2D,
  computeImageDrawRect,
  AssetReadinessManager,
  AssetError,
  ValidationError
} from '../../engine/index.js';

describe('Milestone 4 & 4.5 — render2d Compositor2D & AssetReadiness Unit Tests', () => {
  it('computes aspect-preserving cover / contain / native rects accurately', () => {
    // 2000x1000 (2:1 wide image) inside 1920x1080 (16:9 box):
    const cover = computeImageDrawRect(2000, 1000, 1920, 1080, 'cover');
    // scale = max(1920/2000=0.96, 1080/1000=1.08) = 1.08 => drawW = 2160, drawH = 1080 (2:1 preserved, crops 240px width!)
    assert.equal(cover.drawW, 2160);
    assert.equal(cover.drawH, 1080);

    const contain = computeImageDrawRect(2000, 1000, 1920, 1080, 'contain');
    // scale = min(0.96, 1.08) = 0.96 => drawW = 1920, drawH = 960 (zero cropping, exact 2:1!)
    assert.equal(contain.drawW, 1920);
    assert.equal(contain.drawH, 960);

    const native = computeImageDrawRect(2000, 1000, 1920, 1080, 'native');
    assert.equal(native.drawW, 2000);
    assert.equal(native.drawH, 1000);
  });

  it('sorts layers, renders actual imageMap entries via drawImage with local masks, and survives non-sequential seeks', () => {
    const comp = new Compositor2D({
      width: 1920,
      height: 1080,
      layers: [
        {
          id: 'fg_vignette',
          type: 'foreground_element',
          assetId: 'AST_FG',
          zIndex: 90,
          fit: 'contain',
          blendMode: 'screen',
          mask: { type: 'radial_vignette', cx: 960, cy: 540, outerR: 800, space: 'viewport' }
        },
        {
          id: 'bg_plate',
          type: 'background_plate',
          assetId: 'AST_BG',
          zIndex: 10,
          fit: 'cover'
        },
        {
          id: 'hero',
          type: 'character_art',
          characterId: 'CHAR_SABER',
          assetId: 'AST_HERO',
          zIndex: 50,
          fit: 'native',
          flipX: true,
          mask: { type: 'clip_circle', cx: 0, cy: 0, r: 300, space: 'local' },
          keyframes: [
            { t: 0, value: { x: -200, y: 0, scaleX: 1, scaleY: 1, opacity: 0.5, expression: 'calm', pose: 'stand' } },
            { t: 2, value: { x: 200, y: -40, scaleX: 1.2, scaleY: 1.2, opacity: 1.0, expression: 'battle', pose: 'slash' }, easing: 'linear' }
          ]
        }
      ]
    });

    // Non-sequential determinism: t=1.0 -> t=2.0 -> t=1.0
    const s1 = comp.evaluateLayers(1.0);
    comp.evaluateLayers(2.0);
    const s1Again = comp.evaluateLayers(1.0);
    assert.deepEqual(s1, s1Again);
    assert.deepEqual(s1.map(l => l.id), ['bg_plate', 'hero', 'fg_vignette']);
    assert.ok(Math.abs(s1[1].transform.scaleX - (-1.1)) < 1e-6);

    const drawCalls = [];
    const mockCtx = {
      save() {}, restore() {}, clearRect() {},
      beginPath() {}, rect() {}, arc() {}, clip() {},
      translate() {}, rotate() {}, scale() {}, fillRect() {},
      drawImage(img, x, y, w, h) { drawCalls.push({ id: img.id, w, h }); },
      globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: ''
    };
    const imgMap = new Map([
      ['AST_BG', { id: 'BG', width: 2000, height: 1000, complete: true }],
      ['AST_HERO', { id: 'HERO', width: 600, height: 900, complete: true }],
      ['AST_FG', { id: 'FG', width: 2000, height: 1000, complete: true }]
    ]);

    comp.renderToCanvas2D(mockCtx, 1920, 1080, s1, imgMap);
    assert.equal(drawCalls.length, 3);
    assert.equal(drawCalls[0].w, 2160); // BG cover preserved 2:1 aspect!
    assert.equal(drawCalls[1].w, 600);  // HERO native exact width!
    assert.equal(drawCalls[2].w, 1920); // FG contain preserved 2:1 aspect!
  });

  it('throws explicit AssetError on missing or undecoded 0x0 images and enforces AssetReadinessManager lifecycle', async () => {
    const comp = new Compositor2D({
      width: 1920,
      height: 1080,
      layers: [{ id: 'hero', type: 'character_art', assetId: 'AST_MISSING' }]
    });
    const mockCtx = { save() {}, restore() {}, clearRect() {}, translate() {}, rotate() {}, scale() {} };
    assert.throws(
      () => comp.renderToCanvas2D(mockCtx, 1920, 1080, comp.evaluateLayers(0), new Map()),
      err => err instanceof AssetError && err.code === 'MISSING_RUNTIME_ASSET'
    );
    assert.throws(
      () => comp.renderToCanvas2D(mockCtx, 1920, 1080, comp.evaluateLayers(0), new Map([['AST_MISSING', { width: 0, height: 0, complete: false }]])),
      err => err instanceof AssetError && err.code === 'ASSET_NOT_DECODED'
    );
    assert.throws(() => comp.addLayer({ id: 'bad', fit: 'stretch_bad' }), ValidationError);

    // AssetReadinessManager decode + 0x0 rejection
    const loader = new AssetReadinessManager({
      imageLoader: async (src) => {
        if (src === 'ok.png') return { naturalWidth: 1920, naturalHeight: 1080, src };
        if (src === 'zero.png') return { naturalWidth: 0, naturalHeight: 0, src };
        throw new Error('404 Not Found');
      }
    });
    loader.registerAssetSource('AST_OK', 'ok.png');
    assert.equal(loader.getStatus('AST_OK').status, 'pending');
    await loader.loadAsset('AST_OK');
    assert.equal(loader.getStatus('AST_OK').status, 'ready');
    assert.equal(loader.isAllReady(['AST_OK']), true);

    await assert.rejects(() => loader.loadAsset('AST_ZERO', 'zero.png'), err => err instanceof AssetError && err.code === 'ZERO_DIMENSION_ASSET');
    await assert.rejects(() => loader.loadAsset('AST_404', 'missing.png'), err => err instanceof AssetError && err.code === 'IMAGE_DECODE_FAILED');
    assert.equal(loader.getReport().failed, 2);
  });
});
