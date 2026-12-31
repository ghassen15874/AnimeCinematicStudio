import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  createProject,
  registerScene,
  encodePngRgba,
  generateVisemeTrackFromText,
  DeterministicRenderer,
  probeGpuBackend,
  comparePngBuffersParity
} from '../../engine/index.js';
import { startStudioServer } from '../../studio/server/studio-server.js';

const require = createRequire(import.meta.url);
const { chromium } = require('../../../html-anime/node_modules/playwright');

test('Milestone 9.6 — Hardware GPU Probe (RTX 3050), SwiftShader Parity & Telemetry', async () => {
  const probe = await probeGpuBackend({ gpuBackend: 'hardware', preferDiscreteGpu: true });
  assert.equal(probe.requestedBackend, 'hardware');
  assert.equal(probe.isHardwareGpu, true, `Expected real hardware GPU in Chromium, got ${probe.webgl?.unmaskedRenderer}`);
  assert.match(probe.webgl.unmaskedRenderer || '', /NVIDIA|RTX|Intel|AMD|Mesa/i);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m96-gpu-'));
  try {
    createProject(tmpRoot, {
      projectId: 'PROJ_M96_GPU',
      title: 'M9.6 GPU Parity Benchmark',
      width: 640,
      height: 360,
      fps: 24,
      aspectRatio: '16:9',
      codec: 'h264',
      colorSpace: 'bt709'
    });
    const assetsDir = path.join(tmpRoot, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const bgRgba = new Uint8ClampedArray(640 * 360 * 4);
    for (let y = 0; y < 360; y++) {
      for (let x = 0; x < 640; x++) {
        const o = (y * 640 + x) * 4;
        bgRgba[o] = 28 + Math.round((x / 640) * 60);
        bgRgba[o + 1] = 44 + Math.round((y / 360) * 55);
        bgRgba[o + 2] = 108;
        bgRgba[o + 3] = 255;
      }
    }
    fs.writeFileSync(path.join(assetsDir, 'bg.png'), encodePngRgba(640, 360, bgRgba));

    const fgRgba = new Uint8ClampedArray(180 * 180 * 4);
    for (let y = 0; y < 180; y++) {
      for (let x = 0; x < 180; x++) {
        if ((x - 90) ** 2 + (y - 90) ** 2 <= 65 ** 2) {
          const o = (y * 180 + x) * 4;
          fgRgba[o] = 235; fgRgba[o + 1] = 195; fgRgba[o + 2] = 90; fgRgba[o + 3] = 255;
        }
      }
    }
    fs.writeFileSync(path.join(assetsDir, 'hero.png'), encodePngRgba(180, 180, fgRgba));

    registerScene(tmpRoot, {
      scene_id: 'SC001',
      title: 'GPU Parity Test',
      duration_sec: 1.0,
      fps: 24,
      width: 640,
      height: 360,
      camera: { initial: { panX: 0, panY: 0, zoom: 1 }, keyframes: [] },
      lighting: {},
      effects: { atmospheric_fog: { enabled: true, density: 0.25 }, rain: { enabled: true, count: 60 }, seed: 77 },
      audio: {},
      layers: [
        { id: 'bg', type: 'background_plate', src: 'assets/bg.png', depthZ: -20, fit: 'cover', zIndex: 1 },
        { id: 'hero', type: 'character_art', src: 'assets/hero.png', depthZ: 0, fit: 'contain', boxWidth: 180, boxHeight: 180, zIndex: 20 }
      ],
      shots: [{
        shot_id: 'SH001',
        scene_id: 'SC001',
        start_sec: 0,
        duration_sec: 1.0,
        shot_type: 'wide',
        camera_angle: 'eye_level',
        camera_movement: 'slow_zoom_in',
        composition: {},
        lighting: {},
        atmosphere: {},
        animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 },
        audio: {},
        emotional_purpose: 'GPU parity verification'
      }]
    });

    const swRenderer = new DeterministicRenderer({
      projectRoot: tmpRoot, width: 640, height: 360, fps: 24, gpuBackend: 'swiftshader',
      outputDir: path.join(tmpRoot, 'out_sw')
    });
    await swRenderer.initialize();
    await swRenderer.prepare('SC001');
    const swFrames = [];
    for (let f = 0; f < 4; f++) swFrames.push(await swRenderer.renderFrame(f, { label: `sw_${f}` }));
    const swSnap = swRenderer.getResourceSnapshot();
    const swGpuInfo = swRenderer.gpuInfo;
    await swRenderer.dispose();

    const hwRenderer = new DeterministicRenderer({
      projectRoot: tmpRoot, width: 640, height: 360, fps: 24, gpuBackend: 'hardware',
      preferDiscreteGpu: true, requireHardwareGpu: true,
      outputDir: path.join(tmpRoot, 'out_hw')
    });
    await hwRenderer.initialize();
    assert.equal(hwRenderer.gpuInfo.isHardwareGpu, true);
    await hwRenderer.prepare('SC001');
    const hwFrames = [];
    for (let f = 0; f < 4; f++) hwFrames.push(await hwRenderer.renderFrame(f, { label: `hw_${f}` }));
    const hwSnap = hwRenderer.getResourceSnapshot();
    const hwGpuInfo = hwRenderer.gpuInfo;
    await hwRenderer.dispose();

    const parity = comparePngBuffersParity(swFrames[2].pngBuffer, hwFrames[2].pngBuffer);
    console.log('M9_6_GPU_PARITY_TELEMETRY=' + JSON.stringify({
      swiftshader: { renderer: swGpuInfo.unmaskedRenderer, avgFrameRenderMs: swSnap.avgFrameRenderMs },
      hardware: {
        renderer: hwGpuInfo.unmaskedRenderer,
        avgFrameRenderMs: hwSnap.avgFrameRenderMs,
        peakHostVramUsedMb: hwSnap.peakHostVramUsedMb,
        nvidiaTotalVramMb: hwGpuInfo.nvidiaSmi?.memoryTotalMb ?? null
      },
      parityF2: parity
    }));

    assert.equal(parity.withinToleranceMae2, true, `Expected MAE <= 2.0/255 between SwiftShader & RTX 3050, got ${parity.meanAbsErrorPerChannel}`);
    if (hwGpuInfo.nvidiaSmi) {
      assert.ok(hwSnap.peakHostVramUsedMb < 2500, `VRAM must remain < 2.5 GB, got ${hwSnap.peakHostVramUsedMb} MiB`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Milestone 9.6 — Studio Workspace UI E2E (Lip-Sync Strip, Manual Lock, GPU Badge & Undo/Redo)', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m96-studio-ui-'));
  let studio = null;
  let browser = null;

  try {
    createProject(tmpRoot, {
      projectId: 'PROJ_M96_UI',
      title: 'Studio Lip-Sync UI Test',
      width: 640,
      height: 360,
      fps: 24,
      aspectRatio: '16:9',
      codec: 'h264',
      colorSpace: 'bt709'
    });
    const assetsDir = path.join(tmpRoot, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    const bgRgba = new Uint8ClampedArray(640 * 360 * 4);
    for (let i = 0; i < bgRgba.length; i += 4) { bgRgba[i] = 30; bgRgba[i + 1] = 45; bgRgba[i + 2] = 75; bgRgba[i + 3] = 255; }
    fs.writeFileSync(path.join(assetsDir, 'bg.png'), encodePngRgba(640, 360, bgRgba));

    const initialTrack = generateVisemeTrackFromText({ text: 'Hello!', language: 'en', durationFrames: 24 });
    registerScene(tmpRoot, {
      scene_id: 'SC001',
      title: 'UI Dialogue Scene',
      duration_sec: 1.0,
      fps: 24,
      width: 640,
      height: 360,
      camera: { initial: { panX: 0, panY: 0, zoom: 1 }, keyframes: [] },
      lighting: {},
      effects: {},
      audio: {},
      layers: [{ id: 'bg', type: 'background_plate', src: 'assets/bg.png', fit: 'cover', zIndex: 1 }],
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
        visemeTrack: initialTrack,
        emotional_purpose: 'Studio UI E2E'
      }]
    });

    studio = await startStudioServer({ projectRoot: tmpRoot, port: 0 });
    browser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist']
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(studio.url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.__STUDIO_UI?.state?.projectState));

    // Verify GPU capability badge populated
    const gpuText = await page.textContent('#gpu-badge');
    assert.ok(gpuText && gpuText.includes('GPU:'), `Expected GPU badge populated, got "${gpuText}"`);

    // Open Lip-Sync tab and verify existing viseme rows render
    await page.click('[data-testid="tab-lipsync"]');
    await page.waitForSelector('#right-panel-lipsync.active');
    const rowCountInitial = await page.locator('#ls-table-body tr.xs-row').count();
    assert.ok(rowCountInitial >= 1, 'Lip-sync table renders initial events');

    // Apply locked manual viseme edit ('O' on frames 4..8)
    await page.fill('[data-testid="ls-start-frame"]', '4');
    await page.fill('[data-testid="ls-end-frame"]', '8');
    await page.selectOption('[data-testid="ls-viseme-select"]', 'O');
    await page.click('[data-testid="btn-ls-apply-edit"]');
    await page.waitForFunction(() => !document.getElementById('btn-history-undo').disabled);

    const hasLockedO = await page.evaluate(() =>
      window.__STUDIO_UI.state.lipsyncData?.visemeTrack?.events?.some(e => e.startFrame === 4 && e.endFrame === 8 && e.viseme === 'O' && e.locked)
    );
    assert.equal(hasLockedO, true, 'Locked manual viseme O override applied cleanly via Studio UI');

    // Click Undo in Studio topbar & verify Re-do enabled and edit reverted
    await page.click('[data-testid="btn-history-undo"]');
    await page.waitForFunction(() => !document.getElementById('btn-history-redo').disabled);
    const hasLockedAfterUndo = await page.evaluate(() =>
      window.__STUDIO_UI.state.lipsyncData?.visemeTrack?.events?.some(e => e.startFrame === 4 && e.endFrame === 8 && e.viseme === 'O' && e.locked)
    );
    assert.equal(hasLockedAfterUndo, false, 'Topbar Undo cleanly reverted locked viseme edit');

    // Click Redo & verify restoration
    await page.click('[data-testid="btn-history-redo"]');
    await page.waitForFunction(() => !document.getElementById('btn-history-undo').disabled);
    const hasLockedAfterRedo = await page.evaluate(() =>
      window.__STUDIO_UI.state.lipsyncData?.visemeTrack?.events?.some(e => e.startFrame === 4 && e.endFrame === 8 && e.viseme === 'O' && e.locked)
    );
    assert.equal(hasLockedAfterRedo, true, 'Topbar Redo cleanly restored locked viseme edit');
  } finally {
    if (browser) await browser.close();
    if (studio) await studio.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
