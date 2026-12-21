# Teach the Brain about parts

Start a local study in a new directory. Use a disposable project while learning the controls.

```sh
bluedraft-companion setup-depth --parts
bluedraft-companion brain parts lab --scope atelier --project study --out ./part-studies
```

The first command builds a separate Parts worker from source on Apple silicon with the Swift command line tools and a locally cached Depth Anything V2 Small snapshot. It leaves the ordinary depth worker in place. An up-to-date general worker that advertises BDPZ also works. An explicit BLUEDRAFT_PARTS_HELPER or BLUEDRAFT_DEPTH_HELPER path takes precedence. The setup command does not fetch weights. The optional CPU descriptor collection uses different features and has lower part accuracy. Try it with `--encoder cpu`. Set `BLUEDRAFT_DEPTH=off` for a strictly local CPU comparison without depth weights. Use the normal BlueDraft CLI for photo builds.

## Teach and check

1. Open the private loopback link printed in your terminal. It grants access to this project. Keep it private. The session is available only on this computer. End it in the page, press Ctrl+C or let it expire after 30 minutes of inactivity.
2. Open an upright RGB JPEG or opaque PNG, 32 to 4096 pixels per side and at most 16 MiB. The single-photo outline uses current-image contrast in patch features. The project option uses available local history. A click on the source lets you try an interior point on a copy. The previous study stays on disk.
3. Open **Library** and choose **Use labels in Mark** on an example, or start with your own labels. This sends public terms to the editor on this device. It never searches using a private name. Picking a term or opening an exercise teaches nothing. In **Mark**, select background and paint at least six cells. Create a part name and mark at least two cells for that part. Include a few examples near each side of important boundaries. Leave uncertain, cropped or hidden areas unmarked. Reuse the same name for the same role across examples. Multiple disjoint regions may share a name.
4. **Review lesson** compares just your marks to the previous prediction when one exists. Check the affected labels before saving. Only your marked cells train the Brain. An unmarked guess never counts as approval. Reopening the exact photo with Project lessons restores saved marks from this editor. A review replaces the full set for this photo, including any deletions. The same photo never gets a first-attempt score against itself. Download marks before switching projects or after a stale edit. To recover them, reopen the exact photo with the same encoder and project, load the .bdparts file and review again. Imported masks and lessons saved before the mark editor stored a grid cannot be restored automatically.
5. Repeat on a different photo of a different example. Two related examples can begin to influence a new build. One example supports an annotation preview only. Examples that do not resemble one another may stay separate. The **Learning** view distinguishes disputed and frequently missed parts. An assisted or one-example score does not guide future suggestions.
6. Open another photo you have never used. Try **Project** before making any marks. Orbit the GLB and inspect what was actually assigned to the mesh. Compare with a separate single-photo study and check openings, unsupported backs and false links to the background. The **Library** tab has offline, editable construction examples from BlueDraft Brain. Matching names are a reason to inspect a layout. Nothing is applied automatically.

### Previewing a change on a different photo

Open an unassisted study of a photo that has never been a lesson. Mark it and choose **Review lesson → Keep as test**. This reserves one photo across all tabs of this local session and cancels outstanding confirmations. Its test marks remain in memory until release or shutdown. Reloading the private link restores the test. The output folder still contains the ordinary study including a reduced photo. Keep the private link to yourself.

On a different photo, review a proposed lesson. Use **Photo**, **Now** and **Proposed** to inspect the effect on the reserved example. Select a marked part under the image to see its full predicted extent in green. The unmarked count includes every green cell outside the reviewed marks. Dots and squares continue to score all labels. Compare the outline and check the listed gains and losses per role. The counts score exact matches at marked cells, including background. An abstention earns no credit. Areas outside those marks can still be wrong. The preview runs the project classifier. It does not rebuild a mesh, apply a focus point or predict the effects of Cross-check. A single lesson may be insufficient to make any prediction.

Choose **Back** to cancel. Saving after a loss requires **Save despite loss**. Rerun a full build and inspect the mesh after a change. Use the test button to release it before teaching that photo. A test you have used to choose improvements is now a development case. Set aside another object for a fresh comparison.

### Choosing the subject

**Cross-check** is an optional experiment with the local patch encoder. Use `build --guarded` to try it in a script. It compares the project outline to an independent clustering of the same photo. Both estimates share image features. A large disagreement can withhold construction advice. An unfamiliar subject, insufficient examples or a missed user point can trigger a photo-only build with no part labels. See `comparison.method` and `comparison.reason`. This check can still select the wrong subject. Choose an interior point on a cluttered scene. Check `pointApplied`, and Clear point to return to an unassisted attempt. A request to select a subject, an outdated study or a related training photo cannot be overridden by this check. The check cannot be combined with paired depth profiles.

Each session holds up to four recent studies open for editing. Browser tabs in the same session share that limit and project. Each study can have four pending confirmations. Other tabs can invalidate an open edit. End session closes all tabs on that link after a running operation finishes. The standalone files remain on disk.

The visible surface groups are inferred selections. They preserve the previous triangle positions and materials within each resulting model. A learned foreground outline may change the reconstruction itself. A group is neither an independently recoverable physical part nor an animation rig. Small or occluded features, very similar neighbouring objects and unseen categories can get the wrong name. Check the entire model before relying on it.

## Script a repeatable run

Set an optional absolute `--brain` directory to isolate a study. Keep the same scope, project, edition, branch and encoder. The default edition is `default`, the branch is `main`. Use new output folders for each run.

```sh
parts() {
  bluedraft-companion brain parts "$@" --scope atelier --project study
}
parts annotate --front first.jpg --out first-marks
# Open first-marks/index.html, mark cells and save the .bdparts file.
parts correct --front first.jpg --labels first.bdparts --source first
parts annotate --front second.jpg --out second-marks
# Make a second set of marks before proceeding.
parts correct --front second.jpg --labels second.bdparts --source second
parts prepare
parts build --front never-used.jpg --out third --inspect
parts status
parts history
```

Pass `--point x,y` in original image pixels to focus a mixed collection. An interior point restricts a proposed cut and its labels to the connected region at that pixel. Occlusions can split a real subject. Existing protected outlines take precedence. Look at `pointApplied` to see whether it influenced selection. Use `build --isolate` for a separate comparison with no part or structure votes. It requires the patch-capable Metal helper. A custom external shape helper takes priority over the owner workflow. Disable it to use studies. If a lesson is stale, reopen the photograph. Do not transplant an old label file to a different photo or revision.

For aligned external annotations, use `teach --front A.jpg --mask A.png --roles roles.json --source ID`. Roles are a JSON array such as `["background","seat","back","rail"]`. Mark an 8-bit grayscale PNG of the same width and height, with 0 for background, the part's index for marked pixels and 255 for unknown. Each cell samples its centre. Use lower-case names beginning with a letter, then letters, digits, hyphens or underscores. Up to 31 active roles per lesson, 63 per prediction group, 256 labelled photos per project and encoder. A one-cell mark is excluded. The `review` operation also requires the predicted revision, and records corrections before adding the new example.

For experimental paired depth profiles, explicitly add matching, upright, similarly sized front and perpendicular side photos with quiet borders via `pair --front A.jpg --side B.jpg --source ID`. Use a single ID per source. `build --profiles` uses at least 12 compatible pairs and needs a BlueDraft engine with shape-prior support. On engines without compact BDP1 it generates a local BDV1 field, at the cost of an extra engine call. The receipt names the format. Depth-worker-specific structure evidence stays under the solver that measured it. Look at the profile receipt to see when a profile was actually used. An existing opening, a split section or a review veto takes precedence. Preserve the original as a control. There is no guarantee of improved hidden depth.

## Privacy and removal

The lab stores reduced photos and model exports in the study directory. A supported inspected build gives you `review.html`, `mark.html`, the public `library.html`, the original `object.glb`, inferred `regions.glb`, a label map and a JSON receipt. Local studies contain sensitive information. They can be opened offline and remain after ending the session. They are separate from the SQLite project store, which contains image fingerprints, compressed feature directions, label counts, reviews and fitted coefficients.

Keep any custom source ID you chose. Updating its exact photo in Mark retains that ID. Its original text cannot be reconstructed from the private digest. Use `forget --source ID` to withdraw a lesson across local encoder versions, or `forget --all` for all component records in this project. Add `--include-structure` to also remove the structure entries linked by exact pixel fingerprints for this source, or all structure entries with `--all`. A source must still exist for linked withdrawal. Read the retained count in the result. Other projects, owner downloads, backups and study folders are unaffected. Treat duplicate detection as a guard against common mistakes. Large crops and substantial edits can escape detection.

Run `node --test tests/component-parts.test.mjs` to check the labels, private lab, profiles and CLI. Normal server captures do not open this lab or write lessons.

