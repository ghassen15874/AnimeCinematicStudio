# M9.4 Readiness Report — Post-M9.3 Architecture & Prerequisites Assessment

**Assessment Basis:** Verified post-M9.3 codebase (`engine/animation/cel-sheet.js`, `engine/animation/svg-cel.js`, `engine/assets/character-vault.js`, `engine/render2d/compositor-2d.js`, `engine/composition/browser-stage.js`, `engine/renderer/deterministic-renderer.js`, `studio/server/studio-server.js`) and `49 / 49` passing tests (`task-2583`).

---

## 1. Confirmed Prerequisites Ready for M9.4 (2D Skeletal Rigging System)

| Requirement for M9.4 | Current M9.3 Status | Evidence / Component |
|---|---|---|
| Complete separated character body-part artwork (19 parts w/ overlap & pivots) | **READY** | `vault/characters/CHAR_HARUTO/` verified `valid: true`, `completeForFullRigging: true`, 19 parts (`missingFiles: 0`, `hashMismatches: 0`). |
| Deterministic external Character Vault asset resolution | **READY** | `/__vault__/` route & `vault://` URI confinement verified with traversal and symlink escape rejection. |
| Integer-frame deterministic anime timing (`1s/2s/3s`, stepped/Bezier) | **READY** | `timeline.js` + `cel-sheet.js` evaluate integer frame indices identically on arbitrary out-of-order seeks. |
| Bit-exact Chromium frame capture with Canvas2D plane rasterization | **READY** | `browser-stage.js` Canvas2D raster mode eliminates Chromium `<img>` tile cache jitter (`diffPixels: 0`). |
| Bounded memory cache for frame sequences + pinned parts | **READY** | `AssetReadinessManager` preserves pinned parts/backgrounds and enforces `maxCacheEntries` LRU eviction. |
| Authoritative Studio UI dock + `scene.json` persistence pattern | **READY** | `/api/xsheet` & `/api/xsheet/mutate` establish clean schema-validated single-source-of-truth editing flow. |

---

## 2. Gaps to Build in Milestone 9.4 (Not Yet Implemented)

1. **Bone Hierarchy & Transform Solver (`engine/rig/`):** Parent-child forward kinematics (`FK`) transform trees, pivot offsets, bind pose vs frame pose evaluation, Z-order bone layering overrides, and deterministic interpolation on keyframes (`linear` / `cubic_bezier` / `stepped` / `hold`).
2. **2-Bone Analytical IK & Constraints:** Angle limits, pole flipping control, and foot-locking helpers for walk/run ground contact.
3. **Part-Level Attachment & Socket Resolution:** Mapping `CHAR_HARUTO` part pivots and attachment sockets from `character.json` into rig bone slots, supporting hybrid **rigged body + cel/expression swaps** (swapping eye/mouth/hand cel sprites on top of rigged head/wrist bones cleanly).
4. **Rig Schema Extensions:** Additive `rig_definition` and `rig_animation` schemas cleanly integrated alongside M9.3 `cel_xsheet` without invalidating M1–M9.3 scenes.
5. **Rig Verification Harness:** Full-body articulated Haruto test rig rendered through `DeterministicRenderer` verifying continuous joint rotation without exposed shoulder/elbow/knee gaps.

---

## 3. Verdict

**`M9.3 COMPLETED — M9.4 READY`**  
Await explicit user `GO` authorization before starting Milestone 9.4.
