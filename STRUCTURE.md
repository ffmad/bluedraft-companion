# First photo with local shape memory

Experimental local command in the Companion checkout. The normal capture UI and all public APIs keep their previous behavior. Use a matching `@bluedraft/brain` checkout with `DesignBrain.structures`. The current BlueDraft Rust CLI advertises BDP1 under `bluedraft spatial photo --help`. Set `BLUEDRAFT_BIN` to that binary before learning. Older installations can use the BDV1 fallback with fewer construction options.

## Try a private experiment

Use different, upright objects photographed front-on, with the camera turned a quarter turn for each historical side view. Keep the same image dimensions, magnification and cropping distance. Avoid mirrored pairs or two crops of one source. The owner confirms these conditions. The tool checks alignment plausibility, never camera calibration or object identity. Keep testing photos outside the training set.

```sh
run=$(mktemp -d)
tool=./bin/bluedraft-companion.mjs
# Supply a different pair for each example. Each output directory must be new.
for i in 1 2 3; do
  node "$tool" brain structure learn --brain "$run/memory" --scope local --project trial \
    --front "history/$i-front.png" --side "history/$i-right.png" --out "$run/pair-$i"
done
node "$tool" brain structure review --brain "$run/memory" --scope local --project trial \
  --front review/front.png --side review/right.png --side-view right --out "$run/review"
node "$tool" brain structure build --brain "$run/memory" --scope local --project trial \
  --front new/front.png --out "$run/first"
node "$tool" brain structure status --brain "$run/memory" --scope local --project trial
```

The optional `--edition` and `--branch` default to `default` and `main`. Use the same values throughout. To erase just the example and outcome records for this project/branch/edition, run `node "$tool" brain structure forget --brain "$run/memory" --scope local --project trial`. Export folders are left intact.

## What runs

1. Learn reconstructs the original input with the ordinary solver. The other photograph teaches an observed side-to-front width relationship. Each pair gets at most one vote. The API discards obvious duplicate views and can abstain.
2. Review compares the unmodified export with an isolated geometry attempt and a separate foreground attempt, each made before the side image is used. It tests the resulting GLBs against bands of the measured side outline. For the opposite camera direction use `--side-view left` (right is the default). A negative result may suppress a similar operation on a different input. No review runs during a first build.
3. Build takes just one primary photo. It overlaps the local outline analysis with depth inference. The projection proposals can recover a fragmented foreground or open a supported gap. Historical evidence can alter thickness or suggest a clipped profile, round profile, separated rows, or locally supported widths. There is one solver export. This opt-in route can still change the foreground with an empty database. Use ordinary capture to obtain the original unassisted baseline.
4. Inspect `object.glb`, `photo.json`, `scene.json` and the returned `structure` field. `applied` concerns the geometric prior. `cut` reports a foreground replacement independently. `withheld` explains a suppressed move. Provenance is inferred. The receipt omits fingerprints and example identifiers. Review from another angle before relying on the result.

The optional in-process hook belongs to trusted owner tools. Invoke `structureSession(brain, project)` once and pass `session.hook()` as the top-level `structure` argument of `runCapture`. Never deserialize this hook from options. Explicit focus, thickness, a real side reference or an operator-selected shape worker takes priority. The command accepts ordinary upright RGB images. Alpha, multi-page, oriented and very large sources may be bypassed. Extra mask recovery operates on inputs up to 512 pixels on the long side. Local depth and the installed decoder have their usual requirements. No cloud judge, hosted reconstruction or auto-promotion to shared knowledge is part of this path.

## Limits and checks

The useful scope is an initial shape draft. Relative depth can be wrong, and the image may contain no evidence for text, hidden openings or limbs. The experimental command adds computation relative to normal single-photo capture. Prefer another measured view where detail matters.

Set `BLUEDRAFT_BIN` and run `node --test tests/structure.test.mjs tests/shape-local.test.mjs` for the integration and override tests. Run the companion capture tests and Brain's own structure tests for a fuller check.

