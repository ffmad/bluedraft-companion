import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Group, Mesh, BoxGeometry, PerspectiveCamera, Vector3 } from "three/webgpu";
import { directAssembly, applyDirection } from "../src/creation/direction.ts";
import { automaticScore } from "../src/creation/score.ts";

test("every interactive surface uses the same native device gate", () => {
  const files = ["src", "packages/viewer", "server/registry"].flatMap((root) =>
    fs
      .readdirSync(root, { recursive: true })
      .filter((p) => /\.(?:ts|vue|mjs)$/.test(p))
      .map((file) => root + "/" + file),
  );
  const create = /\bcreateWebGPU\s*\(/;
  let contexts = 0;
  for (const path of files) {
    const s = fs.readFileSync(new URL("../" + path, import.meta.url), "utf8");
    assert.doesNotMatch(
      s,
      /\bnew\s+(?:\w+\.)?(?:WebGLRenderer|WebGPURenderer|WebGLRenderTarget|ShaderMaterial|RawShaderMaterial)\s*\(|getContext\(\s*["'](?:webgl2?|experimental-webgl)["']|\.onBeforeCompile\s*=/i,
      path,
    );
    if (create.test(s) && !path.endsWith("/stageLighting.ts")) {
      assert.match(s, /\binitWebGPU\s*\(/, path);
      contexts++;
    }
  }
  assert.ok(contexts >= 12);
  const source = fs.readFileSync(new URL("../packages/viewer/stageLighting.ts", import.meta.url), "utf8");
  assert.match(source, /new Renderer\(new WebGPUBackend\(/);
  assert.match(source, /getFallback:\s*null/);
  assert.doesNotMatch(source, /_getFallback|\bWebGLBackend\b/);
});

function part(parent, name, w, h, d, x = 0, y = 0, z = 0) {
  const item = new Mesh(new BoxGeometry(w, h, d));
  item.name = name;
  item.position.set(x, y, z);
  parent.add(item);
  return item;
}
function plan(root, hints) {
  root.updateMatrixWorld(true);
  const nodes = [];
  root.traverse((mesh) => {
    if (mesh.isMesh) nodes.push({ mesh, pos: mesh.getWorldPosition(new Vector3()) });
  });
  return directAssembly(root, nodes, hints);
}
test("nested subassemblies retain transforms, placement and timing under reverse sampling", () => {
  const root = new Group(),
    pivot = new Group(),
    nested = new Group();
  pivot.rotation.set(0.5, 1.4, -0.42);
  pivot.position.set(0.1, 0.4, -0.2);
  root.add(pivot);
  pivot.add(nested);
  nested.name = "panel";
  const panel = part(nested, "cover", 1, 0.5, 0.06);
  const dial = part(nested, "selector", 0.2, 0.4, 0.07, 0.41, 0.22, 0.05);
  const base = part(root, "base", 1.5, 0.1, 0.5);
  const direction = plan(root, { focus: "selector", order: ["base"] });
  assert.equal(direction.cafe, false);
  assert.equal(direction.detail.obj, dial);
  assert.ok(direction.cues.get(base).start < direction.cues.get(panel).start);
  const time = direction.cues.get(dial).start;
  assert.ok(time > direction.cues.get(panel).start);
  const before = dial.matrixWorld.clone();
  const cam = new PerspectiveCamera(24, 1.77, 0.1, 200);
  function sample(t) {
    cam.position.set(0, 1, 10);
    direction.insert(cam, t, 10);
    return cam.position.toArray();
  }
  const spatial = sample(9);
  sample(13);
  assert.deepEqual(sample(9), spatial);
  root.updateMatrixWorld(true);
  assert.deepEqual(dial.matrixWorld, before);
  assert.equal(dial.parent, nested);
});
test("the contextual finish needs separate supported assemblies and keeps the drink on its rest pivot", () => {
  const r = new Group(),
    table = part(r, "table", 6.5, 7, 6.5, 0, 3.5),
    cup = part(r, "vessel", 1, 0.65, 1, 0, 7.325);
  part(r, "chair", 4, 6, 4, 4, 3, -1.4);
  assert.equal(plan(r).cafe, false);
  const p = plan(r, { focus: "vessel" });
  assert.equal(p.cafe, true);
  const score = applyDirection(p, automaticScore(7, 6, 3));
  assert.equal(score.phase("joint_lift_cup", 25), 0);
  assert.ok(score.phase("joint_pull_chair", 25) > 0);
  assert.equal(plan(r, { focus: "vessel", surround: "studio" }).cafe, false);
  for (const aspect of [0.56, 1.78]) {
    const c = new PerspectiveCamera(20, aspect, 0.1, 1000);
    const mark = (t) => {
      p.place(c, t);
      return [...c.position, ...c.quaternion, c.fov];
    };
    const before = mark(26);
    for (let i = 0; i <= 32 * 24; i++) assert.ok(mark(i / 24).every(Number.isFinite));
    assert.deepEqual(mark(26), before);
  }
  cup.position.y = 0;
  assert.equal(plan(r, { focus: "vessel" }).cafe, false);
});
