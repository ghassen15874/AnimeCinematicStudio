# MILESTONE_3_5_REPORT.md — Production Hardening & Reliability

**Status:** Implemented & Verified (`2026-12-30`)  
**Workspace:** `/home/kali/Desktop/DIscover Room/AnimeCinematicStudio`  
**External Dependencies Added:** `0` (`three` NOT installed; external repos untouched).

---

## Summary of Hardening Fixes Applied

### P0 — Critical Safety, Binary Integrity & Timeline Correctness
1. **Final-Frame Boundary & Precision Math ([engine/timeline/timeline.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/timeline/timeline.js)):**
   - Fixed `resolveShotAtTime(tSec)` so `tSec === sceneDoc.duration_sec` and `[duration_sec - 1e-7, duration_sec + 1e-6]` cleanly resolve the final shot (`progress = 1`, `frameIndex = totalFrames - 1`), while out-of-range times (`< 0` or `> duration_sec + 1e-6`) return `null`.
2. **PNG CRC-32, Decompression Cap & Filter 0..4 Alpha Decoding ([engine/assets/media-inspector.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/assets/media-inspector.js)):**
   - Verified IEEE 802.3 CRC-32 on `IHDR` before reading dimensions and on every subsequent PNG chunk (`PLTE`, `tRNS`, `IDAT`, `IEND`).
   - Added bounded IHDR dimensions (`<= 32768px`, `<= 67,108,864` px) and bounded `zlib.inflateSync(..., { maxOutputLength })` (`<= 64 MiB`).
   - Implemented full PNG scanline unfiltering (`0=None`, `1=Sub`, `2=Up`, `3=Avg`, `4=Paeth`) for 8-bit non-interlaced RGBA (`colorType 6`) & Grayscale+Alpha (`colorType 4`).
3. **JPEG Truncation & Progressive `SOF` Support (`parseJpeg`):**
   - Verified presence of both `SOS` (`0xDA`) and `EOI` (`0xFF 0xD9`), plus `SOF` markers `0xC0..0xC3`, `0xC5..0xC7`, `0xC9..0xCB`, `0xCD..0xCF`.
4. **WAV Invalid Header Guard (`parseWavFromFd`):**
   - Guarded `sampleRate`, `channels`, `bitsPerSample`, `byteRate`, and `dataSize` strictly `> 0`, verified full `data` payload falls within file length, and skipped PCM data via file-descriptor seek without allocating large WAVs into heap.
5. **SVG Security Sanitization (`parseSvg`):**
   - Blocked `<script>`, `<!DOCTYPE>`/`<!ENTITY>`, `<foreignObject>`, inline DOM `on*` handlers, `javascript:` URIs, and external `http://`/`https://`/`//` URLs before future Chromium mounting.
6. **Scene & Asset Traversal / Symlink Protection ([scene-manager.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/core/scene-manager.js), [asset-registry.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/assets/asset-registry.js)):**
   - Added `assertValidSceneId()` and `resolveSceneDir()` to `registerScene()`, `loadScene()`, `addShotToScene()`, and `linkAssetToScene()`.
   - Updated `resolveProjectFile()` to validate `fs.realpathSync()` containment inside canonical `projectRoot`.

### P1 — Isolation, Recovery, Deduplication & Auditing
1. **Recursive Timeline Immutability ([fs-utils.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/core/fs-utils.js)):** Applied `deepFreeze()` recursively to the compiled `timeline` object, `slots[]`, and each `slots[i]` wrapper.
2. **Duplicate `shot_id` Rejection:** Enforced unique `shot_id` in both `validateDocument('scene')` and `buildSceneTimeline()`.
3. **Canonical Deduplication Health Check:** `registerAsset(..., { reuseIfDuplicate: true })` now rejects reuse if the canonical record is `rejected`, missing from disk, corrupt, or has drifted SHA-256 (`CANONICAL_ASSET_UNHEALTHY`).
4. **Atomic Writes & Process-Level Multi-File Rollback (`atomicWriteJson`, `commitJsonBatch`):** Staged temp-file + POSIX `renameSync` writes with in-memory snapshot rollback across `scene.json`, `asset_manifest.json`, and `scenes/SCnnn/assets.json` inside `linkAssetToScene()`.
5. **Bidirectional `auditAssets()`:** Added `brokenShotReferences`, reverse `danglingSceneAssetRefs` (scanning `shots[].asset_refs` and `scenes/SCnnn/assets.json`), `symlinkEscapes`, and non-destructive `unregisteredAssetFiles` discovery; synced `sha256`, `transparency`, and `approval_status` into `scenes/SCnnn/assets.json`.
6. **Strict `approveAsset()` & Streaming SHA-256:** Strict `decision` enum (`approved`/`rejected`), resolution gating across all raster visual categories, and fixed `64 KB` chunked `streamSha256()`.

### P2 — Schemas, Interpolation, WebP & Gaps
1. **Strict Schema Enforcement ([schemas/schemas.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/schemas/schemas.js)):** Enabled `additionalProperties: false` on core contracts, `uniqueItems: true` on reference arrays, duplicate ID validation in scripts/storyboards/visual bibles, and removed unparsed audio/data formats (`flac`, `mp3`, `json`) so schema and inspector agree cleanly.
2. **Keyframe Immutability & Integer PRNG (`timeline.js`):** Cloned keyframe objects via `structuredClone()`, merged union keys, and replaced `Math.sin` with 32-bit integer SplitMix32 hashing.
3. **WebP Minimum Size & Container Fix (`parseWebp`):** Fixed false rejection of valid `< 30`-byte standalone `VP8L` files (`>= 20` RIFF header + chunk length check) and verified `VP8X` container sub-chunks cleanly.
4. **Timeline Contiguity (`SHOT_GAP`):** Enforced zero unaddressed timeline gaps by default (`{ allowGaps: false }`).

---

## Remaining Limitations (Documented Honestly)
1. **Multi-File Atomic Rollback Scope:** `commitJsonBatch()` provides process-level in-memory rollback when JS/validation/filesystem errors happen cleanly inside Node; true crash/power-loss multi-file ACID across 3 separate JSON files without SQLite/WAL is not guaranteed if `SIGKILL` or power failure strikes mid-rename between file 2 and file 3 (though each single JSON file rename itself uses temp + atomic POSIX `renameSync`).
2. **Interlaced (`Adam7`) PNG Pixel Alpha:** `parsePng()` validates `IHDR`, CRC-32, and `tRNS`/`colorType` metadata accurately for interlaced PNGs, setting `variableAlphaDetected: null` rather than implementing 7-pass Adam7 pixel de-interlacing.
3. **Audio Formats Beyond WAV:** Only uncompressed PCM WAV (`RIFF/WAVE`) is currently parsed and permitted by schema (`flac`/`mp3` parsing intentionally deferred until Audio Milestone 6).
4. **SVG Static Validation Only:** Regex-based static checks block known dangerous tags/URIs cleanly; full XML parser canonicalization is deferred if arbitrary untrusted third-party SVGs are ever imported.
