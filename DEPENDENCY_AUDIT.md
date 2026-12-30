# DEPENDENCY_AUDIT.md — Forensic Environment & Workspace Audit

**Audit Date:** 2026-12-30  
**Target Workspace:** `/home/kali/Desktop/DIscover Room`  
**Constraint Verification:** Audit performed read-only (`0` packages installed, `0` models downloaded, `0` Python virtual environments created).

---

## 1. Host Hardware & Operating System

| Component | Observed Specification | Studio Impact |
|---|---|---|
| **OS / Kernel** | Kali Linux `7.2.15+kali-amd64` (`x86_64`, Xorg `DISPLAY=:0.0`) | Supports native Chromium GPU/EGL or headless software fallback. |
| **CPU** | Intel Core i5-11320H (11th Gen, 4C / 8T @ 3.20 GHz) | Solid for FFmpeg software encoding (`libx264`/`libx265`) and Node orchestration, though multi-tab 4K browser rendering must be bounded (`<= 2` workers). |
| **System RAM** | `15 GiB` total (`6.9 GiB` in use, `8.5 GiB` available) + `15 GiB` swap (`14 GiB` free) | Must NOT load multiple heavy scenes simultaneously; sequential per-scene / per-shot Chrome lifecycle is mandatory. |
| **GPU** | Intel TigerLake-LP GT2 (Iris Xe) + **NVIDIA GeForce RTX 3050 Mobile (`4096 MiB` VRAM)**, Driver `550.163.01`, CUDA `12.4` | **4 GB VRAM ceiling:** Suitable for WebGL2 / Three.js scene post-processing shaders at 4K (`~150–400 MB` VRAM per single active context with texture eviction), **NOT** suitable for concurrently running local SDXL/Flux image+video diffusion weights alongside 4K WebGL Chromium. |
| **Disk Space** | `/dev/nvme0n1p2`: `452G` total, `395G` used, **`35G` available (`92%` full)** | **Critical bottleneck:** Raw 4K PNG buffers can exhaust 35 GB within ~1–2 minutes of footage if retained carelessly. Requires per-shot intermediate cleanup and streamed FFmpeg encoding. |

---

## 2. Installed Runtimes, Browsers & Media Tools

| Tool | Exact Version / Path | Status & Notes |
|---|---|---|
| **Node.js / npm** | `v22.22.0` / `11.19.0` | Native ES modules, built-in `node:test`, `node:http`, no transpiler needed for backend/harness. |
| **pnpm / uv** | `/home/kali/.local/bin/pnpm`, `/home/kali/.local/bin/uv` | Available; should NOT be invoked to pull redundant heavy monorepos. |
| **Python** | `Python 3.14.10` (`numpy 2.3.5`, `Pillow 12.2.0`, `scipy 1.16.3`, `uvicorn 0.38.0`) | Usable for image QC, waveform analysis, contact sheets, and audio DSP without creating a new venv. Note: `torch`, `cv2`, `cairosvg`, `playwright`, `moviepy` are **not** installed globally. |
| **Chromium** | `Chromium 150.0.7871.181` (`/usr/bin/chromium`) & `Google Chrome 153.0.8010.52` (`/usr/bin/google-chrome`) + Playwright cache (`chromium-1260`, `chromium_headless_shell-1260`, `ffmpeg-1013`) | Ready for Playwright/CDP deterministic frame capture via `CHROMIUM_PATH`. |
| **FFmpeg / FFprobe** | `ffmpeg version 7.0.2-static` (`/home/kali/.local/bin/ffmpeg`, `/home/kali/.local/bin/ffprobe`) | Includes `libx264`, `libx265`, `libvpx`, `libaom`, `aac`, `libfreetype`. **Limitation:** Does **NOT** include `h264_nvenc`, `hevc_nvenc`, or `vaapi` hardware encoders — encoding uses CPU `libx264`/`libx265` reliably. |

---

## 3. Existing Code & Libraries in `/home/kali/Desktop/DIscover Room`

1. **`html-anime/` (`121M`) — Primary Deterministic Harness Foundation:**
   - Already installed (`node_modules/`): `gsap@3.14.2`, `playwright@1.56.1`.
   - Reusable existing architecture & tests: `harness/compile.js`, `harness/film.js`, `harness/film-cli.mjs`, `harness/preview-film.mjs`, `harness/render-film.mjs`, `harness/assemble-film.mjs`, `harness/validate-manifest.js`, plus our modular Fate/Zero showcase (`fate-map.js`, `fate-weapons.js`, `fate-characters.js`, `fate-vfx.js`, `fate-engine.js`).
   - Direct gap relative to Master Spec: Currently targets 1080p, lacks 2.5D perspective camera, WebGL/Three.js shader layer, global Asset Manifest + visual bible validator, shot-level montage EDL transitions, checkpoint/resume renderer, automated QC inspector, and Studio Web UI.
2. **`html-video/` (`1.7G`) — CLI / HyperFrames Validation Reference:**
   - Houses `@html-video/adapter-hyperframes` + working `hyperframes` binary (`0.4.45`) with static lint & headless contrast validation (`packages/adapter-hyperframes/node_modules/.bin/hyperframes`), plus `@remotion/*`, `react@18`, `typescript@5.7.2`.
   - Should remain untouched as an external reference unless explicitly reused.
3. **`ArcReel/` (`1.8G`) — Separate Reference Repo:**
   - Python 3.14 `.venv` (`fastapi`, `google-genai`, `Pillow`, `pydantic`, `pyjianyingdraft`, `alembic`, `imageio-ffmpeg`) + React frontend. Useful architectural reference for asset databases/project schemas, NOT to be mutated or duplicated.
4. **`Qwen-SVG/` (`521M`) & Local Artwork (`*.svg`, `*.mp4`):**
   - Research report (`Qwen-SVG-tech-report.pdf`) + existing SVG assets (`shizumori_realistic_japanese_village_map.svg`, `ninja_fight.svg`).

---

## 4. Missing Dependencies (Requires Approval Before Any Installation)

To satisfy **Section 1 & Section 7 (WebGL / Three.js)** and the full studio UI cleanly while respecting disk constraints (`35 GB` free):
1. **Runtime (`npm`, lightweight `< 5 MB`):**
   - `three` (ES module build for WebGL2 2.5D depth planes, rain/spark/fog shaders, selective bloom/distortion passes) — **0 bytes currently present in `node_modules`**.
   - Reuse already-installed `gsap@3.14.2` and `playwright@1.56.1` (can be referenced or linked locally without re-downloading Chromium browsers, saving `~600 MB`!).
2. **External Hero Artwork Sourcing (NOT local GPU weights):**
   - Because disk space is `35 GB` and VRAM is `4 GB`, installing PyTorch + local SDXL/Flux checkpoints (`15–30 GB`) is **unsuitable**.
   - High-resolution anime character turnaround sheets, 4K painted backgrounds, and transparent props should either be:
     - **Imported curated user artwork (`PNG/PSD/WebP/SVG`)**, OR
     - **Generated via cloud image APIs / Nano Banana (`image-generator` subagent / `gemini-api` plugin)** during Milestone 3 Asset Production upon user approval.
