# MILESTONE 9.0 — TECHNICAL DESIGN DOCUMENT

**Document Revision:** `v2.0 (Design Revision — Pre-M9.1)`
**Project:** `AnimeCinematicStudio`
**Target Hardware:** RTX 3050 Laptop (`4 GB VRAM`), Intel i5-11320H (`4c/8t`), `16 GB RAM`, Linux (`Node v22.22.0`, `Chromium 150`, `FFmpeg 7.0.2`, `Three.js 0.188.0`, `Python 3.14.10`)

---

## Revision Summary (`v1.0 -> v2.0`)
- Separated **Artwork Generation Workflow** cleanly from **Artwork Preparation Pipeline** with explicit pre-rigging validation gates.
- Elevated **Frame-by-Frame Cel / X-Sheet Animation** to a symmetric first-class path alongside **2D Skeletal Rigging + Mesh Deformation**, enabling seamless per-frame switching inside any shot.
- Upgraded **Real GPU Acceleration** design with strict capability probing (`UNMASKED_RENDERER_WEBGL` verification), `nvidia-smi` telemetry collection, visual parity diff checks against SwiftShader golden frames, and zero naive flag assumptions.
- Re-aligned schema & Character Vault contracts so `vault/` + `prep-pipeline.js` land cleanly in **M9.2** before rigging (**M9.4**).
- Defined explicit **4-tier test taxonomy** (Unit, Integration, Rendering Performance, Visual-Quality Acceptance).

---

## 1. Workflow Boundary: Artwork Generation vs. Artwork Preparation

Milestone 9 enforces a strict separation of responsibilities so raw generation tools (AI image generators, Clip Studio Paint, Krita, SVG authoring) remain completely decoupled from deterministic engine preparation:

```text
  STAGE A: ARTWORK GENERATION (Creative Sourcing / External or AI Tooling)
  ├── Concept & Model Sheet (visual_bible.json palette, proportions, style rules)
  ├── Turnaround Generation (front, 3/4-left, 3/4-right, profile, back)
  ├── Body-Part Layer Generation (occlusion-safe limbs, joint overlap caps, floating cloth/hair)
  ├── Facial Banks & Signature Poses (brows, eye sockets, 9 visemes, smear/key cels)
  ├── Multi-Plane Environments (sky, far skyline, ground/stage, foreground props)
  └── External Import Drop-Zone (raw PSD/PNG/SVG/sprite sheets -> imports/)
          │
          ▼  [Explicit Import & Pre-Rig Validation Gate]
  STAGE B: ARTWORK PREPARATION (Deterministic Studio Tooling — engine/assets/prep-pipeline.js)
  ├── Chroma Keying & Ink-Safe Edge Defringing (removes #00FF00/#FF00FF bleed halos)
  ├── Palette & Line-Consistency Check against visual_bible.json
  ├── Auto-Trim & Anatomical Pivot Registration (stores trimBox + joint origin)
  ├── Texture Atlas Packing (<= 2048x2048 RGBA working sheets + optional 4K master)
  └── AssetRegistry Registration (SHA-256, transparency verify, approval_status)
          │
          ▼
  STAGE C: ANIMATION & RIGGING CONSUMPTION (Vault -> X-Sheet / Rig / Compositor)
```

---

## 2. Backward-Compatible Hybrid Rendering Pipeline

Preserves Milestones 1–8 (`mountHybridStage`, `MultiPlane25D`, `DeterministicRenderer`, `EdlTimeline`, `ProductionExporter`) while expanding `Compositor2D` layer rendering modes:

| Mode | Layer Type | Rendering Mechanism | Best For |
|---|---|---|---|
| `static_plate` | Existing `background_plate`, `foreground_element`, `character_art` | Existing `<img>` + `computeImageDrawRect` (zero regression) | Painted skies, rooftops, camera foregrounds |
| `cel_sequence` | New / upgraded `cel_sequence` & `character_art` | X-sheet driven `SpriteAtlas` crop rect or LRU PNG frame swap (`drawImage`) / inline `<svg>` frame switch | Fast combat smears, unique turning poses, water/fire hand-drawn VFX, animation on 1s/2s/3s |
| `skeletal_2d` | `character_rig_2d` | Canvas2D offscreen rig buffer executing FK/2-bone IK + LBS triangle mesh warp (`mesh-deformer.js`) + layered facial mask | Dialogue acting, subtle breathing, walk cycles, wind-blown coat/hair |
| `svg_rig` | `character_rig_2d` / `prop` (`.svg`) | Sanitized inline `<svg>` DOM hierarchy manipulating `<g>` transforms & `<clipPath>` lids | Crisp vector anime silhouettes scaling cleanly up to 4K |
| `hybrid_actor` | `character_rig_2d` (Unified Actor) | **X-sheet arbitrates per frame** between `skeletal_2d` output and exact `cel_sequence` key/smear replacement inside the same plane | Theatrical TV/film anime quality without paper-doll stiffness |

**Three.js Unified FX Bridge (`WebGLManager`):**
- Retains `MAX_ACTIVE_WEBGL_CONTEXTS = 1`.
- Optional `compositeTargets` upload binds active character plane `<canvas>` elements cleanly into one reused `THREE.CanvasTexture` when WebGL bloom, heat refraction, or cast shadows interact with actor silhouettes, keeping full disposal inside `GpuResourcePool`.

---

## 3. Core Data Contracts (Additive JSON Schema Extensions)

- **Implemented in M9.1 (`schemas/schemas.js`):**
  - `project.json`: Added optional `vaultRoot` while keeping M1–M8 project compatibility.
  - `asset_record`: Added optional `atlas` property supporting validated `sprite_atlas` metadata.
  - Standalone strict M9.1 schemas: `atlas_rect.schema.json` (integer `x, y >= 0`, `width, height >= 1`, normalized `[0..1]` `pivotX, pivotY`), `sprite_atlas.schema.json` (`cols/rows/frameWidth/frameHeight` grid or indexed/named `frames`), `animation_eval.schema.json` (`frameIndex`, `frameRate`, `interpolation` incl. `stepped`, `hold`, `cubic_bezier`, `exposureCadence: 1|2|3`), and `character_animation.schema.json` (`expression`, `pose`, `spriteFrame`, `exposureCadence`, `atlasRect`, `spriteAtlas`).
- **Planned for M9.2–M9.7 (Not Yet Implemented):**
  1. **`character_rig.schema.json` (`M9.2`/`M9.4`):** Defines `baseHeightCm`, multi-angle `views` (`front`, `three_quarter_left`, `profile_left`, `back`), `skeleton` (`bones`, `ikChains`, `secondaryChains`), `slots` (default `atlasRect`, `zOrder`, `meshGrid`), and `hybridCelOverrides`.
  2. **`xsheet.schema.json` (`M9.3`):** Integer frame exposure table `tracks[]` specifying `mode` (`cel` | `rig` | `smear` | `hitstop`), `cadence` (`1` | `2` | `3`), `drawingId`, `keyRole` (`key_pose` | `breakdown` | `inbetween` | `smear`), `holdFrames`, and optional `zOrderOverrides`.
  3. **`script.schema.json` (`dialogue[]`) + `viseme_track.schema.json` (`M9.5`):** Dialogue lines bound to `audio_asset_id` + editable `visemeTrack` carrying `language` (`ja` | `en` | `ar`), `source` (`manual` | `imported_aligner` | `coarse_amplitude_draft`), and per-interval viseme/emotion blends.
  4. **`episode.schema.json` (`M9.7`):** `{ episodeId, title, fps: 24, width, height, vaultRoot, acts[], subtitleFormat, cacheConfig, cleanIntermediatePngsAfterVerifiedEncode }`.

---

## 4. Real GPU Acceleration Design (RTX 3050 Validation Architecture)

Switching Chromium command-line flags **does not guarantee hardware WebGL**. On headless Linux, Chromium frequently falls back silently to `SwiftShader` or `llvmpipe` depending on Vulkan ICD / EGL / X11 sandbox state.

### Dual-Backend Architecture (`DeterministicRenderer`)
1. **`gpuBackend: "swiftshader"` (Default CI & Baseline):**
   - Preserves `--use-gl=angle --use-angle=swiftshader --enable-webgl --ignore-gpu-blocklist`.
   - Used for all unit/integration CI suites (`npm run test:all`) to guarantee bit-exact cross-machine determinism.
2. **`gpuBackend: "hardware"` (Production Acceleration Path):**
   - Launches Chromium with candidate native Linux GPU stacks (ANGLE Vulkan / EGL / Desktop GL probed sequentially via `probeGpuBackend()`).
   - **Mandatory Verification Probe (runs inside Chromium before rendering frame 0):**
     - Queries `gl.getExtension('WEBGL_debug_renderer_info')` -> `UNMASKED_RENDERER_WEBGL`, `UNMASKED_VENDOR_WEBGL`, plus `gl.getParameter(gl.RENDERER)`.
     - **Rejects silent software fallback:** If renderer string matches `SwiftShader`, `llvmpipe`, `Softpipe`, or `Google`, `probeGpuBackend()` explicitly marks `hardwareVerified: false`, records exact driver reason, and either aborts cleanly (`strictHardwareGpu: true`) or falls back explicitly to `"swiftshader"` (never pretending CPU timing is GPU speed!).
   - **Actual Hardware Telemetry Collector:**
     - Records Chromium `gpuRenderer`, per-frame `webGLDrawMs` vs `screenshotMs` breakdown, and polls `nvidia-smi --query-gpu=name,memory.used,memory.free,utilization.gpu --format=csv,noheader,nounits` around render windows.
   - **Visual Parity Check (`Hardware vs SwiftShader`):**
     - Compares identical test frames rendered by RTX 3050 hardware vs SwiftShader golden PNGs via per-channel `MAE` and structural edge comparison (`MAE <= 2.0 / 255` threshold, zero channel swaps/missing WebGL alpha) before approving a hardware backend profile for episode production.

---

## 5. Separated Four-Tier Verification Strategy

1. **Tier 1 — Pure Unit Tests (`tests/unit/`):** Zero browser overhead. Validates JSON schemas, X-sheet exposure lookup (`1s`/`2s`/`3s`), FK/2-bone IK geometry, LBS vertex math, `ar`/`en`/`ja` phoneme-to-viseme mappers, external aligner JSON importers, interaction `lookAt` geometry, and dirty-shot input hashing.
2. **Tier 2 — Integration Tests (`tests/integration/` Chromium SwiftShader):** Validates real Vault import + prep -> multi-angle rig mounting -> X-sheet rig/cel switching -> edited lip-sync waveform mux (`2,000 samples/frame`) -> 2-character z-interleaved shot rendering -> Export QC (`ExportQualityValidator`).
3. **Tier 3 — Rendering Performance & Hardware GPU Tests (`tests/perf/`):** Runs separately from functional CI. Audits `probeGpuBackend()`, RTX 3050 `nvidia-smi` telemetry, SwiftShader vs Hardware FPS speedup, VRAM ceiling (`< 2.5 GB`), RAM ceiling (`< 12 GB`), and dirty-shot incremental cache savings.
4. **Tier 4 — Actual Visual-Quality Acceptance:** Extracts representative PNG contact sheets + MP4 playback inspection against explicit artistic criteria (clean alpha edges, zero broken elbow seams, readable smears, matching mouth shapes to audio, solid foot-locking, cohesive 2.5D lighting).
