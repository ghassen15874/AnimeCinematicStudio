# RISK_ASSESSMENT.md — Engineering & Artistic Risks and Mitigations

## 1. Artistic Feasibility Reality Check (Critical)

| Risk Area | Root Cause | Mitigation Strategy |
|---|---|---|
| **1. SVG/Procedural Art Looking "Vector/Toy-Like" vs Authentic Anime** | Pure procedural polygons/Canvas shapes cannot match painted Makoto Shinkai skies or studio cel key-art lineweight variance on their own. | Hybridize: use high-resolution (`>= 4K`) layered **raster painted backgrounds + character art sheets (transparent PNG/WebP)** alongside vector SVG inked masks, custom shader rim-lighting, grain/halftone textures, and multi-plane 2.5D motion. Enforce an **Asset Approval Gate** — placeholder silhouettes are rejected before final 4K render. |
| **2. Character Consistency Across Angles & Cuts** | Re-drawing characters differently per scene breaks viewer immersion immediately. | Enforce a canonical **`visual_bible.json` + Character Asset Sheets** (locked palette hexes, eye/hair proportions, front/3Q/side turnarounds, expression atlas) linked by ID in `asset_manifest.json` and reused across scenes. |
| **3. Static Image Pan/Zoom Syndrome** | Simply translating/scaling a flat background + static character PNG does not constitute real anime direction. | Require multi-layer depth planes (`LAYER 00`..`08`), independent body/hair/cloth rig motion + expression swapping (`animation.js`), atmospheric wind/particles, and parallax camera transforms per shot. |

---

## 2. Technical & Hardware Risks

| Risk ID | Risk Description | Likelihood / Impact | Concrete Mitigation |
|---|---|---|---|
| **R-01** | **Disk Exhaustion During 4K Rendering (`35 GB` free on `/`)** | **High / Critical** | Stream shots directly or purge verified per-shot temporary PNG frames immediately after encoding + `ffprobe` validation; store draft contact sheets as JPEGs; forbid local multi-GB ML model weights without freeing disk first. |
| **R-02** | **Headless Chromium GPU/WebGL Fallbacks & Slow 4K Capture** | **Medium / High** | Benchmark GPU WebGL vs SwiftShader cleanly in Milestone 5; separate heavy Three.js shaders so resolution scales sensibly; enforce sequential shot rendering (`concurrency = 1`) and `page.close()` between scenes. |
| **R-03** | **RTX 3050 Mobile `4 GB` VRAM Out-of-Memory** | **Medium / High** | Never keep multiple scenes or idle WebGL contexts alive; enforce texture budget (`<= 512 MB` per shot), dispose Three.js geometries/FBOs explicitly on cleanup, and use mipmapped `.webp`/`.png` tiles. |
| **R-04** | **Non-Deterministic Particle / GSAP Playback Drift** | **Medium / High** | Replace all `Date.now()`, `performance.now()`, `Math.random()`, and `requestAnimationFrame(dt)` accumulators with pure functions of `t` (`t = frame / 24`) + Mulberry32/sin deterministic hashes + GSAP `pause()` / `.seek(t, false)`. |
| **R-05** | **FFmpeg Static Binary Lacks NVENC (`libx264`/`libx265` CPU only)** | **Low / Medium** | Budget CPU encoding time cleanly (`-preset medium` for previews, `-preset slow` for 4K masters); avoid unnecessary re-encodes by cutting lossless/intra shot intermediates identically (`yuv420p`, `24fps`, `3840x2160`). |
| **R-06** | **UI Scope Bloat ("Decorative Buttons" Trap)** | **Medium / Medium** | Build the dark Studio UI (`studio/`) strictly around thin REST/SSE endpoints backed by real CLI/engine modules so every button runs verified disk operations (asset import/validate, storyboard edit, preview frame, render queue, QC inspect). |
| **R-07** | **Audio-Visual Desync Across Multi-Shot Montage Transitions** | **Medium / High** | Reconcile exact EDL transition overlaps (`xfade` shrinks total video by transition durations unless accounted for!) mathematically in `montage/timeline/` BEFORE generating audio tracks so video frames and PCM sample count match down to `<= 1` frame. |
