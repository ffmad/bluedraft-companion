# Creation films

Open a model in **Creation → Creation film**. Select a stage below the object, drag the model to turn it, or choose **Present** for an uncluttered view. With the model focused, use the arrow keys to orbit and Home to reset. **Build history** returns to the project timeline. The project menu also offers **Watch creation**.

A prepared project opens its cover at `/project/<project-id>?view=creation`. A link ending in `?view=film` opens the saved film. Following a link never kicks off a native build. All of this stays local to Companion.

## Choose what to show

- **Watch saved** plays a 32-second 3D presentation of the saved model. An ordinary project with a self-contained GLB can use **Watch creation** without registering a source. The camera fits the part bounds and uses the available animation tracks. A one-piece object gets a detail shot.
- **Rebuild & play** starts from a prepared source archive. The first few seconds show progress from the current run, including solved outlines and, when available, the verified raw mesh. After validation the film stages drawing, shaping, assembly, finishing and motion using the resulting GLB. The cutaways illustrate how the parts fit together. The build report supplies the actual tool order and timings.
- Click the build time on a fresh result to inspect checks and save the GLB and JSON report. The report includes source and model hashes, cache count, native stages, validation and elapsed time. **Watch saved** cannot certify a fresh build.

The five numbered keys jump to chapters. Space toggles playback. Left and right seek one second. M controls sound and F toggles full screen where supported. Escape backs out. Reduced-motion playback starts paused.

## Make the ending yours

The DDJ-WeGO3 has a dedicated camera sequence and playable controls. Other models use the general camera and motion inspector. On the deck cover, pick a finish, enable **Play live** and start with sound on. Four beats count down on the platter labels. From 22 to 30 seconds, scratch either platter, move the crossfader, adjust either channel or tap the pads. The final shot returns automatically. Use **Original** and **My mix** to compare.

You can also open **Play the deck**, select **Record 8 s**, then **Use in film**. A and B start or stop each side. Keys 0–3 focus the whole unit, left deck, mixer or right deck. Cancel or leave the tab to interrupt recording. Companion records its own synthesized audio and control positions. It requests no microphone or camera access. The latest take lives in memory for this project visit and follows finish changes. Export it before switching projects or reloading.

For any supported model, enter **Build** in the interactive view to scrub the assembly from any angle. Orbit, zoom with the wheel, pinch or +/−, and use R to reset. T toggles a full turn. **Export this angle** carries the camera into the video preview.

## Prepare a rebuild

Use Node 24 or later. From the repository run `pnpm install --frozen-lockfile`, `pnpm build` and `pnpm serve`. The examples assume the Companion CLI is on PATH. From a checkout, `node bin/bluedraft-companion.mjs` also works. Install BlueDraft and the native tools your source uses, including Sculta, BlueDraft Baker and `gltf_validator` for the deck. Choose an existing catalog ID and a trusted, portable project containing the root blueprint, native geometry and material inputs.

```sh
bluedraft-companion film prepare my-project Original.bdproject
bluedraft-companion film prepare my-project Pearl.bdproject --variant Pearl --swatch '#e3ddcf'
```

Preparation builds the source once and pins a local copy under `~/.bluedraft/creation`. Set `BLUEDRAFT_FILMS_DIR` consistently for the CLI and service to use a different location. Use `--replace` to update a pin. A changed base revision retires the previous variant links. Each swatch represents a separately prepared source. The project working folder and sharing settings stay unchanged.

The browser can request a pinned build. Only the CLI can register the source. Creation excludes scripts, prebuilt models, caches and build reports. Each fresh build runs native preflight and a forced build in a new temporary directory. Strict mode requires zero cached stages, zero P0 or P1 findings from geometry, manufacturing and applicable texture checks, and zero glTF errors. The browser checks the result hash. `--preview` during preparation permits P1 advisories and marks the result as a preview. Automated verification and delivery require strict mode.

## Export and measure

Use a current Chrome installation with WebGPU enabled. The live deck uses AudioWorklet. **Export film** offers the full film or 16-second highlights, a title cover and a still. Choose Story, Logo or Clean graphics. The optional build replay reconstructs the observed stages at their recorded timing. It adds the build interval to the movie. For an uninterrupted demonstration of the interface, capture the actual app separately.

The exporter samples the scene at 30 fps and writes H.264 MP4 with optional 48 kHz stereo AAC through WebCodecs and [Mediabunny](https://mediabunny.dev/guide/writing-media-files). Available encoders depend on the browser and platform. Feed is 1080 × 1350, Wide is 1920 × 1080 and Vertical is 1044 × 1856. Check the [X video guidelines](https://help.x.com/en/using-x/x-videos) before posting. Companion saves files locally.

```sh
bluedraft-companion film verify my-project --variant Pearl --ratio 4:5 --limit 40
bluedraft-companion film export my-project --out my-post --variant Pearl --highlights --replay --model --limit 40
```

Both commands open the installed app in an isolated Chrome profile. Use `--port` if the service runs elsewhere than 4177. Verification defaults to 16:9. It times the rebuild click through the final playback frame and records frame update intervals. Export defaults to 4:5. It times the entire delivery, including the fresh build, encoding and media checks. Neither timer includes authoring the blueprint or initial preparation. A missed limit returns a nonzero exit code. Keep the two measurements separate.

Export writes `film.mp4`, `cover.png`, `build.json`, `delivery.json` and optionally the hash-checked `model.glb` into a new directory. Use `--silent` or `--graphics clean` for alternate cuts. Session mixes are available in the interactive exporter only.

## Take the model offline

After a strict **Rebuild & play**, click **Rebuilt** and select **Save interactive player**. Open the resulting HTML file directly in Chrome. Recipients can watch the film, orbit the assembly and, on the DDJ-WeGO3, perform their own mix. The file contains the presentation code, original score and **the complete, extractable GLB**, including its metadata. Share it only if recipients may keep that model. For a video-only audience, send the MP4. No source archive, local history, saved take or service connection is needed to play the file.

To package the same player from a strict CLI delivery, include `--model` at export time. From a Companion checkout with its development dependencies installed, run the command below. It checks the model hash and requires a new output filename.

```sh
bluedraft-companion film player my-post --out Play.html
```

## Rendering notes

The renderer uses Three.js with [split-sum environment lighting](https://texelatlas.wrong.systems/t/split-sum-ibl/) (Karis, 2013), [Schlick Fresnel](https://texelatlas.wrong.systems/t/fresnel-schlick-approximation/) (1994), [clearcoat](https://texelatlas.wrong.systems/t/clearcoat-layer/) (Burley, 2012) and [Khronos PBR Neutral](https://texelatlas.wrong.systems/t/khronos-pbr-neutral/) (2024). The short horizon occlusion and soft highlight passes draw on [GTAO](https://texelatlas.wrong.systems/t/ground-truth-ambient-occlusion/) (Jimenez et al., 2016) and [dual-filter bloom](https://texelatlas.wrong.systems/t/dual-filter-bloom/) (Jimenez, 2014). See [the lens](src/creation/lens.ts), [deck sequence](src/creation/twinDeck.ts) and [general score](src/creation/score.ts).

### Graphics and presentation

All 3D surfaces use native WebGPU in Three r187, including the portable player and local film exports. Open Companion over HTTPS or localhost with hardware acceleration. When no device can be acquired, the viewer explains how to enable WebGPU. Project browsing and file downloads remain available.

The film uses the imported hierarchy and rest transforms. The optional glTF scene extras key `creationFilm` accepts exact node names for `focus`, `support`, `seat`, and the ordered `order` array. Set `presentation` to `technical` or `paper`. Use `surround: "studio"` to keep the neutral studio. A supported drink, table and chair can trigger a furnished café, including the Matcha Atelier example. Lights, furnishings and steam are presentation objects. They never enter the verified model, build receipt or tracked checkpoint history.

In Inspect, turn on **Part labels** or open a project with `?labels=1`. Labels are off by default. Dimensions come from the linked blueprint. Labels follow visible surfaces while rotating, exploding and selecting. Clean exports omit them.
