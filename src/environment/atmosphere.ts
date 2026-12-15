import * as T from "three/webgpu";
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, mix, normalGeometry,
  positionGeometry, screenDPR, screenSize, screenUV, select, texture3D, uniform, uv, varying, vec2, vec3, vec4, wgslFn,
} from "three/tsl";
import { rad, clamp, type Climate, type Environment } from "./document.ts";
import { noise } from "./noise.ts";
import { roomShapes, underRoof, windField } from "./air.ts";
import { stormSource, strokeLight } from "./storm.ts";
import { Shoal } from "./water.ts";
import { Field } from "./field.ts";
const smooth = (a: number, b: number, x: number) => T.MathUtils.smoothstep(x, a, b);
const colour = (hex: number) => new T.Color(hex);
const ramp = (a: number, b: number, t: number) => colour(a).lerp(colour(b), clamp(t));

export function sunState(c: Climate) {
  const wave = Math.cos(((c.hour - 12) * Math.PI) / 12),
    night = 1 - smooth(-0.27, 0.025, wave);
  const day = 1 - night,
    edge = 1 - smooth(0, 0.54, Math.abs(wave)),
    clear = 1 - c.clouds;
  const y = Math.max(0.022, Math.abs(wave) * 0.877, night * 0.62),
    theta = rad * c.azimuth;
  const direction = new T.Vector3(
    Math.sin(theta) * Math.sqrt(1 - y * y),
    y,
    -Math.cos(theta) * Math.sqrt(1 - y * y),
  );
  const dusk = edge * (1 - 0.95 * c.clouds) * day * day;
  const zenith = ramp(0x0d172d, 0x447db0, day)
    .lerp(colour(0x69798c), day * c.clouds * 0.81)
    .multiplyScalar(0.89 - 0.49 * edge);
  const horizon = ramp(0x506480, 0xcadced, day)
    .lerp(colour(0xffb678), dusk * 0.72)
    .lerp(colour(0x98a9bb), c.clouds * day);
  const sunlight = ramp(0xadc5e2, 0xfff1d9, day).lerp(colour(0xff9955), dusk * 0.95);
  const strength = (1.72 + day * 2.46) * (1 - 0.8 * c.clouds ** 1.8) * (0.79 + (1 - edge) * 0.21);
  const density = 0.00035 + 0.0096 * c.fog ** 1.41;
  return { zenith, horizon, sunlight, strength, direction, day, night, edge, clear, density };
}

function skyUniforms(wind: T.Data3DTexture, small: boolean) {
  return {
    sunAxis: uniform(new T.Vector3()),
    zenith: uniform(new T.Color()),
    horizon: uniform(new T.Color()),
    sunColor: uniform(new T.Color()),
    clouds3D: texture3D(wind),
    cloudSteps: uniform(small ? 7 : 14, "int"),
    skyScale: uniform(800),
    baseLevel: uniform(0),
    time: uniform(0),
    wind: uniform(0),
    day: uniform(1),
    cloudCover: uniform(.2),
    stars: uniform(.01),
    stormDir: uniform(new T.Vector2()),
    bolt: uniform(0),
  };
}

// Direct, reflected, cubemap and HDR atlas views share a world-space deck.
// Explicit LOD keeps density taps valid across divergent march intervals.
const radiance = wgslFn(/* wgsl */ `
fn radiance(eye: vec3f, ray: vec3f, sunAxis: vec3f, zenith: vec3f, horizon: vec3f,
            sunColor: vec3f, cloudCover: f32, time: f32, day: f32, stars: f32, wind: f32,
            bolt: f32, clouds3D: texture_3d<f32>, cloudSampler: sampler, cloudSteps: i32,
            baseLevel: f32, skyScale: f32, stormDir: vec2f) -> vec3f {
  let h = saturate(ray.y);
  let mu = saturate(dot(ray,sunAxis));
  let halo = pow(mu,5.)*.108 + pow(mu,56.)*.42 + pow(mu,1600.)*1.3;
  let sun = smoothstep(.99988,.99994,mu)*18.;
  var clearSky = mix(horizon,zenith,smoothstep(.0,.94,pow(h,.56)));
  clearSky += sunColor*(halo+sun)*(1.-.88*cloudCover);
  let s = ray.xz/(h+.22)*218.;
  clearSky += vec3f(stars*smoothstep(.998,.99995,sHash(floor(s)))*
    smoothstep(.73,1.,1.-length(fract(s)-vec2f(.5)))*smoothstep(.08,.39,ray.y)*.48);
  var flash = vec3f(0.);
  if (bolt>0.) {
    flash = flashSky(ray,eye,stormDir,skyScale,baseLevel,clouds3D,cloudSampler,wind,time)*bolt;
  }
  if (cloudCover<.005 || ray.y<=.001) { return clearSky+flash; }
  let p=vec3f(eye.x,eye.y-baseLevel,eye.z)/skyScale;
  let lower=max(0.,(.965-p.y)/ray.y);
  let upper=min(10.,(1.51-p.y)/ray.y);
  if(lower>=upper){return clearSky+flash;}
  let windDir=vec3f(2.7,0.,.84)*(time*wind/skyScale);
  let stepLen=(upper-lower)/f32(cloudSteps);
  var visible=1.;
  var lightSum=vec3f(0.);
  let over=mix(horizon,vec3f(.98,1.,1.),.72*day);
  let shade=mix(zenith,horizon,.213)*(.46+.19*day);
  let glow=pow(mu,9.)*.185+pow(mu,43.)*.415+pow(mu,168.)*.57;
  for(var i=0;i<15;i++){
    if(i>=cloudSteps||visible<.008){break;}
    let point=p+ray*(lower+(f32(i)+.5)*stepLen);
    let h=(point.y-.965)/.545;
    let pixel=(point-windDir)*vec3f(.195,.32,.166);
    let billow=textureSampleLevel(clouds3D,cloudSampler,pixel,0.);
    let strands=textureSampleLevel(clouds3D,cloudSampler,pixel*3.7+vec3f(billow.r*.127),0.).r;
    let shape=billow.r*.81+strands*.19;
    let tap=shape-(.735-.537*cloudCover)-.108*abs(2.*h-1.);
    if(tap<=.0){continue;}
    let density=smoothstep(.0,.278,tap)*smoothstep(0.,.16,h)*(1.-smoothstep(.7,1.,h));
    let light=textureSampleLevel(clouds3D,cloudSampler,pixel+sunAxis*.052,0.).r;
    let lit=clamp(.44+h*.48+(shape-light)*2.72+dot(sunAxis,billow.gba-vec3f(.5))*.53-.56*density,0.,1.);
    var scatter=mix(shade,over,lit*lit*.92+.065);
    scatter+=sunColor*((.024+.25*lit)*lit+glow)*(.94-.78*density);
    if(bolt>.0){
      let radFlash=distance(point,vec3f(stormDir.x*1.81,1.087,stormDir.y*1.81));
      scatter+=vec3f(.48,.77,1.)*bolt*exp(-radFlash*2.4)*2.5;
    }
    let transmittance=exp(-density*stepLen*15.);
    lightSum+=scatter*visible*(1.-transmittance);
    visible*=transmittance;
  }
  return flash+mix(clearSky,lightSum+clearSky*visible,smoothstep(.01,.23,ray.y)*smoothstep(.0,.17,cloudCover));
}
${stormSource}
`, [noise]);

function skyColor(u: ReturnType<typeof skyUniforms>, ray: T.Node<"vec3">) {
  return radiance({ ...u, cloudSampler: u.clouds3D, eye: cameraPosition, ray }) as T.Node<"vec3">;
}

// Jolteon expects north first with longitude counter-clockwise from +X.
// Pack unclamped linear HDR as RGBE, including the disk and transient light.
const encode = wgslFn(/* wgsl */ `
fn encodeRGBE(c: vec3f) -> vec4f {
  let largest = max(c.r,max(c.g,c.b));
  if (largest<1.e-29) { return vec4f(0.); }
  let exponent = clamp(floor(log2(largest))+1.,-126.,127.);
  let mantissa = clamp(floor(c*exp2(8.-exponent)),vec3f(0.),vec3f(255.));
  return vec4f(mantissa,exponent+128.)/255.;
}
`);

export function skyAtlas(sky: Atmosphere) {
  const phi = screenUV.x.mul(Math.PI * 2), theta = screenUV.y.mul(Math.PI);
  const ray = vec3(phi.cos().mul(theta.sin()), theta.cos(), phi.sin().mul(theta.sin()).negate());
  return encode(skyColor(sky.uniforms, ray)) as T.Node<"vec4">;
}

const slopes = wgslFn(/* wgsl */ `
fn slopes(p: vec3f, slope: f32, amount: f32, alt: f32, span: f32) -> vec3f {
  let h=(p.y-alt)/span;
  let strata=ridgeNoise(p.xz*vec2f(.092,.079)+vec2f(p.y*.123));
  let crag=ridgeNoise(p.xz*vec2f(.49,.74)+p.y*vec2f(.19,.71));
  let gully=ridgeNoise(p.xz*vec2f(.119,.183)+vec2f(p.y*.025));
  let cover=smoothstep(1.73,1.91,slope+.8*amount+strata*.18+.21*crag+min(.12,.31*h)+.146*(gully-.55));
  let base=mix(vec3f(.096,.082,.073),vec3f(.124,.139,.15),amount)*(.13+strata+.59*crag);
  return mix(base,vec3f(.52,.59,.71)*(.52+.57*strata+.13*crag),cover*min(1.,amount*4.));
}
`, [noise]);

// Horizon rings share all samples with the patch boundary. Their outer edge
// recedes behind the weather layer and is never used for navigation.
export function horizon(field: Field, env: Environment) {
  const n = field.n,
    end = n - 1,
    div = 4 * end,
    layers = 58,
    span = field.span,
    seed = env.terrain.seed;
  const pos = new Float32Array((layers + 1) * div * 3),
    indices = new Uint32Array(6 * div * layers);
  const amount = env.stage.climate.range ?? 1;
  const farNoise = (x: number, z: number, s: number) => {
    const h = (i: number, j: number) => {
      let k = Math.imul(i, 1376312589) ^ Math.imul(j, 12820163) ^ seed;
      k = Math.imul(k ^ (k >>> 16), 2246822519);
      return ((k ^ (k >>> 13)) >>> 0) / 4294967296;
    };
    const a = x / s,
      b = z / s,
      c = Math.floor(a),
      d = Math.floor(b),
      u = smooth(0, 1, a - c),
      v = smooth(0, 1, b - d);
    return (h(c, d) * (1 - u) + h(c + 1, d) * u) * (1 - v) + (h(c, d + 1) * (1 - u) + h(c + 1, d + 1) * u) * v;
  };
  for (let j = 0; j < div; j++) {
    const i = j % end,
      k = Math.floor(j / end);
    const [x, height, z] = field.point([i, end, end - i, 0][k], [0, i, end, end - i][k]);
    for (let r = 0; r <= layers; r++) {
      const p = (r / layers) ** 1.82,
        s = 1 + p * 9.4,
        u = x * s,
        v = z * s;
      const a = u / span,
        b = v / span;
      // Different wavelengths expose near spurs and a separate distant
      // skyline. Keep the first row exactly welded to the compiled grid.
      const chain = farNoise(a + 0.06, b - 0.14, 0.79);
      const crest = 1 - Math.abs(2 * farNoise(a * 0.9 + b * 0.31, b * 0.87 - a * 0.36, 0.458) - 1);
      const split = 1 - Math.abs(2 * farNoise(a - 0.53 * b, b + 0.3 * a, 0.207) - 1);
      const small = farNoise(a, b, 0.101),
        edge = farNoise(a, b, 0.058);
      const detail = 1 - smooth(0.052, 0.35, p);
      const range =
        0.46 * chain +
        0.194 * crest +
        0.084 * split +
        0.047 * small -
        0.203 +
        detail * (0.045 * (edge - 0.5) + 0.023 * (small - 0.5));
      const y0 = env.terrain.datum + amount * span * range * (0.51 + smooth(0.155, 0.71, p) * 0.83);
      const y =
        T.MathUtils.lerp(height, y0, smooth(0, 0.092, p)) +
        smooth(0, 0.032, p) * (edge + small - 1) * span * 0.019 * amount * detail;
      const o = r * div + j;
      pos[o * 3] = u;
      pos[o * 3 + 1] = y;
      pos[o * 3 + 2] = v;
      if (r < layers) {
        const next = r * div + ((j + 1) % div);
        indices.set([o, next, o + div, next, next + div, o + div], 6 * o);
      }
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.BufferAttribute(pos, 3));
  g.setIndex(new T.BufferAttribute(indices, 1));
  g.computeVertexNormals();
  const m = new T.MeshStandardNodeMaterial({
    name: "Distant slopes",
    color: 0x6c757c,
    roughness: 0.94,
    side: T.DoubleSide,
  });
  const snow = uniform(env.stage.climate.snow);
  m.colorNode = slopes({
    p: varying(positionGeometry), slope: varying(normalGeometry).normalize().y.abs(),
    amount: snow, alt: uniform(env.terrain.datum), span: uniform(span),
  }) as T.Node<"vec3">;
  const mesh = new T.Mesh(g, m);
  mesh.name = "Horizon";
  mesh.receiveShadow = true;
  mesh.userData.snow = snow;
  return mesh;
}

// WebGPU rasterises single-pixel points. Use instanced, screen-aligned
// quads to preserve the rain streaks and snowflakes in physical pixels.
const drift = wgslFn(/* wgsl */ `
fn drift(seed: vec3f, time: f32, wind: f32, rainMode: f32, eye: vec3f) -> vec3f {
  let motion = vec3f(time*wind*2.7,-time*mix(1.65,14.,rainMode)*(.72+seed.x*.54),time*wind*.84);
  let swirl = vec3f(.5*sin(time*1.7+seed.z*128.),0.,.32*cos(time*1.2+seed.x*90.))*(1.-rainMode);
  return fract((seed*32.+motion+swirl-eye)/32.+vec3f(.5))*32.-vec3f(16.);
}
`);

export class Atmosphere {
  sun = new T.DirectionalLight(0xffffff, 3);
  hemi = new T.HemisphereLight();
  sky: T.Mesh<T.SphereGeometry, T.NodeMaterial>;
  fog = new T.FogExp2(0xbed0db, 0.002);
  weather: T.Mesh<T.InstancedBufferGeometry, T.NodeMaterial>;
  shoal = new Shoal();
  water: T.Mesh<T.PlaneGeometry, T.MeshStandardNodeMaterial>;
  flash = new T.DirectionalLight(0xbbdfff, 0);
  uniforms: ReturnType<typeof skyUniforms>;
  private rainMode = uniform(0);
  private intensity = uniform(0);
  scene: T.Scene;
  rooms = roomShapes();
  windTexture = windField();
  climate?: Climate;
  state?: ReturnType<typeof sunState>;
  constructor(scene: T.Scene, small: boolean) {
    this.scene = scene;
    const u = (this.uniforms = skyUniforms(this.windTexture, small));
    const skyMat = Object.assign(new T.NodeMaterial(), { side: T.BackSide, depthWrite: false, fog: false });
    const clip = cameraProjectionMatrix.mul(vec4(cameraViewMatrix.mul(vec4(positionGeometry, 0)).xyz, 1));
    skyMat.vertexNode = vec4(clip.xy, clip.w, clip.w);
    skyMat.fragmentNode = vec4(skyColor(u, varying(positionGeometry).normalize()), 1);
    this.sky = new T.Mesh(new T.SphereGeometry(1, 48, 24), skyMat);
    this.sky.frustumCulled = false;
    this.sky.name = "Sky";
    this.sky.renderOrder = 20;
    const sh = this.sun.shadow;
    this.sun.castShadow = true;
    const res = small ? 1024 : 2048;
    sh.mapSize.set(res, res);
    sh.normalBias = 0.035;
    sh.bias = -0.00015;
    sh.radius = 2.1;
    this.flash.position.set(-0.5, 1, -0.8);
    this.water = new T.Mesh(
      new T.PlaneGeometry(1, 1),
      new T.MeshStandardNodeMaterial({ name: "Water", color: 0x16515f, roughness: 0.137, metalness: 0.23 }),
    );
    this.water.name = "Water";
    this.water.rotation.x = -Math.PI / 2;
    this.water.receiveShadow = true;
    this.shoal.apply(this.water.material, this.uniforms);
    const g = new T.InstancedBufferGeometry();
    const quad = new T.PlaneGeometry(1, 1);
    g.setIndex(quad.index);
    for (const key of ["position", "uv"]) g.setAttribute(key, quad.attributes[key]);
    const pts = new Float32Array(3 * (small ? 2100 : 5600));
    let lcg = 77;
    for (let i = 0; i < pts.length; i++) {
      lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0;
      pts[i] = lcg / 4294967296;
    }
    g.instanceCount = pts.length / 3;
    g.setAttribute("seed", new T.InstancedBufferAttribute(pts, 3));
    const seed = attribute("seed", "vec3");
    const rel = (drift(seed, u.time, u.wind, this.rainMode, cameraPosition) as T.Node<"vec3">).toVar();
    const point = cameraPosition.add(rel);
    const mv = cameraViewMatrix.mul(vec4(point, 1));
    const z = mv.z.negate();
    const alpha = this.intensity.mul(rel.length().smoothstep(8, 16).oneMinus())
      .mul(z.smoothstep(.46, 2)).mul(seed.y.mul(.6).add(.3));
    const visible = varying(select(underRoof(this.rooms, point), 0, alpha));
    const size = screenDPR.mul(mix(11, 62, this.rainMode)).mul(seed.z.mul(.69).add(1))
      .div(z.max(1)).clamp(1, 22);
    const center = cameraProjectionMatrix.mul(mv);
    const shift = positionGeometry.xy.mul(size).mul(2).div(screenSize).mul(center.w);
    const drops = Object.assign(new T.NodeMaterial(), { transparent: true, depthWrite: false, fog: false });
    drops.vertexNode = vec4(center.xy.add(shift), center.zw);
    const coord = uv().flipY().sub(.5);
    const x = coord.x.add(coord.y.mul(u.wind).mul(.32)).mul(this.rainMode.mul(9).add(1));
    const falloff = vec2(x, coord.y).length().smoothstep(.08, .5).oneMinus();
    drops.fragmentNode = vec4(mix(vec3(.22, .33, .44), vec3(.97), u.day), falloff.mul(visible));
    this.weather = new T.Mesh(g, drops);
    this.weather.name = "Precipitation";
    this.weather.frustumCulled = false;
    this.weather.renderOrder = 40;
    scene.fog = this.fog;
    scene.add(this.sky, this.sun, this.sun.target, this.hemi, this.weather, this.flash, this.water);
  }
  sync(c: Climate, span: number, renderer: T.WebGPURenderer) {
    this.climate = { ...c };
    this.uniforms.skyScale.value = Math.max(720, span * 1.55);
    const s = sunState(c);
    this.state = s;
    const a = rad * (c.strikeBearing ?? 0);
    this.uniforms.stormDir.value.set(Math.sin(a), -Math.cos(a));
    this.flash.position.set(Math.sin(a), 0.77, -Math.cos(a));
    const u = this.uniforms;
    u.zenith.value.copy(s.zenith);
    u.horizon.value.copy(s.horizon);
    u.sunAxis.value.copy(s.direction);
    u.wind.value = c.wind;
    u.sunColor.value.copy(s.sunlight).multiplyScalar(s.strength * 0.56);
    u.day.value = s.day;
    u.stars.value = s.night;
    u.cloudCover.value = c.clouds;
    this.sun.color.copy(s.sunlight);
    this.sun.intensity = s.strength;
    this.hemi.color.copy(s.horizon).lerp(new T.Color(0.74, 0.85, 1), 0.46);
    this.hemi.groundColor.setHex(0x968979).lerp(colour(0x8394b2), c.snow);
    this.hemi.intensity = (0.92 + s.day * 0.15) * (0.94 + 0.32 * c.clouds);
    this.fog.color.copy(s.horizon);
    this.fog.density = s.density;
    this.scene.environmentIntensity = 0.57 + 0.02 * s.day;
    renderer.toneMappingExposure = c.exposure;
    this.water.scale.setScalar(span * 10);
    this.water.visible = c.water !== undefined;
    this.water.position.y = c.water ?? -1e4;
    this.rainMode.value = +(c.weather === "rain");
    this.intensity.value = c.precipitation;
  }
  // Lighting is recaptured after a scrub finishes. Keep sky, lamps and shadows live while dragging.
  capture(renderer: T.WebGPURenderer) {
    const stage = new T.Scene();
    const sky = this.sky.clone();
    stage.add(sky);
    // A transient must not remain baked into persistent reflections.
    const flash = this.uniforms.bolt;
    const value = flash.value;
    const clock = this.uniforms.time,
      prior = clock.value;
    // The static diffuse probe must not depend on asset load time or
    // UI debounce. Sharp sky and planar reflections use the live clock.
    clock.value = 0;
    flash.value = this.climate?.strikeCycle ? 0 : (this.climate?.strike ?? 0);
    const cube = new T.CubeRenderTarget(128, { type: T.HalfFloatType });
    const camera = new T.CubeCamera(0.1, 10, cube);
    const gen = new T.PMREMGenerator(renderer);
    try {
      camera.update(renderer, stage);
      const result = gen.fromCubemap(cube.texture);
      this.pmrem?.dispose();
      this.pmrem = result;
      this.scene.environment = result.texture;
    } finally {
      flash.value = value;
      clock.value = prior;
      cube.dispose();
      gen.dispose();
    }
  }
  pmrem?: T.RenderTarget;
  update(t: number, focus: T.Vector3, r: number, indoors: boolean, still: boolean) {
    if (!this.state || !this.climate) return;
    const c = this.climate,
      u = this.uniforms;
    u.time.value = t;
    const lightning = strokeLight(c.strike ?? 0, !!c.strikeCycle, t, still);
    this.flash.intensity = lightning * 2.8;
    u.bolt.value = lightning;
    this.weather.visible = c.weather !== "dry" && c.precipitation > 0;
    const cam = this.sun.shadow.camera;
    const radius = clamp(r, 20, 390),
      near = radius * 3 + 120;
    if (Math.abs(cam.right - radius) > 0.25) {
      Object.assign(cam, { near: 1, far: near * 2, left: -radius, right: radius, top: radius, bottom: -radius });
      cam.updateProjectionMatrix();
    }
    const px = (2 * cam.right) / this.sun.shadow.mapSize.x;
    this.sun.target.position
      .copy(focus)
      .multiplyScalar(1 / px)
      .round()
      .multiplyScalar(px);
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.state.direction, near);
    this.fog.density = this.state.density * (indoors ? 0.18 : 1);
  }
  dispose() {
    this.pmrem?.dispose();
    this.sun.shadow.dispose();
    this.windTexture.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.weather.geometry.dispose();
    this.weather.material.dispose();
    this.shoal.dispose();
    this.water.geometry.dispose();
    this.water.material.dispose();
  }
}
