import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as T from "three/webgpu";
import { starter } from "../src/environment/document.ts";
import { Field } from "../src/environment/field.ts";
import { generate } from "../src/environment/kernel.ts";
import { TerrainShader, evaluateSurface } from "../src/environment/surface.ts";
import { scattering } from "../src/environment/scatter.ts";
import {
  WIND_DIR,
  buildRouteTrack,
  evaluateShelterCPU,
  evaluateTrackCPU,
  evaluateVegetationWindCPU,
  evaluateWindSnowBiasCPU,
  extractShotTrackTimelines,
  hasDynamicSurfaceWeather,
  sampleShotTrack,
  selectShotLamps,
  surfaceWeatherEnabled,
  windVector,
} from "../src/environment/surfaceWeather.ts";

const { instance } = await WebAssembly.instantiate(
  await readFile(new URL("../src/environment/kernel.wasm", import.meta.url)),
  {},
);

function testSite() {
  const doc = starter("range");
  Object.assign(doc.terrain, { span: 120, cells: 128 });
  doc.paths = [
    {
      id: "Main road",
      kind: "road",
      width: 7,
      shoulder: 4,
      crown: 0.04,
      points: [
        [0, 0, 50],
        [0, 0, 10],
        [0, 0, -25],
        [0, 0, -45],
      ],
    },
  ];
  doc.stage.corridors = [
    { at: [0, 0, -46], yaw: 0, width: 7.5, height: 6.5, depth: 30, grading: "covered", spacing: 5 },
  ];
  doc.stage.objects = [
    {
      id: "carrier",
      label: "Carrier",
      project: "test",
      asset: "carrier.glb",
      at: [0, 0, 20],
      scale: 1,
      yaw: 0,
      ride: {
        path: "Main road",
        diameter: 1.2,
        front: 2.4,
        rear: -2.6,
        track: 2.0,
        offset: 0,
        eye: [0, 2, 1],
        axles: ["front", "rear"],
        lamps: [
          [-0.9, 1.5, 3.2],
          [0.9, 1.5, 3.2],
        ],
      },
    },
  ];
  const field = new Field(generate(instance.exports, JSON.stringify(doc)));
  return { doc, field };
}

test("shelter exclusion blocks indoor snow and creates a smooth doorway thermal melt gradient across any corridor rotation", () => {
  for (const yaw of [0, 37, -125]) {
    const room = { at: [10, 0, -20], yaw, width: 8, height: 6.5, depth: 28, grading: "covered", spacing: 4 };
    const rad = (yaw * Math.PI) / 180;
    const cs = Math.cos(rad),
      sn = Math.sin(rad);
    const toWorld = (lx, ly, lz) => [
      room.at[0] + lx * cs + lz * sn,
      room.at[1] + ly,
      room.at[2] - lx * sn + lz * cs,
    ];

    // Inside points must report inside=1, zero melt override, full wind shield.
    for (const [lx, lz] of [[0, -10], [-3.2, -1], [3.2, 1.4], [0, -25]]) {
      const s = evaluateShelterCPU([room], toWorld(lx, 0.2, lz), 0.6, 0.9, 0.6);
      assert.equal(s.inside, 1, `yaw=${yaw} inside (${lx},${lz})`);
      assert.equal(s.meltHeat, 0);
      assert.equal(s.meltWet, 0);
      assert.equal(s.windShield, 1);
    }

    // Outside doorway apron must melt monotonically from threshold outward with zero hard step into indoor dry slab.
    const samples = [1.8, 3.2, 5.2, 7.8, 13.0].map((lz) =>
      evaluateShelterCPU([room], toWorld(0, 0.1, lz), 0.5, 0.9, 0.6),
    );
    assert.ok(samples.every((s) => s.inside === 0));
    assert.ok(samples[0].meltHeat > samples[1].meltHeat);
    assert.ok(samples[1].meltHeat > samples[2].meltHeat);
    assert.ok(samples[2].meltHeat > samples[3].meltHeat);
    assert.equal(samples[4].meltHeat, 0);
    // Meltwater wet sheen peaks just outside dry doorway threshold (not at indoor seam).
    const rightAtThreshold = evaluateShelterCPU([room], toWorld(0, 0.1, 1.62), 0.5, 0.9, 0.6);
    assert.ok(samples[1].meltWet > rightAtThreshold.meltWet);
    assert.ok(samples[1].meltWet > 0.35);
  }
});

test("deposited snow responds to windward scour vs leeward drift aligned to climate wind and damps in shelter", () => {
  const [wx, wz] = windVector(0.7);
  const windwardNormal = [-wx * 0.6, 0.8, -wz * 0.6];
  const leewardNormal = [wx * 0.6, 0.8, wz * 0.6];
  const flatNormal = [0, 1, 0];

  const exposedWindward = evaluateWindSnowBiasCPU(windwardNormal, 0.7, 0);
  const exposedLeeward = evaluateWindSnowBiasCPU(leewardNormal, 0.7, 0);
  const exposedFlat = evaluateWindSnowBiasCPU(flatNormal, 0.7, 0);
  const shelteredWindward = evaluateWindSnowBiasCPU(windwardNormal, 0.7, 1);
  const calmWindward = evaluateWindSnowBiasCPU(windwardNormal, 0, 0);

  assert.ok(exposedWindward.scour > 0.25 && exposedWindward.bias < -0.15);
  assert.ok(exposedLeeward.leeDrift > 0.25 && exposedLeeward.bias > 0.12);
  assert.equal(exposedFlat.bias, 0);
  assert.equal(shelteredWindward.bias, 0);
  assert.equal(calmWindward.bias, 0);
});

test("swept tyre tracks follow real actor trajectory, stay undisturbed ahead of front axle, and are scrubbing-invariant", () => {
  const { doc, field } = testSite();
  const carrier = doc.stage.objects[0];
  const route = field.routes[0];

  // Build synthetic shot frames moving from s=35 to s=90.
  const frames = [0, 1, 2, 3, 4].map((i) => {
    const s = 35 + i * 12;
    const pt = route.sample(s);
    return {
      clock_s: 10 + i * 0.5,
      actors: { carrier: { translation: [pt.x, pt.y, pt.z], scale: 1 } },
    };
  });
  const timelines = extractShotTrackTimelines(doc, field, frames);
  assert.equal(timelines.length, 1);

  // Scrub in scrambled order: t=12 -> t=10 -> t=11.5 -> t=10.5 -> t=11.5.
  const tEarly = sampleShotTrack(doc, field, timelines, 10.0, frames[0].actors);
  const tLate = sampleShotTrack(doc, field, timelines, 12.0, frames[4].actors);
  const tMidA = sampleShotTrack(doc, field, timelines, 11.5, frames[3].actors);
  sampleShotTrack(doc, field, timelines, 10.5, frames[1].actors);
  const tMidB = sampleShotTrack(doc, field, timelines, 11.5, frames[3].actors);

  assert.deepEqual(tMidA, tMidB, "scrubbing back and forth must yield identical track geometry");

  // Behind the truck at s=35 (early): dual ruts at ±1.0 m (halfTrack) are active; ahead at s=48 is undisturbed.
  const behind = route.sample(28);
  const ahead = route.sample(48);
  const rutLeft = evaluateTrackCPU(tEarly, behind.x - 1.0, behind.z);
  const rutRight = evaluateTrackCPU(tEarly, behind.x + 1.0, behind.z);
  const bermOut = evaluateTrackCPU(tEarly, behind.x + 1.38, behind.z);
  const aheadLeft = evaluateTrackCPU(tEarly, ahead.x - 1.0, ahead.z);

  assert.ok(rutLeft.rut > 0.75 && rutRight.rut > 0.75, "both dual tyre ruts behind actor must register");
  assert.ok(bermOut.berm > 0.25, "displaced outer snow berm beside tyre rut must register");
  assert.equal(aheadLeft.rut, 0, "road ahead of leading axle must stay undisturbed");

  // Once the vehicle advances past s=48 (late), s=48 now has crisp tyre tracks!
  const sweptLater = evaluateTrackCPU(tLate, ahead.x - 1.0, ahead.z);
  assert.ok(sweptLater.rut > 0.75, "advancing actor must sweep tyre tracks across newly traversed road");

  // Direct route track helper matches shot track structure for live viewport.
  const live = buildRouteTrack(doc, field, carrier, 59);
  assert.ok(live && live.points.length === 32);
  assert.ok(evaluateTrackCPU(live, ahead.x + 1.0, ahead.z).rut > 0.75);
});

test("wet-lamp selector keeps mounted and exterior practicals while excluding deep interior corridor fixtures", () => {
  const rooms = [{ at: [0, 0, -60], yaw: 0, width: 7.5, height: 6.6, depth: 43, grading: "covered", spacing: 4.6 }];
  const lights = [
    { id: "headlight_l", slot: 1, mount: "truck", at: [-0.9, 1.6, -40], aim: [-0.9, 0.2, -52], power: 200, color: 0xffebcc, reach: 40, radius: 0.14, temp: 4300 },
    { id: "tail_l", slot: 3, mount: "truck", at: [-0.9, 1.6, -34], power: 2.5, color: 0xff3112, reach: 3.5, radius: 0.13, temp: 1930 },
    { id: "threshold", slot: 5, at: [0, 6.4, -56.4], power: 87, color: 0xb1dfff, reach: 12, radius: 0.19, temp: 7300 },
    { id: "corridor_deep", slot: 12, at: [0, 5.6, -74], power: 72, color: 0xc1e1ff, reach: 10, radius: 0.19, temp: 7400 },
    { id: "muted_lamp", slot: 15, at: [0, 4.0, -45], power: 60, color: 0xffffff, reach: 10, radius: 0.19, temp: 6500 },
  ];
  const selected = selectShotLamps(
    lights,
    rooms,
    [0, 1, -45],
    { muted_lamp: 0, tail_l: 0.9 },
    (l) => ({ pos: l.at, aim: l.aim }),
  );
  const positions = selected.map((l) => l.position[2]);
  assert.ok(positions.includes(-40), "mounted headlight kept");
  assert.ok(positions.includes(-34), "mounted taillight kept");
  assert.ok(positions.includes(-56.4), "exterior threshold lamp kept");
  assert.ok(!positions.includes(-74), "deep interior corridor ceiling light must be excluded");
  assert.ok(!positions.includes(-45), "zero-weighted lamp must be excluded");
  const head = selected.find((l) => l.position[2] === -40);
  assert.ok(head?.direction && head.cosOuter != null, "spotlights preserve aim cone");
});

test("vegetation wind is root-anchored, aligned to world wind direction, damped in shelter, and time-reversible", () => {
  const rootDisp = evaluateVegetationWindCPU([0.1, 0, -0.05], [12, -18], 6, 0.7, 3.2, 0, 1, 1);
  assert.deepEqual(rootDisp, [0, 0, 0], "roots at y<=0 must stay pinned");

  const tipA = evaluateVegetationWindCPU([0.0, 1.0, 0.0], [12, -18], 6, 0.7, 3.2, 0, 1, 1);
  const tipMid = evaluateVegetationWindCPU([0.0, 0.5, 0.0], [12, -18], 6, 0.7, 3.2, 0, 1, 1);
  const tipSheltered = evaluateVegetationWindCPU([0.0, 1.0, 0.0], [12, -18], 6, 0.7, 3.2, 0.85, 1, 1);
  const tipReverse = evaluateVegetationWindCPU([0.0, 1.0, 0.0], [12, -18], 6, 0.7, 3.2, 0, 1, 1);

  const magTip = Math.hypot(tipA[0], tipA[2]);
  const magMid = Math.hypot(tipMid[0], tipMid[2]);
  const magSheltered = Math.hypot(tipSheltered[0], tipSheltered[2]);
  assert.ok(magTip > magMid * 2.2, "cantilever flex must bend upper crown much more than lower trunk");
  assert.ok(tipA[1] < 0, "arc-length conservation must dip slightly downward when bending");
  assert.ok(magSheltered < magTip * 0.3, "shelter windbreak must damp foliage sway");
  assert.deepEqual(tipA, tipReverse, "wind displacement must be strictly deterministic for any scrubbed time");

  // Average displacement over a gust cycle leans cleanly along world WIND_DIR.
  let sumX = 0,
    sumZ = 0;
  for (let i = 0; i < 64; i++) {
    const d = evaluateVegetationWindCPU([0, 1, 0], [5, -10], 5, 0.8, i * 0.25, 0, 1, 1);
    sumX += d[0];
    sumZ += d[2];
  }
  const dotWind = (sumX * WIND_DIR[0] + sumZ * WIND_DIR[1]) / Math.hypot(sumX, sumZ);
  assert.ok(dotWind > 0.95, `mean foliage lean must align with WIND_DIR (got cos=${dotWind.toFixed(3)})`);
});

test("live TerrainShader and scattering wire WebGPU TSL weather nodes and exclude dynamic tracks from static atlas export", () => {
  const { doc, field } = testSite();
  const terrain = new TerrainShader({ get: () => new T.Texture() });
  terrain.sync(doc);
  assert.equal(terrain.uniforms.coverCount.value, 1);
  assert.ok(terrain.uniforms.windState.value.z > 0);
  const track = buildRouteTrack(doc, field, doc.stage.objects[0], 55);
  terrain.setTrack(track);
  assert.equal(terrain.uniforms.trackSegs.value, 31);

  for (const key of ["surfaceColor", "surfaceRough", "bump", "wetness", "snow", "rut", "berm", "shelter", "swept"]) {
    assert.ok(terrain.surface[key].isNode, `TerrainShader.surface.${key} must be a TSL node`);
  }
  const atlas = evaluateSurface(terrain.uniforms, true);
  assert.ok(atlas.surfaceColor.isNode && atlas.shelter.isNode);

  const cover = scattering(doc, field);
  assert.ok(cover.group.children.length > 0);
  const fir = cover.group.children.find((m) => m.material?.name === "Fir");
  assert.ok(fir, "expected instanced Fir cover");
  assert.ok(fir.geometry.getAttribute("plantRoot"));
  assert.ok(fir.geometry.getAttribute("plantWind"));
  assert.ok(fir.material.positionNode.isNode);
  assert.ok(fir.material.colorNode.isNode);
  terrain.dispose();
});

test("A Original / B Enhanced toggle (climate.shaders.enabled=false) bypasses added surface/weather changes while preserving authored snowpack and older climate controls", () => {
  const { doc, field } = testSite();
  const terrain = new TerrainShader({ get: () => new T.Texture() });

  // Default-on (B Enhanced)
  assert.equal(surfaceWeatherEnabled(doc.stage.climate), true);
  assert.equal(hasDynamicSurfaceWeather(doc, {}), true);
  terrain.sync(doc);
  terrain.setTrack(buildRouteTrack(doc, field, doc.stage.objects[0], 55));
  assert.equal(terrain.uniforms.enhanced.value, 1);
  assert.equal(terrain.uniforms.coverCount.value, 1);
  assert.equal(terrain.uniforms.trackSegs.value, 31);
  const coverOn = scattering(doc, field);
  assert.equal(coverOn.enhanced.value, 1);

  // A Original (climate.shaders.enabled = false)
  const originalDoc = structuredClone(doc);
  originalDoc.stage.climate.shaders = { enabled: false, gains: {} };
  assert.equal(surfaceWeatherEnabled(originalDoc.stage.climate), false);
  assert.equal(hasDynamicSurfaceWeather(originalDoc, {}), false);
  // Existing surface_detail recovery still runs when explicitly requested.
  assert.equal(hasDynamicSurfaceWeather(originalDoc, { surface_detail: 0.73 }), true);

  terrain.sync(originalDoc);
  assert.equal(terrain.uniforms.enhanced.value, 0, "terrain P1 weather must bypass when shaders.enabled=false");
  assert.equal(terrain.uniforms.coverCount.value, 0, "shelter exclusion/melt rooms bypassed in Original");
  assert.equal(terrain.uniforms.trackSegs.value, 0, "dynamic swept tyre tracks cleared in Original");
  assert.equal(terrain.uniforms.snowpack.value, originalDoc.stage.climate.snow, "authored snowpack stays intact");
  assert.equal(terrain.uniforms.rain.value, originalDoc.stage.climate.wet, "authored wet control stays intact");

  const coverOff = scattering(originalDoc, field);
  assert.equal(coverOff.enhanced.value, 0, "foliage P1 wind/frost bypasses when shaders.enabled=false");
  assert.equal(coverOff.snow.value, originalDoc.stage.climate.snow, "authored cover snow stays intact");
  assert.equal(coverOff.wind.value, originalDoc.stage.climate.wind, "authored cover wind stays intact");
  const firOff = coverOff.group.children.find((m) => m.material?.name === "Fir");
  assert.ok(firOff?.geometry.getAttribute("gustPhase"), "original gustPhase attribute kept for A Original fallback");

  terrain.dispose();
});
