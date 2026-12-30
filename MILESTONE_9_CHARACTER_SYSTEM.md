# MILESTONE 9.0 — CHARACTER DESIGN, VAULT & INTERACTION SYSTEM

**Document Revision:** `v2.0 (Design Revision — Pre-M9.1)`
**Core Goal:** Build a reusable **Character Vault + Artwork Preparation Pipeline** early (`M9.2`) so **every rig (`M9.4`), cel action sheet (`M9.3`), facial acting/lip-sync pass (`M9.5`), and multi-character interaction (`M9.6`) uses validated, production-grade imported artwork** rather than geometric placeholders.

---

## Revision Summary (`v1.0 -> v2.0`)
- Split **Artwork Generation** cleanly from **Artwork Preparation** with step-by-step workflows for character design locks, turnarounds, separated body parts, facial expressions/poses, background layers, external tool imports, and pre-rigging QA gates.
- Moved Minimum Viable Character Vault + Prep Pipeline from `M9.6` up into **`M9.2`** (ahead of X-sheets and skeletal rigging!).
- Expanded Vault scope to reuse **identity, turnarounds, body atlases, facial banks, rigs, canonical poses, and reusable animation clips** across shots and episodes.
- Updated lip-sync/facial acting design cleanly around **editable viseme tracks + imported forced aligners (`ar`/`en`/`ja`)**, gaze tracking, blinks, and emotion curves.

---

## 1. Artwork Generation Workflow (Step-by-Step Creative Pipeline)

External or AI image tools generate raw plates cleanly outside the deterministic render loop using explicit studio specifications:

1. **Character Design & Identity Lock:**
   - Locked inside `visual_bible.json` + `character.json`: silhouette height (`baseHeightCm`), head-to-body ratio, exact hex palette (`skin`, `hair`, `iris`, `primaryOutfit`, `accentOutfit`), line-art weight & ink color, and distinctive accessories.
2. **Character Turnaround Generation:**
   - Produces orthographic views cleanly aligned to matching horizontal eye/waist/ankle guide lines (`front`, `three_quarter_left`, `three_quarter_right`, `profile_left`, `back`) using reference-sheet conditioning (`referenceImagePath`) so face geometry, collar details, and hair silhouettes remain identical across angles.
3. **Body-Part Artwork Generation (Occlusion-Safe):**
   - For rigged views, generates/separates overlapping anatomically rounded limb caps (upper arm overlapping torso cleanly without flat sawed edges, forearm overlapping elbow joint cleanly, interchangeable hands/props, separate hair/scarf/coat tail layers).
   - For full-frame traditional action cuts, generates dedicated **Key Pose (`Genga`) + In-Between + Smear drawings** rather than distorting rig pieces unnaturally.
4. **Facial Expressions & Pose Artwork:**
   - Clean sheet of interchangeable brow shapes, sclera/iris/eyelid states (`open`, `half`, `closed`, `squint`), the **9 universal mouth visemes (`X, M, A, I, U, E, O, FV, TH_L`)** cleanly shaded inside mouth interiors, and anime FX overlays (sweat drops, blush, brow shadows), plus canonical pose libraries (`idle`, `walk_contact`, `ready_stance`, `point`).
5. **Background & Multi-Plane Environment Artwork:**
   - Generates distinct sky, far skyline, walkable mid-ground/floor stage (clean of baked-in characters!), and depth-blurred foreground occluders matching scene lighting keys.
6. **External Artwork Import Path (`imports/`):**
   - Unified importer ingests layered PNG exports from **Clip Studio Paint, Krita, Photoshop, Aseprite sprite sheets, or external AI generators**, normalizing sRGB color space, 8-bit depth, and resolution rules without altering original external source files.

---

## 2. Artwork Preparation & Pre-Rigging Validation Gate (`M9.2`)

Before any generated or imported artwork can bind to an X-sheet or skeletal rig, `engine/assets/prep-pipeline.js` executes deterministic preparation:

| Step | Operation | Output / Pass Criterion |
|---|---|---|
| 1. **Matting & Edge Defringe** | Chroma keying (`#00FF00` / `#FF00FF`) + dark-ink spill suppression (elevated & generalized from `matte_assets.py`) | Crisp RGBA PNG; zero green/magenta edge halos (`alpha_halo_score <= threshold`) |
| 2. **Color & Palette Check** | Samples character swatches against `character.json` / `visual_bible.json` tolerances | Flags severe off-model shifts before rigging |
| 3. **Turnaround & Angle Audit** | Checks required turnaround angles and bounding-height consistency across views | Blocks rig build cleanly if height ratio deviates silently |
| 4. **Trim & Anatomical Pivot Extraction** | Trims empty alpha margins and stores `(trimBox, pivotX, pivotY)` relative to parent bone joint centers | Eliminates wild rotation offsets around whole-canvas centers |
| 5. **Atlas Packing** | Shelf-packs parts/expressions cleanly into `<= 2048×2048` RGBA atlases (+ optional 4K master) | Stays strictly inside 4 GB VRAM `<= 48 MB` per 3-character shot budget |
| 6. **Vault Registration** | Commits SHA-256 hashes, transparency checks, and dimensions into `AssetRegistry` & `vault/characters/` | Required `approval_status === "approved"` before any rig/scene consumes the asset |

---

## 3. Canonical Character Vault Layout (`vault/characters/CHAR_<ID>/`)

Designed for full multi-episode reuse without duplicating artwork or rig definitions per scene:

```text
vault/characters/CHAR_RENJI/
  character.json           # Identity, baseHeightCm: 175, palette locks, default voice/viseme profile
  turnarounds/             # Validated front / 3q_left / 3q_right / profile / back plates
  atlases/                 # Prepared <=2048px body/cloth/prop RGBA atlases + trim/pivot JSON
  expressions/             # Eyes, brows, 9 mouth visemes (X,M,A,I,U,E,O,FV,TH_L), emotion FX
  cels/                    # Unique key poses, smears & hand-drawn action cycles (with X-sheet presets)
  rigs/                    # Reusable rig.json skeletons per angle (3q, front, profile) + mesh weights
  poses/                   # Canonical reusable pose snapshots (idle, walk, sit, combat_guard)
  clips/                   # Reusable local animation clips (walk_loop_2s, blink_4f, coat_wind)
```

`AssetRegistry` resolves `project.vaultRoot` cleanly with read-only symlink-safe containment checks so any project/episode links shared Vault entries by ID + SHA-256 cleanly without copying gigabytes per episode.

---

## 4. Acting, Gaze, Lip-Sync & Audio Ducking

1. **Emotional Acting Controller (`engine/facial/facial-rig.js`):**
   - Evaluates active `expressionPreset` (`neutral`, `happy`, `determined`, `sad`, `angry`, `shocked`, `thoughtful`) + intensity slider + deterministic `SplitMix32` auto-blinking (`4-frame` anime blink curves) + continuous iris `gazeX/gazeY` clipped cleanly inside sclera boundaries.
2. **Editable Viseme Timeline (`engine/audio/lipsync-engine.js`):**
   - Supports **manual keyframe editing** (add, move, trim, overwrite viseme intervals at 24 FPS integer frames), **lossless forced-aligner JSON import** (`Rhubarb`, `WhisperX`, `MFA` supporting `ja`, `en`, and `ar`), and an explicitly tagged **coarse amplitude draft generator** (never mislabeled as phoneme recognition).
   - Preserves manually corrected viseme spans (`locked: true`) during subsequent alignment updates.
3. **Dialogue-Triggered Music Ducking:**
   - Active `dialogue` clips compute an exact sample-accurate ducking envelope (`attack: 6f`, `release: 14f`, `-4` to `-9 dB`) applied smoothly during `AudioTimelineEngine` WAV mixing with zero duration mutation (`avSyncDeltaSec: 0`).

---

## 5. Multi-Character Interaction System (`engine/interaction/interaction-solver.js`)

1. **Metric Proportion Lock:** Scales characters cleanly via `baseHeightCm` relative to each other at matching `depthZ`.
2. **Shared Ground Plane & Foot Lock:** Constrains `ik_leg_l`/`ik_leg_r` targets onto shot `groundPlaneY` so walking or idle characters never float or skate during camera parallax.
3. **Dynamic Eye-Line (`lookAt`):** Automatically aims Character A's `head` tilt (`clamped ±18°`) and iris gaze vector `(gazeX, gazeY)` toward Character B's `head`/`eye` world coordinates—maintaining natural eye contact across 2.5D repositioning.
4. **Multi-Character Z-Interleaving & Dual-Char IK Sockets:** Breaks character slots cleanly into unified scene depth buckets so arms/hands/weapons interleave physically (handshakes, embraces, blade parries) and binds IK wrists directly to partner hand sockets or shared props cleanly.
5. **Turn-Taking & Hitstop:** Synchronizes dialogue pause beats, reaction shot cues, and `hitstopFrames` impact freezes across both characters simultaneously.
