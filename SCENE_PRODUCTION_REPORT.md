# SCENE PRODUCTION REPORT — "THE LAST LIGHT"

**Project ID:** `the_last_light`
**Title:** THE LAST LIGHT — Blue-Hour Rooftop Sequence
**Deliverable Video:** [the_last_light_720p.mp4](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/final/the_last_light_720p.mp4)
**Studio Version:** `anime-cinematic-studio@0.3.0`
**Status:** COMPLETED (1280×720 H.264 BT.709 + 48 kHz AAC MP4, Export QC `pass`)

---

## 1. Executive Summary

Produced the complete 15-second (`360 frames @ 24 FPS`) animated anime sequence **"THE LAST LIGHT"** using the `AnimeCinematicStudio` production engine (`ProjectManager`, `SceneManager`, `AssetRegistry`, `EDL`, `DeterministicRenderer`, `AudioTimeline` / `SyncClock`, `QualityControlEngine`, `ProductionExporter`, and `ExportQualityValidator`).

The sequence tells a continuous blue-hour dusk story on a rain-soaked Tokyo rooftop across four edited scenes (`SC001`–`SC004`) with original multi-layer painted/matted artwork, scarf wind secondary motion, multi-depth rainfall parallax, WebGL additive atmospheric dust/sparks + multi-pass bloom/DOF post-processing, and 4-track synchronized `48,000 Hz` stereo audio.

---

## 2. Production Deliverables & Locations

| Deliverable | File Path | Verified Details |
|---|---|---|
| **Final MP4** | [the_last_light_720p.mp4](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/final/the_last_light_720p.mp4) | `4,429,539` bytes (`4.3 MiB`), `1280×720`, `24 FPS`, `360` frames, `15.000s`, H.264 BT.709 + AAC 48 kHz stereo |
| **MP4 SHA-256** | [the_last_light_720p.mp4.export_manifest.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/final/the_last_light_720p.mp4.export_manifest.json) | `5cc24c641a2d47fd966d19b4bc1bf72095558db5a472be2430697d91264bae93` |
| **Project Config** | [project.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/production/project.json) | `the_last_light`, `1280×720`, `16:9`, `24 FPS`, `h264`, `bt709` |
| **Storyboard** | [storyboard.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/production/storyboard.json) | 4 shots (`SC001`–`SC004`) |
| **Scene Configurations** | [SC001](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scenes/SC001), [SC002](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scenes/SC002), [SC003](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scenes/SC003), [SC004](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scenes/SC004) | Independent per-scene camera, layer depth, keyframes, lighting, effects, and transitions |
| **EDL** | [edl.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/production/edl.json) | `EDL_THE_LAST_LIGHT` — 4 clips (`360` total frames), 5 transitions, 4 audio tracks |
| **Asset Manifest** | [asset_manifest.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/production/asset_manifest.json) | 13 registered & SHA-256 verified assets (9 visual PNG/RGBA + 4 WAV stems), all `approved` |
| **Audio Master** | [master_audio.wav](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/renders/the_last_light/EDL_THE_LAST_LIGHT/SHOT_EDIT/master_audio.wav) | Mixed `48,000 Hz` 16-bit stereo WAV synced at `2,000 samples/frame` (`720,000` samples = `15.000s`) |
| **Render Manifest** | [render_manifest.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/renders/the_last_light/EDL_THE_LAST_LIGHT/SHOT_EDIT/render_manifest.json) | 360 output PNG frames tracked with timestamps, byte sizes, and SHA-256 checksums |
| **Frame QC Report** | [qc_report.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/renders/the_last_light/EDL_THE_LAST_LIGHT/SHOT_EDIT/qc_report.json) | `360 / 360` passed, `0` blocking errors, `3` expected fade-tail warnings (`DARK_SCENE_LOW_LUMA`) |
| **Export QC Report** | [the_last_light_720p.mp4.export_qc.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/final/the_last_light_720p.mp4.export_qc.json) | `status: "pass"`, `blockingErrors: []`, `warnings: []`, `avSyncDeltaSec: 0` |
| **Extracted MP4 Frames** | [mp4_qc/](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc) | 7 representative PNG frames decoded from the final MP4 (`mp4_sample_01.png`–`07.png`) |
| **Production Pipeline Script** | [produce_the_last_light.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scripts/produce_the_last_light.mjs) | Deterministic project assembly, registration, rendering, and MP4 export runner |

---

## 3. Shot Design, Editing & Transitions

The timeline is governed by integer 24 FPS frame boundaries in [edl.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/production/edl.json):

| Clip | Scene | Shot Type | EDL Range (Frames) | Time Range (Sec) | Transition In | Transition Out | Visual Direction |
|---|---|---|---|---|---|---|---|
| `CLIP_SHOT_A` | `SC001` | Establishing wide | `0 – 96` (96f) | `0.000s – 4.000s` | `fade_from_black` (8f) | Overlap | Wide rain-wet concrete rooftop, foreground railing blur, Tokyo skyline at blue hour, Renji standing |
| `CLIP_SHOT_B` | `SC002` | Medium approach | `84 – 216` (132f) | `3.500s – 9.000s` | `cross_dissolve` (12f) | Overlap | Slow camera dolly-in with multi-plane depth parallax, independent scarf flutter, multi-depth rainfall |
| `CLIP_SHOT_C` | `SC003` | Emotional close-up | `204 – 312` (108f) | `8.500s – 13.000s` | `cross_dissolve` (12f) | Overlap | Close-up on Renji with shallow DOF city bokeh, warm horizon rim light, wind-swept scarf layer |
| `CLIP_SHOT_D` | `SC004` | Final composition | `302 – 360` (58f) | `12.583s – 15.000s` | `cross_dissolve` (10f) | `fade_to_black` (16f) | Return to rooftop dusk composition holding the final skyline glow into a smooth fade to black |

Note: Because overlapping cross-dissolves (`12f + 12f + 10f = 34` overlap frames) evaluate both incoming and outgoing scene frames during transitions, the renderer evaluated `394` source scene frames (`96 + 132 + 108 + 58`) to produce the `360` final composited frames (`0–359`).

---

## 4. Visual & Audio Assets Produced

All artwork and audio stems were generated cleanly and registered with full inspection in [asset_manifest.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/production/asset_manifest.json):

### Visual Assets (`9` PNG files)
- `AST_BG_SKYLINE` (`1344×756` RGB): Blue-hour Tokyo dusk skyline beneath breaking amber clouds.
- `AST_ENV_ROOFTOP` (`1344×756` RGBA): Matted concrete rooftop terrace with puddles, parapet wall, and rear safety railing.
- `AST_FG_RAILING` (`1344×756` RGBA): Foreground pipe railing with beaded rainwater droplets for near-plane parallax and foreground DOF blur.
- `AST_CHAR_STAND_BODY` (`864×1152` RGBA) & `AST_CHAR_STAND_SCARF` (`864×1152` RGBA): Protagonist Renji in dark trench coat, separated into body and fluttering scarf layers for independent secondary wind motion.
- `AST_CHAR_CLOSE_BODY` (`1344×756` RGBA) & `AST_CHAR_CLOSE_SCARF` (`1344×756` RGBA): Consistent close-up Renji portrait with matching warm key/rim illumination and separated close-up scarf tail layer.
- `AST_FX_RAIN_FAR` (`1920×2160` RGBA) & `AST_FX_RAIN_MID` (`1920×2160` RGBA): Layered directional raindrop sheets generated via [prepare_layered_fx.py](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scripts/prepare_layered_fx.py).

### Synchronized Audio Stems (`4` WAV tracks, `48,000 Hz`, 16-bit stereo, `15.000s` = `720,000` samples each)
Generated with [generate_audio_stems.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/scripts/generate_audio_stems.mjs) using copyright-free DSP synthesis:
- `TR_RAIN` (`gain: 0.55`): Filtered rainfall noise floor (`rain_ambience_48k.wav`).
- `TR_WIND` (`gain: 0.65`): Swelling rooftop wind gusts (`wind_ambience_48k.wav`).
- `TR_MUSIC` (`gain: 0.85`): Original ambient dusk chord progression score (`music_score_48k.wav`).
- `TR_SFX` (`gain: 0.60`): Subtle low-frequency atmospheric swells aligned to shot transitions (`transition_swells_48k.wav`).

---

## 5. Pre-Production, Render Performance & Hardware Telemetry

All values below are direct measurements from command and manifest outputs (no estimates are reported as measured GPU load):

| Metric | Measured Value | Source |
|---|---|---|
| **Resolution** | `1280 × 720` (`16:9`) | [the_last_light_720p.mp4.export_qc.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/final/the_last_light_720p.mp4.export_qc.json) |
| **Duration & Frame Rate** | `15.000s` @ `24 FPS` (`360` output frames) | `the_last_light_720p.mp4.export_qc.json` |
| **Source Frames Evaluated** | `394` (`0` resume-skipped, `0` render failures) | [render_manifest.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/renders/the_last_light/EDL_THE_LAST_LIGHT/SHOT_EDIT/render_manifest.json) |
| **Asset Prep Time** | `103.2 ms` | `ProductionExporter` output / `render_manifest.json` |
| **Total Frame Render Time** | `1,005,007.18 ms` (`~16m 45s` Chromium capture) | `render_manifest.json` |
| **End-to-End Export Wall Time** | `1,051,607.33 ms` (`~17m 32s` incl. audio mix, FFmpeg encode, QC) | `produce_the_last_light.mjs` stdout (`EXPORT_COMPLETE`) |
| **Average Render Speed** | `2,550.78 ms/frame` (`0.39 FPS` effective) | `render_manifest.json` (`performance.avgFrameRenderMs`, `effectiveFps`) |
| **Node Process Memory (Render)** | Peak heap `39.63 MB`, Peak RSS `169.92 MB`; final RSS `538.76 MB` | `render_manifest.json` |
| **System RAM (Post-Export)** | `15,778 MiB` total (`8,994 MiB` used / `6,783 MiB` available immediately after export; `9,301 MiB` used / `6,477 MiB` available after test suite) | `free -m` |
| **Disk Usage & Free Space** | Project `projects/the_last_light/`: `362 MB`; Studio total: `385 MB`; `/` free: `30 GB` (`94%` used) | `du -sh`, `df -h /` |
| **WebGL / GPU Telemetry (`nvidia-smi` + engine)** | **Hardware GPU (`nvidia-smi`):** `NVIDIA GeForce RTX 3050 Laptop GPU`, `4096 MiB` total, **`8 MiB` used / `3891 MiB` free** before and after render.<br>**WebGL backend:** Chromium headless ran under `--use-angle=swiftshader` (CPU software WebGL rasterizer), so the RTX 3050 hardware did not execute the WebGL workload.<br>**Engine WebGL allocation tracker:** `peakWebGLTextures: 0`, `peakWebGLRenderTargets: 2`, `peakEstimatedGpuMemoryMb: 7.91` | `nvidia-smi`, `render_manifest.json` |

---

## 6. Quality Control & Visual Frame Inspection

### 6.1 Automated Frame QC & Export QC Results

- **Frame QC (`qc_report.json`):**
  - `360 / 360` frames passed (`failedFrames: 0`, `blockingErrorCount: 0`, `consecutiveDuplicates: 0`).
  - `3` non-blocking `DARK_SCENE_LOW_LUMA` warnings at intentional black fade-in (`frameIndex: 0`, `meanLuma: 0`) and final fade-to-black tail (`frameIndex: 358` at `meanLuma: 21.203`, `frameIndex: 359` at `meanLuma: 0`).
- **MP4 Export QC (`the_last_light_720p.mp4.export_qc.json`):**
  - `status: "pass"`, `blockingErrors: []`, `warnings: []`, `decodeErrorCount: 0`.
  - **Video stream:** `h264`, `1280×720`, `bt709` (`colorSpace`, `colorPrimaries`, `colorTransfer`), `24 FPS`, `360` frames, `15s`.
  - **Audio stream:** `aac`, `48,000 Hz`, `2` channels, `15s`, `maxVolumeDb: -9.2 dB`, `meanVolumeDb: -23.8 dB`.
  - **A/V Sync:** `avSyncDeltaSec: 0`.
  - **Black intervals:** Only the intentional fade-in start (`startSec: 0`, `endSec: 0.0416667`, `durationSec: 0.0416667`).

### 6.2 Visual Inspection of Actual Decoded MP4 Frames

Seven representative PNG frames were extracted directly from `the_last_light_720p.mp4` using `ffmpeg` and inspected visually:

1. [mp4_sample_01.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_01.png) (Frame 12 — Shot A Establishing):
   - Sharp Tokyo dusk skyline beneath breaking sunset clouds, rain-wet rooftop terrace with specular puddle reflections, blurred out-of-focus foreground pipe railing (`fg_railing.png`), crisp dark-coated protagonist Renji with clean alpha borders and zero halo seams.
2. [mp4_sample_02.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_02.png) (Frame 90 — Shot A -> Shot B Cross Dissolve):
   - Mid-transition overlap smoothly blending wide establishing framing into medium dolly composition without popping, gamma collapse, or black intermediate frames.
3. [mp4_sample_03.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_03.png) (Frame 145 — Shot B Cinematic Approach):
   - Distinct multi-plane depth separation: foreground railing glides across frame lower edge, Renji scales forward with animated trailing scarf layer, background skyline shifts subtly behind rooftop parapet.
4. [mp4_sample_04.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_04.png) (Frame 210 — Shot B -> Shot C Cross Dissolve):
   - Clean dissolve from medium rooftop shot into close-up portrait framing with continuous warm sunset horizon alignment.
5. [mp4_sample_05.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_05.png) (Frame 260 — Shot C Emotional Close-Up):
   - High-detail close-up portrait (`1344×756` source cleanly fit to 720p) with shallow depth-of-field bokeh on the distant city, warm rim illumination along hair and face edges, animated scarf flutter, and crisp matte lines.
6. [mp4_sample_06.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_06.png) (Frame 330 — Shot D Final Composition Hold):
   - Balanced wide dusk hold restoring full rooftop context with soft evening glow and rain layers.
7. [mp4_sample_07.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/projects/the_last_light/previews/mp4_qc/mp4_sample_07.png) (Frame 356 — Shot D Fade-to-Black Tail):
   - Smooth exposure roll-off prior to reaching true black on frame `359`.

**Minor Visual Observation Noted Honestly:**
- Lookdev earlier caught dark anti-aliased halos on soft WebGL additive particles, which was resolved in [webgl-manager.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/webgl/webgl-manager.js) (`THREE.AdditiveBlending` + adjusted `uOpacity`/`uPointSize` and `premultipliedAlpha: false`).
- In wide dusk sky regions of `mp4_sample_01.png`, `mp4_sample_02.png`, and `mp4_sample_06.png`, a sparse scatter of slightly dark raindrop streaks remains faintly visible against bright upper cloud tones (arising from translucent dark-blue/slate rain streak shading in the pre-rendered rain texture / particle shader over brighter sky clouds). They read as subtle distant rain streaks in motion rather than blocking artifacts, and are documented here for transparency.

---

## 7. Regression & Environment Verification

- **Studio Automated Test Suite (`npm run test:all` after final engine change):**
  - **32 / 32 tests passing across 14 suites** (`23/23` unit tests across 8 suites + `9/9` Playwright/Chromium E2E & visual benchmark tests across 6 suites; `0` failed, `0` skipped, `0` cancelled).
- **WebGL Engine Modification:**
  - Updated particle blending and point opacity in [webgl-manager.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/webgl/webgl-manager.js) to `THREE.AdditiveBlending` so particle effects brighten atmosphere rather than darkening upper sky pixels.
- **External Repositories:**
  - Confirmed clean isolation: no edits introduced into external projects by this production (`html-video`: 0 changes, `Qwen-SVG`: 0 changes; pre-existing working-tree counts in `html-anime`: 2 and `ArcReel`: 1 remained untouched).
- **4K Guardrail Respected:**
  - Rendered strictly at `1280×720`; no 4K render or additional scene was started.
