# M9.3 Test & Validation Report

**Execution Date:** 2026-12-31  
**Environment:** Node.js `v22.22.0`, `/usr/bin/chromium` (SwiftShader ANGLE), RTX 3050 Laptop GPU (`4096 MiB` total / `8 MiB` used / `3891 MiB` free during idle), ~28 GiB disk free.

---

## 1. Execution & Task Log Reconciliation

During M9.3F Chromium acceptance hardening, the following test runs were executed in `AnimeCinematicStudio/`:

| Task ID | Command | Outcome | Root Purpose / Reconciliation |
|---|---|---|---|
| `task-2461` | `node tests/m9/m9_3_render_acceptance.test.mjs` | Cancelled (hung after Test 3 30s timeout) | First Chromium acceptance run surfaced `cap.qc.status` vs `cap.qc.passed` mismatch in Test 1, missing `renderer.dispose()` inside `finally`, and `networkidle` hang against `/api/events` SSE in Test 3. |
| `task-2476` | `node tests/m9/m9_3_render_acceptance.test.mjs` | Cancelled (Test 3 timed out at 31.4s) | Fixed `cap.qc.status` and `domcontentloaded`, confirming Test 1 (`diffPixels=7311` seek jitter), Test 2 (`renderScene` field names), and Test 3 timeout persisted cleanly in logs (`task-2476.log`). |
| `task-2484` | `node --test-reporter=spec tests/m9/m9_3_render_acceptance.test.mjs` | Cancelled | Attempted unfiltered reporter run; replaced immediately with targeted inline Node diagnostics (<4s) to isolate each stack trace. |
| `task-2495` | `node --test-name-pattern="CHAR_HARUTO POSE CEL TEST" tests/m9/m9_3_render_acceptance.test.mjs` | Cancelled | Isolated Test 1 cleanly prior to adding `finally { if (renderer) await renderer.dispose(); }`. |
| `task-2500` | `node tests/m9/m9_3_render_acceptance.test.mjs` | Exited 1 (38s) — **0/3 pass** | Produced full stack traces for all 3 failures: (1) Test 1 line 204 SHA mismatch (`f866...` vs `8ecd...`), (2) Test 2 line 320 `ENOENT frame_000000.png`, (3) Test 3 line 435 `btn-xs-duplicate` timeout (API `500`: `handle.sceneDir` undefined + `shots[0].xsheet` ignored). |
| `task-2556` | `node tests/m9/m9_3_render_acceptance.test.mjs` | Exited 1 (39s) — **1/3 pass** | After `<canvas>` cel fix + `frame_000001.png` + `shot.xsheet` lookup: Test 1 **PASSED** (`diffPixels=0`!); Test 2 failed on line 333 (`evictions=0` caused by resetting cache via second `prepare()` before inspection); Test 3 timed out on line 443 (`btn-xs-duplicate` still hitting `handle.sceneDir`). |
| `task-2571` | `node tests/m9/m9_3_render_acceptance.test.mjs` | Exited 0 (11s) — **3/3 pass** | After fixing `handle.dir` (`studio-server.js`) and persisting `peakCacheSize` / `lastCacheStats` (`deterministic-renderer.js`): all 3 Chromium acceptance & UI tests passed. |
| `task-2583` | `m9_3_unit` + `m9_3_render_acceptance` + `m9_1_unit` + `m9_1_render_acceptance` + `m9_2_vault_prep` + `npm run test:all` | Exited 0 (100s) — **49/49 pass** | Authoritative post-final-edit full suite run across all 19 suites with zero failures and zero skips. |

---

## 2. Final Passing Test Matrix (`task-2583`)

Total observed across full post-edit verification (`task-2583`, exit code `0`): **`49 / 49` tests passing across `19` suites (`0` failed, `0` skipped)**.

| Suite | Tests Passed | Duration | Scope Covered |
|---|---:|---:|---|
| `tests/m9/m9_3_unit.test.mjs` | 6 / 6 | 398 ms | M9.3A schemas/timing/edit, M9.3B 36-frame sliding window (`maxCacheEntries=8`), M9.3C Vault URI/symlink/HTTP confinement, M9.3D SVG sanitization & switcher |
| `tests/m9/m9_3_render_acceptance.test.mjs` | 3 / 3 | 20,334 ms | Chromium Haruto Vault cel-switching + SVG `<g data-cel-id>` + seek determinism; 30-frame PNG bounded LRU (`maxCacheEntries=12`); Studio X-Sheet UI E2E |
| `tests/m9/m9_1_unit.test.mjs` | 4 / 4 | 97 ms | M9.1 schemas, stepped/hold/cubic Bezier timing, 2D hooks, bounded LRU |
| `tests/m9/m9_1_render_acceptance.test.mjs` | 1 / 1 | 3,837 ms | Chromium sprite atlas Canvas2D/DOM parity (`16` LRU evictions) |
| `tests/m9/m9_2_vault_prep.test.mjs` | 3 / 3 | 4,686 ms | Matte/defringe/atlas prep, Vault integrity, `CHAR_HARUTO` + Studio UI preview |
| `npm test` (8 suites: M2–M6 Node) | 23 / 23 | ~1.2 s | Core foundation, binary asset inspection, 2D, 2.5D, WebGL lifecycle, composition, QC, EDL/transitions/audio |
| `npm run test:browser` (6 suites: M4–M8 Chromium/FFmpeg) | 9 / 9 | ~70 s | Browser WebGL, DeterministicRenderer E2E, AV sync E2E, H.264/H.265 export + QC, Studio Workspace E2E, Quality Benchmarks |
| **TOTAL** | **49 / 49** | ~100 s | **All 19 suites passing after final source edits** |

---

## 3. Bounded Cache & Seek Determinism Telemetry (`task-2583`)

- **Haruto Pose Cel-Switching Chromium Render (`640×360`, 24 FPS):**
  - `6` frames prepared + rendered (frames `0, 3, 5, 8, 11`, repeat `5`) in `5,092.4 ms`, peak RSS `132.23 MiB`.
  - Out-of-order seek (`frame 5` before and after `frame 8` & `frame 11`): bit-identical PNG SHA-256 (`0` differing pixels).
  - SVG `<g data-cel-id>` exclusive switch verified (`f0: ['fx_aura_1']`, `f3: ['fx_aura_2']`).
- **30-Frame Discrete PNG Sliding-Window Render (`320×180`, `maxCacheEntries: 12`, `lookaheadFrames: 2`):**
  - `prepare('SC001')` deferred unpinned future cel PNGs (`pending >= 18`).
  - Full 30-frame render QC: `status: 'pass'`, `completedCount: 30`.
  - Observed cache stats (`seq.performance.lastCacheStats`): `hits: 90`, `misses: 31`, `evictions: 19`, `loads: 31`, `failures: 0`, `prefetches: 29`, `canceledPrefetches: 0`, `size: 12` (never exceeded `12`), `pinnedCached: 1` (BG remained pinned throughout), `unpinnedCached: 11`, `estimatedBytes: 2,764,800` (`2.637 MiB`), `hitRate: 0.7438`.
  - Random-seek parity after re-prepare (`25 -> 14 -> 0 -> 29 -> 0`): live `f0` & `f14` RGBA hashes matched saved `frame_000001.png` & `frame_000015.png`; repeated seek to `0` matched bit-for-bit.

---

## 4. Visual Evidence Inspected

All rendered PNG outputs in `previews/m9_3_acceptance/` were opened and inspected directly:
- `previews/m9_3_acceptance/haruto_cel_f00_stand.png`: Haruto standing pose (`vault://CHAR_HARUTO/poses/standing.png`) composited cleanly with cyan SVG ring (`fx_aura_1`) and transparent alpha background boundaries.
- `previews/m9_3_acceptance/haruto_cel_f05_run.png`: Haruto running pose (`vault://CHAR_HARUTO/poses/running.png`) composited cleanly with gold SVG diamond (`fx_aura_2`) and zero stale cyan circle artifact.
- `previews/m9_3_acceptance/haruto_cel_f11_action.png`: Haruto dynamic action pose (`vault://CHAR_HARUTO/poses/dynamic_action.png`) cleanly rendered (SVG aura clip had natural duration 6f and exited cleanly as specified).
- `previews/m9_3_acceptance/studio_xsheet_ui.png`: Live Studio UI at `1440×900` showing **X-Sheet** dock open with clip `CLIP_POSES (2s, 6f)`, updated exposure duration `4`, Vault URI `vault://CHAR_HARUTO/poses/...`, **Loop** checked, toast `Duplicated CLIP_POSES (shared assets)`, and Center Monitor displaying live rendered Haruto Frame `1` (`F00001 | 00:00:00:01`).
