# M9.5 READINESS REPORT

**Project:** `AnimeCinematicStudio`
**Next Milestone:** `M9.5 — Facial Acting Rig, Gaze, Auto-Blink & Multilingual Lip-Sync`

---

## 1. Prerequisites Verified Ready After M9.4

1. **Authoritative Skeleton Sockets & Facial Anchors:**
   `Skeleton2D` named sockets (`sockets[]`) inherit exact affine head/neck world coordinates, allowing facial eye/brow/mouth layers or sub-rigs (`M9.5`) to track head tilts (`rotationDeg`), squash/stretch, and breathing motion deterministically without drifting.
2. **Interchangeable Slot Variants & M9.3 Cel Binding:**
   `CharacterRig2D` already resolves slot-level `celClip` tracks (`M9.3` integer-frame exposures) and discrete `variants` (`relaxed`, `fist`, `happy`, visemes `X, M, A, I, U, E, O, FV, TH_L`) per frame—ready to host M9.5 facial expression and editable viseme timelines cleanly.
3. **Vault Asset Packaging & Confinement:**
   `character-vault.js` supports versioned rigs (`rigs/<rigId>.json`) alongside prepared expression plates (`expressions/`) and traversal-safe HTTP delivery in `DeterministicRenderer`.
4. **Deterministic Timing & Legacy Protection:**
   `Compositor2D`, `timeline.js`, and `DeterministicRenderer` guarantee bit-identical random seeking (`seek(N) -> seek(M) -> seek(N)`) for rigged characters integrated with M9.3 X-sheets.

---

## 2. Known Limitations & Remaining Blockers Before Full Character Episodes

1. **Haruto Artwork Pack Limitations (Non-Blocking for M9.5 Facial Engine, Required for Final Episode Production):**
   As documented in [HARUTO_FINAL_VISUAL_QUALITY_AUDIT.md](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/HARUTO_FINAL_VISUAL_QUALITY_AUDIT.md) and verified in [haruto_m94_deformation_experiment.png](file:///home/kali/Desktop/DIscover%20Room/AnimeCinematicStudio/previews/m9_4_acceptance/haruto_m94_deformation_experiment.png), `CHAR_HARUTO` currently lacks:
   - Mesh-ready ring-free sleeve-to-torso shoulder & hip-to-thigh trouser artwork (`[C]`),
   - Multi-pose hand library (`fist`, `grip`, `point`, `open`, `relaxed`) generated cleanly,
   - Separated facial sub-layers (sclera mask, movable iris/catchlight, upper/lower eyelids, independent brow layers, 9 shaded interior visemes `X, M, A, I, U, E, O, FV, TH_L`) vs. baked monolithic expression portraits (`expressions/*.png`),
   - Separated `3/4`, `profile`, and `back` body rig parts.
2. **Canvas2D Outer Clip Boundary vs. Zero-Margin Textures:**
   `drawDeformedMeshCanvas2D` assumes limb textures have `>= 2px` transparent outer margin around silhouette ink contours so the `0.6 px` mitered seam bleed prevents interior diagonal cracks without expanding beyond outer visible borders. Prep pipeline (`M9.2`) already enforces `padding = 4 px` around trimmed assets, satisfying this contract cleanly.

---

## 3. Recommendation for M9.5

**GO — READY TO AUTHORIZE MILESTONE `M9.5` (Facial Rigging, Sclera-Clipped Gaze, Auto-Blink & Editable Lip-Sync)** when user approves:
- Build `engine/facial/facial-rig.js` + `engine/audio/lipsync-engine.js` strictly character-agnostic on top of `CharacterRig2D` head sockets + `M9.3` integer-frame timing.
- Validate facial acting & visemes first on synthetic clean sclera/iris/mouth rigs (just as M9.4 validated synthetic limb meshes before Haruto), and produce rig-ready separated facial component packs when authoring dialogue characters.
