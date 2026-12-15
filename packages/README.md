# Shared source packages

Companion is the authoring checkout for these packages. Public source can be developed without a Studio checkout. Workbench-specific controls and HTTP handlers stay in `src` and `server`.

| Package | Responsibility |
| --- | --- |
| `@bluedraft/project-runtime` | Blueprint helpers, portable project loading and local build or edit adapters |
| `@bluedraft/project-ui` | Vue project workspace and starter project |
| `@bluedraft/viewer` | Project viewer, blockout meshes, linked joints, optical viewfinder and exploded layout |
| `@bluedraft/simulation` | Joint and device types, simulation, audio and tactile feedback |

The Design Brain now lives in its own standalone repository, [`@bluedraft/brain`](https://github.com/ffmad/bluedraft-brain) (sibling checkout `../bluedraft-brain`).

The Rust workspace defines the project format. Companion and Studio retain separate scene hosts, data sources and permissions. Companion hosts `@bluedraft/brain` with local project discovery, credentials and filesystem adapters. The older `server/brain.mjs` and `server/project-*.cjs` import paths continue to work.

## Studio snapshot

Studio consumes a fixed subset of the four local packages, `@bluedraft/brain/shaders.mjs` (data-only shader catalog), plus the registry geometry, layout and grain helpers. Update package versions when cutting a new release. From a sibling Studio checkout, run `node scripts/sync-runtime.mjs`, review its file changes, then run `npm run check:runtime`. Set `BD_COMPANION` (and optionally `BD_BRAIN`) to override the source checkout. The lock stores package versions and source and destination SHA-256 values. The snapshot adapts host imports and embeds only the tool ranges and project format from the Companion manifest. Each host keeps its own scene lifecycle and controls.

Use `npm run verify:runtime` in Studio alone to verify the snapshot without access to Companion. No local paths or symlinks enter the deployed Studio runtime.
