import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as THREE from "three";
import { fitBox, fitTurn, rotation, survey } from "../src/creation/framing.ts";
import { chapterName, automaticScore } from "../src/creation/score.ts";
import { motion } from "../src/creation/motion.ts";
import { linearControl, phaseMap } from "../src/creation/motion.ts";
import { deckControls, deltaAngle, performancePad } from "../src/creation/control.ts";
import { mixerLevels, fader, level, tempo, PerformanceBus, turn } from "../src/creation/playback.ts";
import {
  deckPeak,
  scratchTrail,
  faderTrail,
  editList,
  performanceCamera,
  takePose,
  hz,
  length,
  mixTrack,
  usable,
  spool,
  stride,
} from "../src/creation/take.ts";
import { observeRun, phaseAt } from "../src/creation/journal.ts";
import { editFilm } from "../src/creation/edit.ts";
import { twinDeck } from "../src/creation/twinDeck.ts";

test("phase scrubbing inverts a full rotation even on an eased round trip", () => {
  const up = new THREE.Vector3(0, 1, 0);
  const angles = [0, 0.1, 0.28, 0.65, 1, 1, 0.65, 0.28, 0.1, 0];
  const track = new THREE.QuaternionKeyframeTrack(
    "record.quaternion",
    angles.map((_, i) => i / 10),
    angles.flatMap((a) => new THREE.Quaternion().setFromAxisAngle(up, 2 * Math.PI * a).toArray()),
  );
  const clip = new THREE.AnimationClip("spin", -1, [track]);
  const at = phaseMap(clip, twinDeck);
  assert.ok(Math.abs(at(0.1) - 0.1) < 0.00001);
  assert.ok(Math.abs(at(1) - 0.4) < 0.00001);
  assert.ok(Math.abs(deltaAngle(Math.PI - 0.09, -Math.PI + 0.2) - 0.29) < 0.00001);
  assert.ok(Math.abs(deltaAngle(-Math.PI + 0.09, Math.PI - 0.2) + 0.29) < 0.00001);
  assert.equal(performancePad(-118), 1);
  assert.equal(performancePad(0), -1);
});

test("live count-in follows the two actual jog planes and hides below them", () => {
  const camera = new THREE.PerspectiveCamera(42, 1.25, 0.1, 20);
  const parts = ["left", "right"].map((side, i) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.2, 32));
    mesh.name = "jog_platter_" + side;
    mesh.position.x = i ? 1 : -1;
    return { mesh };
  });
  const surface = deckControls({ parts, hasDeck: true, camera }, { clientWidth: 800, clientHeight: 640 });
  for (const y of [5, 2, -5]) {
    camera.position.set(0, y, 2);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const marks = surface.labels();
    if (y < 0) assert.deepEqual(marks, []);
    else {
      assert.equal(marks.length, 2);
      for (const { deck, transform } of marks) {
        const axes = transform.slice(7, -1).split(" ").map(Number);
        const center = new THREE.Vector3(deck ? 1 : -1, 0.1, 0).project(camera);
        assert.ok(axes.every(Number.isFinite));
        assert.ok(Math.abs(axes[4] - (center.x + 1) * 400) < 0.001);
        assert.ok(Math.abs(axes[5] - (1 - center.y) * 320) < 0.001);
      }
    }
  }
});

test("only unambiguous straight controls get draggable world-space ranges", () => {
  const parent = new THREE.Group(),
    slider = new THREE.Group();
  parent.scale.set(2, 2, 2);
  parent.position.set(-3, 0, 9);
  slider.name = "slide";
  parent.add(slider);
  parent.updateMatrixWorld(true);
  const track = new THREE.VectorKeyframeTrack(
    "slide.position",
    [0, 0.3, 0.5, 0.8, 1],
    [0, 0, 0, 0.3, 0, 0, 2, 0, 0, 2, 0, 0, 0, 0, 0],
  );
  const clip = new THREE.AnimationClip("fade", -1, [track]);
  const range = linearControl(parent, clip);
  assert.deepEqual(range.start.toArray(), [-3, 0, 9]);
  assert.deepEqual(range.end.toArray(), [1, 0, 9]);
  assert.ok(Math.abs(range.time(0.15) - 0.3) < 1e-6);
  assert.equal(range.time(1), 0.5);
  track.values[4] = 1;
  assert.equal(linearControl(parent, clip), null);
  track.values[4] = 0;
  track.setInterpolation(THREE.InterpolateDiscrete);
  assert.equal(linearControl(parent, clip), null);
});

test("equal-power fade and silent transport work without an audio device", async () => {
  const controls = { [level[0]]: 1, [level[1]]: 1, [tempo[0]]: 0, [tempo[1]]: 1, [fader]: 0.5 };
  const { gain, pitch } = mixerLevels(controls);
  assert.ok(Math.abs(Math.hypot(...gain) - 1) < 1e-6);
  assert.deepEqual(pitch, [0.92, 1.08]);
  const bus = new PerformanceBus(
    () => assert.fail("Muted gesture started audio"),
    () => assert.fail("Unexpected failure"),
  );
  bus.set([true, false], controls, true);
  await bus.start();
  bus.sample(1, controls);
  assert.ok(Math.abs(controls[turn[0]] - (5 / 9) * 0.92) < 1e-6);
  assert.equal(controls[turn[1]], 0);
  bus.turn(1, -0.5 * Math.PI);
  bus.sample(1, controls);
  assert.ok(Math.abs(controls[turn[1]] - 0.75) < 1e-6);
  bus.drop(1);
  bus.cue(0, 0);
  assert.equal(bus.position[0], 0);
  bus.dispose();
});

// Run the shipped processor in an isolated audio-thread harness. No browser
// globals are installed in the test process.
async function transport(sampleRate = 44100, currentFrame = 0) {
  const code = await readFile(new URL("../src/creation/performance.worklet.js", import.meta.url), "utf8");
  let Transport, latest, tape;
  vm.runInNewContext(code, {
    AudioWorkletProcessor: class {
      port = {
        postMessage: (m) => {
          if (m.type === "take") tape = m;
          else latest = m;
        },
      };
    },
    registerProcessor: (name, klass) => {
      assert.equal(name, "bd-twin-transport");
      Transport = klass;
    },
    sampleRate,
    currentFrame,
  });
  const sourceRate = 48000;
  const a = Float32Array.from({ length: sourceRate }, (_, i) => 0.7 * Math.sin(i / 48)),
    zero = new Float32Array(a.length);
  const node = new Transport({
    processorOptions: {
      sourceRate,
      starts: [0, 0],
      stems: [
        [a, zero],
        [zero, a],
      ],
    },
  });
  const send = (m) => node.port.onmessage({ data: m });
  const clock = (blocks) => {
    const l = new Float32Array(128),
      r = new Float32Array(128);
    let on;
    for (let j = 0; j < blocks; j++) {
      l.fill(0);
      r.fill(0);
      on = node.process([], [[l, r]]);
      if (!on) break;
    }
    const peak = (buf) => Math.max(...buf.map(Math.abs));
    return { on, latest, left: peak(l), right: peak(r) };
  };
  return { send, clock, read: () => tape };
}

test("the worklet holds a disc, reverses past zero, resumes at pitch and shuts down cleanly", async () => {
  const { send, clock } = await transport();
  const start = { type: "levels", play: [true, false], gain: [1, 1], pitch: [1, 1], mute: false };
  send(start);
  let a = clock(40);
  assert.ok(a.left > 0.06 && a.right === 0);
  assert.ok(Math.abs(a.latest[0] - 0.11) < 0.03 && a.latest[1] === 0);
  send({ type: "turn", side: 0, by: -0.3 });
  a = clock(24);
  assert.ok(a.left > 0.05 && a.latest[0] < 0);
  a = clock(100);
  assert.ok(Math.abs(a.latest[0] + 0.19) < 0.025 && a.left < 0.00001);
  send({ type: "drop", side: 0 });
  send({ type: "cue", side: 1, to: 0.3 });
  send({ ...start, play: [false, true], pitch: [1, 1.08] });
  const b = clock(150);
  assert.ok(b.right > 0.1 && b.left < 0.00001);
  assert.ok(Math.abs(b.latest[1] - 0.3 - (1.08 * 128 * 150) / 44100) < 0.03);
  send({ ...start, mute: true });
  assert.ok(clock(60).latest[2] < 0.00001);
  send({ type: "stop" });
  assert.equal(clock(1).on, false);
});

test("count-in is excluded from a sample-accurate four-bar take, including fractional blocks", async () => {
  for (const rate of [44100, 48000]) {
    const { send, clock, read } = await transport(rate);
    send({
      type: "levels",
      play: [true, false],
      gain: [0.9, 0.4],
      pitch: [1, 0.95],
      mute: false,
      sliders: [0.1, 1, 1, 0.5, 0.5],
    });
    send({ type: "arm", ...spool(rate), id: 1 });
    assert.ok(clock(2).right > 0.01, "Metronome is present on inactive channel during count-in");
    clock(Math.floor((4.2 * rate) / 128) - 2);
    send({ type: "turn", side: 1, by: -0.15 });
    clock(Math.floor((0.6 * rate) / 128));
    send({ type: "drop", side: 1 });
    send({
      type: "levels",
      play: [true, false],
      gain: [0.2, 0.4],
      pitch: [1, 0.95],
      mute: false,
      sliders: [0.8, 0.8, 0.9, 0.5, 0.5],
    });
    assert.equal(read(), undefined);
    clock(Math.ceil((5.21 * rate) / 128));
    const t = read();
    assert.ok(usable(t));
    assert.equal(t.id, 1);
    assert.equal(t.left.length, rate * length);
    assert.ok(
      t.right.subarray(0, 2 * rate).every((v) => v === 0),
      "No count-in leaks into the idle right channel",
    );
    assert.ok(
      t.right.subarray(2 * rate, 3 * rate).some((v) => Math.abs(v) > 0.001),
      "Manually scratching a paused disc is audible",
    );
    assert.ok(Math.abs(t.motion[(length * hz - 1) * stride] - 7.99) < 0.015);
    assert.ok(Math.abs(takePose(t, 22)[fader] - 0.1) < 0.001);
    assert.ok(Math.abs(takePose(t, 30)[fader] - 0.8) < 0.001);
    assert.deepEqual(editList(t), ["right", "mixer", "right"]);
    assert.ok(performanceCamera(24.3, editList(t), twinDeck.shots).x > 1.5);
  }
});
test("aborted and silent takes cannot replace the master", async () => {
  const { send, clock, read } = await transport();
  const blank = spool(44100);
  assert.equal(usable({ ...blank, rate: 44100 }), false);
  send({ type: "arm", ...blank, id: 1 });
  clock(900);
  send({ type: "abort" });
  clock(2700);
  assert.equal(read(), undefined);
});
test("splice is isolated to the performance and preserves the unedited track", (t) => {
  class Samples {
    constructor({ sampleRate, length }) {
      this.length = length;
      this.sampleRate = sampleRate;
      this.pcm = [new Float32Array(length), new Float32Array(length)];
    }
    getChannelData(c) {
      return this.pcm[c];
    }
  }
  globalThis.AudioBuffer = Samples;
  t.after(() => {
    delete globalThis.AudioBuffer;
  });
  const master = new Samples({ sampleRate: 48000, length: 32 * 48000 });
  for (const buf of master.pcm) buf.fill(0.35);
  const tape = spool(44100);
  tape.left.fill(-0.4);
  tape.right.fill(0.5);
  const edited = mixTrack(master, { ...tape, rate: 44100 });
  assert.equal(edited.length, master.length);
  assert.equal(edited.getChannelData(0)[15 * 48000], master.getChannelData(0)[0]);
  assert.ok(edited.getChannelData(0)[23 * 48000] < -0.2);
  assert.ok(edited.getChannelData(1)[23 * 48000] > 0.25);
  assert.equal(edited.getChannelData(0)[31 * 48000], master.getChannelData(0)[0]);
  assert.ok(master.getChannelData(0).every((v) => v > 0.34));
});

test("camera fitting accounts for perspective, roll, narrow crops and long/tall products", () => {
  for (const aspect of [0.42, 0.8, 1, 1.78, 2.19]) {
    const camera = new THREE.PerspectiveCamera(29, aspect, 0.02, 500);
    for (const extent of [
      [6, 13, 2],
      [2, 3, 12],
      [10, 1, 1],
      [10, 10, 10],
    ]) {
      const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(2, 7, -3), new THREE.Vector3(...extent));
      for (let i = 0; i < 24; i++) {
        camera.rotation.set(0.4 + i * 0.2, i * 0.7, -0.3 + i * 0.03);
        const { center, distance } = fitBox(camera, box, aspect, 0.875, 0.78);
        camera.position.set(0, 0, distance).applyQuaternion(camera.quaternion).add(center);
        camera.updateMatrixWorld(true);
        let fills = 0;
        for (let k = 0; k < 8; k++) {
          const a = box.min,
            b = box.max;
          const p = new THREE.Vector3(k & 1 ? b.x : a.x, k & 2 ? b.y : a.y, k & 4 ? b.z : a.z).project(camera);
          fills = Math.max(fills, Math.abs(p.x) / 0.875, Math.abs(p.y) / 0.78);
          assert.ok(Math.abs(p.z) < 1);
        }
        assert.ok(Math.abs(fills - 1) < 1e-6);
      }
    }
  }
  assert.equal(chapterName(4, { parts: 21, joints: 0 }), "Reveal");
  assert.equal(chapterName(2, { parts: 1, joints: 1 }), "Detail");
});
test("a sliding part fits the surveyed bounds and the survey always restores the resting pose", () => {
  const scene = new THREE.Group();
  const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  m.name = "rod";
  scene.add(m);
  const track = new THREE.VectorKeyframeTrack("rod.position", [0, 0.5, 1], [0, 0, 0, 0, 12, 0, 0, 0, 0]);
  const clip = new THREE.AnimationClip("joint_slide", -1, [track]);
  const rig = motion({ scene, animations: [clip] }, automaticScore(1, 1));
  const { rest, moving } = survey(scene, rig);
  assert.ok(moving.max.y > 11.8);
  assert.equal(rest.max.y, 0.5);
  assert.equal(m.position.y, 0);
  rig.dispose();
});

test("short edit preserves source frames, cut keys and scratch timing", (t) => {
  const cuts = [0, 4, 6, 8, 11.5, 13.5, 16, 18, 20, 22, 24, 25.5, 27, 28];
  const full = editFilm(false, cuts),
    edit = editFilm(true, cuts);
  assert.equal(full.duration, 32);
  assert.deepEqual(full.keys, cuts);
  assert.equal(edit.duration, 16);
  assert.ok(edit.keys.every((t) => Number.isInteger(t * 2)));
  const seen = new Set();
  for (let i = 0; i < 480; i++) {
    const tick = i / 30,
      source = edit.source(tick);
    assert.ok(source >= tick && source < 32 && Math.abs(source * 30 - Math.round(source * 30)) < 0.000001);
    assert.equal(full.source(source), source);
    assert.ok(Math.abs(edit.locate(source) - tick) < 0.00001);
    if (i && Math.abs(source - edit.source((i - 1) / 30) - 1 / 30) > 0.00001) assert.ok(edit.keys.includes(tick));
    seen.add(Math.round(source * 30));
  }
  assert.equal(seen.size, 480);
  class Samples {
    constructor(o) {
      Object.assign(this, o);
      this.pcm = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
    }
    getChannelData(c) {
      return this.pcm[c];
    }
  }
  globalThis.AudioBuffer = Samples;
  t.after(() => {
    delete globalThis.AudioBuffer;
  });
  const master = new Samples({ length: 48000 * 32, sampleRate: 48000, numberOfChannels: 2 });
  const pcm = master.pcm[1];
  pcm[24.25 * 48000] = 0.5;
  assert.equal(full.soundtrack(master), master);
  const short = edit.soundtrack(master);
  assert.equal(short.length, 48000 * 16);
  assert.equal(short.pcm[1][edit.locate(24.25) * 48000], 0.5);
  assert.ok(short.pcm[0].every((v) => v === 0));
});

test("replay inserts only observed build steps and keeps the clock sample-locked", (t) => {
  let now = 1000;
  const recorder = observeRun(() => now);
  for (const [offset, stage] of [
    [0, "unpack"],
    [105, "shape"],
    [246, "shape"],
    [835, "bake"],
    [1036, "validate"],
    [1249, "complete"],
  ]) {
    now = 1000 + offset;
    recorder.record({ available: true, stage });
  }
  now = 2471;
  const log = recorder.finish();
  assert.equal(log.elapsed, 1.471);
  assert.deepEqual(
    log.events.map((m) => m.stage),
    ["unpack", "shape", "bake", "validate", "complete"],
  );
  assert.equal(phaseAt(log, 0.834), "shape");
  assert.equal(phaseAt(log, 0.835), "bake");
  assert.equal(phaseAt(log, 1.248), "validate");
  assert.deepEqual(
    log.tones.map((m) => m.at),
    [0, 0.105, 0.835, 1.036],
  );
  const store = globalThis.AudioBuffer;
  globalThis.AudioBuffer = class Samples {
    constructor(o) {
      Object.assign(this, o);
      this.pcm = Array.from({ length: o.numberOfChannels }, () => new Float32Array(o.length));
    }
    getChannelData(c) {
      return this.pcm[c];
    }
  };
  t.after(() => {
    if (store) globalThis.AudioBuffer = store;
    else delete globalThis.AudioBuffer;
  });
  const master = new AudioBuffer({ length: 48000 * 32, sampleRate: 48000, numberOfChannels: 2 });
  master.pcm[1][24.25 * 48000] = 0.5;
  for (const short of [false, true]) {
    const cut = editFilm(short, [], log),
      base = editFilm(short, []);
    assert.equal(cut.duration, base.duration + 1.5);
    assert.equal(cut.source(0), -1.5);
    assert.equal(cut.source(cut.intro), 0);
    assert.ok(cut.keys.includes(cut.intro));
    const pcm = cut.soundtrack(master);
    assert.equal(pcm.pcm[1][cut.locate(24.25) * 48000], 0.5);
    assert.ok(pcm.pcm[0].subarray(0, 24000).some((v) => Math.abs(v) > 0.01));
    assert.ok(pcm.pcm[0].subarray(72000).every((v) => v === 0));
    for (let i = 0; i < base.duration * 30; i++)
      assert.ok(Math.abs(base.source(i / 30) - cut.source((45 + i) / 30)) < 1e-7);
  }
});

test("a complete turn fits the chosen aperture without pumping the lens", () => {
  const origin = new THREE.Vector3(1.2, 2.7, -2.9);
  assert.equal(rotation(32) - rotation(0), 360);
  for (const aspect of [9 / 16, 0.8, 1, 16 / 9, 2.17]) {
    const lens = new THREE.PerspectiveCamera(22, aspect, 0.01, 500);
    for (const [x, y, z] of [
      [3, 13, 6],
      [9, 0.38, 5],
      [1, 1, 10],
    ]) {
      const box = new THREE.Box3().setFromCenterAndSize(origin, new THREE.Vector3(x, y, z));
      for (const elevation of [4, 24, 63, 89.8]) {
        let radius;
        for (let i = 0; i < 64; i++) {
          lens.position.setFromSphericalCoords(
            1,
            (Math.PI / 180) * (90 - elevation),
            (Math.PI / 180) * rotation(i * 0.5),
          );
          lens.lookAt(0, 0, 0);
          const { center, distance } = fitTurn(lens, box, elevation, 0.87, 0.76);
          assert.equal(distance, radius ?? distance);
          radius = distance;
          lens.position.multiplyScalar(distance).add(center);
          lens.updateMatrixWorld(true);
          for (let k = 0; k < 8; k++) {
            const a = box.min,
              b = box.max;
            const p = new THREE.Vector3(k & 1 ? b.x : a.x, k & 2 ? b.y : a.y, k & 4 ? b.z : a.z).project(lens);
            assert.ok(Math.abs(p.x) <= 0.87001 && Math.abs(p.y) <= 0.76001 && Math.abs(p.z) < 1);
          }
        }
      }
    }
  }
});

test("the film can hand over on a sample within a quantum without adding eight seconds", async () => {
  for (const rate of [44100, 48000]) {
    const drop = 22 * rate,
      head = 20 * rate + 187;
    const { send, clock, read } = await transport(rate, head);
    send({
      type: "levels",
      play: [true, false],
      gain: [0.7, 0.3],
      pitch: [1, 1],
      mute: false,
      sliders: [0, 1, 1, 0.5, 0.5],
    });
    send({ type: "arm", ...spool(rate), id: 8, at: 22 });
    const last = Math.ceil((drop + length * rate - head) / 128);
    clock(last - 1);
    assert.equal(read(), undefined);
    clock(1);
    const t = read();
    assert.ok(usable(t));
    assert.ok(t.right.every((v) => v === 0));
    assert.equal(t.motion[0], 0);
    assert.ok(Math.abs(t.motion[(length * hz - 1) * stride] - 7.99) < 0.01);
    assert.equal(t.left.length, length * rate);
  }
});

test("manipulating one control preserves other glTF rest poses", () => {
  const scene = new THREE.Group(),
    door = new THREE.Group(),
    handle = new THREE.Group();
  door.name = "door";
  handle.name = "handle";
  door.position.y = 5;
  scene.add(door, handle);
  const clips = ["door", "handle"].map(
    (name) =>
      new THREE.AnimationClip("joint_" + name, -1, [
        new THREE.VectorKeyframeTrack(name + ".position", [0, 1], [0, 0, 0, 0, 2, 0]),
      ]),
  );
  const rig = motion({ scene, animations: clips }, automaticScore(4, 5));
  rig.sample(23, { joint_handle: 0.5 });
  assert.equal(door.position.y, 5);
  assert.equal(handle.position.y, 1);
  rig.dispose();
});

test("interaction marks stay short across the angular seam and decay after release", () => {
  const take = { ...spool(48000), rate: 48000 };
  assert.equal(scratchTrail(take, 22, 0), undefined);
  assert.equal(faderTrail(take, 22.3, 0), undefined);
  for (const k of [0, 1]) take.motion[k * stride + 7] = 1;
  take.motion[9] = 3.1;
  take.motion[9 + stride] = -3.1;
  take.motion[2 + stride] = 0.8;
  take.left[230] = 0.7;
  assert.equal(deckPeak(take, 22.01), 1);
  const path = scratchTrail(take, 22.01, 0);
  assert.ok(path.travel > 0.08 && path.travel < 0.09);
  assert.equal(scratchTrail(take, 22.01, 1), undefined);
  assert.equal(scratchTrail(take, 22.31, 0), undefined);
  assert.ok(faderTrail(take, 22.14, 0).fade < 0.6);
  assert.equal(deckPeak(take, 22.12), 0);
});
