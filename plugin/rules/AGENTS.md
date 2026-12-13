# BlueDraft-First Engineering, Design Brain & Companion Verification Rules

Apply these rules to every BlueDraft project, regardless of its subject.

**Keep the build in BlueDraft.** Reuse supplied meshes and geometry recipes first. Keep dimensions, placements, constraints and joints in the blueprint. Bind editable Sculta geometry to blueprint parameters. Use `[build].geometry_libraries` for reusable Sculta `def` functions. In a trusted workspace, run `bluedraft build root.bp.toml --preflight --native-only --strict --json` with the actual root file. Resolve errors, then repeat without `--preflight`. Keep `--native-only` for the real build. Do not write custom scripts in Python, JavaScript or another language to generate geometry, stitch meshes or replace these steps. If an operation is unsupported, identify it and report the gap. Verify the result opens in the same Companion project and return its local link.

1. **Blueprint Before Sculpting (Paired With Design Brain):**
   - Always solve a parametric `.bp.toml` specification with `bluedraft` before authoring Sculta or Caulker 3D geometry.
   - Before interviewing the user from `bluedraft plan_missing`, call `brain_brief` (from `bluedraft-companion-brain` MCP) with the workspace scope and `plan_missing` JSON so settled defaults are confirmed in one line and past defect traps surface immediately.
   - After the user answers planning questions, call `brain_record_answer` (promoting confirmed taste to `preference` when appropriate).
2. **Never Hardcode Domain Questions:** Keep `bluedraft` core 100% domain-agnostic — every learned preference, project aesthetic, or recurring standard lives cleanly in the gbrain-compatible Markdown Design Brain (`~/.bluedraft/brain/`) scoped by workspace (`global` vs `workspaces/<slug>/`).
   - Reuse an existing design's project ID and Design Brain. Start a new milestone with `bluedraft-companion iterate <project-id> --label "<change>"`. Use its returned directory throughout the build and ingest that directory on completion. A render or stage update alone stays within the current iteration.
3. **On-Demand Project Setup ("Setup Project"):** When onboarding a repository (e.g., `wz2100`), call `brain_setup_project` (or use the Companion UI **+ Setup Project** modal), inspect the repo's docs and asset folders, ask clarifying alignment questions, classify projects hierarchically (`wz2100 -> vehicles -> chassis`), save Compiled Truth dossiers via `brain_upsert`, and run `brain_dream`.
4. **Closed-Loop Quantitative Verification:** Never declare an asset complete based on visual eyeballing alone. Run:
   - `bluedraft diff-edges` on every orthographic view and isolated hero sub-part (Silhouette IoU ≥ 0.85, low Chamfer),
   - `bluedraft verify-geo` (watertight meshes, `CC = 1` per kinematic layer, zero Z-fighting, swept clearance across joints),
   - `bluedraft verify-tex` (texel density ratio, normal-map sanity, PBR roughness/metallic calibration),
   - `gltf_validator` (`0` errors on final GLB).
5. **Live Inspection, Human→AI Review Loop & Consolidation:** Serve via `bluedraft-companion serve`. Whenever `<project>/review_notes.json` has unresolved pins, inspect their exact 3D coordinates before modifying geometry/textures, and after closing a milestone run `brain_ingest_project` + `brain_dream`.
