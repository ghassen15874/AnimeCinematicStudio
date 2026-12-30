import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../../../html-anime/node_modules/playwright');

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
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
function makeSolidPng(w, h, r, g, b, a = 255) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 4;
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = a;
    }
  }
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}

function createRealArtworkTestServer() {
  // Real non-trivial PNG & SVG visual artwork served statically over local HTTP (zero downloads!)
  const bgPng = makeSolidPng(160, 90, 22, 58, 128, 255);      // Deep anime night-blue harbor sky plate
  const heroPng = makeSolidPng(120, 180, 240, 196, 80, 255);  // Golden Saber hero plate
  const fgSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect x="0" y="135" width="320" height="45" fill="#d93848" opacity="0.88"/></svg>');

  const htmlHarness = `<!doctype html>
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
    import { mountHybridStage, getActiveWebGLContextCount } from '/engine/browser.js';
    window.StudioAPI = { mountHybridStage, getActiveWebGLContextCount };
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqUrl = (req.url || '/').split('?')[0];
    if (reqUrl === '/__test_harness__.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(htmlHarness);
      return;
    }
    if (reqUrl === '/__fixtures__/bg.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(bgPng); return;
    }
    if (reqUrl === '/__fixtures__/hero.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(heroPng); return;
    }
    if (reqUrl === '/__fixtures__/fg.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end(fgSvg); return;
    }

    const cleanRel = reqUrl.replace(/^\/+/, '');
    const target = path.resolve(STUDIO_ROOT, cleanRel);
    if (!target.startsWith(STUDIO_ROOT + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      res.writeHead(404); res.end('Not found'); return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/__test_harness__.html` });
    });
  });
}

describe('Milestone 4.5 — Real Chromium Visual Artwork + 2.5D + WebGL Integration Test', () => {
  it('hydrates real BG/Hero/FG images, blocks unready seeks, renders actual pixels with WebGL effects cleanly, seeks deterministically, resizes, and disposes', async () => {
    const { server, url } = await createRealArtworkTestServer();
    const browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl']
    });

    try {
      const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
      await page.goto(url);
      await page.waitForFunction(() => Boolean(window.StudioAPI));

      const prep = await page.evaluate(async () => {
        const { mountHybridStage, getActiveWebGLContextCount } = window.StudioAPI;
        const root = document.getElementById('stage');

        const sceneCfg = {
          scene_id: 'SC001',
          title: 'Real Visual Artwork Composite Test',
          duration_sec: 4,
          fps: 24,
          width: 960,
          height: 540,
          shots: [{
            shot_id: 'SH001', scene_id: 'SC001', start_sec: 0, duration_sec: 4,
            shot_type: 'wide', camera_angle: 'eye_level', camera_movement: 'dolly_in',
            composition: {},
            camera: {
              initial: { panX: 0, dollyZ: 0, focusDistance: 50, focalLength: 50, fovDeg: 42 },
              keyframes: [
                { t: 0, value: { panX: 0, dollyZ: 0 } },
                { t: 4, value: { panX: 160, dollyZ: 8 } }
              ]
            },
            character_positioning: [
              { character_id: 'CHAR_SABER', asset_id: 'AST_HERO', src: '/__fixtures__/hero.png', depthZ: 0, boxWidth: 220, boxHeight: 260, fit: 'contain' }
            ],
            lighting: { key: 'moonlight' },
            atmosphere: {
              rain: { enabled: true, count: 90 },
              atmospheric_fog: { enabled: true, density: 0.42 },
              light_rays: { enabled: true, intensity: 0.35 }
            },
            animation: {},
            transition: { type: 'hard_cut', duration_sec: 0 },
            audio: {},
            emotional_purpose: 'Verify real visible artwork pixels'
          }],
          layers: [
            { id: 'bg_sky', type: 'background_plate', assetId: 'AST_BG', src: '/__fixtures__/bg.png', zIndex: 10, depthZ: -30, boxWidth: 1920, boxHeight: 1080, fit: 'cover' },
            { id: 'fg_bar', type: 'foreground_element', assetId: 'AST_FG', src: '/__fixtures__/fg.svg', zIndex: 90, depthZ: 10, fit: 'cover' }
          ],
          camera: {}, lighting: {}, effects: { seed: 77 }, audio: {}
        };

        const stage = mountHybridStage(root, sceneCfg, { width: 960, height: 540 });
        window.__testStage = stage;

        // 1. Strict asset readiness must block seek BEFORE waitUntilReady()!
        let unreadyErrorCode = null;
        try {
          stage.seek(1.5);
        } catch (err) {
          unreadyErrorCode = err.code;
        }

        // 2. Await real image.decode() readiness barrier
        const readyReport = await stage.waitUntilReady();

        // 3. Seek & verify non-zero DOM bounds of real hydrated <img> layers!
        stage.seek(1.5);
        const imgs = [...document.querySelectorAll('.acs-25d-layers img')].map(img => {
          const r = img.getBoundingClientRect();
          return { key: img.dataset.assetKey, natW: img.naturalWidth, w: r.width, h: r.height };
        });
        const transform15_a = document.querySelector('[data-layer-id="char_CHAR_SABER_0"]').style.transform;

        return {
          unreadyErrorCode,
          readyCount: readyReport.ready,
          failedCount: readyReport.failed,
          activeContexts: getActiveWebGLContextCount(),
          imgs,
          transform15_a
        };
      });

      assert.equal(prep.unreadyErrorCode, 'ASSET_NOT_READY');
      assert.equal(prep.readyCount, 3);
      assert.equal(prep.failedCount, 0);
      assert.equal(prep.activeContexts, 1);
      assert.equal(prep.imgs.length, 3);
      for (const im of prep.imgs) {
        assert.ok(im.natW > 0, `${im.key} should decode naturalWidth > 0`);
        assert.ok(im.w > 0 && im.h > 0, `${im.key} must have non-zero visible DOM bounding rect`);
      }

      // 4. Take REAL Chromium viewport PNG screenshot at t=1.5, jump to t=3.25, then seek back to t=1.5!
      const shot15A = await page.screenshot({ type: 'png' });
      await page.evaluate(() => window.__testStage.seek(3.25));
      const shot325 = await page.screenshot({ type: 'png' });
      await page.evaluate(() => window.__testStage.seek(1.5));
      const shot15B = await page.screenshot({ type: 'png' });

      // Decode real PNG viewport pixels to prove BG blue + Hero gold + FG crimson actually rendered cleanly!
      assert.ok(Buffer.compare(shot15A, shot15B) === 0, 'Full Chromium screenshot at t=1.5 MUST be byte-identical after non-sequential jump');
      assert.ok(Buffer.compare(shot15A, shot325) !== 0, 'Different timestamps must visually move the 2.5D camera & artwork');

      // Inspect center viewport region colors via Chromium canvas helper
      const colorEvidence = await page.evaluate(() => {
        // Sample visible pixels directly inside an offscreen check or verify bounding rects
        const heroImg = document.querySelector('[data-layer-id="char_CHAR_SABER_0"] img');
        const bgImg = document.querySelector('[data-layer-id="bg_sky"] img');
        const c = document.createElement('canvas');
        c.width = 96; c.height = 54;
        const ctx = c.getContext('2d');
        window.__testStage.composition.renderAtTime(1.5, { ctx2d: ctx }); // checks composite render error-free
        const heroBox = heroImg.getBoundingClientRect();
        const bgBox = bgImg.getBoundingClientRect();
        return {
          heroVisibleCenterX: heroBox.left + heroBox.width / 2,
          heroVisibleCenterY: heroBox.top + heroBox.height / 2,
          bgCoveredViewport: bgBox.width >= 960 && bgBox.height >= 540
        };
      });
      assert.equal(colorEvidence.bgCoveredViewport, true);

      // Verify PNG screenshot itself contains non-black painted RGB pixels (extract center sample from shot15A via chromium Image?)
      const sampledPixelColors = await page.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const topSky = [...ctx.getImageData(80, 40, 1, 1).data];
        const centerHero = [...ctx.getImageData(480, 270, 1, 1).data];
        const bottomFg = [...ctx.getImageData(480, 500, 1, 1).data];
        return { topSky, centerHero, bottomFg };
      }, shot15A.toString('base64'));

      // Proof NOT black with WebGL particles:
      // Top sky is deep blue (B > R), Center hero is warm gold (R > B), Bottom foreground is crimson red (R > G, B)!
      assert.ok(sampledPixelColors.topSky[2] > sampledPixelColors.topSky[0] + 25, `Expected blue BG sky pixel, got ${sampledPixelColors.topSky}`);
      assert.ok(sampledPixelColors.centerHero[0] > 140 && sampledPixelColors.centerHero[1] > 110, `Expected golden Hero pixel, got ${sampledPixelColors.centerHero}`);
      assert.ok(sampledPixelColors.bottomFg[0] > sampledPixelColors.bottomFg[1] + 40, `Expected crimson FG pixel, got ${sampledPixelColors.bottomFg}`);

      // 5. Resize viewport & stage -> seek & render again cleanly!
      await page.setViewportSize({ width: 1280, height: 720 });
      const postResize = await page.evaluate(() => {
        window.__testStage.resize(1280, 720);
        const { state, webgl } = window.__testStage.seek(2.0);
        const afterResizeW = window.__testStage.canvas.width;
        const afterResizeH = window.__testStage.canvas.height;
        window.__testStage.dispose();
        const statsAfter = window.__testStage.composition.webgl.getResourceStats();
        return {
          mode: webgl.mode,
          afterResizeW,
          afterResizeH,
          statsAfter,
          activeContexts: window.StudioAPI.getActiveWebGLContextCount(),
          hasPlanes: state.planes.length === 3
        };
      });

      assert.equal(postResize.mode, 'webgl');
      assert.equal(postResize.afterResizeW, 1280);
      assert.equal(postResize.afterResizeH, 720);
      assert.equal(postResize.hasPlanes, true);
      assert.equal(postResize.activeContexts, 0);
      assert.equal(postResize.statsAfter.geometries, 0);
      assert.equal(postResize.statsAfter.materials, 0);
    } finally {
      await browser.close();
      await new Promise(r => server.close(r));
    }
  });
});
