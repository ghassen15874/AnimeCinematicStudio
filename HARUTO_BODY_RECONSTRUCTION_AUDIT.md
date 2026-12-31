# CHAR_HARUTO — Full-Body Reconstruction Forensic Quality Audit

**Project:** `/home/kali/Desktop/DIscover Room/AnimeCinematicStudio/`  
**Subject:** `vault/characters/CHAR_HARUTO/previews/full_body_reconstructed.png` vs Approved References & 19 Rig Parts  
**Audit Scope:** Read-only visual, anatomical, metadata, and source-code inspection. Zero accepted assets, M9.3 code, or M9.4 systems modified.

---

## 1. Executive Summary

`full_body_reconstructed.png` (`1040×1520` canvas, `353×1163` character bounding box) does **not** match the anatomical proportions, joint continuity, or silhouette of Haruto Vance's approved references (`turnarounds/front.png`, `poses/standing.png`, `poses/identity_full.png`).

Forensic inspection proves the defects come from **two distinct sources**:
1. **Assembly & Script Defects (`import_haruto_pack.mjs` `fullReconSpecs` lines 295–313):** Arbitrary mismatched scales (`torso: 1.12`, `hips: 0.90`, `head: 0.88`, `hand: 0.44`), inverted `zOrder` hierarchy (`head > torso`, `lower_arm > upper_arm`, `upper_leg > lower_leg > foot`), dead-vertical limb rotations (`rot: ±4..6°` on arms, `0°` on legs) instead of natural A-stance, and ignoring `character.json` socket hierarchy entirely (`fullReconSpecs` hardcodes ad-hoc `(worldX, worldY)` coordinates that contradict `attachment.offset`).
2. **Source-Part Artwork & Rig-Prep Segmentation Defects (`parts_upper_2d.jpg` / `parts_lower_2d.jpg`):** Even after correcting `zOrder`, stance angles, and pivots in a read-only preview (`05_proposed_corrected_reconstruction_preview.png`), four artwork issues remain unfixable by transform math alone: heavy dark `#121624` ink outlines sealing internal overlap caps (`upper_arm`, `lower_arm`, `hips`, `upper_leg`, `lower_leg`), bare skin ankle hemispheres on `foot_l`/`foot_r`, flat splayed palm-forward `hand_l`/`hand_r` drawn ~2× oversized relative to forearms, and a sleeveless vest `torso.png` paired with closed-cap sleeves whose curved shoulder seams clash when angled.

**Readiness Implication:** Passing `completeForFullRigging: true` in `validation_report.json` verifies *asset inventory completeness* (19/19 files present with clean alpha mattes), **not** anatomical rig readiness. Correcting assembly code alone is insufficient for production skeletal animation (`M9.4`); both assembly normalization and targeted internal-cap/hand/ankle part preparation are required before animating full-body joints cleanly.

---

## 2. Quantitative Anatomical Comparison (`turnarounds/front.png` vs `full_body_reconstructed.png`)

Measurements extracted directly from alpha/RGB pixel scans (`audit_haruto_anatomy.mjs`):

| Metric | Approved `turnarounds/front.png` | Current `full_body_reconstructed.png` | Measured Deviation / Finding |
|---|---|---|---|
| **Opaque Bounding Box** | `339 × 682` px (`aspect w/h = 0.497`) | `353 × 1163` px (`aspect w/h = 0.304`) | Reconstructed silhouette width-to-height is **38.8% narrower** (compressed A-pose + close legs). |
| **Head-to-Body Ratio** | Crown `y=4`, Chin `y=113` -> `headH=110px` (**6.20 heads**, head = `16.1%`) | Crown `y=244`, Chin `y=442` -> `headH=198px` (**5.87 heads**, head = `17.0%`) | Shorter apparent stature due to compacted upper-to-lower vertical seating & truncated lower stance despite shrunk `head` (`0.88`). |
| **Neck & Collar Alignment (`16%` H)** | Dark high-neck collar wraps cleanly **in front of** neck (`width = 46px`, `6.7%` H) | `head` (`zOrder: 44`) renders bare rounded neck bottom **over** dark collar (`zOrder: 40`), span `99px` (`8.5%` H) | **Confirmed Z-order bug (`D1`).** Neck peg sits in front of turtleneck instead of inside socket. |
| **Shoulder Width & Torso (`28–36%` H)** | Jacket torso = `127px` (`18.6%` H); chest+sleeves `188px` (`27.6%` H) | `torso` scaled **`1.12x`** (`244px` wide, `342px` tall) at `zOrder: 40` clips `upper_arm` (`z=34`, `cx ± 102`) | **Confirmed scale & z-order bug (`D2`).** Sleeves are buried under inflated vest wall, pinching upper shoulders. |
| **Elbow Position (`36%` H)** | Smooth sleeve-to-bicep-to-forearm taper at jacket hem (`y=249`) | `lower_arm` (`scale: 0.65`, `zOrder: 37`) placed **in front of** `upper_arm` (`zOrder: 34`) & shifted `26px` laterally (`cx ± 128` vs `102`) | **Confirmed Z-order & axis break (`D3`).** Exposes bulbous rounded elbow domes bulging sideways under sleeves. |
| **Arm Span & Hand Size (`44–50%` H)** | Arms angled ~`21°` outward (`span = 318px`, `46.6%` H); relaxed edge-on hands (`~29px` wide each) | Near-vertical arms (`rot: ±4..6°`, `span = 320px`, `27.5%` H); flat splayed open-palm `hand` (`138×206` native shrunk to **`0.44x`** = `61×91px`) | **Assembly + Artwork defect (`D4`).** `0.44x` scale distortion & unnatural palm-forward splayed pose; `zOrder: 35 < 37` leaves wrist dome overlapping palm. |
| **Waist & Pelvis (`44–54%` H)** | Smooth transition (`jacket 127px` -> `waist/pelvis 111px`) cleanly draped into thighs (`crotch = 55%` H) | `torso` (`1.12x` = `244px` wide) overlaps `hips` (**`0.90x`** = `220px` wide); hanging dark thigh-cap flaps sit in front (`z=30 > upper_leg z=26`) | **Assembly + Artwork defect (`D5`).** Narrowed `hips` (`0.90`) under `1.12` torso creates pinched pelvis silhouette and double-creased thigh sockets. |
| **Thigh / Knee / Calf (`60–84%` H)** | Smooth tapered trousers (`57px` thigh -> `45px` knee -> `38px` calf), clean separation (`19px` thigh gap = `2.8%` H) | `upper_leg` (`scale: 0.96`, `z=26`) sits cleanly over `lower_leg` (`0.98`, `z=24`), cutting a **dark horizontal knee-cap ring** (`D6`); slice reveals `3` fragmented blobs at `72%` & `84%` | **Artwork contour defect + tight alignment (`D6`).** Closed `#121624` outlines on knee overlap caps create visible cartoon rings regardless of Z-order. |
| **Ankle & Shoe Alignment (`93–97%` H)** | Trousers drape **over** shoe tongues (zero bare skin exposed); inside ankle gap = **`84px` (`12.3%` H)**; symmetric A-stance (`~3°`) | `foot` (`scale: 1.00`, `zOrder: 22`) sits behind narrow `lower_leg` (`zOrder: 24`, cuff narrower than `foot` ankle dome), leaking **bare pink ankle blobs** symmetrically; inner ankle gap collapses to **`6px` (`0.5%` H)** | **Assembly + Artwork defect (`D7`).** Pinching legs straight (`cx ± 54`, `rot: 0°`) jams shoes nearly touching while bare flesh domes protrude outside cuffs. |
| **Left / Right Symmetry** | Balanced asymmetric lapel + left-wristband design (`front.png`) | Left/right limb geometry visually mirrored (`±54`, `±102`, `±128`, `±142`), asymmetric visual weights from lapel clip vs wristband OK; tiny asymmetric `1px` file diffs (`lower_leg_l 104px` vs `r 105px`) | Minor pixel rounding negligible; primary silhouette rigidity comes from `rot: 0°` leg placement and flat `hand` sprites. |

---

## 3. Code & Metadata Root-Cause Trace

Inspection of [import_haruto_pack.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/import_haruto_pack.mjs), [prep-pipeline.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/assets/prep-pipeline.js), and [character.json](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/character.json) isolates exact defects in the reconstruction pipeline:

1. **`character.json` Socket Metadata Ignored by Reconstruction (`import_haruto_pack.mjs` lines 292–324):**
   - Lines 60–248 store `attachment: { parentSocket, offset, zOrder }` inside `character.json` (where e.g. `head zOrder = 34 < torso zOrder = 40`, `upper_arm zOrder = 35`, `lower_arm zOrder = 38`, `wristband` and `jacket_collar_lapel` registered).
   - However, `fullReconSpecs` (`lines 295–313`) **ignores `character.json` entirely** and uses completely different hardcoded `zOrder` values (`head` changed from `34 -> 44`!), completely different arbitrary per-part `scale` multipliers (`0.44` to `1.12`), and unparented canvas-absolute `(worldX, worldY)` offsets!
2. **Hardcoded Arbitrary Scaling Distorts Native Reference Consistency:**
   - Normalized against `front.png` (`torso = 132×185`, scale factor `1.65x` to `torso.png = 218×306`), `parts_upper_2d.jpg` and `parts_lower_2d.jpg` were generated by AI at **non-uniform relative zoom scales**:
     - `torso`: `1.65x` reference (needs `~1.00`) -> inflated to `1.12`!
     - `head` / `hair`: `~1.75x` reference (needs `~0.90–0.94`) -> shrunk to `0.88`!
     - `upper_arm`: `~1.85x` reference -> `0.78`, `lower_arm`: `~2.1x` -> `0.65`, **`hand`: `~3.3x` -> `0.44`**!
     - `hips`: `~1.80x` -> `0.90`, `upper_leg` / `lower_leg`: `~1.70x` -> `0.96 / 0.98`, `foot`: `~1.85x` -> `1.00` (oversized ankles!).
3. **`reconstructCharacterFromParts()` Algorithm Limitations (`engine/assets/prep-pipeline.js`):**
   - Uses naive nearest-neighbor pixel sampling (`Math.floor` inverse affine transform) with alpha-over compositing (`alpha > 0`) on discrete parts.
   - Has **no hierarchical bone-chain kinematics** (`parentSocket` evaluation), **no seamless alpha mask / joint sleeve blending**, and zero anti-aliased bilinear resampling during rotation, exacerbating hard black outlines at overlapping joint seams.
4. **Incorrect Segmentation / Redundant Parts in `parts_lower_2d.jpg`:**
   - `wristband` (`86×60`) and `jacket_collar_lapel` (`136×288`) were segmented from `parts_lower_2d.jpg` and registered in `character.json`, yet both accessories are **already painted integrally onto `lower_arm_l.png` and `torso.png`**, making those 2 registered parts unused duplicates (only 17 of 19 parts can be drawn).

---

## 4. Separation of Defects: Assembly vs Source Artwork

| Defect ID | Description | Category | Fixable Without Modifying Art? |
|---|---|---|---|
| **D1** | Neck bare bottom overlaps turtleneck collar (`head z=44 > torso z=40`) | **Assembly Defect** (`zOrder`) | **Yes** (`head zOrder < torso zOrder`) |
| **D2** | `torso` (`1.12`) clips sleeve roots (`upper_arm z=34`) & pinches `hips` (`0.90`) | **Assembly Defect** (`scale` & `offset`) | **Partially** (fixing scale/pos helps, though sleeveless torso edge doesn't merge cleanly with rounded sleeve dome) |
| **D3** | Bulging elbow bulbs (`lower_arm z=37 > upper_arm z=34`, shifted `26px`) | **Assembly Defect** (`zOrder` & axis) + **Artwork** (inked elbow dome) | **Partially** (reversing `zOrder` & aligning collinear `±21°` hides forearm bulb behind sleeve/bicep, leaving only upper_arm's closed bottom ink line) |
| **D4** | Undersized (`0.44x`) flat open-palm hands facing viewer | **Artwork Defect** (`parts_upper_2d.jpg` pose & 2× scale) + **Assembly** (`zOrder`) | **No** (can swap Z-order behind forearm cuff, but open-palm artwork itself mismatches `front.png` neutral pose) |
| **D5** | Double-creased hanging thigh-socket flaps (`hips.png`) | **Artwork Defect** (`parts_lower_2d.jpg` heavy dark contours around thigh balls) + **Assembly** (`0.90` scale) | **No** (thick dark outline on `hips` & `upper_leg` sockets creates double seam in any layer order) |
| **D6** | Dark horizontal ring cutting across knees (`upper_leg` / `lower_leg` knee caps) | **Artwork Defect** (closed `#121624` outlines on knee overlap domes) | **No** (internal knee overlap boundaries must be contour-cleaned/feathered so calf & thigh blend seamlessly) |
| **D7** | Bare pink ankle balls protruding above shoes (`foot_l/r.png`) & `6px` shoe gap | **Assembly Defect** (`zOrder`, `scale=1.0`, `rot=0`) + **Artwork** (bare ankle drawn on shoe asset) | **Partially** (`foot zOrder < lower_leg zOrder` + `0.86` scale + `±2.2°` leg stance hides ankle dome cleanly in static A-pose, though leg bends will re-expose bare skin unless painted dark trouser cuff) |
| **D8** | Stiff straight limbs & nearly touching ankles (`0.5%` gap vs `12.3%` in `front.png`) | **Assembly Defect** (`rot`, `worldX`) | **Yes** (applying `±21°` arm A-pose and `±2.5–3°` leg A-stance restores natural silhouette) |

---

## 5. Visual Evidence Plates Generated (Read-Only in `previews/haruto_body_audit/`)

All 5 visual audit plates were rendered cleanly without altering any file inside `vault/characters/CHAR_HARUTO/`:

1. **Original vs Standing vs Reconstructed Comparison:** [01_side_by_side_comparison.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_body_audit/01_side_by_side_comparison.png)
2. **Anatomical Alignment Overlay (`H0..H6.2` Head-Unit Grid):** [02_anatomical_alignment_overlay.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_body_audit/02_anatomical_alignment_overlay.png)
3. **Joint, Pivot & Z-Order Visualization:** [03_joint_and_pivot_visualization.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_body_audit/03_joint_and_pivot_visualization.png)
4. **Annotated Defect Sheet + Culprit Source Part Crops:** [04_annotated_defect_sheet.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_body_audit/04_annotated_defect_sheet.png)
5. **Proposed Assembly-Only Correction Preview (Read-Only Proof):** [05_proposed_corrected_reconstruction_preview.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_body_audit/05_proposed_corrected_reconstruction_preview.png)

*Visual Proof Note from Plate 5:* Inspecting [05_proposed_corrected_reconstruction_preview.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_body_audit/05_proposed_corrected_reconstruction_preview.png) confirms that pure assembly fixes (`zOrder`, collar seating, `±21°` shoulder alignment, `±2.5°` leg stance) cleanly resolve the neck overlap (`D1`), floating elbow bulbs (`D3`), bare ankle protrusions (`D7`), and pinched shoe stance (`D8`)—while simultaneously proving visually that heavy closed contour lines on `upper_arm` sleeves/elbows, `hips`/`upper_leg` sockets (`D5`/`D6`), and splayed `hand` artwork (`D4`) require source-part preparation fixes rather than scaling hacks.

---

## 6. Concrete Correction Plan (Awaiting Explicit `GO`)

Preserves 100% of Haruto Vance's approved design (face, cobalt hair + cyan lock, amber eyes, navy cropped asymmetrical jacket, white V-collar, charcoal tee, cyan/white left wristband, slate trousers, white/crimson sneakers):

### Phase 1 — Assembly & Kinematics Normalization (Safe Code Update)
1. Upgrade `reconstructCharacterFromParts()` in `engine/assets/prep-pipeline.js`:
   - Evaluate parent-child socket chains (`torso -> hips`, `torso -> head -> hair_front/back`, `torso -> shoulder -> upper_arm -> elbow -> lower_arm -> wrist -> hand`, `hips -> upper_leg -> lower_leg -> foot`) rather than raw independent screen coordinates.
   - Add bilinear filtering during rotation/scaling instead of nearest-neighbor truncation.
2. Replace `fullReconSpecs` in `vault/import_haruto_pack.mjs` & unify `character.json`:
   - Correct layer Z-order (`hair_back: 18 < foot: 20 < lower_leg: 24 < upper_leg: 26 < hand: 29 < lower_arm: 31 < hips: 33 < upper_arm: 36 < head: 38 < torso: 40 < hair_front: 52`).
   - Normalize scales uniformly to match `front.png` reference proportions (`6.20` heads tall, matching `torso = 1.00`, zero arbitrary `1.12` chest inflation) and apply anatomical A-stance (`rot: ±21°` arms, `±2.5°` legs, ankle separation `~12%` height).
   - Resolve the `wristband` / `jacket_collar_lapel` duplicate registration cleanly (mark explicitly as `accessory_overlay` or clean duplicate slots rather than silent mismatches).

### Phase 2 — Rig-Ready Joint Cap & Limb Artwork Cleanup (Required Before M9.4 Rigging)
1. **Contour-free Internal Joint Overlap Margins (preserving `originals/` immutable):**
   - Generate clean prepared variants (into `parts/` with new SHA-256 hashes, preserving `originals/` untouched) removing heavy black `#121624` outer contour lines along **internal concealed overlap edges** of `hips` (thigh openings), `upper_leg` (top hip & bottom knee domes), `lower_leg` (top knee dome), `upper_arm` (inner shoulder cap & elbow bottom), and `lower_arm` (top elbow dome) so joints blend continuously without dark crease rings during FK/IK rotation.
2. **Trouser-Matched Foot Sockets:** Replace bare pink flesh ankle domes on prepared `foot_l`/`foot_r` sockets with dark slate trouser tongue overlaps (`#1B212C`) so ankles never leak skin during walking/running poses.
3. **Neutral A-Pose Side-View Hands (`hand_l`, `hand_r`):** Prepare relaxed neutral turnaround-matched hands alongside keeping splayed open hands as selectable M9.4/M9.5 hand swap cels (`hand_open_l/r`), sized identically to `lower_arm` scale (`~1:1` rig ratio without needing `0.44x` shrink).
4. **Rebuild `parts_*` Atlases & Re-Audit:** Regenerate `parts_upper_atlas`, `parts_lower_atlas`, `parts_full_atlas`, `full_body_reconstructed.png`, and verify against `turnarounds/front.png` with silhouette alignment overlay before starting M9.4.

---

**STOP:** Awaiting explicit user `GO` before modifying any reconstruction code, `character.json` metadata, or prepared part assets.
