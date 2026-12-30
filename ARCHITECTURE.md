# ARCHITECTURE.md — Anime Cinematic Production Studio

## 1. Architectural Overview

**AnimeCinematicStudio** is a modular, deterministic, multi-scene anime production system combining:
1. **Declarative Production Graph (`production/`):** JSON-schema-validated screenplay breakdown, storyboard, visual bible, and global asset manifest.
2. **Independent Scene Units (`scenes/SCnnn/`):** Self-contained HTML5 + SVG + Canvas2D + Three.js/WebGL micro-compositions, each owning its own shots, timelines, camera rig, lighting passes, assets, and render checkpoints.
3. **Hybrid Rendering Runtime (`engine/`):**
   - **SVG Compositor (`composition/`):** Layered cel depth stacks (`LAYER 00` sky -> `LAYER 08` camera/grade), vector clipping masks, SVG filter stacks, clean line-art preservation.
   - **2D + 2.5D Animation Core (`animation/`, `camera/`):** GSAP-scrubbed deterministic keyframe evaluator (`t = frame / 24`), articulated skeletal/cutout puppet rigs, multi-plane parallax camera projection (`x, y, z, rx, ry, rz, fov`).
   - **WebGL / Three.js Effect Pass (`particles/`, `lighting/`):** Selective GPU-accelerated atmospheric volumetric beams, ash/sparks/rain particle fields, water/glass distortion shaders, and rim-lighting overlays composited cleanly onto 2D hero layers without washing out anime linework.
   - **Deterministic Timeline Engine (`timeline/`):** Pure `f(t)` / explicitly-seeked GSAP `tl.seek(t, false)` evaluation guaranteeing bit-identical replay for any timestamp `t`.
4. **Cinematic Montage & Audio (`montage/`, `engine/audio/`):**
   - Multi-track EDL (Edit Decision List) compiler supporting shot trimming, reordering, J/L audio overlaps, hard cuts, fades, wipe masks, motion matches, and GLSL transition shaders.
   - Multi-track stereo PCM/WAV mixer (dialogue, music stems, foley, ambience, SFX, volume automation, ducking) locked to frame timestamps so audio never drifts or alters master video duration.
5. **Deterministic 4K Renderer & QC (`renderer/`):**
   - Memory-bounded Chromium/Playwright frame stepper capturing `3840x2160` @ `24 fps` sequentially per shot with checkpoint resume, piped directly or via sliding-window frame buffer into FFmpeg (`libx264` / `libx265`).
   - Automated technical & visual QC gates (frame count, black/duplicate detection, contact sheets, asset missing/resolution checks).
6. **Production Workspace UI (`studio/`):**
   - Thin Node `v22` HTTP + SSE server backing a dark multi-workspace web studio (`Dashboard`, `Script`, `Assets`, `Scene Editor`, `Shot Editor`, `Montage`, `Render Manager`) where every action reads/writes `production/` and `scenes/` artifacts on disk and invokes real engine scripts.

---

## 2. Implemented & Target Directory Structure

### Implemented (Milestones 2 & 3 — Zero External Dependencies)
```text
AnimeCinematicStudio/
  package.json                         # ESM project config + npm test script
  ARCHITECTURE.md
  IMPLEMENTATION_PLAN.md
  DEPENDENCY_AUDIT.md
  RENDERING_STRATEGY.md
  RISK_ASSESSMENT.md
  MILESTONE_2_REPORT.md
  MILESTONE_3_REPORT.md
  MILESTONE_3_5_REPORT.md
  MILESTONE_4_REPORT.md
  MILESTONE_4_5_REPORT.md
  MILESTONE_5_REPORT.md
  MILESTONE_6_REPORT.md
  MILESTONE_7_REPORT.md
  MILESTONE_8_QUALITY_AUDIT.md
  MILESTONE_8_REPORT.md
  TEST_RESULTS.md
  package-lock.json
  node_modules/three/                  # Pinned three@0.188.0 (single runtime dependency)
  schemas/
    schemas.js                         # Strict schemas (additionalProperties: false, uniqueItems,
                                       # duplicate ID checks) + validateDocument() + exportSchemaFiles()
  engine/
    index.js                           # Node + studio full barrel export
    browser.js                         # Browser-pure ESM barrel (zero node:* imports for Chromium)
    core/
      errors.js                        # StudioError, ValidationError, SceneIsolationError, AssetError
      freeze.js                        # Browser-safe recursive deepFreeze()
      fs-utils.js                      # atomicWriteFile/Json, commitJsonBatch rollback
      project-manager.js               # createProject, loadProject, saveVisualBible, saveScriptAndStoryboard
      scene-manager.js               # registerScene, loadScene, addShotToScene, assertValidSceneId, resolveSceneDir
    timeline/
      timeline.js                      # frameToTime, timeToFrame, SplitMix32 PRNG, createKeyframesTrack,
                                       # gap-checked buildSceneTimeline, final-frame resolveShotAtTime
    assets/
      media-inspector.js               # Streaming SHA-256, CRC-validated PNG (+ filter 0..4 alpha),
                                       # SOS/EOI JPEG, RIFF WebP, safe SVG, fd-streamed WAV, statfsSync
      asset-registry.js                # Symlink-confined registerAsset, journaled linkAssetToScene,
                                       # strict approveAsset, shot/scene browseAssets, bidirectional auditAssets
      runtime-loader.js                # AssetReadinessManager (image.decode barrier, naturalWidth>0 check, status tracking)
    camera/
      camera-controller.js             # Keyframed 2.5D CameraController, unified focalLength DOF, SplitMix32 & impulse shake
    render2d/
      compositor-2d.js                 # Compositor2D: 8-stage COMPOSITING_STAGES, computeImageDrawRect, masks, Canvas2D
    render25d/
      multiplane-25d.js                # MultiPlane25D: resolution-independent yaw/pitch, perspective scale, DOF blur, cull
    effects/
      effects-engine.js                # 10 modular VFX presets (9 rendered/multi-pass + 1 partial hybrid depth_blur)
    webgl/
      webgl-manager.js                 # Three.js lifecycle, reusable multi-pass FBO post-processing (rtScene/rtBloom), 1-ctx cap
    composition/
      scene-composer.js                # SceneComposition: readiness barrier, cached EffectsEngine/shot, compositingOrder f(t)
      browser-stage.js                 # mountHybridStage: hydrated <img> planes, font/asset readiness, getStageAudit()
    quality-control/
      qc-engine.js                     # QualityControlEngine & decodePngRgba (black/empty/corrupt/transp/dup/discontinuity)
    output/
      output-manager.js                # OutputManager: deterministic PNG sequences, SHA-256 manifests, resume/overwrite guard
    renderer/
      deterministic-renderer.js        # DeterministicRenderer: frame/time/shot/scene/EDL rendering + 1-ctx resource cap
    editing/
      edl-engine.js                    # EdlTimeline: integer-frame EDL, trim, sceneOrder, transitions, zero float drift
      av-sync.js                       # SynchronizedTimeline: 24 FPS <-> 48,000 Hz (2,000 samples/frame) A/V lock
    transitions/
      transition-engine.js             # TransitionEngine: 9 real RGBA/PNG transition compositors + WebGL uniform bridge
    audio/
      audio-engine.js                  # AudioTimelineEngine & inspectWavStream: streaming multi-track 48 kHz WAV mixer
    export/
      export-qc.js                     # ExportQualityValidator: ffprobe stream/duration/FPS + ffmpeg blackdetect & volumedetect
      production-exporter.js           # ProductionExporter: H.264/H.265 FFmpeg mux, codec checks, resume, SHA-256 & 4K safety
  studio/
    server/studio-server.js            # StudioWorkspaceController & HTTP/SSE APIs (projects, EDL, GPU-mutex preview, export queue)
    public/                            # Modular dark Studio desktop UI (index.html, studio.css, api/timeline/preview/app JS)
  tests/
    foundation.test.mjs                # Milestone 2 & 3.5 test suite (4/4 passing)
    asset-management.test.mjs          # Milestone 3 & 3.5 test suite (3/3 passing)
    render2d/render2d.test.mjs         # Milestone 4 & 4.5 2D compositing & asset readiness suite (3/3 passing)
    render25d/render25d.test.mjs       # Milestone 4 & 4.5 2.5D & CameraController suite (3/3 passing)
    webgl/webgl-lifecycle.test.mjs     # Milestone 4 & 4.5 WebGL lifecycle & context-loss suite (2/2 passing)
    composition/composition.test.mjs   # Milestone 4 & 4.5 Hybrid composition & caching suite (2/2 passing)
    qc/qc-output.test.mjs              # Milestone 5 QualityControlEngine & OutputManager unit suite (3/3 passing)
    editing/edl-transitions-audio.test.mjs # Milestone 6 EDL, 9 transitions, WAV audio & 2000-samples/frame sync (3/3)
    webgl/browser-webgl.test.mjs       # Milestone 4.5 Chromium real BG/Hero/FG pixel + WebGL integration (1/1 passing)
    renderer/renderer-e2e.test.mjs     # Milestone 5 Chromium E2E determinism, FBO passes, resume & benchmarks (3/3 passing)
    editing/av-sync-e2e.test.mjs       # Milestone 6 Chromium E2E multi-scene EDL + transition + 48 kHz audio sync (1/1)
    export/production-export.test.mjs  # Milestone 7 FFmpeg H.264/H.265 resume export, 4K cap & Export QC E2E (1/1)
    studio/studio-workspace-e2e.test.mjs # Milestone 7 Chromium Studio Workspace UI -> EDL -> Preview -> Export E2E (1/1)
    benchmarks/quality-benchmark.test.mjs # Milestone 8 visual fidelity, linear-light, cinematography & BT.709 benchmarks (2/2)
```

### Target Production Workspace Layout (Populated per Project & Milestones 4–8)

```text
AnimeCinematicStudio/
  ARCHITECTURE.md
  IMPLEMENTATION_PLAN.md
  DEPENDENCY_AUDIT.md
  RENDERING_STRATEGY.md
  RISK_ASSESSMENT.md
  production/
    project.json            # Master project metadata, resolution, FPS, codec settings
    script.json             # Parsed screenplay / narrative beats / emotional arcs
    storyboard.json         # Scene + shot breakdown, camera & transition directions
    visual_bible.json       # Global palette, shader rules, character/environment specs
    asset_manifest.json     # Canonical registry of every approved image, SVG, LUT, audio stem
    montage.json            # Master EDL: scene order, shot trims, transitions, audio tracks
  assets/
    characters/             # Turnarounds, facial expression sheets, layered puppets, PNG/SVG
    environments/           # High-res 4K+ multi-plane painted plates / parallax layers
    backgrounds/
    foregrounds/
    props/
    effects/                # Sprite sheets, bump/displacement maps, noise textures
    textures/               # Paper grain, cel halftone, clouds
    audio/                  # Music stems, dialogue, foley, SFX
  scenes/
    SC001/
      scene.json            # Scene manifest (shots, duration, camera paths, assets used)
      assets.json           # Scene-local resolved asset bindings & preflight hashes
      index.html            # Standalone HyperFrames/Studio scene host (`data-composition-id`)
      composition.svg       # Scene-specific base vector composition / masks
      animation.js          # Shot choreography & character state evaluator f(t)
      camera.js             # Multi-plane 2.5D camera rig + shot curves
      lighting.js           # Rim lights, fog, atmospheric light cones, color grade
      effects.js            # Selective WebGL / Canvas2D VFX bindings
      preview/              # Contact sheets & 720p/1080p draft MP4s
      renders/              # Shot checkpoints & temp frames (cleaned post-encode)
  engine/
    composition/            # Layer stack, blend/mask helpers, SVG filter registry
    animation/              # GSAP timeline driver, easing curves, sprite/rig evaluators
    timeline/               # Deterministic clock, timestamp-to-shot resolver, PRNG seeded noise
    camera/                 # 2.5D perspective math, shake, rack-focus / DOF helper
    lighting/               # Volumetric cones, rim lighting, LUT/grade presets
    particles/              # Deterministic seeded Canvas2D & Three.js particle systems
    rendering/              # Scene loader, font/image/WebGL readiness barrier
    audio/                  # Multi-track PCM mixer, envelope ducking, SFX trigger aligner
  montage/
    timeline/               # EDL validator & duration reconciliation
    transitions/            # FFmpeg xfade / custom SVG wipe / WebGL transition bridge
    sound_design/           # Audio cue generator aligned to EDL timestamps
    color_grading/          # Shot-level 3D LUT / eq / vignette profiles
  renderer/
    browser/                # Chromium launcher & GPU/VRAM context lifecycle manager
    frame_capture/          # Checkpoint ledger, resume logic, PNG/FIFO stream capture
    encoding/               # FFmpeg H.264/H.265 encoder & muxer
    quality_control/        # Contact sheets, frame hash diffing, ffprobe/decode verifier
  studio/                   # Production Workspace Server (Node v22) + Dark Studio Web UI
  previews/
  renders/
  final/
```

---

## 3. Core Data Contracts (JSON Schemas)

1. **`project.json`:** `{ projectId, title, width: 3840, height: 2160, fps: 24, aspectRatio: "16:9", codec: "h264"|"h265", colorSpace: "bt709", activeSceneOrder: ["SC001", ...] }`
2. **`asset_manifest.json`:** Array of `{ asset_id, asset_name, category, file_path, source, width, height, format, transparency, scene_references, shot_references, character_reference, approval_status, min_scale_ratio, production_notes }`
3. **`scene.json` (`SCnnn`):**
   - `scene_id`, `duration_sec`, `fps`, `width`, `height`, `transition_in`, `transition_out`
   - `shots[]`: `{ shot_id, start_sec, duration_sec, shot_type, camera_angle, framing_notes, camera: { start, end, easing }, layers: [], character_tracks: [], lighting_preset, effects: [], audio_cues: [], approval_status }`
4. **`montage.json`:**
   - `video_tracks[]`: `{ clip_id, scene_id, shot_id, src_in, src_out, timeline_start, transition_in }`
   - `audio_tracks[]`: `{ track_id, type: "dialogue"|"sfx"|"foley"|"ambience"|"music", clips: [...] }`

---

## 4. Determinism & Independence Guarantees

- **Zero Shared Mutable DOM Across Scenes:** Opening `scenes/SC001/index.html` or `scenes/SC002/index.html` in any browser or headless worker loads **only** that scene's `scene.json`, resolved `assets.json`, and local scene scripts plus pinned `engine/` ES modules.
- **No Unseeded Randomness or Real-Time Wall Clocks:** All particle systems (`rain`, `embers`, `dust`, `filmGrain`), camera shake, and cloth flutter sample a deterministic hash `hash(seed, shotId, particleId, t)` or exact frame integer `n = Math.round(t * fps)`.
- **Explicit Async Readiness Barrier:** `window.__studioReady(t)` awaits `document.fonts.ready`, decoded `<img>` assets, compiled Three.js shaders, and `requestAnimationFrame` paint settlement before Playwright calls `page.screenshot()` or raw framebuffer readback.
- **Reusable Engine, Unique Direction:** Shared `engine/` libraries enforce clean geometry/camera/timeline contracts, while each `SCnnn/` authors custom shot lists, art plates, rigs, shaders, and pacing.
