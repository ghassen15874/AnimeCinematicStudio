# IMPLEMENTATION_PLAN.md — Milestone Execution & Verification Roadmap

All implementation will occur cleanly inside `/home/kali/Desktop/DIscover Room/AnimeCinematicStudio/` after explicit user approval of Milestone 1 deliverables, leaving existing unrelated repos untouched except where referencing shared local Playwright Chromium cache or validated helper concepts.

---

## Milestone 1 — Architecture & Forensic Audit *(COMPLETE)*
- **Status:** Approved & complete (`ARCHITECTURE.md`, `DEPENDENCY_AUDIT.md`, `RENDERING_STRATEGY.md`, `RISK_ASSESSMENT.md`, `IMPLEMENTATION_PLAN.md`).

---

## Milestone 2 — Core Production Foundation *(COMPLETE)*
- **Implemented:**
  - `schemas/schemas.js`: Full schema suite (`project`, `script`, `storyboard`, `visual_bible`, `scene`, `shot`, `asset_record`, `asset_manifest`) + `validateDocument()` & `exportSchemaFiles()`.
  - `engine/core/errors.js`: Typed errors (`StudioError`, `ValidationError`, `SceneIsolationError`, `AssetError`).
  - `engine/core/project-manager.js`: `createProject()`, `loadProject()`, `saveVisualBible()`, `saveScriptAndStoryboard()` with `projectId` and `activeSceneOrder` integrity validation.
  - `engine/timeline/timeline.js`: `frameToTime()`, `timeToFrame()`, `deterministicRandom()`, `EASINGS`, `createKeyframesTrack()`, `buildSceneTimeline()` with shot contiguity/overlap rejection and `resolveShotAtTime(t)`.
  - `engine/core/scene-manager.js`: `registerScene()`, `loadScene()`, `addShotToScene()`, `listRegisteredScenes()` with frozen per-scene config and cross-scene reference blocking.
- **Verified:** `tests/foundation.test.mjs` (`4/4` tests passing via `npm test`; note: Kali `Node.js v22.22.0` `node --test` glob runner lacks `internal/deps/brace-expansion`, so `package.json` invokes test files explicitly via `node tests/*.mjs`).

---

## Milestone 3 — Asset Production & Management System *(COMPLETE)*
- **Implemented:**
  - `engine/assets/media-inspector.js`: Real binary inspection for PNG (`IHDR` + `tRNS` + `zlib` `IDAT` alpha check), JPEG (`SOF0–SOF3`), WebP (`VP8/VP8L/VP8X`), SVG (`viewBox`/`width`/`height`), WAV (`RIFF`/`WAVE`/`fmt `/`data`), SHA-256 checksums, corrupt/0-byte rejection, and non-destructive `getStorageStats()`.
  - `engine/assets/asset-registry.js`: `registerAsset()`, `linkAssetToScene()`, `approveAsset()` (blocking `< minWidth x minHeight` hero rasters with `needs_upscale` / `LOW_RESOLUTION_HERO`), `browseAssets()`, `getAssetById()`, and non-destructive `auditAssets()`.
- **Verified:** `tests/asset-management.test.mjs` (`3/3` tests passing; see `TEST_RESULTS.md`).

---

## Milestone 3.5 — Production Hardening & Reliability *(COMPLETE)*
- **Implemented:** Fixed final-frame `resolveShotAtTime()` boundary resolution, timeline gap enforcement (`allowGaps=false` default) & duplicate `shot_id` rejection, `deepFreeze()` on `timeline.slots`, SplitMix32 integer PRNG, SVG `<script>`/`on*`/`<!ENTITY>`/`https://` sanitization, PNG CRC-32 + decompression cap + filter 0..4 alpha decoding, JPEG `SOS`/`EOI` truncation verification, WebP minimal `VP8L`/`VP8X` container checks, WAV zero-`byteRate`/truncation guards, streaming 64 KB `streamSha256()`, symlink `realpathSync` confinement, `sceneId`/`shotId` traversal guards, canonical reuse health verification, `commitJsonBatch()` snapshot rollback, and bidirectional `auditAssets()`.
- **Verified:** Expanded regression suite passes `7/7` tests (`tests/foundation.test.mjs` `4/4` + `tests/asset-management.test.mjs` `3/3`); see `MILESTONE_3_5_REPORT.md` and `TEST_RESULTS.md`.
- **Gate:** Stopped cleanly before Milestone 4 (`three` NOT installed).

---

## Milestone 4 — Hybrid Cinematic Scene Engine (2D + 2.5D + WebGL) *(COMPLETE)*
- **Dependency Installed:** Pinned `three@0.188.0` (`--save-exact`, no Chromium re-download, no extra packages).
- **Implemented:**
  - `engine/camera/camera-controller.js`: `CameraController` (pan, tilt/yaw/pitch, roll, zoom, dollyZ, focalLength, focusDistance, aperture, deterministic impulse & handheld shake, CoC DOF calculation).
  - `engine/render2d/compositor-2d.js`: `Compositor2D` (painted anime background plates, character placement/expression/pose keyframes, masks, blend modes, Canvas2D rendering).
  - `engine/render25d/multiplane-25d.js`: `MultiPlane25D` (real optical perspective scaling, depth-based parallax, back-to-front painter sort, near-plane culling, optical DOF blur).
  - `engine/effects/effects-engine.js`: `EffectsEngine` + `EFFECT_PRESETS` (all 10 modular effects + GLSL shader uniforms + Canvas2D fallback drawing).
  - `engine/webgl/webgl-manager.js`: `WebGLManager` (`initialize`, `configure`, `seek`, `render`, `resize`, `dispose`), `GpuResourcePool` texture deduplication & full VRAM cleanup, single active WebGL context guard (`MAX_ACTIVE_WEBGL_CONTEXTS = 1`), graceful Canvas2D fallback.
  - `engine/composition/scene-composer.js` & `browser-stage.js` + `engine/browser.js` + `engine/core/freeze.js`: Unified isolated `SceneComposition`, `mountHybridStage`, pure browser ESM entrypoint (zero `node:*` imports).
- **Verified:** All unit tests (`render2d`, `render25d`, `webgl-lifecycle`, `composition`), existing regressions (`foundation`, `asset-management`), AND live headless Chromium `Three.js` WebGL integration test (`tests/webgl/browser-webgl.test.mjs`) passed (`17/17` initial, followed by deep forensic audit).
- **Gate:** Identified visual compositing/WebGL hardening gaps via Milestone 4 forensic audit; remediated in Milestone 4.5 before Milestone 5.

---

## Milestone 4.5 — Visual Pipeline Hardening *(COMPLETE)*
- **Implemented:**
  - `engine/assets/runtime-loader.js`: Added `AssetReadinessManager` tracking `pending -> loading -> ready | failed`, awaiting `img.decode()`, validating `naturalWidth > 0 && naturalHeight > 0`, and raising `AssetError`.
  - `engine/render2d/compositor-2d.js`: Added `computeImageDrawRect()` (`cover`, `contain`, `native`), local/viewport mask coordinate handling, and explicit `MISSING_RUNTIME_ASSET` / `ASSET_NOT_DECODED` errors on missing or undecoded images.
  - `engine/composition/browser-stage.js` & `scene-composer.js`: Hydrated real `<img>` DOM planes sized via `computeImageDrawRect()`, blocked seeks before `waitUntilReady()` under `strictAssetReadiness = true`, cached `EffectsEngine` per active shot (`_activeConfiguredShotId`), and wired `shot.atmosphere.camera_shake` + `camState` syncing into `WebGLManager.seek()`.
  - `engine/camera/camera-controller.js` & `engine/render25d/multiplane-25d.js`: Unified optical DOF (`focalLength = 50`, `focusDistance = 50`), made yaw/pitch angular shifts resolution-independent (`width * 0.45`, `height * 0.8`), and extracted deterministic `evaluateShakeImpulses()`.
  - `engine/effects/effects-engine.js` & `engine/webgl/webgl-manager.js`: Added `webglcontextlost`/`webglcontextrestored` handling, partial-init `WEBGL_lose_context` cleanup, removed unused `WebGLRenderTarget` VRAM allocation, integrated `evaluateShakeImpulses()`, and documented per-effect status.
- **Verified:** Expanded test suite passes **`18 / 18`** across all 7 suites (`npm run test:all`), including Chromium PNG pixel sampling proving actual blue BG, gold Hero, crimson FG, WebGL particles, non-sequential determinism, resize, and clean disposal. See `MILESTONE_4_5_REPORT.md`.
- **Gate:** Stopped cleanly before Milestone 5 (deterministic 4K batch renderer).

---

## Milestone 5 — Deterministic Renderer & QC Pipeline *(COMPLETE)*
- **Implemented:**
  - `engine/renderer/deterministic-renderer.js`: `DeterministicRenderer` (`initialize`, `prepare`, `renderFrame`, `renderAtTime`, `renderShot`, `renderScene`, `renderSequence`, `cancel`, `getResourceSnapshot`, `dispose`) with Chromium stage harness, strict disk/URL asset readiness, single-context WebGL discipline, inter-scene GPU disposal, cancellation, and live memory/FPS profiling.
  - `engine/webgl/webgl-manager.js`, `engine/render2d/compositor-2d.js`, `engine/effects/effects-engine.js`, `engine/composition/`: Explicit 8-stage compositing order (`COMPOSITING_STAGES`) and reusable multi-pass FBO post-processing (`_rtScene`, half-res `_rtBloom`, bloom extract/blur, heat UV distortion, color grading).
  - `engine/quality-control/qc-engine.js`: `QualityControlEngine` & `decodePngRgba()` detecting dead black frames (while preserving intentional dark anime scenes cleanly), nearly empty uniform frames, unexpected transparency, corrupt PNGs, dimension/aspect mismatches, missing artwork, asset readiness violations, duplicate/frozen sequences, and inter-frame discontinuities.
  - `engine/output/output-manager.js`: `OutputManager` writing atomic `frame_000001.png` sequences, `render_manifest.json` with SHA-256 checksums, `qc_report.json`, scene manifests/QC rollups, failed-frame logs, overwrite guards, and checksum-verified resume.
- **Verified:** All **`24 / 24`** tests across 9 suites pass (`npm run test:all`), including Chromium E2E determinism, FBO post-processing, interrupt/resume, multi-scene isolation, and controlled `640x360` / `1280x720` / `1920x1080` benchmarks (`MILESTONE_5_REPORT.md`).
- **Gate:** Stopped cleanly before Milestone 6 (montage, audio engine & Studio UI).

---

## Milestone 6 — Cinematic Editing & Audio-Visual Timeline *(COMPLETE)*
- **Implemented:**
  - `engine/editing/edl-engine.js`: `EdlTimeline` & `buildEdlTimeline()` with authoritative integer-frame indices (`time = frameIndex / 24`), scene order checks, in/out trimming, overlap/gap enforcement, and strict schema validation (`SCHEMAS.edl`).
  - `engine/transitions/transition-engine.js`: `TransitionEngine` implementing all 9 transitions (`hard_cut`, `cross_dissolve`, `fade_to_black`, `fade_from_black`, `fade_through_color`, `wipe`, `directional_wipe`, `mask`, `depth_aware`) on real RGBA/PNG buffers + WebGL transition uniform bindings, black-frame prevention, and exact endpoints.
  - `engine/audio/audio-engine.js`: `inspectWavStream()` & `AudioTimelineEngine` for 48 kHz multi-track WAV timelines (`dialogue`, `narration`, `sfx`, `ambience`, `music`), streaming PCM chunk reads/mixes (`renderMixedWavStream`), mute/solo/gain/fade curves, and typed validation errors (`INVALID_SAMPLE_RATE`, `UNSUPPORTED_AUDIO_FORMAT`, `TRUNCATED_AUDIO`, `NEGATIVE_DURATION`, overlap rejections).
  - `engine/editing/av-sync.js` & `engine/renderer/deterministic-renderer.js`: `SynchronizedTimeline` (`2,000` samples/frame exact integer mapping at 24 FPS / 48 kHz) + `DeterministicRenderer.renderEdlSequence()` composing real Chromium multi-scene transitions under single-context limits + streamed master WAV output + integrated QC.
- **Verified:** All **`28 / 28`** tests across 11 suites pass (`npm run test:all`); see `MILESTONE_6_REPORT.md`.
- **Gate:** Stopped cleanly before Milestone 7 (4K encoding, Studio UI & full 4K pipeline).

---

## Milestone 7 — Professional Studio Workspace & Production Export *(COMPLETE)*
- **Implemented:**
  - `engine/export/production-exporter.js` & `export-qc.js`: `inspectFfmpegCapabilities()`, `ProductionExporter` (H.264 `libx264` & H.265 `libx265` muxing, `aac` 48 kHz audio sync, PNG checkpoint resume, cancellation, SHA-256 verification, 1920x1080 safety cap blocking unapproved 4K renders), and `ExportQualityValidator` (`ffprobe` stream/frame-count/duration check + `ffmpeg` decode integrity, `blackdetect`, and `volumedetect` peak inspection).
  - `studio/server/studio-server.js` & `studio/public/` (`index.html`, `studio.css`, `js/api.js`, `js/timeline-view.js`, `js/preview-player.js`, `js/app.js`): Real dark desktop NLE workspace wired directly to disk projects, `EdlTimeline`, `AudioTimelineEngine`, `DeterministicRenderer` preview (serialized with exports under 1-WebGL-context mutex), and live SSE render queue + QC inspector.
- **Verified:** All **`30 / 30`** tests across **13 suites** pass (`npm run test:all`), including `tests/export/production-export.test.mjs` (`640x360` H.264 resume + `1280x720` H.265 + negative black/no-audio verification) and `tests/studio/studio-workspace-e2e.test.mjs` (full headless Chromium UI + EDL + preview + export flow); see `MILESTONE_7_REPORT.md`.
- **Gate:** Stopped cleanly before Milestone 8 (full 4K anime cinematic benchmark production).

---

## Milestone 8 — Cinematic Quality, Visual Fidelity & Production Readiness *(COMPLETE)*
- **Audited & Implemented:**
  - `MILESTONE_8_QUALITY_AUDIT.md`: Read-only baseline visual pipeline audit uncovering 9 concrete fidelity, compositing, temporal, color-space, and cinematography gaps (`VQ-01`..`VQ-09`).
  - `engine/transitions/transition-engine.js`: Fast IEC 61966-2-1 sRGB <-> Linear-Light LUTs + premultiplied linear alpha compositing eliminating dark mid-dissolve sag and silhouette fringing.
  - `engine/webgl/webgl-manager.js`, `effects-engine.js`, `compositor-2d.js`, `multiplane-25d.js`, `browser-stage.js`: Eliminated forced `0.05` alpha wash on inactive fog/rays, upgraded square WebGL `PointsMaterial` blobs to soft capsule/radial `ShaderMaterial` rain/dust/wind particles, added ACES-inspired filmic shoulder tone curves (`COLOR_GRADING_PRESETS`), high-quality Canvas2D/DOM resampling hints, Z-stratified `aerialHaze` separation, directional character rim glow, unified color grading across artwork+FX, and `estimateGpuMemoryBytes()` VRAM telemetry.
  - `engine/camera/camera-controller.js` & `scene-composer.js`: Added `CINEMATOGRAPHY_PRESETS` & `resolveShotCinematography()` (`extreme_wide`, `wide`, `establishing`, `medium`, `over_the_shoulder`, `close_up`, `extreme_close_up`, `insert`) + Hermite-damped smooth sub-frame shake trajectories.
  - `engine/export/production-exporter.js` & `export-qc.js`: Explicit `bt709` Lanczos full-chroma scaling & `bt709` VUI metadata + ffprobe color-space verification.
- **Verified:** Controlled multi-layer benchmarks (`640x360` & `1280x720`) + full suite **`32 / 32`** passing across **14 suites** (`npm run test:all`); see `MILESTONE_8_REPORT.md`.
- **Gate:** Stopped cleanly at final Milestone 8 gate (no unauthorized full 4K production render run).
