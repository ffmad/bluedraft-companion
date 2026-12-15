// A terrain atlas cannot resolve near-field material frequencies or dynamic
// surface-weather interactions along a dolly. Evaluate terrain relief,
// swept tyre paths, shelter-entry thermal melt, wet-asphalt lamp reflections,
// and foliage wind flow on the actual Rust heightfield and instanced cover.
import * as T from "three/webgpu";
import {
  attribute,
  cameraPosition,
  float,
  ivec2,
  mrt,
  positionGeometry,
  positionLocal,
  positionWorld,
  screenCoordinate,
  texture,
  textureLoad,
  uniform,
  varying,
  vec2,
  vec4,
  wgslFn,
} from "three/tsl";
import { geometryFrom, TerrainShader, Materials } from "./surface.ts";
import { plantGeometry, scatterBuckets } from "./scatter.ts";
import {
  evaluateShelterCPU,
  evaluateWetLampReflections,
  lampUniforms,
  sampleShotTrack,
  setWetLamps,
  surfaceWeatherEnabled,
  vegetationWindWorld,
  WIND_DIR,
  type TrackTimeline,
  type WetLamp,
} from "./surfaceWeather.ts";
import type { Environment, V3 } from "./document.ts";
import { Field } from "./field.ts";
import { generate, type Kernel } from "./kernel.ts";

export interface SurfacePass {
  wasm: string;
  resources: Record<string, string>;
  amount: number;
  tracks?: TrackTimeline[];
}

export async function surfacePass(
  env: Environment,
  spec: SurfacePass,
  depth: T.DataTexture,
  width: number,
  height: number,
) {
  const binary = atob(spec.wasm),
    bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const data = new Field(generate(instance.exports as unknown as Kernel, JSON.stringify(env)));
  const ground = geometryFrom(data);
  const errors: string[] = [];
  const manager = T.DefaultLoadingManager;
  manager.setURLModifier((name) => {
    if (!Object.hasOwn(spec.resources, name)) throw Error("Missing environment texture " + name);
    return "data:image/webp;base64," + spec.resources[name];
  });
  const library = new Materials(
    () => {},
    (s) => errors.push(s),
  );
  const surface = new TerrainShader(library);
  await Promise.all(library.jobs);
  if (errors.length) throw Error(errors.join(" "));
  surface.sync(env);

  const lamps = lampUniforms();
  const pass = new T.Scene();
  // Attachment 0: terrain relief + depth match. Attachment 1: wet lamp specular + albedo delta.
  const target = new T.RenderTarget(width, height, {
    count: 2,
    type: T.HalfFloatType,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  });
  target.textures[0].name = "output";
  target.textures[1].name = "weather";
  const skyDir = uniform(new T.Vector3());
  const {
    surfaceColor,
    bump,
    sn,
    water,
    vSite,
    grain,
    hardMask,
    snow,
    rut,
    berm,
    scourDrift,
    shelter,
    swept,
  } = surface.surface;

  const hitDist = metricDistance(depth);
  const viewDist = vSite.distance(cameraPosition);
  const reliefOut = relief(hitDist, viewDist, surfaceColor, bump, sn, skyDir, water) as T.Node<"vec4">;

  // Dynamic wet-film mask strictly outside shelter (zero indoor leak!).
  // Use a separate smooth depth match (> 1 cm u16 quantization floor) so flat
  // grazing concrete aprons never show concentric centimetre quantization rings.
  const wetData = weatherMaskFn(
    hitDist,
    viewDist,
    shelter,
    swept,
    rut,
    berm,
    snow,
    hardMask,
    scourDrift,
    sn,
    surface.uniforms.snowpack,
    surface.uniforms.rain,
    surface.uniforms.enhanced,
  ) as T.Node<"vec4">;
  // wetData: x = wetFilmMask, y = wetRoughness, z = albedoMulDelta, w = activeExteriorMask
  const wetNormal = wetNormalFn(sn, bump, grain, swept.x) as T.Node<"vec3">;
  const wetSpec = evaluateWetLampReflections(
    lamps,
    vSite,
    wetNormal,
    cameraPosition,
    wetData.y,
    wetData.x,
  ) as T.Node<"vec3">;
  const weatherOut = vec4(wetSpec, wetData.z);

  const surfaceMrt = mrt({ output: reliefOut, weather: weatherOut });
  surfaceMrt.setClearColor("output", 0x000000, 0);
  surfaceMrt.setClearColor("weather", 0x000000, 0);
  const mat = new T.NodeMaterial();
  mat.fragmentNode = surfaceMrt;
  pass.add(new T.Mesh(ground, mat));

  // Lightweight instanced vegetation wind flow pass reusing exact scatter geometry.
  const vegScene = new T.Scene();
  const vegTarget = new T.RenderTarget(width, height, {
    type: T.HalfFloatType,
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  });
  const vegTime = uniform(0);
  const vegWind = uniform(env.stage.climate.wind);
  const vegRes = uniform(new T.Vector2(width, height));
  const vegVp = uniform(new T.Matrix4());
  const vegWindState = vec4(WIND_DIR[0], WIND_DIR[1], vegWind, vegTime);
  const ids = scatterBuckets(env, data);
  const f = data.instances;
  const obj = new T.Object3D();
  let plantCount = 0;
  for (let k = 5; k < ids.length; k++) {
    if (!ids[k].length) continue;
    const seed = (k + 31) * 36141;
    const kind = k < 8 ? 1 : 2;
    const geo = plantGeometry(seed, kind === 2);
    const rootXZ = new Float32Array(ids[k].length * 2);
    const windMeta = new Float32Array(ids[k].length * 4);
    const kindWeight = kind === 1 ? 1.0 : 4.2;
    ids[k].forEach((i, j) => {
      const sh = evaluateShelterCPU(
        env.stage.corridors,
        [f[i + 1], f[i + 2], f[i + 3]],
        env.stage.climate.wind,
        env.stage.climate.snow,
        env.stage.climate.wet,
      );
      rootXZ.set([f[i + 1], f[i + 3]], j * 2);
      windMeta.set([f[i + 4], f[i + 5], sh.windShield, kindWeight], j * 4);
    });
    geo.setAttribute("plantRoot", new T.InstancedBufferAttribute(rootXZ, 2));
    geo.setAttribute("plantWind", new T.InstancedBufferAttribute(windMeta, 4));
    const vegMat = new T.NodeMaterial();
    vegMat.side = T.DoubleSide;
    const deltaWorld = vegetationWindWorld(
      positionGeometry,
      attribute("plantRoot", "vec2"),
      attribute("plantWind", "vec4"),
      vegWindState,
      0.0,
    ) as T.Node<"vec3">;
    vegMat.positionNode = positionLocal.add(deltaWorld);
    const vWorldWind = varying(positionWorld);
    const vDelta = varying(deltaWorld);
    const vegDist = varying(positionWorld.distance(cameraPosition));
    vegMat.fragmentNode = vegFlowOutFn(vWorldWind, vDelta, vegDist, vegVp, vegRes);
    const mesh = new T.InstancedMesh(geo, vegMat, ids[k].length);
    ids[k].forEach((i, j) => {
      obj.position.set(f[i + 1], f[i + 2], f[i + 3]);
      obj.scale.setScalar(f[i + 4]);
      obj.rotation.set(0, f[i + 5], (f[i + 6] - 0.5) * 0.12);
      obj.updateMatrix();
      mesh.setMatrixAt(j, obj.matrix);
    });
    vegScene.add(mesh);
    plantCount += ids[k].length;
  }

  const enhanced = surfaceWeatherEnabled(env.stage.climate);
  const hasPlants = enhanced && plantCount > 0 && env.stage.climate.wind > 0.005;
  const timelines = spec.tracks ?? [];
  const clearZero = new T.Color(0, 0, 0);

  return {
    field: data,
    target,
    weatherTexture: target.textures[1],
    vegTexture: vegTarget.texture,
    hasPlants,
    enhanced,
    draw(
      renderer: T.WebGPURenderer,
      camera: T.Camera,
      time: number,
      axis: T.Vector3,
      actors?: Record<string, { translation: V3; scale?: number }>,
      activeLamps: WetLamp[] = [],
    ) {
      skyDir.value.copy(axis);
      surface.uniforms.clock.value = time;
      vegTime.value = time;
      vegVp.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      // Deterministically sample swept vehicle tracks strictly from immutable
      // timeline + current clock_s (bypassed cleanly when shaders.enabled === false).
      const track = enhanced && timelines.length ? sampleShotTrack(env, data, timelines, time, actors) : null;
      surface.setTrack(track);
      setWetLamps(lamps, enhanced ? activeLamps : []);

      const savedTarget = renderer.getRenderTarget();
      const savedMrt = renderer.getMRT();
      const savedClear = renderer.getClearColor(new T.Color());
      const savedAlpha = renderer.getClearAlpha();
      try {
        renderer.setClearColor(clearZero, 0);
        renderer.setMRT(surfaceMrt);
        renderer.setRenderTarget(target);
        renderer.render(pass, camera);

        renderer.setMRT(null);
        renderer.setRenderTarget(vegTarget);
        if (hasPlants) {
          renderer.render(vegScene, camera);
        } else {
          renderer.clear();
        }
      } finally {
        renderer.setClearColor(savedClear, savedAlpha);
        renderer.setMRT(savedMrt);
        renderer.setRenderTarget(savedTarget);
      }
    },
  };
}

// Jolteon's first-hit distance is an unsigned number of centimetres,
// with zero reserved for sky. No filtering across silhouette edges.
export function metricDistance(depth: T.DataTexture) {
  return float(textureLoad(depth, ivec2(screenCoordinate)) as unknown as T.Node<"uint">).mul(0.01);
}

const relief = wgslFn(`
fn terrainRelief(hit:f32, dist:f32, surfaceColor:vec3f, bump:vec3f, sn:vec3f, skyDir:vec3f, water:f32) -> vec4f {
  let delta=abs(dist-hit);
  let tolerance=.013+min(.135,.62*fwidth(dist));
  let matchDepth=1.-smoothstep(tolerance*.32,tolerance,delta);
  let lumaSurface=dot(surfaceColor,vec3f(.24,.64,.12));
  let slope=clamp(dot(bump-sn,skyDir),-.35,.35);
  // Log luma retains detail across ice, stone and damp soil.
  let signal=clamp(.77+.095*log2(.006+lumaSurface)+.21*slope,.02,.98);
  return vec4f(signal,matchDepth,1.-water,1.);
}`);

const weatherMaskFn = wgslFn(/* wgsl */ `
fn weatherMask(hit: f32, dist: f32, shelter: vec4f, swept: vec4f, rut: f32, berm: f32,
               snow: f32, hardMask: f32, scourDrift: f32, sn: vec3f,
               snowpack: f32, rain: f32, enhanced: f32) -> vec4f {
  if (enhanced < 0.5) {
    return vec4f(0.0, 0.35, 0.0, 0.0);
  }
  // Smooth terrain-depth gate above the 1 cm depth-buffer quantization floor
  // to eliminate concentric grazing-angle rings while still rejecting actors/walls.
  let delta = abs(dist - hit);
  let tolHi = 0.13 + min(0.18, 0.65 * fwidth(dist));
  let weatherMatch = select(0.0, 1.0 - smoothstep(0.032, tolHi, delta), hit > 0.005);
  // Strictly zero inside corridors/shelters and off-terrain pixels.
  let extMask = weatherMatch * (1.0 - shelter.x);
  if (extMask <= 0.001) {
    return vec4f(0.0, 0.35, 0.0, 0.0);
  }
  let meltHeat = shelter.y * (1.0 - shelter.x);
  let meltWet = shelter.z * (1.0 - shelter.x);
  let tread = swept.z * (1.0 - shelter.x);
  let center = swept.w * (1.0 - shelter.x);

  // 1. Swept tyre path darkening + compacted outer snow berm contrast (never double-paints snow).
  let rutDark = rut * (0.36 + 0.14 * tread) + center * 0.06;
  let snowPresence = smoothstep(0.10, 0.55, snowpack) * (1.0 - meltHeat * 0.88);
  let bermBright = berm * snowPresence * 0.11;

  // 2. Smooth shelter-entry thermal melt apron (darker damp/wet concrete transitioning outward).
  let meltDark = meltWet * 0.30 + meltHeat * 0.12 * smoothstep(0.0, 0.65, snowpack);

  // 3. Subtle windward rock scour contrast on steep exposed slopes (zero additive snow layer).
  let slopeMask = (1.0 - smoothstep(0.74, 0.94, sn.y)) * (1.0 - hardMask);
  let scourDark = max(0.0, -scourDrift) * slopeMask * 0.16;

  let mulDelta = clamp(-rutDark - meltDark - scourDark + bermBright, -0.50, 0.12) * extMask;

  // 4. Wet-asphalt film mask and roughness for physical GGX lamp reflections.
  let wetBudget = smoothstep(0.04, 0.38, snowpack + rain);
  let rutWet = rut * wetBudget * 0.96;
  let apronWet = meltWet * 0.90;
  let roadWet = rain * hardMask * (1.0 - snow * 0.85) * 0.34;
  let wetFilm = clamp(max(max(rutWet, apronWet), roadWet), 0.0, 1.0) * extMask;

  var wetRough = 0.25;
  wetRough = mix(wetRough, 0.155, clamp(apronWet, 0.0, 1.0));
  wetRough = mix(wetRough, 0.115, clamp(rutWet, 0.0, 1.0));
  return vec4f(wetFilm, wetRough, mulDelta, extMask);
}
`);

const wetNormalFn = wgslFn(/* wgsl */ `
fn wetNormal(sn: vec3f, bump: vec3f, grain: vec2f, rut: f32) -> vec3f {
  let micro = vec3f(grain.x * (0.14 + 0.10 * rut), 0.0, -grain.y * (0.14 + 0.10 * rut));
  return normalize(mix(sn, bump, 0.24) + micro);
}
`);

const vegFlowOutFn = wgslFn(/* wgsl */ `
fn vegFlowOut(worldWind: vec3f, delta: vec3f, vegDist: f32, vp: mat4x4f, res: vec2f) -> vec4f {
  let clipWind = vp * vec4f(worldWind, 1.0);
  let clipRest = vp * vec4f(worldWind - delta, 1.0);
  let ndcRest = clipRest.xy / max(0.0001, clipRest.w);
  let ndcWind = clipWind.xy / max(0.0001, clipWind.w);
  var flowPx = (ndcWind - ndcRest) * vec2f(0.5, -0.5) * res;
  let mag = length(flowPx);
  if (mag > 3.5) {
    flowPx = flowPx * (3.5 / mag);
  }
  return vec4f(flowPx.x, flowPx.y, vegDist, 1.0);
}
`);

const recover = wgslFn(`
fn groundDetail(src:vec3f, pos:vec2f, reliefMap:texture_2d<f32>, restore:f32) -> vec3f {
  let c=textureLoad(reliefMap,vec2i(pos),0).rgb;
  if (restore<=0. || c.g<=.001 || c.b<=.001) { return src; }
  let size=vec2i(textureDimensions(reliefMap));
  var detail=0.;
  for (var i=0; i<8; i++) {
    let theta=f32(i)*2.4;
    let d=vec2f(cos(theta),-sin(theta))*(1.4+.57*f32(i));
    let s=textureLoad(reliefMap,clamp(vec2i(pos+d),vec2i(0),size-1),0).rgb;
    detail+=clamp(c.r-s.r,-.095,.095)*s.g*s.b;
  }
  return src*exp2(clamp(detail*1.25,-.62,.58)*restore*c.g*c.b);
}`);

const vegAdvectFn = wgslFn(/* wgsl */ `
fn vegAdvect(pos: vec2f, plateTex: texture_2d<f32>, depthTex: texture_2d<u32>,
             vegTex: texture_2d<f32>, enabled: f32) -> vec3f {
  let px = vec2i(pos);
  let base = textureLoad(plateTex, px, 0).rgb;
  if (enabled < 0.5) { return base; }
  let size = vec2i(textureDimensions(plateTex));
  let dHere = f32(textureLoad(depthTex, px, 0).r) * 0.01;
  let zHere = select(dHere, 1.0e5, dHere <= 0.001);
  let v = textureLoad(vegTex, px, 0);

  // Case 1: Swaying vegetation crown occupies this pixel and is not behind a foreground object.
  if (v.w > 0.5 && v.z > 0.05 && zHere >= v.z - 1.6) {
    let flow = v.xy;
    if (dot(flow, flow) < 0.0025) { return base; }
    let srcCoord = pos - flow - vec2f(0.5, 0.5);
    let baseI = vec2i(floor(srcCoord));
    let frac = fract(srcCoord);
    var acc = vec3f(0.0);
    var wSum = 0.0;
    for (var oy = 0; oy <= 1; oy++) {
      for (var ox = 0; ox <= 1; ox++) {
        let sp = clamp(baseI + vec2i(ox, oy), vec2i(0), size - 1);
        let ds = f32(textureLoad(depthTex, sp, 0).r) * 0.01;
        let zs = select(ds, 1.0e5, ds <= 0.001);
        if (abs(zs - v.z) < 2.6) {
          let wx = select(1.0 - frac.x, frac.x, ox == 1);
          let wy = select(1.0 - frac.y, frac.y, oy == 1);
          let wt = wx * wy;
          acc += textureLoad(plateTex, sp, 0).rgb * wt;
          wSum += wt;
        }
      }
    }
    if (wSum > 0.05) {
      return acc / wSum;
    }
    return base;
  }

  // Case 2: Trailing edge uncovered as foliage moved away -> cleanly reveal adjacent background.
  if (v.w < 0.5 && dHere > 0.05) {
    for (var k = 0; k < 4; k++) {
      var off = vec2i(2, 0);
      if (k == 1) { off = vec2i(-2, 0); }
      else if (k == 2) { off = vec2i(0, 2); }
      else if (k == 3) { off = vec2i(0, -2); }
      let np = clamp(px + off, vec2i(0), size - 1);
      let vn = textureLoad(vegTex, np, 0);
      if (vn.w > 0.5 && abs(zHere - vn.z) < 2.2) {
        let origin = vec2f(np) + vec2f(0.5) - vn.xy;
        if (length(origin - pos) < 1.8 && dot(vn.xy, vn.xy) > 0.16) {
          let bgPx = clamp(vec2i(pos - vn.xy * 1.25), vec2i(0), size - 1);
          let dBg = f32(textureLoad(depthTex, bgPx, 0).r) * 0.01;
          let zBg = select(dBg, 1.0e5, dBg <= 0.001);
          if (zBg > zHere + 1.2) {
            return textureLoad(plateTex, bgPx, 0).rgb;
          }
        }
      }
    }
  }
  return base;
}
`);

const applyWeatherFn = wgslFn(/* wgsl */ `
fn applyWeatherDelta(src: vec3f, pos: vec2f, reliefMap: texture_2d<f32>, weatherMap: texture_2d<f32>) -> vec3f {
  // Double-guard against non-terrain pixels (corridor interior, truck, walls, sky).
  let matchDepth = textureLoad(reliefMap, vec2i(pos), 0).g;
  if (matchDepth <= 0.001) {
    return src;
  }
  let w = textureLoad(weatherMap, vec2i(pos), 0);
  let mulDelta = w.w;
  let specAdd = w.rgb;
  if (abs(mulDelta) <= 0.0005 && dot(specAdd, specAdd) <= 0.000001) {
    return src;
  }
  let luma = dot(src, vec3f(0.2126, 0.7152, 0.0722));
  // Preserve existing strong lamp specular glints (taillights / threshold pools)
  // when darkening wet diffuse asphalt beneath them.
  let maxC = max(src.r, max(src.g, src.b));
  let minC = min(src.r, min(src.g, src.b));
  let lampGlint = clamp(smoothstep(0.14, 0.48, maxC - minC) + smoothstep(0.58, 1.0, luma) * 0.42, 0.0, 0.72);
  let effMul = select(mulDelta, mulDelta * (1.0 - lampGlint), mulDelta < 0.0);
  let wetAmt = clamp(-effMul, 0.0, 0.65);
  // Wet surfaces deepen chroma slightly via internal reflection in the water film.
  let saturated = mix(vec3f(luma), src, 1.0 + wetAmt * 0.24);
  let modulated = max(vec3f(0.0), saturated * (1.0 + effMul));
  return modulated + specAdd;
}
`);

export function recoverDetail(src: T.Node<"vec3">, reliefMap: T.Texture, amount: number) {
  return recover(src, screenCoordinate, texture(reliefMap), amount) as T.Node<"vec3">;
}

export function applyVegetationWind(
  plateTex: T.Texture,
  depthTex: T.DataTexture,
  vegMap: T.Texture,
  enabled: boolean,
) {
  return vegAdvectFn(
    screenCoordinate,
    texture(plateTex),
    texture(depthTex),
    texture(vegMap),
    enabled ? 1 : 0,
  ) as T.Node<"vec3">;
}

export function applySurfaceWeather(src: T.Node<"vec3">, reliefMap: T.Texture, weatherMap: T.Texture) {
  return applyWeatherFn(src, screenCoordinate, texture(reliefMap), texture(weatherMap)) as T.Node<"vec3">;
}
