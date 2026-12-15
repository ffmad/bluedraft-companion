# Rendering references

The viewer and scene editor use Three.js. These are the references for the light, material and display choices in the two workspaces.

- [Split-sum image-based lighting](https://texelatlas.vercel.app/t/split-sum-ibl/) by Karis (2013) informs the filtered studio environment.
- [Percentage-closer filtering](https://texelatlas.vercel.app/t/percentage-closer-filtering/) by Reeves and colleagues (1987) informs the directional shadow pass.
- [Ground-truth ambient occlusion](https://texelatlas.vercel.app/t/ground-truth-ambient-occlusion/) by Jimenez and colleagues (2016) informs the optional architectural post-processing. The contact map in the model viewer uses three filtered height bands.
- [Fresnel approximation](https://texelatlas.vercel.app/t/fresnel-schlick-approximation/) by Schlick (1994) is part of the physical materials.
- [PBR Neutral](https://texelatlas.vercel.app/t/khronos-pbr-neutral/) by Khronos Group (2024) and [AgX](https://texelatlas.vercel.app/t/agx-tonemapping/) by Sobotka (2022) inform the product and film display transforms.

## Environment materials and atmosphere

- [hypbr](https://github.com/wrong-nebula/hypbr) supplies the local 512 px WebP maps for `worn_gray_asphalt`, `sandstone_canyon_strata`, `board_formed_concrete` and `raw_pitted_concrete`. The atlas ships under the [MIT licence](public/environment/LICENSE-hypbr.txt). See `src/environment/surface.ts` and `kit.ts` for the metre scales and blends.
- [Cloud inversion and fir islands](https://github.com/gokayfem/glsl-studies/blob/main/terrain/lib/51_cloud_inversion_fir_islands.glsl) and [First Song](https://github.com/gokayfem/first-song) by gokayfem were visual and technical references. The implementation in `src/environment/air.ts` uses Companion room volumes and its own density tile.

## Procedural shader library

The WebGPU library uses original TSL and WGSL implementations. The following works by gokayfem informed the study of material response, atmosphere and time continuity.

- [shader-skills](https://github.com/gokayfem/shader-skills/tree/6b5b79a60355a65126fede68501b22306bfc43be) for the Dive lighting study and matched visual comparisons.
- [glsl-studies](https://github.com/gokayfem/glsl-studies/tree/fbd8580b87b6b29578f3a4a0f9249128a7de64c9) for the fibre, end-grain, inversion and drifting mist studies.
- [First Song](https://github.com/gokayfem/first-song/tree/9cfac63a5af35364a38879f169bdafe03973b1ce) for consistent volumetric lighting and a single scene clock.

These references are development material only. The app ships its own code under `src/shaders` and requires no external shader collection.
