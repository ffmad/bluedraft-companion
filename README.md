# BlueDraft Companion

[BlueDraft Projects](PROJECTS.md) covers editable source, nested assemblies, local iterations, review history and release permissions.

**One project keeps its design history.** Save a changed blueprint as the next iteration, or start a working iteration for geometry and finish work. The library opens the latest build. The version picker opens earlier builds with their original pins and checks. Each project keeps one Design Brain dossier.

**Local 3D/2D blueprint design workbench, Design Brain, tool diagnostics and plugin for BlueDraft.**

`bluedraft-companion` turns any directory containing a BlueDraft specification (`blueprint.json` / `*.bp.toml`), Sculta `.glb` builds, WrongNebula Red/Blue edge-diff reports, and `verify-geo` / `verify-tex` telemetry into an interactive hot-reloading 3D design studio — without modifying or forking upstream `bluedraft`, `sculta`, `jolteon`, `caulker`, `hullyeah`, or `bonedry`.

---

## Features

- **Interactive 3D Studio Stage (`Three.js` WebGL2):**
  - Studio PBR lighting (`ACESFilmic` + PMREM `RoomEnvironment`) with auto-scaled macro clipping planes.
  - **Live Joint Kinematics:** Auto-binds hinge and slide joints from `blueprint.json` (or reuses `pivot_*` nodes from `bluedraft animate`) with per-joint sliders and choreographed Play Demo mode.
  - **Live X / Y / Z Section-Cut Plane:** Draggable clipping plane with Flip Side and **Shells Only** vs **Slice All** modes so internal PCBs, batteries, and sub-parts stay intact while outer housings peel away.
  - **Inspection Modes:** X-Ray shell transparency, Exploded View (`0–100%`), Wireframe, Texel-Density UV Heatmap, and live **Center-of-Mass + Base Support Polygon** 3D gizmo.
  - **Human → AI 3D Review Pinning:** Click any point on the 3D surface to save exact `(x, y, z)` coordinates, surface normal, part ID, severity, and notes to `review_notes.json` + one-click **Copy AI Fix Brief**.
- **Assembly Hierarchy & Russian-Doll Sub-Blueprints:** Layer-grouped part tree with hide/show, solo, mass/size/provenance telemetry, GLB variant switching (`baked` / `animated` / `raw`), and nested sub-blueprint listing.
- **WrongNebula Red/Blue Edge-Diff Swipe Comparator:** Drag-to-swipe `Reference ↔ Red/Blue Diff Overlay` (plus Side-by-Side mode), Silhouette IoU, Edge F1 @ 2px / 4px, Chamfer metrics, top drift clusters, and full reference sheet gallery.
- **Hierarchical Project Catalog & Ordering:** Organize projects across workspaces into nested paths (e.g. `wz2100 → vehicles → chassis`, `samples → products → audio`), reorder with `↑/↓`, filter live, and re-classify without mutating project git repositories.
- **Built-In `gbrain`-Compatible Design Brain & "Setup Project":**
  - Plain Git-friendly Markdown dossiers in `~/.bluedraft/brain/` using the two-layer **`---` Compiled Truth / Append-Only Timeline** schema.
  - Zero-dependency Node 24 `node:sqlite` FTS5 BM25 + 1-hop typed knowledge graph search, interactive SVG Knowledge Graph, and `dream` consolidation cycle.
  - **Setup Project** workflow (`+ Setup Project` modal / `brain_setup_project` MCP / `bluedraft-companion brain setup <dir>`) scans a repo's docs and asset folders and hands your AI agent a structured onboarding plan to fill the workspace Brain cleanly.
  - Pairs directly with `bluedraft plan_missing` via `brain_brief` + `brain_record_answer` so future questions skip settled defaults and surface past defect risks early.
- **Verification & Ecosystem Doctor:** Full `verify-geo` + `verify-tex` dashboards (clickable defects and per-mesh PBR calibration table) plus live `/api/doctor` health checks across the entire pure-Rust 3D toolchain.
- **Live SSE Hot-Reload:** Watches project directories and automatically refreshes 3D models, 2D blueprints, diffs, and verification reports as your AI agent iterates.
- **BlueDraft Baker integration** delegates `bluedraft-companion bake` to the standalone Rust material and decal tool.
- **Ready-to-Link Antigravity Plugin (`plugin/`):** Bundles `bluedraft-mcp` config, `bluedraft-studio` skill, engineering rules, and icon.

---

## Local workspace

The [five source packages](packages/README.md) live in this pnpm workspace. Use Node 24 or later. For local builds put the BlueDraft CLI on PATH or point `BLUEDRAFT_BIN` at the binary. To bake, build the sibling `bluedraft-baker` checkout with `cargo build --release --locked`, put its executable on PATH or set `BLUEDRAFT_BAKER` to its full path. Existing `BLUEDRAFT_BAKER_SCRIPT` overrides retain precedence. Run `node bin/bluedraft-companion.mjs doctor --json` to inspect the tools on your machine.

## Quickstart

```bash
git clone https://github.com/ffmad/bluedraft-companion.git
cd bluedraft-companion
pnpm install --frozen-lockfile
pnpm build
export PATH="$PWD/bin:$PATH"

# Open the included espresso machine and earbuds examples
pnpm serve

# Or point it at one or more of your own BlueDraft project folders:
bluedraft-companion serve ~/Projects/my-device ~/Projects/my-vehicle --port 4177
```

Open [Companion](http://127.0.0.1:4177) on this computer. Use Node 24, pnpm (tested with 12.14) and [BlueDraft](https://github.com/ffmad/bluedraft) 0.10.x for editing and tests. [Project compatibility](PROJECTS.md#tool-and-archive-versions) explains the checks for Core and Baker. The bundled models can be inspected without building any geometry. [BlueDraft Baker](https://github.com/ffmad/bluedraft-baker) handles texture baking. Python with NumPy and Pillow is optional for web previews and thumbnails. Companion can serve the original files directly.

Keep the default loopback binding for local work. A LAN listener exposes editing and access to the project folders. Review the [source sharing rules](PROJECTS.md) before publishing.

---

### AI-assisted builds

The **New asset** brief includes [the agent workflow](plugin/rules/AGENTS.md). Use the returned project folder for the entire build. Agents should reuse supplied geometry, run BlueDraft’s native pipeline and confirm the result opens in Companion. Run `bluedraft build root.bp.toml --preflight --native-only --strict --json` with the actual root file. Resolve errors, then repeat without `--preflight`. Reuse Sculta `def` functions via `[build].geometry_libraries`. Report missing operations instead of writing a custom generator. For Antigravity, `bluedraft-companion install-plugin` links the bundled skill and rules.

## CLI Reference

| Command | Description |
| --- | --- |
| `bluedraft-companion serve [dir...] [--port 4177] [--host 127.0.0.1]` | Start the hot-reloading 3D/2D studio server (defaults to bundled `samples/`). |
| `bluedraft-companion iterate <project-id> [--label <change>] [--port 4177]` | Start a working version from the latest iteration and print its directory and parent. |
| `bluedraft-companion registry mcp` | [Search Explore and compose portable scenes](REGISTRY.md) with six MCP tools. Try the [Paris loft kitchen](examples/paris-loft.mjs). |
| `bluedraft-companion doctor [--json]` | Audit installed ecosystem binaries (`bluedraft`, `bluedraft-mcp`, `sculta`, `jolteon`, `gltf_validator`, `caulker`, `hullyeah`, `bonedry`, and the standalone BlueDraft Baker). |
| `bluedraft-companion bake --in <raw.glb> --config <cfg.json> --out <out.glb> [--res 2048] [--no-webp]` | Forward the recipe to BlueDraft Baker. |
| `bluedraft-companion install-plugin` | Symlink `plugin/` into `~/.gemini/config/plugins/bluedraft-companion`. |

---

## Ecosystem Dependencies (Checked via `doctor`)

| Tool | Tier | Role |
| --- | --- | --- |
| `bluedraft` | Core | Parametric blueprint solver, 2D contour tracer, Red/Blue diff, geo/tex verifier, glTF animator |
| `bluedraft-mcp` | Core | Stateful AI query / `try_patch` / `plan_missing` / verify stdio MCP server |
| `sculta` | Core | Watertight pure-Rust B-Rep / CSG sculpting, bevels, smooth UVs, decal anchors |
| `jolteon` | Recommended | Sub-second Apple Metal 3 PBR / path-traced studio QA renders |
| `gltf_validator` | Recommended | Khronos glTF 2.0 binary & animation spec validator |
| `bluedraft-baker` | Recommended | PBR atlases and decals in a native executable with embedded materials |
| `caulker` | Optional | Sealed multi-room architecture CSG & leak/navmesh verification |
| `hullyeah` | Optional | Raw scan/GenAI mesh repair, QEM decimation, LODs, convex hulls |
| `bonedry` | Optional | Organic skinning, articulated linkages, swept CCD previews |

---

## Development & Tests

```bash
pnpm dev        # Vite HMR dev server (proxies /api to port 4177)
pnpm typecheck  # Vue templates and TypeScript
pnpm build      # Production Vite bundle into dist/
pnpm test       # Node built-in test runner (API, discovery, doctor, security, plugin schema)
```

For the browser check, start Companion and run `pnpm verify` with a local Chrome or Chromium installation. Set `CHROME_EXE` to override the executable path.

## License

[GNU Affero General Public License v3.0](LICENSE)
