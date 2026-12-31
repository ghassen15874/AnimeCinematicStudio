# HARUTO RECONSTRUCTION — ARCHITECTURE DECISION

**Project:** `AnimeCinematicStudio`
**Context:** Post-Phase-2 Audit Decision prior to Milestone `M9.4` (2D Skeletal Rigging, Mesh Deformation & Hybrid Cel Switching)

---

## 1. Core Architectural Decision

**DECISION:** **STOP bitmap-hacking Haruto's Phase 2 doll-joint PNGs and DO NOT attempt production episodes on rigid affine sprite assembly (`reconstructCharacterFromParts`).**

Instead, adopt a **Clean Two-Track Architecture aligned directly with Milestone `M9.4` + Strict Rig-Ready Asset Contracts**:

1. **Rigging & Deformation (`M9.4` Engine Upgrade — Generic):**
   Implement **Bone Skeleton + Linear Blend Skinning (LBS) 2D Triangle Mesh Deformation (`skeleton-2d.js` + `mesh-deformer.js`) + Hybrid Cel Override**, allowing limbs (`upper_arm+lower_arm`, `hips+thigh+calf`), spine/torso garments, and secondary hair/clothing to deform along smooth continuous contour curves without cutout notches or black seam scars.
2. **Rig-Ready Asset Standard (`M9.2` Asset Contract + Art Production — Generic & Per-Character):**
   Classify separated character assets explicitly into **Mesh-Continuous Strips** (e.g., full arm strip or high-overlap sculpted limb without dark internal joint rings), **Structural Rigid Slots** (skull, eyes, shoes per view, props), **Transition / Occlusion Caps** (closed neck-to-turtleneck cylinder, hip/groin drape flap, sleeve cuff interior), and **Slot Variants** (hand gesture banks, multi-angle `front` / `3q` / `profile` / `back` views, plus `M9.3` unique cel frames for extreme perspective turns/combat).

---

## 2. Classification Matrix: What Requires `[A]` / `[B]` / `[C]` / `[D]`

| Character Zone / Issue | Primary Fix Category | Exact Technical / Artistic Action Required |
|---|---|---|
| **Static Transform / Proportions** (head scale, arm splay angles, child socket rotation) | `[A]` Transform & Hierarchy Math | Ensure `resolveKinematicHierarchy` (or `M9.4` bone solver `skeleton-2d.js`) rotates child bone offsets by parent world rotation (`R_parent * localOffset`), rather than translation-only addition. |
| **Chroma Spill, Wristband Isolation, Layer Separation** | `[B]` Segmentation & Prep Cleanup | Separate welded accessories (`wristband`, `collar`) out of limb plates; keep zero dark interior cut outlines on mesh-deformable limb/trouser skins during asset prep. |
| **Turtleneck Cylinder, Rear Collar Rim, Multi-Pose Hands (`5–8` grips), Multi-Angle Feet** | `[C]` New Transition & Variant Artwork | Paint missing structural transition pieces (`neck_base` extending behind white V-collar, `rear_collar_back`, `hip_drape_skirt`/trouser bridge, `hand` library, `foot_front`/`3q`/`profile`/`back` variants). Cannot be fabricated by transforming existing stickers. |
| **Elbow Flexion, Knee Flexion, Spine Twist, Trouser-Pelvis Continuity, Shoulder Cloth Fold** | `[D]` Skeletal Mesh Deformation (LBS) + Hybrid Cel | Replace multi-sticker rigid tubes with continuous triangle-grid skinned meshes driven by `2–4` spine/limb bones (`2-bone IK` + `mesh-deformer.js`), falling back seamlessly to `M9.3` hand-drawn cel frames for extreme foreshortening or rapid smears (`> 110°` joint crease or full body turn). |

---

## 3. Suitablity Assessment of Existing `CHAR_HARUTO` Assets

Honest disposition of Haruto's current `vault/characters/CHAR_HARUTO/` assets so future work wastes zero effort:

| Asset Group | Suitability Verdict | Production Disposition |
|---|---|---|
| **`originals/` + `turnarounds/` (`front`, `three_quarter`, `side`, `back`)** | **KEEP (Canonical Identity & Modeling Reference)** | Fully consistent anime character sheet; serve as ground truth for proportions, palette, clothing lines, and `M9.3` cel redraws. |
| **`expressions/` (`6` states + closeup)** & **`poses/` (`6` action poses)** | **KEEP (`M9.3` Reference & Expression Bank Base)** | Useful for facial blend/cel lip-sync references (`M9.5`) and key-pose templates. |
| **`head.png`, `hair_front.png`, `hair_back.png`, `wristband.png`, `foot_l/r.png`** | **REUSABLE WITH LIMITS (`3/4`-front structural slots)** | Clean sharp anime line art usable as rigid structural/accessory slots in `front`/`near-front` shots (provided rear hair & collar layering is fixed). |
| **`parts/hips.png`, `upper_leg_l/r.png`, `lower_leg_l/r.png`, `torso.png`, `upper_arm_l/r.png`, `lower_arm_l/r.png`** | **RETIRE AS RIGID STICKERS FOR FINAL SHOTS** | Useful *only* as interim smoke-test fixtures during `M9.4` mesh-deformer & IK math unit/integration development (`CHAR_HARUTO` test rig). For production-grade animation, they must be replaced/re-segmented into **joint-ring-free continuous arm/leg meshes**, a **split jacket/undershirt/collar torso**, and clean **pose/angle packs**. |

---

## 4. Recommended Next Development Phase

**DO NOT run "Phase 3" pixel-tweaks on `CHAR_HARUTO`.**

### Proceed to **Milestone `M9.4` — 2D Skeletal Rigging, Mesh Deformation & Hybrid Cel Switching** (with Rig-Ready Prep Upgrades):
1. **Build the Generic Engine First (`M9.4`):**
   - `engine/rigging/skeleton-2d.js`: Proper hierarchical bone matrices (`R_parent * localOffset`), `2-bone analytical IK` (`solveTwoBoneIK`) with ground plane clamping, and dynamic runtime slot `zOrder` + variant swaps (hands, feet, view angles).
   - `engine/render2d/mesh-deformer.js`: Canvas2D textured triangle grid (`Linear Blend Skinning`) with seam-free contour preservation and subtle fold/crease overlay support—explicitly solving the `[D]` elbow, knee, spine, and continuous trouser deformation failures proven in Plate 03.
   - **Hybrid X-Sheet Switching:** Seamless frame-by-frame transition between `M9.4` deformable bone/mesh rigs (`12 fps` / `24 fps` subtle acting & walks) and `M9.3` unique cel drawings (`smear` frames, extreme turns, martial poses).
2. **Validate Against Both Rig Math Tests AND Real Visual Benchmark:**
   - First validate mesh deformation continuity (`0°` to `110°` continuous bent arm/trouser without contour breaks) using continuous test limbs extracted/generated without puppet rings.
   - Simultaneously enforce the **Character Production System Requirements** (`CHARACTER_PRODUCTION_SYSTEM_REQUIREMENTS.md`) before generating any new production characters (`M9.5–M9.7`), so **every future character imports rig-ready by design**.
