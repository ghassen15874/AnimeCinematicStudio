# MILESTONE 9.0 — RISK ASSESSMENT & HARDWARE GOVERNANCE

**Document Revision:** `v2.0 (Design Revision — Pre-M9.1)`
**Hardware Profile:** RTX 3050 Laptop (`4096 MiB` VRAM), Intel i5-11320H (`4 cores / 8 threads`), `16 GB` system RAM (`~6.5–8.0 GB` typical free headroom), `~30 GB` free NVMe storage.
**Measured Baseline ("THE LAST LIGHT"):** `2,550.78 ms/frame` (`0.39 FPS`) at `1280×720` under CPU SwiftShader WebGL (`8 MiB` VRAM used on RTX 3050); `362 MB` project size for 15s (`360` PNG frames).

---

## Revision Summary (`v1.0 -> v2.0`)
- Added **Silent GPU Fallback / Fake Flag Risk (`R1b`)**: documented why passing `--use-angle=vulkan`/`egl` flags in Playwright never proves GPU execution without explicit `UNMASKED_RENDERER_WEBGL` inspection & `nvidia-smi` telemetry.
- Added **Lip-Sync Accuracy / Linguistic Risk (`R5b`)**: explicitly eliminated reliance on raw RMS/spectral amplitude heuristics as phoneme recognition across Arabic, English, and Japanese.
- Updated **Vault & Prep Sequencing Risk (`R6`)**: resolved by moving Character Vault + Prep ahead of animation/rigging (`M9.2` -> `M9.3`/`M9.4`).
- Separated **Test Suite Contamination Risk (`R8`)**: decoupled performance/GPU benchmarks cleanly from functional CI pass/fail gates.

---

## 1. Risk Register & Technical Mitigations

| ID | Risk | Severity | Likelihood | Failure / Bottleneck Mechanism | Engineered Mitigation |
|---|---|---|---|---|---|
| **R1a** | **CPU SwiftShader Episode Bottleneck** | **Critical** | High | Rendering a 22-min episode (`31,680` frames) at measured `2.55s/frame` takes **~22.4 hours** per pass on CPU; rapid scene iterations become unworkable. | Provide verified `gpuBackend: "hardware"` rendering path (`M9.6`) + fast canvas capture option + `shotInputHash` dirty-shot incremental skipping (`M9.7`). |
| **R1b** | **Silent Software Fallback Under "Hardware" Chromium Flags** | **High** | High | Linux headless Chromium frequently ignores Vulkan/EGL flags and falls back silently to `SwiftShader`/`llvmpipe`, producing misleading benchmarks or wasting 20h on CPU. | `probeGpuBackend()` inspects `WEBGL_debug_renderer_info` (`UNMASKED_RENDERER_WEBGL`) BEFORE frame 0; rejects `SwiftShader`/`llvmpipe` when `strictHardwareGpu: true`, logs driver diagnostics, and validates actual RTX 3050 VRAM/utilization via `nvidia-smi`. |
| **R2** | **4 GB VRAM & 16 GB RAM OOM on Multi-Character / Cel Sequences** | **High** | Medium-High | Uncropped 4K character sheets + 60-frame cel PNG sequences + OS desktop VRAM overhead (`~150–350 MB`) overflow `4096 MiB` VRAM or OOM 16 GB RAM. | Enforce `<= 2048×2048` working character atlases (`<= 48 MB` per 3-char shot); `LRU(24)` decoded cel sequence streaming in `AssetReadinessManager`; strict `MAX_ACTIVE_WEBGL_CONTEXTS = 1`; `disposeBetweenShots: true`. |
| **R3** | **30 GB NVMe Disk Exhaustion Across Full Episodes** | **High** | Medium-High | Uncompressed PNG frames (`~1 MB/frame` at 720p, `~2.5–4 MB/frame` at 1080p) across `31,680` frames require **31–120 GB**, exhausting remaining `30 GB` NVMe space! | Require `< 5 GB` free `statfsSync` preflight check before batch jobs; encode & QC verified scene/act video segments sequentially and prune verified intermediate raw PNGs cleanly when `cleanIntermediatePngsAfterVerifiedEncode: true`. |
| **R4** | **Paper-Doll Animation Stiffness** | **High** | High | Relying solely on rigged rigid limb rotations looks mechanical/Flash-like on turns, foreshortening, and fast combat actions. | Combine `M9.3` first-class frame-by-frame X-sheets (`1s/2s/3s`, smears, key poses/in-betweens) directly with `M9.4` LBS mesh skinning + hybrid per-frame `rig <-> cel` switching inside every character timeline. |
| **R5a** | **Determinism Loss in Secondary Cloth/Hair & Blinks** | **High** | Medium | Frame-delta Verlet physics or unseeded `Math.random()` breaks `seek(1.5) -> seek(3.25) -> seek(1.5)` bit-identity. | Closed-form seeded harmonic wave chains (`f(seed, boneIdx, t)`) or pre-baked clip-local fixed-step arrays indexed strictly by `shotLocalFrame`; deterministic `SplitMix32` auto-blinks. |
| **R5b** | **Inaccurate Phoneme Lip-Sync Across `ar` / `en` / `ja`** | **High** | High | Acoustic RMS or 3-band spectral heuristics misclassify `M/B/P`, Arabic pharyngeals (`ع ح ق`), and Japanese vowels, causing distracting mouth chatter. | Never claim raw RMS/spectral heuristics do phoneme sync (label strictly `coarse_amplitude_draft`). Provide editable viseme timelines + forced-aligner JSON importers (Rhubarb/WhisperX/MFA) + language-specific `ar`/`en`/`ja` phoneme dictionaries + `minHoldFrames >= 2` rules. |
| **R6** | **Rigging Built Against Synthetic Mock Boxes** | **Medium-High** | Medium | Implementing rigging before real Vault/Prep causes coordinate, pivot, and alpha-halo bugs discovered only at final visual render time. | Fixed via revised schedule: **`M9.2` (Character Vault + Artwork Prep Pipeline) runs BEFORE `M9.3` & `M9.4`**, vetting real imported art cleanly first. |
| **R7** | **Hardware vs SwiftShader Rasterizer Parity Drift** | **Medium** | Medium | NVIDIA GL drivers vs CPU SwiftShader differ slightly in texture filtering/MSAA anti-aliasing edges. | Keep `swiftshader` as permanent deterministic CI baseline; `gpuBackend: "hardware"` must pass golden frame visual parity (`MAE <= 2.0 / 255` across edge & chroma metrics) in `tests/perf/` before approval. |
| **R8** | **Test Suite Contamination & Regressing M1–M8** | **Medium** | Low-Medium | Running slow multi-minute GPU/perf benchmarks inside functional tests or changing schemas incompatibly breaks M1–M8 workflows. | Separate `tests/unit/`, `tests/integration/`, `tests/perf/`, and visual acceptance gates cleanly; keep all M9 schema extensions strictly optional and maintain `npm run test:all` (`32/32`) green at every milestone. |

---

## 2. Unresolved Technical Risks Requiring Validation During Implementation

1. **Linux Headless Chromium + RTX 3050 Driver Support:** Exact combination of Debian/Kali Chromium 150 flags (`--use-gl=angle --use-angle=vulkan`, `--enable-unsafe-webgpu`, or `--use-angle=gl-egl` under Xorg/Wayland) enabling real RTX 3050 acceleration without broken `preserveDrawingBuffer` readbacks is **unverified until `M9.6` live probing** (strictly prohibited during read-only M9.0).
2. **Inline `<svg>` + High-Resolution Character PNG Interoperability Under `page.screenshot()`:** Complex inline SVG filters or large multi-triangle Canvas2D LBS grids may add per-frame CPU paint overhead under SwiftShader; actual `ms/frame` cost will be benchmarked cleanly in `M9.4`/`M9.6` performance tests.
3. **External Forced-Aligner Availability:** While importers for Rhubarb/WhisperX/MFA JSON formats are zero-dependency to build in Node, quality multi-language `ar`/`ja`/`en` forced alignment assumes the user runs an external aligner OR refines drafts manually inside the Studio Viseme Timeline unless a local aligner binary is explicitly authorized later.

---

## 3. Hard Safety & Quality Enforcement Caps

| Metric / Resource | Policy Cap | Verification Tier |
|---|---|---|
| Active WebGL Contexts | `1` (`MAX_ACTIVE_WEBGL_CONTEXTS = 1`) | Unit + Integration |
| Character Working Atlas | `<= 2048×2048` RGBA (`<= 48 MB` / 3-char shot) | Prep Gate (`M9.2`) |
| Loose Cel Frame Cache | `<= 24` decoded images (`LRU` eviction) | Integration + Perf |
| Minimum Free Disk Cutoff | Abort batch if `< 5 GB` free (`statfsSync`) | Episode Runner (`M9.7`) |
| Hardware vs SwiftShader Diff | `MAE <= 2.0 / 255` & verified `UNMASKED_RENDERER_WEBGL` | Perf / GPU Gate (`M9.6`) |
| Functional CI Baseline | `32 / 32` M1–M8 tests + all new M9 unit/integration tests | Every Milestone |
