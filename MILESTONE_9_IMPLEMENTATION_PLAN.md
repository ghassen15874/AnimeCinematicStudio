# MILESTONE 9.0 — REVISED IMPLEMENTATION PLAN (M9.1 – M9.7)

**Document Revision:** `v2.0 (Design Revision — Pre-M9.1)`
**Gate Policy:** **M9.1 IMPLEMENTED & VERIFIED.** Stopped at M9.1 completion gate; **DO NOT begin Milestone 9.2** without explicit user **GO**.
**Preservation Rule:** All existing Milestones 1–8 tests (`32 / 32` across 14 suites) plus new M9.1 tests (`5 / 5`) verified green (`37 / 37` total across `16` suites).

---

## Revision Summary (`v1.0 -> v2.0`)
- **Un-overloaded M9.1:** Restricted `M9.1` strictly to additive schema contracts, anime stepped curve math, and wiring dead `Compositor2D` properties + atlas crops—no rigging or lip-sync lumped in.
- **Moved Character Vault & Artwork Prep up to M9.2** (from M9.6) so **`M9.3` (Frame-by-Frame Cels) and `M9.4` (2D Skeletal Rigging) are developed and proven against real imported & matted character artwork**, never abstract placeholder boxes.
- **Promoted Frame-by-Frame Cel Engine (`M9.3`) ahead of/parallel with Skeletal Rigging (`M9.4`)**, making traditional anime X-sheets (`1s/2s/3s`, smears, key poses/in-betweens) first-class.
- **Separated Test Suites cleanly into 4 explicit tiers** at every milestone gate (`Unit`, `Integration`, `Perf/GPU Telemetry`, `Visual Acceptance`).

---

## Revised Milestone Dependency Map

```text
  [M1–M8 Baseline (32/32 Verified)]
          │
          ▼
  M9.1: Additive Schemas + Anime Timing Curves + Atlas Crop / Dead-Hook Wiring
          │
          ▼
  M9.2: Minimum Viable Character Vault + Artwork Import & Preparation Pipeline
          │   (Real turnaround, body-part, & expression PNG/SVG prep BEFORE rigging!)
          ├──────────────────────────┐
          ▼                          ▼
  M9.3: Frame-by-Frame Cel Engine   [Reuses M9.2 Vault Atlases & Sequences]
    (X-sheet, 1s/2s/3s, smears, hitstop)
          │                          │
          └────────────┬─────────────┘
                       ▼
  M9.4: 2D Skeletal Rigging, Mesh Bend & Hybrid Rig+Cel Switching (Tested on Real M9.2 Art!)
                       │
                       ▼
  M9.5: Facial Acting Rig & Editable Multilingual Lip-Sync (ar / en / ja + Aligners + Ducking)
                       │
                       ▼
  M9.6: Multi-Character Interaction + Studio Rig/X-Sheet/Viseme UI + Verified Hardware GPU Path
                       │
                       ▼
  M9.7: Episode Batch Orchestrator + Final Multi-Character Visual Benchmark Scene
```

---

## Detailed Phased Breakdown

### M9.1 — Foundation Schemas, Anime Cadence Curves & Atlas Wiring **[IMPLEMENTED & VERIFIED]**
- **Status:** **COMPLETE** (passes `5/5` new M9.1 tests + `32/32` M1–M8 regression suite = `37/37` total across `16` suites).
- **Actual Implemented Files:**
  - `schemas/schemas.js` (`704` lines): Added optional `project.vaultRoot`, `asset_record.atlas`, and strict schemas `atlas_rect`, `sprite_atlas`, `animation_eval`, `character_animation`, plus `validateLayerOrCharAnimation()` validation inside `scene`/`shot`/`asset_manifest` (rejecting negative/zero/out-of-range rects/pivots, invalid indices, `NaN`/`Infinity`, bad `cubicBezier` `x1/x2`).
  - `engine/timeline/timeline.js` (`379` lines): Added `EXPOSURE_CADENCES` (`ON_1S=1, ON_2S=2, ON_3S=3`), `quantizeFrameCadence()`, `evaluateFrameTime()`, `validateCubicBezierControlPoints()`, `solveCubicBezierY()` (Newton-Raphson + monotonic bisection), `stepped` & `hold` in `EASINGS`, `createKeyframesTrack(..., { allowEmpty, defaultValue, exposureCadence, fps })`, and `.evaluateAtFrame()`.
  - `engine/assets/runtime-loader.js` (`284` lines): Extended `AssetReadinessManager` with `DEFAULT_CEL_LRU_CAPACITY = 24`, configurable `maxCacheEntries`, deterministic `_lru` eviction of unpinned decoded handles, `pinAsset()`, `hasCached()`, `getCacheStats()` (`hits`, `misses`, `evictions`, `loads`, `failures`, `size`, `capacity`, `hitRate`), concurrent load `_promise` dedup, and retryable failed-load isolation.
  - `engine/render2d/compositor-2d.js` (`471` lines): Added `validateAtlasRect()`, `resolveAtlasFrameRect()` (grid cols/rows & indexed/named `frames`), wired `exposureCadence`, `expression`, `pose`, `spriteFrame`, `atlasRect` evaluation, and exact 9-arg cropped `ctx.drawImage(img, sx, sy, sw, sh, ...)` with bounds verification.
  - `engine/composition/scene-composer.js` (`310` lines): Forwarded `spriteFrame`, `spriteAtlas`, `atlasRect`, `exposureCadence`, `anchorX/Y`, `flipX`, `bound?.atlas`, `maxCacheEntries`, and `assetCacheStats` cleanly through `SceneComposition`.
  - `engine/composition/browser-stage.js` (`280` lines): Rendered identical aspect-preserving `atlasRect` crops in Chromium DOM via `.acs-atlas-viewport`, synchronized `transformOrigin` to normalized `[0..1]` pivot, exposed `data-expression`/`data-pose`/`data-sprite-frame`/`data-atlas-rect`, and surfaced them + `assetCacheStats` inside `getStageAudit()`.
- **Atlas Coordinate Conventions:**
  - `atlasRect.{x, y, width, height}` are integer source pixels (`x,y >= 0`, `width,height >= 1`, `x+width <= naturalWidth`, `y+height <= naturalHeight`).
  - `pivot` / `pivotX` / `pivotY` are normalized `[0, 1]` fractions matching `layer.anchorX`/`anchorY`.
- **Timing Semantics:**
  - `quantizeFrameCadence(frame, c)` floors integer frame to `Math.floor(frame / c) * c` (`1s`/`2s`/`3s`).
  - `stepped` / `hold` hold `[a.t, b.t)` cleanly at `a.value` and snap cleanly at boundary `t >= b.t - 1e-9` with zero off-by-one lag.
  - Continuous numeric `spriteFrame` ramps floor cleanly via `Math.floor(val + 1e-9)` when not held.
- **Real Render Evidence & Metrics (`tests/m9/m9_1_render_acceptance.test.mjs`):**
  - Rendered PNGs in `previews/m9_1_acceptance/m9_1_frame_{00,06,12,18}.png` (640×360, SwiftShader Chromium) verified visually and pixel-by-pixel against Canvas2D (`R/G/B` match `<= 3/255`, byte-identical PNG re-seek at frame 12).
  - Measured metrics (`M9_1_PERF`): `atlasLoadMs: 7.4 ms`, `frameSelectionOverheadMsPerEval: 0.0578 ms`, `avgChromiumFrameRenderMs: 133.89 ms`, `LRU(24)` streaming 40 frames: `size: 24, evictions: 16, hits: 16, misses: 40, failures: 0`, `heapMb: 27.81 MB`.
- **Known Limitations (Scoped Explicitly to Later Milestones):**
  - `expression` and `pose` evaluate cleanly and reach both Canvas2D (`evaluatedLayers`) and DOM (`dataset` + `getStageAudit()`), **but do NOT deform meshes or swap facial sub-layers yet** (`M9.4`–`M9.5`).
  - Loose multi-file cel `LRU` cache management is wired in `AssetReadinessManager`, whereas `XSheet` exposure scheduling (`M9.3`), artwork prep/atlas auto-packing (`M9.2`), and Vault storage (`M9.2`) remain **PLANNED** below.
- **Remaining M9.2 Prerequisites:** Wait for explicit user **GO** before starting `M9.2` (Shared `vault/characters/` resolver + `engine/assets/prep-pipeline.js`).

### M9.2 — Minimum Viable Character Vault & Artwork Preparation Pipeline **[COMPLETE & VERIFIED — 19/19 PARTS, FULL RECONSTRUCTION, PASS (RIG READY)]**
- **Implemented Modules & UI:**
  - `engine/assets/prep-pipeline.js`: Pure-Node PNG / Pillow-backed RGBA loader, spill-suppressed chroma matting (`green`/`magenta`/`white`/`auto`), `trimRgbaBounds()` pivot extraction, `detectConnectedRegions()`, `inspectPreparedQuality()` (`haloFringeRatio`, `paletteMatchRatio`), shelf-packed `<= 2048px` `packSpriteAtlas()`, `reconstructCharacterFromParts()`, and `buildVisualContactSheet()`.
  - `engine/assets/character-vault.js`: Canonical `vault/characters/CHAR_<ID>/` pack lifecycle (`initCharacterPack`, immutable `archiveOriginalArtwork`, `prepareCharacterAsset`, `buildCharacterAtlas`, `auditCharacterPack` incl. `completeForFullRigging` & `missingParts` gates, and `linkVaultCharacterToProject`), re-exported via `engine/index.js`.
  - `studio/server/studio-server.js` + `studio/public/` (`index.html`, `api.js`, `app.js`, `studio.css`): Integrated **Vault** tab, Inspector card with palette swatches, live `PASS (RIG READY)` / `PARTIAL` audit badge, `Audit`/`Link` buttons, thumbnail gallery, and Center Monitor click-to-preview.
- **Complete Original Character Pack Created (`vault/characters/CHAR_HARUTO/` — Haruto Vance):**
  - Preserved all `6` generated originals untouched in `originals/` (`identity_sheet.jpg`, `turnaround_4view.jpg`, `expressions_3x2.jpg`, `parts_upper_2d.jpg`, `parts_lower_2d.jpg`, `poses_6sheet.jpg`).
  - Prepared & SHA-256 verified (`haloFringeRatio: 0`, `hashMismatches: []`): `4` turnaround views (`front`, `side`, `back`, `three_quarter`), `7` expressions (`neutral`, `happy`, `angry`, `sad`, `surprised`, `determined`, `identity_closeup`), `7` poses (`standing`, `walking`, `running`, `jumping`, `landing`, `dynamic_action`, `identity_full`), **all `19` overlap-capped body parts** (`10` upper-body: `head`, `hair_front`, `hair_back`, `torso`, `upper_arm_l/r`, `lower_arm_l/r`, `hand_l/r`; `9` lower-body/accessories: `hips`, `upper_leg_l/r`, `lower_leg_l/r`, `foot_l/r`, `wristband`, `jacket_collar_lapel`), `5` bounded atlases (`expressions_atlas` `1024×1803`, `poses_atlas` `1024×728`, `parts_lower_atlas` `1024×476`, `parts_upper_atlas` `1024×569`, `parts_full_atlas` `1024×822`), `6` contact sheets, and `full_body_reconstructed.png` (`1040×1520` 17-part hierarchical assembly).
  - `auditCharacterPack()` verified `valid: true`, `completeForFullRigging: true`, `missingViews: []`, `missingExpressions: []`, `missingParts: []`.
- **Tests (All Executed After Final Code Changes):**
  - `tests/m9/m9_2_vault_prep.test.mjs` (`3 / 3` passing incl. live Chromium Studio Vault UI E2E `previews/m9_2_acceptance/studio_vault_ui_preview.png`), `tests/m9/m9_1_unit.test.mjs` (`4 / 4`), `tests/m9/m9_1_render_acceptance.test.mjs` (`1 / 1`), and `npm run test:all` (`32 / 32` across 14 M1–M8 suites) = **`40 / 40` tests passing across `17` suites**.

### M9.3 — First-Class Frame-by-Frame Cel Engine (`X-Sheet`) **[COMPLETE & VERIFIED — 49/49 PASS ACROSS 19 SUITES]**
- **Implemented Modules & UI:**
  - `engine/animation/cel-sheet.js` & additive `cel_frame` / `cel_clip` / `cel_xsheet` schemas in `schemas/schemas.js` (`1s`/`2s`/`3s` cadences, holds, drawing reuse, `once`/`clamp`/`loop`/`ping_pong`, integer-frame `evaluateAtFrame` / `getActiveCel` / `getExposureAtFrame` / `getClipDurationFrames`, shared-asset `duplicateCelClip`).
  - `engine/assets/runtime-loader.js` & `engine/composition/scene-composer.js` & `engine/quality-control/qc-engine.js`: bounded sliding-window preloader (`ensurePinnedAndWindowReady`, `ensureWindowReady`), seek-epoch race cancellation, pinned static layers, and LRU eviction across `30+` PNG cel frames.
  - `engine/renderer/deterministic-renderer.js`: confined `/__vault__/` route & `vault://` URI resolver rejecting traversal and symlink escapes while preserving external-project Vault access.
  - `engine/animation/svg-cel.js`, `engine/render2d/compositor-2d.js`, & `engine/composition/browser-stage.js`: sanitized inline `<svg>` `<g data-cel-id>` exclusive visibility switching and deterministic `<canvas class="acs-plane-canvas">` cel rasterization eliminating Chromium Skia tile-cache jitter (`diffPixels: 0`).
  - `studio/server/studio-server.js` & `studio/public/`: `/api/xsheet` & `/api/xsheet/mutate` persisted directly to `scene.json` (`scene.xsheet` and `shots[*].xsheet`), **X-Sheet** dock tab, sequence importer, exposure editor, clip duplicator, and **Loop** preview control.
- **Verification:** `tests/m9/m9_3_unit.test.mjs` (`6/6`), `tests/m9/m9_3_render_acceptance.test.mjs` (`3/3`, incl. `CHAR_HARUTO` Vault cel switching, 30-frame bounded `LRU(12)` with `19` evictions, Studio UI E2E), plus full M1–M9.2 regressions (`49/49` passing across `19` suites; `CHAR_HARUTO` `valid: true`, `completeForFullRigging: true`).

### M9.4 — 2D Skeletal Rigging, Mesh Deformation & Hybrid Cel Switching
- **Goal:** Fluid continuous acting & secondary motion paired seamlessly with M9.3 cel overrides using real M9.2 Vault artwork.
- **Scope:**
  - Implement `engine/rigging/skeleton-2d.js` (bone hierarchy, FK matrices, 2-bone analytical IK + ground locking, dynamic slot z-swaps, closed-form/clip-cached cloth & hair dynamics).
  - Implement `engine/render2d/mesh-deformer.js` (Canvas2D LBS textured triangle grid for seamless bending) + `engine/rigging/svg-rig.js` (inline SVG `<g>` bone hierarchy).
  - Integrate **hybrid X-sheet arbiter** allowing any `character_rig_2d` frame to render via skeletal mesh OR swap cleanly to a unique M9.3 frame-by-frame drawing (`smear` / extreme angle)!
- **Tests:** `Unit` (FK/IK solver, foot-lock math, seek invariance) + `Integration` (Chromium render using real M9.2 prepared character parts switching cleanly between 12fps rigged breathing, walking IK, and a 1s cel smear turn; zero cutout cracks).

### M9.5 — Facial Acting Rig & Editable Multilingual Lip-Sync (`ar` / `en` / `ja`)
- **Goal:** Expressive eyes/brows + accurate editable speech sync across languages.
- **Scope:**
  - Implement `engine/facial/facial-rig.js` (sclera clip mask, iris gaze offset, catchlights, auto-blink scheduler, brow/emotion preset curves, anime FX overlays).
  - Implement `engine/audio/lipsync-engine.js`: canonical 9-viseme mapper supporting **Arabic (`ar`), English (`en`), and Japanese (`ja`)** phoneme dictionaries, importers for forced aligners (Rhubarb/WhisperX/MFA JSON), manual editable `visemeTrack` locking, `minHoldFrames >= 2` smoothing, explicitly labeled `coarse_amplitude_draft`, and SRT generation.
  - Add sample-accurate `dialogue` music ducking to `engine/audio/audio-engine.js`.
- **Tests:** `Unit` (`ar`/`en`/`ja` phoneme-to-viseme tables, aligner import, manual override lock, ducking envelope) + `Integration` (48 kHz WAV dialogue + edited viseme track -> Chromium lip-sync animation + muxed MP4 A/V lock QC).

### M9.6 — Multi-Character Interaction, Studio UI Extensions & Verified Hardware GPU Backend
- **Goal:** Bring two characters together visually, add Studio authoring controls, and unlock verified RTX 3050 speed.
- **Scope:**
  - Implement `engine/interaction/interaction-solver.js` (`baseHeightCm` normalization, shared `groundPlaneY` lock, mutual eye-line `lookAt`, multi-character slot `zOrder` interleaving, dual-char IK socket attachment, synchronized hitstop).
  - Extend `StudioWorkspaceController` & `studio/public/` with Vault Asset/Prep Browser, Rig/X-Sheet Inspector, and Editable Lip-Sync Viseme Strip.
  - Add verified `gpuBackend: "hardware"` backend + `probeGpuBackend()` (`UNMASKED_RENDERER_WEBGL` check rejecting silent SwiftShader fallback) + `nvidia-smi` telemetry + visual parity comparator cleanly in `DeterministicRenderer`.
- **Tests:** `Unit` (`lookAt` angles, z-interleaving sort) + `Integration` (2 interacting characters in Chromium + Studio E2E edit test) + `Perf/GPU` benchmark comparing SwiftShader vs RTX 3050 FPS, VRAM (`< 2.5 GB`), and pixel parity (`MAE <= 2.0/255`).

### M9.7 — Episode Batch Orchestration & Final Visual Benchmark Scene
- **Goal:** Deliver end-to-end episode scalability and prove visual quality with the multi-character benchmark scene.
- **Scope:**
  - Implement `engine/episode/episode-runner.js` (multi-act sequence coordinator, `shotInputHash` dirty-shot incremental caching, `< 5 GB` free disk preflight, verified intermediate PNG cleanup policy, SRT/burn-in subtitle mux).
  - Produce the **Milestone 9 Visual Acceptance Benchmark Scene (`1280×720`, `24 FPS`)** proving all 6 mandatory visual requirements inside one playable MP4.
- **Tests:** All 4 tiers executed separately: `Unit` + `Integration` + `Perf` (cache hit speedup & hardware GPU telemetry) + **`Visual Acceptance`** (contact-sheet & MP4 frame review).

---

## Mandatory Milestone 9 Visual Acceptance Benchmark Criteria (`M9.7`)

The benchmark sequence will NOT be accepted on unit/integration passes alone. Decoded MP4 frames must visually verify:
1. **Multi-Angle Character Consistency:** Hero character rendered across distinct angles (`three_quarter_left`, `front`, `profile`) keeping identical hair, eye colors, proportions, and outfit details from the Character Vault.
2. **Authentic Body & Facial Acting:** Visible chest breathing, wind-driven hair/scarf secondary overlap, eye blinks, brow emotion shifts, and iris gaze tracking.
3. **True Frame-by-Frame Action:** Dedicated key poses, `2s` timing cadence, in-betweens, anticipation crouch, `1s` directional smear frame, and follow-through settle cleanly integrated into the character performance.
4. **Dialogue & Lip-Sync:** Crisp `48 kHz` spoken dialogue matching mouth shapes (`ja`/`en`/`ar` sample or validated multi-phoneme sequence) with smooth `>= 2` frame viseme holds and ducked background music.
5. **Two-Character Interaction:** Two proportionally consistent characters sharing a rooftop/interior floor (`groundPlaneY`), locked mutual eye-line (`lookAt`), and z-interleaved limb/prop contact cleanly resolved without foot sliding or clipping.
6. **Cinematic Camera & Environment Compositing:** Smooth `24 FPS` 2.5D multi-plane camera pan/dolly across layered painted backgrounds + foreground depth blur + WebGL atmospheric lighting/particles.
