# Film review

Compare local Creation Film exports, other short movies or two different edits without opening Companion or starting a service. The CLI only reads the source. It writes an offline HTML review, sampled JPEGs and machine-readable JSON to a new directory. The directory contains imagery from your film. Keep it private for private footage.

## Run

Use Node 22+ with FFmpeg and ffprobe on PATH. There are no npm dependencies. Run from this folder.

```sh
node film-qa.mjs ./exports/Wide --out ./out/wide --loop
node film-qa.mjs ./take2.mp4 --against ./take1.mp4 --times 3,6,11.5 --out ./out/takes
node film-qa.mjs ./exports/Build-replay --against ./exports/First-post \
  --align score --out ./out/edits
node film-qa.mjs ./shot.mp4 --roi 0.36,0.12,0.5,0.7 --grid 480 --fps 30 \
  --duration 32 --cuts 3,6,16,22 --holds 0:0.3,28:32 --strict --out ./out/detail
node film-qa.mjs ./take.mp4 --local --around 1.0,6.033333 --grid 288 --out ./out/changes
node film-qa.mjs --help
```

Open `out/wide/index.html` in a current browser. Select a finding, click the chart to jump to the nearest retained frame or step through samples with the arrow keys. Click a still to inspect it at full sample size. Use the comparison controls to swap between takes. The plot covers all frames. The strip is a subset, including neighbours of events when the limit permits. Add exact movie times with `--times`. Use `--count` for evenly spaced samples and `--limit` to bound disk usage. The retained images are full-frame even with an analysis ROI.

### Finding a brief change

Use `--local` to check for spatially connected colour changes in one presentation. A compact change is more convincing when the surrounding image is stable or when a strong new colour cannot be found nearby in either neighbour. Each candidate reports up to four rectangles as `[left,top,width,height]` in displayed source pixels after rotation, with the analysis ROI accounted for. Grid coverage and strength are descriptive. Intentional highlights can trigger this, and a missing part in a fast pan can escape detection.

Select a local finding for an outline and three enlarged crops. **Loupe** lets you click anywhere in A to choose your own area, and keeps it in place as you step. Add `--around time,time` to retain exact adjacent pictures at specific times. A missing neighbour stays marked as missing. For a comparison with the same aspect, use **Wipe** to drag between retained images or **Difference** for absolute RGB changes in the JPEGs. Use the JSON for numerical differences measured before encoding.

To check sensitivity on a new film, `node test/evaluate-local.mjs ./take.mp4` measures how often the local detector finds single-frame 4, 8 and 16 pixel squares at four locations on a 288-pixel grid. It changes copies of frames in memory, leaving the file untouched. It reports overlaps with existing candidates separately. The score concerns those artificial probes only.

### Checking sound against the picture clock

```sh
node film-qa.mjs ./film.mp4 --sound --out ./out/signal
node film-qa.mjs ./film.mp4 --master ./mix.wav --out ./out/sync
# Optional helper from a trusted Companion source checkout on Node 24
node --experimental-strip-types reference-score.mjs ./score.wav
node film-qa.mjs ./exports/Build-replay --master ./score.wav --master-clock score --out ./out/edit
```

`--sound` adds a clickable waveform and measurements for audio packet gaps, overlap, stereo phase, levels, and the difference between the first and last picture and sound timestamps. Dark green is peak, bright is RMS, the white guide marks the selected picture. Peaks are linear sample levels displayed with a power curve. No sound is embedded. The summary distinguishes extra decoded samples after the picture from a shift in the actual content.

`--master` enables sound analysis and tests a known soundtrack at intervals of about one second. Use a WAV, full movie or directory. Use the same sample rate and number of channels on both sides. Movie time starts at the first decoded picture. WAV time starts at its first decoded sample. The default `--master-clock movie` expects the same edit. Choose `score` for a Companion delivery against the full score. It uses the actual edit ranges, skips the recorded intro and avoids sampling across splice points. Use the matching custom mix if the music was changed. The optional helper exports the original composition from the **current checkout** with source and WAV hashes.

The checker searches ±180 ms around each expected location using normalized correlation of filtered blocks, then refines the lag in native samples. Positive lag means the film audio is late. The report requests review for offsets above 8 ms and for inconclusive windows. Silence, periodic signals, unrelated audio and a dropout can all prevent a confident estimate. A matching master establishes timing relative to that audio, leaving artistic synchronization of the action and local sound effects for manual review. Inputs are limited to the first mono or stereo stream, 8–192 kHz, 16,777,216 samples per channel and up to 15 minutes of picture. The checker uses native decoded samples in memory and expects reliable presentation timestamps.

## What is measured

* FFprobe reads presentation timestamps and stream details. FFmpeg decodes in presentation order, with no frame replication. The first displayed frame is time zero. JPEGs are selected by decoded frame number. A 0-based frame index always refers to the decoded movie, including any replay.
* A directory means a Companion v1 delivery. Checks cover the MP4 digest, dimensions, edit length, frame count, rate, codec, audio summary, cover PNG digest and size, strict build and model/revision links, plus the optional embedded model digest. Pass a file path to measure any supported local movie without claiming those checks. This is a consistency check on trusted local inputs, not proof of provenance.
* A/B alignment defaults to nearest presentation time within 0.55 reference frame, with no extension of shorter footage. `--align score` explicitly uses Companion's 32 s edit, 11 highlight ranges and frame-rounded replay intro. Frames outside the intersection have no match. This mapping mirrors `src/creation/edit.ts` and requires review if the edit changes. A different model or finish can deliberately produce large A/B changes.
* Difference is mean absolute RGB channel change normalized to 0–1 on the measurement grid. Luminance uses display-space byte values. Regional means, edges, reversals and holds are heuristics. No AI judge is involved. The tool inspects the first video stream and first audio stream. Audio peak and RMS are sample statistics in dBFS, not LUFS or true peak.
* Declared cuts use movie seconds, including a replay if present. Holds are half-open time ranges. Unexplained large changes are cut candidates. An encoder keyframe by itself is not proof of a cut. A one-frame change that snaps back, rapid reversals, possible frozen poses, nearly black or white frames, audio silence and loop jumps deserve visual review. The loop check compares the join with nearby motion.
* Same-grid comparisons measure all matched frames. Different grids get paired stills only. No geometric registration or lens matching is applied. HDR colour grading, high-frequency detail, the intent behind a sound cue and editorial choices still need human inspection. Increasing the analysis grid or narrowing the ROI helps with small subjects.
* This is intended for trusted local short exports (up to 36,000 decoded pictures). FFmpeg and ffprobe must support the input codec and the astats audio filter. Long or unusual media can hit the process time or metadata limits. No media bytes are uploaded. No existing folder is replaced.

The command prints a JSON summary. `report.json` is `bluedraft.film-qa.v1` with file digests, settings, delivery checks, timestamps, scores, motion metrics, matched indices and a list of sampled stills. Data uses the same timestamps in repeated runs. Byte-identical image encodes across different FFmpeg versions are not guaranteed.

| Exit | Meaning |
| --- | --- |
| 0 | Measurement finished. Inspect the state, findings and film before sign-off |
| 1 | Invalid arguments, unsupported input, decode failure or IO error |
| 2 | Technical mismatch, or visual review requested in strict mode |

Use `node --test test/*.test.mjs` for the unit and real-codec regression tests. The tests use short locally generated FFV1 fixtures, inspect a known flash at the exact frame, insert a timestamp gap, and compare repeat reports.

AGPL-3.0-only under Companion's license.

## Soundstage

Build an editable stereo effects stem independently of the original score. No music, generated samples or video frames from a project are bundled here. Use Node 22.18+ or Node 24. The example and procedural voices run without Three.js or FFmpeg.

```sh
node soundstage.mjs examples/traverse.json --out out/traverse
# Optional adapter, inside a trusted Companion checkout with dependencies.
mkdir -p out
node --experimental-strip-types companion-cues.mjs service.glb --describe
node --experimental-strip-types companion-cues.mjs service.glb --out out/service.json
node soundstage.mjs out/service.json --out out/foley
```

Open `stage.wav` (48 kHz stereo, 24-bit) and inspect `stage.json` for the source SHA-256, first direct arrivals for both ears, active ranges, shadow fractions, early echoes, loudest sample and uniform gain trim. Each render creates a new output directory. A late cue can fall outside the film. Check `inaudible_late_events`. The final 20 ms taper to silence. A −1.2 dBFS sample ceiling only cuts gain when needed. Measure the final combined track again after compression. This ceiling does not guarantee a particular loudness or intersample peak.

The optional adapter uses Companion’s existing directed café score, geometry and animation tracks in memory, without loading textures or starting a renderer. It reads a self-contained trusted glTF 2.0 binary in metres, the standard 32 s score, the default camera at 30 Hz and a 16:9 frame (`--aspect 0.5625` for portrait). It ignores manual takes, alternate cameras, edits and room changes. The service, support and upholstery accents use part growth times. They are authored musical cues. Slides follow the changing lower centre of the seat bounds sampled from the actual rig, including any return at the end. Air and room response approximate the set. Review `source.triggers` and adjust or delete any undesired event before rendering. For other assets use the following general format.

### Editable scene contract

- `schema` is `bluedraft.soundstage.v1`, `duration` is 0.02–120 seconds, optional `seed` is a 32-bit unsigned integer. `reference_m` defaults to 0.75 m. The level law is 1 / sqrt(1 + (distance / reference_m)²). Optional `title`, `notes` and `source` carry provenance.
- Coordinates are metres, Y up. `listener.position` is [x,y,z]. `listener.right` defaults to [1,0,0]. Either can use a list of [seconds,x,y,z] in absolute score time, ascending. The path interpolates linearly, holds at each end and normalizes the right vector. Add keys for large turns. Position changes are limited to 80 m/s. Split discrete cuts into separate tracks.
- Optional `room` uses `min` and `max` corners and six amplitude reflection coefficients in `walls` ordered −X,+X,−Y,+Y,−Z,+Z. All paths must be within the room. `tail_db` defaults to −21 dB. `decay_s` defaults to 0.64 s. `obstacles` is an optional list of up to 32 axis-aligned screens with two corners and optional `loss_db` and `cutoff_hz` (9 dB, 900 Hz by default).
- Each entry in `events` has a unique `id`, `at` in score seconds, `duration`, a position or motion track in `position` and a `voice`. Optional `gain_db`, `pitch_hz` and `brightness` control level, base frequency and timbre. Up to 512 entries and 600 s of summed duration. Unknown fields fail validation.
- Choose `ceramic`, `metal`, `glass`, `polymer`, `wood`, `slide`, `motor`, `air`, `pour`, `pulse` or `tone`. Material voices use seeded modal synthesis. The last two are useful for calibration. For a local mono 48 kHz WAV, use `"voice":"recording","recording":"samples/click.wav"`. Requires FFmpeg and ffprobe. Up to 64 files below the scene's folder. Names use letters, digits, dash and underscore. Clips start at the first sample, keep their recorded amplitude before distance/gain and must cover the requested duration. No automatic resampling or stretching.

The renderer estimates source-to-listener travel at 343 m/s by solving for the listener at arrival. Per-ear delay, equal-power lateral gain, head shadow, occlusion and moving pitch are evaluated in 2 ms blocks. Six first-order image sources feed a damped diffuse tail. This is an art-direction model with stereo localization. It cannot infer room absorption from a picture, simulate a measured HRTF, resolve diffraction or prevent aliasing at extreme velocities and high input frequencies.


### Screen the mix

```sh
node audition.mjs film.mp4 --scene out/service.json --title "Service" --out out/listen
node audition.mjs delivery/ --scene out/service.json --score-clock --copy-picture --wav --out out/full
```

This is a listening copy. Keep `index.html`, `mix.mp4` and `mix.json` together. Open the HTML directly in a modern browser. Use the cue list, space bar and 1/2/3 for original bed, combined mix and effects. The original bed is the film’s existing soundtrack at the same gain used in the mix. One video and one Web Audio clock keep both stems running through switches. The page embeds 16-bit monitoring copies, uses browser deflate decompression and attempts to align the output timestamp to the presented video frame. Clock support, buffering and speaker latency vary. The map shows horizontal positions and the active source’s straight-line travel estimate. Cue buttons start just ahead of the event. A cue already underway when an excerpt starts is labeled accordingly.

The movie is a separate H.264/AAC file. Default video preview has a 960 px long edge. Use `--copy-picture` to remux an H.264 track directly, `--wav` to retain the stereo PCM24 mix, `--score-db=-4` and `--effects-db=3` to adjust the two default gains. The same safety trim is applied to all tracks if required. Original input is never overwritten. The monitor and mix include the supplied media. Share them only if you can share its content.

Use zero-based clips up to two minutes with continuous 48 kHz mono/stereo audio or no sound. The default scene clock matches the entire video. With `--score-clock`, supply a validated Companion folder and a 32-second scene. Effects follow the full or highlights edit at 30 fps, with Companion’s 42 ms crossfades and silence under any build intro. Existing music and intro chimes stay on the picture clock. The adapter checks aspect and, with a delivery manifest, model SHA-256. When using a standalone MP4, confirm manually that it came from the selected assembly and director revision. The report checks each output presentation timestamp, audio continuity, sampled peak and waveform agreement against the in-memory mix. Unmatched or silent windows are inconclusive. For final sign-off, check true peak and listen through every cut.


## Offline WebGPU capture

This optional driver runs in a trusted Companion source checkout with its installed dependencies, Node 24, Chrome with WebGPU, and FFmpeg/ffprobe for clips. Set `CHROME_EXE` if necessary. It calls the existing isolated Chrome launcher in `server/verify-studio.mjs`. No Companion server, browser account, remote shader or project script is required. Rendering uses a new browser profile and a local blank canvas. Use a self-contained GLB up to 256 MiB. Keep all paths in a local workspace you trust.

```sh
# Same export camera and three-sample shutter as Companion.
node capture.mjs assembly.glb --frames 239,724 --native --out out/control

# Default nine temporal samples. Add sub-pixel sampling and a measured lens.
node capture.mjs assembly.glb --frames 239,724 --size 3840x2160 --samples 17 \
  --jitter 0.6 --iris-mm 3.2 --look look.bdlook.json --out out/hero

# Stream a 2 s silent cut, without writing intermediate PNGs.
node capture.mjs assembly.glb --frames 701-760 --graphics minimal --clip --out out/cut
```

Frames are zero-based on the full score at the selected FPS. The default is 1920×1080 at 30 fps. Lists and inclusive ranges must be ascending. `--clip` requires consecutive frames, uses H.264 CRF 16, limited range BT.709 matrix and sRGB transfer, and checks the result’s timestamps. Use PNGs for lossless work. The capture contains the current Companion director, rig, look and lighting. Add optional `--presentation paper` or `--presentation technical`, `--graphics clean|minimal|story` (clean by default) and `--look` for a version 1 project override. This tool does not reproduce custom recorded controls, recorded-build intros, highlights, interface controls or music. Use the score or listening pass separately for sound.

### Exposure and limits

- Use an odd sample count from 1 to 65. Uniform temporal midpoints use `--shutter` in degrees (172.8 by default). At three samples this matches the original ±0.16-frame offsets, with the middle sample last. The last render supplies true centre depth for lens and contact work. Samples near explicit cuts and boundaries hold time. Very rapid continuous moves are not marked cuts.
- `--jitter` from 0 to 1 spreads rays across a pixel. `--iris-mm` is entrance pupil **diameter** in millimetres. At zero the existing depth effect is used. A positive value replaces the post blur with opposing ray origins and convergence on the director’s focus plane. It requires at least nine samples. This is a thin-lens approximation on rasterized geometry. Occlusion shading is still derived from the central frame. Fine specular detail may need more samples. Start at 1–3 mm for close product views. Compare 9, 17 and 33 rays at identical exposure before deciding.
- The default path imports the Companion source with esbuild in memory. The adapter accepts only a reviewed SHA-256 of `src/creation/lens.ts`. It substitutes a varying exposure weight, camera offsets and linear float accumulation in that private build. The source files, application build and browser session remain untouched. `--native` imports the original implementation without substitution. When the source changes, inspect the lens code and compare against native output before reviewing the pin. Do not weaken the source check.
- Above three samples, two non-blended 32-bit float buffers retain unweighted linear HDR sums before grading to avoid half-float darkening. They cost about 506 MiB at 3840×2160 in addition to the renderer’s own buffers. Time and memory are GPU dependent. The result is an SDR still or clip. No path tracing or HDR video format is implied.
- `capture.json` records source and bundle hashes, browser version, active backend, available adapter information, camera and sample span per frame, hashes of the PNGs before encoding, timings and optional movie metadata. Duration includes loading, warm-up, rendering, encoding and review probe. Measure process wall time separately for launcher overhead. Initial latency includes compilation. Never use the submission time alone as a frame budget.

For a renderer change, compare native and three-sample outputs at the same resolution, inspect cut frames, then compare the desired sample count to a denser exposure of the same width. Use identical shutter, aperture, graphics and project look. A denser run estimates convergence only. Inspect the original visual goal separately.


### Register the listener, score and clip

For a directed café, the same assembly feeds all stages. Run from this folder in a trusted Companion checkout. Choose fresh output paths. Omit `--look` for the unmodified project look.

```sh
node capture.mjs assembly.glb --frames 0-959 --clip --size 1920x1080 --samples 9 --jitter .48 \
  --look look.bdlook.json --out out/full-shot
node --experimental-strip-types companion-cues.mjs assembly.glb --out out/listener.json
node --experimental-strip-types reference-score.mjs out/music.wav
node audition.mjs out/full-shot/clip.mp4 --capture out/full-shot/capture.json --score out/music.wav \
  --scene out/listener.json --copy-picture --out out/review
node film-qa.mjs out/review/mix.mp4 --local --sound --fps 30 --duration 32 --out out/inspection
```

Open `out/review/index.html` to compare the music, effects and full mix. `--copy-picture` passes the compressed picture through directly. `--score` replaces any existing audio bed with a mono or stereo 48 kHz WAV on the soundstage clock, at exactly the scene duration. Only the final soundtrack is encoded to AAC. Under `--score-clock`, a supplied WAV is cut alongside effects, so any intro ahead of the score has silence.

`--capture` selects the original source interval by frame number, including clips such as `--frames 810-929`. It requires the same assembly, film rate (30 for the café adapter), aspect ratio, engine revision, timebase and camera path as the declared scene. It verifies the movie and model digests, first and last frame, each presentation timestamp, and compares centre-sample camera positions in metres and right vectors against the listener track. The visible cues and stems are cut to the matching interval. For excerpts, use the actual clip duration for inspection. The receipt reports the largest position difference in micrometres and the orientation difference as a unit-vector distance. This guards against accidental reuse of different shots. It does not authenticate a third party's manifest or establish correct creative placement of each sound.

