import * as T from "three/webgpu";
import { cameraViewMatrix, positionWorld, texture, uniform, vec4, wgslFn } from "three/tsl";
import type { Atmosphere } from "./atmosphere.ts";
import type { Field } from "./field.ts";
import { channels3, noise } from "./noise.ts";

// The compiled bed is a metre-valued, nearest-filtered height map. Match
// Field.surface's triangle diagonal exactly so foam meets the shore.
function bedTexture(values: Float32Array<ArrayBuffer>, n: number) {
  const bed = new T.DataTexture(values, n, n, T.RedFormat, T.FloatType);
  bed.minFilter = bed.magFilter = T.NearestFilter;
  bed.needsUpdate = true;
  return bed;
}

export class Shoal {
  private last?: ArrayBuffer;
  private empty = bedTexture(new Float32Array(4), 2);
  private bed = texture(this.empty);
  private span = uniform(1);
  sync(field: Field, enabled: boolean) {
    if (!enabled) {
      this.dispose();
      return;
    }
    if (field.bytes === this.last) return;
    this.dispose();
    this.last = field.bytes;
    const n = field.n,
      values = new Float32Array(n * n);
    for (let i = 0; i < values.length; i++) values[i] = field.grid[12 * i];
    this.bed.value = bedTexture(values, n);
    this.span.value = field.span;
  }
  apply(m: T.MeshStandardNodeMaterial, sky: Atmosphere["uniforms"]) {
    const wave = channels3(sea({
      p: positionWorld, time: sky.time, wind: sky.wind, span: this.span, bed: this.bed,
    }));
    m.colorNode = wave[0];
    m.roughnessNode = wave[1].x;
    m.normalNode = cameraViewMatrix.mul(vec4(wave[2], 0)).xyz.normalize();
  }
  dispose() {
    this.last = undefined;
    this.bed.value.dispose();
    this.bed.value = this.empty;
  }
}

const sea = wgslFn(/* wgsl */ `
fn sea(p: vec3f, time: f32, wind: f32, span: f32, bed: texture_2d<f32>) -> mat3x3f {
  let n = i32(textureDimensions(bed, 0).x) - 1;
  let uv = p.xz/span + vec2f(.5);
  let st = saturate(uv)*f32(n);
  var cell = min(vec2i(st), vec2i(n-1));
  var f = st-vec2f(cell);
  var t = 1;
  if (f.x+f.y>1.) { cell+=vec2i(1); f=vec2f(1.)-f; t=-1; }
  let a = textureLoad(bed,cell,0).r;
  let b = textureLoad(bed,cell+vec2i(t,0),0).r;
  let c = textureLoad(bed,cell+vec2i(0,t),0).r;
  let off = abs(uv-vec2f(.5));
  let depth = mix(p.y-(a+(b-a)*f.x+(c-a)*f.y),14.,smoothstep(.497,.537,max(off.x,off.y)));

  let clock = time*(.11+.86*wind);
  let wdir = vec2f(.956,.295);
  let u = vec2f(dot(p.xz,wdir),dot(p.xz,vec2f(-wdir.y,wdir.x)));
  let capillary = sNoise(u*vec2f(7.7,1.3)-vec2f(clock*1.6));
  let lineWave = ridgeNoise(u*vec2f(1.34,.33)-vec2f(clock*.7));
  let shelf = ridgeNoise(u*.063);
  let edge = depth+.32*(lineWave-.45)+.08*capillary;
  let tide = .5+.5*cos(edge*9.+clock*4.+shelf*7.);
  var surf = (1.-smoothstep(.035,.48,edge+.087*tide))*(.47+.34*lineWave+.32*capillary);
  surf += smoothstep(.64,.91,lineWave*.73+.27*capillary)*tide*(1.-smoothstep(.24,1.6,edge));
  let shallow = exp(-max(.0,depth)*.43);
  let waterBlue = mix(vec3f(.005,.043,.074),vec3f(.019,.124,.157),shelf);
  var aqua = mix(waterBlue,vec3f(.035,.315,.271),sqrt(shallow));
  aqua = mix(aqua,vec3f(.24,.4,.29),shallow*shallow);
  let tint = mix(aqua*(.86+.23*lineWave+.16*capillary),vec3f(.82,.89,.91),saturate(surf));
  let roughness = .088+.13*capillary+.42*surf;
  let swell = sNoise(u*vec2f(.56,.125)-vec2f(clock*.56));
  let crossSea = sNoise(u*vec2f(.25,1.7)+vec2f(clock*.43));
  let distort = (vec2f((swell-.5)*.84+(lineWave-.48)*.65,(crossSea-.5)*.36)
                 +vec2f(.26*(capillary-.5)))*(.18+.58*wind);
  return mat3x3f(tint, vec3f(roughness), vec3f(distort.x,1.,distort.y));
}
`, [noise]);
