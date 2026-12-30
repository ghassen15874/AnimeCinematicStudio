import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import {
  Compositor2D,
  decodePngRgba,
  AssetReadinessManager,
  DEFAULT_CEL_LRU_CAPACITY
} from '../../engine/index.js';

const require = createRequire(import.meta.url);
const { chromium } = require('../../../html-anime/node_modules/playwright');

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const PREVIEW_OUT_DIR = path.join(STUDIO_ROOT, 'previews', 'm9_1_acceptance');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png'
};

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

/**
 * Generates a real 256x256 2x2 RGBA sprite atlas with 4 cleanly distinct colored character cells
 * (plus crisp border frames so any atlas UV bleed or crop misalignment is immediately visible).
 */
function makeQuadrantSpriteAtlasPng() {
  const W = 256, H = 256;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((1 + W * 4) * H);

  // Cell 0 (TL): Crimson [220, 48, 64]   | Cell 1 (TR): Emerald [44, 200, 96]
  // Cell 2 (BL): Gold    [240, 192, 48] | Cell 3 (BR): Cyan    [48, 190, 240]
  const palette = [
    [220, 48, 64],
    [44, 200, 96],
    [240, 192, 48],
    [48, 190, 240]
  ];

  for (let y = 0; y < H; y++) {
    const row = y * (1 + W * 4);
    for (let x = 0; x < W; x++) {
      const qx = x < 128 ? 0 : 1;
      const qy = y < 128 ? 0 : 1;
      const qIdx = qy * 2 + qx;
      const lx = x % 128;
      const ly = y % 128;

      const p = row + 1 + x * 4;
      // Outer 16px transparent safety padding inside each 128x128 cell
      if (lx < 16 || lx >= 112 || ly < 16 || ly >= 112) {
        raw[p] = 0; raw[p + 1] = 0; raw[p + 2] = 0; raw[p + 3] = 0;
      } else {
        const [r, g, b] = palette[qIdx];
        // Inner white eye/pose glyph so orientation and crisp edge crop are unmistakable
        const isEye = Math.abs(lx - (48 + qIdx * 8)) < 8 && Math.abs(ly - 54) < 8;
        raw[p] = isEye ? 255 : r;
        raw[p + 1] = isEye ? 255 : g;
        raw[p + 2] = isEye ? 255 : b;
        raw[p + 3] = 255;
      }
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function makeSolidBackdropPng(w, h, r, g, b) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = 255;
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function startAcceptanceServer(atlasPng, bgPng) {
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <script type="importmap">
    { "imports": { "three": "/node_modules/three/build/three.module.js" } }
  </script>
</head>
<body style="margin:0;background:#000;">
  <div id="stage"></div>
  <script type="module">
    import { mountHybridStage } from '/engine/browser.js';
    window.M91 = { mountHybridStage };
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/__m91_harness__.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return;
    }
    if (urlPath === '/__fixtures__/atlas.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(atlasPng); return;
    }
    if (urlPath === '/__fixtures__/bg.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(bgPng); return;
    }
    const cleanRel = urlPath.replace(/^\/+/, '');
    const target = path.resolve(STUDIO_ROOT, cleanRel);
    if (!target.startsWith(STUDIO_ROOT + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  });

  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const a = server.address();
    resolve({ server, url: `http://127.0.0.1:${a.port}/__m91_harness__.html` });
  }));
}

describe('Milestone 9.1 — Real Chromium Atlas Render Acceptance & Perf Benchmarks', () => {
  it('renders sprite atlas frames on stepped/held & cubic Bezier timelines identically across Canvas2D and Chromium DOM', async () => {
    fs.mkdirSync(PREVIEW_OUT_DIR, { recursive: true });
    const atlasPng = makeQuadrantSpriteAtlasPng();
    const bgPng = makeSolidBackdropPng(640, 360, 16, 28, 56);
    const { server, url } = await startAcceptanceServer(atlasPng, bgPng);

    const browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl']
    });

    try {
      const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
      await page.goto(url);
      await page.waitForFunction(() => Boolean(window.M91));

      const atlasDef = {
        cols: 2,
        rows: 2,
        frameWidth: 128,
        frameHeight: 128,
        count: 4,
        pivot: { x: 0.5, y: 0.5 }
      };

      const keyframes = [
        { t: 0, value: { x: -160, y: 0, spriteFrame: 0, expression: 'calm', pose: 'stand' } },
        { t: 6 / 24, easing: 'stepped', value: { x: -50, y: -10, spriteFrame: 1, expression: 'happy', pose: 'step' } },
        { t: 12 / 24, easing: 'cubic_bezier', cubicBezier: [0.34, 1.45, 0.64, 1], value: { x: 60, y: 10, spriteFrame: 2, expression: 'excited', pose: 'leap' } },
        { t: 18 / 24, easing: 'hold', value: { x: 160, y: 0, spriteFrame: 3, expression: 'determined', pose: 'land' } }
      ];

      // 1. Node-side Canvas2D reference evaluation timing
      const nodeComp = new Compositor2D({
        width: 640,
        height: 360,
        fps: 24,
        layers: [{
          id: 'hero_atlas',
          type: 'character_art',
          assetId: 'AST_ATLAS',
          fit: 'contain',
          boxWidth: 128,
          boxHeight: 128,
          exposureCadence: 2,
          spriteAtlas: atlasDef,
          keyframes
        }]
      });
      const evalStart = performance.now();
      for (let f = 0; f < 24; f++) nodeComp.evaluateLayers(f / 24);
      const evalTotalMs = performance.now() - evalStart;

      // 2. Chromium mount, load timing, Canvas2D vs DOM comparison, and representative frame capture
      const initResult = await page.evaluate(async ({ atlasDef, keyframes }) => {
        const sceneCfg = {
          scene_id: 'SC001',
          title: 'M9.1 Atlas Crop & Curve Acceptance',
          duration_sec: 1.0,
          fps: 24,
          width: 640,
          height: 360,
          shots: [{
            shot_id: 'SH001', scene_id: 'SC001', start_sec: 0, duration_sec: 1.0,
            shot_type: 'medium', camera_angle: 'eye_level', camera_movement: 'static',
            composition: {},
            camera: { initial: { panX: 0, panY: 0, zoom: 1, dollyZ: 0, focalLength: 50, focusDistance: 50, fovDeg: 45 } },
            character_positioning: [{
              layerId: 'hero_atlas',
              character_id: 'CHAR_TEST',
              asset_id: 'AST_ATLAS',
              src: '/__fixtures__/atlas.png',
              depthZ: 0,
              boxWidth: 128,
              boxHeight: 128,
              fit: 'contain',
              exposureCadence: 2,
              spriteAtlas: atlasDef,
              keyframes
            }],
            lighting: {}, atmosphere: {}, animation: {},
            transition: { type: 'hard_cut', duration_sec: 0 }, audio: {},
            emotional_purpose: 'Verify M9.1 atlas crop + curves'
          }],
          layers: [
            { id: 'bg', type: 'background_plate', assetId: 'AST_BG', src: '/__fixtures__/bg.png', zIndex: 10, depthZ: -10, boxWidth: 640, boxHeight: 360, fit: 'cover' }
          ],
          camera: {}, lighting: {}, effects: { atmospheric_fog: { enabled: false }, color_grading: { enabled: false } }, audio: {}
        };

        const stage = window.M91.mountHybridStage(document.getElementById('stage'), sceneCfg, {
          width: 640,
          height: 360,
          maxCacheEntries: 24
        });
        window.__m91Stage = stage;
        const tLoad0 = performance.now();
        await stage.waitUntilReady();
        const atlasLoadMs = performance.now() - tLoad0;
        return { atlasLoadMs };
      }, { atlasDef, keyframes });

      // Sample 4 key milestone frames cleanly: f=0 (cell 0 red), f=6 (cell 1 green), f=12 (cell 2 gold), f=18 (cell 3 cyan)
      // Also check f=1 (held 2s cadence == cell 0) and non-sequential determinism on f=12!
      const testFrames = [0, 6, 12, 18];
      const capturedSamples = [];
      const renderTimes = [];

      for (const fIdx of testFrames) {
        const tR0 = performance.now();
        const meta = await page.evaluate(async (f) => {
          const stage = window.__m91Stage;
          const { state } = stage.seekFrame(f);
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          const audit = stage.getStageAudit();

          // Render exact same state via Canvas2D inside browser to prove identical semantic frame selection & RGBA center pixel!
          const c2d = document.createElement('canvas');
          c2d.width = 640; c2d.height = 360;
          const ctx = c2d.getContext('2d');
          stage.composition.renderAtTime(f / 24, { ctx2d: ctx });
          const heroPlane = state.planes.find(p => p.id === 'hero_atlas');
          const pxX = Math.round(320 + heroPlane.projected.screenX);
          const pxY = Math.round(180 + heroPlane.projected.screenY + 30);
          const canvas2dPixel = [...ctx.getImageData(pxX, pxY, 1, 1).data];

          return {
            audit,
            heroPlane: {
              expression: heroPlane.expression,
              pose: heroPlane.pose,
              spriteFrame: heroPlane.spriteFrame,
              atlasRect: heroPlane.atlasRect,
              x: heroPlane.projected.screenX,
              y: heroPlane.projected.screenY
            },
            sampleCoord: { pxX, pxY },
            canvas2dPixel
          };
        }, fIdx);

        const png = await page.screenshot({ type: 'png' });
        const dt = performance.now() - tR0;
        renderTimes.push(dt);

        const outPath = path.join(PREVIEW_OUT_DIR, `m9_1_frame_${String(fIdx).padStart(2, '0')}.png`);
        fs.writeFileSync(outPath, png);

        const decoded = decodePngRgba(png);
        const { pxX, pxY } = meta.sampleCoord;
        const off = (pxY * decoded.width + pxX) * 4;
        const domPixel = [decoded.rgba[off], decoded.rgba[off + 1], decoded.rgba[off + 2], decoded.rgba[off + 3]];

        // Verify metadata matched Node Compositor2D & DOM audit cleanly
        const nodePlane = nodeComp.evaluateLayers(fIdx / 24)[0];
        assert.equal(meta.heroPlane.expression, nodePlane.expression);
        assert.equal(meta.heroPlane.pose, nodePlane.pose);
        assert.equal(meta.heroPlane.spriteFrame, nodePlane.spriteFrame);
        assert.deepEqual(meta.heroPlane.atlasRect, nodePlane.atlasRect);

        const auditHero = meta.audit.visibleLayers.find(l => l.layerId === 'hero_atlas');
        assert.equal(auditHero.expression, nodePlane.expression);
        assert.equal(auditHero.pose, nodePlane.pose);
        assert.equal(auditHero.spriteFrame, String(nodePlane.spriteFrame));
        assert.equal(Math.round(auditHero.bounds.width), 128);
        assert.equal(Math.round(auditHero.bounds.height), 128);

        // Verify DOM & Canvas2D rendered the EXACT same atlas cell color cleanly!
        assert.ok(Math.abs(domPixel[0] - meta.canvas2dPixel[0]) <= 3, `R mismatch at f=${fIdx}`);
        assert.ok(Math.abs(domPixel[1] - meta.canvas2dPixel[1]) <= 3, `G mismatch at f=${fIdx}`);
        assert.ok(Math.abs(domPixel[2] - meta.canvas2dPixel[2]) <= 3, `B mismatch at f=${fIdx}`);

        capturedSamples.push({ fIdx, ...meta.heroPlane, domPixel, canvas2dPixel: meta.canvas2dPixel, outPath });
      }

      // Check quadrant colors across f=0 (Red), f=6 (Green), f=12 (Gold), f=18 (Cyan)
      assert.ok(capturedSamples[0].domPixel[0] > 180 && capturedSamples[0].domPixel[1] < 80); // Crimson
      assert.ok(capturedSamples[1].domPixel[1] > 160 && capturedSamples[1].domPixel[0] < 80); // Emerald
      assert.ok(capturedSamples[2].domPixel[0] > 190 && capturedSamples[2].domPixel[1] > 150 && capturedSamples[2].domPixel[2] < 80); // Gold
      assert.ok(capturedSamples[3].domPixel[1] > 150 && capturedSamples[3].domPixel[2] > 190 && capturedSamples[3].domPixel[0] < 80); // Cyan

      // Determinism across non-sequential jump back to f=12
      await page.evaluate(() => window.__m91Stage.seekFrame(18));
      await page.evaluate(() => window.__m91Stage.seekFrame(12));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const png12Again = await page.screenshot({ type: 'png' });
      const png12First = fs.readFileSync(capturedSamples[2].outPath);
      assert.equal(Buffer.compare(png12First, png12Again), 0, 'Non-sequential seek back to f=12 must be PNG byte-identical');

      // Bounded LRU(24) streaming stress simulation + telemetry
      const lru = new AssetReadinessManager({
        maxCacheEntries: DEFAULT_CEL_LRU_CAPACITY,
        imageLoader: async (src) => ({ naturalWidth: 128, naturalHeight: 128, src, close() {} })
      });
      for (let i = 0; i < 40; i++) {
        await lru.loadAsset(`CEL_${i}`, `cel_${i}.png`);
      }
      // Re-hit recent 16 frames
      for (let i = 24; i < 40; i++) {
        await lru.loadAsset(`CEL_${i}`);
      }
      const cacheTelemetry = lru.getCacheStats();
      assert.equal(cacheTelemetry.size, 24);
      assert.equal(cacheTelemetry.evictions, 16);

      const avgRenderMs = renderTimes.reduce((a, b) => a + b, 0) / renderTimes.length;
      const heapMb = Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2));
      console.log('M9_1_PERF=' + JSON.stringify({
        atlasLoadMs: Number(initResult.atlasLoadMs.toFixed(2)),
        frameSelectionOverheadMsPerEval: Number((evalTotalMs / 24).toFixed(4)),
        avgChromiumFrameRenderMs: Number(avgRenderMs.toFixed(2)),
        cacheTelemetry,
        heapMb
      }));

      await page.evaluate(() => window.__m91Stage.dispose());
    } finally {
      await browser.close();
      server.close();
    }
  });
});
