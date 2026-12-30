# MILESTONE_4_REPORT.md — Hybrid Cinematic Scene Engine (2D + 2.5D + WebGL)

**Status:** Implemented & Verified (`2026-12-30`)  
**Workspace:** `/home/kali/Desktop/DIscover Room/AnimeCinematicStudio`  
**Installed Dependencies:** `three@0.188.0` ONLY (exact pin in `package.json`, `22M` `node_modules/`, `0` Chromium re-downloads, `0` Python changes, external repos untouched).

---

## Architecture & Module Breakdown

1. **Camera Controller ([engine/camera/camera-controller.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/camera/camera-controller.js)):**
   - Keyframe interpolation across `panX`, `panY`, `yawDeg`, `pitchDeg`, `rollDeg`, `zoom`, `dollyZ`, `focalLength`, `focusDistance`, `aperture`, and `fovDeg`.
   - Deterministic `camera_shake` impulses (SplitMix32 seeded per-frame decay) + procedural handheld sway, plus optical Circle-of-Confusion blur (`computeDepthOfFieldBlur()`).
2. **2D Compositor ([engine/render2d/compositor-2d.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/render2d/compositor-2d.js)):**
   - Z-ordered composition supporting painted anime `background_plate`s, `character_art` (expressions, poses, spriteFrame, flipX), `foreground_element`s, `prop`s, `overlay`s, `clip_rect`/`clip_circle` masks, CSS & Canvas2D blend modes (`normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `add`), and Canvas2D painting.
3. **2.5D Multi-Plane Engine ([engine/render25d/multiplane-25d.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/render25d/multiplane-25d.js)):**
   - True optical camera-space distance (`planeDistance = (refZ - camState.dollyZ) - layer.depthZ`) computing perspective scaling, depth-proportional parallax (`yaw`/`pitch`/`pan`), near-plane culling (`<= nearClip`), back-to-front depth sort, and per-plane DOF blur.
4. **Modular Effects Engine ([engine/effects/effects-engine.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/effects/effects-engine.js)):**
   - All 10 deterministic effect modules: `atmospheric_fog`, `rain`, `floating_dust`, `wind_particles`, `light_rays`, `bloom_prep`, `depth_blur_prep`, `camera_shake`, `heat_distortion_prep`, and `color_grading` — exposing GPU shader uniforms, CSS filters, and Canvas2D fallback rendering.
5. **Three.js WebGL Lifecycle Manager ([engine/webgl/webgl-manager.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/webgl/webgl-manager.js)):**
   - Implements required lifecycle: `initialize()`, `configure(config)`, `seek(time)`, `render()`, `resize(width, height)`, `dispose()`.
   - `GpuResourcePool` deduplicates GPU textures by key and tracks/disposes all geometries, materials, textures, and `WebGLRenderTarget`s.
   - Enforces `MAX_ACTIVE_WEBGL_CONTEXTS = 1` (protecting RTX 3050 `4 GB` VRAM) with explicit graceful Canvas2D fallback when WebGL is disabled or context limit fallback is opted in.
6. **Hybrid Composition & Browser Stage ([scene-composer.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/composition/scene-composer.js), [browser-stage.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/composition/browser-stage.js), [engine/browser.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/browser.js), [engine/core/freeze.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/core/freeze.js)):**
   - Integrates timeline, camera, 2D layers, 2.5D projection, WebGL shaders/particles, canonical asset bindings, and active audio cues deterministically at any frame `t = frameIndex / 24`.
   - Split browser-safe `engine/browser.js` + `engine/core/freeze.js` so headless Chromium loads ES modules without importing Node built-ins (`node:fs`).

---

## Known Limitations (Honest Scope Notes)
1. **Image Plate Loading inside Minimal Stage Harness:** `Compositor2D.renderToCanvas2D()` accepts pre-decoded `Image` handles (`imageMap`), while `mountHybridStage()` currently manages DOM layer transforms (`div`/`cssTransform`) + the live Three.js WebGL atmospheric canvas overlay (`<img>` asset hydration and frame PNG streaming belong to Milestone 5's async resource barrier & renderer).
2. **Bloom / Depth Blur / Heat Distortion:** Shader uniforms and `WebGLRenderTarget` (`1/2`-res pass prep) are initialized cleanly in `WebGLManager`; multi-pass FBO EffectComposer ping-pong chains for final 4K post-processing are prepared at the uniform/RT layer and scheduled for Milestone 5–7 compositing tuning.
3. **Host SwiftShader vs Hardware Vulkan in Headless Chromium:** Verified real `Three.js WebGLRenderer` execution under headless Chromium using ANGLE/SwiftShader (`--use-gl=angle --use-angle=swiftshader`); hardware Vulkan/EGL headless throughput will be benchmarked under Milestone 5.
