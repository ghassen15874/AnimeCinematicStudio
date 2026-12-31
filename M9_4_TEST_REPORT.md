# M9.4 TEST REPORT

**Project:** `AnimeCinematicStudio`
**Test Execution Verdict:** **59 / 59 PASSED across 23 suites (0 failures, 0 skipped)**

---

## 1. New M9.4 Test Suites (`10 / 10` Passing across `4` Suites)

| Suite | Scope Covered | Result |
|---|---|---|
| [tests/m9/m9_4_slice1_unit.test.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/tests/m9/m9_4_slice1_unit.test.mjs) | `M_world = M_parent * M_local` matrix propagation, parent rotation child swing, inverse local/world transforms, sockets, cycle & degenerate mesh rejection, LBS vs. DQS bending area retention + CPU PNG proof. | **`3 / 3` passed** |
| [tests/m9/m9_4_unit.test.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/tests/m9/m9_4_unit.test.mjs) | M9.4 schemas (`character_rig_2d`, `skeleton_def`, `mesh_2d`, etc.) + M1–M8 schema compatibility, 2-bone analytical IK accuracy (`< 0.25 px`), pole `bendDirection` flip, clamping, Pose-Space Correctives vs. LBS/DQS, nested `rigPose` keyframe interpolation, M9.3 hybrid cel switching, and traversal-safe Vault `saveCharacterRig()`/`loadCharacterRig()`. | **`5 / 5` passed** |
| [tests/m9/m9_4_synthetic_render.test.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/tests/m9/m9_4_synthetic_render.test.mjs) | 3 distinct character archetypes (`175 cm` Humanoid, `115 cm` Chibi, `180 cm` Caped Fighter + M9.3 smear cel) rendered cleanly without engine changes, plus live Chromium `DeterministicRenderer` integration (`character_rig_2d`, `stageAudit.rigLayers`, `seek(12)->seek(0)->seek(12)` bit-identical SHA-256). | **`1 / 1` passed** |
| [tests/m9/m9_4_haruto_experiment.test.mjs](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/tests/m9/m9_4_haruto_experiment.test.mjs) | Non-destructive experimental `CHAR_HARUTO` DQS rig across 5 comparison poses (`Neutral`, `Elbow Bend`, `Knee Stride IK`, `Raised Arm`, `Hip & Leg Lift`) and repeat-seek determinism check. | **`1 / 1` passed** |

---

## 2. Full M9.1 – M9.3 & M1 – M8 Regression Verification

| Scope | Command | Result |
|---|---|---|
| **M9.1–M9.4 Complete M9 Runner** | `for f in tests/m9/*.test.mjs; do node "$f"; done` | **`27 / 27` passed (`9` suites)** (`m9_1` `5/5`, `m9_2` `3/3`, `m9_3` `9/9`, `m9_4` `10/10`) |
| **M1–M8 Full Node + Chromium Suite** | `npm run test:all` | **`32 / 32` passed (`14` suites)** (`npm test` `23/23` + `npm run test:browser` `9/9`) |
| **Legacy Project Load & Composition** | `loadProject('projects/the_last_light')` + `loadScene` + `composeSceneAtTime` | Passed (`the_last_light`, `24 FPS`, `1280×720`, `SC001`–`SC004` loaded cleanly) |
| **Protected Assets Integrity Check** | `git diff --stat -- vault/characters/CHAR_HARUTO/{originals,turnarounds,expressions,poses} projects/` | Empty (zero unintended modifications) |
