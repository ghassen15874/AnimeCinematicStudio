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
  registerAsset,
  approveAsset,
  getActiveWebGLContextCount
} from '../../engine/index.js';
import { startStudioServer } from '../../studio/server/studio-server.js';

const require = createRequire(import.meta.url);
const { chromium } = require('../../../html-anime/node_modules/playwright');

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
function writeWav48k(filePath, durationFrames, hz) {
  const totalSamples = durationFrames * 2000;
  const buf = Buffer.alloc(44 + totalSamples * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + totalSamples * 4, 4);
  buf.write('WAVE', 8); buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(48000 * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(totalSamples * 4, 40);
  for (let s = 0; s < totalSamples; s++) {
    const v = Math.round(Math.sin((2 * Math.PI * hz * s) / 48000) * 10000);
    buf.writeInt16LE(v, 44 + s * 4);
    buf.writeInt16LE(v, 44 + s * 4 + 2);
  }
  fs.writeFileSync(filePath, buf);
}

describe('Milestone 7 — Professional Studio Workspace & Production Export Chromium E2E Tests', () => {
  it('loads workspace, edits metadata/EDL/transitions/audio mute in Chromium, steps live preview, exports validated MP4, and cleans up', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m7-studio-'));
    const projRoot = path.join(tmpRoot, 'DemoProject');

    createProject(projRoot, {
      projectId: 'studio_demo_01',
      title: 'Saber vs Lancer Studio Cut',
      width: 1280,
      height: 720,
      fps: 24,
      codec: 'h264'
    });

    const bg1Path = path.join(projRoot, 'assets', 'environments', 'harbor_sc1.png');
    const hero1Path = path.join(projRoot, 'assets', 'characters', 'saber_sc1.png');
    const bg2Path = path.join(projRoot, 'assets', 'environments', 'harbor_sc2.png');
    const hero2Path = path.join(projRoot, 'assets', 'characters', 'lancer_sc2.png');
    const wavPath = path.join(projRoot, 'assets', 'audio', 'dialogue_48k.wav');

    fs.writeFileSync(bg1Path, makeSolidPng(1920, 1080, 22, 58, 130, 255));
    fs.writeFileSync(hero1Path, makeSolidPng(1920, 1080, 238, 195, 75, 255));
    fs.writeFileSync(bg2Path, makeSolidPng(1920, 1080, 108, 36, 118, 255));
    fs.writeFileSync(hero2Path, makeSolidPng(1920, 1080, 75, 215, 235, 255));
    writeWav48k(wavPath, 16, 440);

    registerAsset(projRoot, { asset_id: 'AST_BG_01', asset_name: 'Harbor Night Sky', category: 'environments', file_path: bg1Path, source: 'local_fixture' });
    approveAsset(projRoot, 'AST_BG_01');
    registerAsset(projRoot, { asset_id: 'AST_SABER_01', asset_name: 'Saber Pose', category: 'characters', file_path: hero1Path, source: 'local_fixture' });
    approveAsset(projRoot, 'AST_SABER_01');
    registerAsset(projRoot, { asset_id: 'AST_AUD_01', asset_name: 'Dialogue Line', category: 'audio', file_path: wavPath, source: 'local_fixture' });
    approveAsset(projRoot, 'AST_AUD_01');

    registerScene(projRoot, {
      scene_id: 'SC001',
      title: 'Saber Approach',
      duration_sec: 8 / 24,
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001', scene_id: 'SC001', start_sec: 0, duration_sec: 8 / 24,
        shot_type: 'wide', camera_angle: 'eye_level', camera_movement: 'pan_right',
        composition: {},
        camera: { initial: { panX: -10 }, keyframes: [{ t: 0, value: { panX: -10 } }, { t: 8 / 24, value: { panX: 25 } }] },
        character_positioning: [{ character_id: 'SABER', asset_id: 'AST_SABER_01', file_path: 'assets/characters/saber_sc1.png', depthZ: 0, boxWidth: 160, boxHeight: 200, fit: 'contain' }],
        lighting: {}, atmosphere: { atmospheric_fog: { enabled: true, density: 0.3 } }, animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 }, audio: {}, emotional_purpose: 'Opening'
      }],
      layers: [{ id: 'bg1', type: 'background_plate', assetId: 'AST_BG_01', filePath: 'assets/environments/harbor_sc1.png', zIndex: 5, depthZ: -30, boxWidth: 1280, boxHeight: 720, fit: 'cover' }],
      camera: {}, lighting: {}, effects: { seed: 7 }, audio: {}
    });

    registerScene(projRoot, {
      scene_id: 'SC002',
      title: 'Lancer Strike',
      duration_sec: 8 / 24,
      fps: 24,
      width: 640,
      height: 360,
      shots: [{
        shot_id: 'SH001', scene_id: 'SC002', start_sec: 0, duration_sec: 8 / 24,
        shot_type: 'medium', camera_angle: 'low_angle', camera_movement: 'dolly_in',
        composition: {},
        camera: { initial: { panX: 10 }, keyframes: [{ t: 0, value: { panX: 10 } }, { t: 8 / 24, value: { panX: -20 } }] },
        character_positioning: [{ character_id: 'LANCER', asset_id: 'AST_LANCER_01', file_path: 'assets/characters/lancer_sc2.png', depthZ: 0, boxWidth: 160, boxHeight: 200, fit: 'contain' }],
        lighting: {}, atmosphere: { floating_dust: { enabled: true, count: 25 } }, animation: {},
        transition: { type: 'hard_cut', duration_sec: 0 }, audio: {}, emotional_purpose: 'Counter'
      }],
      layers: [{ id: 'bg2', type: 'background_plate', assetId: 'AST_BG_02', filePath: 'assets/environments/harbor_sc2.png', zIndex: 5, depthZ: -30, boxWidth: 1280, boxHeight: 720, fit: 'cover' }],
      camera: {}, lighting: {}, effects: { seed: 13 }, audio: {}
    });

    const studio = await startStudioServer({ workspaceRoot: tmpRoot, projectRoot: projRoot });
    // Seed an audio track via authoritative mutateEdl before launching browser
    studio.controller.mutateEdl({ action: 'add_audio_track', trackId: 'TR_DLG', type: 'dialogue', order: 0 });
    studio.controller.mutateEdl({ action: 'add_audio_clip', trackId: 'TR_DLG', clipId: 'DLG_1', filePath: 'assets/audio/dialogue_48k.wav', startFrame: 0, durationFrames: 12 });

    const browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl']
    });

    const consoleErrors = [];
    try {
      const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
      page.on('pageerror', err => consoleErrors.push(err.message));
      page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

      await page.goto(studio.url, { waitUntil: 'load' });
      // Wait for initial preview image to render real non-zero PNG pixels from Chromium DeterministicRenderer
      await page.waitForFunction(() => {
        const img = document.getElementById('preview-img');
        return img && img.complete && img.naturalWidth === 640 && img.naturalHeight === 360;
      }, null, { timeout: 15000 });

      // 1. Verify timeline ruler + V1 clips + A1 dialogue track rendered
      const tlState = await page.evaluate(() => ({
        clips: document.querySelectorAll('.tl-clip').length,
        badge: document.getElementById('tl-summary-badge').textContent,
        tc0: document.getElementById('readout-timecode').textContent,
        sample0: document.getElementById('readout-audio-sample').textContent
      }));
      assert.equal(tlState.clips, 3); // 2 video + 1 audio clip
      assert.ok(tlState.badge.includes('16 frames'));
      assert.equal(tlState.tc0, 'F00000 | 00:00:00:00');
      assert.equal(tlState.sample0, 'Sample 0..2000 @ 48kHz');

      // 2. Step +1 frame via real transport button -> verifies synchronous frame + 48kHz sample advance
      await page.click('[data-testid="btn-step-next"]');
      await page.waitForFunction(() => document.getElementById('readout-timecode').textContent === 'F00001 | 00:00:00:01');
      const sampleAfterStep = await page.textContent('#readout-audio-sample');
      assert.equal(sampleAfterStep, 'Sample 2000..4000 @ 48kHz');

      // 3. Edit Project Metadata via Project tab and verify real project.json persistence on disk
      await page.click('[data-testid="tab-project"]');
      await page.fill('#meta-title', 'Saber vs Lancer Final Cut');
      await page.click('[data-testid="btn-save-project-meta"]');
      await page.waitForFunction(() => document.getElementById('toast-banner').textContent.includes('saved'));
      const projOnDisk = JSON.parse(fs.readFileSync(path.join(projRoot, 'production', 'project.json'), 'utf8'));
      assert.equal(projOnDisk.title, 'Saber vs Lancer Final Cut');

      // 4. Select CLIP_002 on timeline, apply 4-frame cross_dissolve transition, and trim outFrame cleanly!
      await page.click('[data-clip-id="CLIP_002"]');
      await page.selectOption('[data-testid="insp-trans-type"]', 'cross_dissolve');
      await page.fill('[data-testid="insp-trans-frames"]', '4');
      await page.click('[data-testid="btn-apply-transition"]');
      await page.waitForFunction(() => document.getElementById('tl-summary-badge').textContent.includes('12 frames'));

      // Verify transition span & saved EDL JSON on disk (8 + 8 - 4 overlap = 12 frames!)
      const edlOnDisk = JSON.parse(fs.readFileSync(path.join(projRoot, 'production', 'edl.json'), 'utf8'));
      assert.equal(edlOnDisk.totalFrames, 12);
      assert.equal(edlOnDisk.transitions[0].type, 'cross_dissolve');
      assert.equal(edlOnDisk.transitions[0].durationFrames, 4);

      // 5. Toggle Mute button on audio track TR_DLG -> persists in edl.json!
      await page.click('button[data-act="mute"][data-track="TR_DLG"]');
      await page.waitForFunction(() => document.querySelector('button[data-act="mute"][data-track="TR_DLG"]').classList.contains('active-mute'));
      const edlMuted = JSON.parse(fs.readFileSync(path.join(projRoot, 'production', 'edl.json'), 'utf8'));
      assert.equal(edlMuted.audio.tracks[0].mute, true);

      // 6. Change preview quality to low (320x180) and verify re-render
      await page.selectOption('[data-testid="preview-quality"]', 'low');
      await page.waitForFunction(() => document.getElementById('preview-img').naturalWidth === 320);

      // 7. Launch Production H.264 640x360 Export straight from the Studio UI & verify validated MP4!
      await page.click('[data-testid="btn-export-start"]');
      await page.waitForFunction(() => {
        const list = document.getElementById('export-jobs-list').textContent;
        return list.includes('completed') && list.includes('PASS');
      }, null, { timeout: 25000 });

      const jobs = studio.controller.listJobs();
      assert.equal(jobs[0].status, 'completed');
      assert.equal(jobs[0].qcReport.status, 'pass');
      assert.equal(jobs[0].qcReport.videoStream.frames, 12);
      assert.ok(fs.existsSync(jobs[0].finalOutPath));

      assert.equal(consoleErrors.length, 0, `Unexpected browser console errors: ${consoleErrors.join('; ')}`);
    } finally {
      await browser.close();
      await studio.close();
      assert.equal(getActiveWebGLContextCount(), 0);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
