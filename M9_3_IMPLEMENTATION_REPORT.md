# M9.3 Implementation Report — Frame-by-Frame Cel Animation Engine

**Project:** `/home/kali/Desktop/DIscover Room/AnimeCinematicStudio/`  
**Scope:** Milestone 9.3 (`M9.3A` – `M9.3F`)  
**Baseline Preserved:** Milestones 1–8, M9.1 (`1s/2s/3s`, `cubic_bezier`, `atlasRect`, `AssetReadinessManager`), and M9.2 (`CHAR_HARUTO` Character Pack & Vault UI).  
**Boundary Respected:** No M9.4 skeletal rigging / FK/IK / mesh deformation started; `vault/characters/CHAR_HARUTO` files untouched; external `/home/kali/Desktop/sdxl-custom-engine/` untouched.

---

## 1. Delivered Modules & Modified Files

### New Modules
1. **`engine/animation/cel-sheet.js`** (Node + Browser dual-compatible ESM):
   - Classes & functions: `CelAnimationClip`, `CelXSheet`, `compileCelClip`, `compileXSheet`, `createCelClipFromSequence`, `assignDrawingToExposure`, `setExposureDuration`, `duplicateCelClip`, `CEL_CADENCES`, `CEL_LOOP_MODES`.
   - Implements integer-frame authoritative evaluation (`evaluateAtFrame`, `getActiveCel`, `getExposureAtFrame`, `getClipDurationFrames`, `toXSheetRows`, `toXSheetGrid`) across `1s`, `2s`, `3s` exposure cadences, hold frames, drawing reuse, and `once` / `clamp` / `loop` / `ping_pong` playback modes.
   - `duplicateCelClip` clones clip timing metadata while reusing asset identifiers/URIs without copying asset files on disk.
2. **`engine/animation/svg-cel.js`** (Node + Browser dual-compatible ESM):
   - Functions: `validateCelId`, `sanitizeSvgCelMarkup`, `renderSvgMarkupForCel`, `switchDomSvgCelGroup`.
   - Enforces strict SVG security validation (rejecting `<!DOCTYPE>`, `<!ENTITY>`, `<script>`, `<foreignObject>`, `<iframe>`/`<object>`/`<embed>`, `on*=` attributes, `javascript:`/`vbscript:`/`data:text/html` URIs, external `https://`/`//` URLs, and unbalanced SVG markup) and deterministic exclusive visibility switching across `<g data-cel-id="...">` elements.

### Updated Engine & Studio Modules
3. **`schemas/schemas.js`**:
   - Added additive `cel_frame`, `cel_clip`, and `cel_xsheet` schemas (`SCHEMAS`), optional `xsheet` property on `shot` and `scene`, and semantic validation (`validateCelFrameSemantics`, `validateCelClipSemantics`, `validateCelXSheetSemantics`) while preserving legacy M1–M8 documents.
4. **`engine/assets/runtime-loader.js`**:
   - Extended `AssetReadinessManager` with `ensurePinnedAndWindowReady()`, `ensureWindowReady(requiredIds, lookaheadIds)`, seek-epoch race cancellation (`_seekEpoch`), active-window preservation inside `_evictIfNeeded(preserveSet)`, per-asset RGBA byte estimate (`estimatedBytes` / `estimatedMB`), and expanded cache telemetry (`prefetches`, `canceledPrefetches`, `pinnedCached`, `unpinnedCached`).
5. **`engine/render2d/compositor-2d.js`**:
   - Registered `cel_sequence` and `svg_cel` layer types (`characters` stage), attached compiled `celClip` + sanitized `svgContent`, and evaluated per-frame cel asset/SVG-group switching and transforms inside `Compositor2D.evaluateLayers()`.
6. **`engine/composition/scene-composer.js`**:
   - Parsed `scene.xsheet` and `shot.xsheet` into `cel_sequence` / `svg_cel` layers, registered static plates as `pinned: true` (`cacheGroup: 'static'`) and cel exposures as `cacheGroup: 'cel'`, added `getFrameAssetWindow()`, `prepareAtTime()`, and `prepareAtFrame()`, and updated `waitUntilReady()` to pre-warm only pinned + initial window assets when cel sequences are present.
7. **`engine/composition/browser-stage.js`**:
   - Added `DOMParser` (`image/svg+xml`) SVG cel mounting + `switchDomSvgCelGroup`, async readiness barrier `seekAsync()` / `seekFrameAsync()`, active-layer visibility masking (`display: none` when `!plane.visible`), and deterministic Canvas2D plane rasterization (`canvas.acs-plane-canvas` paired with layout-preserved `<img style="visibility: hidden">` for `cel_sequence` planes) to eliminate Chromium Skia GPU texture-tile jitter (`±1..3 LSB`) across repeated/out-of-order cel seeks.
8. **`engine/renderer/deterministic-renderer.js`**:
   - Added `vaultRoot` resolution (`options.vaultRoot`, `project.json` `vaultRoot`, or fallback `studioRoot/vault`), strict confined `/__vault__/` HTTP route (`assertCleanRelativePath`, `resolveConfinedFile`, extension allowlist, `realpathSync` symlink escape rejection), `vault://` source resolution inside `_resolveDiskOrUrlSource()`, `_prepareScenePayload()` recursive cel exposure & SVG URL resolution, sliding-window `seekAsync()` per captured frame, `pending > 0` allowance when sliding-window cels are present (`failed > 0` still blocking), and cumulative `peakCacheSize` / `lastCacheStats` perf reporting.
9. **`engine/quality-control/qc-engine.js`**:
   - Preserved `pending > 0` blocking check for static/legacy scenes while allowing intentional deferred unpinned cels when `assetReadiness.slidingWindow === true` and `activeFrameReady === true` (still failing on `failed > 0`).
10. **`engine/index.js` & `engine/browser.js`**:
    - Re-exported `engine/animation/cel-sheet.js` and `engine/animation/svg-cel.js`.
11. **`studio/server/studio-server.js` & `studio/public/{index.html,studio.css,js/api.js,js/app.js,js/preview-player.js}`**:
    - Added authoritative `/api/xsheet` and `/api/xsheet/mutate` endpoints reading/mutating `scene.json` (`scene.xsheet` and `shots[*].xsheet` via `handle.dir`), passed `vaultRoot` to preview `DeterministicRenderer`, and added the Studio **X-Sheet** dock tab, live synced frame table with click-to-seek and playhead highlight, **Loop** checkbox toggle, exposure editor, sequence importer, and clip duplicator.

### New Automated Tests
- `tests/m9/m9_3_unit.test.mjs` (`6` tests covering M9.3A, M9.3B, M9.3C, M9.3D).
- `tests/m9/m9_3_render_acceptance.test.mjs` (`3` Chromium E2E tests covering M9.3F Haruto Vault cel-switching + SVG cel groups + out-of-order determinism, 30-frame bounded LRU eviction + random seek, and Studio X-Sheet UI E2E).

---

## 2. Hardening Defects Caught & Fixed During M9.3F Validation

| Defect / Failure | Classification | Root Cause | Fix Applied |
|---|---|---|---|
| Frame 5 out-of-order repeat seek differed by 7,390–7,761 pixels (`±1..3 LSB`) after rendering poses 0, 3, 5, 8, 11 | **Implementation / Browser Rendering Defect** | Cycling DOM `<img>` swaps across images of varied intrinsic sizes caused Chromium Skia compositor texture-tile resampling drift (`diff=7757` on flat BG; `diff=0` with Canvas2D). | Rendered `cel_sequence` planes onto a deterministic `<canvas class="acs-plane-canvas">` inside the layer wrapper while retaining `<img style="visibility: hidden">` for bounds/audit (`browser-stage.js`). Verified `diffPixels === 0` & identical SHA-256. |
| Studio UI `/api/xsheet` returned empty clips and `/api/xsheet/mutate` threw HTTP `500` (`ERR_INVALID_ARG_TYPE`) | **Implementation Defect** | (1) `getSceneXSheet` & `mutateSceneXSheet` ignored `shot.xsheet` when `scene.xsheet` was absent; (2) `mutateSceneXSheet` read non-existent `handle.sceneDir` instead of `loadScene()`'s `handle.dir`. | Resolved both `scene.xsheet` and `shots[*].xsheet`, and used `handle.dir` in `studio/server/studio-server.js`. |
| 30-frame test `ENOENT: frame_000000.png` and post-`prepare()` eviction count `0` | **Incorrect Test Expectation** | `OutputManager.formatFrameFileName(frameIndex)` produces 1-indexed `frame_000001.png`; calling `renderer.prepare()` after `renderScene()` reset cache stats to 0 before inspecting evictions. | Added `peakCacheSize`/`lastCacheStats` persistence in `DeterministicRenderer._perf` before unmount and aligned test file assertions cleanly (`m9_3_render_acceptance.test.mjs`). |
| Studio E2E `page.goto(..., { waitUntil: 'networkidle' })` 30s hang | **Test Setup Issue** | Studio opens persistent SSE `/api/events` `EventSource`, preventing Playwright `networkidle` settlement. | Changed test navigation wait to `domcontentloaded` + `waitForFunction`. |

---

## 3. Character Integrity & Environment Verification

- **`CHAR_HARUTO` Integrity (`auditCharacterPack('./vault', 'CHAR_HARUTO')`):** `valid: true`, `completeForFullRigging: true`, `originals: 6`, `turnarounds: 4`, `expressions: 7`, `parts: 19`, `poses: 7`, `atlases: 5`, `missingFiles: 0`, `hashMismatches: 0`.
- **No Unrelated Edits:** External SDXL project and `CHAR_HARUTO` artwork remain untouched; zero new npm packages or Python environments installed.

---

## 4. Remaining Limitations

1. **Software WebGL (SwiftShader) Baseline:** `DeterministicRenderer` launches Chromium with `--use-gl=angle --use-angle=swiftshader`. Hardware GPU rendering (RTX 3050 Vulkan/ANGLE backend) remains deferred per the approved M9 roadmap.
2. **SVG Cel Rasterization on Node Canvas2D:** Inline `svg_groups` switching is fully executed in Chromium DOM (`DOMParser` + `switchDomSvgCelGroup`) and string transformation (`renderSvgMarkupForCel`), whereas pure Node Canvas2D mocks without DOM require pre-rasterized image entries in `imageMap`.
3. **UI Right Dock Scroll Density at 900px Height:** When viewing the Studio X-Sheet tab on `1440×900`, the exposure editor and sequence importer sit above `.xs-table-wrap` (`max-height: 210px`), showing the top exposure rows directly with vertical scroll for frames 1–23.
4. **Haruto Test Clip Scope:** `haruto_cel_val` validates X-sheet cel-switching, exposure cadences (`2s`/`3s`), external Vault URI loading, and seek determinism using Haruto's approved standalone poses—it is **not** a hand-drawn 24-frame action breakdown.
