# WebGPU shader lab

The library supplies presentation layers to Companion, Studio, Creation Film, photo previews and the environment editor. It runs on the WebGPU device that Companion initializes. Three.js TSL builds the material graphs and native WGSL supplies the procedural functions. There are no downloaded shader strings at runtime.

## Try a look

- In the 3D workbench, open **Inspect → Surface finishes**. A matching material enables its controls. Adjust a slider, release it, and check for **Saved in project**. In Studio the comparison is temporary.
- In a **Creation film**, open **Shaders**. Pause on a material reveal to compare **A Original** and **B Enhanced** without moving the camera. Play to check motion and frame rate. The MP4 exporter uses the same scene and uniforms. Workbench and film share the project look. A standalone HTML preview embeds the settings and model and reopens without browser storage. The Preview HTML option embeds the original model and makes no claim about a fresh build.
- In an **Environment**, select **Light** and open **Shaders** in the Weather panel. Freeze weather to keep the clock and camera fixed for comparison. Edit the weather itself in the Sky controls. Shader changes follow the environment undo history and live in `stage.climate.shaders` when saved. If effects are off, enable them in the panel.
- In **Capture**, open the slider control on a supported reconstructed object. Surface response uses inferred roughness only on the charts with source imagery. Compare the original photo, wireframe and coverage separately. The downloaded model keeps its original evidence and material data. This preview cannot determine the physical finish of the hidden side. Each capture stores a separate look. A rebuild inherits a copy.

**My presets** saves up to 32 named looks in local browser storage. A name replaces its previous values. Only matching effect IDs transfer. The rate is observed presentation cadence and includes scene work. A still has no playback rate. For a matched performance check use the same camera, playback range, resolution and graphics mode.

## Exploring a furnished scene

In a café film, select **Explore in 3D → Room**. Switch between **Aisle**, **Counter**, **Alcove** and **Table**, or use keys 0–3. Drag to look around and pinch or scroll to zoom. Use the motion selector to try the original joints. Finish returns to the isolated assembly.

The director looks for a small vessel on a supporting table with a separate seat. Stone and velvet together suggest a narrow storefront. In the glTF scene's `extras.creationFilm`, set `room` to `"storefront"` or `"reading-room"` to override that choice, or select `surround: "studio"` to keep the isolated presentation. The light fixtures, tile courses, glazing and seats belong to the presentation. The room layout is estimated from reference photographs. Only the original assembly contributes parts, joints and measured dimensions to the project.

## Project storage and Jolteon

The optional root file `look.bdlook.json` travels in a .bdproject archive and through the shared project runtime. Schema version 1 accepts a boolean enabled flag and finite gains from 0 to 1 for known effect IDs. For example

```json
{"version":1,"enabled":true,"gains":{"glaze":0.17,"nap":0.55}}
```

An existing project look takes priority. Older projects can start with browser preferences until the first edit. Opening a project creates no file. On read-only samples, Companion stores a local overlay and includes it in the next export. Archived projects stay locked. Concurrent writes use a content revision. Reload on conflict. Look data cannot contain scripts or shader programs.

**Jolteon preview** exports a separate GLB for native rendering. The equivalent CLI command is

```sh
bluedraft apply-look source.glb --look look.bdlook.json --out preview.glb --json
```

The native bridge adjusts PBR factors for six supported surface families. Check the JSON for applied and unsupported effects. Procedural spatial detail, photo response, vapour, lighting and weather remain WebGPU effects. Retain the original model for engineering checks.

## Selection

`@bluedraft/design-brain/shaders.mjs` is the shared catalog. An agent can call `brain_shaders` with no arguments for the list, or pass evidence to get suggestions. The normal Design Brain plan brief also includes `shaderSuggestions`. A long-running stdio client picks up the new MCP tool on restart.

```json
{
  "materials": ["glazed porcelain", {"material":"ribbed velvet"}, {"metalness":0.97}],
  "aperture": true,
  "emitter": true,
  "lights": true,
  "climate": {"weather":"snow", "precipitation":0.75, "mist":0.4}
}
```

- An explicit material or mesh `extras.bluedraftShader` wins. Use `glaze`, `foam`, `nap`, `metal`, `timber` or `stone`. Set `off` to opt out. A material name takes precedence over its part name. Ambiguous labels within the same name leave the authored surface alone. Untagged materials can use an observed chart layout or a high scalar metalness without a metalness map.
- An agent suggestion is a hint. The renderer requires actual inputs. Vapour needs an emitter and room light needs a configured aperture. The existing furnished café provides both. A keyword alone cannot place a window or infer a heat source. Model finishes use local coordinates, while the furnished set supplies the axes of its wood grain in metres.
- A weather plan uses wind and absolute seconds, the first opaque surface and oriented room boundaries. The procedural and geometric precipitation layers are mutually exclusive. Disabling the new look restores the previous precipitation. Use the precipitation control itself to stop snowfall.
- Presentation settings leave engineering history, geometry, physical measurements, reconstruction confidence and source imagery untouched.

## Refinish an existing shot

The optional top-level fields below override the saved environment for the air pass. Gains are finite numbers between zero and one. Leave out a gain to use the catalog default. Use `"shaders": {"enabled": false}` for the original weather finish.

```json
{
  "air": true,
  "shaders": {"enabled": true, "gains": {"flakes": 0.78, "mist": 0.62, "scatter": 0.62}}
}
```

Reuse approved colour and depth frames with the environment shot command when the source plate inputs are unchanged. This finishes snow and mist in WebGPU. A change to geometry, camera, direct illumination or baked material still needs new source frames. Compare a frame in motion near foreground edges, at a sheltered doorway and after entering cover.

## Extending the library

Keep effect IDs stable across the catalog, types and render pass. Accept only numeric controls. Add evidence rules and a counterexample in `tests/shaders.test.mjs`. Use independent uniforms per scene, sample absolute time for scrubbing and preserve the original at zero strength. Exercise the actual browser, the offline player or shot exporter where applicable, and the WebGPU backend check. See [credits](CREDITS.md) for the pinned references.

