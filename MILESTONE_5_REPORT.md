# MILESTONE 5 REPORT — Deterministic Renderer & QC Pipeline

**Project:** `AnimeCinematicStudio/`  
**Milestone:** `5 — Deterministic Renderer & QC Pipeline`  
**Status:** Complete & Verified (`24 / 24` tests passing across 9 suites; stopped cleanly before Milestone 6)

---

## 1. Architecture Implemented

Milestone 5 adds the end-to-end deterministic frame capture, multi-pass post-processing, automated pixel-level quality control, and crash-safe sequence output layer on top of Milestone 4.5 (`2D + 2.5D + WebGL`):

```text
DeterministicRenderer (engine/renderer/deterministic-renderer.js)
  ├── Local HTTP Confined Stage Server + Single-Context Chromium Session (maxConcurrency = 1)
  ├── Asset Preparation & Barrier (disk verification -> mountHybridStage -> fonts.ready -> img.decode)
  ├── Hybrid 8-Stage Compositing + Multi-Pass WebGL FBOs (WebGLManager)
  ├── Deterministic Evaluator f(t = frameIndex / 24) & Screenshot Capture
  ├── QualityControlEngine (decodePngRgba -> pixel/temporal QC -> warnings vs blockingErrors)
  └── OutputManager (frame_000001.png, atomic render_manifest.json + SHA-256 resume, qc_report.json)
```

---

## 2. New and Modified Files

### Created Files
- `engine/renderer/deterministic-renderer.js` — `DeterministicRenderer` orchestrator (`initialize`, `prepare`, `renderFrame`, `renderAtTime`, `renderShot`, `renderScene`, `renderSequence`, `cancel`, `getResourceSnapshot`, `dispose`).
- `engine/quality-control/qc-engine.js` — `QualityControlEngine` and pure-Node CRC-checked `decodePngRgba()`.
- `engine/output/output-manager.js` — `OutputManager`, `formatFrameFileName()`, `assertSafePathSegment()`, atomic sequence manifests, SHA-256 resume & overwrite protection.
- `tests/qc/qc-output.test.mjs` — `3/3` unit tests for QC defect checks & OutputManager resume/overwrite invariants.
- `tests/renderer/renderer-e2e.test.mjs` — `3/3` headless Chromium E2E tests (determinism, FBO multi-pass, interrupt/resume, multi-shot/scene isolation, 360p/720p/1080p performance benchmarks).
- `MILESTONE_5_REPORT.md` — this deliverable report.

### Modified Files
- `engine/webgl/webgl-manager.js` — reusable multi-pass FBO pipeline (`_rtScene`, half-resolution `_rtBloom`, bloom extract/blur, heat distortion + color grade composite) allocated lazily when enabled, cleaned on resize & `dispose()`.
- `engine/render2d/compositor-2d.js` — exported 8-stage `COMPOSITING_STAGES`, added `distant_environment`, `midground_element`, `lighting_overlay`, and `stage`/`stageOrder` routing.
- `engine/effects/effects-engine.js` — added per-effect `stage` assignments and accurate FBO/DOM classification docs.
- `engine/composition/scene-composer.js` & `engine/composition/browser-stage.js` — added `postProcessing` wiring, `document.fonts.ready` gating, `getStageAudit()`, `compositingOrder`, and `pipelineInfo`.
- `engine/index.js`, `package.json`, `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md`, `TEST_RESULTS.md`.

---

## 3. Renderer Interfaces

`DeterministicRenderer` implements all required lifecycle and rendering methods:
- `initialize()` — starts the path-confined loopback stage server and launches a single controlled headless Chromium context (`--use-angle=swiftshader --enable-webgl`).
- `prepare(sceneOrId, options)` — resolves scene & filesystem asset dependencies upfront (failing immediately on missing disk files), unmounts any previous scene stage cleanly, mounts `mountHybridStage()`, awaits `document.fonts.ready` and `AssetReadinessManager.ensureAllReady()`, and records `assetPrepMs`.
- `renderFrame(frameIndex, options)` — evaluates exact timestamp `t = frameToTime(frameIndex, fps)` and captures validated PNG bytes + QC report.
- `renderAtTime(time, options)` — seeks and captures any arbitrary finite timestamp `time >= 0` identically.
- `renderShot(shotId, options)` — supports `resume` / `overwrite`, `maxFrames` / `signal` cancellation, per-frame `render_manifest.json` updates, `failedFrames` logging, shot-level `qc_report.json`, and optional `disposeBetweenShots`.
- `renderScene(sceneOrId, options)` & `renderSequence(sceneList, options)` — executes independent scenes sequentially and disposes Chromium scene stages + WebGL contexts immediately after each scene finishes (`scene_manifest.json`, `scene_qc_report.json`).
- `cancel()`, `getResourceSnapshot()`, `dispose()`.

---

## 4. Hybrid Compositing Pipeline

Explicit 8-stage pipeline order (`COMPOSITING_STAGES`):
1. `background_artwork` (`background_plate`)
2. `distant_environment` (`distant_environment`)
3. `midground` (`midground_element`)
4. `characters` (`character_art`, `prop`)
5. `foreground` (`foreground_element`)
6. `atmospheric_effects` (`overlay`, `mask`, fog/rain/dust/wind)
7. `lighting_post_processing` (`lighting_overlay`, volumetric rays, bloom FBO extract/blur, heat distortion, per-plane CoC blur)
8. `final_color_output` (`color_grading` brightness/contrast/saturate + final composite)

Every camera pan, dolly, yaw/pitch, and shake transform propagates simultaneously into the 2.5D CSS DOM visual planes and the WebGL `PerspectiveCamera` before screenshot readback.

---

## 5. Implemented and Deferred Effects

- **Implemented (`9` modules active at render time):**
  - `atmospheric_fog`, `rain`, `floating_dust`, `wind_particles`, `light_rays` (Three.js geometry/shaders + Canvas2D fallback)
  - `bloom_prep` (3-pass WebGL FBO bright-pass extract + half-res blur composite onto `_rtBloom`)
  - `heat_distortion_prep` (GLSL UV wave displacement in single/multi-pass WebGL shader composite)
  - `color_grading` (CSS filter + post-composite brightness/contrast/saturate shader)
  - `camera_shake` (deterministic SplitMix32 + impulse shake across `CameraController` and `EffectsEngine`)
- **Partial / Hybrid (`1` module):**
  - `depth_blur_prep` — per-plane optical CoC CSS `blur(...)` works across 2.5D layers with depth sorting/culling; **deferred:** full multi-layer Z-buffer depth pre-pass shader bokeh.

---

## 6. Quality-Control Capabilities (`QualityControlEngine`)

Distinguishes **blockingErrors** vs **warnings**:
- **Blocking Errors:** `BLACK_FRAME` (`maxLuma <= 2.5` & near-zero contrast), `NEARLY_EMPTY_FRAME` (uniform flat color unless `allowUniformFrame`), `CORRUPT_OUTPUT` (CRC/IHDR/IDAT/IEND failures), `INVALID_DIMENSIONS`, `ASPECT_RATIO_MISMATCH`, `UNEXPECTED_TRANSPARENCY`, `MISSING_ARTWORK` (`zeroBoundsLayers` or `< expectedVisibleLayers`), `ASSET_READINESS_VIOLATION`, `RENDER_FAILURE`, `FROZEN_SEQUENCE` (entire multi-frame motion shot identical).
- **Warnings / Dark-Shot Preservation:** Intentional dark cinematic shots (`meanLuma < 26` with contrast/highlights present) emit soft warning `DARK_SCENE_LOW_LUMA` (or clean `pass` under `allowDarkScene: true`) and are **never rejected as dead black frames**. Single duplicate frames (`DUPLICATE_FRAME`) and steep luminance jumps (`FRAME_DISCONTINUITY`) are reported cleanly as warnings.

---

## 7. Output Structure and Resume Behavior (`OutputManager`)

Deterministic tree under `<outputRoot>/<projectId>/<sceneId>/<shotId>/`:
- `frame_000001.png`, `frame_000002.png`, ... (`frameIndex + 1` zero-padded to 6 digits)
- `render_manifest.json` (atomic writes with per-frame `sha256`, `timestampSec`, `bytes`, `renderMs`, `status`, `failedFrames`)
- `qc_report.json` (per-shot frame + temporal QC summary)
- Scene-level `scene_manifest.json` & `scene_qc_report.json`

Existing valid PNGs matching manifest SHA-256 checksums are **never overwritten** (`OUTPUT_EXISTS` if `overwrite: false && resume: false`), skipped cleanly on `resume: true`, and automatically scheduled for re-render if missing or checksum-corrupted.

---

## 8. Determinism Verification

Verified in both synthetic unit tests and live Chromium E2E execution (`tests/renderer/renderer-e2e.test.mjs`):
- Missing disk asset throws `MISSING_RUNTIME_ASSET` during `prepare()` prior to rendering.
- Calling `renderFrame(3)` -> `renderAtTime(0.35)` -> `renderFrame(8)` -> `renderFrame(3)` yields **byte-identical PNG buffers & SHA-256 hashes** for `frameIndex = 3`, while distinct timestamps move the 2.5D camera & particle systems visibly and pass RGB layer pixel checks.

---

## 9. Performance Measurements (Chromium SwiftShader Multi-Pass FBO)

Controlled single-context benchmarks (no 4K production runs):

| Resolution | Frames | Asset Prep | Avg Render / Frame | Effective FPS | Peak Node Heap | Peak RSS | FBO Targets | Failures |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `640x360` | `4` | `258.24 ms` | `221.35 ms` | `4.52` | `31.03 MB` | `154.90 MB` | `2` | `0` |
| `1280x720` | `3` | `154.19 ms` | `545.58 ms` | `1.83` | `32.71 MB` | `155.29 MB` | `2` | `0` |
| `1920x1080` | `2` | `163.63 ms` | `1405.63 ms` | `0.71` | `31.23 MB` | `172.70 MB` | `2` | `0` |

---

## 10. Resource Consumption & Isolation

- **WebGL Contexts:** Capped strictly at `1` active WebGL context; `getActiveWebGLContextCount()` verified at `0` after every shot/scene disposal and test teardown.
- **Dependencies:** Zero new npm packages or Python environments added (`three@0.188.0` only; `/usr/bin/chromium` reused).
- **Disk Usage & External Repos:** Confirmed after final check; external repositories untouched.

---

## 11. Test Results

Command: `npm run test:all` -> **`24 / 24` tests passing (`0` failed, `0` skipped)** across 9 suites (all Milestone 2, 3, 3.5, 4, 4.5 regressions + Milestone 5 QC, Output, and Chromium E2E suites). See `TEST_RESULTS.md`.

---

## 12. Remaining Limitations

1. Full multi-layer Z-buffer depth bokeh shader pass remains deferred (per-plane CSS optical CoC blur handles depth-of-field across 2.5D layers in Milestone 5).
2. Video assembly/transcoding (`ffmpeg` H.264/H.265, EDL montage transitions, multi-track WAV mixing, Studio UI, and full 4K production runs) belong to **Milestones 6–8**.

---

## Gate Status

**MILESTONE 5 COMPLETE.** Stopped cleanly per authorization; awaiting explicit **GO** for **Milestone 6**.
