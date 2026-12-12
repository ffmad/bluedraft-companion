# BlueDraft Projects in Companion

Run `pnpm build` then `pnpm serve` with Node 24 and BlueDraft 0.10.x available on PATH. Bind to loopback. `BLUEDRAFT_BIN` selects another Rust CLI. `BD_COMPANION_DIST` selects a separately built interface when two versions are running on the same computer.

## Tool and archive versions

Companion 0.2.0 supports stable Core 0.10.x and the optional Rust Baker 0.2.x. The `bluedraft` entry in [package.json](package.json) defines both ranges and the archive format. Run `bluedraft-companion doctor` after changing tools. An unsupported Core blocks local solves and previews. An unsupported Baker blocks baking only. An explicit legacy Python override is identified separately.

An archive keeps its source revision, its producer (`engine`) and, optionally, its minimum Core release (`minEngine`). The producer comes from the installed CLI for new local work. Browser-only drafts target the supported baseline until a local solver edits them. Absent a minimum, the producer's major and minor set the floor with patch zero. The same file contents always keep the same source revision. An engine update alone never creates a new project, iteration or Brain dossier.

Use Core 0.10.1 or later to specify a minimum with `project pack --min-engine`. The older 0.10.0 CLI rejects the additional field. Companion can still preview a compatible archive with that CLI by checking the minimum and omitting it only from the temporary solver input. The saved file retains its requirement.

## Try a project

1. Choose **New project → Start with a room**. In an existing project, open **Blueprint → Edit blueprint**. You can also open `/?blueprints=room` directly. The **Files** tab has an editable worktable and a nested room.
2. In the room, choose `deskB / appliance / mount_r` in the 3D picker. Orbit the fastener or use Explode. **↑ Up** steps back to the appliance.
3. Select `bolt.bp.toml` as the source, change `W` from 3 to 4 and inspect the live preview. All four fasteners reference this definition. Numeric edits preserve expressions and comments. Use the TOML editor for expressions.
4. **Save project** starts V1. Edit that project and use **Save as new iteration** to record V2. The original directory stays untouched. Use the version picker next to the project name to open either version.
5. **Import** opens another `.bdproject`. Unknown external code stays inert in the layout preview. If a container image is configured, **Build geometry** uses the isolated worker for authored Sculta projects. Set `BD_WORKER_IMAGE` to the full digest, and `BD_WORK_ROOT` to a writable scratch directory visible at the same path inside Docker's host VM. With Colima, use a path under your home directory.
6. The Rust operations are available directly through `bluedraft-companion project inspect path/to/project.bdproject` and the other `project` commands.

## One design, one history

| Concept | Owner | When it changes |
| --- | --- | --- |
| Project ID | Companion | Created once for the design. Names can repeat. |
| Source revision | BlueDraft Core | SHA-256 over the package root and its file paths and hashes. A change to a nested part also changes the revision. |
| Iteration | Companion | An explicit design milestone with a number, parent build, optional label and the available source hashes. |
| Model files | Current iteration | Layout, sculpt, baked and animated GLBs are outputs of the same design. |
| Project dossier | Design Brain | Milestones and observations extend its timeline. Curated decisions are retained. Review pins and verification reports stay with the relevant build. |

**Example.** Open the espresso machine, choose **Blueprint → Edit blueprint**, change `W` and inspect the preview. **Save as new iteration** records the edited source and solved layout as V2. V1 keeps its existing rendered model. The preview is labeled until detailed geometry is built. Previews, identical saves, stage messages and renders do not advance the number. To work from an older version, select it first. Saving a change appends to the project and records the selected version as parent.

**Geometry or finish changes.** Choose **More → New iteration** before working in external tools, or run the command below while Companion is serving. Use the returned `dir` for all work on the new iteration. It starts with the source and available models, without inherited pins or verification reports. A finish-only milestone can have the same blueprint hash as its parent.

```sh
bluedraft-companion iterate espresso-machine-bd03 --label "New finish"
```

Use `bluedraft-companion stage <dir> ...` for progress and `bluedraft-companion brain ingest <dir>` after verification. Arbitrary file writes change the working directory in place. Companion does not snapshot each edit. The iteration command carries the declared blueprint sources and known preview assets. Keep external recipes and other dependencies under their own source control.

**Identity and existing projects.** A live producer can supply `--project-id <slug> --iteration <number> --project-title <title> --label <change>` with `stage`, or set `iteration` in `bluedraft.meta.json`.

```json
{
  "iteration": { "projectId": "desk-lamp", "number": 2, "title": "Desk lamp", "label": "Hinge" }
}
```

Older live folders group only when the folder suffix and display name both specify the same version number and the titles agree. Ambiguous groups stay separate. No original files are moved. The library opens `/project/<project-id>/latest` for grouped designs. Exact build URLs still work. An archived original stays archived.

**Storage.** The local store is `~/.bluedraft/projects`. Editor-created projects live in `library/`. Iterations of a discovered folder live in `history/` and depend on that folder remaining in the catalog. Keep the folder at its current path and back it up along with the store and `~/.bluedraft/brain`. A `.bdproject` download carries one portable source revision. The design history and private Brain stay local. Imports start independent designs because a file hash alone cannot establish provenance. Legacy loose archives and linked registry scenes keep their snapshot workflow.

## Working with people and agents

**Review → Design Brain** lets you look up a local page, inspect its contents and attach a Markdown copy. Only attached notes travel with an archive. The original Brain stays local. Remove private text before releasing source.

**Copy AI review brief** works offline. Paste a JSON proposal such as `{"W":4}` to inspect the delta before applying it to the draft. Optionally set `BD_ASSIST_URL` to a chat completions endpoint on HTTPS or local loopback. `BD_ASSIST_MODEL` and `BD_ASSIST_TOKEN` are server-side settings. The opt-in request sends the chosen blueprint, prompt and attached knowledge after confirmation. Review comments are included in the manual clipboard brief. Suggestions may only change existing numeric parameters. The user applies the change and checks the result.

**Files → Copy to private Studio draft** confirms the destination and files before sending a copy. This needs a connected account and a Studio server with migration 003 and the updated API. It creates a new private project every time. Later changes on either side are independent.

**Publish** on an existing Companion build shares the optimized model and selected assets. Including a `.bdproject` with child sources, recipes, reference images, notes and firmware requires explicit source sharing. Anyone viewing a public interactive model receives its rendering data.

The project editor lives in `packages/project-ui`, backed by `packages/project-runtime`. Existing server paths forward to these packages. Studio ships a checked snapshot. See [package ownership and sync](packages/README.md).
