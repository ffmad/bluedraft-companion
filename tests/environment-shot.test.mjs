import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { starter } from "../src/environment/document.ts";
import { Field } from "../src/environment/field.ts";
import { generate } from "../src/environment/kernel.ts";
import { channel, timeline } from "../server/environment-timeline.mjs";
import { subset } from "../server/environment-shot.mjs";
import { rayDepth } from "../server/environment-air.mjs";
const { instance } = await WebAssembly.instantiate(
  await readFile(new URL("../src/environment/kernel.wasm", import.meta.url)),
  {},
);
function example() {
  const doc = starter("blank");
  Object.assign(doc.terrain, { span: 64, cells: 96 });
  doc.paths.push({
    id: "track",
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
  doc.stage.objects = [
    {
      id: "A",
      label: "Cart",
      at: [0, 0, 22],
      scale: 1,
      yaw: 0,
      ride: {
        path: "track",
        front: 1,
        rear: -1,
        track: 1.5,
        diameter: 1,
        axles: ["spin"],
        eye: [0, 1.25, 0],
        lamps: [],
      },
    },
    { id: "B", label: "Hatch", at: [0, 0, 14], scale: 1, yaw: 0, opening: [4, 5] },
  ];
  const field = new Field(generate(instance.exports, JSON.stringify(doc)));
  const rotation = [0, 0, 0, 1],
    position = [0, 0, 0],
    pose = { translation: [0, 0, 14], rotation, scale: 1 };
  const set = {
    motionVersion: 1,
    up: "+Y",
    units: "m",
    camera: { eye: [-7, 3, 25], target: [0, 2, 9], fov: 40 },
    weatherSeconds: 2,
    layers: ["site.glb", "actors.glb"],
    lights: [{ id: "practical_1", mount: "A" }],
    poses: [
      {
        id: "A",
        station: 4,
        motion: {
          axles: [{ name: "spin", position: [0, 0.5, 0], rotation }],
          spin: 0,
          size: [2, 2, 4],
          minY: 0,
          center: [0, 1, 0],
        },
      },
      {
        id: "B",
        ...pose,
        pose: 0,
        motion: {
          box: { x: 0, y: 0, z: 14, yaw: 0, width: 6, depth: 0.3, height: 5, label: "Hatch" },
          clip: {
            duration: 2,
            tracks: [
              {
                name: "part",
                property: "position",
                times: [0, 1, 2],
                values: [0, 0, 0, 1, 0, 0, 2, 0, 0],
                position,
                rotation,
              },
            ],
          },
        },
      },
    ],
  };
  const plan = {
    version: 1,
    frames: 5,
    fps: 2,
    travel: {
      actor: "A",
      keys: [
        [0, 4],
        [2, 20],
      ],
    },
    clips: {
      B: [
        [0, 0],
        [0.5, 1],
      ],
    },
  };
  return { doc, field, set, plan, run: () => timeline(doc, field, set, plan) };
}
test("one timebase, local pivots, ordered subsets and repeatability", () => {
  const { plan, run } = example();
  const a = run(),
    b = run();
  assert.deepEqual(a, b);
  assert.ok(a.checks > 90);
  assert.deepEqual(
    a.frames.map((f) => f.clock_s),
    [2, 2.5, 3, 3.5, 4],
  );
  assert.equal(a.frames[3].actors.B.pivots.part.translation[0], 2);
  assert.notDeepEqual(a.frames[0].actors.A.pivots.spin.rotation, a.frames[3].actors.A.pivots.spin.rotation);
  assert.equal(a.mount.light_mounts.practical_1, "A");
  assert.deepEqual(subset(a.frames, "4,0,4"), [a.frames[4], a.frames[0]]);
  assert.throws(() => subset(a.frames, "5"), /range/);
  plan.camera = { seat: "cab" };
  assert.equal(run().frames[0].fov, 69);
  plan.air = true;
  plan.low_noise = true;
  assert.equal(run().frames[0].fog, undefined);
  assert.equal(run().frames[0].low_noise, true);
});
test("closed or delayed obstacle between output samples still rejects the move", () => {
  const { set, plan, run } = example();
  plan.frames = 2;
  plan.fps = 1;
  plan.travel.keys[1][0] = 1;
  plan.clips.B = [
    [0, 0],
    [1, 0],
  ];
  assert.throws(run, /Blocked.*Hatch/);
  plan.clips.B = [
    [0, 0],
    [1, 1],
  ];
  set.poses[1].motion.clip.tracks[0].values[3] = 0;
  assert.throws(run, /Blocked.*Hatch/);
  plan.travel.keys = [
    [0, 4],
    [0.36, 12],
    [1, 4],
  ];
  plan.clips.B = [[0, 0]];
  assert.throws(run, /Blocked.*Hatch/);
});
test("rejects invalid or unsupported controls before invoking a renderer", () => {
  assert.throws(
    () =>
      channel(
        [
          [1, 3],
          [1, 4],
        ],
        1,
        "x",
      ),
    /unordered/,
  );
  const { plan, run, set } = example();
  plan.light_weights = { bad: 2 };
  assert.throws(run, /weight/);
  delete plan.light_weights;
  plan.travel.keys[1][1] = 5000;
  assert.throws(run, /travel/);
  set.motionVersion = 0;
  assert.throws(run, /Re-export/);
});
test("depth stays in cm across all grayscale16 filters, including sky", () => {
  const hdr = Buffer.alloc(33);
  hdr.writeUInt32BE(0x89504e47);
  hdr.writeUInt32BE(13, 8);
  hdr.writeUInt32BE(2, 16);
  hdr.writeUInt32BE(5, 20);
  hdr[24] = 16;
  const raw = deflateSync(
    Buffer.from([0, 0, 0, 20, 22, 1, 0, 0, 20, 22, 2, 0, 0, 0, 0, 3, 0, 0, 10, 11, 4, 0, 0, 0, 0]),
  );
  const head = Buffer.alloc(8);
  head.writeUInt32BE(raw.length);
  head.write("IDAT", 4);
  const p = Buffer.concat([hdr, head, raw, Buffer.alloc(4)]);
  const data = rayDepth(p, 2, 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(data.readUInt16LE(4 * i), 0);
    assert.equal(data.readUInt16LE(4 * i + 2), 5142);
  }
  assert.throws(() => rayDepth(p, 5, 2), /grayscale16/);
});

test("camera adjustments preserve the unedited samples and check every knot", () => {
  const { plan, run } = example();
  plan.camera = {
    keys: [
      [0, -7, 3, 25, 0, 2, 9, 40],
      [2, -5, 3, 22, 0, 1, 6, 43],
    ],
  };
  const original = run().frames;
  plan.camera.offsets = [
    [0.5, 0, 0, 0, 0, 0, 0, 0],
    [1, 0.08, 0, 0, 0, 0, 0, 0],
    [1.5, 0, 0, 0, 0, 0, 0, 0],
  ];
  const changed = run().frames;
  for (const i of [0, 1, 3, 4]) assert.deepEqual(changed[i], original[i]);
  assert.equal(changed[2].eye[0], original[2].eye[0] + 0.08);
  plan.camera.offsets = [
    [0, 0, 0, 0, 0, 0, 0, 0],
    [0.125, 0, 0, 0, 0, 0, 0, -90],
    [0.25, 0, 0, 0, 0, 0, 0, 0],
  ];
  assert.throws(run, /adjusted field/);
  plan.camera.offsets = [[0, 1]];
  assert.throws(run, /camera offsets/);
});

test("paired shadow preview is explicit, stateless and compatible with old plans", () => {
  const { plan, run } = example();
  assert.ok(!JSON.stringify(run().frames).includes("paired_shadows"));
  plan.paired_shadows = true;
  assert.throws(run, /requires low_noise/);
  plan.low_noise = true;
  assert.equal(run().frames[0].paired_shadows, true);
  plan.all_light_shadows = true;
  assert.throws(run, /requires low_noise/);
  plan.all_light_shadows = false;
  plan.taa = 1;
  assert.throws(run, /requires low_noise/);
});

test("extra near-light taps require an explicit paired plan and a valid sample count", () => {
  const { plan, run } = example();
  assert.ok(!JSON.stringify(run().frames).includes("near_shadow_samples"));
  plan.near_shadow_samples = 6;
  assert.throws(run, /requires paired_shadows/);
  plan.paired_shadows = plan.low_noise = true;
  assert.ok(run().frames.every((f) => f.near_shadow_samples === 6));
  for (const v of [0, -1, 17, 2.25, null, "6"]) {
    plan.near_shadow_samples = v;
    assert.throws(run, /near_shadow_samples/);
  }
});
