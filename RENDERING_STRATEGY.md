# RENDERING_STRATEGY.md — Deterministic 4K Hybrid Rendering & Resource Pipeline

## 1. Core Rendering Architecture (3840 × 2160 @ 24 FPS)

Every frame index $n \in \{0, 1, \dots, N - 1\}$ maps deterministically to:
$$t_n = \frac{n}{24.0}$$

Instead of real-time screen recording (`MediaRecorder` / `requestAnimationFrame` drift), `AnimeCinematicStudio/renderer/` drives a locked Chromium (`150.0.7871.181`) Playwright instance frame-by-frame:

1. Launch single memory-bounded Chromium process per **Scene** (or heavy **Shot**) with `--device-scale-factor=1` and explicit viewport `3840x2160` (or `1280x720` / `1920x1080` in Draft Preview mode).
2. Configure WebGL context responsibly on the hybrid Intel/NVIDIA host:
   - Prefer ANGLE/EGL or Vulkan hardware WebGL when `--use-gl=angle` initializes cleanly; automatically fall back and record backend (`WebGL GPU` vs `SwiftShader`) in the QC render log.
3. For each shot/frame $n$:
   - Check ledger `renders/SCnnn/checkpoints.json`: if frame/chunk already marked `verified: true` with valid file size & non-corrupt header, **skip** (supports instant resume after crash/interruption!).
   - Call `await page.evaluate(t => window.__studioSeek(t), t_n)`:
     - Evaluates timeline state (`GSAP tl.seek(t, false)`),
     - Updates 2.5D multi-plane CSS/SVG camera transforms,
     - Steps Three.js WebGL shader uniforms cleanly as `f(t)` (zero cumulative delta integration!),
     - Resolves Promise **after** `document.fonts.ready`, image decodes, and 2 `requestAnimationFrame` paint ticks.
   - Capture compositor buffer (`page.screenshot()` PNG or direct stdin stream pipe).

---

## 2. Managing the 35 GB Disk & 15 GB RAM / 4 GB VRAM Budget

Because the root NVMe volume currently has **`35 GB` free**, storing raw uncompressed 4K frames for long films (`~4–8 MB/frame` × `24 fps` = `100–190 MB/s` = `~1.5 GB` per 10 seconds) would exhaust disk rapidly across multi-scene productions.

### Two-Tier Capture Strategy
- **Default Production Mode (Streamed Shot Encoding + Sliding Checkpoint):**
  - Chromium pipes rendered 4K frames directly into per-shot **lossless / visually-lossless intermediate `ffmpeg` clips** (`yuv420p` / `yuv444p` `crf 12` H.264 intra or ProRes-lite segment per shot, `~40–80 MB` per 10s shot instead of `2 GB` loose PNGs!), OR captures PNGs strictly for **1 active shot at a time**, encodes + verifies the shot clip, extracts contact sheet thumbnails, and garbage-collects raw PNGs upon shot verification.
  - **Pause/Resume Granularity:** Checkpoints operate at **frame granularity inside the active shot** and **shot granularity across scenes**. If interrupted mid-shot, already-captured PNGs remain until that shot finishes and verifies.
- **Draft Preview Mode (`1280×720` or `1920×1080`):**
  - Fast artistic review of camera choreography, blocking, pacing, and transitions before paying 4K rasterization cost.
- **Memory & VRAM Ceiling Guardrails:**
  - Maximum `1` active 4K WebGL/DOM page open per worker (`concurrency = 1` at 4K; `<= 2` at 720p preview).
  - Explicit disposal (`renderer.dispose()`, texture eviction, `page.close()`, fresh context per scene) prevents Chromium RSS growth past `~2.5 GB` RAM or RTX 3050 `4 GB` VRAM exhaustion.

---

## 3. Hybrid Layer & Post-Processing Separation

- **HTML + SVG Layers:** Crisp cel-shaded characters, vector props, anime HUD/typography, dynamic clipping masks, inked outlines (rendered at native `3840x2160` vector crispness with zero upscaling pixelation).
- **High-Res Painted Raster Plates (`PNG/WebP` with Alpha):** Imported or AI-generated `>= 3840x2160` background paintings & hero character key-layers with asset validator enforcing minimum resolution thresholds (`ratio >= 0.75` after camera zoom; flags low-res upscale violations).
- **WebGL / Three.js Selective Passes:** Particle systems (`snow`, `rain`, `sparks`, `petals`), 2.5D depth fog cards, god-rays, heat/wind distortion shaders — capped at `1/2` internal shader buffer (`1920x1080` upscaled smoothly or full `3840x2160` on lighter shaders) to respect the 4 GB VRAM budget while keeping vector foreground characters razor-sharp!

---

## 4. FFmpeg Montage, Audio Sync & Encoding Verification

- **Software Encoding (Verified Present):** `libx264` (`-pix_fmt yuv420p -preset slow -crf 16`) and `libx265` (`-pix_fmt yuv420p10le -crf 18 -tag:v hvc1`) with `-movflags +faststart`.
- **Audio Lock Rule:** Audio mixer outputs exact `duration = timelineDuration` `48000 Hz` 24-bit/16-bit stereo PCM WAV; final mux uses explicit `-t <duration>` / `-shortest` verification so AAC priming samples (`1024`-sample frame quantization) never skew total A/V sync by more than `< 20 ms`.
- **Post-Encode QC:** Every assembled shot and master clip automatically runs `ffprobe` (resolution, exact `nb_frames = round(duration * 24)`, stream duration parity), `ffmpeg -v error -i out.mp4 -f null -` decode check, `blackdetect` black-frame scan, duplicate-frame freeze threshold check, and generates a `4x4` contact sheet (`previews/`) for human/agent visual review.
