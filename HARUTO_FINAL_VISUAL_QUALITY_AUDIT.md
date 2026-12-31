# HARUTO RECONSTRUCTION — FINAL VISUAL QUALITY AUDIT

**Project:** `AnimeCinematicStudio`
**Subject:** `CHAR_HARUTO` (Haruto Vance) — Phase 2 Rigid-Part Reconstruction vs. Approved Turnaround References
**Audit Mode:** Strictly Read-Only Engineering & Visual Development Review

---

## Executive Verdict: **NOT SUITABLE AS-IS FOR PRODUCTION RIGGING**

Although Phase 1 (kinematic hierarchy + uniform scale normalization) and Phase 2 (source-part cleanup + vector hand synthesis) substantially improved Haruto compared to the Phase 0 cutout baseline, the latest reconstruction ([full_body_reconstructed.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/previews/full_body_reconstructed.png)) **still falls below professional anime production quality**.

Stopping random pixel-level patching is the right call: further bitmap row-warping or alpha-feathering **cannot resolve the remaining visual and biomechanical defects** because those defects are caused by:
1. **Incompatible source-part segmentation** in the generated sticker sheets ([parts_upper_2d.jpg](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/originals/parts_upper_2d.jpg), [parts_lower_2d.jpg](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/originals/parts_lower_2d.jpg)) — pre-baked doll ball-joints, mismatched perspective angles, and single-view-only parts.
2. **Fundamental limitations of rigid affine sprite compositing** (`reconstructCharacterFromParts()` / `blitRgbaTransformed()` in [prep-pipeline.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/assets/prep-pipeline.js)), which cannot bend continuous cloth, knees, elbows, or spines without silhouette breakage.

---

## 1. Visual Evidence Plates (Read-Only Annotations)

- **Plate 01 — Height-Normalized Reference Comparison:** [01_front_vs_reconstructed_side_by_side.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_final_quality_audit/01_front_vs_reconstructed_side_by_side.png)
- **Plate 02 — Defect Taxonomy Overlay (`[A]`–`[D]`):** [02_annotated_defect_breakdown.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_final_quality_audit/02_annotated_defect_breakdown.png)
- **Plate 03 — Articulation Stress Proof:** [03_rig_deformation_stress_analysis.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_final_quality_audit/03_rig_deformation_stress_analysis.png)

---

## 2. Quantitative Silhouette & Proportion Comparison

Comparing tight foreground bounds of approved [front.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/turnarounds/front.png) (`339×682`, `aspect 0.497`, `~6.55` heads) against Phase 2 [full_body_reconstructed.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/previews/full_body_reconstructed.png) (`438×995`, `aspect 0.440`, `6.38` heads):

| Normalized Height (`p`) | Landmark | `front.png` Total Width (`wPct`) | Phase 2 Total Width (`wPct`) | `front.png` Body/Leg Width (`legTotalPct`) | Phase 2 Body/Leg Width (`legTotalPct`) | Observable Quality Deviation |
|---|---|---|---|---|---|---|
| `5% – 15%` | Hair Crown -> Chin | `13.0% -> 8.5%` | `12.9% -> 9.3%` | — | — | Head/hair volume now closely matched (`≤ 0.8%` variance). |
| `20%` | Lower Neck / Collar | **`11.9%`** | **`16.6%`** | `11.9%` | `16.3%` | **`+4.7%` wider collar notch:** `torso` V-lapel sits open & wide instead of hugging a tall closed turtleneck cylinder as in `front.png`. |
| `30% – 40%` | Sleeves / Chest / Upper Arms | `29.6% -> 36.8%` | `27.0% -> 31.5%` | `29.6% -> 27.4%` | `24.2% -> 15.8%` | Narrower arm flare; short sleeve angle (`~18°` baked + `6°`) disagrees with chest shoulder slope. |
| `45% – 55%` | Waist Hem / Fingertips | **`40.9% -> 49.6%`** | **`35.8% -> 43.8%`** | `18.6% -> 18.9%` | `17.4% -> 14.9%` | Arms hang ~5% narrower than `front.png` natural A-stance; wrist-to-hand join narrows artificially before the palm. |
| `60% – 65%` | Upper / Mid Thighs | `19.5% -> 19.5%` | `17.4% -> 18.0%` | **`16.7% -> 14.7%`** | **`14.5% -> 14.3%`** | **Lack of thigh taper:** `front.png` has sculpted quads tapering smoothly; reconstructed legs read flat and cylindrical. |
| `74% – 85%` | Knees -> Calves | `20.7% -> 21.4%` | `18.8% -> 19.3%` | **`12.6% -> 10.6%`** | **`13.2% -> 12.6%`** | **Stovepipe ankle / knee discontinuity:** `Phase 2` ankles remain `+2.0%` thicker than `front.png`, flattening athletic calf shape; knees retain rigid shading steps. |
| `90%` | Ankle Cuff / Shoe Top | `22.7%` | `21.9%` | **`10.9%`** | **`13.9%`** | Shoes in `parts_lower_2d.jpg` are painted in fixed ~35° three-quarter perspective with asymmetric vamp height. |

---

## 3. Detailed Subsystem Findings (Assembly Defects vs. Artwork Defects)

### 3.1 Body Proportions & Silhouette
- **Root Cause:** Mixed **Artwork Defect** + **Scaling Constraint**. Even after scaling `head/hair` down to `0.75` and reaching `6.38` heads, each individual part in `parts_upper_2d.jpg` and `parts_lower_2d.jpg` was illustrated in isolation (e.g., wide cylindrical thighs vs. thin bicep overlap, large stylized sneakers vs. slimmer jacket torso), creating proportion tension across joints that uniform bone scaling cannot reconcile.

### 3.2 Pelvis & Trouser Construction
- **Observation:** `hips.png` was drawn in `parts_lower_2d.jpg` with protruding circular thigh sockets and an open boxy top waistband narrower than a breathing torso. After trimming and row-narrowing in Phase 2, `hips` sits awkwardly as a rigid rectangular block between the black undershirt hem (`torso.png`) and the slimmed thighs (`upper_leg_l/r.png`).
- **Articulation Failure ([03_rig_deformation_stress_analysis.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_final_quality_audit/03_rig_deformation_stress_analysis.png)):** When `upper_leg_l` raises by `-16°` at the hip, the trouser leg leaves an unnaturally straight pocket corner protruding from static `hips` because **human trousers have zero horizontal seam between pelvis and upper thigh** — the fabric spans both continuously and folds dynamically into the groin crease.

### 3.3 Knee & Elbow Contour Continuity
- **Static View:** Eliminating internal black doll-joint circles required row-by-row contour remapping (`upper_leg_l/r.png`, `lower_leg_l/r.png`, `lower_arm_l/r.png`), which flattened fabric shading across the knee and left triangular crease artifacts on `lower_leg` plus slight tone shifts along the forearm.
- **Dynamic View (Critical Blocker):** In [haruto_phase2_joint_bend_proof.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/haruto_phase2_validation/haruto_phase2_joint_bend_proof.png), flexing the elbow (`+12°` over `-32°` upper arm = `44°` bend) clips the outer elbow line and flattens inner arm volume; flexing the knee pinches the back trouser contour. **A human knee/elbow cannot maintain continuous anime line-art and shading volume using overlapping rigid rotated rectangles/circles.**

### 3.4 Hand & Wrist Integration
- **Source Art Gap:** [parts_upper_2d.jpg](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/vault/characters/CHAR_HARUTO/originals/parts_upper_2d.jpg) provides only **one** hand pose (wide open palm-forward splayed fingers), which looks unnatural on an idle A-pose character and cannot make fists, grips, relaxed curls, or pointing gestures.
- **Current Compromise:** Phase 2 synthesized vector-traced relaxed hands (`hand_l/r.png`) in Chromium Canvas. While razor-sharp on line art, the wrist cuff still connects via a static overlapping dome behind `lower_arm` (`left` wristband permanently baked onto `lower_arm_l.png` rather than being an independent accessory slot), preventing clean forearm foreshortening or hand swaps without redrawing the wrist overlap.

### 3.5 Foot Orientation & Stance
- **Source Art Defect:** `foot_l/r` in `parts_lower_2d.jpg` were painted as **static 3/4-angled sneakers with bare pink ankles** on top. Although Phase 2 recolored the pink ankles to dark slate (`#2C3443`), the sneakers remain locked at a single fixed camera angle (~35° outward yaw) with rigid cuffs that cannot plant flat under perspective turns (`side` / `three_quarter` / `back`) or flex cleanly at the toe/ball during a walk cycle (`heel strike -> foot flat -> toe push-off`).

### 3.6 Shoulder, Torso & Hip Transitions
- **Torso-to-Arm:** `torso.png` ends abruptly at a sharp dark armhole slice (`upper_arm_l/r` sit behind `torso` at `zOrder: 35 < 40`), so raising an arm above shoulder height (`> +35°` upward!) either pulls the sleeve cylinder away from the armpit or jams the jacket cuff rigidly through the chest lapel without shoulder/deltoid cloth deformation.
- **Collar:** `front.png`, `three_quarter.png`, `side.png`, and `back.png` all show a snug high dark turtleneck collar emerging cleanly **above** a sculpted white collar ring. In `parts_upper_2d.jpg`, the white collar was fused flat onto `torso` with a hollow grey interior loop — missing both the **turtleneck cylinder layer** and a separate **rear collar rim layer** (`zOrder < head.neck`).
- **Midsection:** `torso.png` is one rigid piece covering chest, jacket, and undershirt down to waist; Haruto cannot twist his ribcage over his hips, lean forward, or animate jacket flap swing independently.

### 3.7 Can Rigid-Part Assembly Support Natural Movement?
**No — for three concrete production reasons:**
1. **Zero Multi-Angle Parts:** Separated parts exist **only** for a single pseudo-front view. `back.png`, `side.png`, and `three_quarter.png` remain monolithic PNGs (`0` separated `3/4` or `profile` rigs exist), making character turns impossible with rigid `CHAR_HARUTO` cutouts.
2. **Rigid Limb Bending Failure:** Rigid sprites break continuous outer contour lines and double-stack inner fold shadows on elbows/knees beyond `~20°` bend.
3. **Rigid Cloth/Torso Failure:** Fused jacket+undershirt+pocket blocks prevent spine S-curves, breathing, jacket flare, shoulder shrug, and natural leg-to-hip trouser creasing.

---

## 4. Defect Classification Summary Table

| Region | Classification | Why |
|---|---|---|
| Head / Hair alignment & scale (`0.75x`) | `[A]` Transform/Pivot (Solved in Phase 2) | Scale & neck pivot fixed head-to-body ratio (`6.38` heads). |
| Left wristband welded onto `lower_arm_l.png` | `[B]` Segmentation Defect | Accessory should be an independent sleeve/wrist slot (`wristband.png`), not baked onto forearm pixels. |
| Elbow / Knee outline cracks under rotation | **`[D]` Mesh / Skeletal Deformation Required** | Rigid 2D bitmaps cannot preserve continuous silhouette curvature across `20°–110°` joint bends. |
| Pelvis / Trouser thigh transition step | **`[C]` + `[D]` New Art + Mesh Deformation** | Must draw seamless upper trousers extending across pelvis/thigh seam and deform smoothly via 2D mesh/weights (plus swap to unique `M9.3` cels for extreme crouch/kick). |
| Neck / Turtleneck / White V-Collar | **`[C]` New Transition Art** | Separate closed black turtleneck neck-base cylinder (`front`/`back` collar occlusion layers) cleanly ordered relative to `head` neck and `torso` jacket. |
| Shoulder / Sleeve jacket lift | **`[C]` + `[D]` New Art + Mesh Rig** | Separate jacket outer shells (`chest`, `lapel`, `sleeve_l`, `sleeve_r`) + weight-painted shoulder mesh or cel swap for arms-overhead poses. |
| Hands (`open`, `relaxed`, `fist`, `grip`, `point`) | **`[C]` New Hand Asset Bank** | A single splayed sticker hand cannot support acting; requires a multi-pose interchangeable hand slot bank. |
| Feet / Sneakers across angles | **`[C]` + `[D]` + Hybrid Cel** | Needs separate flat ankle-cuff transition + `front`/`3q`/`profile`/`back` shoe bank (and optional 2-bone toe hinge mesh for walk push-off). |
