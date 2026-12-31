import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  createProject,
  registerScene,
  validateDocument,
  chromaMatteRgba,
  trimRgbaBounds,
  detectConnectedRegions,
  inspectPreparedQuality,
  packSpriteAtlas,
  reconstructCharacterFromParts,
  initCharacterPack,
  archiveOriginalArtwork,
  prepareCharacterAsset,
  buildCharacterAtlas,
  auditCharacterPack,
  loadCharacterPack,
  linkVaultCharacterToProject,
  EdlTimeline,
  AssetError
} from '../../engine/index.js';
import { encodePngRgba } from '../../engine/transitions/transition-engine.js';
import { startStudioServer } from '../../studio/server/studio-server.js';

const require = createRequire(import.meta.url);
const { chromium } = require('../../../html-anime/node_modules/playwright');

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const REAL_VAULT = path.join(STUDIO_ROOT, 'vault');
const UI_PREVIEW_DIR = path.join(STUDIO_ROOT, 'previews', 'm9_2_acceptance');

function makeChromaTestImage(w = 160, h = 160) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const inBox1 = x >= 20 && x < 70 && y >= 20 && y < 70;
      const inBox2 = x >= 95 && x < 140 && y >= 85 && y < 140;
      if (inBox1) {
        rgba[o] = 34; rgba[o + 1] = 49; rgba[o + 2] = 82; rgba[o + 3] = 255; // navy part
      } else if (inBox2) {
        rgba[o] = 244; rgba[o + 1] = 162; rgba[o + 2] = 54; rgba[o + 3] = 255; // gold part
      } else {
        rgba[o] = 0; rgba[o + 1] = 255; rgba[o + 2] = 0; rgba[o + 3] = 255; // chroma green
      }
    }
  }
  return { width: w, height: h, rgba };
}

describe('Milestone 9.2 — Character Vault, Artwork Prep Pipeline & Studio Vault UI', () => {
  it('PREP PIPELINE: performs chroma matting, defringe, region detection, trim/pivot, atlas pack, and reconstruction', () => {
    const raw = makeChromaTestImage();
    const matted = chromaMatteRgba(raw, { keyMode: 'auto' });
    assert.equal(matted.keyMode, 'green');
    assert.equal(matted.rgba[3], 0); // green corner becomes transparent

    const regions = detectConnectedRegions(matted, { minArea: 500, padding: 2 });
    assert.equal(regions.length, 2);

    const trimmed = trimRgbaBounds(matted, { padding: 2, pivotPx: { x: 45, y: 45 } });
    assert.ok(trimmed.width < 160 && trimmed.height < 160);
    assert.ok(trimmed.pivot.x > 0 && trimmed.pivot.x < 1);

    const qc = inspectPreparedQuality(matted, ['#223152', '#F4A236']);
    assert.equal(qc.hasTransparency, true);
    assert.equal(qc.haloFringeRatio, 0);
    assert.equal(qc.passed, true);

    const packed = packSpriteAtlas([
      { id: 'part_navy', rgba: trimmed.rgba, width: trimmed.width, height: trimmed.height, pivot: trimmed.pivot },
      { id: 'part_gold', rgba: trimmed.rgba, width: trimmed.width, height: trimmed.height, pivot: { x: 0.5, y: 0.5 } }
    ], { atlasAssetId: 'AST_TEST_ATLAS' });
    assert.ok(packed.width <= 2048 && packed.height <= 2048);
    assert.equal(validateDocument('sprite_atlas', packed.atlasMeta).valid, true);

    const recon = reconstructCharacterFromParts([
      { rgba: trimmed, worldX: 120, worldY: 120, pivot: { x: 0.5, y: 0.5 }, zOrder: 10 },
      { rgba: trimmed, worldX: 130, worldY: 135, pivot: { x: 0.5, y: 0.5 }, zOrder: 20, rotationDeg: 10 }
    ], { width: 256, height: 256 });
    assert.equal(recon.width, 256);
    assert.ok(recon.pngBuffer.length > 200);
  });

  it('VAULT INTEGRITY: preserves originals untouched, enforces traversal/conflict guards, packs, audits, and links cleanly', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m92-vault-'));
    const vaultRoot = path.join(tmp, 'vault');
    const projRoot = path.join(tmp, 'proj');
    const staging = path.join(tmp, 'raw');
    fs.mkdirSync(staging, { recursive: true });

    try {
      const sheet = makeChromaTestImage(220, 220);
      const rawPath = path.join(staging, 'raw_sheet.png');
      fs.writeFileSync(rawPath, encodePngRgba(sheet.width, sheet.height, sheet.rgba));
      const origStatBefore = fs.readFileSync(rawPath);

      initCharacterPack(vaultRoot, {
        character_id: 'CHAR_TEST_HERO',
        name: 'Test Hero',
        baseHeightCm: 170,
        paletteHexList: ['#223152', '#F4A236']
      });

      const origRec = archiveOriginalArtwork(vaultRoot, 'CHAR_TEST_HERO', {
        sourcePath: rawPath,
        originalId: 'ORIG_SHEET',
        originalName: 'raw_sheet.png',
        category: 'turnaround'
      });

      // Archiving different bytes under same originalId must throw ORIGINAL_IMMUTABLE_CONFLICT!
      const altPath = path.join(staging, 'alt.png');
      fs.writeFileSync(altPath, encodePngRgba(64, 64, makeChromaTestImage(64, 64).rgba));
      assert.throws(
        () => archiveOriginalArtwork(vaultRoot, 'CHAR_TEST_HERO', {
          sourcePath: altPath, originalId: 'ORIG_SHEET_ALT', originalName: 'raw_sheet.png', category: 'turnaround'
        }),
        err => err instanceof AssetError && err.code === 'ORIGINAL_IMMUTABLE_CONFLICT'
      );

      for (const view of ['front', 'side', 'back', 'three_quarter']) {
        prepareCharacterAsset(vaultRoot, 'CHAR_TEST_HERO', {
          id: view,
          group: 'turnarounds',
          sourceRelOrAbs: origRec.filePath,
          originalId: origRec.originalId
        });
      }
      for (const expr of ['neutral', 'happy', 'angry', 'sad', 'surprised']) {
        prepareCharacterAsset(vaultRoot, 'CHAR_TEST_HERO', {
          id: expr,
          group: 'expressions',
          sourceRelOrAbs: origRec.filePath,
          originalId: origRec.originalId
        });
      }

      // Originals inside vault AND source remain byte-identical!
      assert.equal(Buffer.compare(origStatBefore, fs.readFileSync(rawPath)), 0);
      assert.equal(Buffer.compare(origStatBefore, fs.readFileSync(path.join(vaultRoot, 'characters', 'CHAR_TEST_HERO', origRec.filePath))), 0);

      const pack = loadCharacterPack(vaultRoot, 'CHAR_TEST_HERO');
      assert.equal(Object.keys(pack.turnarounds).length, 4);
      const audit = auditCharacterPack(vaultRoot, 'CHAR_TEST_HERO');
      assert.equal(audit.valid, true);
      assert.equal(audit.completeForFullRigging, false); // parts not added in this unit check
      assert.equal(audit.missingParts.length, 16);

      // Link character cleanly to a project without copying image bytes
      createProject(projRoot, { projectId: 'm92_proj', width: 640, height: 360 });
      const linked = linkVaultCharacterToProject(projRoot, vaultRoot, 'CHAR_TEST_HERO');
      assert.equal(linked.character_id, 'CHAR_TEST_HERO');
      const reloadedProj = JSON.parse(fs.readFileSync(path.join(projRoot, 'production', 'project.json'), 'utf8'));
      assert.equal(reloadedProj.vaultRoot, fs.realpathSync(vaultRoot));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('REAL CHAR_HARUTO VAULT & STUDIO UI E2E: audits complete 19-part CHAR_HARUTO pack and captures live Chromium Vault UI preview', async () => {
    const harutoAudit = auditCharacterPack(REAL_VAULT, 'CHAR_HARUTO');
    assert.equal(harutoAudit.counts.originals, 6);
    assert.equal(harutoAudit.counts.turnarounds, 4);
    assert.equal(harutoAudit.counts.expressions, 7);
    assert.equal(harutoAudit.counts.parts, 19);
    assert.equal(harutoAudit.counts.poses, 7);
    assert.equal(harutoAudit.counts.atlases, 5);
    assert.equal(harutoAudit.valid, true);
    assert.equal(harutoAudit.completeForFullRigging, true);
    assert.deepEqual(harutoAudit.missingParts, []);
    assert.equal(harutoAudit.hashMismatches.length, 0);
    assert.equal(harutoAudit.qualityFailures.length, 0);

    const harutoPack = loadCharacterPack(REAL_VAULT, 'CHAR_HARUTO');
    assert.equal(harutoPack.reconstructedPreview, 'previews/full_body_reconstructed.png');
    assert.ok(fs.existsSync(path.join(harutoPack.charDir, harutoPack.reconstructedPreview)));

    // Launch Studio UI pointed cleanly at a temporary tiny workspace linked to REAL_VAULT
    const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m92-ui-'));
    const srv = await (async () => {
      createProject(tmpProj, { projectId: 'm92_vault_ui', width: 640, height: 360, codec: 'h264' });
      const bgRel = 'assets/environments/bg.png';
      fs.writeFileSync(path.join(tmpProj, bgRel), encodePngRgba(640, 360, makeChromaTestImage(640, 360).rgba));
      registerScene(tmpProj, {
        scene_id: 'SC001',
        title: 'Vault Preview Host',
        duration_sec: 1,
        fps: 24,
        width: 640,
        height: 360,
        shots: [{
          shot_id: 'SH001', scene_id: 'SC001', start_sec: 0, duration_sec: 1,
          shot_type: 'medium', camera_angle: 'eye_level', camera_movement: 'static',
          composition: {}, lighting: {}, atmosphere: {}, animation: {},
          transition: { type: 'hard_cut', duration_sec: 0 }, audio: {},
          emotional_purpose: 'Host project for Vault UI check'
        }],
        layers: [{ id: 'bg', type: 'background_plate', filePath: bgRel, zIndex: 10, depthZ: -10, fit: 'cover' }],
        camera: {}, lighting: {}, effects: {}, audio: {}
      });
      const compiledEdl = new EdlTimeline({
        edlId: 'EDL_UI',
        projectId: 'm92_vault_ui',
        fps: 24,
        sceneOrder: ['SC001'],
        clips: [{ clipId: 'CLIP_01', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 24 }]
      });
      fs.writeFileSync(path.join(tmpProj, 'production', 'edl.json'), JSON.stringify({
        ...compiledEdl.toJSON(),
        audio: { tracks: [] }
      }));

      return await startStudioServer({ workspaceRoot: tmpProj, projectRoot: tmpProj, vaultRoot: REAL_VAULT });
    })();

    const browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl']
    });

    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
      await page.goto(srv.url, { waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(window.__STUDIO_UI?.state?.projectState));

      // Switch to Character Vault tab, select CHAR_HARUTO, verify thumbnails + preview click!
      await page.click('[data-testid="tab-vault"]');
      await page.waitForSelector('[data-vault-char-id="CHAR_HARUTO"]');
      await page.click('[data-vault-char-id="CHAR_HARUTO"]');
      await page.waitForSelector('[data-testid="vault-inspector-card"]:not(.hidden)');
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('#insp-vault-gallery img')];
        return imgs.length >= 10 && imgs.every(im => im.complete && im.naturalWidth > 0);
      });

      // Click first Vault gallery preview ("Reconstructed Preview") to load into main center viewport
      await page.click('#insp-vault-gallery .vault-thumb-card');
      await page.waitForFunction(() => {
        const im = document.getElementById('preview-img');
        return im && im.src.includes('/api/vault/character/CHAR_HARUTO/file') && im.complete && im.naturalWidth > 0;
      });

      fs.mkdirSync(UI_PREVIEW_DIR, { recursive: true });
      const uiShot = await page.screenshot({ type: 'png' });
      fs.writeFileSync(path.join(UI_PREVIEW_DIR, 'studio_vault_ui_preview.png'), uiShot);

      // Test interactive Link button cleanly against temp project
      await page.click('[data-testid="btn-vault-link"]');
      await page.waitForFunction(() => {
        const b = document.getElementById('toast-banner');
        return b && b.textContent.includes('Linked CHAR_HARUTO');
      });
      const updatedProj = JSON.parse(fs.readFileSync(path.join(tmpProj, 'production', 'project.json'), 'utf8'));
      assert.equal(updatedProj.vaultRoot, fs.realpathSync(REAL_VAULT));
    } finally {
      await browser.close();
      await srv.close();
      fs.rmSync(tmpProj, { recursive: true, force: true });
    }
  });
});
