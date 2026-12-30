import fs from 'node:fs';
import path from 'node:path';
import { validateDocument, exportSchemaFiles } from '../../schemas/schemas.js';
import { ValidationError } from './errors.js';
import { atomicWriteJson } from './fs-utils.js';

const ASSET_SUBDIRS = ['characters', 'environments', 'backgrounds', 'foregrounds', 'props', 'effects', 'textures', 'audio'];
const PROD_SUBDIRS = ['production', 'production/schemas', 'assets', 'scenes', 'previews', 'renders', 'final'];

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new ValidationError(`Missing required project file (${label}): ${filePath}`, [{ path: label, message: `File not found: ${filePath}` }]);
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new ValidationError(`Malformed JSON in ${label}: ${err.message}`, [{ path: label, message: err.message }]);
  }
}

/**
 * Initialize a complete AnimeCinematicStudio project workspace on disk.
 */
export function createProject(projectRoot, options = {}) {
  const now = new Date().toISOString();
  const projectId = options.projectId || 'anime_project_001';
  const title = options.title || 'Untitled Anime Cinematic';
  const width = options.width ?? 3840;
  const height = options.height ?? 2160;
  const fps = options.fps ?? 24;

  const projectDoc = {
    projectId,
    title,
    width,
    height,
    fps,
    aspectRatio: options.aspectRatio || '16:9',
    codec: options.codec || 'h264',
    colorSpace: options.colorSpace || 'bt709',
    activeSceneOrder: options.activeSceneOrder || [],
    createdAt: now,
    updatedAt: now
  };
  validateDocument('project', projectDoc);

  const scriptDoc = options.script || {
    projectId,
    title,
    logline: 'Pending script breakdown.',
    acts: [],
    characters: [],
    environments: [],
    important_objects: [],
    beats: []
  };
  validateDocument('script', scriptDoc);

  const storyboardDoc = options.storyboard || {
    projectId,
    scenes: []
  };
  validateDocument('storyboard', storyboardDoc);

  const visualBibleDoc = options.visualBible || {
    projectId,
    art_direction: {
      visual_identity: 'Cinematic Japanese anime (high-contrast cel + painterly plates)',
      line_art: 'Variable tapered ink contour (#10121c)',
      shading_approach: 'Multi-stop 2-tone cel shadow + atmospheric rim lighting',
      palette: ['#0a1020', '#1c3b70', '#e6edf8', '#f0c450'],
      lighting_language: 'Cool moonlight/halogen ambient contrast with sharp colored rim accents'
    },
    characters: [],
    environments: []
  };
  validateDocument('visual_bible', visualBibleDoc);

  const assetManifestDoc = {
    projectId,
    version: '1.0.0',
    updatedAt: now,
    assets: []
  };
  validateDocument('asset_manifest', assetManifestDoc);

  for (const dir of PROD_SUBDIRS) fs.mkdirSync(path.join(projectRoot, dir), { recursive: true });
  for (const cat of ASSET_SUBDIRS) fs.mkdirSync(path.join(projectRoot, 'assets', cat), { recursive: true });

  exportSchemaFiles(path.join(projectRoot, 'production', 'schemas'));
  atomicWriteJson(path.join(projectRoot, 'production', 'project.json'), projectDoc);
  atomicWriteJson(path.join(projectRoot, 'production', 'script.json'), scriptDoc);
  atomicWriteJson(path.join(projectRoot, 'production', 'storyboard.json'), storyboardDoc);
  atomicWriteJson(path.join(projectRoot, 'production', 'visual_bible.json'), visualBibleDoc);
  atomicWriteJson(path.join(projectRoot, 'production', 'asset_manifest.json'), assetManifestDoc);

  return loadProject(projectRoot);
}

/**
 * Load & validate all core production files and cross-references of a project workspace.
 */
export function loadProject(projectRoot) {
  const prodDir = path.join(projectRoot, 'production');
  const project = readJson(path.join(prodDir, 'project.json'), 'project.json');
  const script = readJson(path.join(prodDir, 'script.json'), 'script.json');
  const storyboard = readJson(path.join(prodDir, 'storyboard.json'), 'storyboard.json');
  const visual_bible = readJson(path.join(prodDir, 'visual_bible.json'), 'visual_bible.json');
  const asset_manifest = readJson(path.join(prodDir, 'asset_manifest.json'), 'asset_manifest.json');

  validateDocument('project', project);
  validateDocument('script', script);
  validateDocument('storyboard', storyboard);
  validateDocument('visual_bible', visual_bible);
  validateDocument('asset_manifest', asset_manifest);

  for (const [label, doc] of [['script', script], ['storyboard', storyboard], ['visual_bible', visual_bible], ['asset_manifest', asset_manifest]]) {
    if (doc.projectId !== project.projectId) {
      throw new ValidationError(`Mismatched projectId in ${label}.json (${doc.projectId} !== ${project.projectId})`, [
        { path: `${label}.projectId`, message: 'Does not match project.json' }
      ]);
    }
  }

  for (const scId of project.activeSceneOrder) {
    const scFile = path.join(projectRoot, 'scenes', scId, 'scene.json');
    if (!fs.existsSync(scFile)) {
      throw new ValidationError(`Active scene ${scId} missing scene.json at ${scFile}`, [
        { path: '$.activeSceneOrder', message: `Scene ${scId} is not registered on disk` }
      ]);
    }
  }

  return { root: projectRoot, project, script, storyboard, visual_bible, asset_manifest };
}

export function saveVisualBible(projectRoot, visualBibleDoc) {
  validateDocument('visual_bible', visualBibleDoc);
  const loaded = loadProject(projectRoot);
  if (visualBibleDoc.projectId !== loaded.project.projectId) {
    throw new ValidationError('visual_bible projectId mismatch');
  }
  atomicWriteJson(path.join(projectRoot, 'production', 'visual_bible.json'), visualBibleDoc);
  return visualBibleDoc;
}

export function saveScriptAndStoryboard(projectRoot, { script, storyboard }) {
  const loaded = loadProject(projectRoot);
  if (script) {
    validateDocument('script', script);
    if (script.projectId !== loaded.project.projectId) throw new ValidationError('script projectId mismatch');
    atomicWriteJson(path.join(projectRoot, 'production', 'script.json'), script);
  }
  if (storyboard) {
    validateDocument('storyboard', storyboard);
    if (storyboard.projectId !== loaded.project.projectId) throw new ValidationError('storyboard projectId mismatch');
    atomicWriteJson(path.join(projectRoot, 'production', 'storyboard.json'), storyboard);
  }
  return loadProject(projectRoot);
}
