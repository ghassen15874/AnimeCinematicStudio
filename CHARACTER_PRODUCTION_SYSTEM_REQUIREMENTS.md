# CHARACTER PRODUCTION SYSTEM — REUSABLE ARCHITECTURE & ASSET REQUIREMENTS

**Project:** `AnimeCinematicStudio`
**Purpose:** Define character-agnostic technical contracts, asset authoring rules, reconstruction metadata, and deformation engines so **every future character** (different heights, builds, skirts/coats, props, armor, creatures) loads, assembles, and animates at professional anime quality without character-specific scripts.

---

## 1. Responsibility Separation Across the Pipeline

To eliminate per-character workarounds (like custom scripts trimming specific `Y` rows), all responsibilities must partition strictly into four reusable layers:

| Layer | Owns | MUST NOT Contain |
|---|---|---|
| **1. Character-Specific Artwork (`vault/characters/CHAR_<ID>/`)** | Clean multi-angle turnaround plates (`front`, `3q_l`, `3q_r`, `side`, `back`), continuous un-segmented/ring-free mesh-ready limb & torso strips, structural occlusion layers (neck cylinder, rear collar, coat tails), interchangeable hand/foot/expression banks, and `M9.3` unique key/smear cels. | Pre-baked doll ball-joints; accessories welded onto limbs (e.g., wristbands baked onto forearms); single-angle-only assumptions baked into geometry. |
| **2. Character Metadata (`character.json` + `rigs/<angle>.rig.json`)** | `baseHeightCm`, `headToBodyRatio`, `paletteHexList`, anatomical landmark ratios, named `bones[]` (`length`, `restAngle`, `parent`, `limitsDeg`), `ikChains[]`, `slots[]` (`defaultAttachment`, `zOrder`, `variantMap`), `meshBindings[]` (quad/triangle subdivisions & bone weights), and `angleViews[]` (`front` / `3q` / `profile` / `back`). | Hardcoded canvas coordinates (`520, 734`) divorced from metric character height or per-script magic scale overrides. |
| **3. Generic Prep & Reconstruction (`engine/assets/prep-pipeline.js` + `character-vault.js`)** | Chromatic matting & spill removal, tight-bound alpha trimming, **automatic anatomical proportion & symmetry audit against turnaround references**, shelf-packed `<= 2048px` atlases, normalized pivot/socket export, and **bone-aware child offset transformation**. | Pixel hacks tailored to one character's defects (e.g., arbitrary hardcoded row `y` erasures or ad-hoc color patches). |
| **4. Generic Rigging & Deformation (`engine/rigging/` & `engine/render2d/mesh-deformer.js`)** | True hierarchical bone transform tree (`parent.worldTransform * child.localOffset`), 2-bone analytical IK + foot locking, **LBS textured triangle mesh deformation**, dynamic slot/variant/view-angle switching, and `M9.3` hybrid cel-frame handoff. | Rigid-only bitmap stacking for bending limbs, soft trousers, skirts, or multi-bone spines. |

---

## 2. Mandatory Artwork Authoring Contract (No Doll Ball-Joints)

Future AI-generated or artist-drawn character packs (`M9.2` Vault intake) must satisfy these generation rules **before** passing pre-rigging QA:

1. **Zero Exposed Doll-Joint Circles:**
   Limbs intended for mesh deformation (`full_arm`, `full_leg`, `torso+undershirt`, `skirt/coat`) **MUST NOT** be drawn with rounded black-outlined mechanical spheres at shoulders, elbows, hips, or knees. Instead, supply **continuous cleanly tapered anatomy/clothing** with uninterrupted outer ink contours (and split ONLY at natural garment hems—such as sleeve cuffs, belt waistbands, ankle cuffs—when rigid segments are used).
2. **Continuous Garment & Transition Occlusion Layers:**
   - **Neck / Collar Rule:** `head` includes a smooth neck trunk; `torso` separates **front collar/lapel**, **inner high-neck/undershirt cylinder** (above clavicle), and **rear collar rim** (`zOrder < head`) so head tilt never reveals a hollow grey loop or chin notch.
   - **Hip / Trouser Rule:** Trousers/skirts are supplied either as a **continuous skinned pelvis-plus-leg mesh strip** OR with a dedicated **floating hip/hem drape layer** covering the thigh socket cleanly across flexion angles.
   - **Accessory Rule:** Wristbands, watches, belts, scarves, capes, scabbards, and glasses MUST be isolated into independent slots rather than painted onto bare skin/shirts.
3. **Variant & Multi-Angle Kit Minimums:**
   - **Hands Bank (min 5 poses per hand):** `relaxed`, `open`, `fist`, `grip`, `point`.
   - **Angle Coverage per Character Rig:** At least **`front`**, **`three_quarter`**, **`profile`**, and **`back`** turnarounds; and for characters rotating across shots in 3D space, matching rig/cel views (`front` / `3q` / `side` / `back`) selectable cleanly via timeline curves without popping.
   - **Feet/Shoes:** Separated shoe caps aligned per active angle (`front` / `3q` / `side`) with clean ankle-socket masks tucked safely inside trouser cuffs.

---

## 3. Generic Reconstruction & Rig Validation Gates (Preventing Future Haruto Failures)

Add the following character-agnostic checks to `auditCharacterPack()` / `prep-pipeline.js` when implementing `M9.4`:

1. **Metric Normalized Coordinate System:** Store bone lengths and offsets normalized to `baseHeightCm` (or canonical rig units `1000 px = character height`), never per-character ad-hoc scales (`0.75`, `0.83`, `0.90`).
2. **Silhouette Consistency Check vs. Turnaround Reference:** Automatically compare neutral assembled rig height/width silhouette slices (`5%, 20%, 45%, 74%, 90%`) against the character's approved `front.png` turnaround inside `auditCharacterPack()`, warning cleanly when collar, waist, thigh, or ankle widths diverge beyond tolerance (`±5%`).
3. **Zero Internal Joint-Ink Gate:** Automatically flag interior high-contrast dark contour rings blocking limb mid-spans when parts are marked `deformType: "mesh_lbs"`.
4. **Articulation Bend Smoke Check (`35°` Elbow / Hip / Knee):** Render a generic automated multi-pose rig check during Vault verification to catch joint separation, cuff clipping, or missing back-occlusion layers *before* scene production begins.

---

## 4. Mapping Haruto Lessons to M9.4–M9.7 Modules

| Lesson Observed on `CHAR_HARUTO` | Target Engine Module |
|---|---|
| `resolveKinematicHierarchy()` did sum-only offsets (children detached when parent rotated) | `engine/rigging/skeleton-2d.js` — full 2×3 affine matrix propagation (`M_world = M_parent * T(offset) * R(angle) * S(scale)`). |
| Rigid rotated limb bitmaps pinch/crack at elbows, knees & hips | `engine/render2d/mesh-deformer.js` — Canvas2D `M×N` Linear Blend Skinning textured triangle mesh (`meshIndices`, `weights`). |
| Wristband, hands, shoes, and angle turns cannot mutate statically | `engine/rigging/skeleton-2d.js` — slot `attachmentVariant` + dynamic `zOrder` tracks keyed cleanly on `stepped` timeline curves. |
| Extreme poses (`running`, high kicks, dynamic foreshortening) break rigged parts | `M9.4` Hybrid Rig-to-Cel Arbiter (`engine/animation/cel-sheet.js` + `skeleton-2d.js`) swapping cleanly to `M9.3` unique cel frames. |
| Floating heels/ankles under rotation | `engine/rigging/skeleton-2d.js` `solveTwoBoneIK()` + `M9.6` `groundPlaneY` foot-lock constraint. |
