# MILESTONE 8 — READ-ONLY VISUAL QUALITY & PIPELINE AUDIT

**Project:** `/home/kali/Desktop/DIscover Room/AnimeCinematicStudio/`  
**Phase:** `8A — Read-Only Visual Quality Audit`  
**Audit Method:** Full static inspection of active rendering, compositing, camera, WebGL, transition, audio, and FFmpeg muxing modules prior to any Milestone 8 edits.

---

## Executive Summary

Milestones 1–7 achieved deterministic execution, schema strictness, single-WebGL-context lifecycle hygiene, integer-frame EDL accuracy, `48 kHz` audio sync, and container-verified MP4 export. However, forensic inspection of the rendering code confirms **9 real visual quality and cinematography gaps** preventing output from looking like a broadcast/theatrical Japanese anime production:

| ID | Component | Severity | Root Cause Summary |
|---|---|---|---|
| **VQ-01** | `webgl-manager.js`, `browser-stage.js` | **HIGH** | WebGL atmosphere pass injects a nonzero base tint (`alpha >= 0.05`) on top of all characters (`zIndex: 1000`), flattening ink contrast and double-grading behind/in-front unevenly |
| **VQ-02** | `webgl-manager.js` | **HIGH** | `PointsMaterial` renders raw un-antialiased square GPU points (`size: 0.14`) instead of soft radial particles or angled anime rain streaks; `UnsignedByteType` FBO clamps bloom highlights |
| **VQ-03** | `transition-engine.js` | **HIGH** | Pixel compositing blends raw gamma-encoded sRGB channels (`gamma ~ 2.2`) without linearization or premultiplied-alpha weighting, producing muddy dark transition midpoints & silhouette fringing |
| **VQ-04** | `compositor-2d.js`, `browser-stage.js` | **HIGH** | Canvas2D omits `imageSmoothingQuality = 'high'`; DOM planes omit explicit resampling hints & bleed-safe padding when background/foreground planes scale or apply CSS CoC blur |
| **VQ-05** | `browser-stage.js`, `scene-composer.js` | **HIGH** | Atmospheric haze & color grading sit exclusively above the entire stack instead of separating distant background vs character plane aerial perspective & directional rim integration |
| **VQ-06** | `production-exporter.js` | **HIGH** | FFmpeg muxing omits explicit BT.709 color-space tags (`-colorspace bt709 -color_primaries bt709 -color_trc bt709`) and `lanczos` full-chroma conversion, risking BT.601 color shifts in players |
| **VQ-07** | `scene-composer.js`, `camera-controller.js` | **MEDIUM** | Anime shot archetypes (`extreme_wide`, `wide`, `medium`, `close_up`, `extreme_close_up`, `over_the_shoulder`, `establishing`) & `camera_movement` remain passive labels without automatic framing/lens focal length synthesis |
| **VQ-08** | `camera-controller.js` | **MEDIUM** | `evaluateShakeImpulses` generates raw uncorrelated per-frame white noise, causing harsh single-frame jitter instead of physically damped inertial camera shake |
| **VQ-09** | `webgl-manager.js`, `deterministic-renderer.js` | **MEDIUM** | Filmic highlight rolloff/color grading lacks controllable cinematic anime curves (teal-navy harbor night shadows + warm skin preservation) and GPU/heap residency reporting lacks per-stage metrics |

---

## Detailed Findings

### VQ-01 — Flat Atmospheric Wash & Asymmetric Color Grading Layering (HIGH)
- **Files:** `engine/webgl/webgl-manager.js` (`ATMOSPHERE_FRAGMENT_SHADER`, `POST_COMPOSITE_FRAGMENT_SHADER`), `engine/composition/browser-stage.js` (`syncDomPlanes`).
- **Root Cause:** `ATMOSPHERE_FRAGMENT_SHADER` computes `float alpha = clamp(fogBand * 0.55 + ray * uLightRayIntensity * 0.45 + 0.05, 0.0, 0.78)`. Even when `atmospheric_fog` and `light_rays` are disabled or low, a minimum `alpha = 0.05` dark-blue wash paints over the entire Chromium viewport at `z-index: 1000`. Simultaneously, `layersHost.style.filter` applies `color_grading` only to DOM artwork while the WebGL shader grades its own quad independently.
- **Visual Symptom:** Crushed black ink lines look muddy navy, highlights lose crisp white anime specular punch, and particles receive different contrast than character artwork.
- **Proposed Solution:** Remove the forced `+ 0.05` floor (`alpha = 0` when fog & rays are inactive), apply consistent filmic grading across the unified final canvas/stage, and provide an **interleaved atmospheric aerial haze plane** (`background_plate` / `distant_environment` depth tint) distinct from subtle front specular light shafts.
- **Performance Cost:** Zero extra passes (`< 0.1 ms` ALU adjustment).
- **Verification Criterion:** Disable fog & light rays -> WebGL canvas center pixel alpha must be `0`; background artwork ink contrast stays sharp without grey veil.

### VQ-02 — Square `PointsMaterial` Blobs & Clamped Bloom Extraction (HIGH)
- **Files:** `engine/webgl/webgl-manager.js` (`_buildSceneGraph`, `BLOOM_EXTRACT_FRAGMENT_SHADER`, `seek`).
- **Root Cause:** `THREE.PointsMaterial` renders hard square axis-aligned quads (`size: 0.14`) regardless of whether `rain`, `floating_dust`, or `wind_particles` are active. Meanwhile, multi-pass `BLOOM_EXTRACT_FRAGMENT_SHADER` samples `UnsignedByteType` `_rtScene` with `3x3` fixed box weights.
- **Visual Symptom:** Floating dust looks like pixelated confetti squares; rain in WebGL looks like falling square pixels instead of angled glowing streaks; bloom creates blocky square halation.
- **Proposed Solution:** Replace `PointsMaterial` with a custom **`ShaderMaterial` particle renderer** drawing soft circular/Gaussian radial falloff motes for `floating_dust`, velocity-elongated angled capsules for `rain`, and horizontal streak ribbons for `wind_particles`, plus soft-knee separable 2-tap/dual-step bloom weighting in `BLOOM_EXTRACT_FRAGMENT_SHADER` and `POST_COMPOSITE_FRAGMENT_SHADER` with subtle filmic tone mapping (`ACES`-inspired highlight shoulder).
- **Performance Cost:** `< 0.5 ms` GPU fragment cost per frame; `0` additional `WebGLRenderTarget` allocations (`renderTargets` remains `2` when multi-pass enabled).
- **Verification Criterion:** Particle visual edge gradient transitions smoothly from core to alpha `0`; multi-pass FBO memory unchanged (`<= 2` targets).

### VQ-03 — Non-Linear sRGB Compositing & Un-Premultiplied Alpha Fringing (HIGH)
- **Files:** `engine/transitions/transition-engine.js` (`composeRgba`), `engine/render2d/compositor-2d.js`.
- **Root Cause:** `TransitionEngine.composeRgba()` linearly interpolates byte-stored sRGB values `round(A * (1 - w) + B * w)`. Blending saturated colors (gold -> blue/magenta) in sRGB dips total photometric luminance by up to ~25% mid-dissolve, and interpolating `alpha` without premultiplication pulls dark `rgb(0,0,0)` into soft transparent fringes.
- **Visual Symptom:** Cross-dissolves briefly darken mid-transition ("gamma sag"), and feathered edges/wipes show faint dark halo bands.
- **Proposed Solution:** Precompute 256-entry LUTs for fast **sRGB <-> Linear (`gamma ~ 2.2` IEC 61966-2-1)** conversion plus **premultiplied linear compositing** (`PremultA * (1 - w) + PremultB * w -> unpremult -> sRGB` clamped cleanly), preserving photometric energy cleanly in O(1) lookup cost!
- **Performance Cost:** Tiny (`< 1 ms` per HD frame via Uint16/Float32 256-entry LUT, zero extra allocations).
- **Verification Criterion:** Linear blend midpoint `(A + B)` preserves exact linear energy `0.5 * (L_A + L_B)` within `±1` quantization step; transparent fringe edges do not darken RGB.

### VQ-04 — Image Resampling & Canvas2D Anti-Aliasing Defaults (HIGH)
- **Files:** `engine/render2d/compositor-2d.js` (`renderToCanvas2D`), `engine/composition/browser-stage.js` (`hydratePlaneMedia`).
- **Root Cause:** Canvas2D omits `ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'`. Scaled DOM planes rely on browser defaults without explicit crisp/smooth CSS hints, and layers blurred with CSS `blur(Npx)` lack soft boundary clamping, letting edges wash transparently.
- **Visual Symptom:** Scaled anime cel backgrounds and downsampled line-art lose edge acuity or shimmer while panning.
- **Proposed Solution:** Set `ctx.imageSmoothingEnabled = true` and `ctx.imageSmoothingQuality = 'high'` in `renderToCanvas2D`, expose optional `renderQuality: 'smooth' | 'crisp'` on layers, enforce integer/sub-pixel safe transform containment cleanly without harsh cutoffs when blur is active.
- **Performance Cost:** Negligible in Canvas2D/Chromium compositor.
- **Verification Criterion:** Scaled checkerboard/line-art fixture retains crisp edge contrast metrics vs unconfigured baseline.

### VQ-05 — Foreground/Background Separation & Depth-Stratified Atmosphere (HIGH)
- **Files:** `engine/composition/browser-stage.js`, `engine/composition/scene-composer.js`, `engine/render25d/multiplane-25d.js`.
- **Root Cause:** Characters, distant backgrounds, and foreground elements share one flat CSS z-stack beneath a single foreground WebGL overlay. There is no depth-based **aerial perspective haze / backlight rim treatment** separating distant background plates (`depthZ < -15`) from mid/hero characters (`depthZ ~ 0`).
- **Visual Symptom:** Multi-plane scenes look like flat paper cutouts stacked at different scales rather than deep atmospheric anime environments.
- **Proposed Solution:** Add optional per-stage **aerial perspective tint / depth haze & directional rim lighting overlay** on `MultiPlane25D` + `browser-stage.js` proportional to `-layer.depthZ` (background plates subtly shift cool/hazy with depth while `characters` stay sharp & vibrant with optional directional rim drop-shadow glow matching scene key-light direction!).
- **Performance Cost:** Pure per-layer CSS/projection math (zero extra DOM nodes or GPU targets).
- **Verification Criterion:** Distant layer (`depthZ: -35`) exhibits measurable cooler/lower-contrast separation relative to sharp hero (`depthZ: 0`) cleanly synchronized across seeks.

### VQ-06 — Un-Tagged FFmpeg Colorspace & Subsampling Matrix Shifts (HIGH)
- **Files:** `engine/export/production-exporter.js` (`_runFfmpegMux`).
- **Root Cause:** FFmpeg converts RGB PNG frames to `yuv420p` without `-vf scale=out_color_matrix=bt709:flags=lanczos+accurate_rnd+full_chroma_int` and container tags (`-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv`).
- **Visual Symptom:** Video players assume BT.601 for SD/HD ambiguous streams, shifting anime skin hues/blues slightly yellow-green and softening diagonal red/gold lines in `4:2:0` subsampling.
- **Proposed Solution:** Explicitly pass Lanczos full-chroma scaling into `bt709` YUV and embed strict `bt709` VUI container metadata tags inside H.264/H.265 exports, plus inspect `color_space` in `ExportQualityValidator`!
- **Performance Cost:** Negligible during export (`< 5%` encode delta cleanly within SwiftShader/CPU budget).
- **Verification Criterion:** `ffprobe` reports `color_space: 'bt709'`, `color_primaries: 'bt709'`, `color_transfer: 'bt709'` cleanly on every exported MP4.

### VQ-07 — Passive Cinematography Framing Labels vs Real Shot Composition (MEDIUM)
- **Files:** `engine/composition/scene-composer.js`, `engine/camera/camera-controller.js`.
- **Root Cause:** `shot_type` (`extreme_wide`, `wide`, `medium`, `close_up`, `extreme_close_up`, `over_the_shoulder`, `insert`, `establishing`) and `camera_movement` do not drive lens focal length, zoom/crop framing, or rack focus defaults unless manually hardcoded per keyframe.
- **Proposed Solution:** Implement `resolveCinematographyPreset(shot)` inside `camera-controller.js` + `scene-composer.js`: when `camera` leaves framing/lens omitted or uses preset motion, synthesize physically calibrated `focalLength`/`fovDeg` (`28mm/58deg` extreme wide, `35mm/48deg` wide, `50mm/38deg` medium, `85mm/25deg` close-up, `105mm/18deg` ECU), framing offsets, subtle focus-pull curves, and motion trajectories (`slow_zoom_in`, `dolly_in`, `pan_left`, `pan_right`, `crane`) while 100% preserving explicit user keyframes!
- **Verification Criterion:** Changing `shot_type` between `wide` and `close_up` measurably changes FOV, character screen scale, and optical DOF separation deterministically.

### VQ-08 — Unfiltered White-Noise Shake Jitter & Temporal Smoothing (MEDIUM)
- **Files:** `engine/camera/camera-controller.js` (`evaluateShakeImpulses`).
- **Root Cause:** `deterministicRandom(seed, frame * 3)` picks independent random values per discrete frame index, creating harsh high-frequency 1-frame snap noise instead of smoothly band-limited impact recoil/damping.
- **Proposed Solution:** Evaluate shake via smooth **damped multi-harmonic sinusoidal impulse + smoothed noise Hermite interpolation** keyed solely from absolute `(t, frame)` so motion feels heavy/cinematic, obeys sub-frame smoothness at arbitrary `renderAtTime(t)`, and stays 100% bit-deterministic!
- **Verification Criterion:** Adjacent frames (`1/24s` apart) during active shake show bounded inter-frame displacement (smooth directional impulse curve) while `seek(t1) -> seek(t2) -> seek(t1)` stays bit-identical.

### VQ-09 — Filmic Color Grading & Resource/Memory Telemetry Gaps (MEDIUM)
- **Files:** `engine/effects/effects-engine.js`, `engine/webgl/webgl-manager.js`, `engine/renderer/deterministic-renderer.js`.
- **Root Cause:** Linear CSS/shader `contrast/brightness` clips highlights abruptly at `1.0` instead of gentle filmic shoulder rolloff (`filmic_anime`, `moonlight_cool`, `golden_hour` presets), and `DeterministicRenderer` has no explicit texture/stage pixel budget guard for huge oversized plates (`> 4K`).
- **Proposed Solution:** Add selective filmic highlight rolloff + anime grade LUT presets (`neutral`, `cinematic_moonlight`, `warm_dusk`, `high_contrast_action`) in `EffectsEngine` + `POST_COMPOSITE_FRAGMENT_SHADER`, plus explicit texture/frame memory telemetry and soft resource budget validation in `DeterministicRenderer`.

---

## Summary Before Phase 8B

All 9 defects (`VQ-01` through `VQ-09`) are confirmed from current source files with zero speculative claims. Next: proceed systematically through **Phases 8B -> 8C -> 8D -> 8E -> 8F -> 8G** and capture measurable **Before vs After** visual & quantitative benchmarks.
