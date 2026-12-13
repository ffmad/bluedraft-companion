---
name: bluedraft-studio
description: End-to-end blueprint-first 3D design, gbrain-compatible Design Brain learning, hierarchical project classification, sculpting, PBR baking, verification, and live studio inspection pipeline combining BlueDraft, BlueDraft Companion, Sculta, Caulker, Hullyeah, BoneDry, Jolteon, and image generation. Use whenever setting up a project brain, classifying assets, or designing/iterating on any mechanical product, vehicle, prop, weapon, or multi-room building.
---

# BlueDraft Companion Studio & Design Brain Workflow

`bluedraft-companion` combines:
1. A **live 3D/2D engineering studio** (`bluedraft-companion serve`) with hierarchical project catalog (`workspace -> category -> subcategory`), interactive joints, X/Y/Z section cuts, Red/Blue diff comparator, and 3D review pinning.
2. A **zero-dependency `gbrain`-compatible Design Brain** (`bluedraft-companion brain ...` + `bluedraft-companion-brain` MCP server): plain Git-friendly Markdown dossiers using the two-layer **`---` Compiled Truth / Timeline** schema, indexed with Node 24's built-in `node:sqlite` FTS5 + typed knowledge graph.

## Project workflow

Reuse supplied geometry and existing project files first. Keep dimensions, placements, constraints and joints in the blueprint. Bind editable Sculta geometry to blueprint parameters. Use `[build].geometry_libraries` for reusable Sculta `def` functions. In a trusted workspace, run `bluedraft build root.bp.toml --preflight --native-only --strict --json` with the actual root file. Resolve errors, then repeat without `--preflight`. Keep `--native-only` for the real build. Do not write custom scripts to generate geometry, assemble meshes or replace native build steps. Report any unsupported operation. Verify that the model opens in this Companion project and return its local link.

## 1. Check Toolchain Health

```bash
bluedraft-companion doctor
```

## 2. "Setup Project" — Agent-Driven Workspace Brain Onboarding

When the user asks to set up a project/repo (e.g. *"Setup project wz2100 in BlueDraft Companion"*) or pastes a prompt from the Studio's **+ Setup Project** modal:
1. Call `brain_setup_project(root_dir, workspace, name, taxonomy_hints)` to register the workspace and scan docs (`AGENTS.md`, `README.md`, `docs/`) and blueprint/GLB directories non-destructively.
2. Read the discovered project docs and extract durable engineering truths (silhouette rules, material zones, scale/ergonomics, era/UI rules, known defect traps).
3. Save concise two-layer dossiers via `brain_upsert` under `scope: "<workspace>"` (`preference`, `pattern`, `lesson`) with typed `edges` or `[[wiki-links]]`.
4. Ask the user 2–4 concise alignment questions on any ambiguous taste/depth rules and log answers via `brain_record_answer(promote_to_preference=true)`.
5. Classify discovered BlueDraft projects hierarchically via `brain_classify_project(project_dir, workspace, taxonomy=["vehicles", "chassis"], order=10)` (stored in `~/.bluedraft/brain/catalog.json` without touching the project's git repo).
6. Run `brain_dream(scope="<workspace>")` to synthesize recurring patterns and verify edge integrity.

## 3. Standard 5-Milestone Asset Pipeline (Paired With Design Brain & Live Companion)

When improving an existing design, reuse the project and its Brain page. For a new milestone run `bluedraft-companion iterate <project-id> --label "<change>"` once. Work in the returned `dir`. Use that same folder for the blueprint, sculpt, bake, animation and checks. Check the prior iteration's pins before beginning. Ingest the new iteration after verification. Avoid creating sibling projects for successive versions.

Emit `bluedraft-companion stage <project-dir> --stage <1..5> --phase <key> --status running|done --message "..."` **before starting authoring work** for each milestone (`1 concept`, `2 blueprint`, `3 geometry`, `4 look_motion`, `5 verify`) — never wrap only a sub-second CLI call — so Companion tracks live progress and honest active durations (starting milestone `N` automatically closes `N-1`, and projects without refs/concept skip `1 concept` cleanly):

1. **Milestone 1 (`concept`) — Concept, Orthos & Trace (`plan_missing` + `brain_brief`):**
   - Load/generate references (all missing ortho sheets in **one parallel `image-generator` wave**), trace silhouettes via `bluedraft trace`, run `bluedraft plan_missing`, and call `brain_brief` (which surfaces verified mechanical & horological standards from `global/patterns/`).
   - Confirm `assumedDefaults` in 1 line, ask sharper questions from `riskAlerts` / `upgradedDirections`, and record user answers via `brain_record_answer`.
2. **Milestone 2 (`blueprint`) — Solve Recursive Russian-Doll Blueprint:**
   - Call `bluedraft schema` when authoring `*.bp.toml`, stamp children via `bluedraft spawn-child --link-parent --emit-brief`, and verify with `bluedraft solve <spec.bp.toml> --recursive --strict --out-json blueprint.json --out-report recursive_solve_report.json --out-svg blueprint_2d.svg --out-sculta solved_params.sculta`. (`--out-json` always preserves full merged `parts` + `joints` + `recursive_summary`.)
3. **Milestone 3 (`geometry`) — Parallel Sculta/Caulker CAD, Edge Diffs, Swept Geo & ECAD:**
   - Use `bluedraft trace` for measurements when needed. Reuse available child models and recipes. For missing parts, author geometry directly in the supported format using the solved parameters and child brief. Use `bluedraft assemble` for explicit assembly.
   - Run `bluedraft diff <ref.png> <raw.glb> --view <view> --out diff_<view>.png --out-json diff_<view>.json` on every ortho view + isolated hero sub-parts (`--part ...`), `bluedraft verify-geo --strict`, and optional ECAD/PCB routing (`emit-ecad` + KiCad DRC). Inspect compiled per-part `min/max` coordinates along mating planes and model clear crystals/windows as thin uniform-wall shells (`~0.35–0.50 mm`, no internal perimeter step). Fix all P0 defects before baking.
4. **Milestone 4 (`look_motion`) — Rust PBR Multi-Atlas, Decals, Optics, Kinematics & Live `[sim]`:**
   - **ALWAYS use the Rust BlueDraft Baker** (`bluedraft-companion bake --in <name>_raw.glb --config bake_config.json --out <name>_baked.glb --out-png <name>_baked_png.glb`) — NEVER fall back to legacy Python `bake_pbr_atlas.py` or hand-write custom `apply_*_optics.py` post-processors.
   - Use `atlas_groups` (e.g., 4096 exterior + 2048 internals), `planar_decal_uv: true` + `decal_face_boost: 4.5`, `ao_scope: "smart_layers"`, and declarative `part_styles` optical/direct-map keys: `alpha`, `alpha_mode: "BLEND"`, `ior`, `specular`, `transmission`, `clearcoat`, `emissive_strength`, plus `base_color_map` / `orm_map` / `normal_map` / `emissive_map` + `uv_projection: { "mode": "planar"|"cylindrical", "axis": "y"|"z"|"x", "normal_min": 0.35, "phase_deg": 0 }` for dedicated standalone hero textures.
   - For clear optical covers over detailed dials/screens/lenses, use `alpha_mode: "BLEND"` thin specular glass (`alpha: 0.06–0.10`, `roughness: 0.02–0.04`, `ior: 1.49`) — reserve `transmission` for frosted/diffusive housings so WebGL2 neither blurs underlying graphics nor drops sibling transmissive parts.
   - When the design has joints or interactive firmware, run `bluedraft animate <spec.bp.toml> <name>_baked.glb --out <name>_animated.glb` (injecting exact `pivot_*` nodes, stacked `parent_joint` DOFs, and named `seq_*` clips) and author any `[sim]` live display firmware inside the same milestone.
5. **Milestone 5 (`verify`) — One-Shot Verification, Live WebGL2 + Metal 3 PT Proof Sheet & Brain Consolidation:**
   - Run **`bluedraft-companion verify-and-capture <project-id-or-dir> [--skip-build] [--strict]`** — executes `verify-geo`, `dfm`, `verify-tex`, `gltf_validator`, `diff`, `jolteon` Metal 3 PT, and a single headless Chrome Metal WebGL2 CDP session (Assembled + Exploded + live display + longtask/console/HTTP error audit), outputting `verify_and_capture_report.json` + `renders/qa_proof_sheet.png` (`>= 640px/tile`) in ~3–5 s.
   - Visually inspect `renders/qa_proof_sheet.png` (and macro close-ups when using glass/screens), resolve any 3D review pins in `<project>/review_notes.json`, and run `brain_ingest_project` + `brain_dream`.

## 4. Fast Teardown & Zero-P0 Cheat-Sheet

- **Valid `.bp.toml` `role` enums:** `shell_outer` (`shell`), `shell_lid` (`lid`), `internal`, `removable`, `fastener`, `port_hardware` (`hardware`, `port`, `control`, `actuator`, `mechanism`), `optics` (`display`, `screen`), `structure` (`frame`). Run `bluedraft standards` for exact `standard` IDs (`usb_c_receptacle`, `audio_jack_3_5mm`, `pcb_1mm`, `tactile_dome_6mm`, `screw_m2`, `screw_m3`, etc.).
- **Calibrated `verify-tex` linear-luma / sRGB floors (`linear = sRGB^2.2`):**
  - `MattePolymer`: luma `[0.03..0.92]` (**sRGB >= 0.20**), rough `[0.30..0.95]`, metal `[0.0..0.20]`
  - `DarkRubber`: luma `[0.01..0.30]` (**sRGB 0.13..0.55** — use for black rubber feet/caps/grips), rough `[0.48..0.98]`, metal `[0.0..0.10]`
  - `AnodizedMetal`: luma `[0.04..0.92]` (**sRGB >= 0.23**), rough `[0.16..0.65]`, metal `[0.45..1.0]`
  - `BrushedSteel`: luma `[0.12..0.96]` (**sRGB >= 0.39**), rough `[0.08..0.55]`, metal `[0.65..1.0]`
  - `PcbFr4`: luma `[0.02..0.55]`, rough `[0.25..0.85]`, metal `[0.0..0.45]`
- **PIL decals:** Always use `Image.alpha_composite(dst, src)` — never `PIL.paste(src, mask=src)` on semi-transparent overlays.
- **Pass-1 Zero-P0 CAD:** Check `clearance(a, b)` inside Sculta (`>= 0.25 mm` around shafts/knobs/cutouts), keep `CC = 1` per kinematic layer, and batch any web reference URL fetches in one script rather than one curl per turn.
