import fs from 'node:fs';
import path from 'node:path';
import { validateDocument } from '../../schemas/schemas.js';
import { AssetError, SceneIsolationError, ValidationError } from '../core/errors.js';
import { atomicWriteJson, commitJsonBatch } from '../core/fs-utils.js';
import { assertValidSceneId, listRegisteredScenes, resolveSceneDir } from '../core/scene-manager.js';
import { inspectAssetFile, getStorageStats } from './media-inspector.js';

const SHOT_ID_RE = /^SH[0-9]{3,}$/;

function readManifest(projectRoot) {
  const p = path.join(projectRoot, 'production', 'asset_manifest.json');
  if (!fs.existsSync(p)) {
    throw new ValidationError(`Missing asset_manifest.json at ${p}`);
  }
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  validateDocument('asset_manifest', doc);
  return { path: p, doc };
}

function writeManifest(manifestPath, doc) {
  doc.updatedAt = new Date().toISOString();
  validateDocument('asset_manifest', doc);
  atomicWriteJson(manifestPath, doc);
}

/**
 * Resolve asset path cleanly within projectRoot, including symlink canonicalization via realpathSync.
 */
function resolveProjectFile(projectRoot, relOrAbs) {
  if (typeof relOrAbs !== 'string' || !relOrAbs.trim()) {
    throw new ValidationError('Asset file_path must be a non-empty string');
  }
  const realRoot = fs.realpathSync(path.resolve(projectRoot));
  const abs = path.isAbsolute(relOrAbs) ? path.resolve(relOrAbs) : path.resolve(realRoot, relOrAbs);
  const rootPrefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (!abs.startsWith(rootPrefix) && abs !== realRoot) {
    throw new AssetError('PATH_OUTSIDE_PROJECT', `Asset path escapes project root: ${relOrAbs}`, { relOrAbs });
  }
  if (fs.existsSync(abs)) {
    const realFile = fs.realpathSync(abs);
    if (!realFile.startsWith(rootPrefix) && realFile !== realRoot) {
      throw new AssetError('SYMLINK_OUTSIDE_PROJECT', `Symlink target escapes project root: ${relOrAbs}`, { relOrAbs, realFile });
    }
    return { abs: realFile, rel: path.relative(realRoot, realFile).split(path.sep).join('/') };
  }
  return { abs, rel: path.relative(realRoot, abs).split(path.sep).join('/') };
}

function walkFilesNonDestructive(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFilesNonDestructive(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/**
 * Register an existing asset file inside the project workspace.
 */
export function registerAsset(projectRoot, input, options = {}) {
  const { reuseIfDuplicate = false, strictBibleLinks = true } = options;
  if (!input || !input.asset_id || !input.file_path || !input.category || !input.asset_name || !input.source) {
    throw new ValidationError('Missing required asset registration fields (asset_id, asset_name, category, file_path, source)');
  }

  const { abs, rel } = resolveProjectFile(projectRoot, input.file_path);
  const inspected = inspectAssetFile(abs);

  const { path: mPath, doc: manifest } = readManifest(projectRoot);

  if (manifest.assets.some(a => a.asset_id === input.asset_id)) {
    throw new AssetError('DUPLICATE_ASSET_ID', `Asset ID "${input.asset_id}" is already registered`, { asset_id: input.asset_id });
  }

  const existingDup = manifest.assets.find(a => a.sha256 === inspected.sha256);
  if (existingDup) {
    if (reuseIfDuplicate) {
      // Verify canonical record is actually healthy & non-rejected on disk before allowing reuse!
      if (existingDup.approval_status === 'rejected') {
        throw new AssetError('CANONICAL_ASSET_UNHEALTHY', `Cannot reuse rejected canonical asset "${existingDup.asset_id}"`, {
          existing_asset_id: existingDup.asset_id,
          approval_status: existingDup.approval_status
        });
      }
      const canonRes = resolveProjectFile(projectRoot, existingDup.file_path);
      const canonInspect = inspectAssetFile(canonRes.abs); // throws MISSING_ASSET_FILE/CORRUPT_MEDIA if broken
      if (canonInspect.sha256 !== existingDup.sha256) {
        throw new AssetError('CANONICAL_ASSET_UNHEALTHY', `Canonical asset "${existingDup.asset_id}" has drifted SHA-256 on disk`, {
          existing_asset_id: existingDup.asset_id
        });
      }
      return { reused: true, canonical: existingDup };
    }
    throw new AssetError(
      'DUPLICATE_ASSET_CONTENT',
      `File matches existing asset "${existingDup.asset_id}" (${existingDup.file_path}) with identical SHA-256 — reuse existing asset instead of duplicating`,
      { existing_asset_id: existingDup.asset_id, sha256: inspected.sha256 }
    );
  }

  const vbPath = path.join(projectRoot, 'production', 'visual_bible.json');
  if (strictBibleLinks && fs.existsSync(vbPath)) {
    const vb = JSON.parse(fs.readFileSync(vbPath, 'utf8'));
    if (input.character_reference && !vb.characters.some(c => c.character_id === input.character_reference)) {
      throw new AssetError('UNKNOWN_CHARACTER_REF', `Character "${input.character_reference}" is not defined in visual_bible.json`, {
        character_reference: input.character_reference
      });
    }
    if (input.environment_reference && !vb.environments.some(e => e.environment_id === input.environment_reference)) {
      throw new AssetError('UNKNOWN_ENVIRONMENT_REF', `Environment "${input.environment_reference}" is not defined in visual_bible.json`, {
        environment_reference: input.environment_reference
      });
    }
  }

  const record = {
    asset_id: input.asset_id,
    asset_name: input.asset_name,
    category: input.category,
    file_path: rel,
    sha256: inspected.sha256,
    byte_size: inspected.byte_size,
    source: input.source,
    resolution: inspected.resolution,
    format: inspected.format,
    transparency: {
      hasAlpha: inspected.transparency.hasAlpha,
      mode: inspected.transparency.mode,
      inspected: inspected.transparency.inspected ?? true,
      variableAlphaDetected: inspected.transparency.variableAlphaDetected ?? null
    },
    ...(inspected.audio ? { audio: inspected.audio } : {}),
    scene_references: [...new Set(input.scene_references || [])],
    shot_references: [...new Set(input.shot_references || [])],
    character_reference: input.character_reference ?? null,
    environment_reference: input.environment_reference ?? null,
    approval_status: 'pending',
    production_notes: input.production_notes || ''
  };

  validateDocument('asset_record', record);
  manifest.assets.push(record);
  writeManifest(mPath, manifest);

  return { reused: false, asset: record, inspected };
}

/**
 * Link an existing canonical asset to a scene/shot using staged journaled writes (rollback on failure).
 */
export function linkAssetToScene(projectRoot, assetId, sceneId, shotId = null) {
  assertValidSceneId(sceneId);
  if (shotId !== null && (typeof shotId !== 'string' || !SHOT_ID_RE.test(shotId))) {
    throw new ValidationError(`Invalid shot_id "${shotId}"`);
  }

  const { path: mPath, doc: manifest } = readManifest(projectRoot);
  const asset = manifest.assets.find(a => a.asset_id === assetId);
  if (!asset) {
    throw new AssetError('ASSET_NOT_FOUND', `Asset "${assetId}" is not in asset_manifest.json`, { asset_id: assetId });
  }

  const sceneDir = resolveSceneDir(projectRoot, sceneId);
  const sceneJsonPath = path.join(sceneDir, 'scene.json');
  if (!fs.existsSync(sceneJsonPath)) {
    throw new ValidationError(`Target scene "${sceneId}" does not exist`);
  }

  const sceneDoc = JSON.parse(fs.readFileSync(sceneJsonPath, 'utf8'));
  const batchOps = [];

  if (shotId) {
    const shot = sceneDoc.shots.find(s => s.shot_id === shotId);
    if (!shot) {
      throw new ValidationError(`Shot "${shotId}" not found inside ${sceneId}`);
    }
    if (shot.scene_id !== sceneId) {
      throw new SceneIsolationError(`Shot ${shotId} belongs to ${shot.scene_id}, not ${sceneId}`);
    }
    shot.asset_refs = [...new Set([...(shot.asset_refs || []), assetId])];
    validateDocument('scene', sceneDoc);
    batchOps.push({ filePath: sceneJsonPath, doc: sceneDoc });
  }

  if (!asset.scene_references.includes(sceneId)) {
    asset.scene_references.push(sceneId);
  }
  if (shotId) {
    const shotRefKey = `${sceneId}:${shotId}`;
    if (!asset.shot_references.includes(shotRefKey)) {
      asset.shot_references.push(shotRefKey);
    }
  }
  manifest.updatedAt = new Date().toISOString();
  validateDocument('asset_manifest', manifest);
  batchOps.push({ filePath: mPath, doc: manifest });

  const sceneAssetsPath = path.join(sceneDir, 'assets.json');
  const sceneAssets = fs.existsSync(sceneAssetsPath)
    ? JSON.parse(fs.readFileSync(sceneAssetsPath, 'utf8'))
    : { scene_id: sceneId, bindings: [] };
  const existingBinding = sceneAssets.bindings.find(b => b.asset_id === assetId);
  const bindingEntry = {
    asset_id: assetId,
    file_path: asset.file_path,
    sha256: asset.sha256,
    category: asset.category,
    resolution: asset.resolution,
    transparency: asset.transparency,
    approval_status: asset.approval_status,
    shots: shotId
      ? [...new Set([...(existingBinding?.shots || []), shotId])]
      : (existingBinding?.shots || [])
  };
  sceneAssets.bindings = [...sceneAssets.bindings.filter(b => b.asset_id !== assetId), bindingEntry];
  batchOps.push({ filePath: sceneAssetsPath, doc: sceneAssets });

  commitJsonBatch(batchOps);
  return { asset_id: assetId, scene_id: sceneId, shot_id: shotId, binding: bindingEntry };
}

/**
 * Approve or reject an asset after live verification & minimum hero resolution gate.
 */
export function approveAsset(
  projectRoot,
  assetId,
  { decision = 'approved', notes = '', minWidth = 1920, minHeight = 1080, allowVectorAnyRes = true, enforceMinResolution = true } = {}
) {
  if (decision !== 'approved' && decision !== 'rejected') {
    throw new ValidationError(`Invalid approval decision "${decision}" — expected "approved" or "rejected"`);
  }

  const { path: mPath, doc: manifest } = readManifest(projectRoot);
  const asset = manifest.assets.find(a => a.asset_id === assetId);
  if (!asset) {
    throw new AssetError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`, { asset_id: assetId });
  }

  if (decision === 'rejected') {
    asset.approval_status = 'rejected';
    asset.production_notes = notes || asset.production_notes;
    writeManifest(mPath, manifest);
    return asset;
  }

  const { abs } = resolveProjectFile(projectRoot, asset.file_path);
  const live = inspectAssetFile(abs);
  if (live.sha256 !== asset.sha256) {
    throw new AssetError('HASH_MISMATCH', `Asset "${assetId}" changed on disk since registration`, { asset_id: assetId });
  }

  const isRasterVisual = ['characters', 'environments', 'foregrounds', 'props', 'effects', 'textures'].includes(asset.category) && asset.format !== 'svg';
  const meetsRes = (allowVectorAnyRes && asset.format === 'svg') || (live.resolution.width >= minWidth && live.resolution.height >= minHeight);
  if (enforceMinResolution && isRasterVisual && !meetsRes) {
    asset.approval_status = 'needs_upscale';
    asset.production_notes = notes || `Below minimum hero threshold ${minWidth}x${minHeight} (actual ${live.resolution.width}x${live.resolution.height})`;
    writeManifest(mPath, manifest);
    throw new AssetError('LOW_RESOLUTION_HERO', asset.production_notes, {
      asset_id: assetId,
      actual: live.resolution,
      required: { width: minWidth, height: minHeight }
    });
  }

  asset.approval_status = 'approved';
  if (notes) asset.production_notes = notes;
  writeManifest(mPath, manifest);
  return asset;
}

/**
 * Filter & browse assets across manifest categories, scenes, shots, alpha, and resolution.
 */
export function browseAssets(projectRoot, filters = {}) {
  const { doc: manifest } = readManifest(projectRoot);
  return manifest.assets
    .filter(a => {
      if (filters.category && a.category !== filters.category) return false;
      if (filters.approval_status && a.approval_status !== filters.approval_status) return false;
      if (filters.character_reference && a.character_reference !== filters.character_reference) return false;
      if (filters.environment_reference && a.environment_reference !== filters.environment_reference) return false;
      if (filters.scene_id && !a.scene_references.includes(filters.scene_id)) return false;
      if (filters.shot_id) {
        const expected = filters.scene_id ? `${filters.scene_id}:${filters.shot_id}` : null;
        const matched = expected
          ? a.shot_references.includes(expected)
          : a.shot_references.some(r => r.endsWith(`:${filters.shot_id}`));
        if (!matched) return false;
      }
      if (filters.hasAlpha !== undefined && a.transparency.hasAlpha !== filters.hasAlpha) return false;
      if (filters.minWidth && a.resolution.width < filters.minWidth) return false;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        if (!a.asset_id.toLowerCase().includes(q) && !a.asset_name.toLowerCase().includes(q)) return false;
      }
      return true;
    })
    .map(a => {
      const absPath = path.resolve(projectRoot, a.file_path);
      return {
        ...a,
        exists_on_disk: fs.existsSync(absPath),
        abs_path: absPath
      };
    });
}

export function getAssetById(projectRoot, assetId) {
  const { doc: manifest } = readManifest(projectRoot);
  const found = manifest.assets.find(a => a.asset_id === assetId);
  if (!found) {
    throw new AssetError('ASSET_NOT_FOUND', `Asset "${assetId}" not found`, { asset_id: assetId });
  }
  return found;
}

/**
 * Bidirectional non-destructive project asset audit.
 */
export function auditAssets(projectRoot) {
  const { doc: manifest } = readManifest(projectRoot);
  const vbPath = path.join(projectRoot, 'production', 'visual_bible.json');
  const vb = fs.existsSync(vbPath) ? JSON.parse(fs.readFileSync(vbPath, 'utf8')) : { characters: [], environments: [] };
  const byId = new Map(manifest.assets.map(a => [a.asset_id, a]));

  const missingFiles = [];
  const corruptedFiles = [];
  const hashMismatches = [];
  const symlinkEscapes = [];
  const brokenSceneReferences = [];
  const brokenShotReferences = [];
  const danglingSceneAssetRefs = [];
  const brokenCharacterReferences = [];
  const brokenEnvironmentReferences = [];
  const unregisteredAssetFiles = [];
  const unapprovedAssets = [];
  const shaMap = new Map();
  const registeredRealPaths = new Set();
  const loadedScenes = new Map();
  let totalAssetBytes = 0;

  for (const scId of listRegisteredScenes(projectRoot)) {
    const scJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'scenes', scId, 'scene.json'), 'utf8'));
    const scAssetsPath = path.join(projectRoot, 'scenes', scId, 'assets.json');
    const scAssets = fs.existsSync(scAssetsPath) ? JSON.parse(fs.readFileSync(scAssetsPath, 'utf8')) : { bindings: [] };
    loadedScenes.set(scId, { scJson, scAssets });
  }

  for (const a of manifest.assets) {
    totalAssetBytes += a.byte_size || 0;
    shaMap.set(a.sha256, [...(shaMap.get(a.sha256) || []), a.asset_id]);

    let abs;
    try {
      abs = resolveProjectFile(projectRoot, a.file_path).abs;
    } catch (err) {
      symlinkEscapes.push({ asset_id: a.asset_id, file_path: a.file_path, error: err.message });
      continue;
    }

    if (!fs.existsSync(abs)) {
      missingFiles.push({ asset_id: a.asset_id, file_path: a.file_path });
    } else {
      registeredRealPaths.add(abs);
      try {
        const live = inspectAssetFile(abs);
        if (live.sha256 !== a.sha256) {
          hashMismatches.push({ asset_id: a.asset_id, expected: a.sha256, actual: live.sha256 });
        }
      } catch (err) {
        corruptedFiles.push({ asset_id: a.asset_id, file_path: a.file_path, error: err.message });
      }
    }

    for (const scId of a.scene_references || []) {
      if (!loadedScenes.has(scId)) {
        brokenSceneReferences.push({ asset_id: a.asset_id, scene_id: scId });
      }
    }
    for (const shRef of a.shot_references || []) {
      const [scId, shId] = shRef.split(':');
      const scEntry = loadedScenes.get(scId);
      if (!scEntry || !scEntry.scJson.shots.some(s => s.shot_id === shId)) {
        brokenShotReferences.push({ asset_id: a.asset_id, shot_reference: shRef });
      }
    }
    if (a.character_reference && !vb.characters.some(c => c.character_id === a.character_reference)) {
      brokenCharacterReferences.push({ asset_id: a.asset_id, character_reference: a.character_reference });
    }
    if (a.environment_reference && !vb.environments.some(e => e.environment_id === a.environment_reference)) {
      brokenEnvironmentReferences.push({ asset_id: a.asset_id, environment_reference: a.environment_reference });
    }
    if (a.approval_status !== 'approved') {
      unapprovedAssets.push({ asset_id: a.asset_id, status: a.approval_status });
    }
  }

  // Reverse verification: scenes -> manifest
  for (const [scId, { scJson, scAssets }] of loadedScenes.entries()) {
    for (const sh of scJson.shots || []) {
      for (const refId of sh.asset_refs || []) {
        const rec = byId.get(refId);
        if (!rec || rec.approval_status === 'rejected') {
          danglingSceneAssetRefs.push({
            scene_id: scId,
            shot_id: sh.shot_id,
            asset_id: refId,
            reason: rec ? `asset status is ${rec.approval_status}` : 'missing from asset_manifest.json'
          });
        }
      }
    }
    for (const b of scAssets.bindings || []) {
      if (!byId.has(b.asset_id)) {
        danglingSceneAssetRefs.push({
          scene_id: scId,
          shot_id: null,
          asset_id: b.asset_id,
          reason: 'binding missing from asset_manifest.json'
        });
      }
    }
  }

  // Non-destructive scan of assets/ directory for orphaned unregistered files
  const diskFiles = walkFilesNonDestructive(path.join(projectRoot, 'assets'));
  for (const df of diskFiles) {
    let realDf = df;
    try { realDf = fs.realpathSync(df); } catch { /* ignore */ }
    if (!registeredRealPaths.has(realDf)) {
      unregisteredAssetFiles.push(path.relative(projectRoot, df).split(path.sep).join('/'));
    }
  }

  const duplicateHashes = [...shaMap.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([sha256, asset_ids]) => ({ sha256, asset_ids }));

  const storage = getStorageStats(projectRoot);
  const clean =
    missingFiles.length === 0 &&
    corruptedFiles.length === 0 &&
    hashMismatches.length === 0 &&
    symlinkEscapes.length === 0 &&
    duplicateHashes.length === 0 &&
    brokenSceneReferences.length === 0 &&
    brokenShotReferences.length === 0 &&
    danglingSceneAssetRefs.length === 0 &&
    brokenCharacterReferences.length === 0 &&
    brokenEnvironmentReferences.length === 0;

  return {
    clean,
    assetCount: manifest.assets.length,
    missingFiles,
    corruptedFiles,
    hashMismatches,
    symlinkEscapes,
    duplicateHashes,
    brokenSceneReferences,
    brokenShotReferences,
    danglingSceneAssetRefs,
    brokenCharacterReferences,
    brokenEnvironmentReferences,
    unregisteredAssetFiles,
    unapprovedAssets,
    diskReport: {
      totalAssetBytes,
      totalAssetMiB: Number((totalAssetBytes / (1024 * 1024)).toFixed(4)),
      availableDiskGiB: storage.freeGiB,
      totalDiskGiB: storage.totalGiB
    }
  };
}
