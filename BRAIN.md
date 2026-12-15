# Local Design Brain

Companion uses one local SQLite database for the current pages, revision history, typed links, full-text search and cached document vectors. The CLI, HTTP API and MCP use the same planner. A briefing can suggest analogies. BlueDraft's Rust evidence checks remain the authority for measurements, identity and contradictions.

## Try a comparison

```sh
bluedraft-companion brain status
bluedraft-companion brain brief --scope live --query "portable music mixer with two decks" --objective family_relative
bluedraft-companion brain brief --scope live --query "velvet chair" --require velvet,chair
bluedraft-companion brain brief --asset matcha-atelier --part chair --discover
```

For the last example, use an existing build and a solved part ID or instance path. The planner excludes iterations of the source, rejects proxy or degenerate envelopes, and compares normalized side lengths and the shape of the **same** candidate part. The ratio is one for equal proportions after uniform scaling and axis permutation. This cannot verify curvature, materials or hidden joins.

Use `POST /api/brain/brief` or the MCP tool `brain_brief` with the same inputs. The CLI flags `--asset`, `--part`, `--space` and `--require` correspond to `assetId`, `partId`, `spaceProject` and `requiredTerms` (an array). Each required token must occur literally in the build metadata. Include a query when using this filter. Use `exact_replica` for mandatory mixed letter/number identifiers. Original designs default to no comparison search. `--no-discover` also suppresses comparisons. Project membership, archived builds, workspace, exclusions and links to restricted projects constrain the shortlist.

The planner returns at most four distinct projects. Inspect `match.alignments`, `match.unmatchedTerms`, `match.part` and `match.proportions`. An unsupported word means the indexed information did not establish it. A matching part may belong to a different type of product. Require defining terms if that is unacceptable. A similarity score is a ranking signal, never a probability or a source citation. Only the first eight usable terms get individual vector comparisons. The phrase and literal checks use the longer request.

## Compare real photos

Build the local image encoder once on the Mac that runs Companion. It uses the installed Swift compiler and Apple Vision. The example paths below stand for local photos. No server key or external model is needed. Other hosts can use the rest of the Brain without this helper.

Setup tests both recognition and the outline on a small synthetic image. If a device fails and another succeeds, setup saves the working device choice beside the helper for seven days. It is specific to the helper and OS. The file holds no photos or embeddings. A runtime failure still tries another supported device and temporary recovery hints expire in ten minutes.

```sh
bluedraft-companion brain setup-vision
bluedraft-companion brain recognize --scope live --photo ./front.jpg --angle front --photo ./side.jpg --angle side
bluedraft-companion brain recognize --scope live --photo ./room.jpg --suggest-outline --reduce-background
bluedraft-companion brain recognize --scope live --photo ./front.jpg --photo ./side.jpg --shape opening --shape-view 2
bluedraft-companion brain brief --scope live --photo ./side.jpg --angle side --objective family_relative
```

Open [Photo search](/brain?view=photos) on your Companion host or use **Study photos** in Creation. A project study starts with its members and pins where available. An explicit filing limits which collections can be searched. Opening a picker does not run a search. If discovery is disabled, enabling a study applies to this session only.

1. Add up to four angles of one subject. **Library** opens available project photos. Choosing one excludes its own project and iterations from search. **Focus** compares a detail. **Try less background** compares the isolated subject with a shortlist of up to eight authorized candidates. It can also isolate the candidate to reduce the effect of a shared backdrop. The original order stays available. Switch back to see the original order. Only the primary comparison contributes to construction checks and the modelling brief.
2. Check the original sources behind a match. A repeat, a crop and another iteration of the same project cannot establish independent support. The Brain checks fingerprints, project lineage and crops made here. Look for re-edited copies that may escape detection. The result distinguishes possible analogies, weak or conflicting views and insufficient evidence. Similarity scores determine order. They do not estimate probability. A label supplied for a view is an author hint.
3. Choose **Teach a pattern** to record a reusable construction question in the current scope. Choose **Gaps** to compare the size and location of openings or **Any gap** to check only whether one is visible. You can also compare overall appearance, silhouette or the space below a supported object. Supply an example for it and a plausible counterexample. If specifying a check angle, show both cases at that angle. Write a test that could disprove the idea. A pattern with only support stays unverified. Save up to 16 distinct examples and use **Edit** to correct them. Forgetting a pattern removes its examples from active storage.
4. Use **Test** on another family and a visually similar counterexample. Mark your expectation before testing. A test keeps contradictions, uncertainty and repeats visible and leaves the saved revision unchanged. An automatic preview can help decide what to inspect. To teach a correction, open the editor from a result, inspect the example and save it deliberately. Use another angle when in doubt. These suggestions cannot certify an unseen surface, an exact model, a material, a measurement or a part identifier.
5. **Start asset with photos** carries the selected pictures to a draft. Original design defaults to discovery off. Photos from the desk start grouped under one subject. Give unrelated objects different names. Add any literal model identifiers to require in the library. Creating an asset saves the pictures. With a photo check enabled, the local assignment also records author-reviewed outlines and opaque source fingerprints for exclusions in `reference-intent.json`. Each outline is bound to its exact image. Check these before sharing a project archive. It contains no saved verdicts or lesson examples.
6. To resume, open the asset’s photo study and choose **Study together** on a group. You can edit the restored outline for the current study. The original assignment stays unchanged. Rechecking uses current permissions, photos and lesson revisions. Your agent receives construction questions in the brief and can request a fresh comparison by asset ID.

### Look beyond appearance

Use **Outline** to compare proportions, filled area and width at ten heights. **Gaps** looks for enclosed regions with support from the background or a checked selection. It compares counts, area and placement in a single whole view. The boxes highlight the largest region. These are comparisons in the photo plane. Check a second angle and a different backdrop to rule out a dark marking or reflection.

The two tabs stay separate from **Appearance**, learned checks and planning. They can surface tools, textiles and other objects with very different functions. Check the comparable project count. A missing result can mean an unreliable outline, a cut-off subject, glare or clutter. For small indexed collections the desk prepares both tabs with the original query. Switching tabs needs no new upload. Older or larger catalogs can require an explicit second lookup. A saved outline belongs to its project and exact photo, even if the same image appears elsewhere.

For `brain_recognize` use `shapeCue` (`outline` or `opening`) and optional zero-based `shapeInput`. The CLI uses `--shape` and one-based `--shape-view`. Both default to view one. Read `shapeMatch` separately from `matches`. Project access, source-family exclusions and identifier requirements still apply. The compact contour field uses at most 98 bytes including its checksum. It contains no selected outline or source pixels.

### Inspect a shape before building

**Check in 3D** opens a private, temporary study of the whole photo you selected. The desk may already have compared that photo on the Companion host. This study fits a mesh in a browser worker using the bundled Rust solver. Additional test files stay in the tab during inspection. Building with a side view sends that view to the Companion host. The independent third view always stays in the tab. Lighting and orbit use WebGPU. With WebGPU unavailable you can still inspect the 2D projections. Closing the study discards unsaved previews.

1. Check the green subject outline first. When the border and subject detectors disagree, switch between the shapes. A large change in area or a filled opening pauses depth comparison until you check the region. Overlap against a disputed front outline stays hidden. An oval can be a face or a printed mark. **Edit front outline** brings the displayed selection into the editor. Only **Use outline** changes your desk study. If it includes the room, use **Find outline** on the desk, confirm the correct region, then reopen the study. Images touching the frame cannot constrain depth. Clay and raking light make the inferred shape visible without the projected colour. A patch that matches a plain background can trigger **Test cutouts**. This alternative removes only flagged patches. The original outline and any confirmed user mask remain intact. Neither colour nor a matching silhouette proves an opening through a surface.
2. Treat your chosen photo as the front. For **Check profile**, rotate the same object a quarter turn, with the same camera height and a consistent background. Indicate which way the front points. BlueDraft aligns the profile to face left, so a mirrored test can hide actual asymmetry. Switch between **Front only** and **With side**. The first profile overlap is a prediction. The second uses a fit to that same view.
3. **Third view** compares the two existing meshes with a separate photo from an angle you select. Choose that angle before testing. The test image never enters either fit. Compare the orange and blue patches at a common outline height. Overlap is intersection divided by union of two projected silhouettes, not a measure of camera calibration, scale, depth accuracy or physical fit. The model uses a level orthographic camera. Reusing a photo after making adjustments is a regression check. Use a new view to test transfer.

### Build and inspect a textured draft

From a whole-object view, choose **Build textured 3D** to save a new local Capture. A reviewed outline takes priority. On supported hosts an automatic subject outline can guide the draft. It never updates a saved annotation or becomes evidence in a brief. **Check in 3D** lets you compare and change those outlines first. For a precise mask, rerun `bluedraft-companion brain setup-vision` after updating the helper. The earlier version still provides a coarser suggestion.

For a single direct upload, the outline can arrive while the project search is still running. You can start a build immediately. Later search results remain suggestions. Capture works even when no library object matches.

From the study, choose **Build from outline**, **Build with cutout** or **Build from both views**. Only the active selection and optional aligned side reach the build. The saved source can be a cutout and the capture is independent of the original photo or project. Inspect **Photo coverage** and turn the result before using it. The full solver may update the inferred depth or reject an unsuitable side. Use **Adjust in Capture** to revisit the local result. A model built from one view can have a credible front with substantial errors on its sides and back.

Build the browser module from BlueDraft with `cargo build --locked --release --target wasm32-unknown-unknown -p bluedraft-spatial --example capture_preview`. Keep the resulting `capture_preview.wasm` in `src/capture/preview.wasm`. Run the capture preview and Brain shape tests together before distributing a browser build.

### Compare methods before teaching

Choose **Group views of one object** and give different photos of the same object the same label. The editor groups library photos from one project together. Label other views yourself. A photo can be a possible copy even after mirroring, resizing or an exposure change. The check can still miss copies, particularly external crops. An older saved example retains its original copy detector.

**Check examples** temporarily hides each group in turn. The comparison uses only the remaining examples to learn each method. Select a method, then a photo to see the closest example on each side, the features involved and the prediction. One contradictory view counts as a disagreement for the group. Every hidden view must agree to count as an agreement. Missing evidence stays undecided. With only one independent source on either side the Brain cannot test what happens without that source.

**Use in draft** changes the selected method. **Save pattern** is a separate action. Choosing a method after looking at these results makes these photos development examples. Use **Test** with new objects to check transfer.

### Reading a projection

On macOS 14 or newer **Find outline** can suggest the foreground on a busy background. In **Review outlines**, inspect the amber boxes over possible gaps. Compare a fuller and a tighter trace if a thin edge changes the count. Fill a painted mark, adjust the brush or undo an edit before accepting. If there are several subjects, focus on one of them. A clipped subject needs a wider photo.

Widths, curves, intervals, gaps and supports describe visible pixels. Foreshortening, reflection, paint or occlusion may explain them. A rim can project to an ellipse even when circular. The trace cannot prove that an object is hollow. **What tipped the comparison?** shows how a feature compares to the examples for and against the pattern. Large unsupported deviations can suspend a suggestion even when the rest of the profile looks similar.

### Local interfaces and storage

The HTTP API accepts JSON via `POST /api/brain/recognize`. The MCP tool is `brain_recognize`. Both use `scope`, optional `spaceProject`, optional `assetId` and an `images` array of up to four entries. Each entry supplies an image `dataUrl` or a `reference` basename on that asset, with optional `view`. Local CLI equivalents are `--scope`, `--space`, `--asset`, `--photo`, `--ref` and `--angle`. Use `suggestOutline: true` or `--suggest-outline` for a tentative projection on an unclear photo. An optional `queries[].trace` identifies uncertain edges and candidate boxes. A trial's `trace.leans` is a preview and cannot resolve the verdict by itself. For a separate visual ranking use `reduceBackground: true` or `--reduce-background`. It returns `focus` on whole views. `includeNote: true` on HTTP requests adds a copyable brief. Explicit original-design requests need `--discover`. The `brain_brief` tool can take the same images. To refresh assigned photos instead, use `brain_brief` with `assetId` and `includePhotoCheck: true` or `bluedraft-companion brain brief --asset <id> --check-photos`. The request respects saved discovery settings. A plain brief does not decode photos. For explicit identity terms, pass `requiredTerms` or repeat `--require`. A lookup can add constraints to a saved brief. It cannot silently drop them. Set `BLUEDRAFT_LIVE_DIR` or `BLUEDRAFT_SAMPLES_DIR` to an empty string to exclude that default root in headless tools. Registered workspace roots remain available.

Search processes photos on the Companion host. A browser on another device sends the selected image to that host. Ordinary query images are transient. A remote browser can request an encrypted handoff for one direct JPEG or PNG so Build sends a mask, fractional edge pixels and, for a resized image, the compressed colour differences needed to recover every pixel. The host holds up to four encrypted images of up to 4 MiB each in memory for 20 seconds. Only the uploading tab receives the one-use key. It can offer it for 15 seconds. No capture is saved until you choose Build. If the key expires or the decoded pixels differ, the browser sends the complete image. A lost connection during a build never triggers a duplicate submission. A host with LAN or Tailscale access must be trusted by its users. Keep scope and exposure in mind before sending private photos. The local database caches signatures of eligible library photos, including compact detail descriptors on demand. A cold search indexes up to 128 new references at a time. Check partial coverage before drawing conclusions. A saved pattern retains small previews, features, authored notes and reviewed geometry in SQLite. These examples are absent from page Markdown and Studio releases. Include the database when backing up supervised examples.

`POST /api/brain/patterns` supports `list`, `read`, `audit`, `test`, `save` and `forget`. For `audit` supply a saved `id` and `revision`, or supply a draft with `mode`, `checkView` and `examples`. Each example can have a local `group` label. The report points back to the submitted photos using zero-based indices. It does not save the draft or the report. For a test send the existing `id`, `revision` and 1–4 `trials`, each with `dataUrl`, `view` and `expected` (`for` or `against`). Only explicit confirmation of a projected mask with the matching source hash and gap count records a reviewed projection. Supply the current revision for an edit or removal. If another client changed the pattern, reload before retrying. Only explicit edits teach a pattern. The photo encoder is independent of the optional English text model below.

## Offline text model

```sh
bluedraft-companion brain install-model
# Or use already-downloaded files without network access
bluedraft-companion brain install-model --from /path/to/potion-base-8M
```

Installation explicitly fetches two files from the pinned [Model2Vec potion-base-8M](https://huggingface.co/minishlab/potion-base-8M/tree/bf8b056651a2c21b8d2565580b8569da283cab23) revision, or reads the supplied directory. It verifies SHA-256 before installing under `~/.bluedraft/models/potion-base-8M`. Set `BLUEDRAFT_BRAIN_MODEL` to another directory or `off`. Missing or invalid weights leave literal search, FTS5, graph search and proportion comparisons available. Check `brain status` for model identity and warnings. Restart long-running clients after installing.

This is English text recognition on local project metadata, component labels and authored knowledge. It does not encode photographs. Querying performs no downloads or remote model calls. The Node implementation normalizes words, greedily tokenizes WordPieces and averages normalized phrase representations locally. The cache key includes model revision, encoder version and content hash. Queries are never inserted into the vector table. Identical vocabulary entries are scored once within the permitted snapshot. The process uses exact Float32 dot products with no extra service or native extension. Scope, catalog and page revisions invalidate the relevant snapshots. The headless catalog refreshes after 1.5 seconds or a classification change.

## Storage, concurrent writers and recovery

Use Node 24 or newer. The first open imports existing dossiers from `BLUEDRAFT_BRAIN_DIR` (default `~/.bluedraft/brain`) without changing the original Markdown or the old `.index.sqlite`. **Preserve brain.sqlite.** Deleting it would discard revision history. Stop older writers before switching the CLI, MCP or workbench to the new version. Back up the directory with clients stopped, including any remaining WAL files. Keep the Companion state directory described in [WORKSPACE.md](WORKSPACE.md) in backups too.

Writes serialize in SQLite WAL. Supply the last read revision as `expectedRevision` over HTTP or `expected_revision` via MCP for optimistic editing. Zero means create only. HTTP deletion accepts `?id=...&revision=...`. On conflict, read and merge before resubmitting. Writers without a revision keep the prior replacement behavior for truth text. History retains prior text and individual timeline additions.

Markdown exports follow the SQL commit via a durable queue and same-directory atomic rename. A process interruption leaves replayable work. A power failure can leave a mirror missing or behind the database. A changed, missing or linked file is never silently accepted as a deletion. Resolve conflicts while other editors are stopped.

1. Check `brain status` and `brain history <id>`. Before retrying a failed export check whether its event already committed.
2. Use `brain export-page <id>` to print the database version. Save a separate copy of the edited file before merging. For a missing mirror, restore the exported content at its original path.
3. Preserve the complete existing timeline and reconcile the text in the Markdown file. Use `brain import-page <id>` to adopt it. If a queued export conflicted, first restore its database version, reopen the Brain to acknowledge the pending export, then apply and import the merged text.
4. Check `brain status` again. An external editor does not share SQLite's writer lock. Avoid simultaneous direct file edits during export.

New project-derived patterns retain their source links and scope. Nothing in discovery grants sharing permissions, approves an asset or changes an evidence record.
