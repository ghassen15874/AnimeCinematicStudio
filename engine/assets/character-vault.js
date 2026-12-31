import fs from 'node:fs';
import path from 'node:path';
import { AssetError, ValidationError } from '../core/errors.js';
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

const CHAR_ID_RE = /^CHAR_[A-Z0-9_]{2,64}$/;
const CHAR_SUBDIRS = ['originals', 'turnarounds', 'expressions', 'parts', 'poses', 'atlases', 'previews'];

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
