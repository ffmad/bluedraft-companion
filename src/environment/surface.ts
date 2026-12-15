import * as T from "three/webgpu";
import {
  attribute, cameraPosition, cameraViewMatrix, normalGeometry, output, positionGeometry,
  texture, uniform, varying, vec4, wgslFn,
} from "three/tsl";
import { channels4, noise } from "./noise.ts";
import { roomShapes, setRooms } from "./air.ts";
import {
  evaluateShelter,
  evaluateSweptTrack,
  setTrack,
  surfaceWeatherEnabled,
  trackUniforms,
  WIND_DIR,
  windVector,
  type SweptTrack,
} from "./surfaceWeather.ts";
import type { Field } from "./field.ts";
import type { Environment } from "./document.ts";

export class Materials {
  textures = new Map<string, T.Texture>();
  jobs: Promise<void>[] = [];
  private update: () => void;
  private report: (s: string) => void;
  constructor(update: () => void, report: (s: string) => void) {
    this.update = update;
    this.report = report;
  }
  get(name: string, channel = "albedo_delit") {
    const key = name + "/" + channel;
    if (!this.textures.has(key)) {
      let done!: () => void;
      this.jobs.push(new Promise<void>((resolve) => (done = resolve)));
      const texture = new T.TextureLoader().load(
        "/environment/" + key + ".webp",
        () => {
          this.update();
          done();
        },
        undefined,
        () => {
          this.report("Missing surface texture " + key);
          done();
        },
      );
      if (channel === "albedo_delit") texture.colorSpace = T.SRGBColorSpace;
      texture.wrapS = texture.wrapT = T.RepeatWrapping;
      texture.name = key;
      texture.anisotropy = 4;
      this.textures.set(key, texture);
    }
    return this.textures.get(key)!;
  }
  stone(name: string, paint: number, roughness = 0.84) {
    const mat = new T.MeshStandardMaterial({
      color: paint,
      roughness,
      metalness: 0,
      map: this.get(name),
      normalMap: this.get(name, "normal"),
      normalScale: new T.Vector2(0.58, 0.58),
    });
    return mat;
  }
  dispose() {
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
  }
}

export function geometryFrom(field: Field) {
  const { n, grid } = field,
    geo = new T.BufferGeometry(),
    position = new Float32Array(3 * n * n),
    uv = new Float32Array(2 * n * n);
  for (let i = 0; i < n * n; i++) {
    const u = (i % n) / (n - 1),
      v = Math.floor(i / n) / (n - 1);
    position[i * 3] = (u - 0.5) * field.span;
    position[i * 3 + 1] = grid[i * 12];
    position[i * 3 + 2] = (v - 0.5) * field.span;
    uv[i * 2] = u;
    uv[i * 2 + 1] = 1 - v;
  }
  const full = new T.InterleavedBuffer(grid, 12);
  geo.setAttribute("position", new T.BufferAttribute(position, 3));
  geo.setAttribute("uv", new T.BufferAttribute(uv, 2));
  geo.setAttribute("roadData", new T.InterleavedBufferAttribute(full, 4, 1));
  geo.setAttribute("paintData", new T.InterleavedBufferAttribute(full, 4, 5));
  geo.setAttribute("concavity", new T.InterleavedBufferAttribute(full, 1, 11));
  geo.setIndex(new T.BufferAttribute(field.triangles(), 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}

// A single evaluation produces the PBR channels, wet-film data, and physical
// surface-weather masks (slope/wind/shelter snow, thermal entry melt, swept tracks).
// Return the channels as columns to keep a single shared WGSL call in TSL.
const geology = wgslFn(/* wgsl */ `
fn geology(vSite: vec3f, sn: vec3f, vRoad: vec4f, vUse: vec4f, vPaint: vec4f, vConcave: f32,
           dist: f32, floorLevel: f32, groundSpan: f32, snowpack: f32, rain: f32, clock: f32,
           windState: vec3f, shelter: vec4f, swept: vec4f, enhanced: f32,
           asphalt: texture_2d<f32>, asphaltN: texture_2d<f32>, stone: texture_2d<f32>,
           stoneN: texture_2d<f32>, pitted: texture_2d<f32>, tile: sampler) -> mat4x4f {
  let xz = vSite.xz;
  let closeUp = 1. - smoothstep(30., 135., dist);
  let heightBand = (vSite.y - floorLevel) / max(groundSpan, 5.);
  var weights = pow(abs(sn), vec3f(5.));
  weights /= max(.0001, dot(weights, vec3f(1.)));
  let large = ridgeNoise(xz * .092 + sn.xz * .52);
  let rockUv = vSite * vec3f(.178, .299, .178) + vec3f(large * .14);
  let stoneTex = triMix(stone, tile, rockUv, weights);
  let rockN = triMix(stoneN, tile, rockUv, weights) * 2. - vec3f(1.);
  let raw = textureSample(pitted, tile, xz * .593).rgb;
  let paving = textureSample(asphalt, tile, xz * .83).rgb;
  let normalTex = textureSample(asphaltN, tile, xz * .83).rgb * 2. - vec3f(1.);
  let micro = sNoise(xz * 5.87) * .4 + sNoise(vSite.xz * 1.9 + vec2f(vSite.y * .81)) * .6;
  let facets = ridgeNoise(xz * vec2f(.45, .83) + vSite.y * vec2f(.83, 1.53));
  let crag = smoothstep(.22, .83, 1.0 - sn.y + .67 * facets - .09);
  let bedding = vec2f(.072 * vSite.x - .11 * vSite.z, .31 * vSite.y + .14 * vSite.x + .21 * vSite.z);
  let fold = ridgeNoise(bedding * 1.9 + vec2f(.88 * large));
  let ledge = smoothstep(.4, .7, fold + .37 * facets - .16);
  let luma = dot(stoneTex, vec3f(.31, .56, .13));
  let gravel = mix(vec3f(.083, .075, .062), vec3f(.21, .173, .134), facets) * (.54 + raw.g * 1.25 + micro * .17);
  let ferns = mix(vec3f(.093, .093, .052), vec3f(.13, .139, .069), micro);
  let meadow = smoothstep(.76, .995, sn.y) * smoothstep(.4, .74, large + micro * .16);
  let soil = mix(gravel, ferns, meadow);
  var granite = mix(vec3f(luma) * vec3f(.86, .89, .94), stoneTex, .37 - .29 * snowpack);
  granite *= mix(.34, 1.37, large) * (.18 + 1.17 * facets) * (.39 + .65 * ledge + .57 * micro);
  granite = mix(granite, granite * vec3f(.53, .49, .48), .49 * (1. - ledge));
  // Sheared bedding planes and cross joints break up the tiled rock. All
  // frequencies are in metres and use the same filtering in the atlas bake.
  let strata = bedding.y * 3.43 + .81 * large + .19 * facets;
  let joint = bedding.x * 6.6 - .31 * bedding.y + .29 * fold;
  let cleft = abs(fract(strata) - .5);
  let split = abs(fract(joint) - .5);
  var fissure = (1. - smoothstep(.012, .056 + fwidth(strata), cleft)) * (1. - smoothstep(.09, .39, fwidth(strata)));
  fissure += .65 * (1. - smoothstep(.02, .077 + fwidth(joint), split)) * smoothstep(.43, .74, facets) * (1. - smoothstep(.1, .4, fwidth(joint)));
  let vein = smoothstep(.26, .46, cleft) * smoothstep(.51, .75, fold + .24 * large);
  granite *= mix(vec3f(1.), vec3f(1.34, 1.23, 1.14), vein) * (1. - .38 * fissure);
  let rockFactor = mix(crag, 1., vPaint.x) * (1. - vPaint.y);
  var ground = mix(soil, granite, rockFactor);
  ground *= .77 + .41 * large;

  let road = vUse.x;
  let trail = vUse.y;
  let stream = vUse.z;
  let plaza = vUse.w;
  let asphaltFactor = min(road + plaza, 1.);
  let edge = vRoad.x + (facets - .5) * .59 + (micro - .5) * .32;
  let inside = 1. - smoothstep(-.19, .08, edge);
  let shoulder = 1. - smoothstep(-.04, 1.6, edge);
  let hardMask = inside * asphaltFactor;

  // A (Original) bypass when climate.shaders.enabled == false: keep authored
  // snowpack, wet and older terrain controls intact with zero added P1 weather.
  if (enhanced < .5) {
    let tire = 1. - smoothstep(.075, .385, abs(abs(vRoad.y) - 1.14 + (large - .5) * .36));
    let streak = sNoise(vec2f(vRoad.y * 18., vRoad.z * .29)) * .34 + .66;
    let track = clamp(tire * streak + .14 * sNoise(vec2f(vRoad.y * 5.3, vRoad.z * .31)), 0., 1.);
    let lateral = abs(vRoad.y) - 1.14 + (large - .5) * .36;
    let stride = vRoad.z * 3.8 + abs(lateral) * 1.64 + .38 * step(0., lateral);
    let contact = road * inside * track * (1. - smoothstep(.16, .31, abs(lateral)));
    let tread = contact * (1. - smoothstep(.09, .41, fwidth(stride))) * (1. - smoothstep(.14, .26 + fwidth(stride), abs(fract(stride) - .5)));
    let berm = road * smoothstep(-.65, .13, edge) * (1. - smoothstep(.17, 1.32, edge)) * (.65 + .35 * streak);
    var pitch = mix(vec3f(.104, .11, .117), paving, .72) * (.49 + .49 * large + .22 * facets);
    pitch *= 1. - track * .37 - .115 * tread;
    var apron = raw * vec3f(.52, .545, .578) * (.58 + large * .68);
    let joints = min(abs(fract(xz.x * .28 + .5) - .5), abs(fract(xz.y * .28 + .5) - .5));
    apron *= 1. - .32 * (1. - smoothstep(.001, .006 + fwidth(joints), joints)) * closeUp;
    var pavingColor = mix(pitch, apron, plaza);
    var roadMark = (1. - smoothstep(.026, .073 + fwidth(vRoad.x), abs(vRoad.x + .31))) * road;
    roadMark *= smoothstep(.26, .73, micro + .3 * facets) * smoothstep(0., .6, closeUp);
    pavingColor = mix(pavingColor, vec3f(.52, .458, .298), roadMark * .64);
    ground = mix(ground, gravel, shoulder * .54);
    ground = mix(ground, soil * (.91 - track * .44), trail * inside);
    ground = mix(ground, pavingColor, hardMask);
    ground *= 1. - (1. - vConcave) * .55;
    let windfield = ridgeNoise(vSite.xz * vec2f(.18, .12) + vec2f(vSite.y * .39));
    let blown = ridgeNoise(vSite.xz * vec2f(.64, 3.84) + vec2f(-.67, .82) * windfield + vec2f(vSite.y * .42));
    let drift = (blown - .51) * .24 + (windfield - .45) * .34 + .59 * (1. - vConcave);
    let angleSnow = sn.y + large * .24 + facets * .21 + micro * .087 - (1. - sn.y) * .38 + drift + ledge * .087;
    var snow = smoothstep(1.324, 1.464, angleSnow + snowpack * .93 - .39 + heightBand * .44);
    snow *= smoothstep(.02, .2, snowpack);
    let snowEdge = smoothstep(-.48, .36, edge + facets * .37 + micro * .28 + 1.73 * drift + (windfield - .5) * .86);
    let plowed = mix(.025, .001, track) + smoothstep(.56, .79, .57 * facets + .21 * micro + .27 * blown + .12 * (windfield - .5)) * .39 * (1. - track * .9);
    snow *= mix(1., mix(plowed, 1., snowEdge), clamp(asphaltFactor + trail * .55, 0., 1.));
    let ridge = berm * smoothstep(.29, .71, blown * .4 + windfield * .35 + facets * .38);
    snow = max(snow, ridge * smoothstep(.07, .6, snowpack)) * (1. - .79 * tread);
    snow = mix(snow * (1. - vPaint.x) * (1. - vPaint.y) * (1. - vPaint.w), 1., vPaint.z);
    let puddle = rain * smoothstep(.922, .997, sn.y) * smoothstep(.17, .64, large * .5 + facets * .29 + .13 * micro + .2 * track);
    let water = max(stream * inside, vPaint.w);
    let wetness = max(water, mix(puddle, rain * (.59 + .21 * micro + .2 * track), hardMask * .67)) * (1. - snow);
    let ripple = sNoise(xz * vec2f(.78, 5.4) + vec2f(.41, .7) * clock);
    var wetBase = mix(ground, vec3f(.029, .087, .092) * (.38 + ripple * .5), water);
    wetBase *= 1. - .53 * wetness;
    var powder = mix(vec3f(.51, .59, .69), vec3f(.91, .956, 1.), .28 * facets + .24 * micro + .19 * large + .29 * windfield);
    powder *= .77 + .25 * blown + .21 * ledge + .12 * micro;
    let crust = smoothstep(.56, .84, blown * .53 + facets * .36 + micro * .22);
    powder *= (1. - .093 * crust) * (1. - .24 * berm + .33 * ridge);
    powder = mix(powder, vec3f(.23, .246, .271), .55 * berm * micro);
    let surfaceColor = mix(wetBase, powder, snow) * vConcave;
    var surfaceRough = mix(mix(.91, .716, hardMask), .098, wetness);
    surfaceRough = clamp(surfaceRough - .14 * tread * rain + .11 * ridge, .075, 1.);
    var grain = mix(rockN.xy * mix(.18, .61, rockFactor), normalTex.xy * .46, hardMask);
    grain = mix(grain, (normalTex.xy * .22 + rockN.xy * .135 + vec2f(.04, .12) * (blown - .45) + vec2f(0., .06) * crust), snow) * mix(1., .14, wetness);
    grain += vec2f(.11, -.12) * rockFactor * fissure * (1. - snow) * (1. - hardMask);
    grain += vec2f(.053, .091) * ridge * blown - vec2f(.032, .075) * tread;
    grain += water * vec2f(.02 * sin(21. * ripple), .064 * (ripple - .5));
    let bump = normalize(sn + vec3f(grain.x, 0., -grain.y) + vec3f(0., grain.x, grain.y) * weights.x + vec3f(grain.x, grain.y, 0.) * weights.z);
    return mat4x4f(
      vec4f(surfaceColor, surfaceRough),
      vec4f(bump, wetness),
      vec4f(grain, water, hardMask),
      vec4f(snow, 0., 0., 0.),
    );
  }

  // Shelter masks: .x = inside corridor (zero exterior snow/weather),
  // .y = doorway melt heat, .z = doorway meltwater wetness, .w = wind shield.
  let openAir = 1. - shelter.x;
  let meltHeat = shelter.y * openAir;
  let meltWet = shelter.z * openAir;

  // Dynamic swept tyre tracks from real actor trajectory (zero inside shelter).
  let rutActive = swept.x * openAir;
  let bermSwept = swept.y * openAir;
  let treadActive = swept.z * openAir;
  let centerActive = swept.w * openAir;
  let roadWear = .11 * sNoise(vec2f(vRoad.y * 5.3, vRoad.z * .31)) * road * inside;
  let track = clamp(rutActive + roadWear, 0., 1.);
  let berm = road * smoothstep(-.65, .13, edge) * (1. - smoothstep(.17, 1.32, edge)) * (.68 + .32 * micro);

  var pitch = mix(vec3f(.104, .11, .117), paving, .72) * (.49 + .49 * large + .22 * facets);
  pitch *= 1. - rutActive * .42 - treadActive * .14 - roadWear * .18;
  var apron = raw * vec3f(.52, .545, .578) * (.58 + large * .68);
  let joints = min(abs(fract(xz.x * .28 + .5) - .5), abs(fract(xz.y * .28 + .5) - .5));
  apron *= 1. - .32 * (1. - smoothstep(.001, .006 + fwidth(joints), joints)) * closeUp;
  apron *= 1. - rutActive * .38 - treadActive * .12;
  var pavingColor = mix(pitch, apron, plaza);
  var roadMark = (1. - smoothstep(.026, .073 + fwidth(vRoad.x), abs(vRoad.x + .31))) * road;
  roadMark *= smoothstep(.26, .73, micro + .3 * facets) * smoothstep(0., .6, closeUp);
  pavingColor = mix(pavingColor, vec3f(.52, .458, .298), roadMark * .64);

  ground = mix(ground, gravel, shoulder * .54);
  ground = mix(ground, soil * (.91 - rutActive * .44), trail * inside);
  ground = mix(ground, pavingColor, hardMask);
  ground *= 1. - (1. - vConcave) * .55;

  // Wind-aligned snow drift field + windward scour vs leeward accumulation.
  let wDir = windState.xy;
  let wPerp = vec2f(-wDir.y, wDir.x);
  let wAlong = dot(xz, wDir);
  let wCross = dot(xz, wPerp);
  let exposure = windState.z * (1. - shelter.w);
  let windfield = ridgeNoise(vec2f(wAlong * .15, wCross * .13) + vec2f(vSite.y * .39));
  let blown = ridgeNoise(vec2f(wAlong * .64, wCross * 3.55) + vec2f(-.67, .82) * windfield + vec2f(vSite.y * .42));
  let horiz = length(sn.xz);
  let facing = dot(sn.xz, wDir);
  let scour = max(0., -facing) * smoothstep(.06, .52, horiz) * exposure;
  let leeDrift = max(0., facing) * smoothstep(.05, .48, horiz) * exposure;
  let scourDrift = leeDrift - scour;
  let windBias = leeDrift * .44 - scour * .52;

  let drift = (blown - .51) * (.22 + .18 * exposure) + (windfield - .45) * .34
    + .59 * (1. - vConcave) + windBias;
  let angleSnow = sn.y + large * .24 + facets * .21 + micro * .087 - (1. - sn.y) * .38 + drift + ledge * .087;
  var snow = smoothstep(1.324, 1.464, angleSnow + snowpack * .93 - .39 + heightBand * .44);
  snow *= smoothstep(.02, .2, snowpack);

  let snowEdge = smoothstep(-.48, .36, edge + facets * .37 + micro * .28 + 1.73 * drift + (windfield - .5) * .86);
  let plowed = mix(.055, .001, rutActive)
    + smoothstep(.54, .79, .57 * facets + .21 * micro + .27 * blown + .12 * (windfield - .5))
      * .41 * (1. - rutActive * .94) * (1. - centerActive * .28);
  snow *= mix(1., mix(plowed, 1., snowEdge), clamp(asphaltFactor + trail * .55, 0., 1.));

  let ridge = berm * smoothstep(.29, .71, blown * .4 + windfield * .35 + facets * .38);
  let trackRidge = bermSwept * smoothstep(.18, .68, blown * .45 + facets * .35 + micro * .25)
    * smoothstep(.08, .55, snowpack) * (1. - meltHeat * .85);
  snow = max(snow, max(ridge, trackRidge * .78) * smoothstep(.07, .6, snowpack)) * (1. - .86 * rutActive) * (1. - .42 * treadActive);
  snow = mix(snow * (1. - vPaint.x) * (1. - vPaint.y) * (1. - vPaint.w), 1., vPaint.z);

  // Strict shelter exclusion (zero indoor snow leak) + smooth entry heat melt.
  snow *= openAir * (1. - meltHeat * .95);

  let puddle = rain * smoothstep(.922, .997, sn.y)
    * smoothstep(.17, .64, large * .5 + facets * .29 + .13 * micro + .22 * track);
  let water = max(stream * inside, vPaint.w);
  let trackWet = rutActive * smoothstep(.06, .48, snowpack + rain) * .84;
  let surfaceWetBase = max(
    water,
    max(
      mix(puddle, rain * (.59 + .21 * micro + .22 * track), hardMask * .67),
      max(trackWet, meltWet * .90),
    ),
  );
  let wetness = clamp(surfaceWetBase * (1. - snow) * openAir, 0., 1.);

  let ripple = sNoise(xz * vec2f(.78, 5.4) + vec2f(.41, .7) * clock);
  var wetBase = mix(ground, vec3f(.029, .087, .092) * (.38 + ripple * .5), water);
  wetBase *= 1. - .53 * wetness;

  var powder = mix(vec3f(.51, .59, .69), vec3f(.91, .956, 1.), .28 * facets + .24 * micro + .19 * large + .29 * windfield);
  powder *= .77 + .25 * blown + .21 * ledge + .12 * micro + .08 * clamp(leeDrift, 0., 1.);
  let crust = smoothstep(.56, .84, blown * .53 + facets * .36 + micro * .22);
  powder *= (1. - .093 * crust) * (1. - .24 * berm + .33 * ridge + .18 * trackRidge);
  powder = mix(powder, vec3f(.23, .246, .271), .55 * berm * micro);
  let surfaceColor = mix(wetBase, powder, snow) * vConcave;

  var surfaceRough = mix(mix(.91, .716, hardMask), .092, wetness);
  surfaceRough = clamp(surfaceRough - .14 * treadActive * max(rain, trackWet) + .11 * max(ridge, trackRidge), .072, 1.);

  var grain = mix(rockN.xy * mix(.18, .61, rockFactor), normalTex.xy * .46, hardMask);
  grain = mix(grain, (normalTex.xy * .22 + rockN.xy * .135 + vec2f(.04, .12) * (blown - .45) + vec2f(0., .06) * crust), snow)
    * mix(1., .14, wetness);
  grain += vec2f(.11, -.12) * rockFactor * fissure * (1. - snow) * (1. - hardMask);
  grain += vec2f(.053, .091) * max(ridge, trackRidge) * blown - vec2f(.038, .082) * treadActive;
  grain += water * vec2f(.02 * sin(21. * ripple), .064 * (ripple - .5));
  let bump = normalize(sn + vec3f(grain.x, 0., -grain.y) + vec3f(0., grain.x, grain.y) * weights.x + vec3f(grain.x, grain.y, 0.) * weights.z);

  return mat4x4f(
    vec4f(surfaceColor, surfaceRough),
    vec4f(bump, wetness),
    vec4f(grain, water, hardMask),
    vec4f(snow, rutActive, trackRidge, scourDrift),
  );
}
fn triMix(tex: texture_2d<f32>, tile: sampler, p: vec3f, w: vec3f) -> vec3f {
  return textureSample(tex, tile, p.zy).rgb * w.x +
         textureSample(tex, tile, p.xz).rgb * w.y +
         textureSample(tex, tile, p.xy).rgb * w.z;
}
`, [noise]);

function terrainUniforms(m: Materials) {
  return {
    ...roomShapes(),
    ...trackUniforms(),
    asphalt: texture(m.get("worn_gray_asphalt")),
    asphaltN: texture(m.get("worn_gray_asphalt", "normal")),
    stone: texture(m.get("sandstone_canyon_strata")),
    stoneN: texture(m.get("sandstone_canyon_strata", "normal")),
    pitted: texture(m.get("raw_pitted_concrete")),
    floorLevel: uniform(0),
    groundSpan: uniform(256),
    snowpack: uniform(0),
    rain: uniform(0),
    clock: uniform(0),
    windState: uniform(new T.Vector3(WIND_DIR[0], WIND_DIR[1], 0)),
    enhanced: uniform(1),
    ink: uniform(new T.Color(0x78e2fa)),
    brush: uniform(new T.Vector4(0, 0, 0, 0)),
  };
}

export function evaluateSurface(u: ReturnType<typeof terrainUniforms>, atlas = false) {
  const vSite = varying(positionGeometry);
  const sn = varying(normalGeometry).normalize();
  const road = attribute("roadData", "vec4");
  // Interpolate four weights, never the categorical id. Otherwise a road
  // meeting a pad paints a false path and a wet stream between them.
  const uses = varying(vec4(road.w).sub(vec4(1, 2, 3, 4)).abs().step(0.5).oneMinus());
  const shelter = evaluateShelter(u, vSite, u.windState, u.snowpack.add(u.rain));
  // Omit time-varying swept vehicle tracks during static atlas export so a
  // moving actor never gets baked statically into site.glb.
  const swept = atlas ? vec4(0, 0, 0, 0) : evaluateSweptTrack(u, vSite.xz);
  const result = channels4(geology({
    vSite,
    sn,
    vRoad: varying(road),
    vUse: uses,
    vPaint: varying(attribute("paintData", "vec4")),
    vConcave: varying(attribute("concavity", "float")),
    dist: atlas ? 0 : vSite.distance(cameraPosition),
    floorLevel: u.floorLevel,
    groundSpan: u.groundSpan,
    snowpack: u.snowpack,
    rain: u.rain,
    clock: u.clock,
    windState: u.windState,
    shelter,
    swept,
    enhanced: u.enhanced,
    asphalt: u.asphalt,
    asphaltN: u.asphaltN,
    stone: u.stone,
    stoneN: u.stoneN,
    pitted: u.pitted,
    tile: u.asphalt,
  }));
  const base = result[0],
    relief = result[1],
    film = result[2],
    weather = result[3];
  return {
    vSite,
    sn,
    surfaceColor: base.rgb,
    surfaceRough: base.w,
    bump: relief.xyz,
    wetness: relief.w,
    grain: film.xy,
    water: film.z,
    hardMask: film.w,
    snow: weather.x,
    rut: weather.y,
    berm: weather.z,
    scourDrift: weather.w,
    shelter,
    swept,
  };
}

const brushOverlay = wgslFn(/* wgsl */ `
fn brushOverlay(lit: vec4f, xz: vec2f, brush: vec4f, ink: vec3f) -> vec4f {
  let d = length(xz - brush.xy) - brush.z;
  let aa = max(fwidth(d) * 1.45, .015);
  let ring = 1. - smoothstep(0., aa, abs(d));
  let fill = .125 * (1. - smoothstep(-max(.0001, brush.z), 0., d));
  return vec4f(mix(lit.rgb, ink * 2., max(ring, fill) * brush.w), lit.a);
}
`);

export class TerrainShader {
  material = new T.MeshStandardNodeMaterial({ name: "Geology", roughness: 1, metalness: 0 });
  uniforms: ReturnType<typeof terrainUniforms>;
  surface: ReturnType<typeof evaluateSurface>;
  constructor(m: Materials) {
    const u = (this.uniforms = terrainUniforms(m));
    const s = (this.surface = evaluateSurface(u));
    this.material.colorNode = s.surfaceColor;
    this.material.roughnessNode = s.surfaceRough;
    this.material.normalNode = cameraViewMatrix.mul(vec4(s.bump, 0)).xyz.normalize();
    this.material.outputNode = brushOverlay({ lit: output, xz: s.vSite.xz, brush: u.brush, ink: u.ink });
  }
  sync(d: Environment) {
    const u = this.uniforms;
    const on = surfaceWeatherEnabled(d.stage.climate);
    u.floorLevel.value = d.terrain.datum;
    u.groundSpan.value = d.terrain.span;
    u.snowpack.value = d.stage.climate.snow;
    u.rain.value = d.stage.climate.wet;
    u.windState.value.set(...windVector(d.stage.climate.wind));
    u.enhanced.value = on ? 1 : 0;
    setRooms(u, on ? d.stage.corridors : []);
    if (!on) setTrack(u, null);
  }
  setTrack(track: SweptTrack | null | undefined) {
    setTrack(this.uniforms, track);
  }
  cursor(x: number, z: number, r: number, colour = 0x5eddfa) {
    this.uniforms.brush.value.set(x, z, r, r > 0 ? 1 : 0);
    this.uniforms.ink.value.setHex(colour);
  }
  dispose() {
    this.material.dispose();
  }
}
