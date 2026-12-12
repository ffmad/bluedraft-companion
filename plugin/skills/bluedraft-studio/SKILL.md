---
name: bluedraft-studio
description: End-to-end blueprint-first 3D design, gbrain-compatible Design Brain learning, hierarchical project classification, sculpting, PBR baking, verification, and live studio inspection pipeline combining BlueDraft, BlueDraft Companion, Sculta, Caulker, Hullyeah, BoneDry, Jolteon, and image generation. Use whenever setting up a project brain, classifying assets, or designing/iterating on any mechanical product, vehicle, prop, weapon, or multi-room building.
---

# BlueDraft Companion Studio & Design Brain Workflow

`bluedraft-companion` combines:
1. A **live 3D/2D engineering studio** (`bluedraft-companion serve`) with hierarchical project catalog (`workspace -> category -> subcategory`), interactive joints, X/Y/Z section cuts, Red/Blue diff comparator, and 3D review pinning.
2. A **zero-dependency `gbrain`-compatible Design Brain** (`bluedraft-companion brain ...` + `bluedraft-companion-brain` MCP server): plain Git-friendly Markdown dossiers using the two-layer **`---` Compiled Truth / Timeline** schema, indexed with Node 24's built-in `node:sqlite` FTS5 + typed knowledge graph.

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

## 3. Standard 7-Stage Asset Pipeline (Paired With Design Brain & Live Companion)

When improving an existing design, reuse the project and its Brain page. For a new milestone run `bluedraft-companion iterate <project-id> --label "<change>"` once. Work in the returned `dir`. Use that same folder for the blueprint, sculpt, bake, animation and checks. Check the prior iteration's pins before beginning. Ingest the new iteration after verification. Avoid creating sibling projects for successive versions.

Emit `bluedraft-companion stage <project-dir> --stage <1..7> --phase <key> --status running|done --message "..."` at each stage boundary (`1 concept`, `2 blueprint`, `3 sculpt`, `4 diff_geo`, `5 bake`, `6 animate`, `7 verify`) so Companion tracks live progress and accurate per-stage timers:

1. **Stage 1 (`concept`) — Concept, Orthos & Trace (`plan_missing` + `brain_brief`):**
   - Load/generate references (all missing ortho sheets in **one parallel `image-generator` wave**), trace silhouettes via `bluedraft trace`, run `bluedraft plan_missing`, and call `brain_brief` (which surfaces verified mechanical & horological standards from `global/patterns/`).
   - Confirm `assumedDefaults` in 1 line, ask sharper questions from `riskAlerts` / `upgradedDirections`, and record user answers via `brain_record_answer`.
2. **Stage 2 (`blueprint`) — Solve Recursive Russian-Doll Blueprint:**
   - Call `bluedraft schema` when authoring `*.bp.toml`, stamp children via `bluedraft spawn-child --link-parent --emit-brief`, and verify with `bluedraft solve <spec.bp.toml> --recursive --strict --out-json blueprint.json --out-svg blueprint_2d.svg --out-sculta solved_params.sculta`.
3. **Stage 3 (`sculpt`) — Parallel Sculta/Caulker Geometry & Assembly:**
   - Dispatch 1 parallel subagent per child using `sub/<id>.brief.md` while sculpting the L0 root chassis + decals concurrently; compose via `bluedraft assemble` into `<name>_raw.glb`.
4. **Stage 4 (`diff_geo`) — Red/Blue Edge Diff, Mated-Shell Bounds & 36-Step Swept Geometry Gate:**
   - Run `bluedraft diff` on every ortho view + isolated hero sub-parts (`--part ...`) and `bluedraft verify-geo --strict`. Also inspect compiled per-part `min/max` coordinates along mating planes (catches floating laminated layers / unexpected `extrude2d` depths) and model clear crystals/windows as thin uniform-wall shells (`~0.35–0.50 mm`, no internal perimeter step). Fix all P0 defects before baking.
5. **Stage 5 (`bake`) — PBR Atlas, Vector OBB Decals & WebGL2-Safe Optics:**
   - Run the standalone BlueDraft Baker via `bluedraft-companion bake --in <name>_raw.glb --config bake_config.json --out <name>_baked.glb --res 2048 --no-webp` (with `"preset": "industrial_clean"`, `"ao_scope": "smart_layers"`, and `"uv_weight_boost"` for crisp dials/plates).
   - For clear optical covers over detailed dials/screens/lenses, use `alphaMode: "BLEND"` thin specular glass (`alpha: 0.06–0.10`, `roughness: 0.02–0.04`, `KHR_materials_ior: 1.49`) — reserve `KHR_materials_transmission` for frosted/diffusive housings so WebGL2 neither blurs underlying graphics nor drops sibling transmissive parts.
6. **Stage 6 (`animate`) — Mechanical Kinematics & Named Sequences (`v0.4`):**
   - Run `bluedraft animate <spec.bp.toml> <name>_baked.glb --out <name>_animated.glb` to inject exact `pivot_*` nodes, stacked `parent_joint` DOFs, and named `seq_*` clips.
7. **Stage 7 (`verify`) — Final QA, Live WebGL2 + Metal 3 PT128 Macros & Brain Consolidation:**
   - Run `bluedraft verify-tex --strict`, `gltf_validator -o -m` (`0` errors), render studio Metal 3 PT128 views + `renders/master_showcase.png`, AND visually audit **live Companion WebGL2 close-ups (Front, Back, and Oblique Side macro >= 480px)** whenever the asset uses glass, translucency, screens, or laminated multi-layer shells; address any 3D review pins in `<project>/review_notes.json`, and run `brain_ingest_project` + `brain_dream`.
