# BlueDraft Companion

[Environments](ENVIRONMENTS.md) covers terrain editing, lighting, placing and driving a model, checking routes and exporting a Jolteon set.

[Creation films](CREATION.md) covers live rebuilds, playable models, directing a shot, exporting a post and timing a run.

[Shader lab](SHADERS.md) covers WebGPU materials, weather, photo previews, named presets and Design Brain selection.

[Project workspace](WORKSPACE.md) covers the project sidebar, activity, review inbox, experiments, version links, approved previews and project briefs for agents.

[BlueDraft Projects](PROJECTS.md) covers editable source, nested assemblies, local iterations, review history and release permissions.

**One project keeps its design history.** Save a changed blueprint as the next iteration, or start a working iteration for geometry and finish work. The library opens the latest build. The version picker opens earlier builds with their original pins and checks. Each project keeps one Design Brain dossier.

**Local 3D/2D blueprint design workbench, Design Brain, tool diagnostics and plugin for BlueDraft.**

`bluedraft-companion` turns any directory containing a BlueDraft specification (`blueprint.json` / `*.bp.toml`), Sculta `.glb` builds, WrongNebula Red/Blue edge-diff reports, and `verify-geo` / `verify-tex` telemetry into an interactive hot-reloading 3D design studio — without modifying or forking upstream `bluedraft`, `sculta`, `jolteon`, `caulker`, `hullyeah`, or `bonedry`.

---

## Features

- **[Model navigation and scene animation](SCENES.md)**. Open **View → Product film** for a ten-second sequence, **Animate** to edit shots and motion, or **Scenes** to stage objects and walk through a linked room. Download a movie, still frame, animated GLB or editable scene file locally.
- **Evidence marks.** In **Spatial review**, open a still image. Select the original from `refs/` when several references are available. Companion checks it against the saved capture. Click along visible edges, mark spans to keep open, or outline an unknown region or repeated pattern. For a plate, click both ends of one edge and a third point on the opposite edge. Choose **Finish mark** before starting another, select an existing mark to drag its points, then **Save marks**. Radius and spacing use the analyzed image resolution shown below the image. Saving changes the review revision, so regenerate any draft tied to its previous revision. A posed depth review shows counts of supported patches, openings, unknown areas and viewpoints. Image editing needs the local `bluedraft spatial mark` command.
- **Local spatial review.** In Creation, open stage 1 and select **Spatial review**. Choose a still or clip in the project's `refs/` directory and press **Analyze locally**. The panel also opens any existing `spatial/interpretation.json` produced by the BlueDraft CLI. Review suggested timestamps, confirm scale and record the observed condition before modeling. The CLI needs the `interpret` command. Clips also need local FFmpeg. For calibrated depth, run `bluedraft interpret capture.json --out spatial` from the project directory. The three review files stay together under `spatial/`. Use a separate project or CLI output directory for a new capture.

- **Interactive 3D Studio Stage (`Three.js` WebGPU):**
  - Requires a WebGPU device on a secure origin (HTTPS or localhost). The player, scene editor, environment editor and film export all use the same native backend.
  - Studio PBR lighting (`ACESFilmic` + PMREM `RoomEnvironment`) with auto-scaled macro clipping planes.
  - **Live Joint Kinematics:** Auto-binds hinge and slide joints from `blueprint.json` (or reuses `pivot_*` nodes from `bluedraft animate`) with per-joint sliders and choreographed Play Demo mode.
  - **Live X / Y / Z Section-Cut Plane:** Draggable clipping plane with Flip Side and **Shells Only** vs **Slice All** modes so internal PCBs, batteries, and sub-parts stay intact while outer housings peel away.
  - **Inspection Modes:** X-Ray shell transparency, Exploded View (`0–100%`), Wireframe, Texel-Density UV Heatmap, and live **Center-of-Mass + Base Support Polygon** 3D gizmo.
  - **Human → AI 3D Review Pinning:** Click any point on the 3D surface to save exact `(x, y, z)` coordinates, surface normal, part ID, severity, and notes to `review_notes.json` + one-click **Copy AI Fix Brief**.
- **Assembly Hierarchy & Russian-Doll Sub-Blueprints:** Layer-grouped part tree with hide/show, solo, mass/size/provenance telemetry, GLB variant switching (`baked` / `animated` / `raw`), and nested sub-blueprint listing.
- **WrongNebula Red/Blue Edge-Diff Swipe Comparator:** Drag-to-swipe `Reference ↔ Red/Blue Diff Overlay` (plus Side-by-Side mode), Silhouette IoU, Edge F1 @ 2px / 4px, Chamfer metrics, top drift clusters, and full reference sheet gallery.
- **Hierarchical Project Catalog & Ordering:** Organize projects across workspaces into nested paths (e.g. `wz2100 → vehicles → chassis`, `samples → products → audio`), reorder with `↑/↓`, filter live, and re-classify without mutating project git repositories.
- **Built-In `gbrain`-Compatible Design Brain & "Setup Project":**
  - [Photo search and teaching](https://github.com/ffmad/bluedraft-brain/blob/main/BRAIN.md#compare-real-photos) let you compare a subject from several angles, check counterexamples and carry a construction question into a new asset brief. Run `bluedraft-brain setup-vision` (or `bluedraft-companion brain setup-vision`) once on a Mac host.
  - [Local SQLite memory and offline recognition](https://github.com/ffmad/bluedraft-brain/blob/main/BRAIN.md) powered by [`@bluedraft/brain`](https://github.com/ffmad/bluedraft-brain), with Git-friendly Markdown mirrors in `~/.bluedraft/brain/` using the two-layer **`---` Compiled Truth / Append-Only Timeline** schema.
  - Zero-dependency Node 24 `node:sqlite` FTS5 BM25 + 1-hop typed knowledge graph search, interactive SVG Knowledge Graph, and `dream` consolidation cycle.
  - **Setup Project** workflow (`+ Setup Project` modal / `brain_setup_project` MCP / `bluedraft-companion brain setup <dir>`) scans a repo's docs and asset folders and hands your AI agent a structured onboarding plan to fill the workspace Brain cleanly.
  - Pairs directly with `bluedraft plan_missing` via `brain_brief` + `brain_record_answer` so future questions skip settled defaults and surface past defect risks early.
- **Verification & Ecosystem Doctor:** Full `verify-geo` + `verify-tex` dashboards (clickable defects and per-mesh PBR calibration table) plus live `/api/doctor` health checks across the entire pure-Rust 3D toolchain.
- **Live SSE Hot-Reload:** Watches project directories and automatically refreshes 3D models, 2D blueprints, diffs, and verification reports as your AI agent iterates.
- **BlueDraft Baker integration** delegates `bluedraft-companion bake` to the standalone Rust material and decal tool.
- **Ready-to-Link Antigravity Plugin (`plugin/`):** Bundles `bluedraft-mcp` config, `bluedraft-studio` skill, engineering rules, and icon.

---

## Capture

Open **Projects → Capture** on the Companion server. Use a build of BlueDraft with `spatial photo`, `spatial reconstruct-video` and `spatial fuse-depth`. Set `BLUEDRAFT_BIN` if the executable is outside PATH. FFmpeg and ffprobe provide video decoding and source previews. Camera access requires a secure browser context. File selection also works without camera access.

- **Room** accepts a wide view and an optional close-up. Automatic matching leaves ambiguous objects unplaced. Tap the close-up to change the subject or the wide shot to override placement. Choose **Find object** to inspect a match. Move it onto a visible surface, turn or resize it and save its position in this browser. Original files stay unchanged.
- **Object** uses a front view and an optional right profile. Photograph the same object at the same height and distance, moving the camera a quarter turn around it. Include its full outline and leave space around narrow openings. The full solver can use depth from both images and a profile texture where the side camera sees the surface. It keeps the simpler reconstruction if the views disagree. A known width anchors the object. **Rebuild a copy** keeps the previous version. The back of a single-view object is estimated.
- **Object video** uses `spatial reconstruct-video --object` on one clip up to 120 seconds and 200 MiB. Film a slow arc around a single object and include a higher angle. Tap inside the object on the first frame if needed. **Review clip** lets you check playback without moving the mark. This mode skips the optional depth and shape helpers. Inspect `object.glb` in WebGPU and check the supporting views and relative scale before using it in Scenes. If the views disagree, Capture asks for a new take. Older CLIs need updating for this mode.
  - **Photo coverage** colors triangles with a matching image sample in mint and those without one in amber. The percentage measures surface area. Depth coverage is separate. The viewer requests only packed flags for the current mesh and omits the overlay if the local observations are missing or stale. Export and Scenes always use the original model.
  - **Next clip** suggests a new angle from the recorded viewpoints. A new scan stays separate from this one.
  - **Original outputs** offers the model and a filtered scene summary. Raw video tracks, observation files and source images stay in the local capture folder.
- **Walkthrough** accepts clips up to 120 seconds and 200 MiB. Walk sideways with overlapping views of both near and distant features. A pan can look like a translation even when its points fit the camera well. If rotation alone explains the tracks, Capture asks for a new take before estimating depth.
- **Survey** lets you play or scrub the registered path, orbit and inspect the points, candidate planes and aligned reference. With local depth and a CLI supporting `spatial fuse-depth --surface`, the Mesh layer and **Download mesh** appear when independent views support continuous surfaces. The mesh and aligned reference are mutually exclusive. The camera path distinguishes tracked, fallback and interpolated poses. Earlier captures still open.
- `survey.glb` retains relative scale and photographic lighting. Open edges mark missing coverage. Each node records its supporting frame indices and whether the geometry comes from video triangulation or includes depth estimates. `video.glb` retains the camera path and point evidence. A plane, a dense point layer and a partial mesh each have separate acceptance criteria.

**Privacy.** Captures stay in `~/.bluedraft/captures` by default, separate from shared projects. Override with `BLUEDRAFT_CAPTURE_DIR` outside a discovery root. Original media are retained locally for rebuilds. Direct capture links contain a random access token. Anyone who can reach your Companion server and has that link can see derived outputs and photo previews. Keep private material on the loopback server. The browser remembers recent capture IDs and saved placements. **Export GLB** includes the current edits. **Open in Scenes** opens a local copy. **Original outputs** links to the initial geometry, metadata and optional editable layout.

**Optional depth model.** The offline adapter detects an existing local Depth Anything V2 Small Transformers snapshot or a directory configured with `BLUEDRAFT_DEPTH_DIR`. Use `BLUEDRAFT_DEPTH_PYTHON` to select an interpreter with PyTorch, Transformers, NumPy and Pillow. Otherwise the adapter tries an offline cached uv environment. It never downloads weights, packages or interpreters. The standard relative-depth Small configuration runs its local safetensors directly through PyTorch. Other configurations use the local Transformers implementation. Set `BLUEDRAFT_DEPTH_DIRECT=0` to force the reference implementation. Set `BLUEDRAFT_DEPTH=off` to disable inference. With no local model, the object uses its silhouette, the room remains a flat reference, and video still produces a geometric survey when tracking succeeds.

**Apple silicon.** With the standard local Small weights and the Swift toolchain installed, run `bluedraft-companion setup-depth`. It builds a separate Metal helper and verifies its output in two fresh processes before switching. No weights are downloaded. The browser still uses WebGPU. The server can fall back to the offline Python adapter for an unsupported model or a device failure. Set `BLUEDRAFT_DEPTH=python` for the Python path or `BLUEDRAFT_DEPTH=metal` to disallow CPU fallback. Selecting a Python interpreter or a CPU device also skips the helper. Capture reports the primary and optional side backends independently. A failed depth estimate can still leave a point survey. If the host runs out of storage, the incomplete build is discarded and the previous capture remains available.

## Local workspace

The [four shared workspace packages](packages/README.md) live in this pnpm workspace, alongside the standalone sibling [`@bluedraft/brain`](https://github.com/ffmad/bluedraft-brain) checkout (`../bluedraft-brain`). Use Node 24 or later. For local builds put the BlueDraft CLI on PATH or point `BLUEDRAFT_BIN` at the binary. To bake, build the sibling `bluedraft-baker` checkout with `cargo build --release --locked`, put its executable on PATH or set `BLUEDRAFT_BAKER` to its full path. Existing `BLUEDRAFT_BAKER_SCRIPT` overrides retain precedence. Run `node bin/bluedraft-companion.mjs doctor --json` to inspect the tools on your machine.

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

### Native asset production

Use a registered Companion project folder. For new axis-aligned assemblies, check bluedraft schema for native [layout] support. Define palette and solids directly in the blueprint, attach to faces, fit patterns, and use avoid for clearances. Check shifts with bluedraft layout root.bp.toml. Keep explicit Sculta recipes and geometry libraries separate from [layout].

For native layouts, automatic studio captures check visibility per rigid assembly. Companion joins compatible sibling triangles with identical transforms and materials in disposable render copies, then compares their bounds and triangle counts. The final animated GLB, Chrome, mesh and material verification retain the individual solids. A private source check uses its own temporary Brain index and Chrome profile.

For explicit Sculta geometry, run `bluedraft kit --out kit.sculta` once and add `"kit.sculta"` to `[build].geometry_libraries`. Keep supplied geometry, parameters, pivots and constraints in the project. Use reusable Sculta functions for solids, frames, patterns and finishes.

```sh
bluedraft-companion produce design.bp.toml --plan review.json --incremental --json
bluedraft-companion verify --source . --screenshots checks --strict --json
```

With no plan the production command builds through BlueDraft's native strict pipeline, captures a four-view sheet and two path-traced studio angles, validates the GLB, packages and inspects editable sources, and checks the actual model, clips, Inspector tabs and controls in headless Chrome. It requires the local Rust tools, Khronos validator, GPU Jolteon and Chrome. Use `--skip-dfm` for visual-only projects where manufacturing is out of scope. Use `--web` to include web optimization in the private browser check. The normal live server keeps web delivery enabled.

An optional JSON plan can select local Jolteon scenes, sample clips into `preview/<name>.glb`, include extra project-relative sources and test a known legal parameter edit. Omit fields that do not apply.

```json
{
  "poses": [{"name":"half","clip":"seq_open","time":0.5}],
  "views": ["studio.jolt","moving.jolt"],
  "include": ["review.json","studio.jolt","moving.jolt"],
  "edit": {"width":120}
}
```

Named views replace the two automatic studio angles. With automatic angles, set
`"expectChange":true` on a pose to fail if its image repeats the resting view.
This catches a joint sampled after its return stroke. Check direction and timing visually. A view can import a sampled GLB. Include companion assets separately when a scene references a sibling project. An edit unpacks a fresh project in temporary storage, changes directly bound variables, reruns the strict build and compares actual positions and transforms. It leaves the working blueprint untouched. Measurements are in meters.

* `--incremental` reuses eligible renders and enables the local `checks/.geometry` cache for native copies. Keep this disposable cache private. `--reuse-renders` enables only render reuse.
* A render hit requires matching tool, platform, arguments, supported scene, standalone input models, output PNG and log hashes. Unknown scene dependencies cause a fresh render. Use `--force` for an independent cold check.
* Read `checks/produce.json` for timings, reused outputs, failures and archive location. Inspect `renders/` and the assembled and exploded browser screenshots under `checks/`. A technical pass leaves visual review pending. Run reference diffs separately where applicable.
* `verify --source <project-dir>` checks one exact local model in a private server without web transcoding. `verify --project <id>` checks the normal served model. Rebuild the frontend after updating the bridge.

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
