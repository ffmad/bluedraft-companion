import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Field } from "../src/environment/field.ts";
import { generate } from "../src/environment/kernel.ts";
import { parseDocument, encodeDocument, starter, starters } from "../src/environment/document.ts";
import { EditHistory, smoothGrade, removePath, retitlePath } from "../src/environment/history.ts";
import {
  local,
  inside,
  floorAt,
  clearance,
  rect,
  obstacle,
  obstruction,
  walls,
  extension,
  vehiclePose,
} from "../src/environment/navigation.ts";
import { checkRoute } from "../src/environment/inspection.ts";
import { roomShapes, setRooms, ROOM_LIMIT } from "../src/environment/air.ts";
import { actorCheck, renderSource, zUp } from "../src/environment/handoff.ts";
import { focusAxis } from "../src/environment/atlas.ts";

const wasm = await WebAssembly.instantiate(
  fs.readFileSync(new URL("../src/environment/kernel.wasm", import.meta.url)),
  {},
);
const bake = (d) => generate(wasm.instance.exports, JSON.stringify(d));
const decode = (d) => parseDocument(JSON.stringify(d));
const near = (x, y, tol = 0.0001) => assert.ok(Math.abs(x - y) < tol, x + " differs from " + y);
const room = () => ({ at: [0, 0, 0], width: 7, height: 5, depth: 12, yaw: 0, spacing: 3, grading: "covered" });
const carrier = () => ({
  id: "A",
  project: "local",
  asset: "demo.glb",
  label: "A",
  at: [0, 0, 12],
  scale: 1,
  yaw: 0,
  ride: { path: "P", front: 1.5, rear: -1.5, track: 1.6, diameter: 0.7, eye: [0.2, 1.8, 1], lamps: [], axles: [] },
});
function example() {
  const d = starter("blank");
  Object.assign(d.terrain, { span: 64, cells: 96 });
  d.paths.push({
    id: "P",
    kind: "road",
    width: 5,
    shoulder: 1,
    crown: 0,
    points: [
      [0, 0, 26],
      [0, 0, 11],
      [0, 0, 0],
    ],
  });
  d.stage.corridors.push(room());
  d.stage.objects.push(carrier());
  return d;
}
test("field in the shipped Rust worker accepts all four starter landscapes", () => {
  for (const s of starters) {
    const d = decode(starter(s.id));
    const f = new Field(bake(d));
    assert.equal(f.n, d.terrain.cells + 1);
    assert.equal(f.routes.length, d.paths.length);
    assert.equal(f.triangles().length, d.terrain.cells ** 2 * 6);
    assert.ok(f.grid.every(Number.isFinite));
    assert.equal(f.contains(f.span / 2 + 0.02, 0), false);
    const p = f.point(21, 5);
    near(f.surface(p[0], p[2]).y, p[1]);
  }
});
test("minimal native recipe is equivalent on both sides of the JS / WASM boundary", () => {
  const d = { version: 1, terrain: { cells: 36 } };
  assert.deepEqual(bake(d), bake(decode(d)));
  const a = example();
  const first = bake(a);
  bake(starter("valley"));
  assert.deepEqual(first, bake(a));
  assert.throws(() => new Field(first.slice(0, first.byteLength - 4)), /Incomplete/);
  assert.throws(() => new Field(new ArrayBuffer(64)), /Incompatible/);
});
test("invalid terrain budgets, unknown keys and invalid strokes fail without poisoning the next job", () => {
  const d = example();
  assert.throws(() => bake({ ...d, terrain: { ...d.terrain, cells: 2000 } }), /outside/);
  assert.throws(() => bake({ ...d, terrain: { ...d.terrain, alien: true } }), /unknown/);
  assert.throws(() => bake({ ...d, paths: [...d.paths, ...d.paths] }), /unique/);
  assert.throws(() => bake({ ...d, strokes: [{ op: "raise", points: [], strength: 0.2, radius: 1 }] }), /brush/);
  const f = new Field(bake(d));
  near(f.routes[0].length, 26);
});
test("elevation samples preserve north, east and the NW-SE cell convention", () => {
  const d = starter("blank");
  Object.assign(d.terrain, {
    span: 16,
    cells: 32,
    erosion: 0,
    elevation: { width: 2, depth: 2, heights: [0, 2, 4, 6] },
  });
  const f = new Field(bake(d));
  for (const [x, z, y] of [
    [-8, -8, 0],
    [8, 8, 6],
    [-8, 8, 4],
    [0, 0, 3],
    [2.2, 1.4, 3.625],
  ])
    near(f.surface(x, z).y, y);
});
test("cut-out triangles, contact queries and the walkable floor agree", () => {
  const d = example();
  d.pads.push({ at: [7, 0, 4], size: [4, 4], feather: 0, cut: true });
  const f = new Field(bake(d));
  assert.equal(floorAt(d, f, 7, 4), null);
  assert.equal(floorAt(d, f, 50, 0), null);
  for (const i of f.triangles()) assert.equal(f.grid[i * 12 + 9], 0);
  near(floorAt(d, f, 0, -3), 0.013);
  const c = { ...room(), yaw: 90 };
  assert.ok(inside(c, -5, 0) && !inside(c, 0, -5));
  near(local(c.at, 90, -5, 0).z, -5);
});
test("reject malformed stage references and non-finite input before creating any view", () => {
  for (const change of [
    (d) => (d.stage.objects[0].project = "../../file"),
    (d) => (d.stage.objects[0].ride.path = "removed"),
    (d) => (d.stage.objects[0].ride.front = -2),
    (d) =>
      (d.stage.lights = [
        {
          label: "test",
          color: "#ffeeaa",
          off: false,
          at: [0, 1, 0],
          mount: "missing",
          power: 8,
          reach: 2,
          glow: 5,
        },
      ]),
    (d) => (d.stage.views[0].target = d.stage.views[0].eye),
    (d) => (d.stage.views[0].eye[0] = Infinity),
    (d) => (d.stage.views[0].blocking = { clips: [{ actor: "A", at: 2 }] }),
    (d) => (d.stage.corridors = Array.from({ length: 25 }, room)),
    (d) => (d.stage.climate.mist = 2),
    (d) => d.stage.objects.push(carrier()),
    (d) => (d.stage.climate.weather = "bogus"),
    (d) => (d.paths[0].points = [[2, 3], [3]]),
    (d) => (d.terrain.peaks = [null]),
    (d) => (d.terrain.elevation = { width: 10, depth: 2, heights: [1, 2] }),
  ]) {
    const d = example();
    change(d);
    assert.throws(() => decode(d), /Invalid environment/, change.toString());
  }
});
test("history is immutable, branching after undo discards redo, and revisions are bounded", () => {
  const d = example(),
    h = new EditHistory(d);
  assert.ok(!h.commit(d));
  d.terrain.cells = 80;
  assert.ok(h.commit(d));
  const u = h.undo();
  u.terrain.cells = 52;
  assert.equal(h.current.doc.terrain.cells, 96);
  h.commit(u);
  assert.ok(!h.canRedo);
  for (let i = 0; i < 85; i++) {
    u.terrain.seed = i;
    h.commit(u);
  }
  assert.equal(h.states.length, 65);
  assert.equal(h.undo().terrain.seed, 83);
  assert.equal(h.redo().terrain.seed, 84);
  assert.equal(encodeDocument(parseDocument(encodeDocument(decode(d)))), encodeDocument(decode(d)));
});
test("path names, linear grade, vehicles and staged camera positions edit together", () => {
  const d = example(),
    q = d.paths[0];
  q.points[0][1] = 2.6;
  smoothGrade(d, 0);
  near(q.points[1][1], 1.1);
  d.stage.views[0].blocking = { clips: [], travel: { actor: "A", distance: 8 } };
  assert.ok(retitlePath(d, 0, "renamed"));
  assert.equal(d.stage.objects[0].ride.path, "renamed");
  removePath(d, 0);
  assert.equal(d.stage.objects[0].ride, undefined);
  assert.equal(d.stage.views[0].blocking.travel, undefined);
});
test("preflight checks the same oriented moving envelope as navigation including ceiling and articulation", () => {
  const d = example(),
    m = d.stage.objects[0],
    f = new Field(bake(d)),
    r = f.routes[0];
  near(extension(d, r), 12);
  const door = { label: "Split", opening: [4.8, 5], scale: 1 };
  const box = rect([0, 0, 1], 0, 8, 1, 8, "Split"),
    blocks = walls(d, f);
  function inspect(progress, height) {
    const bounds = (p) => rect([p.x, p.y, p.z], p.yaw, 2, 5, height, "A");
    const fixtures = [...blocks, ...obstacle(door, box, progress)];
    const a = checkRoute(d, f, r, m, bounds, fixtures, 3, 35);
    for (let i = 0; i < a.samples; i++) {
      const at = 3 + i * a.spacing;
      const problem = obstruction(d, f, bounds(vehiclePose(d, f, r, m, at)), fixtures);
      assert.equal(a.blocked.find((v) => at >= v.from && at <= v.to)?.label || "", problem);
    }
    return a;
  }
  const free = inspect(1, 3);
  assert.ok(free.clear);
  near(free.near.find((v) => v.label === "Split").gap, 1.4);
  assert.equal(inspect(0, 3).blocked[0].label, "Split");
  assert.equal(inspect(0.35, 3).blocked[0].label, "Split");
  assert.equal(inspect(1, 4.8).blocked[0].label, "Ceiling");
  d.stage.corridors[0].yaw = 30;
  assert.equal(extension(d, r), 0);
});
test("rotated model edges and vertical separation both determine clearance", () => {
  const a = rect([0, 0, 0], 0, 2, 6, 2, "A"),
    b = rect([3, 0, 0], Math.PI / 2, 2, 5, 2, "B");
  assert.ok(clearance(a, b) < 0);
  near(clearance(a, b), clearance(b, a));
  b.y = 2.5;
  near(clearance(a, b), 0.5);
  b.x = 6;
  b.y = 0;
  near(clearance(a, b), 2.5);
});
test("weather exclusions track oriented rooms and clearing a site discards stale volumes", () => {
  const u = roomShapes(),
    c = room();
  c.yaw = 90;
  setRooms(u, [c]);
  near(u.coverAt.value[0].w, 0);
  near(u.coverExtent.value[0].w, 1);
  near(u.coverExtent.value[0].x, 3.5);
  setRooms(u, Array.from({ length: 50 }, room));
  assert.equal(u.coverCount.value, ROOM_LIMIT);
  setRooms(u, []);
  assert.equal(u.coverCount.value, 0);
});
test("terrain atlas maps full extent monotonically while reserving detail at the camera", () => {
  const a = focusAxis([2, 3, 8], [0, 0, 0], 256);
  for (const f of [a.x, a.z]) {
    near(f(-128), 0);
    near(f(128), 1);
    for (let i = -127; i <= 128; i++) assert.ok(f(i) > f(i - 1));
    assert.ok(f(1) - f(0) > 4 * (f(115) - f(114)));
  }
});
test("lighting pass identifiers survive a split or muted middle lamp", () => {
  const d = example(),
    view = { eye: [0, 0, 6], target: [0, 0, 0], label: "Approach", fov: 50 };
  const lamps = Array.from({ length: 36 }, (_, i) => ({
    slot: i + 1,
    at: [0, i, 0],
    radius: 0.2,
    temp: 5400,
    power: 42,
  }));
  const names = (s) => Array.from(s.matchAll(/^# point_light\("([^"]+)"/gm), (m) => m[1]);
  assert.deepEqual(
    names(renderSource(d, view, lamps)),
    lamps.map((l) => "practical_" + l.slot),
  );
  const fixed = lamps.filter((l) => [3, 19, 36].includes(l.slot));
  assert.deepEqual(names(renderSource(d, view, fixed)), ["practical_3", "practical_19", "practical_36"]);
  assert.throws(() => renderSource(d, view, [{ ...lamps[0], slot: '1"\nfoo()' }]), /light slot/i);
});
test("Jolteon handoff converts axes and linear lamp colour without trusting project labels", () => {
  const d = example(),
    view = { eye: [4, 1, 3], target: [0, 1, -6], label: "malformed\\ninvalid()", fov: 43 };
  d.title = view.label;
  const s = renderSource(d, view, [
    { slot: 1, at: [1, 2, -3], radius: 0.25, temp: 5000, power: 10, color: 0x808080 },
  ]);
  assert.deepEqual(zUp(view.eye), [4, -3, 1]);
  const check = actorCheck(view);
  const [load, render] = check
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.deepEqual(load, { cmd: "load", model: "actors.glb" });
  assert.deepEqual(render.eye, [4, -3, 1]);
  assert.deepEqual(render.target, [0, 6, 1]);
  assert.equal(render.fov, 43);
  assert.deepEqual(render.size, [1920, 1080]);
  assert(!check.includes("invalid()"));
  assert.ok(
    s.includes("pos=(4,-3,1)") &&
      s.includes("target=(0,6,1)") &&
      s.includes("pos=(1,3,2)") &&
      s.includes("0.21586"),
  );
  assert.ok(!s.includes("invalid()"));
});
