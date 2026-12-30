# AnimeCinematicStudio

**A modular, deterministic hybrid 2D + 2.5D + Three.js/WebGL anime cinematic production engine, non-linear Studio workspace, and automated FFmpeg rendering/QC pipeline.**

Built to direct independent scenes (`SCnnn/`) with frame-accurate `24 FPS` evaluation (`t = frameIndex / 24`), aspect-locked sprite/artwork compositing, multi-plane perspective parallax, integer-frame EDL editing, `48 kHz` sample-locked audio mixing (`2,000 samples / frame`), and verified BT.709 H.264 / H.265 MP4 exports.

---

## Featured Production: *"THE LAST LIGHT"*

Rendered end-to-end with `AnimeCinematicStudio` (`1280×720`, `24 FPS`, `360 frames` / `15.000s`, H.264 BT.709 + 48 kHz stereo AAC, `avSyncDeltaSec: 0`, Export QC `pass` — see [`SCENE_PRODUCTION_REPORT.md`](SCENE_PRODUCTION_REPORT.md) and [`projects/the_last_light/final/the_last_light_720p.mp4`](projects/the_last_light/final/the_last_light_720p.mp4)):

| Shot A — Wide Establishing | Shot B — Dolly Approach & Parallax |
|---|---|
| ![Shot A — Wide Establishing Blue-Hour Rooftop](docs/showcase/shot_a_establishing.png) | ![Shot B — Cinematic Approach and 2.5D Parallax](docs/showcase/shot_b_approach_parallax.png) |
| **Shot C — Emotional Close-Up & Shallow DOF** | **Shot D — Final Hold & Dusk Fade** |
| ![Shot C — Emotional Close-Up with Golden Rim Light](docs/showcase/shot_c_emotional_closeup.png) | ![Shot D — Final Dusk Rooftop Composition](docs/showcase/shot_d_final_hold.png) |

---

## Core Architecture & Capabilities

- **Declarative Production Graph (`schemas/schemas.js`, `engine/core/`):**
  - Strict schema-validated `project.json`, `script.json`, `storyboard.json`, `visual_bible.json`, `asset_manifest.json`, and `edl.json`.
  - Complete scene runtime & filesystem isolation (`SceneManager`, recursive `deepFreeze()`, traversal & cross-scene leak guards, atomic multi-file journaled writes).
- **Binary Asset Inspection & Bounded Cache (`engine/assets/`):**
  - CRC-32 verified PNG inspection (including sub-filter `0..4` alpha & `tRNS`), JPEG `SOF/SOS/EOI` truncation verification, WebP (`VP8`/`VP8L`/`VP8X`), safe sanitized SVG parsing, fd-streamed `48 kHz` WAV inspection, and streaming SHA-256 deduplication.
  - `AssetReadinessManager` with `image.decode()` readiness barrier, concurrent load deduplication, retryable failure isolation, and configurable bounded `LRU` eviction (`DEFAULT_CEL_LRU_CAPACITY = 24`).
- **Hybrid 2D + 2.5D + WebGL Composition (`engine/render2d/`, `engine/render25d/`, `engine/camera/`, `engine/composition/`, `engine/webgl/`):**
  - **2D Compositor & Atlas Cropping (`M4`–`M9.1`):** 8-stage `COMPOSITING_STAGES`, `cover`/`contain`/`native` layout, masks/blending, semantic `expression`/`pose`/`spriteFrame`/`atlasRect` resolution, and pixel-identical cropping across Canvas2D and Chromium DOM.
  - **Deterministic Anime Timing (`engine/timeline/timeline.js`):** Integer-frame evaluation, `SplitMix32` seeded randomness, `stepped` & `hold` keys, `1s`/`2s`/`3s` exposure quantization (`quantizeFrameCadence`), and calibrated `cubic_bezier` curves.
  - **2.5D Multi-Plane Camera:** Resolution-independent `yaw`/`pitch`/`roll`, perspective depth scaling, near-plane culling, unified focal-length Circle-of-Confusion DOF blur, and damped deterministic camera shake.
  - **Three.js / WebGL FX (`three@0.188.0`):** Single active high-resolution WebGL context guard (`MAX_ACTIVE_WEBGL_CONTEXTS = 1`), full `GpuResourcePool` disposal, context-loss recovery + Canvas2D fallback, additive atmospheric particles, volumetric light rays, and reusable FBO post-processing (`rtScene`/`rtBloom`, ACES filmic grading).
- **Cinematic Montage, Transitions & 48 kHz Audio (`engine/editing/`, `engine/transitions/`, `engine/audio/`):**
  - Integer-frame `EdlTimeline` with shot trims and scene ordering.
  - Nine linear-light composited transitions (`hard_cut`, `cross_dissolve`, `fade_to_black`, `fade_from_black`, `fade_through_color`, `wipe`, `directional_wipe`, `mask`, `depth_aware`).
  - Streaming multi-track WAV mixer (`AudioTimelineEngine`) locked cleanly at `2,000 samples / frame` (`SynchronizedTimeline`).
- **Deterministic Rendering, Studio UI & Automated QC (`engine/renderer/`, `engine/quality-control/`, `engine/export/`, `studio/`):**
  - Headless Chromium frame stepper with resume checkpoints, per-frame pixel QC (`QualityControlEngine`), `FFmpeg` H.264/H.265 BT.709 muxing (`ProductionExporter`), and post-export `ffprobe` + `blackdetect` + `volumedetect` verification (`ExportQualityValidator`).
  - Dark Studio Workspace server & UI (`studio/server/studio-server.js`, `studio/public/`) wired to live EDL edits, preview stepping, audio toggles, asset audits, and export jobs.

---

## Repository Structure

```text
AnimeCinematicStudio/
  schemas/                # Strict JSON schemas & semantic animation validators
  engine/
    core/                 # Errors, deepFreeze, atomic fs-utils, ProjectManager, SceneManager
    timeline/             # Deterministic 24fps curves, stepped/hold, 1s/2s/3s & cubic_bezier
    assets/               # Binary media inspector, AssetRegistry, bounded LRU runtime loader
    camera/               # 2.5D keyframed CameraController, shot presets & DOF math
    render2d/             # 8-stage Compositor2D, spriteAtlas/atlasRect cropping & masks
    render25d/            # MultiPlane25D perspective projection & aerial haze
    effects/              # 10 modular atmospheric, particle & color grading presets
    webgl/                # Three.js WebGLManager, GpuResourcePool & reusable FBO passes
    composition/          # SceneComposition orchestrator & Chromium mountHybridStage
    renderer/             # DeterministicRenderer (Chromium frame stepper & checkpointing)
    quality-control/      # RGBA PNG decoder & shot/scene frame QC engine
    output/               # Deterministic PNG manifests & SHA-256 resume tracking
    editing/              # Integer-frame EdlTimeline & 24fps<->48kHz SynchronizedTimeline
    transitions/          # 9 linear-light transition compositors
    audio/                # Streaming multi-track WAV engine
    export/               # FFmpeg H.264/H.265 ProductionExporter & ExportQualityValidator
  studio/                 # Node v22 Studio HTTP/SSE workspace server & browser UI
  projects/
    the_last_light/       # Complete 15s 720p production project, scenes, assets & final MP4
  tests/                  # Unit, E2E Chromium, export, Studio UI, benchmarks & M9.1 suites
  docs/showcase/          # Representative decoded showcase PNG frames from "THE LAST LIGHT"
```

---

## Requirements & Quick Start

- **Runtime:** Node.js `>= 20` (tested on `v22.22.0`)
- **Browser & Video Tooling:** Chromium + Playwright (`three@0.188.0` in `package.json`), `ffmpeg` + `ffprobe`

```bash
# Install runtime dependency (three@0.188.0)
npm install

# Run fast pure-Node unit suites (23/23 passing across 8 suites)
npm test

# Run full Playwright/Chromium E2E, FFmpeg Export & Visual Benchmarks (32/32 passing)
npm run test:all

# Run Milestone 9.1 animation timing, atlas & LRU cache suites (5/5 passing)
node tests/m9/m9_1_unit.test.mjs && node tests/m9/m9_1_render_acceptance.test.mjs
```

---

## Verification Status & Milestone Roadmap

- **Milestones 1–8 (`COMPLETE`):** Core foundation, binary asset validation, 2D + 2.5D + Three.js hybrid compositor, deterministic renderer & QC, EDL + `48 kHz` audio sync, Studio workspace UI, FFmpeg BT.709 exporter, visual fidelity benchmarks, and full `"THE LAST LIGHT"` 720p short (`32 / 32` tests passing).
- **Milestone 9.1 (`COMPLETE`):** Additive animation/atlas schemas, stepped/`hold`/`1s`/`2s`/`3s`/`cubic_bezier` timing, `expression`/`pose`/`spriteFrame`/`atlasRect` wiring across Canvas2D & Chromium DOM, and bounded `AssetReadinessManager` LRU cache (`5 / 5` M9.1 tests passing).
- **Milestones 9.2–9.7 (`PLANNED`):** Character Vault & artwork preparation pipeline (`M9.2`), first-class X-sheet cel engine (`M9.3`), 2D skeletal FK/IK rigging & hybrid cel switching (`M9.4`), multilingual (`ar`/`en`/`ja`) editable lip-sync & facial acting (`M9.5`), multi-character interaction + verified hardware GPU backend (`M9.6`), and episode batch orchestration (`M9.7`). See [`MILESTONE_9_IMPLEMENTATION_PLAN.md`](MILESTONE_9_IMPLEMENTATION_PLAN.md).
