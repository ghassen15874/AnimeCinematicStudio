# M9.3 IMPLEMENTATION PLAN — FRAME-BY-FRAME CEL ENGINE & X-SHEET SYSTEM

**Project:** `AnimeCinematicStudio`
**Prerequisite Status:** `M9.1 COMPLETE` + `M9.2 ACCEPTED WITH WARNINGS (CHAR_HARUTO 19/19 Parts, 5 Atlases)`
**Execution Gate:** **STOP — DO NOT BEGIN M9.3 IMPLEMENTATION UNTIL EXPLICIT USER `GO`.**

---

## 1. M9.3 Prerequisites (Stabilization Fixes Integrated into Phase 3A)

Based on [M9_3_READINESS_AUDIT.md](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/M9_3_READINESS_AUDIT.md), the following 3 foundational prerequisites must be addressed as part of M9.3 before multi-frame X-sheet rendering can run deterministically:

1. **Sliding-Window Bounded Preloader (`engine/assets/runtime-loader.js` + `engine/renderer/deterministic-renderer.js`):**
   - Pass `maxCacheEntries: DEFAULT_CEL_LRU_CAPACITY` cleanly through `DeterministicRenderer.prepare()` -> `mountHybridStage()`.
   - Add `pinAsset()` on static scene BGs/FGs and add `ensureWindowReady(activeKeys, lookaheadKeys)` to `AssetReadinessManager` so sequences longer than `24` frames stream cleanly without overflowing memory or failing upfront `ensureAllReady()`.
2. **Vault URI Resolution (`engine/renderer/deterministic-renderer.js`):**
   - Add optional `vaultRoot` config + `/__vault__/` route serving (`isUnderRoot` confined cleanly) so scenes can reference `CHAR_HARUTO` Vault cels/atlases directly without duplicating artwork files.
3. **Synchronous Ready Guard on Cel Frame Swaps (`engine/composition/browser-stage.js`):**
   - Support dynamic `celAssetId` / `celSrc` per frame driven from already-decoded `AssetReadinessManager` `readyRec` handles (`COMPLETE + naturalWidth > 0`) so frame-by-frame PNG swaps never trigger unawaited async decode races.

---

## 2. Proposed Architecture & Incremental Phases (`M9.3A` – `M9.3E`)

### Phase 3A — Schemas & X-Sheet Exposure Compiler (`schemas/schemas.js`, `engine/animation/cel-sheet.js`)
- Add additive strict schemas cleanly in `schemas/schemas.js`:
  - `xsheet`: `{ trackId, fps: 24|30|60, loopMode: 'once'|'clamp'|'loop'|'ping_pong', exposures: [{ startFrame?, holdFrames, cadence: 1|2|3, keyRole: 'key_pose'|'breakdown'|'inbetween'|'smear'|'hold', drawingId, mode?: 'cel'|'atlas'|'svg_cel', hitstopFrames?, pivotOverride?, offsetOverride? }] }`.
  - Optional `xsheet` property + `celSequence` (`assetIds[]` / `frameMap{}` / `pattern`) on `Compositor2D` layer schema & `shot` layers (`cel_sequence` added cleanly to `SUPPORTED_TYPES`).
- Build `engine/animation/cel-sheet.js`:
  - `compileXSheet(xsheetSpec)`: validates zero negative durations, monotonic exposure intervals, integer `holdFrames >= 1`, `cadence` alignment, and optional `hitstopFrames` expansion.
  - `resolveXSheetAtFrame(compiled, frameIndex)`: deterministic integer-frame lookup returning `{ drawingId, exposureIndex, cadence, keyRole, isSmear, hitstopActive, localExposureFrame, holdFrames }`.
  - Supports **mixed `1s` / `2s` / `3s` anime timing** inside a single shot (e.g., `2s` anticipation -> `1s` smear -> `3f` hitstop hold -> `2s` settle).

### Phase 3B — Vault / Pipeline Bridging & Sliding-Window `LRU(24)` Streaming
- Implement Vault binding helper resolving `CHAR_HARUTO` `poses` / `expressions` / `atlases` directly into scene compositions + `DeterministicRenderer` `/__vault__/` route confinement.
- Wire sliding-window `ensureWindowReady([frame - 2 .. frame + 4])` inside `DeterministicRenderer` frame capture loop so sequences up to 200+ frames never exceed `24` cached decoded cel images concurrently.

### Phase 3C — Compositor2D, Inline `<svg>` Cel Support & `browser-stage.js` Integration
- Extend `Compositor2D.addLayer()` / `evaluateLayers()` (`engine/render2d/compositor-2d.js`) to support `type: 'cel_sequence'` and X-sheet evaluation:
  - Resolving `drawingId` -> `atlasRect` (when backed by `spriteAtlas`) OR `drawingAssetId` (when backed by discrete transparent PNG files) OR `svgCelId` (when backed by inline sanitized `<svg>` vector sheet).
- Add sanitized inline `<svg>` cel group switching (`engine/animation/svg-cel.js` + `browser-stage.js` `.acs-svg-cel-host`) toggling `<g data-cel-id="...">` visibility cleanly at arbitrary resolution while enforcing `media-inspector.js` security rules (`<script>`, `<foreignObject>`, `on*`, external URLs blocked).
- Keep identical semantic `drawingId`, `keyRole`, `isSmear`, `exposureCadence`, `atlasRect` outputs across Canvas2D and Chromium DOM (`getStageAudit()`).

### Phase 3D — Four-Tier Automated Verification (`tests/m9/m9_3_*.test.mjs`)
1. **Unit Tests (`tests/m9/m9_3_unit.test.mjs`):**
   - `xsheet` schema validation & invalid input rejection (`holdFrames <= 0`, `cadence = 4`, empty exposures, missing `drawingId`).
   - Exact boundary math on `1s`/`2s`/`3s` holds, `loop`/`ping_pong`/`clamp`, `hitstopFrames` insertion, smear detection, and zero off-by-one transition frames.
   - Sliding-window `LRU(24)` eviction simulation over a `60`-frame loose sequence verifying pinned BGs never evict and decoded cel count stays strictly `<= 24`.
2. **Chromium Integration & Determinism Test (`tests/m9/m9_3_render_acceptance.test.mjs`):**
   - Use **real prepared `CHAR_HARUTO` Vault artwork** (`poses_atlas.png` + discrete transparent `poses/*.png` + optional clean smear/vector overlay) inside an actual scene with a `24 FPS` 2.5D camera pan over `"THE LAST LIGHT"` skyline/rooftop plates (`static_plate` + `cel_sequence`!).
   - Verify non-sequential seek determinism (`seekFrame(12) -> seekFrame(30) -> seekFrame(12)` PNG byte-identical), hitstop freeze exact duplicate frames on impact interval, Canvas2D vs DOM parity, and inline `<svg>` cel group switching.
3. **Perf & Memory Telemetry:** Measure average `ms/frame` at `640×360` and `1280×720`, `AssetReadinessManager` cache hit/eviction stats, peak Node RSS/heap, and `nvidia-smi` baseline cleanly.
4. **Visual-Quality Acceptance:** Extract PNG frames (`key_pose`, `breakdown`, `smear`, `hitstop`, `settle`) and inspect visually via `read_file` to verify clean alpha edges, coherent silhouettes, crisp `2s` timing contrast vs smooth `1s` camera pan, and zero blank/unready frame flashes.
5. **Regression Gate:** Complete `npm run test:all` + `m9_1` + `m9_2` + `m9_3` passing with zero skipped or weakened tests.

---

## 3. Risks & Hardware Constraints Specific to M9.3

1. **Inline PNG Image Switching Flash in Chromium (`High`):** Swapping `<img src>` dynamically without explicit pre-decoded handle guarantees causes blank captures on fast seeks. *Mitigation:* enforce `ensureWindowReady()` prior to `stage.seek()` + pool swap pre-decoded `HTMLImageElement` nodes.
2. **Loose `2K/4K` Cel Memory Pressure (`High` on 16 GB RAM / 4 GB VRAM):** 60 uncropped 4K RGBA bitmaps exceed 2 GB quickly. *Mitigation:* enforce `pinned: true` only for BGs/FGs, `LRU(24)` strict cap + explicit `.close()` release on loose cel frames, and recommend packed `<= 2048×2048` `SpriteAtlas` sheets wherever sequence length fits.
3. **CPU SwiftShader Render Time (`Medium-High`):** At measured `~950–1050 ms/frame` (`1280×720`), keep automated M9.3 test renders compact (`16–36` frames at `640×360` or brief `1280×720` samples) and do not block functional CI on full episode lengths before `M9.6` GPU verification.
4. **Disc Space (`28 GiB` free):** Temporary frames generated by tests must be auto-cleaned or kept strictly small (`previews/m9_3_acceptance/` <= a few MB).

---

## 4. Boundaries (Strictly Preserved)
- **M9.3 does NOT implement:** 2D skeletal bone FK/IK trees (`M9.4`), Canvas2D LBS deformable triangle meshes (`M9.4`), sclera/eyelid facial rigging (`M9.5`), phoneme/viseme lip-sync (`M9.5`), multi-character interactions (`M9.6`), hardware Vulkan GPU Chromium probing (`M9.6`), or episode batch orchestration (`M9.7`).
- **Awaiting explicit user `GO` before starting Milestone 9.3 implementation.**
