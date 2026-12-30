import fs from 'node:fs';
import path from 'node:path';
import { validateDocument } from '../../schemas/schemas.js';
import { buildSceneTimeline } from '../timeline/timeline.js';
import { SceneIsolationError, ValidationError } from './errors.js';
import { atomicWriteJson, deepFreeze } from './fs-utils.js';

const SCENE_ID_RE = /^SC[0-9]{3,}$/;

export function assertValidSceneId(sceneId) {
  if (typeof sceneId !== 'string' || !SCENE_ID_RE.test(sceneId)) {
    throw new SceneIsolationError(`Invalid scene ID "${sceneId}" — must match ${SCENE_ID_RE}`, { sceneId });
  }
}

export function resolveSceneDir(projectRoot, sceneId) {
  assertValidSceneId(sceneId);
  const scenesRoot = path.resolve(projectRoot, 'scenes');
  const resolved = path.resolve(scenesRoot, sceneId);
  if (path.dirname(resolved) !== scenesRoot) {
    throw new SceneIsolationError(`Scene path escapes scenes directory: ${sceneId}`, { sceneId });
  }
  return resolved;
}

const PATH_LIKE_KEYS = new Set(['file_path', 'src', 'href', 'xlink_href', 'script', 'module', 'shader', 'url', 'path']);
const PROSE_KEYS = new Set(['notes', 'title', 'emotional_purpose', 'summary', 'description']);

function scanValueForLeakage(node, keyName, sceneId, ptr) {
  if (typeof node === 'string') {
    if (node.includes('window.parent') || node.includes('window.__allScenes')) {
      throw new SceneIsolationError(`Scene ${sceneId} violates runtime isolation contract at ${ptr}`, { sceneId, path: ptr });
    }
    const isPathField = PATH_LIKE_KEYS.has(keyName);
    const hasSceneSubpath = !PROSE_KEYS.has(keyName) && (node.includes('scenes/') || node.includes('scenes\\'));
    if (isPathField || hasSceneSubpath) {
      const normalized = node.replace(/\\/g, '/');
      if (normalized.includes('..')) {
        throw new SceneIsolationError(`Scene ${sceneId} contains parent traversal in path "${node}" at ${ptr}`, { sceneId, path: ptr });
      }
      const match = normalized.match(/scenes\/(SC[0-9]{3,})/);
      if (match && match[1] !== sceneId) {
        throw new SceneIsolationError(`Scene ${sceneId} references foreign scene "${match[1]}" at ${ptr}`, { sceneId, targetId: match[1] });
      }
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((v, i) => scanValueForLeakage(v, keyName, sceneId, `${ptr}[${i}]`));
    return;
  }
  if (node && typeof node === 'object') {
    if ('sharedMutableState' in node && node.sharedMutableState) {
      throw new SceneIsolationError(`Scene ${sceneId} forbids sharedMutableState at ${ptr}`, { sceneId });
    }
    for (const [k, v] of Object.entries(node)) {
      scanValueForLeakage(v, k, sceneId, `${ptr}.${k}`);
    }
  }
}

function assertSceneIsolation(sceneDoc, sceneId) {
  assertValidSceneId(sceneId);
  if (sceneDoc.scene_id !== sceneId) {
    throw new SceneIsolationError(`Document scene_id "${sceneDoc.scene_id}" does not match folder "${sceneId}"`);
  }
  for (const sh of sceneDoc.shots || []) {
    if (sh.scene_id !== sceneId) {
      throw new SceneIsolationError(`Shot ${sh.shot_id} references foreign scene "${sh.scene_id}" inside ${sceneId}`, { sceneId, shotId: sh.shot_id });
    }
  }
  scanValueForLeakage(sceneDoc, '', sceneId, '$');
}

/**
 * Register a standalone scene under scenes/<scene_id>/ and link it in project.json if missing.
 */
export function registerScene(projectRoot, sceneConfig, options = {}) {
  assertValidSceneId(sceneConfig?.scene_id);
  validateDocument('scene', sceneConfig);
  assertSceneIsolation(sceneConfig, sceneConfig.scene_id);
  buildSceneTimeline(sceneConfig, options);

  const sceneDir = resolveSceneDir(projectRoot, sceneConfig.scene_id);
  fs.mkdirSync(sceneDir, { recursive: true });
  fs.mkdirSync(path.join(sceneDir, 'preview'), { recursive: true });
  fs.mkdirSync(path.join(sceneDir, 'renders'), { recursive: true });

  const normalizedScene = { isolated: true, ...sceneConfig };
  atomicWriteJson(path.join(sceneDir, 'scene.json'), normalizedScene);

  const sceneAssetsPath = path.join(sceneDir, 'assets.json');
  if (!fs.existsSync(sceneAssetsPath)) {
    atomicWriteJson(sceneAssetsPath, { scene_id: sceneConfig.scene_id, bindings: [] });
  }

  const projPath = path.join(projectRoot, 'production', 'project.json');
  if (fs.existsSync(projPath)) {
    const proj = JSON.parse(fs.readFileSync(projPath, 'utf8'));
    if (!proj.activeSceneOrder.includes(sceneConfig.scene_id)) {
      proj.activeSceneOrder.push(sceneConfig.scene_id);
      proj.updatedAt = new Date().toISOString();
      atomicWriteJson(projPath, proj);
    }
  }

  return loadScene(projectRoot, sceneConfig.scene_id, options);
}

/**
 * Independently load one scene without loading or touching any other scene.
 */
export function loadScene(projectRoot, sceneId, options = {}) {
  const sceneDir = resolveSceneDir(projectRoot, sceneId);
  const scenePath = path.join(sceneDir, 'scene.json');
  if (!fs.existsSync(scenePath)) {
    throw new ValidationError(`Scene ${sceneId} not found at ${scenePath}`);
  }
  const sceneDoc = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
  validateDocument('scene', sceneDoc);
  assertSceneIsolation(sceneDoc, sceneId);

  const assetsPath = path.join(sceneDir, 'assets.json');
  const sceneAssets = fs.existsSync(assetsPath) ? JSON.parse(fs.readFileSync(assetsPath, 'utf8')) : { scene_id: sceneId, bindings: [] };
  const frozenConfig = deepFreeze(structuredClone(sceneDoc));
  const frozenAssets = deepFreeze(structuredClone(sceneAssets));
  const timeline = buildSceneTimeline(frozenConfig, options);

  const runtimeState = new Map();
  runtimeState.set('scene_id', sceneId);

  return {
    scene_id: sceneId,
    dir: sceneDir,
    config: frozenConfig,
    assets: frozenAssets,
    timeline,
    setLocalState(k, v) { runtimeState.set(k, v); },
    getLocalState(k) { return runtimeState.get(k); }
  };
}

/**
 * Append and validate a new shot inside an existing scene.
 */
export function addShotToScene(projectRoot, sceneId, shotConfig, options = {}) {
  const sceneDir = resolveSceneDir(projectRoot, sceneId);
  validateDocument('shot', shotConfig);
  if (shotConfig.scene_id !== sceneId) {
    throw new SceneIsolationError(`Cannot register shot belonging to ${shotConfig.scene_id} into ${sceneId}`);
  }
  const scenePath = path.join(sceneDir, 'scene.json');
  if (!fs.existsSync(scenePath)) {
    throw new ValidationError(`Scene ${sceneId} does not exist`);
  }
  const sceneDoc = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
  if (sceneDoc.shots.some(s => s.shot_id === shotConfig.shot_id)) {
    throw new ValidationError(`Duplicate shot_id "${shotConfig.shot_id}" inside ${sceneId}`);
  }
  const updated = {
    ...sceneDoc,
    shots: [...sceneDoc.shots, shotConfig]
  };
  validateDocument('scene', updated);
  buildSceneTimeline(updated, options);
  atomicWriteJson(scenePath, updated);
  return loadScene(projectRoot, sceneId, options);
}

export function listRegisteredScenes(projectRoot) {
  const scenesDir = path.join(projectRoot, 'scenes');
  if (!fs.existsSync(scenesDir)) return [];
  return fs.readdirSync(scenesDir, { withFileTypes: true })
    .filter(d => d.isDirectory() && SCENE_ID_RE.test(d.name) && fs.existsSync(path.join(scenesDir, d.name, 'scene.json')))
    .map(d => d.name)
    .sort();
}
