import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createProject,
  saveVisualBible,
  registerScene,
  inspectAssetFile,
  registerAsset,
  linkAssetToScene,
  approveAsset,
  browseAssets,
  auditAssets,
  getAssetById,
  AssetError,
  SceneIsolationError,
  ValidationError
} from '../engine/index.js';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Create a genuine valid binary PNG buffer; supports filterType=0 (None) and filterType=1 (Sub)
 * so real encoder-style filtered PNGs are exercised in tests.
 */
function buildRealPng(width, height, withAlpha = true, filterType = 0) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = withAlpha ? 6 : 2;
  const bpp = withAlpha ? 4 : 3;
  const raw = Buffer.alloc((1 + width * bpp) * height);

  if (filterType === 1 && withAlpha) {
    // Sub filter: pixel 0 is opaque (255), pixel 1 alpha delta = -255 (wraps to 1 => decoded alpha 0!)
    const stride = 1 + width * bpp;
    for (let y = 0; y < height; y++) {
      raw[y * stride] = 1; // PNG filter 1 = Sub
      raw[y * stride + 1 + 3] = 255; // pixel 0 alpha = 255 (opaque!)
      if (width > 1) {
        raw[y * stride + 1 + bpp + 3] = 1; // decoded pixel 1 alpha = (255 + 1) & 0xff = 0!
      }
    }
  } else if (withAlpha) {
    raw[1] = 240; raw[2] = 196; raw[3] = 80; raw[4] = 0;
  }

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([sig, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', idat), makePngChunk('IEND', Buffer.alloc(0))]);
}

function buildPaletteTrnsPng(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 3; // Indexed palette
  const plte = Buffer.from([0, 0, 0, 255, 255, 255]);
  const trns = Buffer.from([0, 255]);
  const raw = Buffer.alloc((1 + width) * height);
  return Buffer.concat([
    sig, makePngChunk('IHDR', ihdr), makePngChunk('PLTE', plte), makePngChunk('tRNS', trns),
    makePngChunk('IDAT', zlib.deflateSync(raw)), makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

function buildValidJpeg(width, height, sofMarker = 0xc0) {
  return Buffer.from([
    0xff, 0xd8,             // SOI
    0xff, sofMarker,        // SOF0 / SOF2
    0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, // SOS
    0xaa, 0xbb,             // compressed entropy data
    0xff, 0xd9              // EOI
  ]);
}

function buildWebpVp8(width, height) {
  const chunkPayload = Buffer.from([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, width & 0xff, (width >> 8) & 0x3f, height & 0xff, (height >> 8) & 0x3f]);
  const buf = Buffer.alloc(20 + chunkPayload.length);
  buf.write('RIFF', 0); buf.writeUInt32LE(12 + chunkPayload.length, 4); buf.write('WEBP', 8);
  buf.write('VP8 ', 12); buf.writeUInt32LE(chunkPayload.length, 16);
  chunkPayload.copy(buf, 20);
  return buf;
}

function buildWebpVp8l(width, height, hasAlpha = true) {
  const w1 = width - 1, h1 = height - 1;
  const b1 = w1 & 0xff;
  const b2 = ((w1 >> 8) & 0x3f) | ((h1 & 0x03) << 6);
  const b3 = (h1 >> 2) & 0xff;
  const b4 = ((h1 >> 10) & 0x0f) | (hasAlpha ? 0x10 : 0);
  const payload = Buffer.from([0x2f, b1, b2, b3, b4]);
  const buf = Buffer.alloc(20 + payload.length + 1); // padded even RIFF chunk
  buf.write('RIFF', 0); buf.writeUInt32LE(12 + payload.length, 4); buf.write('WEBP', 8);
  buf.write('VP8L', 12); buf.writeUInt32LE(payload.length, 16);
  payload.copy(buf, 20);
  return buf;
}

function buildWebpVp8x(width, height, hasAlpha = true) {
  const w1 = width - 1, h1 = height - 1;
  const vp8x = Buffer.alloc(10);
  vp8x[0] = hasAlpha ? 0x10 : 0x00;
  vp8x[4] = w1 & 0xff; vp8x[5] = (w1 >> 8) & 0xff; vp8x[6] = (w1 >> 16) & 0xff;
  vp8x[7] = h1 & 0xff; vp8x[8] = (h1 >> 8) & 0xff; vp8x[9] = (h1 >> 16) & 0xff;
  const sub = Buffer.from([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, width & 0xff, (width >> 8) & 0x3f, height & 0xff, (height >> 8) & 0x3f]);
  const totalPayload = 4 + (8 + vp8x.length) + (8 + sub.length);
  const buf = Buffer.alloc(8 + totalPayload);
  buf.write('RIFF', 0); buf.writeUInt32LE(totalPayload, 4); buf.write('WEBP', 8);
  buf.write('VP8X', 12); buf.writeUInt32LE(vp8x.length, 16); vp8x.copy(buf, 20);
  const p2 = 20 + vp8x.length;
  buf.write('VP8 ', p2); buf.writeUInt32LE(sub.length, p2 + 4); sub.copy(buf, p2 + 8);
  return buf;
}

function buildMinimalWav(durationSec = 0.5, byteRateOverride = null) {
  const sr = 48000, ch = 2, bits = 16;
  const samples = Math.floor(sr * durationSec);
  const dataSize = samples * ch * (bits / 8);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(byteRateOverride ?? (sr * ch * 2), 28);
  buf.writeUInt16LE(ch * 2, 32); buf.writeUInt16LE(bits, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function setupStudioProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m35-a-'));
  createProject(root, { projectId: 'asset_test_01', title: 'Asset Hardening Test' });
  saveVisualBible(root, {
    projectId: 'asset_test_01',
    art_direction: {
      visual_identity: 'Cinematic anime',
      line_art: 'Tapered dark ink',
      shading_approach: '2-tone cel',
      palette: ['#0a1020', '#f0c450'],
      lighting_language: 'Moonlight rim'
    },
    characters: [{
      character_id: 'CHAR_SABER',
      name: 'Saber',
      face_proportions: 'Heroic anime',
      hair: 'Blonde crown',
      eyes: 'Emerald',
      clothing: 'Blue/Chrome armor',
      colors: { blue: '#1f499e' },
      expressions: ['focused', 'battle']
    }],
    environments: [{
      environment_id: 'ENV_PIER',
      name: 'Night Pier',
      architecture: 'Dockyard',
      time_of_day: 'night',
      weather: 'rain',
      lighting: 'Halogen spots'
    }]
  });

  const mkScene = scId => ({
    scene_id: scId, title: scId, duration_sec: 6, fps: 24, width: 3840, height: 2160,
    shots: [{
      shot_id: 'SH001', scene_id: scId, start_sec: 0, duration_sec: 6,
      shot_type: 'wide', camera_angle: 'eye_level', camera_movement: 'static',
      composition: {}, lighting: {}, atmosphere: {}, animation: {},
      transition: { type: 'hard_cut', duration_sec: 0 }, audio: {}, emotional_purpose: 'Test anchor'
    }],
    layers: [], camera: {}, lighting: {}, effects: {}, audio: {}
  });
  registerScene(root, mkScene('SC001'));
  registerScene(root, mkScene('SC002'));
  return root;
}

describe('Milestone 3 & 3.5 — Hardened Binary Inspection & Asset Registry', () => {
  it('verifies PNG CRC, Sub-filter alpha, tRNS palette alpha, WebP VP8/VP8L/VP8X, Progressive JPEG, and WAV bounds', () => {
    const root = setupStudioProject();
    try {
      // Real Sub-filtered (filter=1) RGBA PNG MUST detect variable alpha correctly!
      const subPngPath = path.join(root, 'assets/characters/sub_filtered.png');
      fs.writeFileSync(subPngPath, buildRealPng(64, 32, true, 1));
      const subInfo = inspectAssetFile(subPngPath);
      assert.deepEqual(subInfo.resolution, { width: 64, height: 32 });
      assert.equal(subInfo.transparency.mode, 'rgba');
      assert.equal(subInfo.transparency.variableAlphaDetected, true);

      // Indexed palette + tRNS transparency
      const palPath = path.join(root, 'assets/characters/palette_trns.png');
      fs.writeFileSync(palPath, buildPaletteTrnsPng(120, 80));
      assert.equal(inspectAssetFile(palPath).transparency.mode, 'palette_trns');

      // Flipping a byte inside PNG must trigger CRC-32 CORRUPT_MEDIA rejection
      const badCrcBuf = buildRealPng(32, 32, true, 0);
      badCrcBuf[20] ^= 0xff; // corrupt height byte -> CRC mismatch!
      const badCrcPath = path.join(root, 'assets/characters/badcrc.png');
      fs.writeFileSync(badCrcPath, badCrcBuf);
      assert.throws(() => inspectAssetFile(badCrcPath), err => err instanceof AssetError && err.code === 'CORRUPT_MEDIA');

      // Truncated PNG missing IEND rejected
      const truncPng = buildRealPng(32, 32, false).subarray(0, 40);
      const truncPngPath = path.join(root, 'assets/characters/trunc.png');
      fs.writeFileSync(truncPngPath, truncPng);
      assert.throws(() => inspectAssetFile(truncPngPath), AssetError);

      // Progressive JPEG (0xC2 + SOS + EOI) accepted; truncated JPEG missing EOI rejected!
      const progJpg = path.join(root, 'assets/environments/prog.jpg');
      fs.writeFileSync(progJpg, buildValidJpeg(3840, 2160, 0xc2));
      assert.deepEqual(inspectAssetFile(progJpg).resolution, { width: 3840, height: 2160 });

      const truncJpg = path.join(root, 'assets/environments/trunc.jpg');
      fs.writeFileSync(truncJpg, buildValidJpeg(1920, 1080).subarray(0, 16)); // cuts right after SOF!
      assert.throws(() => inspectAssetFile(truncJpg), err => err instanceof AssetError && err.code === 'CORRUPT_MEDIA');

      // WebP VP8, VP8L (alpha), VP8X (alpha) + truncated WebP
      const vp8 = path.join(root, 'assets/environments/bg.webp');
      fs.writeFileSync(vp8, buildWebpVp8(3840, 2160));
      assert.deepEqual(inspectAssetFile(vp8).resolution, { width: 3840, height: 2160 });

      const vp8l = path.join(root, 'assets/characters/sprite.webp');
      fs.writeFileSync(vp8l, buildWebpVp8l(1024, 768, true));
      const vp8lInfo = inspectAssetFile(vp8l);
      assert.deepEqual(vp8lInfo.resolution, { width: 1024, height: 768 });
      assert.equal(vp8lInfo.transparency.hasAlpha, true);

      const vp8x = path.join(root, 'assets/characters/vp8x.webp');
      fs.writeFileSync(vp8x, buildWebpVp8x(2560, 1440, true));
      assert.equal(inspectAssetFile(vp8x).transparency.hasAlpha, true);

      const truncWebp = path.join(root, 'assets/characters/trunc.webp');
      fs.writeFileSync(truncWebp, buildWebpVp8x(1920, 1080, true).subarray(0, 32));
      assert.throws(() => inspectAssetFile(truncWebp), AssetError);

      // WAV valid & byteRate=0 division-by-zero rejection
      const validWav = path.join(root, 'assets/audio/clash.wav');
      fs.writeFileSync(validWav, buildMinimalWav(0.5));
      assert.equal(inspectAssetFile(validWav).audio.durationSec, 0.5);

      const badWav = path.join(root, 'assets/audio/zero_byterate.wav');
      fs.writeFileSync(badWav, buildMinimalWav(0.5, 0));
      assert.throws(() => inspectAssetFile(badWav), err => err instanceof AssetError && err.code === 'CORRUPT_MEDIA');

      // SVG valid percentage width + viewBox passes; XSS / external URLs rejected!
      const safeSvg = path.join(root, 'assets/props/sword.svg');
      fs.writeFileSync(safeSvg, '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 3840 2160"><path d="M0,0 L10,10"/></svg>');
      assert.deepEqual(inspectAssetFile(safeSvg).resolution, { width: 3840, height: 2160 });

      for (const [name, body] of [
        ['xss.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><script>alert(1)</script></svg>'],
        ['onload.svg', '<svg xmlns="http://www.w3.org/2000/svg" onload="evil()" viewBox="0 0 100 100"></svg>'],
        ['ext.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><image href="https://evil.test/x.png"/></svg>']
      ]) {
        const p = path.join(root, 'assets/props', name);
        fs.writeFileSync(p, body);
        assert.throws(() => inspectAssetFile(p), err => err instanceof AssetError && err.code === 'UNSAFE_SVG_CONTENT');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('enforces symlink confinement, traversal guards, deduplication health checks, and shot filtering', () => {
    const root = setupStudioProject();
    const outsideFile = path.join(os.tmpdir(), `outside-${Date.now()}.png`);
    fs.writeFileSync(outsideFile, buildRealPng(3840, 2160, true));
    try {
      const charPng = path.join(root, 'assets/characters/saber_sheet.png');
      fs.writeFileSync(charPng, buildRealPng(3840, 2160, true));
      registerAsset(root, {
        asset_id: 'AST_CHAR_SABER_01',
        asset_name: 'Saber Hero Sheet',
        category: 'characters',
        file_path: 'assets/characters/saber_sheet.png',
        source: 'curated_studio_art',
        character_reference: 'CHAR_SABER'
      });

      // Symlink escaping projectRoot must be blocked
      const symPath = path.join(root, 'assets/characters/evil_link.png');
      fs.symlinkSync(outsideFile, symPath);
      assert.throws(() => registerAsset(root, {
        asset_id: 'AST_SYMLINK_01',
        asset_name: 'Escape Link',
        category: 'characters',
        file_path: 'assets/characters/evil_link.png',
        source: 'sym'
      }), err => err instanceof AssetError && err.code === 'SYMLINK_OUTSIDE_PROJECT');

      // Scene path traversal in linkAssetToScene blocked
      assert.throws(
        () => linkAssetToScene(root, 'AST_CHAR_SABER_01', '../production', 'SH001'),
        SceneIsolationError
      );

      // Zero-copy link & shot filtering + full binding metadata sync
      linkAssetToScene(root, 'AST_CHAR_SABER_01', 'SC001', 'SH001');
      assert.equal(browseAssets(root, { scene_id: 'SC001', shot_id: 'SH001' }).length, 1);
      const sc1Assets = JSON.parse(fs.readFileSync(path.join(root, 'scenes/SC001/assets.json'), 'utf8'));
      assert.ok(sc1Assets.bindings[0].sha256);
      assert.equal(sc1Assets.bindings[0].approval_status, 'pending');

      // Strict decision validation in approveAsset
      assert.throws(
        () => approveAsset(root, 'AST_CHAR_SABER_01', { decision: 'typo_decision' }),
        ValidationError
      );
      approveAsset(root, 'AST_CHAR_SABER_01', { decision: 'approved', minWidth: 3840, minHeight: 2160 });

      // Canonical reuse health check: reject canonical asset, then reuse attempt MUST fail CANONICAL_ASSET_UNHEALTHY
      approveAsset(root, 'AST_CHAR_SABER_01', { decision: 'rejected', notes: 'Line error' });
      const dupCopy = path.join(root, 'assets/characters/saber_dup.png');
      fs.copyFileSync(charPng, dupCopy);
      assert.throws(
        () => registerAsset(root, {
          asset_id: 'AST_DUP_02',
          asset_name: 'Reuse Attempt',
          category: 'characters',
          file_path: 'assets/characters/saber_dup.png',
          source: 'dup'
        }, { reuseIfDuplicate: true }),
        err => err instanceof AssetError && err.code === 'CANONICAL_ASSET_UNHEALTHY'
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      if (fs.existsSync(outsideFile)) fs.unlinkSync(outsideFile);
    }
  });

  it('audits missing files, hash drift, broken shot refs, dangling scene refs, and unregistered files non-destructively', () => {
    const root = setupStudioProject();
    try {
      const p1 = path.join(root, 'assets/characters/hero.png');
      fs.writeFileSync(p1, buildRealPng(3840, 2160, true));
      registerAsset(root, {
        asset_id: 'AST_HERO_01', asset_name: 'Hero', category: 'characters',
        file_path: 'assets/characters/hero.png', source: 'studio'
      });
      approveAsset(root, 'AST_HERO_01', { decision: 'approved' });
      linkAssetToScene(root, 'AST_HERO_01', 'SC001', 'SH001');

      // Also drop an unregistered orphan file on disk
      const orphan = path.join(root, 'assets/props/untracked.png');
      fs.writeFileSync(orphan, buildRealPng(100, 100, true));

      // Inject a dangling scene reference (`AST_MISSING_REF`) and delete SH001 from SC001's shot_references mismatch
      const sc1Path = path.join(root, 'scenes/SC001/scene.json');
      const sc1 = JSON.parse(fs.readFileSync(sc1Path, 'utf8'));
      sc1.shots[0].shot_id = 'SH002'; // breaks manifest SC001:SH001 link!
      sc1.shots[0].asset_refs.push('AST_GHOST_99'); // dangling scene -> manifest ref!
      fs.writeFileSync(sc1Path, JSON.stringify(sc1, null, 2));

      // Mutate hero file on disk -> triggers hashMismatch
      fs.writeFileSync(p1, buildRealPng(3840, 2160, false));

      const report = auditAssets(root);
      assert.equal(report.clean, false);
      assert.equal(report.hashMismatches.length, 1);
      assert.equal(report.brokenShotReferences.length, 1);
      assert.equal(report.danglingSceneAssetRefs.length, 1);
      assert.deepEqual(report.unregisteredAssetFiles, ['assets/props/untracked.png']);
      assert.equal(report.diskReport.totalAssetBytes, getAssetById(root, 'AST_HERO_01').byte_size);
      // Confirm audit was strictly non-destructive (orphan file untouched)
      assert.ok(fs.existsSync(orphan));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
