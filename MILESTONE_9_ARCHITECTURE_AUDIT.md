# MILESTONE 9.0 — FORENSIC ARCHITECTURE AUDIT

**Document Revision:** `v2.0 (Design Revision — Pre-M9.1)`
**Project:** `AnimeCinematicStudio` ([package.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/package.json), `anime-cinematic-studio@0.3.0`)
**Audit Mode:** Strict Read-Only Code & Runtime Inspection
**Baseline Verified:** Milestones 1–8 + *"THE LAST LIGHT"* 15s 720p Production (`32 / 32` passing tests across 14 suites)
**Hardware Context:** NVIDIA GeForce RTX 3050 Laptop GPU (`4096 MiB` VRAM), Intel i5-11320H, `16 GB` system RAM (`15,778 MiB` reported)

---

## Revision Summary (`v1.0 -> v2.0`)
- Clarified the strict boundary between **Artwork Generation** (external/AI/manual creation) and **Artwork Preparation** (`matte_assets.py`-style chroma matting, defringe, pivot calibration, atlas packing, validation).
- Audited frame-by-frame cel timing deficiencies independently from 2D skeletal rigging deficits so cel animation is treated as an equal first-class production method rather than a rigid cutout add-on.
- Audited lip-sync alignment honesty (no audio engine should treat raw RMS/spectral heuristics as phoneme recognition) and documented missing multilingual (`ar`, `en`, `ja`) editable viseme infrastructure.
- Documented why changing Chromium flags alone does not guarantee RTX 3050 GPU acceleration (`UNMASKED_RENDERER_WEBGL` verification required).
- Updated dependency diagnosis to reflect **early Character Vault + Artwork Prep prerequisites** prior to skeletal rigging (`M9.2` before `M9.4`).

---

## 1. Executive Audit Verdict

`AnimeCinematicStudio` provides a verified, deterministic **scene compositing, EDL montage, 48 kHz audio lock, QC, and FFmpeg MP4 export engine** built across Milestones 1–8. However, it currently lacks **real anime character production capabilities**: characters render as static raster `<img>` planes whose outer bounding boxes transform in 2.5D, semantic animation fields (`expression`, `pose`, `spriteFrame`) are **evaluated in `Compositor2D` but unwired in renderers**, and **frame-by-frame X-sheets, skeletal rigging, mesh deformation, editable multilingual lip-sync, multi-character interactions, integrated artwork preparation, and verified GPU hardware paths do not yet exist**.

All Milestones 1–8 subsystems remain valid and must be preserved cleanly.

---

## 2. Codebase Verification Across the 11 Audit Domains

### 2.1 Existing Rendering & Scene Architecture
- **Scene Lifecycle & Isolation (`engine/core/scene-manager.js`):**
  - `registerScene()`, `loadScene()`, and `addShotToScene()` enforce strict ID regex validation (`^SC[0-9]{3,}$`, `^SH[0-9]{3,}$`), traversal confinement (`resolveSceneDir()`), leakage scanning (`scanValueForLeakage()`), and `deepFreeze()`.
- **Deterministic Browser Frame Capture (`engine/renderer/deterministic-renderer.js`):**
  - `DeterministicRenderer` runs a local HTTP harness serving `/engine/browser.js` and `three@0.188.0`, seeks exact timestamp `t = frameIndex / fps`, awaits two `requestAnimationFrame` ticks, checks `stage.getStageAudit()`, and captures frames with `this._page.screenshot({ type: 'png' })`.
  - **Key Finding (CPU SwiftShader Default vs Unverified Hardware GPU):** `DeterministicRenderer.initialize()` (lines 204–212) hardcodes `--use-gl=angle --use-angle=swiftshader --enable-webgl --ignore-gpu-blocklist`. During `"THE LAST LIGHT"`, CPU SwiftShader took `2,550.78 ms/frame` (`0.39 FPS`) while the RTX 3050 remained idle (`8 MiB / 4096 MiB` VRAM). Note also that Playwright/Chromium on Linux can silently fall back to SwiftShader/llvmpipe even if ANGLE/Vulkan flags are passed unless verified via WebGL renderer inspection.
- **Hybrid Stage (`engine/composition/browser-stage.js` & `scene-composer.js`):**
  - `SceneComposition` executes the 8-stage `COMPOSITING_STAGES` pipeline.
  - `mountHybridStage()` mounts visual layers inside `.acs-25d-layers` (`<div><img></div>` nodes using CSS `transform`, `filter`, `mixBlendMode`, `clipPath`) beneath a single `<canvas class="acs-webgl-fx">` (`zIndex: 1000`).

### 2.2 Existing SVG & Three.js Capabilities
- **SVG (`engine/assets/media-inspector.js`, `browser-stage.js`):**
  - `parseSvg()` sanitizes SVGs (`<script>`, `<foreignObject>`, `on*`, `javascript:`, external URLs) and extracts dimensions.
  - **Gap:** `hydratePlaneMedia()` mounts `.svg` files solely as static `<img>` elements. Inline `<svg>` DOM composition (`composition.svg` in `ARCHITECTURE.md`), `<g>` bone trees, `<use>` cel symbol swapping, and path morphing do not exist. (`gsap` exists only in sibling repo `../html-anime/node_modules/gsap`, outside `AnimeCinematicStudio`).
- **Three.js (`engine/webgl/webgl-manager.js`, `three@0.188.0`):**
  - `WebGLManager` enforces `MAX_ACTIVE_WEBGL_CONTEXTS = 1`, manages disposal via `GpuResourcePool`, handles context loss/restoration, and implements atmospheric quad shaders, 180-point `THREE.Points` (`THREE.AdditiveBlending`), and 2-FBO post-processing (`_rtScene`, `_rtBloom`).
  - **Critical Split:** Because 2.5D character and environment plates render in DOM `<div><img></div>` nodes outside Three.js, WebGL bloom and heat shaders operate **only on WebGL particles/atmosphere**, not on character silhouettes or painted highlights.

### 2.3 Artwork Generation vs Artwork Preparation (`engine/assets/`, `the_last_light/scripts/`)
- **Current Workflow (`projects/the_last_light/scripts/`):**
  - **Artwork Generation** (creating raw assets via external image-gen subagents) and **Artwork Preparation** (converting raw plates into clean studio assets) were performed ad-hoc outside the engine via custom Python scripts ([matte_assets.py](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scripts/matte_assets.py) for green chromakey + spill suppression + Lanczos upscaling, and manual `split_x` scarf slicing).
  - **Gaps:** No engine-integrated preparation pipeline; no automated turnaround sheet validation; no trim-box & anatomical pivot extraction; no cross-project Character Vault (`AssetRegistry.resolveProjectFile()` confines assets strictly inside a single `projectRoot`).

### 2.4 Existing Animation & Timeline Systems *(M9.1 Update)*
- **Implemented (`engine/timeline/timeline.js`, `engine/render2d/compositor-2d.js`):**
  - `frameToTime()`, `timeToFrame()`, `quantizeFrameCadence()` (`1s/2s/3s`), `evaluateFrameTime()`, `solveCubicBezierY()`, `stepped`/`hold` easings, `deterministicRandom()`, and `createKeyframesTrack(..., { allowEmpty, exposureCadence, fps })`.
- **M9.1 Resolution of Former Dead Hooks:**
  - `Compositor2D.evaluateLayers()`, `renderToCanvas2D()`, `SceneComposition`, and `mountHybridStage()` (`browser-stage.js`) now actively resolve and propagate `expression`, `pose`, `spriteFrame`, and cropped `atlasRect` across both Canvas2D (`ctx.drawImage` 9-arg crop) and Chromium DOM (`.acs-atlas-viewport` + `dataset.*` + `getStageAudit()`).
  - Still remaining for `M9.3`–`M9.4`: X-sheet exposure scheduler (`1s`/`2s`/`3s` mixed action/rig switching), skeletal FK/IK hierarchy, and mesh skinning.

### 2.5 Missing Frame-by-Frame Animation Capabilities
- Zero X-sheet representation (`drawingId`, `holdFrames`, `cadence: 1|2|3`, key pose vs breakdown vs in-between, smear flag, hitstop holds).
- Zero sprite-atlas UV cropping (`cols/rows/frames[]`) in `Compositor2D` or `browser-stage.js`.
- Zero bounded `LRU` image-sequence caching in `AssetReadinessManager` (loading long hand-drawn PNG sequences would saturate RAM/VRAM).

### 2.6 Missing 2D Skeletal Rigging Capabilities
- Zero parent-child bone hierarchy, FK matrix solver, 2-bone analytical IK + ground locking, dynamic slot `zOrder` swaps, weighted 2D mesh/lattice bending (leading to stiff cutout "paper-doll" breaks if attempted with raw boxes), and zero deterministic secondary physics chains.

### 2.7 Missing Facial Animation & Emotional Acting
- Expressions exist only as descriptive text strings in `visual_bible.json` and `shot.character_positioning`.
- Missing: decoupled `eyes` (sclera clip mask, tracked iris/pupil, catchlights, asymmetric blink lids), `brows` arch/angle, emotion blend presets, anime FX overlays, and deterministic blink/micro-saccade scheduling.

### 2.8 Missing Dialogue & Phoneme-Based Lip Synchronization
- `AudioTimelineEngine` (`engine/audio/audio-engine.js`) and `SynchronizedTimeline` (`engine/editing/av-sync.js`) provide rock-solid 48 kHz WAV validation (`inspectWavStream`) and exact `2,000 samples/frame` synchronization.
- **Gaps:**
  - `script.schema.json` has no `dialogue[]` line entities.
  - Zero **editable viseme timeline** (`visemeTrack`) supporting imported forced-alignment results (Rhubarb, WhisperX, MFA) and manual frame-by-frame correction.
  - Zero multilingual (`ar`, `en`, `ja`) phoneme-to-viseme mapping dictionaries.
  - Zero dialogue-aware music ducking or subtitle (`SRT`/`ASS`) track output.

### 2.9 Missing Character Interaction Systems
- `shot.character_positioning` treats characters as isolated layer dicts.
- Missing: metric `baseHeightCm` normalization, shared `groundPlaneY` floor lock, automatic eye-line `lookAt` targeting, multi-character slot z-interleaving (hugging, handshakes, clashes), dual-character IK socket attachment, and action hitstop triggers.

### 2.10 Complete Episode Production Architecture
- Currently capped cleanly at single-EDL sequence rendering (`ProductionExporter.exportSequence()`).
- Missing: `Episode -> Act -> Scene -> Shot` batch orchestration, content-hashed dirty-shot skipping, cross-episode Character Vault references, streaming per-scene cleanup to fit 22-minute productions inside the host's `~30 GB` NVMe space, and verified hardware GPU Chromium acceleration.

---

## 3. Audit Matrix & Dependency Readiness

| Domain | Status | Preserved Foundation | Required New Modules |
|---|---|---|---|
| Core Schemas / Scenes / Timeline | Verified (M2–M3.5) | `schemas.js`, `scene-manager.js`, `timeline.js` | Additive `rig`, `xsheet`, `dialogue`, `episode`, `vaultRoot` |
| Asset Registry & Inspection | Verified (M3–M3.5) | `asset-registry.js`, `media-inspector.js` | Vault lookup + `prep-pipeline.js` (`M9.2` prerequisite) |
| 2D / 2.5D Compositing | Verified (M4–M8) | `Compositor2D`, `MultiPlane25D`, `browser-stage.js` | Wire dead hooks; add cel, inline SVG & skinned canvas planes |
| WebGL / GPU Rendering | Verified (M4–M8) | `WebGLManager`, `DeterministicRenderer` | Verified hardware backend probe + telemetry + silhouette pass (`M9.6`) |
| Frame-by-Frame Cel Engine | Missing | None (uses `AssetReadinessManager`) | `engine/animation/cel-sheet.js` (`M9.3`) |
| 2D Skeletal & Deformable Rig | Missing | None (uses `timeline.js`) | `engine/rigging/skeleton-2d.js`, `svg-rig.js`, `mesh-deformer.js` (`M9.4`) |
| Facial Acting & Lip-Sync | Missing | `AudioTimelineEngine`, `SynchronizedTimeline` | `engine/facial/facial-rig.js`, `engine/audio/lipsync-engine.js` (`M9.5`) |
| Character Interaction | Missing | `MultiPlane25D` | `engine/interaction/interaction-solver.js` (`M9.6`) |
| Episode Orchestration | Missing | `EdlTimeline`, `ProductionExporter` | `engine/episode/episode-runner.js` (`M9.7`) |
