import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { QualityControlEngine, decodePngRgba } from '../../engine/quality-control/qc-engine.js';
import { OutputManager, formatFrameFileName } from '../../engine/output/output-manager.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const cb = Buffer.alloc(4);
  cb.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, cb]);
}

function encodePngRgba(w, h, pixelFn) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    raw[row] = y % 5; // exercise all PNG filter types 0..4? Wait: encode filter=0 cleanly for synthetic fixture generator
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = pixelFn(x, y, w, h);
      const p = row + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a;
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

describe('Milestone 5 — QualityControlEngine & OutputManager Unit Tests', () => {
  it('detects black, empty, transparent, corrupt, dimension-mismatched, missing-artwork frames while allowing dark cinematic shots', () => {
    const qc = new QualityControlEngine();

    // 1. Dead black frame -> BLOCKING ERROR BLACK_FRAME
    const blackPng = encodePngRgba(160, 90, () => [0, 0, 0, 255]);
    const resBlack = qc.evaluateFrame({ frameIndex: 0, bufferOrPath: blackPng }, { width: 160, height: 90 });
    assert.equal(resBlack.status, 'fail');
    assert.ok(resBlack.blockingErrors.some(e => e.code === 'BLACK_FRAME'));

    // 2. Intentional dark anime night shot (dark indigo sky + moonlight rim + spark detail) -> MUST NOT be rejected as black!
    const darkScenePng = encodePngRgba(160, 90, (x, y) => {
      if (x >= 110 && x <= 130 && y >= 12 && y <= 32) return [195, 215, 255, 255]; // Moon highlight
      if (x >= 60 && x <= 90 && y >= 35 && y <= 85) return [32, 42, 74, 255];     // Dark hero coat
      return [6, 10, 18, 255];                                                    // Night sky
    });
    const resDarkWarn = qc.evaluateFrame({ frameIndex: 1, bufferOrPath: darkScenePng }, { width: 160, height: 90, allowDarkScene: false });
    assert.equal(resDarkWarn.status, 'warn');
    assert.equal(resDarkWarn.blockingErrors.length, 0);
    assert.ok(resDarkWarn.warnings.some(w => w.code === 'DARK_SCENE_LOW_LUMA'));

    const resDarkPass = qc.evaluateFrame({ frameIndex: 1, bufferOrPath: darkScenePng }, { width: 160, height: 90, allowDarkScene: true });
    assert.equal(resDarkPass.status, 'pass');

    // 3. Nearly empty uniform non-black frame -> NEARLY_EMPTY_FRAME
    const flatGrayPng = encodePngRgba(160, 90, () => [120, 128, 140, 255]);
    const resEmpty = qc.evaluateFrame({ frameIndex: 2, bufferOrPath: flatGrayPng }, { width: 160, height: 90 });
    assert.equal(resEmpty.status, 'fail');
    assert.ok(resEmpty.blockingErrors.some(e => e.code === 'NEARLY_EMPTY_FRAME'));

    // 4. Unexpected transparent frame -> UNEXPECTED_TRANSPARENCY
    const transpPng = encodePngRgba(160, 90, (x, y) => (x < 80 ? [50, 90, 160, 0] : [200, 160, 50, 255]));
    const resTransp = qc.evaluateFrame({ frameIndex: 3, bufferOrPath: transpPng }, { width: 160, height: 90 });
    assert.equal(resTransp.status, 'fail');
    assert.ok(resTransp.blockingErrors.some(e => e.code === 'UNEXPECTED_TRANSPARENCY'));

    // 5. Corrupt PNG bytes -> CORRUPT_OUTPUT
    const corrupt = Buffer.from(darkScenePng);
    corrupt[20] ^= 0xff; // Corrupt IHDR CRC
    const resCorrupt = qc.evaluateFrame({ frameIndex: 4, bufferOrPath: corrupt }, { width: 160, height: 90 });
    assert.equal(resCorrupt.status, 'fail');
    assert.ok(resCorrupt.blockingErrors.some(e => e.code === 'CORRUPT_OUTPUT'));

    // 6. Wrong dimensions & aspect ratio + missing artwork + asset readiness failures
    const wrongSizePng = encodePngRgba(100, 100, (x) => (x < 50 ? [40, 70, 120, 255] : [220, 180, 90, 255]));
    const resDim = qc.evaluateFrame({
      frameIndex: 5,
      bufferOrPath: wrongSizePng,
      assetReadiness: { ready: 1, failed: 1, pending: 0, loading: 0 },
      stageAudit: { zeroBoundsLayers: ['char_hero'], visibleLayers: [] }
    }, { width: 160, height: 90, expectedVisibleLayers: 2 });
    const codes = new Set(resDim.blockingErrors.map(e => e.code));
    assert.ok(codes.has('INVALID_DIMENSIONS'));
    assert.ok(codes.has('ASPECT_RATIO_MISMATCH'));
    assert.ok(codes.has('ASSET_READINESS_VIOLATION'));
    assert.ok(codes.has('MISSING_ARTWORK'));
  });

  it('detects duplicate/frozen motion sequences and large inter-frame discontinuities', () => {
    const qc = new QualityControlEngine();
    const frameA = encodePngRgba(160, 90, (x) => (x < 80 ? [30, 80, 180, 255] : [240, 190, 70, 255]));
    const frameB = encodePngRgba(160, 90, (x) => (x < 85 ? [30, 80, 180, 255] : [240, 190, 70, 255]));
    const flashFrame = encodePngRgba(160, 90, (x) => (x < 10 ? [240, 240, 245, 255] : [255, 252, 245, 255]));

    // Motion shot with all 3 identical frames -> warns DUPLICATE_FRAME + blocks FROZEN_SEQUENCE
    const frozenReport = qc.evaluateShotSequence([
      { frameIndex: 0, bufferOrPath: frameA },
      { frameIndex: 1, bufferOrPath: frameA },
      { frameIndex: 2, bufferOrPath: frameA }
    ], { shotId: 'SH001', sceneId: 'SC001', width: 160, height: 90, expectMotion: true });
    assert.equal(frozenReport.status, 'fail');
    assert.ok(frozenReport.warnings.some(w => w.code === 'DUPLICATE_FRAME'));
    assert.ok(frozenReport.blockingErrors.some(e => e.code === 'FROZEN_SEQUENCE'));

    // Smooth transition + sudden massive jump -> FRAME_DISCONTINUITY warning
    const jumpReport = qc.evaluateShotSequence([
      { frameIndex: 0, bufferOrPath: frameA },
      { frameIndex: 1, bufferOrPath: frameB },
      { frameIndex: 2, bufferOrPath: flashFrame }
    ], { shotId: 'SH002', sceneId: 'SC001', width: 160, height: 90, expectMotion: true });
    assert.equal(jumpReport.status, 'warn');
    assert.ok(jumpReport.warnings.some(w => w.code === 'FRAME_DISCONTINUITY'));

    const decoded = decodePngRgba(frameA);
    assert.equal(decoded.width, 160);
    assert.equal(decoded.rgba.length, 160 * 90 * 4);
  });

  it('enforces OutputManager deterministic naming, path confinement, overwrite protection, failed tracking, and checksum resume', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m5-out-'));
    try {
      const om = new OutputManager(tmpRoot);
      assert.throws(() => om.resolveShotDir('../escape', 'SC001', 'SH001'), { name: 'ValidationError' });
      assert.equal(formatFrameFileName(0), 'frame_000001.png');
      assert.equal(formatFrameFileName(11), 'frame_000012.png');

      const png1 = encodePngRgba(64, 36, (x) => (x < 32 ? [10, 20, 80, 255] : [200, 120, 40, 255]));
      const png2 = encodePngRgba(64, 36, (x) => (x < 34 ? [10, 20, 80, 255] : [200, 120, 40, 255]));

      om.initShotOutput({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', width: 64, height: 36, totalFrames: 3 });
      const rec0 = om.writeFrame({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', frameIndex: 0, timestampSec: 0, pngBuffer: png1, width: 64, height: 36, renderMs: 12.4 });
      assert.ok(fs.existsSync(rec0.filePath));
      assert.equal(path.basename(rec0.filePath), 'frame_000001.png');

      // Overwrite protection rejects clobbering without explicit overwrite: true
      assert.throws(() => {
        om.writeFrame({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', frameIndex: 0, timestampSec: 0, pngBuffer: png2, width: 64, height: 36, renderMs: 10 });
      }, (err) => err.code === 'OUTPUT_EXISTS');

      assert.throws(() => {
        om.planShotFrames({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', frameIndices: [0, 1, 2], resume: false, overwrite: false });
      }, (err) => err.code === 'OUTPUT_EXISTS');

      // Resume planning skips intact checksummed frame 0 and schedules 1 & 2
      om.recordFailedFrame({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', frameIndex: 1, timestampSec: 1 / 24, error: new Error('Simulated crash') });
      const plan = om.planShotFrames({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', frameIndices: [0, 1, 2], resume: true });
      assert.equal(plan.skippedCompleted.length, 1);
      assert.deepEqual(plan.toRender.map(x => x.frameIndex), [1, 2]);

      // Corrupt frame 0 on disk -> resume detects SHA mismatch and schedules it for re-render!
      fs.writeFileSync(rec0.filePath, Buffer.from('corrupted'));
      const repairPlan = om.planShotFrames({ projectId: 'projA', sceneId: 'scene_001', shotId: 'shot_001', frameIndices: [0, 1, 2], resume: true });
      assert.deepEqual(repairPlan.toRender.map(x => x.frameIndex), [0, 1, 2]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
