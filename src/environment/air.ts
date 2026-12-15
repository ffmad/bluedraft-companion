import { snow } from "../shaders/snow.ts";
import { shaderGain } from "../../packages/design-brain/shaders.mjs";
import * as T from "three/webgpu";
import { bool, Fn, If, Loop, normalize, select, texture3D, uniform, uniformArray, vec2, vec4, wgslFn } from "three/tsl";
import { clamp, rad, type Environment, type Passage } from "./document.ts";
import type { Atmosphere } from "./atmosphere.ts";
import type { Lamps } from "./lights.ts";

// The same oriented rooms clip precipitation, reflected air and direct rays.
export const ROOM_LIMIT = 24;
export function roomShapes() {
  return {
    coverCount: uniform(0, "int"),
    coverAt: { value: Array.from({ length: ROOM_LIMIT }, () => new T.Vector4()) },
    coverExtent: { value: Array.from({ length: ROOM_LIMIT }, () => new T.Vector4()) },
  };
}
export function setRooms(u: ReturnType<typeof roomShapes>, rooms: Passage[]) {
  u.coverCount.value = Math.min(rooms.length, ROOM_LIMIT);
  for (let i = 0; i < u.coverCount.value; i++) {
    const p = rooms[i],
      t = rad * p.yaw;
    u.coverAt.value[i].set(...p.at, Math.cos(t));
    u.coverExtent.value[i].set(p.width * 0.5, p.height, p.depth, Math.sin(t));
  }
}
type Rooms = ReturnType<typeof roomShapes>;

// Dynamic uniform-array indices keep the cost proportional to actual rooms.
// Do both tests in the same rotated frame, including the short door canopy.
const contains = wgslFn(`
fn underRoof(w: vec3f, a: vec4f, e: vec4f) -> bool {
  let d = w-a.xyz;
  let l = vec3f(d.x*a.w-d.z*e.w,d.y,d.x*e.w+d.z*a.w);
  return abs(l.x)<e.x && l.y>-.06 && l.y<e.y && l.z > -e.z && l.z<1.6;
}`);

export function underRoof(rooms: Rooms, w: T.Node) {
  const centers = uniformArray(rooms.coverAt.value, "vec4");
  const extents = uniformArray(rooms.coverExtent.value, "vec4");
  return Fn(() => {
    const sheltered = bool(false).toVar();
    Loop(rooms.coverCount, ({ i }) => {
      If(contains(w, centers.element(i), extents.element(i)) as T.Node<"bool">, () => {
        sheltered.assign(true);
      });
    });
    return sheltered;
  })();
}

// The red channel contains seamless density. Its gradient occupies GBA,
// allowing the moving medium to catch the sun with one tap per sample.
export function windField() {
  const n = 64,
    size = n ** 3;
  const density = new Float32Array(size),
    data = new Uint8Array(4 * size);
  const wrap = (x: number, y: number, z: number, l = n) => ((z & (l - 1)) * l + (y & (l - 1))) * l + (x & (l - 1));
  let state = 813;
  const fade = (x: number) => x * x * (3 - 2 * x);
  for (const [f, gain] of [
    [4, 0.55],
    [8, 0.26],
    [16, 0.123],
    [32, 0.067],
  ]) {
    const values = new Float32Array(f ** 3);
    for (let i = 0; i < values.length; i++) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      values[i] = state / 4294967296;
    }
    const s = n / f;
    const f1 = Float32Array.from({ length: n }, (_, i) => fade((i % s) / s));
    const pair = (i: number, j: number, l: number, a: number) =>
      (1 - a) * values[wrap(i, j, l, f)] + a * values[wrap(i + 1, j, l, f)];
    for (let z = 0, k = 0; z < n; z++)
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++, k++) {
          const i = (x / s) | 0,
            j = (y / s) | 0,
            l = (z / s) | 0;
          const a = f1[x],
            b = f1[y],
            c = f1[z];
          density[k] +=
            gain *
            ((1 - c) * ((1 - b) * pair(i, j, l, a) + b * pair(i, j + 1, l, a)) +
              c * ((1 - b) * pair(i, j, l + 1, a) + b * pair(i, j + 1, l + 1, a)));
        }
  }
  const diff = (a: number, b: number) => Math.round(255 * clamp(0.5 + 2.8 * (density[a] - density[b])));
  for (let z = 0, k = 0; z < n; z++)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++, k++) {
        data[4 * k] = Math.round(density[k] * 255);
        data[4 * k + 1] = diff(wrap(x - 1, y, z), wrap(x + 1, y, z));
        data[4 * k + 2] = diff(wrap(x, y - 1, z), wrap(x, y + 1, z));
        data[4 * k + 3] = diff(wrap(x, y, z - 1), wrap(x, y, z + 1));
      }
  const tex = new T.Data3DTexture(data, n, n, n);
  tex.format = T.RGBAFormat;
  tex.magFilter = tex.minFilter = T.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = T.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
// The visible exterior is a single interval for capped, one-mouth rooms.
// Reflections launch at the oblique near plane instead of the mirrored eye.
const exposed = wgslFn(`
fn exposed(segment:vec2f, origin:vec3f, ray:vec3f, a:vec4f, e:vec4f) -> vec2f {
  let eye = origin-a.xyz;
  let p = vec3f(eye.x*a.w-eye.z*e.w,eye.y,eye.x*e.w+eye.z*a.w);
  let d = vec3f(ray.x*a.w-ray.z*e.w,ray.y,ray.x*e.w+ray.z*a.w);
  let inv = select(vec3f(-1.),vec3f(1.),d>=vec3f(0.))/max(abs(d),vec3f(.000001));
  let lo = (vec3f(-e.x,-.06,-e.z)-p)*inv;
  let hi = (vec3f(e.xy,1.6)-p)*inv;
  let u = min(lo,hi);
  let w = max(lo,hi);
  let enter = max(max(u.x,u.y),u.z);
  let leave = min(min(w.x,w.y),w.z);
  if (enter>=leave || leave<=0.) { return segment; }
  if (enter<.0001) {
    if (p.z<0. && (d.z<=0. || w.z>leave+.001)) { return vec2f(0.); }
    return vec2f(max(segment.x,leave),segment.y);
  }
  return vec2f(segment.x,min(segment.y,enter));
}`);

const integrate = wgslFn(`
fn throughAir(c:vec3f, z:f32, v:vec3f, segment:vec2f, airEye:vec3f, airAxis:vec3f, airSun:vec3f,
    airTint:vec3f, exitAxis:vec2f, haze:f32, profile:vec4f, flow:vec3f, beams:vec3f, facing:vec3f,
    lampsOn:f32, detail:vec2f, samplesAir:i32, bankTex:texture_3d<f32>, bankSampler:sampler) -> vec3f {
  if ((haze<=0. && profile.z<.000001) || dot(v.xz,exitAxis)<0.) { return c; }
  let outside = max(0.,segment.y-segment.x);
  if (outside<.001) { return c; }
  let sunward = pow(max(0.,dot(airAxis,v)),12.);
  let ambient = airTint+airSun*(.021+.186*sunward);
  // Air thins above the inversion. Integrate three heights over the ray.
  let lift = max(25.,profile.y*3.65);
  let top = airEye.y+segment.y*v.y-profile.x;
  let foot = airEye.y+segment.x*v.y-profile.x;
  let drop = (smoothstep(0.,lift,foot)+2.*smoothstep(0.,lift,.5*(foot+top))+smoothstep(0.,lift,top))*.25;
  let fogTau = outside*haze*(1.-.415*drop);
  let cover = select(1.-exp(-fogTau*fogTau),0.,z>=.9999999);
  let behind = mix(c,airTint+airSun*sunward*.055,cover*.94);
  if (profile.z<.000001) { return behind; }
  // Clip to the inversion and the first visible surface before marching.
  let y0 = profile.x-profile.y*1.15;
  let y1 = profile.x+profile.y*1.38;
  let inv = select(1.,-1.,v.y<0.)/max(.00001,abs(v.y));
  let a = (y0-airEye.y)*inv;
  let b = (y1-airEye.y)*inv;
  let start = max(segment.x,min(a,b));
  let stop = min(min(segment.y,max(a,b)),start+profile.w);
  if (stop<=start) { return behind; }
  let delta = (stop-start)/f32(samplesAir);
  var tau = 0.;
  var lit = 0.;
  var beam = 0.;
  for (var k = 0; k<samplesAir; k++) {
    let d = start+(f32(k)+.5)*delta;
    let p = airEye+d*v;
    let w = (p-flow)*vec3f(.009,.029,.011);
    let sampleA = textureSampleLevel(bankTex,bankSampler,w,0.);
    let fall = (p.y-profile.x)/profile.y;
    let layer = 1.-smoothstep(.06,1.,abs(fall+.53-1.06*sampleA.r));
    let billow = smoothstep(.275,.798,sampleA.r);
    // A second scale breaks up the inversion. Approximate light visibility
    // through the local density field, without inventing geometry shadows.
    var relief = 1.;
    var transmission = 1.;
    if (detail.x > .001) {
      let fine = textureSampleLevel(bankTex,bankSampler,w*3.21+.31,0.).r;
      let towardSun = textureSampleLevel(bankTex,bankSampler,w+airAxis*.068,0.).r;
      relief += detail.x*(1.18*(fine-.5)+.37*(billow-.35));
      transmission += detail.x*(.55*(sampleA.r-towardSun)+.16*sunward);
    }
    let rho = (.075+billow)*layer*smoothstep(1.,10.,d)*max(.08,relief);
    let absorb = rho*delta*profile.z;
    let bright = dot(airAxis,sampleA.gba-.5);
    lit += absorb*transmission*(.71+.49*bright+.56*billow+.19*fall);
    tau += absorb;
    if (lampsOn>0. && d<70.) {
      let lightPath = p-beams;
      let along = dot(lightPath,facing);
      let offset = lightPath-facing*along;
      let cone = 1.-smoothstep(.014,.108,dot(offset,offset)/(along*along+6.));
      beam += absorb*cone*smoothstep(.4,3.,along)*(1.-smoothstep(6.,28.,along));
    }
  }
  let density = 1.-exp(-tau);
  let scattered = ambient*(lit/max(.0001,tau));
  let phase = .28+2.1*pow(max(0.,-dot(facing,v)),6.);
  let shafts = airSun * density * sunward * detail.y * .11;
  return mix(behind,scattered,density)+lampsOn*beam*vec3f(.6,.49,.31)*(1.+detail.y*phase)+shafts;
}`);

export class Air {
  medium = {
    ...roomShapes(),
    airRay: uniform(new T.Matrix4()),
    airEye: uniform(new T.Vector3()),
    flow: uniform(new T.Vector3()),
    airAxis: uniform(new T.Vector3()),
    airSun: uniform(new T.Color()),
    airTint: uniform(new T.Color()),
    exitAxis: uniform(new T.Vector2()),
    profile: uniform(new T.Vector4(0, 0, 0, 0)),
    haze: uniform(0),
    bankTex: { value: null as T.Data3DTexture | null },
    beams: uniform(new T.Vector3()),
    facing: uniform(new T.Vector3()),
    lampsOn: uniform(0),
    samplesAir: uniform(14, "int"),
    relief: uniform(new T.Vector2()),
    flurry: uniform(new T.Vector4()),
    snowTime: uniform(0),
  };
  through(c: T.Node, uv: T.Node<"vec2">, z: T.Node, mirror = false, windTexture = this.medium.bankTex.value) {
    if (!windTexture) throw Error("The air pass needs a wind volume.");
    const u = this.medium;
    const bank = texture3D(windTexture);
    const centers = uniformArray(u.coverAt.value, "vec4");
    const extents = uniformArray(u.coverExtent.value, "vec4");
    return Fn(() => {
      // WebGPU depth is already [0, 1]. UV here points up, like the camera.
      const xy = uv.mul(2).sub(1);
      const hit = u.airRay.mul(vec4(xy, z as T.Node<"float">, 1));
      const ray = hit.xyz.div(hit.w.max(.000001)).toVar();
      const v = normalize(ray);
      const end = ray.length();
      const near = u.airRay.mul(vec4(xy, 0, 1));
      const start = mirror
        ? select(near.w.lessThanEqual(0), end, near.xyz.length().div(near.w.max(.000001)))
        : 0;
      const segment = vec2(0, end.sub(start)).toVar();
      const origin = u.airEye.add(v.mul(start));
      Loop(u.coverCount, ({ i }) => {
        segment.assign(exposed(segment, origin, v, centers.element(i), extents.element(i)) as T.Node<"vec2">);
      });
      const base = integrate(c, z, v, segment.add(start), u.airEye, u.airAxis, u.airSun, u.airTint, u.exitAxis, u.haze,
        u.profile, u.flow, u.beams, u.facing, u.lampsOn, u.relief, u.samplesAir, bank, bank) as T.Node<"vec3">;
      if (mirror) return base;
      // Use the same clipped interval for falling crystals, fine drift and
      // volumetric air. From a shelter, start at the exit instead of the eye.
      const flake = (snow(
        origin.add(v.mul(segment.x)), v, segment.y.sub(segment.x).max(0),
        u.snowTime, u.flurry.xy, u.flurry.z, .84,
      ) as T.Node<"vec2">).toVar();
      const white = u.airTint.mul(.45).add(.52).add(flake.x.mul(.12));
      const coverage = flake.x.mul(1.05).add(flake.y.mul(.35)).mul(u.flurry.w).saturate();
      return base.add(white.sub(base).max(0).mul(coverage));
    })();
  }
  get active() {
    const { haze, profile, flurry } = this.medium;
    return haze.value > 0 || profile.value.z > 0 || (flurry.value.w > 0 && flurry.value.z > 0);
  }
  sync(env: Environment, sky: Atmosphere, lamps: Lamps, time: number, enabled: boolean) {
    const u = this.medium,
      c = env.stage.climate,
      amount = c.mist ?? 0,
      s = sky.state;
    u.profile.value.z = 0;
    u.haze.value = 0;
    u.flurry.value.set(0,0,0,0);
    // One precipitation population at a time. If the air pass is disabled
    // keep the geometry path available, including when changing quality.
    const flakes = shaderGain(c.shaders, "flakes");
    const falling = enabled && !!s && flakes > 0 && c.weather === "snow";
    sky.weather.visible = !falling && c.weather !== "dry" && c.precipitation > 0;
    if (!enabled || !s) return;
    if (!u.bankTex.value) u.bankTex.value = sky.windTexture;
    u.relief.value.set(shaderGain(c.shaders,"mist"),shaderGain(c.shaders,"scatter"));
    if (falling) {
      u.flurry.value.set(c.wind*2.7, c.wind*.84, c.precipitation, flakes);
      u.snowTime.value = time;
    }
    u.profile.value.set(env.terrain.datum + (c.mistLevel ?? 3), c.mistDepth ?? 13, 0.031 * amount ** 1.38, 176);
    u.flow.value.set(time * c.wind * 2.7, 0, time * c.wind * 0.84);
    u.haze.value = s.density;
    u.airSun.value.copy(sky.uniforms.sunColor.value);
    u.airTint.value
      .copy(s.horizon)
      .lerp(new T.Color(0.24, 0.31, 0.38), 0.27)
      .multiplyScalar(0.75 + s.day * 0.13);
    u.airAxis.value.copy(s.direction);
    const [a, b] = lamps.moving;
    u.lampsOn.value = Math.min(1, (a.intensity + b.intensity) / 460);
    u.beams.value.copy(a.position).lerp(b.position, 0.5);
    u.facing.value.copy(a.target.position).lerp(b.target.position, 0.5).sub(u.beams.value).normalize();
    setRooms(u, env.stage.corridors);
  }
  camera(cam: T.PerspectiveCamera, steps: number, viewer = cam) {
    const u = this.medium;
    u.exitAxis.value.set(0, 0);
    for (let i = 0; i < u.coverCount.value; i++) {
      const a = u.coverAt.value[i],
        e = u.coverExtent.value[i];
      const x = viewer.position.x - a.x,
        z = viewer.position.z - a.z,
        y = viewer.position.y - a.y;
      const along = x * e.w + z * a.w;
      if (Math.abs(x * a.w - z * e.w) < e.x && along < 0 && along > -e.z && y > -0.06 && y < e.y) {
        u.exitAxis.value.set(e.w, a.w);
        break;
      }
    }
    u.airEye.value.copy(cam.position);
    u.airRay.value.copy(cam.matrixWorld).setPosition(0, 0, 0).multiply(cam.projectionMatrixInverse);
    u.samplesAir.value = steps;
  }
  dispose() {
    this.medium.bankTex.value = null;
  }
}
