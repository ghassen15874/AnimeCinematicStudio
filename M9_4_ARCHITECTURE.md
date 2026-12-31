# M9.4 ARCHITECTURE — GENERIC 2D SKELETAL RIGGING, MESH DEFORMATION & HYBRID CEL ENGINE

**Project:** `AnimeCinematicStudio`
**Status:** Implemented & Validated

---

## 1. Architectural Principles

1. **Strictly Character-Agnostic Design:**
   Zero character IDs, bone names, pixel dimensions, colors, or Haruto coordinates exist inside generic engine modules (`engine/rigging/skeleton-2d.js`, `engine/animation/mesh-deformer.js`, `engine/rigging/hybrid-cel-rig.js`). Every skeleton, constraint, IK chain, mesh topology, slot variant, and cel bridge is supplied declaratively via character metadata and validated schemas.
2. **Mathematical Precision (`M_world = M_parent × M_local`):**
   Every parent-child bone relationship composes a full 2D column-major `[a, b, c, d, tx, ty]` affine transform so parent translations, rotations, and non-uniform scales propagate accurately down to all descendant sockets and effectors (replacing flat offset summation).
3. **M9.3 Authoritative Timing Preservation:**
   `CelAnimationClip` and `CelXSheet` (`engine/animation/cel-sheet.js`) remain the single authoritative frame-timing system (`t = frameIndex / fps`, `1s / 2s / 3s` exposure cadences). `CharacterRig2D` integrates cleanly as a layer renderer (`type: 'character_rig_2d'`) driven by recursive `createKeyframesTrack` interpolation (`engine/timeline/timeline.js`) and M9.3 slot/hybrid X-sheet overrides.

---

## 2. Module Responsibilities

| Module | Path | Responsibilities |
|---|---|---|
| **2D Skeleton & IK Solver** | [skeleton-2d.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/rigging/skeleton-2d.js) | Topological cycle-checked bone graph, `createMat2D` / `multiplyMat2D` / `invertMat2D` / `decomposeMat2D`, local <-> world coordinate conversion, named sockets, joint limits (`minDeg/maxDeg`, scale/offset bounds), `inheritRotation`/`inheritScale`, analytical 2-bone Law-of-Cosines IK with configurable `bendDirection` (`±1`) and effector angle lock, precomputed bind inverse matrices (`inv(M_bind)`). |
| **2D Triangulated Mesh Deformer** | [mesh-deformer.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/animation/mesh-deformer.js) | `DeformableMesh2D` validation (finite vertices/UVs, non-degenerate triangles, strict normalized weights `sum = 1.0`, top-4 packed influences), Pose-Space Correctives (`correctives[]`), zero-allocation CPU Linear Blend Skinning (`deformMeshLBS`), exact 2D XY-plane Dual Quaternion Skinning (`deformMeshDQS`), `buildChainStripMesh()`, CPU RGBA textured rasterizer (`rasterizeDeformedMeshRgba` with strict per-pixel ownership), and Chromium Canvas2D renderer (`drawDeformedMeshCanvas2D` with uniform mitered polygon edge bleed eliminating diagonal triangle hairlines). |
| **Hybrid Cel-Rig Controller** | [hybrid-cel-rig.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/rigging/hybrid-cel-rig.js) | `CharacterRig2D` runtime combining `Skeleton2D`, `DeformableMesh2D[]`, rigid/variant/cel-bound `slots[]`, and optional character-level M9.3 `hybridCelClip` arbitration (`skeletal_mesh <-> cel_drawing` on integer frames), returning immutable pose snapshots safe for `Compositor2D.deepFreeze()`. Renders identically to CPU RGBA (`renderCharacterRig2DRgba`) and Canvas2D (`renderCharacterRig2DToCanvas2D`). |
| **Schemas & Vault Storage** | [schemas.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/schemas/schemas.js), [character-vault.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/assets/character-vault.js) | Additive contracts (`bone_def`, `ik_chain_def`, `skeleton_def`, `mesh_2d`, `rig_slot_def`, `character_rig_2d`), semantic validation, plus traversal-safe `saveCharacterRig()` / `loadCharacterRig()` in `vault/characters/CHAR_<ID>/rigs/`. |
| **Pipeline Integration** | [compositor-2d.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/render2d/compositor-2d.js), [scene-composer.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/composition/scene-composer.js), [browser-stage.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/composition/browser-stage.js), [deterministic-renderer.js](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/engine/renderer/deterministic-renderer.js) | Evaluates `type: 'character_rig_2d'` layers under 2.5D perspective camera & `AssetReadinessManager` pre-decoding barriers, surfaces `rigLayers` in `getStageAudit()` & QC reports, and preserves M1–M9.3 backwards compatibility. |

---

## 3. Skinning Strategy Comparison: LBS vs. DQS vs. Correctives

Measured on synthetic 20-row continuous limb geometry across `30° -> 135°` flexion:

| Bend Angle | LBS Area Retention | DQS Area Retention | Observed Visual Behavior |
|---|---|---|---|
| `-30°` | `98.6%` | `100.0%` | Both clean on mild bends. |
| `-60°` | `94.8%` | `99.9%` | Slight LBS inner crease pinching begins; DQS preserves full thickness. |
| `-85°` | `90.6%` | `99.8%` | LBS loses ~9.4% joint area; DQS keeps rounded organic elbow silhouette. |
| `-110°` | `86.1%` | `99.6%` | Noticeable LBS inward pinching; DQS avoids candy-wrapper collapse. |
| `-135°` | `82.3%` | `99.3%` | Extremes above ~110° should transition via corrective shapes or `M9.3` unique cel frames. |

**Architectural Selection:** `mesh-deformer.js` supports **`dqs`**, **`lbs`**, **`rigid`**, and **`correctives[]`** selectively per mesh slot, using CPU evaluation by default (`0.0544 ms` per full 4-mesh 400-vertex 2-IK character evaluation — `~765×` faster than the `41.67 ms` 24 FPS frame budget!).
