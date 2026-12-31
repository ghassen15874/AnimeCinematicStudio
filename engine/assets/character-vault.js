import fs from 'node:fs';
import path from 'node:path';
import { AssetError, StudioError, ValidationError } from '../core/errors.js';
import { atomicWriteJson, atomicWriteFile } from '../core/fs-utils.js';
import { deepFreeze } from '../core/freeze.js';
import { encodePngRgba } from '../transitions/transition-engine.js';
import {
  sha256BufferOrFile,
  loadImageRgba,
  chromaMatteRgba,
  trimRgbaBounds,
  cropRgbaRect,
  inspectPreparedQuality,
  packSpriteAtlas
} from './prep-pipeline.js';
import { auditCharacterArtContract } from './art-contract.js';

const CHAR_ID_RE = /^CHAR_[A-Z0-9_]{2,64}$/;
const RIG_ID_RE = /^[a-zA-Z0-9_-]{2,64}$/;
const CHAR_SUBDIRS = ['originals', 'turnarounds', 'expressions', 'parts', 'poses', 'atlases', 'previews', 'rigs'];

export function assertValidCharacterId(characterId) {
  if (typeof characterId !== 'string' || !CHAR_ID_RE.test(characterId)) {
    throw new ValidationError(`Invalid characterId "${characterId}" — expected pattern ${CHAR_ID_RE}`);
  }
}

export function resolveCharacterDir(vaultRoot, characterId) {
  assertValidCharacterId(characterId);
  const absVault = path.resolve(vaultRoot);
  const charsRoot = path.resolve(absVault, 'characters');
  const target = path.resolve(charsRoot, characterId);
  if (path.dirname(target) !== charsRoot) {
    throw new AssetError('VAULT_PATH_ESCAPE', `Character path escapes vault/characters: ${characterId}`);
  }
  return target;
}

const CHAR_ID_WITH_VER_RE = /^(CHAR_[A-Z0-9_]{2,64})(?:@(v[0-9]{3,}|[0-9]+))?$/;

function formatVersionTag(numOrTag) {
  if (typeof numOrTag === 'number' && Number.isInteger(numOrTag) && numOrTag >= 1) {
    return `v${String(numOrTag).padStart(3, '0')}`;
  }
  if (typeof numOrTag === 'string') {
    const trimmed = numOrTag.trim();
    if (/^[0-9]+$/.test(trimmed)) return `v${trimmed.padStart(3, '0')}`;
    if (/^v[0-9]{3,}$/.test(trimmed)) return trimmed;
  }
  throw new ValidationError(`Invalid vault version tag "${numOrTag}"`);
}

function copyTreeFilesHashed(srcDir, dstDir, rootForRel, fileHashes) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const sAbs = path.join(srcDir, entry.name);
    const dAbs = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeFilesHashed(sAbs, dAbs, rootForRel, fileHashes);
    } else if (entry.isFile()) {
      const buf = fs.readFileSync(sAbs);
      atomicWriteFile(dAbs, buf);
      const rel = path.relative(rootForRel, dAbs).split(path.sep).join('/');
      fileHashes[rel] = sha256BufferOrFile(buf);
    }
  }
}

/**
 * Publish an immutable, SHA-256 verified snapshot of a Character Pack to publish/vXXX/.
 */
export function publishCharacterVersion(vaultRoot, characterId, { versionTag = null, strictArtContract = false, notes = '' } = {}) {
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  const audit = auditCharacterPack(vaultRoot, characterId);
  if (!audit.valid) {
    throw new AssetError('PUBLISH_AUDIT_FAILED', `Cannot publish character "${characterId}": validation audit failed`, audit);
  }

  const rgbaParts = new Map();
  for (const [id, meta] of Object.entries(character.parts || {})) {
    const abs = resolveVaultAssetFile(vaultRoot, characterId, meta.filePath).abs;
    if (fs.existsSync(abs)) rgbaParts.set(id, loadImageRgba(abs));
  }
  const refAbs = character.turnarounds?.front?.filePath
    ? resolveVaultAssetFile(vaultRoot, characterId, character.turnarounds.front.filePath).abs
    : null;
  const reconAbs = character.reconstructedPreview?.filePath
    ? resolveVaultAssetFile(vaultRoot, characterId, character.reconstructedPreview.filePath).abs
    : null;

  const contractReport = auditCharacterArtContract(character, rgbaParts, {
    referenceRgba: refAbs && fs.existsSync(refAbs) ? loadImageRgba(refAbs) : null,
    reconstructedRgba: reconAbs && fs.existsSync(reconAbs) ? loadImageRgba(reconAbs) : null
  });
  if (strictArtContract && !contractReport.contractPassed) {
    throw new AssetError('ART_CONTRACT_FAILED', `Art contract failed for "${characterId}"`, contractReport);
  }

  const existingVersions = (character.publishedVersions || []).map(v => v.versionTag);
  let nextTag = versionTag ? formatVersionTag(versionTag) : null;
  if (!nextTag) {
    let n = 1;
    while (existingVersions.includes(formatVersionTag(n)) || fs.existsSync(path.join(charDir, 'publish', formatVersionTag(n)))) {
      n++;
    }
    nextTag = formatVersionTag(n);
  }

  const pubRel = `publish/${nextTag}`;
  const { abs: pubDir } = resolveVaultAssetFile(vaultRoot, characterId, pubRel);
  if (fs.existsSync(pubDir)) {
    throw new AssetError('VERSION_IMMUTABLE', `Published snapshot "${characterId}@${nextTag}" already exists and is immutable`);
  }

  fs.mkdirSync(pubDir, { recursive: true });
  const fileHashes = {};
  for (const sub of ['turnarounds', 'expressions', 'parts', 'poses', 'atlases', 'rigs', 'previews']) {
    copyTreeFilesHashed(path.join(charDir, sub), path.join(pubDir, sub), pubDir, fileHashes);
  }
  atomicWriteJson(path.join(pubDir, 'character.json'), { ...character, schemaVersion: 1, publishedVersion: nextTag });
  fileHashes['character.json'] = sha256BufferOrFile(path.join(pubDir, 'character.json'));

  const manifest = {
    schema: 'character_publish_manifest/v1',
    schemaVersion: 1,
    character_id: characterId,
    versionTag: nextTag,
    baseHeightCm: character.baseHeightCm,
    capabilities: {
      completeForFullRigging: audit.completeForFullRigging,
      rigCount: Object.keys(character.rigs || {}).length,
      partCount: Object.keys(character.parts || {}).length,
      expressionCount: Object.keys(character.expressions || {}).length,
      poseCount: Object.keys(character.poses || {}).length
    },
    artContract: {
      passed: contractReport.contractPassed,
      errorCount: contractReport.errorCount,
      warningCount: contractReport.warningCount
    },
    fileHashes,
    notes,
    publishedAt: new Date().toISOString()
  };
  atomicWriteJson(path.join(pubDir, 'manifest.json'), manifest);

  character.publishedVersions = [...(character.publishedVersions || []), {
    versionTag: nextTag,
    manifestPath: `${pubRel}/manifest.json`,
    manifestSha256: sha256BufferOrFile(path.join(pubDir, 'manifest.json')),
    publishedAt: manifest.publishedAt
  }];
  character.latestPublishedVersion = nextTag;
  character.updatedAt = new Date().toISOString();
  atomicWriteJson(path.join(charDir, 'character.json'), character);

  return { characterId, versionTag: nextTag, publishDir: pubDir, manifest };
}

/**
 * Resolve a vault URI ("vault://CHAR_X@v001/..." or unpinned "vault://CHAR_X/...")
 * with strict traversal & symlink confinement plus immutable published SHA-256 verification.
 */
export function resolveVaultAssetRef(vaultRoot, rawUri) {
  if (typeof rawUri !== 'string' || !rawUri.startsWith('vault://')) {
    throw new ValidationError(`Expected vault:// URI, got "${rawUri}"`);
  }
  const absVault = fs.realpathSync(path.resolve(vaultRoot));
  const rawRel = rawUri.slice('vault://'.length).replace(/^\/+/, '');
  if (!rawRel || rawRel.includes('\0') || rawRel.includes('\\') || rawRel.split('/').some(p => p === '..' || p === '.')) {
    throw new StudioError('PATH_TRAVERSAL', `Unsafe vault URI "${rawUri}"`);
  }

  const stripped = rawRel.startsWith('characters/') ? rawRel.slice('characters/'.length) : rawRel;
  const parts = stripped.split('/');
  const headMatch = CHAR_ID_WITH_VER_RE.exec(parts[0]);

  if (headMatch && headMatch[2]) {
    const characterId = headMatch[1];
    const verTag = formatVersionTag(headMatch[2]);
    const subRel = parts.slice(1).join('/');
    if (!subRel) throw new ValidationError(`Vault URI missing asset subpath: "${rawUri}"`);

    const manifestRes = resolveVaultAssetFile(vaultRoot, characterId, `publish/${verTag}/manifest.json`);
    if (!fs.existsSync(manifestRes.abs)) {
      throw new AssetError('PUBLISHED_VERSION_NOT_FOUND', `Published snapshot "${characterId}@${verTag}" not found`);
    }
    const manifest = JSON.parse(fs.readFileSync(manifestRes.abs, 'utf8'));
    const assetRes = resolveVaultAssetFile(vaultRoot, characterId, `publish/${verTag}/${subRel}`);
    if (!fs.existsSync(assetRes.abs)) {
      throw new AssetError('MISSING_RUNTIME_ASSET', `Asset "${subRel}" missing in published snapshot "${characterId}@${verTag}"`);
    }
    const expectedHash = manifest.fileHashes?.[subRel];
    if (expectedHash && sha256BufferOrFile(assetRes.abs) !== expectedHash) {
      throw new AssetError('PUBLISHED_HASH_MISMATCH', `Tampered file "${subRel}" in immutable snapshot "${characterId}@${verTag}"`);
    }
    const vaultRel = path.relative(absVault, assetRes.abs).split(path.sep).join('/');
    return { abs: assetRes.abs, vaultRel, characterId, versionTag: verTag, pinnedSha256: expectedHash || null };
  }

  const charCandidate = path.resolve(absVault, 'characters', stripped);
  const directCandidate = path.resolve(absVault, rawRel);
  const chosen = fs.existsSync(charCandidate) ? charCandidate : directCandidate;
  const prefix = absVault.endsWith(path.sep) ? absVault : absVault + path.sep;
  if (!chosen.startsWith(prefix)) {
    throw new AssetError('VAULT_PATH_ESCAPE', `Vault URI "${rawUri}" escapes vaultRoot`);
  }
  if (!fs.existsSync(chosen)) {
    throw new AssetError('MISSING_RUNTIME_ASSET', `Vault asset does not exist: "${rawUri}"`);
  }
  const realTarget = fs.realpathSync(chosen);
  if (!realTarget.startsWith(prefix)) {
    throw new AssetError('SYMLINK_OUTSIDE_VAULT', `Vault symlink escapes vaultRoot: "${rawUri}"`);
  }
  const vaultRel = path.relative(absVault, realTarget).split(path.sep).join('/');
  return { abs: realTarget, vaultRel, characterId: headMatch ? headMatch[1] : null, versionTag: null, pinnedSha256: null };
}

export function resolveVaultAssetFile(vaultRoot, characterId, relPath) {
  const charDir = resolveCharacterDir(vaultRoot, characterId);
  const realChar = fs.realpathSync(charDir);
  const abs = path.resolve(realChar, relPath);
  const prefix = realChar.endsWith(path.sep) ? realChar : realChar + path.sep;
  if (!abs.startsWith(prefix)) {
    throw new AssetError('VAULT_PATH_ESCAPE', `Vault asset path "${relPath}" escapes character directory`);
  }
  if (fs.existsSync(abs)) {
    const realFile = fs.realpathSync(abs);
    if (!realFile.startsWith(prefix)) {
      throw new AssetError('SYMLINK_OUTSIDE_VAULT', `Symlink "${relPath}" escapes vault character root`);
    }
    return { abs: realFile, rel: path.relative(realChar, realFile).split(path.sep).join('/') };
  }
  return { abs, rel: path.relative(realChar, abs).split(path.sep).join('/') };
}

/**
 * Initialize or update a canonical Character Pack inside vault/characters/<character_id>/.
 */
export function initCharacterPack(vaultRoot, identitySpec) {
  if (!identitySpec || typeof identitySpec !== 'object') {
    throw new ValidationError('initCharacterPack requires an identity specification object');
  }
  assertValidCharacterId(identitySpec.character_id);
  if (!identitySpec.name || typeof identitySpec.name !== 'string') {
    throw new ValidationError('Character pack requires non-empty "name"');
  }

  const charDir = resolveCharacterDir(vaultRoot, identitySpec.character_id);
  for (const sub of CHAR_SUBDIRS) {
    fs.mkdirSync(path.join(charDir, sub), { recursive: true });
  }

  const existingPath = path.join(charDir, 'character.json');
  const existing = fs.existsSync(existingPath) ? JSON.parse(fs.readFileSync(existingPath, 'utf8')) : null;
  const now = new Date().toISOString();

  const characterDoc = {
    schema: 'character_pack/v1',
    character_id: identitySpec.character_id,
    name: identitySpec.name,
    role: identitySpec.role || 'protagonist',
    baseHeightCm: identitySpec.baseHeightCm ?? 172,
    proportions: identitySpec.proportions || '1:7_anime_standard',
    lineArt: identitySpec.lineArt || 'Variable dark ink contour (#121624)',
    hair: identitySpec.hair || '',
    eyes: identitySpec.eyes || '',
    clothing: identitySpec.clothing || '',
    accessories: Array.isArray(identitySpec.accessories) ? identitySpec.accessories : [],
    palette: identitySpec.palette || {},
    paletteHexList: Array.isArray(identitySpec.paletteHexList) ? identitySpec.paletteHexList : [],
    defaultView: identitySpec.defaultView || 'front',
    originals: existing?.originals || [],
    turnarounds: existing?.turnarounds || {},
    expressions: existing?.expressions || {},
    parts: existing?.parts || {},
    poses: existing?.poses || {},
    atlases: existing?.atlases || {},
    rigs: existing?.rigs || {},
    clips: existing?.clips || {},
    reconstructedPreview: existing?.reconstructedPreview || null,
    contactSheets: existing?.contactSheets || {},
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  atomicWriteJson(existingPath, characterDoc);
  return { charDir, character: characterDoc };
}

/**
 * Archive an external generated/imported file into originals/ WITHOUT altering source bytes.
 */
export function archiveOriginalArtwork(vaultRoot, characterId, { sourcePath, originalId, originalName, category, notes = '' }) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new AssetError('MISSING_ORIGINAL_FILE', `Source artwork does not exist: ${sourcePath}`, { sourcePath });
  }
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  const ext = path.extname(sourcePath) || '.png';
  const safeName = originalName || `${originalId}${ext}`;
  const dstRel = `originals/${safeName}`;
  const { abs: dstAbs } = resolveVaultAssetFile(vaultRoot, characterId, dstRel);

  const srcBytes = fs.readFileSync(sourcePath);
  const srcSha = sha256BufferOrFile(srcBytes);
  const meta = loadImageRgba(sourcePath);

  if (fs.existsSync(dstAbs)) {
    const existingSha = sha256BufferOrFile(dstAbs);
    if (existingSha !== srcSha) {
      throw new AssetError('ORIGINAL_IMMUTABLE_CONFLICT', `Refusing to overwrite existing original "${dstRel}" cleanly with different bytes`, { dstRel });
    }
  } else {
    atomicWriteFile(dstAbs, srcBytes);
  }

  const record = {
    originalId,
    category,
    filePath: dstRel,
    sha256: srcSha,
    bytes: srcBytes.length,
    width: meta.width,
    height: meta.height,
    format: ext.replace(/^\./, '').toLowerCase(),
    notes,
    archivedAt: new Date().toISOString()
  };

  character.originals = [...character.originals.filter(o => o.originalId !== originalId), record];
  character.updatedAt = new Date().toISOString();
  atomicWriteJson(path.join(charDir, 'character.json'), character);
  return record;
}

/**
 * Prepare a single asset (turnaround, expression, pose, or separated body part) from an original file
 * cleanly without touching the original file, performing matte/defringe + trim + quality checks.
 */
export function prepareCharacterAsset(vaultRoot, characterId, spec) {
  const {
    id,
    group, // 'turnarounds' | 'expressions' | 'parts' | 'poses'
    sourceRelOrAbs,
    cropRect = null,
    keyMode = 'auto',
    lowThreshold = 16,
    highThreshold = 82,
    padding = 4,
    normalizedPivot = null,
    pivotPx = null,
    attachment = null,
    overlapNotes = '',
    originalId = null
  } = spec;

  if (!['turnarounds', 'expressions', 'parts', 'poses'].includes(group)) {
    throw new ValidationError(`Unsupported character pack group "${group}"`);
  }
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  const srcAbs = path.isAbsolute(sourceRelOrAbs)
    ? sourceRelOrAbs
    : path.resolve(charDir, sourceRelOrAbs);

  let rgbaSrc = loadImageRgba(srcAbs);
  if (cropRect) {
    rgbaSrc = cropRgbaRect(rgbaSrc, cropRect);
  }

  const matted = chromaMatteRgba(rgbaSrc, { keyMode, lowThreshold, highThreshold });
  const trimmed = trimRgbaBounds(matted, { padding, pivotPx, normalizedPivot });
  const qc = inspectPreparedQuality(trimmed, character.paletteHexList || []);

  const outRel = `${group}/${id}.png`;
  const { abs: outAbs } = resolveVaultAssetFile(vaultRoot, characterId, outRel);
  const pngBuffer = encodePngRgba(trimmed.width, trimmed.height, trimmed.rgba);
  atomicWriteFile(outAbs, pngBuffer);
  const preparedSha = sha256BufferOrFile(pngBuffer);

  const entry = {
    id,
    group,
    filePath: outRel,
    sourceOriginalId: originalId,
    sourceCropRect: cropRect,
    matteMode: matted.keyMode,
    width: trimmed.width,
    height: trimmed.height,
    trimBox: trimmed.trimBox,
    pivot: trimmed.pivot,
    attachment: attachment || null,
    overlapNotes,
    sha256: preparedSha,
    bytes: pngBuffer.length,
    qc,
    preparedAt: new Date().toISOString()
  };

  character[group][id] = entry;
  character.updatedAt = new Date().toISOString();
  atomicWriteJson(path.join(charDir, 'character.json'), character);
  return { entry, rgba: trimmed };
}

/**
 * Pack prepared items (e.g., expressions or separated parts) into a bounded <=2048x2048 RGBA atlas cleanly.
 */
export function buildCharacterAtlas(vaultRoot, characterId, { atlasId, items, padding = 4 }) {
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  const packed = packSpriteAtlas(items, { maxWidth: 2048, maxHeight: 2048, padding, atlasAssetId: `AST_${characterId}_${atlasId.toUpperCase()}` });

  const pngRel = `atlases/${atlasId}.png`;
  const jsonRel = `atlases/${atlasId}.json`;
  atomicWriteFile(resolveVaultAssetFile(vaultRoot, characterId, pngRel).abs, packed.pngBuffer);
  atomicWriteJson(resolveVaultAssetFile(vaultRoot, characterId, jsonRel).abs, packed.atlasMeta);

  const record = {
    atlasId,
    filePath: pngRel,
    metaPath: jsonRel,
    width: packed.width,
    height: packed.height,
    sha256: packed.sha256,
    frameCount: Object.keys(packed.atlasMeta.frames).length,
    atlasMeta: packed.atlasMeta
  };
  character.atlases[atlasId] = record;
  character.updatedAt = new Date().toISOString();
  atomicWriteJson(path.join(charDir, 'character.json'), character);
  return record;
}

/**
 * Save a validated CharacterRig2D specification into vault/characters/<CHAR_ID>/rigs/<rigId>.json
 * without copying or duplicating external artwork files.
 */
export function saveCharacterRig(vaultRoot, characterId, rigId, rigSpec) {
  if (typeof rigId !== 'string' || !RIG_ID_RE.test(rigId)) {
    throw new ValidationError(`Invalid rigId "${rigId}"`);
  }
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  fs.mkdirSync(path.join(charDir, 'rigs'), { recursive: true });
  const normalized = {
    schema: 'character_rig_2d/v1',
    ...rigSpec,
    rigId,
    characterId
  };
  const relPath = `rigs/${rigId}.json`;
  const { abs } = resolveVaultAssetFile(vaultRoot, characterId, relPath);
  atomicWriteJson(abs, normalized);
  const sha = sha256BufferOrFile(abs);
  character.rigs = character.rigs || {};
  character.rigs[rigId] = {
    rigId,
    filePath: relPath,
    sha256: sha,
    boneCount: normalized.skeleton?.bones?.length ?? 0,
    meshCount: normalized.meshes?.length ?? 0,
    slotCount: normalized.slots?.length ?? 0,
    updatedAt: new Date().toISOString()
  };
  character.updatedAt = new Date().toISOString();
  atomicWriteJson(path.join(charDir, 'character.json'), character);
  return { filePath: relPath, abs, sha256: sha, rig: normalized };
}

export function loadCharacterRig(vaultRoot, characterId, rigId) {
  if (typeof rigId !== 'string' || !RIG_ID_RE.test(rigId)) {
    throw new ValidationError(`Invalid rigId "${rigId}"`);
  }
  const { character } = loadCharacterPackMutable(vaultRoot, characterId);
  const rec = character.rigs?.[rigId];
  const relPath = rec?.filePath || `rigs/${rigId}.json`;
  const { abs } = resolveVaultAssetFile(vaultRoot, characterId, relPath);
  if (!fs.existsSync(abs)) {
    throw new AssetError('RIG_NOT_FOUND', `Rig "${rigId}" not found for character "${characterId}"`, { characterId, rigId });
  }
  if (rec?.sha256 && sha256BufferOrFile(abs) !== rec.sha256) {
    throw new AssetError('RIG_HASH_MISMATCH', `Rig "${rigId}" SHA-256 mismatch on disk`, { characterId, rigId });
  }
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

function loadCharacterPackMutable(vaultRoot, characterId) {
  const charDir = resolveCharacterDir(vaultRoot, characterId);
  const p = path.join(charDir, 'character.json');
  if (!fs.existsSync(p)) {
    throw new AssetError('CHARACTER_NOT_FOUND', `Character pack "${characterId}" not found in vault`, { characterId });
  }
  return { charDir, character: JSON.parse(fs.readFileSync(p, 'utf8')) };
}

export function loadCharacterPack(vaultRoot, characterId) {
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  return deepFreeze({ charDir, ...character });
}

export function listVaultCharacters(vaultRoot) {
  const charsRoot = path.resolve(vaultRoot, 'characters');
  if (!fs.existsSync(charsRoot)) return [];
  const items = [];
  for (const entry of fs.readdirSync(charsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !CHAR_ID_RE.test(entry.name)) continue;
    const jsonFile = path.join(charsRoot, entry.name, 'character.json');
    if (!fs.existsSync(jsonFile)) continue;
    try {
      const c = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
      items.push({
        character_id: c.character_id,
        name: c.name,
        role: c.role,
        baseHeightCm: c.baseHeightCm,
        defaultView: c.defaultView,
        counts: {
          originals: (c.originals || []).length,
          turnarounds: Object.keys(c.turnarounds || {}).length,
          expressions: Object.keys(c.expressions || {}).length,
          parts: Object.keys(c.parts || {}).length,
          poses: Object.keys(c.poses || {}).length,
          atlases: Object.keys(c.atlases || {}).length
        },
        reconstructedPreview: c.reconstructedPreview || null,
        updatedAt: c.updatedAt
      });
    } catch { /* skip broken folder */ }
  }
  return items.sort((a, b) => a.character_id.localeCompare(b.character_id));
}

/**
 * Audit every file, SHA-256 checksum, transparency flag, halo score, and required view/part cleanly.
 */
export function auditCharacterPack(vaultRoot, characterId) {
  const { charDir, character } = loadCharacterPackMutable(vaultRoot, characterId);
  const missingFiles = [];
  const hashMismatches = [];
  const qualityFailures = [];
  const assetRecords = [];

  for (const orig of character.originals || []) {
    const abs = resolveVaultAssetFile(vaultRoot, characterId, orig.filePath).abs;
    if (!fs.existsSync(abs)) {
      missingFiles.push({ group: 'originals', id: orig.originalId, filePath: orig.filePath });
      continue;
    }
    const liveSha = sha256BufferOrFile(abs);
    if (liveSha !== orig.sha256) {
      hashMismatches.push({ group: 'originals', id: orig.originalId, expected: orig.sha256, actual: liveSha });
    }
  }

  for (const group of ['turnarounds', 'expressions', 'parts', 'poses']) {
    for (const [id, item] of Object.entries(character[group] || {})) {
      const abs = resolveVaultAssetFile(vaultRoot, characterId, item.filePath).abs;
      if (!fs.existsSync(abs)) {
        missingFiles.push({ group, id, filePath: item.filePath });
        continue;
      }
      const liveSha = sha256BufferOrFile(abs);
      if (liveSha !== item.sha256) {
        hashMismatches.push({ group, id, expected: item.sha256, actual: liveSha });
      }
      if (!item.qc?.hasTransparency || !item.qc?.passed) {
        qualityFailures.push({ group, id, qc: item.qc });
      }
      assetRecords.push({
        group,
        id,
        filePath: item.filePath,
        width: item.width,
        height: item.height,
        sha256: item.sha256,
        haloFringeRatio: item.qc?.haloFringeRatio ?? 0,
        paletteMatchRatio: item.qc?.paletteMatchRatio ?? 1
      });
    }
  }

  for (const [atlasId, atl] of Object.entries(character.atlases || {})) {
    const abs = resolveVaultAssetFile(vaultRoot, characterId, atl.filePath).abs;
    if (!fs.existsSync(abs)) {
      missingFiles.push({ group: 'atlases', id: atlasId, filePath: atl.filePath });
      continue;
    }
    if (sha256BufferOrFile(abs) !== atl.sha256) {
      hashMismatches.push({ group: 'atlases', id: atlasId, expected: atl.sha256, actual: sha256BufferOrFile(abs) });
    }
  }

  const requiredViews = ['front', 'side', 'back', 'three_quarter'];
  const missingViews = requiredViews.filter(v => !(character.turnarounds && character.turnarounds[v]));
  const requiredExpressions = ['neutral', 'happy', 'angry', 'sad', 'surprised'];
  const missingExpressions = requiredExpressions.filter(e => !(character.expressions && character.expressions[e]));
  const requiredParts = [
    'head', 'hair_front', 'hair_back', 'torso',
    'upper_arm_l', 'upper_arm_r', 'lower_arm_l', 'lower_arm_r', 'hand_l', 'hand_r',
    'upper_leg_l', 'upper_leg_r', 'lower_leg_l', 'lower_leg_r', 'foot_l', 'foot_r'
  ];
  const missingParts = requiredParts.filter(p => !(character.parts && character.parts[p]));

  const report = {
    schema: 'character_validation_report/v1',
    character_id: characterId,
    generatedAt: new Date().toISOString(),
    valid: missingFiles.length === 0 && hashMismatches.length === 0 && qualityFailures.length === 0 && missingViews.length === 0 && missingExpressions.length === 0,
    completeForFullRigging: missingFiles.length === 0 && hashMismatches.length === 0 && qualityFailures.length === 0 && missingViews.length === 0 && missingExpressions.length === 0 && missingParts.length === 0,
    counts: {
      originals: (character.originals || []).length,
      turnarounds: Object.keys(character.turnarounds || {}).length,
      expressions: Object.keys(character.expressions || {}).length,
      parts: Object.keys(character.parts || {}).length,
      poses: Object.keys(character.poses || {}).length,
      atlases: Object.keys(character.atlases || {}).length
    },
    missingViews,
    missingExpressions,
    missingParts,
    missingFiles,
    hashMismatches,
    qualityFailures,
    assetRecords
  };

  atomicWriteJson(path.join(charDir, 'validation_report.json'), report);
  return report;
}

/**
 * Link a validated Vault character cleanly to a project without copying asset files.
 */
export function linkVaultCharacterToProject(projectRoot, vaultRoot, characterId) {
  const projPath = path.join(projectRoot, 'production', 'project.json');
  const vbPath = path.join(projectRoot, 'production', 'visual_bible.json');
  if (!fs.existsSync(projPath) || !fs.existsSync(vbPath)) {
    throw new ValidationError(`Invalid project workspace at ${projectRoot}`);
  }
  const pack = loadCharacterPack(vaultRoot, characterId);
  const absVault = fs.realpathSync(path.resolve(vaultRoot));
  const proj = JSON.parse(fs.readFileSync(projPath, 'utf8'));
  proj.vaultRoot = absVault;
  proj.updatedAt = new Date().toISOString();
  atomicWriteJson(projPath, proj);

  const vb = JSON.parse(fs.readFileSync(vbPath, 'utf8'));
  const entry = {
    character_id: pack.character_id,
    name: pack.name,
    ...(pack.latestPublishedVersion ? { vaultVersion: pack.latestPublishedVersion } : {}),
    face_proportions: pack.proportions || '1:7 anime standard',
    hair: pack.hair || 'Consistent vault hair',
    eyes: pack.eyes || 'Consistent vault eyes',
    clothing: pack.clothing || 'Consistent vault outfit',
    accessories: [...(pack.accessories || [])],
    body_proportions: `baseHeightCm=${pack.baseHeightCm}`,
    colors: pack.palette || {},
    expressions: Object.keys(pack.expressions || {}).length > 0 ? Object.keys(pack.expressions) : ['neutral'],
    approved_poses: Object.keys(pack.poses || {})
  };
  vb.characters = [...(vb.characters || []).filter(c => c.character_id !== characterId), entry];
  atomicWriteJson(vbPath, vb);

  return { projectId: proj.projectId, vaultRoot: absVault, character_id: characterId, bibleEntry: entry };
}
