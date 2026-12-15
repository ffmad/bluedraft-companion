import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three/webgpu";
import { clipReflection } from "../src/environment/optics.ts";
import { Finish } from "../src/environment/finish.ts";
import { Atmosphere, skyAtlas } from "../src/environment/atmosphere.ts";
import { TerrainShader, evaluateSurface } from "../src/environment/surface.ts";
import { starter } from "../src/environment/document.ts";

test("a WebGPU reflection clips at depth zero and reconstructs its surface on flat and sloping roads", () => {
  for (const [gx, gz] of [[0, 0], [.12, -.07], [-.08, .09]]) {
    const camera = new T.PerspectiveCamera(58, 1.7, .06, 3200);
    camera.coordinateSystem = T.WebGPUCoordinateSystem;
    camera.position.set(0, -3, 0);
    camera.lookAt(0, 1, -12);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const plane = new T.Plane(new T.Vector3(-gx, 1, -gz).normalize(), 0);
    assert(clipReflection(camera, plane));
    for (const x of [-1, 1]) {
      const hit = new T.Vector3(x, gx*x - 9*gz, -9);
      const clip = hit.clone().project(camera);
      assert(Math.abs(clip.z) < 1e-8);
      assert(hit.clone().addScaledVector(plane.normal, -.2).project(camera).z < 0);
      assert(hit.clone().addScaledVector(plane.normal, .2).project(camera).z > 0);
      assert(clip.setZ(0).unproject(camera).distanceTo(hit) < 1e-7);
    }
  }
});

test("weathering shares the coated material, retains authored maps and excludes transparent or cutout surfaces", () => {
  const paint = new T.Texture(), detail = new T.Texture();
  const shell = new T.MeshPhysicalMaterial({ map: paint, normalMap: detail, clearcoat: .7, roughness: .23 });
  const glass = new T.MeshPhysicalMaterial({ transparent: true });
  const decal = new T.MeshStandardMaterial({ alphaTest: .5 });
  const root = new T.Group(), geometry = new T.BoxGeometry();
  const front = new T.Mesh(geometry, [shell, glass, decal]), rear = new T.Mesh(geometry, shell);
  root.add(front, rear);
  const finish = new Finish();
  finish.add(root);
  assert(rear.material.isMeshPhysicalNodeMaterial);
  assert.equal(front.material[0], rear.material);
  assert.equal(front.material[1], glass);
  assert.equal(front.material[2], decal);
  assert.equal(rear.material.clearcoat, .7);
  assert.equal(rear.material.roughness, .23);
  assert.equal(rear.material.map, paint);
  assert.equal(rear.material.normalMap, detail);
  for (const key of ["colorNode", "normalNode", "roughnessNode", "metalnessNode"]) assert(rear.material[key].isNode);
  finish.weight = .8;
  finish.sync({ wet: .5, snow: .4 });
  assert.equal(finish.factor, .4);
  finish.weight = 0;
  finish.sync({ wet: .5, snow: .4 });
  assert.equal(finish.factor, 0);
});

test("the compact and full sky share seeded precipitation and reversible weather time", () => {
  const full = new Atmosphere(new T.Scene(), false), compact = new Atmosphere(new T.Scene(), true);
  const seed = full.weather.geometry.attributes.seed.array;
  const reduced = compact.weather.geometry.attributes.seed.array;
  assert(full.weather.geometry.isInstancedBufferGeometry);
  assert(reduced.length < seed.length);
  assert.deepEqual(reduced, seed.slice(0, reduced.length));
  for (const air of [full, compact]) {
    const climate = { ...starter("range").stage.climate, strike: .75, strikeCycle: true };
    air.sync(climate, 256, {});
    assert(air.sky.material.fragmentNode.isNode && skyAtlas(air).isNode);
    assert(air.water.material.normalNode.isNode);
    assert(air.weather.material.vertexNode.isNode && !air.weather.material.depthWrite);
    for (const t of [8, 12, 8]) {
      air.update(t, new T.Vector3(), 40, false, false);
      assert.equal(air.uniforms.bolt.value, t === 8 ? .75 : 0);
      assert.equal(air.uniforms.time.value, t);
      assert(air.weather.visible);
    }
    air.dispose();
  }
});

test("terrain exposes the same physical outputs for the live stage and atlas, with a separate brush overlay", () => {
  const terrain = new TerrainShader({ get: () => new T.Texture() });
  terrain.sync(starter("range"));
  const atlas = evaluateSurface(terrain.uniforms, true);
  for (const key of ["surfaceColor", "surfaceRough", "bump", "wetness", "water", "grain"]) {
    assert(terrain.surface[key].isNode);
    assert(atlas[key].isNode);
  }
  assert.equal(terrain.material.colorNode, terrain.surface.surfaceColor);
  assert.equal(terrain.material.roughnessNode, terrain.surface.surfaceRough);
  terrain.cursor(3, 4, 5);
  assert.deepEqual(terrain.uniforms.brush.value.toArray(), [3, 4, 5, 1]);
  terrain.cursor(0, 0, 0);
  assert.equal(terrain.uniforms.brush.value.w, 0);
  terrain.dispose();
});
