# Environments

Use **Environments** in the sidebar to start a site. Inside a project, open its **Environments** tab to keep drafts with that project. Open a registered environment, choose a starter or use **Import environment** with a `.bdenv.json` recipe. The [local gallery](http://127.0.0.1:4177/?section=environments) works on the default Companion port.

## A short first build

1. Open **High country**. Pick **Trail** to look along the route. Press **F** to see the whole site.
2. In **Brush**, choose Raise and drag beside the road. The road keeps its grade. Undo with ⌘Z or Ctrl+Z. For a steeper road, use **Paths** and move an existing knot or change its elevation.
3. In **Place**, choose a local model and click the ground. Check scale and ground contact. Use **Level footprint** to grade a platform or use **Build** to add your own pad, rail, lamp line or covered gallery.
4. Open **Light**. In **Sky**, change the time, snow and wind. Use **Looks** to name and recall lighting setups. **Lights** adds a source to the world or attaches one to a placed model.
5. In **Views**, save a viewpoint. The pose option also records the active route position, wheel spin, sampled animations and headlights. A blocked pose is rejected before the door or model moves.
6. Press **H** to hide controls and **P** for a full-size still. Use **Export** to keep a recipe, GLB or Jolteon set.

## Explore

| Action | Control |
| --- | --- |
| Orbit, pan, dolly | Drag, secondary drag and scroll or use touch gestures |
| Site overview, top view, return to Orbit | F, T, O |
| Recall a view | The camera strip or the number keys |
| Show or hide the map | M or the compass button |
| Pause or resume travel | Space or the transport button |
| Operate the first linked opening | G or the door button |
| Walk | Drag to look, then use WASD, the arrow keys or the touch pad |
| Keep a copy | ⌘S or Ctrl+S saves locally. Export the recipe for a portable copy. |
| Close a panel or leave a tool | Escape |

Tap the map's north bar to enlarge it. In Orbit a map pick focuses on a point. In Walk it searches locally for clear footing. In Drive it seeks along the current route, including a connected straight covered extension. The same clearance checks apply when scrubbing.

### Local review links

Use **Views → Copy local view link** to open a stored camera. Update the view first if you moved it. During a drive, **Export → Copy local route link** pauses travel and remembers the selected camera, seat, distance, speed and clock setting. The receiving editor starts paused and uses the saved view’s model poses, so save a changed opening position before creating a link. Keyboard arrows nudge the distance slider 5 cm at a time. Hold Shift for 1 m.

Links stay local. A named camera in a registered site opens from that library. A link to a draft requires its original browser profile. The part after `#` can select a named camera and look, for example `#camera=Trail&look=Morning`. It can also restore a route station in metres, as in `#camera=Trail&seat=cab&at=35&speed=8&sync=1`. The distance indicator starts at the first safe centre of the model, a few metres after station zero. A named look is previewed without changing the original file. Subsequent edits use the visible look. Unrecognised camera and lighting names are ignored.

## Data and movement

- **Terrain** uses metres, Y up, north along negative Z, and the origin at the centre of a square. The Rust worker compiles the height field with the same kernel as `bluedraft environment`. Height imports accept a luminance image or JSON with `width`, `depth` and `heights` ordered from the north-west corner, row by row. For a measured base use a numeric grid with zero relief and erosion.
- **Nature** sets upper limits for seeded cover. Cuts, steeper slopes, route margins and exclusion paint can reduce the count. The detailed vegetation is visual dressing.
- **Build** can leave existing ground, level it or form a covered passage. A gallery extends from its entrance toward local −Z. Keep its central axis aligned with the end of a route for automatic continuation. An entrance can have its own animated project model. Set its opening dimensions and check the sampled motion against the clear width.
- **Place** links a model to a path. The first linked model in document order is the controllable one. Its local forward axis is +Z. Check both axle contact distances, track width, wheel diameter and onboard eye position in local metres. Set the local wheel nodes and lamp coordinates in the recipe as needed. The window option cuts a bounded view into a solid shell. The cut is active only for the onboard camera.
- **Check route** sweeps the oriented footprint through the graded route and extension. It reports the closest gaps and first obstruction. Sampling targets 12.5 cm intervals, with at most 8,192 intervals. It checks placed bounds, fittings, openings, the passage and the ground. The report is a staging aid. Mesh-level clearances, steering dynamics and individual trees or stones are outside the test.
- **Weather** runs on a single clock shared by clouds, mist, wind, surface reflections and precipitation. Low mist requires effects. Freeze weather to stop motion. In Drive, the clock button locks weather to distance at the selected speed. Lightning is held for composition unless interval playback is enabled. Reduced motion disables interval flashes and camera flights.
- **Looks** store sky, light direction, exposure, snow, wetness and weather. Applying a look preserves the water level, distant geometry, placed lights and camera. The optional per-object weather exposure controls deposits and surface moisture.

## Saving and portability

Opening a library project keeps the original files intact. Edits create an IndexedDB draft in the current browser profile. A local link works only in that profile. Clearing site storage removes drafts. Use **Export → Editable recipe** to keep a file. The recipe names its local model dependencies, so another machine must have those projects available to continue editing. Pin model revisions in **Place** to see when the local file changes.

For a file-backed environment, keep `environment.bdenv.json` at the root of a registered local project. Add the `environment` tag to its `bluedraft.meta.json`. An optional `renders/hero.png` provides a card image. Use the **Environments** tab to open the site and the model inspector to inspect its raw terrain GLB. This workflow does not publish a draft.

| Export | Contents |
| --- | --- |
| Editable recipe | The editable version 1 site, with local project references |
| Scene GLB | Current rigid pose, geometry, embedded material textures, camera and lights in Y-up metres |
| Jolteon set | The GLB plus a Radiance sky, recipe, placement manifest, light rig, camera script, material notice and instructions |
| Split Jolteon set | Separate location and travelling model layers, with scripts for each view |
| Still | Clean 1920 × 1080 or 3840 × 2160 PNG without editor controls |

Still and set filenames include the active named look. Driving takes also include the seat and the station in metres, so a cab take at 140.05 m ends in `cab-140p05m`.

For the exterior model, export in Orbit or Follow. An Onboard export with a window cuts the viewing aperture into the exported copy. The original GLB is untouched. The static exporter supports rigid models. It samples the current pose and omits animation timelines. Terrain UV density is higher near the active camera. Wetness and snow are baked on compatible opaque surfaces with matching UV maps. Overlapping texels keep the original finish. Other materials get an approximate wet finish. The optional cab lining carries diffuse sky bounce in the emissive channel on the exported copy. Animated clouds, glass droplets, local mist, water ripples, bloom and plant motion belong to the live renderer. Jolteon's sky, optics and fog will differ.

Unzip a set. Try `jolteon eval preview.jolt --backend gpu --out preview.png` for a 720p framing check. For the 1080p path trace, run `jolteon eval view.jolt --backend gpu --out frame.png` from its directory. The first glTF camera is the exported view. `placement.json` contains the camera, weather seconds, route samples, object transforms and active light coordinates. To replace or animate a model in another application, find the glTF node with `extras.blueDraftPlacementId` matching the object's `id` in the manifest. The script maps positions from (X, Y, Z) to (X, −Z, Y) for Jolteon's Z-up world. For lighting fits, match `lights[].id` to `extras.blueDraftLightId` and Jolteon’s `passes[].id`. A split export can reorder passes. Switching a light off leaves its slot open so the remaining IDs stay stable. Adding or removing fixtures can change the slots. Standard glTF lights keep their candela values. Optional Jolteon extras specify physical emitter radius and renderer power.

## Export from a terminal

Use a registered environment ID from the local Companion library. Give each take a new output directory. Camera and look names refer to the saved recipe.

```sh
bluedraft-companion environment export "$project" --out ./location --camera "$camera" --look "$look" --split --require-clear
bluedraft-companion environment export "$project" --out ./onboard --seat cab --at 136 --speed 12 --sync --require-clear
```

The command opens the loopback server in a temporary Chrome profile. It saves a clean 1920 × 1080 `reference.png`, the unpacked set and a `delivery.json` with the local link, file hashes and timings. Use `--port` to select another running Companion server. This uses the registered recipe in a clean session. Changes in another browser's private draft are excluded. Save any changes you need to the source recipe first.

Skip `--require-clear` for sites without a drive. When present it requires a clear route through the current model poses. `--at` is the station in metres along the route. The seat options are `chase`, `side` and `cab`. Weather pauses at zero by default. With `--sync` the elapsed weather time follows the station and speed.

`--split` requires a route model. Open `site.glb` as the location, including stationary models, and add `actors.glb` at the same origin for the travelling models and their lights. `preview.jolt` and `view.jolt` include both. `empty-preview.jolt` and `empty.jolt` show the location alone. In `placement.json`, the layers and per-object file names identify each part. Use `sourceOffset` and `pivots` to restore the local animated source under the exported placement. The GLBs are static takes.

### Verify a model across renderers

Split sets include `actors-mask.png`, an isolated 1920 × 1080 coverage mask rendered from the live camera before GLB encoding. Run `jolteon batch-worker --backend gpu < check-actors.ndjson` from the unpacked directory for the matching `actors-jolteon.png`. The check uses a studio environment and the same saved camera. Compare the masks to test placement and projection independently of reflections and weather. They cover all route meshes, ignoring material transparency and occlusion by the location. An empty mask in both images is inconclusive. Check the full scene separately for contact, lighting and occlusion.

## Fixed-step shots

Use a fresh environment export with motion metadata (`motionVersion: 1`). Use `--split` for movable actors. Run from the local installation with a Jolteon `shot-v1` Metal worker, the Companion workspace dependencies and Chrome for atmospheric effects. Video encoding also uses FFmpeg. All outputs stay local. Choose a new output directory for each run.

A minimal `flight.json` for a two-second shot looks like this. Replace the example camera coordinates with points in your set.

```json
{
  "version": 1, "fps": 24, "frames": 48, "size": [960, 540],
  "low_noise": true, "taa": 4, "shadow_samples": 4,
  "air": true, "surface_detail": 0.7,
  "camera": {"keys": [[0, -4, 3, 10, 0, 1, 0, 42], [2, 1, 3, 8, 0, 1, -3, 42]]}
}
```

```sh
bluedraft-companion environment shot /tmp/my-set --plan flight.json --out /tmp/move-plan
bluedraft-companion environment shot /tmp/my-set --plan flight.json --frames 0,24,47 --out /tmp/move-probe --render
bluedraft-companion environment shot /tmp/my-set --plan flight.json --out /tmp/move --video
bluedraft-companion environment shot /tmp/my-set --plan weather.json --reuse /tmp/move --out /tmp/move-b --video
```

The first call validates the timeline and writes the worker instructions. Check the first, middle and last frames before rendering a full move. Sparse renders evaluate the original timestamps, including the full route sweep between frames. The default strict setting keeps renderer checks enabled. For the fourth call copy the full plan to `weather.json` and add `"weather": {"mist": 0}` at the top level.

- Time is in seconds with frame zero at time zero. The last frame samples `(frames - 1) / fps`. Key times increase strictly. Camera keys give time, eye XYZ, target XYZ and vertical FOV in degrees. Coordinates are metres with Y up and north along negative Z.
- Optional `travel` uses one route actor ID and `keys` of [time, distance in metres]. For an attached camera, replace camera keys with a `seat` of `cab`, `side` or `chase`. Optional `look` keys give time, yaw and pitch in radians. `clips` maps actor IDs to [time, normalized progress] keys for the exported rigid clips. Translation and quaternion tracks support STEP and LINEAR. The opening clearance test approximates rigid parts with bounds. Inspect close passes visually as well.
- `mask_actors` selects actor IDs for a separate matte. `light_weights` accepts exported light IDs and `sky_key`. Use `low_noise` for stable lighting with many sources. `all_light_shadows` increases the cost of shadowing. `bloom` controls glow.
- With `air` enabled, one worker renders colour and first-hit depth while Chrome finishes preceding frames. `clock_s` sets the weather origin. Override `mist`, `fog`, `precipitation` or `wind` in `weather` on a 0–1 scale. `surface_detail` is also 0–1. This pass operates on display colour and depth. The exported sky, surface wetness and reflections remain fixed.
- Keep `shot.json`, `render.json`, `raw/`, `depth/` and any `mask/` from an air-enabled render. Reuse checks the set and selected requests, then verifies frame hashes before finishing again. Changes to cameras, poses, lighting or sample settings require fresh rendering. A weather replay uses the original renderer's plates even if you have since upgraded Jolteon. Re-render to evaluate a new worker.

### Revise a shot locally

Use the same private cache folder for each revision and choose a fresh output directory. These commands reuse a location and render the most important moments first.

```sh
cache="$HOME/Library/Caches/BlueDraft/production"
bluedraft-companion environment export my-project --split --require-clear --cache "$cache" --out /tmp/set-a
bluedraft-companion environment shot /tmp/set-a --plan flight.json --scout 0,24,47 --cache "$cache" --out /tmp/review-a --video
bluedraft-companion environment shot /tmp/set-a --plan revision.json --cache "$cache" --out /tmp/review-b --video
```

- `--scout` renders those indices first, once each, and stops on a renderer rejection. The entire motion sweep still runs before any image. Encoding always follows timeline order. Use `--frames` to render just the listed probes.
- For a local camera adjustment, add an `offsets` track to the existing `camera`. Each row gives seconds, eye delta XYZ, target delta XYZ and FOV delta in degrees. Values hold outside the first and last keys, so bracket a local adjustment with zeroes. For example, `[[0.5,0,0,0,0,0,0,0],[1,0.08,0,0,0,0,0,0],[1.5,0,0,0,0,0,0,0]]` shifts the eye 8 cm to the right on the world X axis. At 24 fps only frames 13–23 change. This preserves the original floating-point samples outside the edited interval.
- `--cache` is opt-in. The export archive uses project inputs and build identity. The shot store groups entries by the local export scope or canonical set location. Strict frame checks are required. A full worker SHA-256, platform, exact asset bytes, mount, render settings, evaluated motion and mask requests determine reuse. The optional weather pass uses the source hashes, clock, scene, actual browser backend, bundled shaders and resources. Encoding depends on the ordered finished images, encoder and options. A damaged entry is discarded. A rerun can reuse verified frames left by an interrupted job.
- `--cache-mb` sets separate limits in MiB. Set archives default to 1024 across the export store, and shot entries default to 3072 per project. The shot store prunes periodically and at the end. Final outputs remain independent of the store. Keep cache folders outside set exports and shared projects.
- The offline weather pass uses an ephemeral loopback port, a private session URL and bounded frame buffers. Colour and 16-bit distance travel as binary payloads. A failed transfer stops the job. `shot.json` records reuse, timings, output hashes and atmospheric work. `render.json` records each frame's worker, strict result and hash. A hit retains the original render diagnostics. Use `wall_ms` for the current run.
- To check a fresh render, omit both `--cache` and `--reuse`. An explicit `--reuse` trusts the named archive only after validating the plan and all required file hashes. The original worker identity is recorded in the replay. Cross-process GPU repeats can differ slightly near grazing edges. Keep an independent comparison when byte identity matters.

### Faster motion review on Metal

On an exported set, add these top-level plan fields for an optional full-resolution preview. Keep the original plan for the final comparison.

```json
{
  "strict": true,
  "taa": 8,
  "low_noise": true,
  "all_light_shadows": false,
  "shadow_samples": 1,
  "paired_shadows": true,
  "near_shadow_samples": 6
}
```

Jolteon can share eligible single-ray shadow results between two adjacent subpixel samples of one frame. The first sample always traces fresh. Changes in object, surface orientation or depth invalidate reuse. Each new frame starts clean, so sparse retries are independent of playback order. This approximation can change fine shadows, especially at silhouettes. Compare the moving shot against the original light settings before approving the look. Paired shadows default to off and require a Metal realtime worker advertising `paired_shadows_v1`, full resolution, at least two TAA samples, low noise enabled and all-light shadows disabled.

For bright lamps near a surface, `near_shadow_samples` lets a paired preview spend 1 to 16 rays on an emitter that appears large from that surface. The override is optional. It requires a worker advertising `near_shadow_samples_v1`. Omit it to keep the uniform preview budget.

For partial edits Companion starts rendering missing frames while it restores and verifies cached frames. The initial directory listing only sets priority. An entry that fails its integrity check still needs a render. A scout order takes precedence over parallel restore. Check `restore_overlap` and the per-frame `hit` flags in `render.json`.

With `--video`, Companion streams finished images to FFmpeg in timeline order. The renderer mounts while the compositor starts. When the store contains a prior movie, it queues filenames until the first verified render or finishing miss. If every image hits, it checks the whole movie hash and skips encoding on a match. The MP4 becomes available only after the full sequence succeeds. `movie.tail_ms` measures the final wait, which excludes overlapping work.

### Editorial Motion QA, Action-Bound Audio, Continuity & Geometry Reuse

- **Safe repeated-geometry plate reuse**: In strict stateless rendering (`strict: true`), frames sharing identical evaluated camera, actor, rig, lighting, seed, and render parameters (e.g. intentional holds or weather-only replays with shifted `clock_s` or `weather`) reuse verified raw beauty/depth/mask plates (`raw-geo` stage + within-shot cloning) while the air/weather finisher still computes distinct weather for every `clock_s` and weather setting. Pass `--no-geometry-reuse` (or `"geometry_reuse": false` in the shot plan) to disable reuse for controlled A/B verification. `shot.json` records `geometry_reuse.executed` vs `reused_within_shot` and `reused_from_cache`.
- **Motion-aware QA**: `shot.json` (`motion_qa`) and editorial `qa.json` (`motionQa`) analyze pre-composite camera, actor, and rig pose channels independently of weather overlays. Unintended stalls (such as truncated keyframes on a longer shot) fail Visual QA and block Release export (`strict_motion: true` fails before rendering). Genuinely static scenes (zero animated channels) and explicit intentional holds (`holds: [[start_s, end_s]]` or `{ start_s, end_s, channels?, reason? }`) pass cleanly without forcing re-renders.
- **Animation-bound audio markers**: Editorial `audio.soundstage.events` support declarative `marker` / `bind` (`marker`, `offset_s`, `end_marker`, `end_offset_s`, `clamp`) and `position_track` references bound to actual shot boundaries (`shot:<id>:start|mid|end`), travel actions (`shot:<id>:travel:start|end|peak_speed|key:<k>`), rig clips (`shot:<id>:clip:<clip>:start|end|open|close|key:<k>`), cuts (`cut:<n>`), and trim-aware custom `shot.markers`. Manual absolute cues (`at`, `duration`) remain preserved verbatim. Unknown or trimmed-out markers and incompatible `audio.score` durations are rejected during preflight before rendering.
- **Cross-shot continuity**: `server/editorial-continuity.mjs` provides `planContinuousSequence` (optional `time_unit: "normalized"` expansion and `clock_s` chaining) and generic `validateEditorialContinuity` (integrated into editorial `qa.continuityQa`) checking actor travel, rig clip handoffs, camera jump cuts, weather steps, and clock progression across same-set cuts (`continuity: { time_skip: true }` or `{ match_cut: true }` exempts intentional skips/match cuts).
- **Opt-in cinematography directing & QA (`server/cinematography.mjs`)**: Shot plans may specify `camera.direct` (`mode: "follow_offset" | "track_from"`, `subject`, `offset`/`offset_keys` or `eye`/`eye_keys`, `lead_m`, `damping_s`, `ease`, `fov`/`fov_keys`) to derive smooth, obstacle-checked camera paths from evaluated actor poses. Editorial shots accept `direction` (`cutaway`, `reverse_angle`, `neutral_axis`, `subject`, `min_margin`) and `qa.verify_cinematography` / `qa.strict_cinematography` to flag unmotivated 180-degree axis crossings, repeated-view jump cuts, lost subjects, and tracking jerks while permitting motivated cutaways and genuine reverse angles.
- **Opt-in physical motion & lighting (`server/physics-motion.mjs`)**: `plan.travel.profile` compiles C1/C2 kinematic segments (`cruise`, `brake_to_stop`, `hold`, `accelerate`, `ease_to_station`) with Hermite overshoot rejection and definite zero-velocity full stops; `plan.travel.dynamics` solves damped longitudinal pitch/heave/brake-settle bounded strictly by configured suspension travel so axles stay grounded and arc-length-locked; `plan.light_keys` animates scene lights per frame; `qa.verify_physics` / `qa.strict_physics` verifies multi-axle signed wheel roll consistency modulo $2\pi$ (no skating), full stops, vector acceleration bounds, and per-wheel ground-contact gap (`<= 20 mm`) + suspension clamp saturation (`contactSummary`).
- **Opt-in movement-driven soundstage (`tools/film-qa/src/stage/`, `server/editorial-audio-markers.mjs`)**: Events accept optional `gain_track`, `lowpass_track`, `pitch_track` (on `recording`, `tone`, `slide`, `motor`, `air`), per-event `reverb_db`, explicit `loop: true` for continuous looping recordings (one-shot recordings never wrap implicitly), marker-bound `*_track_markers`, and `drive_from` (`{ actor, ... }`) binding dynamic pitch, load gain, and tone directly to evaluated actor kinematics while preserving legacy soundstage mixes bit-for-bit when omitted.
- **Opt-in broadcast audio mastering, sidechain ducking, score-fit & stems (`tools/film-qa/src/stage/mastering.mjs`)**: Editorial `audio` accepts optional `score_fit` (`"strict"` default | `"trim"` | `"loop"` equal-power crossfade | `"pad"` + cosine fades), `ducking` (FX-driven sidechain score reduction with optional highpass detector and attack/hold/release envelope), `mastering` (highpass + up to 8-band biquad EQ + two-pass ITU-R BS.1770-4 integrated LUFS normalization + 4× oversampled lookahead brickwall true-peak limiter), and `export_stems: true` (integrity-verified 24-bit `stems/fx.wav` & `stems/score.wav`). Set `qa.verify_loudness: true` (or `audio.mastering.verify_loudness: true`) to fail closed on delivered AAC BS.1770-4 LUFS and true-peak ceilings. All mastering/ducking/score-fit/stems controls are exposed live in zero-retrace `POST /api/editorial/workspaces/:id/audio`, MCP `editorial_adjust_audio`, and the Editorial Studio modal alongside the M6–M8 Film Craft QA telemetry strip.
- **Opt-in zero-retrace picture finishing, vector titles, captions & storyboard sheets (`server/editorial-finish.mjs`)**: Editorial timelines accept optional `finish` (`preset`: `none | alpine_cinema | warm_golden | cold_steel | noir | vivid`, parametric `grade`, path-confined `.cube` 3D `lut`, cinema `letterbox` mattes, `fade_in_s`/`fade_out_s`, `dip_cuts`, `sharp` vector SVG `titles` with optional marker binding, `captions` emitting `captions.srt`/`captions.vtt` + soft `mov_text` MP4 tracks or safe-area burn-in, and labeled `storyboard.png` contact sheets). Clean ungraded `picture_raw.mp4` is preserved in `manifest.json` so zero-retrace `POST /api/editorial/workspaces/:id/finish`, MCP `editorial_adjust_finish`, and the Studio **Live Picture Finish** panel always grade from raw without generational loss or 3D ray retracing, while `film-qa` exempts blackouts strictly inside declared fade/dip windows and continues failing closed elsewhere.
- **Multi-format delivery profiles & A/B revision comparison (`server/editorial-delivery.mjs`)**: `POST /api/editorial/workspaces/:id/export` and MCP `editorial_export_delivery` accept optional `profiles` (`prores_422hq`, `webm_vp9`, `social_vertical_9x16`, `social_square_1x1`, `review_720p`), `socialFit` (`blur_pad | crop`), and `includeExtras` (`storyboard.png`, `captions.vtt`, `captions.srt`), hashing and verifying every deliverable in `SHA256SUMS.txt` and `delivery.json`. `GET /api/editorial/workspaces/:id/compare`, `GET .../compare/frame.png` (`diff` 4× heatmap, `side_by_side`, `wipe`), MCP `editorial_compare_revisions`, and the Studio **Compare A/B** tab provide quantitative telemetry/loudness/QA diffs and interactive frame-level split-wipe & PSNR/MAE inspection across any two verified revisions.

## Development and QA

The worker uses the bundled `src/environment/kernel.wasm`. The default rebuild expects a sibling BlueDraft checkout. Set `BLUEDRAFT_ROOT` for another location. The only extra compilation target is `wasm32-unknown-unknown`.

```sh
pnpm build:environment
pnpm typecheck
pnpm test
pnpm build
pnpm verify:environment --air
```

The last command exercises the running loopback server in a disposable Chrome profile. It checks all four starters, local drafts, undo/redo, narrow layouts, a PNG download, recipe parsing and a rotated gallery with exterior mist. The gallery's inward-facing image must stay identical, and the outward-facing image must change. Add `--project <id> --require-clear --set` to check an actual vehicle route, cab, exit, rigid GLB, textures, HDR and set manifest. Use `--port` if your server uses a different port.

See [rendering credits](CREDITS.md) for material licences and visual references.
