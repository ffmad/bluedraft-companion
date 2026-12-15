# Project workspace

Use **New project** to group work across registered repositories. **Add assets** can start a new brief or assign existing assets to a nested category such as `Interiors/Lighting`. Use **Sharing** when a model should remain in its original project. The project menu on each card can change the cover, undo manual filing or move a model into Experiments. Search with ⌘K or Ctrl+K. **Library tools** keeps the original import, scene editor, local drafts, publishing and file management workflows.

## Studio sharing

Open a lock or audience icon in the sidebar, on a card or in the asset list. Projects start **Local only**. Nested folders and their assets inherit the nearest rule. Choosing an explicit audience sets a separate rule including its publishing schedule. **Use folder settings** or **Use project settings** removes the override. Folder rules follow the exact category path within a project. An explicit asset override follows the asset when you refile it. Filing, changing a rule and opening Companion do not upload previous builds.

| Icon | Audience for future uploads |
| --- | --- |
| Lock | Local only blocks Studio publishing. |
| Shield | Private limits the Studio page to your account. |
| Link | Unlisted allows anyone with the link. |
| Globe | Public allows discovery on Studio. |

The icon shows the rule. A green dot records a successful Studio upload from this Companion, including uploads within a folder. Blue means publishing. Orange means paused or failed. Open the icon for details. The last upload is a historical receipt. Changing to Local only leaves existing Studio copies online. Manage those in Studio. Studio sharing does not change access to the local Companion server, offline review exports or explicit copies from the separate portable project editor.

- **Manual** uses the asset’s Publish button. Studio cannot override the configured audience. Local exports have a separate label.
- **On approval** sends the version approved in Review. It is preselected when you first choose Public. You can change this before you save.
- **On completion** sends a successfully completed model when Companion observes the build finish. The service needs to be running. Experiments and archived assets are excluded.
- Automatic uploads include the model and listing metadata. They omit source packages, reference images, notes, reports and firmware. Downloads and forks are disabled. Connect Studio before saving an automatic rule. If no account is connected or you switch accounts, save the rule again under the desired account. Upload receipts and duplicate checks live in `studio-releases.json` alongside the workspace settings. A failed upload can be retried manually.

## What gets filed

Companion recognizes verification folders by their reports, generated poses by their manifest and frames, and optimizer runs by a plan with a trial report. A folder called `checks` or `v1` alone is insufficient. Authoring files, recorded iterations, active work, reviewed or pinned items and published results take precedence. Named comparison studies appear in **Tidy up** for explicit selection. **Experiments → Restore** overrides automatic filing. No files move or get deleted. Archive uses the existing library operation.

Existing installations keep their organization in ~/.bluedraft/brain/project-space.json. New installations use ~/.bluedraft/companion/project-space.json or .companion inside a custom Brain root. Include it in Brain backups. Replacing this file with an earlier backup while Companion is stopped restores earlier workspace settings, including decisions. Moving a source directory can change its identity. The catalog and direct build URLs remain authoritative for model files and iterations.

## Activity and decisions

Overview puts active work first and shows recent runs when idle. Counts come from producer events or completed stages. **No heartbeat** marks an active producer silent for three minutes. A brief awaiting an agent has a separate state. The activity list reflects the current recorded run for each available build. Open a run for its detailed Creation history.

Review a candidate with side-by-side or wipe comparisons of the actual GLBs. The viewer shares camera scale and lighting and centers models independently. A browser without compatible graphics can open the workbench instead. Visual approval records the reviewer label, note and build fingerprint. Existing engineering failures remain visible. A fingerprint tracks file timestamps, size, verification and run metadata. Rebuilding in place may invalidate approval even if the mesh looks unchanged. Save an iteration before replacing a file.

## Sharing and agent work

- **Live workspace link** opens the project on this same Companion server. People need network access to that host. A localhost URL only works on the host computer. Anyone with access to the full server retains that access. Reviewer names are labels. There is no new identity or access-control system.
- **Approved snapshot** downloads a static HTML contact sheet of the selected approved versions. It contains names, categories, version identifiers, triangle counts and rendered previews. It omits source files, instructions, private notes, scripts and live URLs. Check for missing previews before sending.
- **Dependencies** holds a reference to a particular build. The linked version stays pinned until you accept an update. Replaced or removed sources show as unavailable. The reference does not modify the consuming scene or copy the GLB.
- **Memory** stores the coordinator, targets, project instructions and asset assignments. Agents can call `brain_project_brief({})` through the Companion Design Brain MCP server to list project IDs, then `brain_project_brief({ "project_id": "<id>" })`. The local HTTP equivalent is `GET /api/project-space?brief=<id>`. Use the same Brain directory and catalog roots. Treat user notes as project context. Assignments do not launch other apps or send messages. No external model is required.

Writes use a revision check. Conflicting changes from another open tab require reloading the latest state. Run `pnpm typecheck`, `pnpm test` and `pnpm build` before restarting the local server.
