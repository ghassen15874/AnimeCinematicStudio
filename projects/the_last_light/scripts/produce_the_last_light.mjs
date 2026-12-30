import fs from 'node:fs';
import path from 'node:path';
import {
  createProject,
  saveScriptAndStoryboard,
  saveVisualBible,
  registerAsset,
  approveAsset,
  linkAssetToScene,
  registerScene,
  loadScene,
  EdlTimeline,
  AudioTimelineEngine,
  SynchronizedTimeline,
  DeterministicRenderer,
  ProductionExporter,
  atomicWriteJson
} from '../../../engine/index.js';
import { TransitionEngine } from '../../../engine/transitions/transition-engine.js';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

function buildProjectAndScenes() {
  // Wipe only metadata/scenes so fresh rebuild is deterministic while keeping raw_assets/ & assets/ intact
  for (const dir of ['production', 'scenes']) {
    fs.rmSync(path.join(PROJECT_ROOT, dir), { recursive: true, force: true });
  }

  createProject(PROJECT_ROOT, {
    projectId: 'the_last_light',
    title: 'THE LAST LIGHT — Blue-Hour Rooftop Sequence',
    width: 1280,
    height: 720,
    fps: 24,
    aspectRatio: '16:9',
    codec: 'h264',
    colorSpace: 'bt709'
  });

  saveVisualBible(PROJECT_ROOT, {
    projectId: 'the_last_light',
    art_direction: {
      visual_identity: 'Theatrical Makoto Shinkai / ufotable-inspired blue-hour anime film aesthetic',
      line_art: 'Clean variable dark navy/charcoal ink contour (#10121e)',
      shading_approach: 'Two-tone cel shadows balanced with warm amber twilight rim lighting',
      palette: ['#0d1a38', '#234078', '#dbe6f7', '#e8b468', '#f05468'],
      lighting_language: 'Cool cobalt twilight ambient fill contrasted by low golden-amber horizon rim light ("the last light")',
      texture: 'Painterly wet concrete reflections, atmospheric dusk haze',
      detail_level: 'High-detail skyline architecture + sharp anime character eyes & wind-blown fabric'
    },
    characters: [{
      character_id: 'CHAR_RENJI',
      name: 'Renji',
      face_proportions: 'Lean 18-year-old anime proportions, defined jaw, earnest expression',
      hair: 'Tousled wind-swept short dark indigo-black locks catching warm rim highlights',
      eyes: 'Warm expressive amber-brown anime irises with skylight catchlights',
      clothing: 'Long unbuttoned dark slate-navy trench coat, charcoal inner shirt, cool ice-grey woven scarf with tassels',
      accessories: ['Ice-grey woven scarf'],
      body_proportions: 'Tall slender teenage silhouette',
      colors: { hair: '#181e30', eye: '#a66830', coat: '#243146', scarf: '#cfd8e4' },
      expressions: ['contemplative', 'emotional_gaze'],
      approved_poses: ['standing_three_quarter', 'closeup_horizon_gaze']
    }],
    environments: [{
      environment_id: 'ENV_ROOFTOP_DUSK',
      name: 'Urban Apartment Rooftop at Blue Hour',
      architecture: 'Weathered concrete deck with shallow rainwater puddles, concrete parapet wall, galvanized metal safety railing, rooftop HVAC vent unit',
      geography: 'Elevated overlooking a dense Tokyo-style skyline with glowing towers and horizon rain clouds',
      time_of_day: 'Blue-hour dusk immediately after rainfall',
      weather: 'Clearing twilight drizzle with gentle cool wind',
      lighting: 'Deep cobalt sky zenith, warm amber sunset seam behind cloud shelf',
      color_continuity: 'Unified BT.709 cool twilight base + warm horizon accents across all 4 shots'
    }]
  });

  saveScriptAndStoryboard(PROJECT_ROOT, {
    script: {
      projectId: 'the_last_light',
      title: 'THE LAST LIGHT',
      logline: 'Standing high above a rain-washed Japanese metropolis at blue hour, Renji watches the final golden seam of sunset break across receding storm clouds.',
      characters: [{ character_id: 'CHAR_RENJI', name: 'Renji', role: 'protagonist', description: 'Reflective youth in dark coat and ice-grey scarf' }],
      environments: [{ environment_id: 'ENV_ROOFTOP_DUSK', name: 'Rooftop After Rain', time_of_day: 'Blue-hour dusk', weather: 'Light drizzle & wind' }],
      beats: [
        { beat_id: 'B01', scene_id: 'SC001', summary: 'Establishing wide skyline & rain-soaked rooftop reveal', emotional_state: 'solitude' },
        { beat_id: 'B02', scene_id: 'SC002', summary: 'Slow dolly approach through multi-plane depth as wind lifts Renji coat and scarf', emotional_state: 'anticipation' },
        { beat_id: 'B03', scene_id: 'SC003', summary: 'Emotional close-up illuminated by warm twilight rim light and bokeh city', emotional_state: 'quiet_hope' },
        { beat_id: 'B04', scene_id: 'SC004', summary: 'Final lingering composition fading slowly into twilight black', emotional_state: 'resolution' }
      ]
    },
    storyboard: {
      projectId: 'the_last_light',
      scenes: [
        { scene_id: 'SC001', title: 'Shot A — Establishing Rooftop', shots: [{ shot_id: 'SH001', shot_type: 'wide', duration_sec: 4, summary: 'Wide skyline and rooftop reveal' }] },
        { scene_id: 'SC002', title: 'Shot B — Cinematic Approach', shots: [{ shot_id: 'SH001', shot_type: 'medium', duration_sec: 5.5, summary: 'Slow dolly with multi-plane parallax and wind' }] },
        { scene_id: 'SC003', title: 'Shot C — Emotional Close-Up', shots: [{ shot_id: 'SH001', shot_type: 'close_up', duration_sec: 4.5, summary: 'Shallow-DOF emotional close-up with warm rim light' }] },
        { scene_id: 'SC004', title: 'Shot D — Final Composition', shots: [{ shot_id: 'SH001', shot_type: 'close_up', duration_sec: 2.5, summary: 'Hold final light composition and cinematic fade out' }] }
      ]
    }
  });

  // Register & approve all visual and 48kHz audio assets cleanly
  const assetSpecs = [
    { asset_id: 'AST_BG_SKYLINE', asset_name: 'Blue-Hour City Skyline', category: 'environments', file_path: 'assets/environments/skyline_bluehour.png', source: 'nano_banana_gen', environment_reference: 'ENV_ROOFTOP_DUSK', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_ENV_ROOFTOP', asset_name: 'Rain-Wet Rooftop Terrace', category: 'environments', file_path: 'assets/environments/rooftop_terrace.png', source: 'nano_banana_gen_matted', environment_reference: 'ENV_ROOFTOP_DUSK', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_FG_RAILING', asset_name: 'Foreground Rooftop Railing', category: 'foregrounds', file_path: 'assets/foregrounds/fg_railing.png', source: 'nano_banana_gen_matted', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_CHAR_STAND_BODY', asset_name: 'Renji Standing Body', category: 'characters', file_path: 'assets/characters/protagonist_stand_body.png', source: 'nano_banana_gen_layered', character_reference: 'CHAR_RENJI', approveOpts: { minWidth: 800, minHeight: 1000 } },
    { asset_id: 'AST_CHAR_STAND_SCARF', asset_name: 'Renji Standing Scarf Flutter', category: 'characters', file_path: 'assets/characters/protagonist_stand_scarf.png', source: 'nano_banana_gen_layered', character_reference: 'CHAR_RENJI', approveOpts: { minWidth: 800, minHeight: 1000 } },
    { asset_id: 'AST_CHAR_CLOSE_BODY', asset_name: 'Renji Close-Up Portrait', category: 'characters', file_path: 'assets/characters/protagonist_closeup_body.png', source: 'nano_banana_gen_layered', character_reference: 'CHAR_RENJI', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_CHAR_CLOSE_SCARF', asset_name: 'Renji Close-Up Scarf Flutter', category: 'characters', file_path: 'assets/characters/protagonist_closeup_scarf.png', source: 'nano_banana_gen_layered', character_reference: 'CHAR_RENJI', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_FX_RAIN_FAR', asset_name: 'Far Depth Rain Streaks', category: 'effects', file_path: 'assets/effects/rain_far_depth.png', source: 'procedural_rgba_fx', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_FX_RAIN_MID', asset_name: 'Mid Depth Rain Streaks', category: 'effects', file_path: 'assets/effects/rain_mid_depth.png', source: 'procedural_rgba_fx', approveOpts: { minWidth: 1280, minHeight: 720 } },
    { asset_id: 'AST_AUD_RAIN', asset_name: 'Rain Ambience 48kHz', category: 'audio', file_path: 'assets/audio/rain_ambience_48k.wav', source: 'dsp_synth_48k', approveOpts: {} },
    { asset_id: 'AST_AUD_WIND', asset_name: 'Wind Gusts 48kHz', category: 'audio', file_path: 'assets/audio/wind_ambience_48k.wav', source: 'dsp_synth_48k', approveOpts: {} },
    { asset_id: 'AST_AUD_MUSIC', asset_name: 'Original Twilight Score 48kHz', category: 'audio', file_path: 'assets/audio/music_score_48k.wav', source: 'dsp_synth_48k', approveOpts: {} },
    { asset_id: 'AST_AUD_SFX', asset_name: 'Transition Swells 48kHz', category: 'audio', file_path: 'assets/audio/transition_swells_48k.wav', source: 'dsp_synth_48k', approveOpts: {} }
  ];

  for (const a of assetSpecs) {
    registerAsset(PROJECT_ROOT, a);
    approveAsset(PROJECT_ROOT, a.asset_id, a.approveOpts);
  }

  // Helper for periodic falling rain keyframes across shot duration
  const rainFallKeyframes = (dur, y0 = -240, y1 = 220) => [
    { t: 0, easing: 'linear', value: { y: y0, x: 25 } },
    { t: dur, easing: 'linear', value: { y: y1, x: -35 } }
  ];

  // SCENE 1 — Shot A (0–4s): Wide Establishing View
  const sc001 = registerScene(PROJECT_ROOT, {
    scene_id: 'SC001',
    title: 'Shot A — Establishing Blue-Hour Rooftop',
    duration_sec: 4.0,
    fps: 24,
    width: 1280,
    height: 720,
    shots: [{
      shot_id: 'SH001',
      scene_id: 'SC001',
      start_sec: 0,
      duration_sec: 4.0,
      shot_type: 'wide',
      camera_angle: 'eye_level',
      camera_movement: 'slow_zoom_in',
      composition: { framing: 'wide_establishing_rule_of_thirds' },
      camera: {
        initial: { focalLength: 35, fovDeg: 48, focusDistance: 46, aperture: 4.5, panX: -35, panY: -10, dollyZ: 0, zoom: 1.0 },
        keyframes: [
          { t: 0, easing: 'ease_in_out', value: { panX: -35, panY: -12, dollyZ: 0, zoom: 1.0 } },
          { t: 4.0, easing: 'ease_in_out', value: { panX: 12, panY: -2, dollyZ: 2.5, zoom: 1.04 } }
        ]
      },
      character_positioning: [
        {
          layerId: 'renji_stand_scarf',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_STAND_SCARF',
          file_path: 'assets/characters/protagonist_stand_scarf.png',
          zIndex: 44, depthZ: 0.1, x: 95, y: 120, boxWidth: 460, boxHeight: 615, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 120, rotationDeg: -0.4, scaleX: 0.99 } },
            { t: 1.3, easing: 'ease_in_out', value: { y: 117, rotationDeg: 0.6, scaleX: 1.03 } },
            { t: 2.7, easing: 'ease_in_out', value: { y: 119, rotationDeg: -0.3, scaleX: 0.985 } },
            { t: 4.0, easing: 'ease_in_out', value: { y: 118, rotationDeg: 0.5, scaleX: 1.02 } }
          ]
        },
        {
          layerId: 'renji_stand_body',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_STAND_BODY',
          file_path: 'assets/characters/protagonist_stand_body.png',
          zIndex: 45, depthZ: 0, x: 95, y: 120, boxWidth: 460, boxHeight: 615, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 120, rotationDeg: -0.2 } },
            { t: 2.0, easing: 'ease_in_out', value: { y: 117, rotationDeg: 0.3 } },
            { t: 4.0, easing: 'ease_in_out', value: { y: 119, rotationDeg: -0.1 } }
          ]
        }
      ],
      lighting: { key: 'horizon_twilight', rimColor: 'rgba(180, 210, 250, 0.22)', rimBlurPx: 2 },
      atmosphere: {
        atmospheric_fog: { enabled: true, density: 0.22 },
        light_rays: { enabled: true, intensity: 0.24 },
        rain: { enabled: true, count: 75 },
        floating_dust: { enabled: true, count: 30 },
        color_grading: { enabled: true, preset: 'cinematic_moonlight' }
      },
      animation: { wind: true },
      transition: { type: 'hard_cut', duration_sec: 0 },
      audio: { tracks: ['AST_AUD_RAIN', 'AST_AUD_WIND', 'AST_AUD_MUSIC'] },
      emotional_purpose: 'Establish vast rain-drenched Tokyo skyline at blue hour and lone protagonist'
    }],
    layers: [
      { id: 'bg_skyline', type: 'background_plate', assetId: 'AST_BG_SKYLINE', filePath: 'assets/environments/skyline_bluehour.png', zIndex: 5, depthZ: -28, y: -45, boxWidth: 2560, boxHeight: 1440, fit: 'cover' },
      { id: 'fx_rain_far', type: 'overlay', assetId: 'AST_FX_RAIN_FAR', filePath: 'assets/effects/rain_far_depth.png', zIndex: 18, depthZ: -18, opacity: 0.42, boxWidth: 2400, boxHeight: 2700, fit: 'cover', keyframes: rainFallKeyframes(4.0, -320, 260) },
      { id: 'mid_rooftop', type: 'midground_element', assetId: 'AST_ENV_ROOFTOP', filePath: 'assets/environments/rooftop_terrace.png', zIndex: 32, depthZ: -8, y: 15, boxWidth: 1860, boxHeight: 1046, fit: 'cover' },
      { id: 'fx_rain_mid', type: 'overlay', assetId: 'AST_FX_RAIN_MID', filePath: 'assets/effects/rain_mid_depth.png', zIndex: 62, depthZ: 4, opacity: 0.48, boxWidth: 1600, boxHeight: 1800, fit: 'cover', keyframes: rainFallKeyframes(4.0, -280, 320) },
      { id: 'fg_rail', type: 'foreground_element', assetId: 'AST_FG_RAILING', filePath: 'assets/foregrounds/fg_railing.png', zIndex: 82, depthZ: 9, y: -15, boxWidth: 1180, boxHeight: 664, fit: 'cover' }
    ],
    camera: {}, lighting: {}, effects: { seed: 101 }, audio: {}
  });

  // SCENE 2 — Shot B (4–9s + 0.5s overlap): Slow Dolly Approach + Multi-Plane Parallax + Wind Swell
  const sc002 = registerScene(PROJECT_ROOT, {
    scene_id: 'SC002',
    title: 'Shot B — Cinematic Approach & Parallax',
    duration_sec: 5.5,
    fps: 24,
    width: 1280,
    height: 720,
    shots: [{
      shot_id: 'SH001',
      scene_id: 'SC002',
      start_sec: 0,
      duration_sec: 5.5,
      shot_type: 'medium',
      camera_angle: 'low_angle',
      camera_movement: 'dolly_in',
      composition: { framing: 'medium_approach_parallax' },
      camera: {
        initial: { focalLength: 50, fovDeg: 38, focusDistance: 50, aperture: 2.8, panX: 10, panY: 0, dollyZ: 1.0, zoom: 1.05 },
        keyframes: [
          { t: 0, easing: 'ease_in_out', value: { panX: 10, panY: 0, dollyZ: 1.0, zoom: 1.05, focusDistance: 49 } },
          { t: 5.5, easing: 'ease_in_out', value: { panX: 52, panY: -24, dollyZ: 10.5, zoom: 1.18, focusDistance: 39.5 } }
        ]
      },
      character_positioning: [
        {
          layerId: 'renji_stand_scarf',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_STAND_SCARF',
          file_path: 'assets/characters/protagonist_stand_scarf.png',
          zIndex: 44, depthZ: 0.1, x: 90, y: 118, boxWidth: 480, boxHeight: 640, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 118, rotationDeg: -0.4, scaleX: 0.99 } },
            { t: 1.4, easing: 'ease_in_out', value: { y: 114, rotationDeg: 0.7, scaleX: 1.04 } },
            { t: 2.8, easing: 'ease_in_out', value: { y: 116, rotationDeg: -0.4, scaleX: 0.985 } },
            { t: 4.1, easing: 'ease_in_out', value: { y: 114, rotationDeg: 0.6, scaleX: 1.035 } },
            { t: 5.5, easing: 'ease_in_out', value: { y: 117, rotationDeg: -0.2, scaleX: 1.00 } }
          ]
        },
        {
          layerId: 'renji_stand_body',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_STAND_BODY',
          file_path: 'assets/characters/protagonist_stand_body.png',
          zIndex: 45, depthZ: 0, x: 90, y: 118, boxWidth: 480, boxHeight: 640, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 118, rotationDeg: -0.2 } },
            { t: 2.8, easing: 'ease_in_out', value: { y: 114, rotationDeg: 0.35 } },
            { t: 5.5, easing: 'ease_in_out', value: { y: 117, rotationDeg: -0.1 } }
          ]
        }
      ],
      lighting: { key: 'horizon_twilight_warm', rimColor: 'rgba(205, 224, 255, 0.22)', rimBlurPx: 2 },
      atmosphere: {
        atmospheric_fog: { enabled: true, density: 0.24 },
        light_rays: { enabled: true, intensity: 0.30 },
        rain: { enabled: true, count: 90 },
        wind_particles: { enabled: true, count: 40 },
        floating_dust: { enabled: true, count: 45 },
        bloom_prep: { enabled: true, threshold: 0.72, strength: 0.35 },
        color_grading: { enabled: true, preset: 'cinematic_moonlight' }
      },
      animation: { wind: true, camera_dolly: true },
      transition: { type: 'cross_dissolve', duration_sec: 0.5 },
      audio: { tracks: ['AST_AUD_RAIN', 'AST_AUD_WIND', 'AST_AUD_MUSIC', 'AST_AUD_SFX'] },
      emotional_purpose: 'Close distance smoothly as rooftop rails diverge in 2.5D parallax and breeze picks up'
    }],
    layers: [
      { id: 'bg_skyline', type: 'background_plate', assetId: 'AST_BG_SKYLINE', filePath: 'assets/environments/skyline_bluehour.png', zIndex: 5, depthZ: -28, y: -30, boxWidth: 2560, boxHeight: 1440, fit: 'cover' },
      { id: 'fx_rain_far', type: 'overlay', assetId: 'AST_FX_RAIN_FAR', filePath: 'assets/effects/rain_far_depth.png', zIndex: 18, depthZ: -18, opacity: 0.45, boxWidth: 2400, boxHeight: 2700, fit: 'cover', keyframes: rainFallKeyframes(5.5, -380, 320) },
      { id: 'mid_rooftop', type: 'midground_element', assetId: 'AST_ENV_ROOFTOP', filePath: 'assets/environments/rooftop_terrace.png', zIndex: 32, depthZ: -8, y: 15, boxWidth: 1860, boxHeight: 1046, fit: 'cover' },
      { id: 'fx_rain_mid', type: 'overlay', assetId: 'AST_FX_RAIN_MID', filePath: 'assets/effects/rain_mid_depth.png', zIndex: 62, depthZ: 4, opacity: 0.50, boxWidth: 1600, boxHeight: 1800, fit: 'cover', keyframes: rainFallKeyframes(5.5, -360, 360) },
      { id: 'fg_rail', type: 'foreground_element', assetId: 'AST_FG_RAILING', filePath: 'assets/foregrounds/fg_railing.png', zIndex: 82, depthZ: 9, boxWidth: 1180, boxHeight: 664, fit: 'cover', keyframes: [{ t: 0, easing: 'ease_in_out', value: { y: -10 } }, { t: 5.5, easing: 'ease_in_out', value: { y: 110 } }] }
    ],
    camera: {}, lighting: {}, effects: { seed: 202 }, audio: {}
  });

  // SCENE 3 — Shot C (9–13s + 0.5s overlap): Emotional Close-Up + Shallow DOF + Rim Glow
  const sc003 = registerScene(PROJECT_ROOT, {
    scene_id: 'SC003',
    title: 'Shot C — Emotional Close-Up',
    duration_sec: 4.5,
    fps: 24,
    width: 1280,
    height: 720,
    shots: [{
      shot_id: 'SH001',
      scene_id: 'SC003',
      start_sec: 0,
      duration_sec: 4.5,
      shot_type: 'close_up',
      camera_angle: 'eye_level',
      camera_movement: 'slow_zoom_in',
      composition: { framing: 'emotional_closeup_golden_rim' },
      camera: {
        initial: { focalLength: 85, fovDeg: 25, focusDistance: 85, aperture: 1.8, panX: -12, panY: 0, dollyZ: 0, zoom: 1.0 },
        keyframes: [
          { t: 0, easing: 'ease_in_out', value: { panX: -12, panY: 4, zoom: 1.0, focusDistance: 85 } },
          { t: 4.5, easing: 'ease_in_out', value: { panX: 6, panY: -6, zoom: 1.09, focusDistance: 85 } }
        ]
      },
      character_positioning: [
        {
          layerId: 'renji_close_scarf',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_CLOSE_SCARF',
          file_path: 'assets/characters/protagonist_closeup_scarf.png',
          zIndex: 44, depthZ: 0.1, x: 0, y: 12, boxWidth: 1280, boxHeight: 720, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 14, rotationDeg: -0.3, scaleX: 0.99 } },
            { t: 1.2, easing: 'ease_in_out', value: { y: 10, rotationDeg: 0.5, scaleX: 1.03 } },
            { t: 2.4, easing: 'ease_in_out', value: { y: 13, rotationDeg: -0.2, scaleX: 0.99 } },
            { t: 3.6, easing: 'ease_in_out', value: { y: 10, rotationDeg: 0.4, scaleX: 1.025 } },
            { t: 4.5, easing: 'ease_in_out', value: { y: 12, rotationDeg: -0.1, scaleX: 1.00 } }
          ]
        },
        {
          layerId: 'renji_close_body',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_CLOSE_BODY',
          file_path: 'assets/characters/protagonist_closeup_body.png',
          zIndex: 45, depthZ: 0, x: 0, y: 12, boxWidth: 1280, boxHeight: 720, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 14, rotationDeg: -0.15 } },
            { t: 2.2, easing: 'ease_in_out', value: { y: 10, rotationDeg: 0.25 } },
            { t: 4.5, easing: 'ease_in_out', value: { y: 12, rotationDeg: -0.1 } }
          ]
        }
      ],
      lighting: { key: 'last_light_golden', rimColor: 'rgba(255, 208, 138, 0.28)', rimBlurPx: 2 },
      atmosphere: {
        atmospheric_fog: { enabled: true, density: 0.18 },
        light_rays: { enabled: true, intensity: 0.36 },
        rain: { enabled: true, count: 65 },
        floating_dust: { enabled: true, count: 55 },
        bloom_prep: { enabled: true, threshold: 0.68, strength: 0.48 },
        color_grading: { enabled: true, preset: 'warm_dusk', contrast: 1.05, brightness: 1.01 }
      },
      animation: { wind: true, scarf_flutter: true },
      transition: { type: 'cross_dissolve', duration_sec: 0.5 },
      audio: { tracks: ['AST_AUD_RAIN', 'AST_AUD_WIND', 'AST_AUD_MUSIC', 'AST_AUD_SFX'] },
      emotional_purpose: 'Intimate portrait focusing on Renji eyes catching final twilight gleam while skyline blurs cleanly'
    }],
    layers: [
      { id: 'bg_skyline_cu', type: 'background_plate', assetId: 'AST_BG_SKYLINE', filePath: 'assets/environments/skyline_bluehour.png', zIndex: 5, depthZ: -32, y: 10, boxWidth: 2100, boxHeight: 1180, fit: 'cover' },
      { id: 'fx_rain_far_cu', type: 'overlay', assetId: 'AST_FX_RAIN_FAR', filePath: 'assets/effects/rain_far_depth.png', zIndex: 18, depthZ: -18, opacity: 0.32, boxWidth: 1900, boxHeight: 2200, fit: 'cover', keyframes: rainFallKeyframes(4.5, -260, 260) },
      { id: 'fx_rain_mid_cu', type: 'overlay', assetId: 'AST_FX_RAIN_MID', filePath: 'assets/effects/rain_mid_depth.png', zIndex: 62, depthZ: 6, opacity: 0.35, boxWidth: 1500, boxHeight: 1680, fit: 'cover', keyframes: rainFallKeyframes(4.5, -220, 240) }
    ],
    camera: {}, lighting: {}, effects: { seed: 303 }, audio: {}
  });

  // SCENE 4 — Shot D (13–15s + overlap): Final Composition Hold + Cinematic Fade to Black
  const sc004 = registerScene(PROJECT_ROOT, {
    scene_id: 'SC004',
    title: 'Shot D — Final Composition Hold',
    duration_sec: 2.5,
    fps: 24,
    width: 1280,
    height: 720,
    shots: [{
      shot_id: 'SH001',
      scene_id: 'SC004',
      start_sec: 0,
      duration_sec: 2.5,
      shot_type: 'wide',
      camera_angle: 'eye_level',
      camera_movement: 'slow_zoom_out',
      composition: { framing: 'final_tableau_sky_horizon' },
      camera: {
        initial: { focalLength: 42, fovDeg: 44, focusDistance: 42, aperture: 3.5, panX: 10, panY: -8, dollyZ: 2.0, zoom: 1.06 },
        keyframes: [
          { t: 0, easing: 'ease_in_out', value: { panX: 10, panY: -8, dollyZ: 2.0, zoom: 1.06 } },
          { t: 2.5, easing: 'ease_out', value: { panX: 0, panY: -14, dollyZ: 0.0, zoom: 1.0 } }
        ]
      },
      character_positioning: [
        {
          layerId: 'renji_stand_scarf',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_STAND_SCARF',
          file_path: 'assets/characters/protagonist_stand_scarf.png',
          zIndex: 44, depthZ: 0.1, x: 110, y: 120, boxWidth: 460, boxHeight: 615, fit: 'contain',
          keyframes: [
            { t: 0, easing: 'ease_in_out', value: { y: 120, rotationDeg: 0.5, scaleX: 1.02 } },
            { t: 1.25, easing: 'ease_in_out', value: { y: 117, rotationDeg: -0.3, scaleX: 0.99 } },
            { t: 2.5, easing: 'ease_out', value: { y: 119, rotationDeg: 0.3, scaleX: 1.01 } }
          ]
        },
        {
          layerId: 'renji_stand_body',
          character_id: 'CHAR_RENJI',
          asset_id: 'AST_CHAR_STAND_BODY',
          file_path: 'assets/characters/protagonist_stand_body.png',
          zIndex: 45, depthZ: 0, x: 110, y: 120, boxWidth: 460, boxHeight: 615, fit: 'contain'
        }
      ],
      lighting: { key: 'last_light_golden', rimColor: 'rgba(255, 198, 132, 0.24)', rimBlurPx: 2 },
      atmosphere: {
        atmospheric_fog: { enabled: true, density: 0.22 },
        light_rays: { enabled: true, intensity: 0.34 },
        rain: { enabled: true, count: 45 },
        floating_dust: { enabled: true, count: 40 },
        bloom_prep: { enabled: true, threshold: 0.7, strength: 0.42 },
        color_grading: { enabled: true, preset: 'warm_dusk' }
      },
      animation: { hold: true },
      transition: { type: 'fade_to_black', duration_sec: 0.67 },
      audio: { tracks: ['AST_AUD_RAIN', 'AST_AUD_MUSIC'] },
      emotional_purpose: 'Quiet closing frame balancing Renji against the glowing twilight horizon before fading to black'
    }],
    layers: [
      { id: 'bg_skyline', type: 'background_plate', assetId: 'AST_BG_SKYLINE', filePath: 'assets/environments/skyline_bluehour.png', zIndex: 5, depthZ: -28, y: -40, boxWidth: 2560, boxHeight: 1440, fit: 'cover' },
      { id: 'mid_rooftop', type: 'midground_element', assetId: 'AST_ENV_ROOFTOP', filePath: 'assets/environments/rooftop_terrace.png', zIndex: 32, depthZ: -8, y: 15, boxWidth: 1860, boxHeight: 1046, fit: 'cover' },
      { id: 'fx_rain_mid', type: 'overlay', assetId: 'AST_FX_RAIN_MID', filePath: 'assets/effects/rain_mid_depth.png', zIndex: 62, depthZ: 4, opacity: 0.28, boxWidth: 1600, boxHeight: 1800, fit: 'cover', keyframes: rainFallKeyframes(2.5, -180, 140) },
      { id: 'fg_rail', type: 'foreground_element', assetId: 'AST_FG_RAILING', filePath: 'assets/foregrounds/fg_railing.png', zIndex: 82, depthZ: 9, y: -15, boxWidth: 1180, boxHeight: 664, fit: 'cover' }
    ],
    camera: {}, lighting: {}, effects: { seed: 404 }, audio: {}
  });

  // Authoritative 15.0s (360-frame) EDL Timeline with smooth real overlaps:
  // Clip 1 (SC001): 0..96 (96f)
  // Clip 2 (SC002): in=0..132, transitionIn cross_dissolve 12f -> starts 84..216 (end 9.00s)
  // Clip 3 (SC003): in=0..108, transitionIn cross_dissolve 12f -> starts 204..312 (end 13.00s)
  // Clip 4 (SC004): in=0..58, transitionIn cross_dissolve 10f -> starts 302..360 (end 15.00s exact!), fade_to_black 16f out!
  const edl = new EdlTimeline({
    edlId: 'EDL_THE_LAST_LIGHT',
    projectId: 'the_last_light',
    fps: 24,
    sceneOrder: ['SC001', 'SC002', 'SC003', 'SC004'],
    clips: [
      { clipId: 'CLIP_SHOT_A', sceneId: 'SC001', shotId: 'SH001', inFrame: 0, outFrame: 96, transitionIn: { type: 'fade_from_black', durationFrames: 8 } },
      { clipId: 'CLIP_SHOT_B', sceneId: 'SC002', shotId: 'SH001', inFrame: 0, outFrame: 132, transitionIn: { type: 'cross_dissolve', durationFrames: 12 } },
      { clipId: 'CLIP_SHOT_C', sceneId: 'SC003', shotId: 'SH001', inFrame: 0, outFrame: 108, transitionIn: { type: 'cross_dissolve', durationFrames: 12 } },
      { clipId: 'CLIP_SHOT_D', sceneId: 'SC004', shotId: 'SH001', inFrame: 0, outFrame: 58, transitionIn: { type: 'cross_dissolve', durationFrames: 10 }, transitionOut: { type: 'fade_to_black', durationFrames: 16 } }
    ]
  });

  const audio = new AudioTimelineEngine({ fps: 24, sampleRate: 48000, baseDir: PROJECT_ROOT });
  audio.addTrack({
    trackId: 'TR_RAIN', type: 'ambience', order: 0, gain: 0.55,
    clips: [{ clipId: 'AUD_RAIN', filePath: 'assets/audio/rain_ambience_48k.wav', startFrame: 0, durationFrames: 360, fadeInFrames: 12, fadeOutFrames: 24 }]
  });
  audio.addTrack({
    trackId: 'TR_WIND', type: 'ambience', order: 1, gain: 0.65,
    clips: [{ clipId: 'AUD_WIND', filePath: 'assets/audio/wind_ambience_48k.wav', startFrame: 0, durationFrames: 360, fadeInFrames: 16, fadeOutFrames: 24 }]
  });
  audio.addTrack({
    trackId: 'TR_MUSIC', type: 'music', order: 2, gain: 0.85,
    clips: [{ clipId: 'AUD_MUSIC', filePath: 'assets/audio/music_score_48k.wav', startFrame: 0, durationFrames: 360, fadeInFrames: 12, fadeOutFrames: 24 }]
  });
  audio.addTrack({
    trackId: 'TR_SFX', type: 'sfx', order: 3, gain: 0.60,
    clips: [{ clipId: 'AUD_SWELL', filePath: 'assets/audio/transition_swells_48k.wav', startFrame: 0, durationFrames: 360 }]
  });

  const sync = new SynchronizedTimeline({ edl, audio });
  const edlDoc = { ...edl.toJSON(), audio: { tracks: audio.tracks.map(t => ({ ...t, clips: t.clips.map(c => ({ clipId: c.clipId, filePath: path.relative(PROJECT_ROOT, c.filePath), startFrame: Math.round(c.startSample / 2000), durationFrames: Math.round(c.clipSamples / 2000), gain: c.gain, fadeInFrames: Math.round(c.fadeInSamples / 2000), fadeOutFrames: Math.round(c.fadeOutSamples / 2000) })) })) } };
  atomicWriteJson(path.join(PROJECT_ROOT, 'production', 'edl.json'), edlDoc);

  const sceneBindings = {
    SC001: ['AST_BG_SKYLINE', 'AST_ENV_ROOFTOP', 'AST_FG_RAILING', 'AST_CHAR_STAND_BODY', 'AST_CHAR_STAND_SCARF', 'AST_FX_RAIN_FAR', 'AST_FX_RAIN_MID', 'AST_AUD_RAIN', 'AST_AUD_WIND', 'AST_AUD_MUSIC'],
    SC002: ['AST_BG_SKYLINE', 'AST_ENV_ROOFTOP', 'AST_FG_RAILING', 'AST_CHAR_STAND_BODY', 'AST_CHAR_STAND_SCARF', 'AST_FX_RAIN_FAR', 'AST_FX_RAIN_MID', 'AST_AUD_RAIN', 'AST_AUD_WIND', 'AST_AUD_MUSIC', 'AST_AUD_SFX'],
    SC003: ['AST_BG_SKYLINE', 'AST_CHAR_CLOSE_BODY', 'AST_CHAR_CLOSE_SCARF', 'AST_FX_RAIN_FAR', 'AST_FX_RAIN_MID', 'AST_AUD_RAIN', 'AST_AUD_WIND', 'AST_AUD_MUSIC', 'AST_AUD_SFX'],
    SC004: ['AST_BG_SKYLINE', 'AST_ENV_ROOFTOP', 'AST_FG_RAILING', 'AST_CHAR_STAND_BODY', 'AST_CHAR_STAND_SCARF', 'AST_FX_RAIN_MID', 'AST_AUD_RAIN', 'AST_AUD_MUSIC']
  };
  for (const [sid, aids] of Object.entries(sceneBindings)) {
    for (const aid of aids) {
      linkAssetToScene(PROJECT_ROOT, aid, sid, 'SH001');
    }
  }

  return { sync, scenes: new Map([['SC001', sc001], ['SC002', sc002], ['SC003', sc003], ['SC004', sc004]]) };
}

async function runLookdev(scenes, sync) {
  const outPreview = path.join(PROJECT_ROOT, 'previews', 'lookdev');
  fs.mkdirSync(outPreview, { recursive: true });
  const renderer = new DeterministicRenderer({
    projectId: 'the_last_light',
    projectRoot: PROJECT_ROOT,
    outputDir: path.join(PROJECT_ROOT, 'previews', 'tmp'),
    width: 1280,
    height: 720,
    fps: 24,
    postProcessing: true
  });
  try {
    // Capture 4 representative key frames directly cleanly across all 4 shots at full 720p!
    const samples = [
      { name: 'shotA_establishing_f40.png', sceneId: 'SC001', frame: 40 },
      { name: 'shotB_approach_f60.png', sceneId: 'SC002', frame: 60 },
      { name: 'shotC_closeup_f50.png', sceneId: 'SC003', frame: 50 },
      { name: 'shotD_final_f12.png', sceneId: 'SC004', frame: 12 }
    ];
    for (const s of samples) {
      await renderer.prepare(scenes.get(s.sceneId));
      const cap = await renderer.renderFrame(s.frame);
      const dst = path.join(outPreview, s.name);
      fs.writeFileSync(dst, cap.pngBuffer);
      console.log('LOOKDEV_SAVED:', dst, cap.qc.status, `${cap.renderMs}ms`);
    }
  } finally {
    await renderer.dispose();
  }
}

async function runProductionExport(scenes, sync) {
  const exporter = new ProductionExporter();
  const outMp4 = path.join(PROJECT_ROOT, 'final', 'the_last_light_720p.mp4');
  const t0 = performance.now();
  const res = await exporter.exportSequence({
    syncOrEdl: sync,
    sceneResolver: (sceneId) => loadScene(PROJECT_ROOT, sceneId),
    projectId: 'the_last_light',
    projectRoot: PROJECT_ROOT,
    outputDir: path.join(PROJECT_ROOT, 'renders'),
    finalOutPath: outMp4,
    codec: 'h264',
    width: 1280,
    height: 720,
    fps: 24,
    crf: 17,
    preset: 'medium',
    postProcessing: true,
    validateDurationMatch: true,
    resume: true,
    overwrite: false,
    onProgress: (ev) => {
      if (ev.phase !== 'rendering_frames') {
        console.log('EXPORT_PROGRESS:', ev.phase, ev.timestamp);
      }
    }
  });
  const wallMs = Number((performance.now() - t0).toFixed(2));
  console.log('EXPORT_COMPLETE=' + JSON.stringify({ wallMs, status: res.status, outputPath: res.outputPath, sha256: res.sha256, qcStatus: res.qcReport?.status, performance: res.performance }));
}

const mode = process.argv[2] || '--lookdev';
const { sync, scenes } = buildProjectAndScenes();
console.log('Sync Check:', JSON.stringify(sync.validateSync({ requireDurationMatch: true })));
if (mode === '--export') {
  await runProductionExport(scenes, sync);
} else {
  await runLookdev(scenes, sync);
}
