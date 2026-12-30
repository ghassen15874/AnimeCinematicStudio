# MILESTONE 9.0 — HYBRID ANIME ANIMATION ARCHITECTURE

**Document Revision:** `v2.0 (Design Revision — Pre-M9.1)`
**Core Principle:** Avoid paper-doll motion by pairing **first-class Frame-by-Frame Cel Animation (1s/2s/3s, Key Poses, In-Betweens, Smears)** cleanly with **Deformable 2D Skeletal Rigging & Facial/Lip-Sync Acting** under strict frame-accurate `24 FPS` determinism (`t = frameIndex / 24`).

---

## Revision Summary (`v1.0 -> v2.0`)
- Promoted **Frame-by-Frame Cel & X-Sheet Animation** to first-class status equal to rigging (added formal Key Pose / Breakdown / In-Between / Smear workflows and `1s`/`2s`/`3s` exposure cadence rules).
- Specified **Hybrid Per-Frame Switch (`rigged <-> unique_cel_drawing`)** inside a single unified character timeline so skeletal puppets never handle extreme perspective turns or martial smears alone.
- Separated **Coarse Amplitude Draft** cleanly from **Editable Viseme Timeline + Imported Forced Aligners** and added **Arabic, English, and Japanese** phoneme mapping tables.

---

## 1. Unified Six-Layer Hybrid Evaluation Model

Every character/prop plane evaluates cleanly at exact integer frame `f = frameIndex` and time `t = f / 24`:

```text
Shot Frame f (24 FPS)
  ├── Camera & 2.5D MultiPlane (smooth on 1s @ 24fps)
  ├── Frame-by-Frame Cel / X-Sheet Scheduler (1s / 2s / 3s + Hitstop)
  │      ├── Active Mode == "cel_drawing"  ──► Draws unique Key/Breakdown/In-Between/Smear Cel
  │      └── Active Mode == "skeletal_rig" ──► Evaluates Bones (FK/IK) + Mesh Bend + Z-Swaps
  ├── Facial Acting & Viseme Track (Brows + Iris Gaze + Auto-Blink + Edited Visemes)
  ├── Multi-Character Interaction Solver (Ground Lock + lookAt + Dual-Char IK + Z-Interleave)
  └── Three.js / WebGL Atmosphere & Bone-Anchored VFX
```

---

## 2. First-Class Traditional Frame-by-Frame Animation (`engine/animation/cel-sheet.js`)

Traditional cel discipline—not bone interpolation alone—drives anime visual impact:

### 2.1 Exposure Sheet (`XSheet`) Data Model
Every animated cel track compiles an ordered exposure table of integer frame intervals:
```json
{
  "trackId": "RENJI_ACTION_TURN",
  "baseFps": 24,
  "defaultCadence": 2,
  "exposures": [
    { "startFrame": 0,  "holdFrames": 4, "cadence": 2, "keyRole": "key_pose",   "mode": "rig", "posePreset": "ready_stance" },
    { "startFrame": 4,  "holdFrames": 2, "cadence": 2, "keyRole": "breakdown",  "mode": "cel", "drawingId": "renji_anticipation_crouch" },
    { "startFrame": 6,  "holdFrames": 1, "cadence": 1, "keyRole": "smear",      "mode": "cel", "drawingId": "renji_dash_smear_01", "motionArc": true },
    { "startFrame": 7,  "holdFrames": 2, "cadence": 1, "keyRole": "inbetween",  "mode": "cel", "drawingId": "renji_strike_ib_01" },
    { "startFrame": 9,  "holdFrames": 3, "cadence": 1, "keyRole": "key_pose",   "mode": "cel", "drawingId": "renji_strike_impact", "hitstopFrames": 3 },
    { "startFrame": 12, "holdFrames": 4, "cadence": 2, "keyRole": "follow_through", "mode": "cel", "drawingId": "renji_follow_settle_01" },
    { "startFrame": 16, "holdFrames": 8, "cadence": 3, "keyRole": "key_pose",   "mode": "rig", "angleView": "three_quarter_right", "posePreset": "combat_idle" }
  ]
}
```

### 2.2 Authentic Anime Timing Cadences (`1s`, `2s`, `3s`)
- **On `1s` (`24 FPS`, 1 frame/drawing):** Fast combat actions, dash smears, rapid whip-pans, water splashes, and **always** 2.5D camera dollies (keeping background camera motion silky-smooth while characters act on `2s`!).
- **On `2s` (`12 FPS`, 2 frames/drawing):** Standard Japanese anime acting, walks, emotional head turns, talking poses, and flapping coats—gives weight and prevents floaty "flash/tweened" motion.
- **On `3s` (`8 FPS`, 3 frames/drawing):** Subtle breathing holds, slow background crowd shifts, calm dialogue pauses, and settling follow-through tails.

### 2.3 Key Poses, Breakdowns, In-Betweens & Smears
- **`key_pose` (`Genga`):** Storytelling extreme silhouettes (e.g., wind-up crouch, peak impact extension, settle pose).
- **`breakdown`:** Defines the curved arc, twist, and weight shift connecting two keys cleanly.
- **`inbetween` (`Douga`):** Drawn or tightly curated intermediate frames placed asymmetrically along anime spacing charts (slow-in / fast-out near keys).
- **`smear` & Speed Lines:** `1–2` frame directional distortion drawings stretching limbs or weapon blades into continuous speed arcs (`scale`/`opacity` blur streaks excluded where clean line smears look crisper).
- **Anticipation & Follow-Through + Hitstop:** Anticipation coils opposite the action (`2–6` frames); peak contact triggers optional `hitstopFrames` (`2–4` frame crisp pause + synchronized WebGL camera recoil & spark burst); follow-through lets hair/scarves/coat hems overshoot and damp cleanly after body weight stops.

### 2.4 Cel Delivery Backends (Bounded Memory)
1. **Packed `SpriteAtlas` (Default for Short Action Cycles & Expressions):** Crops `{ x, y, w, h, pivotX, pivotY }` cleanly from a `<= 2048×2048` preloaded PNG atlas via `ctx.drawImage(img, sx, sy, sw, sh, ...)`.
2. **Streamed Loose PNG Sequence (`CelSequence`):** For hero `2K`/`4K` one-off hand-drawn bursts, `AssetReadinessManager` enforces an `LRU(maxFrames = 24)` cache so frames load cleanly on-demand `[f - 2, f + 4]` without exceeding `16 GB RAM`.
3. **Inline `<svg>` Cel Bank (`svg_cel`):** Switches crisp vector `<g data-cel-id="...">` / `<use>` layers deterministically cleanly at any scale up to 4K.

---

## 3. Hybrid 2D Skeletal Rigging & Deformable Meshes (`engine/rigging/`)

Used where continuous subtle acting, breathing, multi-shot pose variations, and secondary hair/cloth wind shine **without** redrawing hundreds of static idle frames:

- **Bone Tree (`skeleton-2d.js`):** Evaluates parent-to-child affine transforms cleanly; supports **2-Bone Analytical IK** (`solveTwoBoneIK`) for planted feet (`groundPlaneY`) and hand grip anchors.
- **Slot Z-Order Swapping:** X-sheet/keyframes can swap `slot.zOrder` mid-shot so arms pass cleanly behind or across torsos.
- **Linear Blend Skinning Triangle Grid (`mesh-deformer.js`):** Splits soft painted sleeves, skirts, hair locks, and scarves into weighted `M×N` triangle meshes rendered on Canvas2D—eliminating visible cutout elbow gaps and cardboard seam tears.
- **Inline Vector `<svg>` Rig (`svg-rig.js`):** Drives hierarchical `<g data-bone-id>` matrix transforms cleanly for vector anime characters/props.
- **Deterministic Secondary Motion (Zero Seek Drift):** Wind gusts and follow-through chains evaluate via either closed-form analytical harmonics (`f(seed, boneIdx, t)`) or a pre-baked clip-local fixed-step buffer indexed by integer `shotLocalFrame`—guaranteeing `seek(1.5) -> seek(3.25) -> seek(1.5)` remains 100% bit-identical.

---

## 4. Keyframe Timing Curves (`engine/timeline/timeline.js`)

Extends `EASINGS` cleanly with:
- `stepped` (`u = 0` hold until next key boundary) for cel swaps, z-swaps, and view angle switches.
- `quantizeFps(t, cadence)` allowing smooth `24 fps` keyframes to step cleanly onto `12 fps` (`cadence=2`) or `8 fps` (`cadence=3`) anime timing automatically!
- `cubic_bezier(x1, y1, x2, y2)` solved deterministically for anticipation and overshoot spacing charts.

---

## 5. Editable Lip-Sync & Multilingual Phoneme Mapping (`engine/audio/lipsync-engine.js`)

### 5.1 Design Stance on Acoustic Analysis vs Real Phoneme Sync
Raw WAV RMS amplitude or basic 3-band spectral heuristics **CANNOT accurately distinguish consonants vs vowels (`M/P/B` vs `I/E` vs `L/TH`) across voices, background noise, or Arabic/Japanese/English phonetics**. Therefore:
- The engine **strictly forbids treating spectral/RMS heuristics as phoneme recognition**. Built-in WAV analysis produces only an explicitly tagged **`coarse_amplitude_draft`** (`X` silence vs `A/I` open-mouth approximation) intended strictly as a quick visual timing guide before real alignment or manual polish.
- True phoneme accuracy comes cleanly from **imported forced-alignment timestamps** (`Rhubarb`, `WhisperX`, `Montreal Forced Aligner` JSON/TextGrid) paired with an **editable integer-frame Viseme Timeline** in code and Studio UI!

### 5.2 Unified Studio Viseme Set & Multilingual Mapping (`ar`, `en`, `ja`)

Universal anime mouth atlas shapes (`9` clean shapes):
`X` (rest/closed), `M` (pressed bilabial), `A` (wide open), `I` (wide spread), `U` (puckered narrow), `E` (mid open), `O` (tall rounded), `FV` (upper teeth on lower lip), `TH_L` (visible tongue tip behind upper teeth).

| Studio Viseme | Japanese (`ja`) | English (`en` ARPAbet) | Arabic (`ar` MSA/Colloquial) |
|---|---|---|---|
| **`X`** | Pause / silence | `SIL` / `SP` | Pause / silence (`Sukun` final release) |
| **`M`** | `m`, `b`, `p`, syllabic `ん (m)` | `M`, `B`, `P` | `م` (`/m/`), `ب` (`/b/`) |
| **`A`** | `あ (a)`, `k/s/t/n/h/y/r/w + a` | `AA`, `AE`, `AH`, `AY(start)`, `AW(start)` | `فتحة` (`/a/`), `ا` (`Alif /aː/`), pharyngeals `ع ح خ ه ق` (open jaw bias) |
| **`I`** | `い (i)`, palatal `y` onset | `IY`, `IH`, `Y`, `AY(end)` | `كسرة` (`/i/`), `ي` (`Ya /iː, j/`), sibilants `س ش ص ز` (narrow teeth) |
| **`U`** | `う (u)`, `w` | `UW`, `UH`, `W`, `OW(end)` | `ضمة` (`/u/`), `و` (`Waw /uː, w/`) |
| **`E`** | `え (e)` | `EH`, `EY`, `ER` | Mid front allophones / `أ إ` glottal onset transition |
| **`O`** | `お (o)` | `AO`, `OW(start)`, `OY(start)` | Emphatic rounded `ط ض ظ ق + u/o` transitions |
| **`FV`** | Loanword `f` (`ふぁ`) | `F`, `V` | `ف` (`/f/`) |
| **`TH_L`** | `ら行 (r)` tap, `t/d/n` tongue | `TH`, `DH`, `L`, `T`, `D`, `N` | `ث` (`/θ/`), `ذ` (`/ð/`), `ظ`, `ل` (`/l/`), `ر` (`/r/`), `ن` (`/n/`) |

### 5.3 Editable Timeline & Anime Co-Articulation Rules
- **Editable Intervals:** Users/scripts can insert, split, stretch, delete, or override any viseme interval cleanly; edits preserve manual entries against re-import (`locked: true`).
- **Stepped Anime Mouth Holds:** Co-articulation flattens sub-2-frame flickers (`minHoldFrames = 2` default) except explicit fast consonant closures (`M` snaps `1` frame cleanly on `m/b/p`!) and closes cleanly to `X` `1` frame before pauses.
- **Emotion Modifiers:** Combines selected viseme with current emotional state (`neutral`, `happy` arched corners, `angry` clenched jaw, `shock` stretched vertical cavity).
