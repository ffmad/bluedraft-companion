# BlueDraft command reference

Use only the sections relevant to the task. Substitute real project paths and choose alternatives before running. Work on trusted sources and keep test outputs separate from accepted files. Use installed subcommand help for version-specific options.

## Live Companion & Fast Bootstrap (Mandatory on Every Build)

Run `bluedraft init <dir> --name "<title>" --taxonomy products/<category> --json` BEFORE generating references or authoring files — one call creates `refs/`, `checks/`, `decals/`, writes `bluedraft.meta.json` and `kit.sculta`, and emits Stage 1 (`concept`, `running`) into `live_stage.json`. When generating multiple derived reference views, batch them behind a single barrier (`run_workflow` parallel fan-out or a 2×2 orthographic turnaround sheet cropped into `refs/ref_{front,back,side,open}.jpg`) to avoid staggered wakeups, then re-run `bluedraft init <dir> --from-refs --json` to auto-trace `W/H/D` and scaffold starter `.bp.toml`, `bake_config.json`, `review.json`, and `production.json` (advancing to Stage 2 `blueprint`). Both `bluedraft check` and `bluedraft build` automatically emit Stage 3/4/5 heartbeats and checkpoints reusing the active `runId` (pass `--no-stage` to opt out in isolated scratch tests). Keep one run ID through `1 concept`, `2 blueprint`, `3 geometry`, `4 look_motion` and `5 verify` (`--status done`). Report actual transitions. Use `--checkpoint` for existing artifacts, `error` with the affected part on failure and `--attempt` on retries. Preserve `live_stage.json` history. Avoid duplicating producer events.

To verify Creation, observe a real run from the first heartbeat through the final checkpoint. Check IDs, loaded assets and per-part scope. Exercise pause, reconnect, retry, return to live and exit where affected. Check replay separately.

## Capture and evidence

- `bluedraft trace <img> --view front --units mm --width <known-width> --contour --out-profile trace.json --out-overlay overlay.png`
- `bluedraft plan --spec root.bp.toml --profile trace.json` for a traced profile, or `bluedraft plan --spec root.bp.toml --interpretation spatial/interpretation.json` for a spatial review. The root binding loads its evidence automatically.
- `bluedraft spatial verify spatial/interpretation.json --spec root.bp.toml --glb assembled.glb`. Add `--held-out <views>` for separately registered views.

## Editable hierarchy

- `bluedraft tree root.bp.toml --json`
- `bluedraft set-depth root.bp.toml --part <id> --level proxy|shell|expanded --dry-run`
- `bluedraft spawn-child root.bp.toml --part <id> --out sub/<id>.bp.toml --link-parent --emit-brief` binds the child's envelope and ports and edits the parent.
- `bluedraft solve root.bp.toml --recursive --strict --out-sculta solved.sculta --out-svg bp.svg --out-ecad pcb_constraints.json`
- `bluedraft assemble root.bp.toml --root-glb root.glb --out assembled.glb`. Check proxies and depth limits. Use `--no-proxies` where intended.
- `bluedraft emit-ecad root.bp.toml --glb assembled.glb --out pcb_constraints.json` gives a mechanical contract. For routing, inspect the actual `bluedraft-ecad` and KiCad reports, routes, clearances and DRC.

## Geometry and clay review

In `[[build.forms]]`, target a local shell in its owning blueprint. Use `kind = "panel"` for rising rails and offsets, `"hollow"` for inner and outer radius-height profiles or `"sweep"` for path stations with two radii. Bind numeric expressions to solved variables. See `FORMS.md` in the BlueDraft checkout for limits. With `bluedraft forms part.bp.toml --source original.glb --out study.glb`, use a compatible rigid template and verify which meshes changed. Recheck UVs and rebake affected maps before animation. In Sculta use `tube` for path sweeps, `pipe` for hollow cylinders and `decal_anchor` for labels.

For `bluedraft-companion produce root.bp.toml --clay --plan review.json`, supply an existing local, single-scene triangle GLB, a project-relative reference, a question and the estimated reference camera in degrees. Replace the example values.

```json
{"clay":{"model":"study.glb","reference":"refs/primary.jpg","question":"Does the return meet its support?","az":25,"el":18,"fov":38,"fill":0.94}}
```

Inspect `renders/clay-review.png`, `renders/clay-residuals.png` and `checks/clay-review.json`. This diagnostic normalizes framing and treats cutouts as solid. Check scale and transparency separately. Save comparison results before the next run replaces them.

## Production and delivery

- **Single-call verification loop (`bluedraft check` / `check-all`):** Run `bluedraft check root.bp.toml --skip-bake --strict --sync-proxies --sheet checks/clay_sheet.png --json` during geometry iteration, then `bluedraft check root.bp.toml --strict --sync-proxies --produce --sheet checks/check_sheet.png --json` after baking. One invocation runs native build (auto-deriving `group_mode: "layers"`, `isolated_ao_layers` from `[[joints]]`, and `env_calibration: 1.0` when omitted), auto-syncs literal sub-part proxy sizes (`--sync-proxies`), aggregates `verify-geo` / `dfm` / `verify-mech` / `verify-tex` defects with patch-ready `next_fixes`, runs parallel silhouette diffs against all auto-discovered `refs/ref_{front,back,side,left,top}.*` orthos, stitches one composite sheet, and (`--produce`) chains `bluedraft-companion produce --incremental` directly.
- **Reusable watertight CAD, organic & living-form kit (`bluedraft kit --out kit.sculta`):** Register in `[build].geometry_libraries = ["kit.sculta"]` for 137 universal, CI-verified watertight helpers across 10 families (solids/shells/capsules, living anatomy for humans/animals/birds/fish, nature/botany/geology, soft goods/garments/vessels, structural/architecture/furniture, cutouts/seals, turned/vehicles/robotics hardware, vents/grilles/fins, tubes/handles/links, patterns & `bd_finish`/`bd_spun`/`bd_lit`/`bd_glass`/`bd_organic`/`bd_translucent`/`bd_faceted`). Run `bluedraft schema --compact` for the full grouped signature list.
- Companion runs `bluedraft-companion produce root.bp.toml --incremental --json` for native preflight, build, validation, packaging and mounted Chrome checks. Use `--plan production.json` for custom views, edits and clip samples. Check stages actually run. For a viewer rerun use `bluedraft-companion verify --source <dir> --strict`.
- For direct builds run `bluedraft build root.bp.toml --preflight --native-only --strict --json`. Fix findings, then repeat without `--preflight`. Use `--skip-bake` for geometry studies and `--force` for an uncached pipeline rebuild. Select `--dfm-process` and `--strict-dfm` where applicable.
- For a separate trusted Rust bake use `bluedraft-baker bake --in raw.glb --config bake_config.json --out baked.glb --out-png baked_png.glb`. Start uncompressed. Check atlas groups, small decals, displays, materials, IDs, transforms and authored UVs. Use the PNG copy for tools lacking the final codec.
- `bluedraft verify-geo root.bp.toml assembled.glb --sweep-steps 36 --strict`
- `bluedraft dfm root.bp.toml assembled.glb --process fdm|sla|mold|cnc --heatmap --out dfm_report.json`
- `bluedraft animate root.bp.toml baked.glb --out animated.glb`
- `bluedraft verify-tex root.bp.toml animated.glb --strict`
- `bluedraft diff <ref> <cand.glb> --view front --out diff.png --worst-crops crops.png`. Use `--part '*glob*'` to isolate a part.
- `bluedraft preview root.bp.toml baked.glb --out-dir preview --out-html viewer.html` or `jolteon render` for compatible GLBs.
- `bluedraft project pack root.bp.toml --out model.bdproject`, `bluedraft project inspect model.bdproject`, then `bluedraft project preview model.bdproject --out reopened`. Add `--detail` for trusted recipes.
- For requested local exports use `bluedraft publish root.bp.toml animated.glb --target game|threejs|godot|unreal|print|all --out-dir dist`. Check target compression and `--ktx2` support before export.
