# TEST_RESULTS.md — Cumulative Verification Results (Milestones 2 through 8)

**Execution Timestamp:** `2026-12-30`  
**Command:** `cd "/home/kali/Desktop/DIscover Room/AnimeCinematicStudio" && npm run test:all`  
**Runtime:** Node.js `v22.22.0` + `/usr/bin/chromium` (`150.0.7871.181`) + `ffmpeg 7.0.2-static`

---

## Executed Test Suites (`32 / 32` Passing, `0` Failed, `0` Skipped)

| Suite | File | Scope | Passed / Total |
|---|---|---|---|
| Milestone 2 & 3.5 Foundation | `tests/foundation.test.mjs` | Project schemas, scene isolation, deepFreeze, 24fps boundaries, gaps, keyframes | `4 / 4` |
| Milestone 3 & 3.5 Assets | `tests/asset-management.test.mjs` | PNG CRC/filters/tRNS, JPEG, WebP VP8/VP8L/VP8X, WAV, SVG security, symlinks, audit | `3 / 3` |
| Milestone 4.5 — 2D & Readiness | `tests/render2d/render2d.test.mjs` | Aspect-preserving `cover`/`contain`/`native`, `drawImage` + local masks, `AssetReadinessManager` & `AssetError` | `3 / 3` |
| Milestone 4.5 — 2.5D & Camera | `tests/render25d/render25d.test.mjs` | Optical perspective parallax, resolution-independent yaw/pitch (`1080p` vs `4K`), unified DOF (`focalLength=50`), culling & impulse shake | `3 / 3` |
| Milestone 4.5 — WebGL Lifecycle | `tests/webgl/webgl-lifecycle.test.mjs` | GPU texture deduplication, partial-init `WEBGL_lose_context` cleanup, `webglcontextlost`/`restored`, Canvas2D fallback | `2 / 2` |
| Milestone 4.5 — Hybrid Composition | `tests/composition/composition.test.mjs` | All 10 effects + `camera_shake` impulse eval, readiness barrier, per-shot `EffectsEngine` caching, scene isolation | `2 / 2` |
| Milestone 5 — QC & Output Manager | `tests/qc/qc-output.test.mjs` | Black vs dark cinematic frames, empty/transparent/corrupt/dimension checks, duplicate/frozen/discontinuity detection, overwrite guard, SHA-256 resume | `3 / 3` |
| Milestone 6 — EDL, Transitions, Audio & Sync | `tests/editing/edl-transitions-audio.test.mjs` | Multi-scene EDL placement/trimming/errors, all 9 transitions + endpoints + depth map + zero black dips, WAV 48kHz validation, mute/solo/fades, 2000-samples/frame sync | `3 / 3` |
| Milestone 4.5 — Browser Visual & WebGL | `tests/webgl/browser-webgl.test.mjs` | Live Chromium BG PNG + Hero PNG + FG SVG hydration, `ASSET_NOT_READY`, RGB pixels, deterministic PNG seeks, resize, disposal | `1 / 1` |
| Milestone 5 — Deterministic Renderer E2E | `tests/renderer/renderer-e2e.test.mjs` | Missing disk asset fail-fast, bit-identical non-sequential PNG captures, multi-pass FBO (`3` passes), interrupt/resume, `640x360` / `1280x720` / `1920x1080` benchmarks | `3 / 3` |
| Milestone 6 — A/V Sync Chromium E2E | `tests/editing/av-sync-e2e.test.mjs` | Multi-scene `SC001 -> cross_dissolve(4f) -> SC002` + 48 kHz multi-track WAV (`DLG`, `SFX`, `BGM`), blended transition pixel proof, QC `pass`, 1-context cleanup | `1 / 1` |
| Milestone 7 — FFmpeg Production Export & QC | `tests/export/production-export.test.mjs` | Codec probe, 4K safety cap, interrupted H.264 resume (`640x360`), H.265 (`1280x720`), `ffprobe`/`blackdetect`/`volumedetect` QC, negative black/missing-audio rejection | `1 / 1` |
| Milestone 7 — Studio Workspace Chromium E2E | `tests/studio/studio-workspace-e2e.test.mjs` | Live desktop UI load, project metadata save, frame stepping (`48 kHz` sync), EDL transition edit, track mute, quality change, UI-triggered MP4 export + QC PASS | `1 / 1` |
| Milestone 8 — Visual Fidelity & Benchmarks | `tests/benchmarks/quality-benchmark.test.mjs` | Linear-light premultiplied blending (`[176,143,169]` vs `[120,120,125]`), damped shake, `CINEMATOGRAPHY_PRESETS`, Hero/Sky DOF separation (`2.213` vs `0.234`), BT.709 `640x360` & `1280x720` H.264 benchmarks | `2 / 2` |

---

## Environment, Disk & Dependencies
- **Dependencies:** Only pinned `three@0.188.0`; zero new npm or Python packages added; existing `/home/kali/.local/bin/ffmpeg` (`7.0.2-static`) and `/usr/bin/chromium` reused cleanly.
- **External Repos Modified:** `0` (`html-anime`, `html-video`, `ArcReel`, `Qwen-SVG` untouched).
