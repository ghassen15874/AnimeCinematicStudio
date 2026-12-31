import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import {
  createProject,
  registerScene,
  linkVaultCharacterToProject,
  DeterministicRenderer,
  createCelClipFromSequence,
  validateDocument,
  decodePngRgba
} from '../../engine/index.js';
import { startStudioServer } from '../../studio/server/studio-server.js';

const require = createRequire(import.meta.url);
const { chromium } = require('../../../html-anime/node_modules/playwright');

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const STUDIO_VAULT = path.join(STUDIO_ROOT, 'vault');
const PREVIEW_OUT_DIR = path.join(STUDIO_ROOT, 'previews', 'm9_3_acceptance');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const tb = Buffer.from(type, 'ascii');
  const cb = Buffer.alloc(4); cb.writeUInt32BE(crc32(Buffer.concat([tb, data])), 0);
  return Buffer.concat([len, tb, data, cb]);
}

function makeSolidOrBarPng(width, height, bgRgba, barX = null, barRgba = [255, 220, 60, 255]) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((1 + width * 4) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const o = row + 1 + x * 4;
      const inBar = barX !== null && Math.abs(x - barX) < 18 && y > 24 && y < height - 24;
      const c = inBar ? barRgba : bgRgba;
      raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = c[3];
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

describe('Milestone 9.3 — Chromium Render & Studio X-Sheet Acceptance Suite', () => {
  it('CHAR_HARUTO POSE CEL TEST: renders external project with Vault poses, 2s/3s exposures, SVG <g data-cel-id> & seek determinism', async () => {
    fs.mkdirSync(PREVIEW_OUT_DIR, { recursive: true });
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m93_haruto_'));
    const extProj = path.join(tmpRoot, 'haruto_cel_test_proj');
    let renderer = null;

    try {
      createProject(extProj, {
        projectId: 'haruto_cel_val',
        title: 'Haruto Pose Cel-Switching & Exposure Validation',
        width: 640,
        height: 360,
        fps: 24,
        aspectRatio: '16:9',
        codec: 'h264',
        colorSpace: 'bt709'
      });

      const assetsDir = path.join(extProj, 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      fs.writeFileSync(
        path.join(assetsDir, 'bg_stage.png'),
        makeSolidOrBarPng(640, 360, [22, 34, 62, 255])
      );

      // Link CHAR_HARUTO from main studio vault cleanly without copying pose files
      linkVaultCharacterToProject(extProj, STUDIO_VAULT, 'CHAR_HARUTO');

      const svgFxMarkup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
        <g data-cel-id="fx_aura_1">
          <circle cx="320" cy="180" r="135" fill="none" stroke="#4cc9f0" stroke-width="5" opacity="0.85"/>
        </g>
        <g data-cel-id="fx_aura_2">
          <polygon points="320,30 480,180 320,330 160,180" fill="none" stroke="#f4a236" stroke-width="6" opacity="0.9"/>
        </g>
      </svg>`;

      const poseClip = createCelClipFromSequence({
        clipId: 'HARUTO_POSE_TEST_CLIP',
        name: 'Haruto Pose Cadence Validation (NOT a hand-drawn cycle)',
        layerId: 'CHAR_HARUTO_CEL',
        layerOrder: 10,
        cadence: 2,
        playbackMode: 'loop',
        frames: [
          { drawingId: 'STAND', src: 'vault://CHAR_HARUTO/poses/standing.png', exposureFrames: 2 },
          { drawingId: 'WALK', src: 'vault://CHAR_HARUTO/poses/walking.png', exposureFrames: 2 },
          { drawingId: 'RUN', src: 'vault://CHAR_HARUTO/poses/running.png', exposureFrames: 3 },
          { drawingId: 'JUMP', src: 'vault://CHAR_HARUTO/poses/jumping.png', exposureFrames: 2 },
          { drawingId: 'ACTION', src: 'vault://CHAR_HARUTO/poses/dynamic_action.png', exposureFrames: 3 }
        ]
      });

      const svgClip = {
        clipId: 'SVG_AURA_CLIP',
        name: 'SVG Sanitized Cel Group Switch',
        layerId: 'SVG_FX_LAYER',
        layerOrder: 20,
        celType: 'svg_groups',
        svgContent: svgFxMarkup,
        cadence: 3,
        playbackMode: 'loop',
        exposures: [
          { drawingId: 'AURA_CYAN', svgGroupId: 'fx_aura_1' },
          { drawingId: 'AURA_GOLD', svgGroupId: 'fx_aura_2' }
        ]
      };

      const sceneConfig = {
        scene_id: 'SC001',
        title: 'Haruto Pose Cel Switching Validation',
        duration_sec: 1.0, // 24 frames @ 24fps
        fps: 24,
        width: 640,
        height: 360,
        shots: [{
          shot_id: 'SH001',
          scene_id: 'SC001',
          start_sec: 0,
          duration_sec: 1.0,
          shot_type: 'wide',
          camera_angle: 'eye_level',
          camera_movement: 'static',
          composition: {},
          lighting: {},
          atmosphere: {},
          animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 },
          audio: {},
          emotional_purpose: 'Pose cel-switching and exposure timing validation',
          layers: [
            { id: 'bg_stage', type: 'background_plate', src: 'assets/bg_stage.png', zIndex: 0, fit: 'cover' }
          ],
          xsheet: {
            xsheetId: 'XS_SC001',
            fps: 24,
            totalFrames: 24,
            tracks: [
              { trackId: 'TRK_CHAR', layerId: 'CHAR_HARUTO_CEL', layerOrder: 10, clips: [poseClip] },
              { trackId: 'TRK_SVG_FX', layerId: 'SVG_FX_LAYER', layerOrder: 20, clips: [svgClip] }
            ]
          }
        }],
        layers: [],
        camera: {},
        lighting: {},
        effects: {},
        audio: {}
      };
      validateDocument('scene', sceneConfig);
      registerScene(extProj, sceneConfig);

      renderer = new DeterministicRenderer({
        projectId: 'haruto_cel_val',
        projectRoot: extProj,
        width: 640,
        height: 360,
        fps: 24
      });

      const t0 = performance.now();
      await renderer.initialize();
      const prep = await renderer.prepare('SC001');
      assert.equal(prep.assetReadiness.failed, 0);

      const f0 = await renderer.renderFrame(0);
      const f3 = await renderer.renderFrame(3);
      const f5 = await renderer.renderFrame(5);
      const f8 = await renderer.renderFrame(8);
      const f11 = await renderer.renderFrame(11);
      // Out-of-order deterministic seek back to frame 5 MUST produce identical SHA-256!
      const f5Repeat = await renderer.renderFrame(5);

      const elapsedMs = performance.now() - t0;

      for (const cap of [f0, f3, f5, f8, f11]) {
        assert.equal(cap.qc.status, 'pass', `Frame ${cap.frameIndex} QC failed: ${JSON.stringify(cap.qc.blockingErrors)}`);
        assert.ok(cap.stageAudit.visibleLayers.length >= 2);
        assert.equal(cap.stageAudit.svgCelLayers.length, 1);
      }
      assert.equal(f5.sha256, f5Repeat.sha256, 'Out-of-order frame seek must be bit-identical');
      assert.notEqual(f0.sha256, f3.sha256, 'Standing pose (f0) and Walking+Aura2 (f3) must produce different pixels');
      assert.notEqual(f3.sha256, f5.sha256, 'Walking (f3) and Running (f5) must differ visually');
      assert.deepEqual(f0.stageAudit.svgCelLayers[0].activeGroups, ['fx_aura_1']);
      assert.deepEqual(f3.stageAudit.svgCelLayers[0].activeGroups, ['fx_aura_2']);

      fs.writeFileSync(path.join(PREVIEW_OUT_DIR, 'haruto_cel_f00_stand.png'), f0.pngBuffer);
      fs.writeFileSync(path.join(PREVIEW_OUT_DIR, 'haruto_cel_f05_run.png'), f5.pngBuffer);
      fs.writeFileSync(path.join(PREVIEW_OUT_DIR, 'haruto_cel_f11_action.png'), f11.pngBuffer);

      console.log(`M9.3F Haruto Cel Validation Telemetry: 6 frames rendered + prepared in ${elapsedMs.toFixed(1)}ms, RSS=${renderer.getResourceSnapshot().peakRssMb}MiB`);
    } finally {
      if (renderer) await renderer.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('BOUNDED LRU CHROMIUM (>24 FRAMES): renders 30 discrete PNG cels cleanly with maxCacheEntries=12 and verifies LRU evictions', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m93_30frames_'));
    const projRoot = path.join(tmpRoot, 'proj_30f');
    let renderer = null;

    try {
      createProject(projRoot, {
        projectId: 'cel_30f_lru',
        title: '30-Frame Discrete PNG LRU Test',
        width: 320,
        height: 180,
        fps: 24,
        aspectRatio: '16:9',
        codec: 'h264',
        colorSpace: 'bt709'
      });

      const celsDir = path.join(projRoot, 'cels');
      fs.mkdirSync(celsDir, { recursive: true });
      fs.writeFileSync(path.join(celsDir, 'bg.png'), makeSolidOrBarPng(320, 180, [14, 20, 38, 255]));

      const framesSpec = [];
      for (let i = 0; i < 30; i++) {
        const fname = `cels/f_${String(i).padStart(2, '0')}.png`;
        const xPos = 30 + Math.round((i / 29) * 260);
        const png = makeSolidOrBarPng(320, 180, [0, 0, 0, 0], xPos, [60 + (i * 5) % 180, 210, 245, 255]);
        fs.writeFileSync(path.join(projRoot, fname), png);
        framesSpec.push({ drawingId: `CEL_${i}`, src: fname, exposureFrames: 1 });
      }

      const scene = {
        scene_id: 'SC001',
        title: '30 Separate PNG Frames Sequence',
        duration_sec: 1.25, // 30 frames @ 24fps
        fps: 24,
        width: 320,
        height: 180,
        shots: [{
          shot_id: 'SH001',
          scene_id: 'SC001',
          start_sec: 0,
          duration_sec: 1.25,
          shot_type: 'wide',
          camera_angle: 'eye_level',
          camera_movement: 'static',
          composition: {},
          lighting: {},
          atmosphere: {},
          animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 },
          audio: {},
          emotional_purpose: 'Bounded LRU cache stress check',
          layers: [
            { id: 'bg', type: 'background_plate', src: 'cels/bg.png', zIndex: 0, fit: 'cover' }
          ],
          xsheet: {
            xsheetId: 'XS_30',
            fps: 24,
            totalFrames: 30,
            clips: [
              createCelClipFromSequence({
                clipId: 'CEL_SWEEP_30',
                cadence: 1,
                playbackMode: 'once',
                frames: framesSpec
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
      registerScene(projRoot, scene);

      renderer = new DeterministicRenderer({
        projectId: 'cel_30f_lru',
        projectRoot: projRoot,
        width: 320,
        height: 180,
        fps: 24,
        maxCacheEntries: 12,
        lookaheadFrames: 2
      });
      await renderer.initialize();
      const prep = await renderer.prepare('SC001');
      assert.ok(prep.assetReadiness.pending >= 18, `Expected deferred unpinned cels on prepare(), got pending=${prep.assetReadiness.pending}`);

      const seq = await renderer.renderScene('SC001');
      assert.equal(seq.status, 'completed');
      assert.equal(seq.shots[0].completedCount, 30);
      assert.equal(seq.sceneQcReport.status, 'pass');

      const seqCache = seq.performance.lastCacheStats;
      assert.ok(seqCache, 'Expected cel cache stats in renderScene performance report');
      assert.ok(seq.performance.peakCacheSize <= 12, `Cache exceeded maxCacheEntries=12: peak=${seq.performance.peakCacheSize}`);
      assert.ok(seqCache.evictions >= 16, `Expected >=16 LRU evictions across 30 frames, got ${seqCache.evictions}`);
      assert.ok(seqCache.pinnedCached >= 1, 'Pinned BG must remain in cache');

      // Re-prepare & test random seeking across 14+ frames + repeated playback parity!
      await renderer.prepare('SC001');
      const f25 = await renderer.renderFrame(25);
      const f14 = await renderer.renderFrame(14);
      const f0Back = await renderer.renderFrame(0);
      const f29Check = await renderer.renderFrame(29);
      const f0Repeat = await renderer.renderFrame(0);
      const savedF0Hash = decodePngRgba(path.join(seq.shots[0].shotDir, 'frame_000001.png')).pixelHash;
      const savedF14Hash = decodePngRgba(path.join(seq.shots[0].shotDir, 'frame_000015.png')).pixelHash;
      const liveF0Hash = decodePngRgba(f0Back.pngBuffer).pixelHash;
      const liveF14Hash = decodePngRgba(f14.pngBuffer).pixelHash;
      assert.equal(liveF0Hash, savedF0Hash);
      assert.equal(liveF14Hash, savedF14Hash);
      assert.equal(f0Back.sha256, f0Repeat.sha256, 'Repeated random seek to frame 0 must match bit-for-bit');
      assert.notEqual(f0Back.sha256, f29Check.sha256);
      assert.notEqual(f25.sha256, f14.sha256);
      assert.ok(renderer._perf.lastCacheStats.size <= 12);

      console.log(`M9.3F 30-Frame Sliding-Window Stats:`, JSON.stringify(seqCache));
    } finally {
      if (renderer) await renderer.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('STUDIO UI X-SHEET E2E: displays synced X-sheet rows, edits exposure duration, duplicates clip & scrubs Chromium UI', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs_m93_studio_ui_'));
    const projRoot = path.join(tmpRoot, 'studio_xsheet_proj');
    let serverHandle = null;
    let browser = null;

    try {
      createProject(projRoot, {
        projectId: 'studio_xs_ui',
        title: 'Studio X-Sheet E2E Project',
        width: 640,
        height: 360,
        fps: 24,
        aspectRatio: '16:9',
        codec: 'h264',
        colorSpace: 'bt709'
      });
      fs.mkdirSync(path.join(projRoot, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(projRoot, 'assets', 'bg.png'), makeSolidOrBarPng(640, 360, [20, 28, 48, 255]));
      linkVaultCharacterToProject(projRoot, STUDIO_VAULT, 'CHAR_HARUTO');

      registerScene(projRoot, {
        scene_id: 'SC001',
        title: 'X-Sheet Interactive Test',
        duration_sec: 1.0,
        fps: 24,
        width: 640,
        height: 360,
        shots: [{
          shot_id: 'SH001',
          scene_id: 'SC001',
          start_sec: 0,
          duration_sec: 1.0,
          shot_type: 'wide',
          camera_angle: 'eye_level',
          camera_movement: 'static',
          composition: {},
          lighting: {},
          atmosphere: {},
          animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 },
          audio: {},
          emotional_purpose: 'X-sheet Studio UI validation',
          layers: [
            { id: 'bg', type: 'background_plate', src: 'assets/bg.png', zIndex: 0, fit: 'cover' }
          ],
          xsheet: {
            xsheetId: 'XS_UI',
            fps: 24,
            totalFrames: 24,
            tracks: [{
              trackId: 'TRK_HARUTO',
              layerId: 'CHAR_HARUTO_CEL',
              layerOrder: 10,
              clips: [
                createCelClipFromSequence({
                  clipId: 'CLIP_POSES',
                  cadence: 2,
                  playbackMode: 'loop',
                  frames: [
                    { drawingId: 'STAND', src: 'vault://CHAR_HARUTO/poses/standing.png' },
                    { drawingId: 'WALK', src: 'vault://CHAR_HARUTO/poses/walking.png' }
                  ]
                })
              ]
            }]
          }
        }],
        layers: [],
        camera: {},
        lighting: {},
        effects: {},
        audio: {}
      });

      serverHandle = await startStudioServer({
        workspaceRoot: tmpRoot,
        projectRoot: projRoot,
        vaultRoot: STUDIO_VAULT,
        port: 0
      });

      browser = await chromium.launch({
        headless: true,
        executablePath: fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
        args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist']
      });
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(serverHandle.url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.__STUDIO_UI?.state?.xsheetData));

      // Switch to X-Sheet tab & inspect rows
      await page.click('[data-testid="tab-xsheet"]');
      await page.waitForSelector('[data-testid="xsheet-table"] tr.xs-row');
      const rowCount = await page.locator('[data-testid="xsheet-table"] tr.xs-row').count();
      assert.equal(rowCount, 24);

      // Edit exposure 0 duration from 2 -> 4 frames cleanly via UI
      await page.fill('[data-testid="xs-exp-duration"]', '4');
      await page.click('[data-testid="btn-xs-apply-exposure"]');
      await page.waitForFunction(() => window.__STUDIO_UI.state.xsheetData?.clips?.[0]?.exposures?.[0]?.exposureFrames === 4);

      // Duplicate clip via UI without asset duplication
      await page.click('[data-testid="btn-xs-duplicate"]');
      await page.waitForFunction(() => (window.__STUDIO_UI.state.xsheetData?.clips?.length || 0) === 2);

      // Toggle Loop checkbox + step +1f and confirm rendered preview image has real dimensions & active row highlights frame 1
      await page.check('[data-testid="preview-loop-toggle"]');
      await page.click('[data-testid="btn-step-next"]');
      await page.waitForFunction(() => window.__STUDIO_UI.preview.currentFrame === 1 && document.getElementById('preview-img')?.naturalWidth > 0);
      const activeRowFrame = await page.locator('[data-testid="xsheet-table"] tr.xs-row.active-frame').getAttribute('data-frame');
      assert.equal(activeRowFrame, '1');

      const previewW = await page.evaluate(() => document.getElementById('preview-img')?.naturalWidth || 0);
      assert.ok(previewW > 0, `Expected non-zero preview image width, got ${previewW}`);

      fs.mkdirSync(PREVIEW_OUT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(PREVIEW_OUT_DIR, 'studio_xsheet_ui.png') });
    } finally {
      if (browser) await browser.close();
      if (serverHandle) await serverHandle.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
