import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createProject,
  loadProject,
  saveScriptAndStoryboard,
  saveVisualBible,
  registerScene,
  loadScene,
  addShotToScene,
  listRegisteredScenes,
  frameToTime,
  timeToFrame,
  deterministicRandom,
  createKeyframesTrack,
  buildSceneTimeline,
  validateDocument,
  ValidationError,
  SceneIsolationError
} from '../engine/index.js';

function makeTempProjectDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'acs-m35-f-'));
}

function makeShot(sceneId, shotId, start, duration) {
  return {
    shot_id: shotId,
    scene_id: sceneId,
    start_sec: start,
    duration_sec: duration,
    shot_type: 'wide',
    camera_angle: 'low_angle',
    camera_movement: 'dolly_in',
    composition: { rule: 'thirds', focal_point: [0.38, 0.45] },
    character_positioning: [{ character_id: 'CHAR_HERO', x: 0.35, y: 0.72 }],
    background_requirements: ['Harbor night skyline'],
    foreground_requirements: ['Wet bollards'],
    lighting: { key: 'moonlight_blue', rim: 'sodium_amber' },
    atmosphere: { rain: true, mist_density: 0.4 },
    animation: { rig: '2d_cel', layers: 3 },
    transition: { type: 'hard_cut', duration_sec: 0 },
    audio: { ambience: 'harbor_rain', cues: [] },
    emotional_purpose: 'Establish impending duel tension',
    asset_refs: [],
    approval_status: 'draft'
  };
}

function makeScene(sceneId, title, duration = 8) {
  return {
    scene_id: sceneId,
    title,
    duration_sec: duration,
    fps: 24,
    width: 3840,
    height: 2160,
    shots: [
      makeShot(sceneId, 'SH001', 0, 3.5),
      makeShot(sceneId, 'SH002', 3.5, duration - 3.5)
    ],
    layers: [
      { id: 'LAYER_00', role: 'sky' },
      { id: 'LAYER_04', role: 'character' }
    ],
    camera: { mode: '2.5d_perspective' },
    lighting: { preset: 'nocturnal_dock' },
    effects: { rain: true },
    audio: { masterGain: 1 }
  };
}

describe('Milestone 2 & 3.5 — Hardened Core Foundation', () => {
  it('creates, validates, persists, and reloads a complete project structure', () => {
    const root = makeTempProjectDir();
    try {
      const created = createProject(root, {
        projectId: 'fuyuki_test_01',
        title: 'Harbor Duel 4K',
        width: 3840,
        height: 2160,
        fps: 24
      });
      assert.equal(created.project.projectId, 'fuyuki_test_01');
      assert.equal(created.project.width, 3840);
      assert.ok(fs.existsSync(path.join(root, 'production', 'schemas', 'project.schema.json')));

      saveScriptAndStoryboard(root, {
        script: {
          projectId: 'fuyuki_test_01',
          title: 'Harbor Duel 4K',
          logline: 'Two servants cross blades under dock floodlights.',
          acts: [{ act: 1, title: 'Confrontation' }],
          characters: [{ character_id: 'CHAR_HERO', name: 'Knight', role: 'protagonist' }],
          environments: [{ environment_id: 'ENV_HARBOR', name: 'Fuyuki Dock', time_of_day: 'night', weather: 'rain' }],
          important_objects: [],
          beats: [{ beat_id: 'B01', scene_id: 'SC001', summary: 'Stand-off in rain', emotional_state: 'tense' }]
        },
        storyboard: {
          projectId: 'fuyuki_test_01',
          scenes: [{ scene_id: 'SC001', title: 'Dock Approach', shots: [{ shot_id: 'SH001', duration_sec: 3.5 }] }]
        }
      });

      saveVisualBible(root, {
        projectId: 'fuyuki_test_01',
        art_direction: {
          visual_identity: 'Cinematic action anime',
          line_art: 'Crisp variable ink',
          shading_approach: '2-tone cel + bounce rim light',
          palette: ['#070b18', '#1f499e', '#f0c450'],
          lighting_language: 'Halogen backlight + wet ground reflection'
        },
        characters: [{
          character_id: 'CHAR_HERO',
          name: 'Knight',
          face_proportions: '1:7.5 heroic anime',
          hair: 'Blonde crown braid',
          eyes: 'Emerald iris',
          clothing: 'Royal blue coat & chrome cuirass',
          colors: { primary: '#1f499e', accent: '#f0c450' },
          expressions: ['stoic', 'determined']
        }],
        environments: [{
          environment_id: 'ENV_HARBOR',
          name: 'Fuyuki Dock',
          architecture: 'Steel gantry cranes and shipping containers',
          time_of_day: 'night',
          weather: 'heavy_rain',
          lighting: 'Cyan gooseneck lamps'
        }]
      });

      const reloaded = loadProject(root);
      assert.equal(reloaded.script.characters[0].character_id, 'CHAR_HERO');
      assert.equal(reloaded.visual_bible.environments[0].environment_id, 'ENV_HARBOR');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('enforces strict schemas, additionalProperties, unique IDs, and projectId checks', () => {
    const root = makeTempProjectDir();
    try {
      assert.throws(() => validateDocument('project', { projectId: 'bad', title: '', fps: 12 }), ValidationError);

      // Unexpected field rejected (additionalProperties: false)
      assert.throws(
        () => validateDocument('project', {
          projectId: 'valid_id_01', title: 'Test', width: 1920, height: 1080, fps: 24,
          aspectRatio: '16:9', codec: 'h264', colorSpace: 'bt709', activeSceneOrder: [], unexpectedTypo: true
        }),
        err => err instanceof ValidationError && err.issues.some(i => i.code === 'ADDITIONAL_PROPERTY')
      );

      // Duplicate activeSceneOrder rejected
      assert.throws(
        () => validateDocument('project', {
          projectId: 'valid_id_01', title: 'Test', width: 1920, height: 1080, fps: 24,
          aspectRatio: '16:9', codec: 'h264', colorSpace: 'bt709', activeSceneOrder: ['SC001', 'SC001']
        }),
        err => err instanceof ValidationError && err.issues.some(i => i.code === 'UNIQUE_ITEMS')
      );

      // Duplicate shot_id inside scene rejected even during initial registration
      const dupShotScene = makeScene('SC001', 'Dup Shot', 7);
      dupShotScene.shots[1].shot_id = 'SH001';
      assert.throws(
        () => validateDocument('scene', dupShotScene),
        err => err instanceof ValidationError && err.issues.some(i => i.code === 'DUPLICATE_ID')
      );

      createProject(root, { projectId: 'valid_proj_01' });
      assert.throws(
        () => saveScriptAndStoryboard(root, {
          script: {
            projectId: 'wrong_proj_id',
            title: 'Mismatch',
            logline: 'Mismatch',
            characters: [],
            environments: [],
            beats: []
          }
        }),
        ValidationError
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('registers independent scenes, deep-freezes timeline & config, and blocks path traversal / cross-scene leaks', () => {
    const root = makeTempProjectDir();
    try {
      createProject(root, { projectId: 'iso_proj_01' });
      registerScene(root, makeScene('SC001', 'Pier Arrival', 8));
      registerScene(root, makeScene('SC002', 'Rooftop Clash', 8));

      assert.deepEqual(listRegisteredScenes(root), ['SC001', 'SC002']);

      const s1 = loadScene(root, 'SC001');
      const s2 = loadScene(root, 'SC002');

      // Runtime state isolation
      s1.setLocalState('camX', 420);
      assert.equal(s1.getLocalState('camX'), 420);
      assert.equal(s2.getLocalState('camX'), undefined);

      // Deep freeze protects BOTH config AND timeline slot wrappers
      assert.throws(() => { s1.config.title = 'Tampered'; }, TypeError);
      assert.throws(() => { s1.timeline.slots[0].startFrame = 999; }, TypeError);
      assert.throws(() => { s1.timeline.slots[0].shot.asset_refs.push('AST_HACK'); }, TypeError);

      // Path traversal in sceneId must be rejected cleanly
      assert.throws(() => loadScene(root, '../production'), SceneIsolationError);
      assert.throws(() => addShotToScene(root, '../production', makeShot('SC001', 'SH099', 0, 1)), SceneIsolationError);

      // Path leak via layer path rejected; descriptive prose mentioning scenes/SC001 is NOT a false positive
      const safeNotesScene = makeScene('SC005', 'Notes Mention', 8);
      safeNotesScene.notes = 'Callback reference in script to scenes/SC001 mood';
      registerScene(root, safeNotesScene);

      const leakyLayerScene = makeScene('SC003', 'Leaky Layer Scene', 8);
      leakyLayerScene.layers = [{ id: 'L0', file_path: 'scenes/SC001/bg.png' }];
      assert.throws(() => registerScene(root, leakyLayerScene), SceneIsolationError);

      const foreignShotScene = makeScene('SC004', 'Foreign Shot', 8);
      foreignShotScene.shots[0].scene_id = 'SC001';
      assert.throws(() => registerScene(root, foreignShotScene), SceneIsolationError);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('enforces exact 24fps final-frame boundary resolution, gap rejection, and keyframe precision/immutability', () => {
    const root = makeTempProjectDir();
    try {
      createProject(root, { projectId: 'time_proj_01' });
      const sc = makeScene('SC001', 'Shot Bounds', 8);
      registerScene(root, sc);

      const s1 = loadScene(root, 'SC001');
      assert.equal(s1.timeline.totalFrames, 192);

      // CRITICAL boundary fix: t = duration_sec & t = duration_sec - 5e-7 MUST resolve final shot cleanly!
      const atExactEnd = s1.timeline.resolveShotAtTime(8.0);
      assert.ok(atExactEnd !== null);
      assert.equal(atExactEnd.shot_id, 'SH002');
      assert.equal(atExactEnd.progress, 1);
      assert.equal(atExactEnd.frameIndex, 191);

      const nearEnd = s1.timeline.resolveShotAtTime(8.0 - 5e-7);
      assert.ok(nearEnd !== null);
      assert.equal(nearEnd.shot_id, 'SH002');

      // Cut boundary t = 3.5 transitions crisply from SH001 to SH002
      assert.equal(s1.timeline.resolveShotAtTime(3.499).shot_id, 'SH001');
      assert.equal(s1.timeline.resolveShotAtTime(3.5).shot_id, 'SH002');

      // Out of range timestamps return null cleanly
      assert.equal(s1.timeline.resolveShotAtTime(-0.1), null);
      assert.equal(s1.timeline.resolveShotAtTime(8.5), null);

      // Rejects overlapping shot AND rejects unaddressed gap [3.5..5.0]
      const gapped = makeScene('SC009', 'Gapped', 8);
      gapped.shots = [makeShot('SC009', 'SH001', 0, 3.5), makeShot('SC009', 'SH002', 5.0, 3.0)];
      assert.throws(() => buildSceneTimeline(gapped), err => err instanceof ValidationError && err.issues[0].code === 'SHOT_GAP');
      assert.equal(buildSceneTimeline(gapped, { allowGaps: true }).slots.length, 2);

      // Deterministic integer PRNG + real expected value keyframe interpolation & immutability
      assert.equal(frameToTime(24, 24), 1.0);
      assert.equal(timeToFrame(1.5, 24), 36);
      assert.equal(deterministicRandom(999999999, 42), deterministicRandom(999999999, 42));

      const track = createKeyframesTrack([
        { t: 0, value: { x: 100, zoom: 1.0 } },
        { t: 2, value: { x: 500, zoom: 1.4, label: 'peak' }, easing: 'linear' }
      ]);
      const mid = track.evaluate(1.0);
      assert.equal(mid.x, 300);
      assert.ok(Math.abs(mid.zoom - 1.2) < 1e-9);
      // Mutating evaluated value at t=0 must NOT corrupt internal track keyframes
      const startVal = track.evaluate(0);
      startVal.x = -9999;
      assert.equal(track.evaluate(0).x, 100);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
