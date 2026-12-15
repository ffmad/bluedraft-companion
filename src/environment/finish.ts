import * as T from "three/webgpu";
import {
  cameraViewMatrix, materialColor, materialMetalness, materialNormal, materialRoughness, mix, modelScale,
  normalWorldGeometry, positionGeometry, uniform, varying, vec3, vec4, wgslFn,
} from "three/tsl";
import { channels3, noise } from "./noise.ts";
import type { Climate } from "./document.ts";

// The same mesh-space coefficients feed both the live finish and UV export.
const weather = wgslFn(/* wgsl */ `
fn weather(localMetres: vec3f, upFactor: f32, climateFilm: vec2f) -> mat3x3f {
 let amountWet=climateFilm.x;
 let amountSnow=climateFilm.y;
 let drift=localMetres.xz+localMetres.y*vec2f(.52,.86);
 let crust=ridgeNoise(drift*vec2f(3.85,5.3));
 let grainIce=sNoise(drift*158.);
 let upface=smoothstep(.64,.993,upFactor);
 let cap=smoothstep(.475,.72,crust+grainIce*.08+.37*(amountSnow-1.))*upface*amountSnow;
 let glaze=sNoise(drift*38.+vec2f(sNoise(drift*9.3)));
 let coldPores=clamp(.29*(grainIce-.5)+.55*(glaze-.5),-.4,.4);
 let drips=ridgeNoise(vec2f((localMetres.x+.673*localMetres.z)*9.3,localMetres.y*.71));
 let rainRunoff=smoothstep(.37,.77,drips+coldPores*.24)*(.28+.72*smoothstep(-.5,.85,upFactor));
 let pooling=smoothstep(.39,.65,crust+coldPores*.16)*upface;
 let beading=amountWet*max(rainRunoff,pooling)*(1.-cap);
 let snowTint=vec3f(.65,.73,.82)*(.93+coldPores*.18);

 return mat3x3f(vec3f(cap,beading,glaze), vec3f(grainIce,crust,0.), snowTint);
}
`, [noise]);

export function weatherFactors(localMetres: T.Node, upFactor: T.Node, climateFilm: T.Node) {
  const result = channels3(weather({ localMetres, upFactor, climateFilm }));
  const film = result[0], bump = result[1];
  return { cap: film.x, beading: film.y, glaze: film.z,
    grainIce: bump.x, crust: bump.y, snowTint: result[2] };
}

// Use the renderer's conversion so physical extensions carry through
// without accessing deprecated material aliases during a reflective copy.
const materials = new T.StandardNodeLibrary();

export class Finish {
  private attached = false;
  private climateFilm = uniform(new T.Vector2());
  weight = 0;
  add(root: T.Object3D) {
    if (this.attached) return;
    this.attached = true;
    const known = new Map<T.Material, T.MeshStandardNodeMaterial>();
    const coat = (mat: T.Material) => {
      if (!(mat instanceof T.MeshStandardMaterial) || mat.transparent || mat.alphaTest > 0) return mat;
      const cached = known.get(mat);
      if (cached) return cached;
      const coated = materials.fromMaterial(mat);
      if (!(coated instanceof T.MeshStandardNodeMaterial)) return mat;
      const { cap, beading, glaze, grainIce, crust, snowTint } = weatherFactors(
        varying(positionGeometry.mul(modelScale)), normalWorldGeometry.y, this.climateFilm,
      );
      coated.colorNode = mix(materialColor.rgb.mul(beading.mul(.28).oneMinus()), snowTint, cap);
      coated.metalnessNode = materialMetalness.mul(cap.oneMinus());
      coated.roughnessNode = mix(mix(materialRoughness, glaze.mul(.083).add(.155), beading.mul(.82)), .91, cap);
      const ice = vec3(glaze, grainIce, crust).sub(.5).mul(beading.mul(.127).add(cap.mul(.143)));
      coated.normalNode = materialNormal.add(cameraViewMatrix.mul(vec4(ice, 0)).xyz).normalize();
      known.set(mat, coated);
      return coated;
    };
    root.traverse((o) => {
      if (o instanceof T.Mesh) o.material = Array.isArray(o.material) ? o.material.map(coat) : coat(o.material);
    });
    for (const original of known.keys()) original.dispose();
  }
  sync(c: Climate) {
    this.climateFilm.value.set(c.wet * this.weight, c.snow * this.weight);
  }
  get factor() {
    return this.climateFilm.value.x;
  }
}

// Standard glTF doesn't have a weather shader. Carry the wet base response
// into the static copy while keeping authored texture maps and UVs unchanged.
export function wetFinish(root: T.Object3D, weight: number, finished?: Set<T.Material>) {
  if (weight <= 0) return;
  const seen = new Set<T.Material>();
  root.traverse((o) => {
    if (!(o instanceof T.Mesh)) return;
    for (const m of [o.material].flat()) {
      if (
        !(m instanceof T.MeshStandardMaterial || m instanceof T.MeshStandardNodeMaterial) ||
        m.transparent ||
        m.alphaTest > 0 ||
        seen.has(m) ||
        finished?.has(m)
      )
        continue;
      seen.add(m);
      m.color.multiplyScalar(1 - 0.118 * weight);
      m.roughness *= 1 - 0.253 * weight;
    }
  });
}
