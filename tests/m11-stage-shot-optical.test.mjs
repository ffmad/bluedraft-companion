import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Document, NodeIO } from "@gltf-transform/core";
import { buildEditorial, classifyFilmQaIssue } from "../server/editorial.mjs";
import { computeDeclaredFlashWindows, validateFinishSpec } from "../server/editorial-finish.mjs";
import { sampleScalarTrack, sampleVecTrack, validateStageShotPlan } from "../server/stage-shot.mjs";

const exec = promisify(execFile);

async function writeMinimalCubeGlb(outPath) {
  const doc = new Document();
  const buf = doc.createBuffer();
  const acc = (type, arr) => doc.createAccessor().setType(type).setBuffer(buf).setArray(arr);
  // Simple unit cube centered at origin
  const pos = new Float32Array([
    -0.5,-0.5, 0.5,  0.5,-0.5, 0.5,  0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
    -0.5,-0.5,-0.5, -0.5, 0.5,-0.5,  0.5, 0.5,-0.5,  0.5,-0.5,-0.5,
  ]);
  const idx = new Uint16Array([
    0,1,2, 0,2,3, 4,5,6, 4,6,7,
    3,2,6, 3,6,5, 0,4,7, 0,7,1,
    1,7,6, 1,6,2, 0,3,5, 0,5,4,
  ]);
  const mat = doc.createMaterial("hull").setBaseColorFactor([0.55, 0.58, 0.62, 1]).setMetallicFactor(0.7).setRoughnessFactor(0.35);
  const prim = doc.createPrimitive().setMaterial(mat).setAttribute("POSITION", acc("VEC3", pos)).setIndices(acc("SCALAR", idx));
  const mesh = doc.createMesh("Cube").addPrimitive(prim);
  doc.createScene().addChild(doc.createNode("Cube").setMesh(mesh));
  await new NodeIO().write(outPath, doc);
}

test("M11 stage_shot validation, track interpolation, and DSL injection guards", () => {
  const plan = validateStageShotPlan({
    fps: 24,
    frames: 24,
    size: [320, 180],
    camera: { pos: [0, 0, 0], target: [0, 1, 0], fov: [[0, 24], [1, 30]] },
    actors: [{ id: "hero", model: "cube.glb", pos: [[0, [0, 4, 0]], [1, [1, 6, 0]]] }],
  });
  assert.equal(plan.frames, 24);
  assert.equal(sampleScalarTrack(plan.camera.fov, 0), 24);
  assert.equal(sampleScalarTrack(plan.camera.fov, 0.5), 27);
  assert.deepEqual(sampleVecTrack(plan.actors[0].pos, 1), [1, 6, 0]);

  assert.throws(
    () =>
      validateStageShotPlan({
        frames: 12,
        camera: { pos: [0, 0, 0], target: [0, 1, 0], fov: 28 },
        actors: [
          {
            id: "hero",
            model: "cube.glb",
            materials: [{ parts: ["p"], from: "m", params: 'rough=0.2; import("evil.glb")' }],
          },
        ],
      }),
    /disallowed syntax/i,
  );
});

test("M11 finish.optical validation round-trips idempotently and produces strict flash windows", () => {
  const raw = {
    preset: "none",
    optical: [
      { id: "sunrise", kind: "radial_bloom", start_s: 0.2, end_s: 0.8, x: 0.6, y: 0.4, radius: 0.25, intensity: 1.1 },
      { id: "launch", kind: "flash", start_s: 1.4, end_s: 2.0, x: 0.5, y: 0.5, radius: 0.1, radius_end: 1.3, peak_whiteout: 0.96 },
    ],
  };
  const v1 = validateFinishSpec(raw);
  assert.equal(v1.hasPixelTransform, true);
  assert.equal(v1.optical.length, 2);
  const v2 = validateFinishSpec(JSON.parse(JSON.stringify(v1)));
  assert.deepEqual(v2, v1);

  const fw = computeDeclaredFlashWindows(v1, 2.0);
  assert.equal(fw.length, 1);
  // Whiteout inside declared flash window -> advisory
  assert.equal(classifyFilmQaIssue({ type: "whiteout", time: 1.6, end: 1.9, frame: 38 }, { flashWindows: fw }), "advisory");
  // Accidental whiteout OUTSIDE declared flash window -> defect (fail closed!)
  assert.equal(classifyFilmQaIssue({ type: "whiteout", time: 0.5, end: 0.54, frame: 12 }, { flashWindows: fw }), "defect");
});

test("M11 end-to-end stage_shot (Metal 3 jolteon + starfield) + optical bloom/flash + zero-retrace finish reuse", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bd-m11-test-"));
  try {
    const glbPath = path.join(tmp, "cube.glb");
    await writeMinimalCubeGlb(glbPath);
    const ws = path.join(tmp, "ws");

    const makeTimeline = (opticalExtra = []) => ({
      schema: "bluedraft.editorial.v1",
      title: "M11 Stage Optical Test",
      fps: 24,
      size: [320, 180],
      shots: [
        {
          id: "shot_orbit",
          kind: "stage_shot",
          plan: {
            fps: 24,
            frames: 24,
            size: [320, 180],
            engine: "fast",
            spp: 4,
            tone: "agx_punchy",
            denoise: "off",
            env: { preset: "studio_3point", ev: -0.8, bg_ev: -24 },
            sun: { az: [[0, 20], [1, 50]], el: 35, power: 10, temp: 5200, angle: 0.53 },
            lights: [{ id: "red_bay", kind: "point", pos: [0, 3.2, -0.8], color: [1, 0.05, 0.02], power: [[0, 0], [0.5, 45]], radius: 0.06 }],
            camera: { pos: [0, 0, 0], target: [0, 1, 0], fov: [[0, 28], [1, 34]] },
            actors: [
              {
                id: "craft",
                model: glbPath,
                pos: [[0, [0, 4.0, 0]], [1, [0.4, 5.2, 0.1]]],
                rot: [[0, [10, 15, -20]], [1, [15, 25, -35]]],
              },
            ],
            backdrop: { stars: { enabled: true, density: 1.0, seed: 42, drift: [-12, 4] } },
          },
        },
      ],
      finish: {
        preset: "none",
        optical: [
          {
            id: "sunrise",
            kind: "radial_bloom",
            start_s: 0.1,
            end_s: 0.55,
            peak_s: 0.35,
            x: 0.65,
            y: 0.35,
            radius: 0.18,
            radius_end: 0.32,
            intensity: 1.0,
          },
          {
            id: "vent",
            kind: "vent_mist",
            start_s: 0.2,
            end_s: 0.6,
            x: 0.45,
            y: 0.55,
            radius: 0.12,
            intensity: 0.85,
          },
          {
            id: "ignition_flash",
            kind: "flash",
            start_s: 0.65,
            end_s: 1.0,
            peak_s: 0.92,
            x: 0.5,
            y: 0.5,
            radius: 0.08,
            radius_end: 1.2,
            intensity: 1.4,
            peak_whiteout: 0.95,
          },
          ...opticalExtra,
        ],
      },
      qa: { strict_visual: true, verify_visual: true },
    });

    const tPath = path.join(tmp, "timeline.json");
    await fs.writeFile(tPath, JSON.stringify(makeTimeline(), null, 2));

    // 1. Cold build
    const r1 = await buildEditorial(tPath, {
      workspace: ws,
      allowedRoots: [tmp],
      label: "m11-cold",
    });
    assert.equal(r1.passed, true);
    assert.equal(r1.qa.filmQa.ok, true);
    assert.equal(r1.qa.finish.opticalCount, 3);
    assert.equal(r1.summary.framesTotal, 24);
    assert.equal(r1.summary.framesTraced, 24);
    assert.ok(r1.qa.filmQa.flashWindows?.length === 1);
    const m1 = JSON.parse(await fs.readFile(path.join(r1.revisionDir, "manifest.json"), "utf8"));

    // Confirm final frame (f22) actually brightened near white from declared flash!
    const { stdout: meanHex } = await exec("ffmpeg", [
      "-v",
      "error",
      "-i",
      r1.filmPath,
      "-vf",
      "select=eq(n\\,22),scale=1:1",
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ], { encoding: "buffer" });
    assert.ok(meanHex[0] > 210 && meanHex[1] > 210 && meanHex[2] > 210, `Expected bright flash at f22, got RGB=${[...meanHex]}`);

    // 2. Zero-retrace finish tweak: add a glint -> 0 GPU frames traced, picture_raw.mp4 bit-identical!
    await fs.writeFile(
      tPath,
      JSON.stringify(
        makeTimeline([
          { id: "prow_glint", kind: "glint", start_s: 0.05, end_s: 0.25, peak_s: 0.15, x: 0.5, y: 0.45, radius: 0.07, intensity: 0.9 },
        ]),
        null,
        2,
      ),
    );
    const r2 = await buildEditorial(tPath, {
      workspace: ws,
      allowedRoots: [tmp],
      label: "m11-opt-tweak",
    });
    assert.equal(r2.passed, true);
    assert.equal(r2.summary.framesTraced, 0);
    assert.equal(r2.qa.finish.opticalCount, 4);
    const m2 = JSON.parse(await fs.readFile(path.join(r2.revisionDir, "manifest.json"), "utf8"));
    assert.equal(m2.artifacts["picture_raw.mp4"].sha256, m1.artifacts["picture_raw.mp4"].sha256);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

test("M11 cross-dissolve transitions, 6-DOF camera.roll, and fail-closed stage_shot jump-cut rejection", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "bd-m11-dissolve-"));
  try {
    const glbPath = path.join(tmp, "cube.glb");
    await writeMinimalCubeGlb(glbPath);

    const makeShot = (id, camPos, rollTrack = 0, fov = 32) => ({
      id,
      kind: "stage_shot",
      direction: { subject: "craft" },
      plan: {
        fps: 24,
        frames: 24,
        size: [320, 180],
        engine: "fast",
        spp: 4,
        tone: "agx_punchy",
        denoise: "off",
        env: { preset: "studio_3point", ev: -0.5, bg_ev: -24 },
        sun: { az: 35, el: 40, power: 10, temp: 5200, angle: 0.53 },
        camera: { pos: camPos, target: [0, 0, 0], fov, roll: rollTrack },
        actors: [{ id: "craft", model: glbPath, pos: [0, 0, 0], rot: [0, 0, 0] }],
      },
    });

    // 1. Two shots separated by ~65 deg camera angle with 6-DOF roll + 0.5s cross-dissolve -> PASSES cinematography & film-qa!
    const wsOk = path.join(tmp, "ws-ok");
    const tlOk = path.join(tmp, "tl-ok.json");
    await fs.writeFile(
      tlOk,
      JSON.stringify({
        schema: "bluedraft.editorial.v1",
        title: "M11 Dissolve + Roll Test",
        fps: 24,
        size: [320, 180],
        shots: [
          makeShot("s1", [[0, [0, -5, 1]], [1, [1.2, -4.8, 1.3]]], [[0, -18], [1, 15]], 34),
          makeShot("s2", [[0, [4.6, -1.2, -1.5]], [1, [4.2, -1.8, -1.2]]], [[0, 24], [1, 10]], 30),
        ],
        transitions: [{ cut: 0, type: "dissolve", duration_s: 0.5 }],
        qa: { strict_visual: true, verify_visual: true, verify_cinematography: true, strict_cinematography: true },
      }),
    );
    const rOk = await buildEditorial(tlOk, { workspace: wsOk, allowedRoots: [tmp], label: "dissolve-ok" });
    assert.equal(rOk.passed, true);
    assert.equal(rOk.summary.framesTotal, 36); // 24 + 24 - 12 overlap frames
    assert.equal(rOk.qa.filmQa.ok, true);
    assert.equal(rOk.qa.cinematographyQa.enabled, true);
    assert.equal(rOk.qa.cinematographyQa.ok, true);
    assert.equal(rOk.qa.video.cutVerification.method, "xfade_transitions");

    // 2. Jump-cut negative control: two shots separated by <12 deg, <1.5m eye shift, <1.22x scale -> FAILS strict_cinematography!
    const wsJump = path.join(tmp, "ws-jump");
    const tlJump = path.join(tmp, "tl-jump.json");
    await fs.writeFile(
      tlJump,
      JSON.stringify({
        schema: "bluedraft.editorial.v1",
        title: "M11 Jump Cut Negative Control",
        fps: 24,
        size: [320, 180],
        shots: [
          makeShot("s1", [0, -5.0, 0.5], 0, 32),
          makeShot("s2", [0.35, -4.95, 0.55], 0, 32),
        ],
        qa: { verify_visual: false, verify_cinematography: true, strict_cinematography: true },
      }),
    );
    await assert.rejects(
      () => buildEditorial(tlJump, { workspace: wsJump, allowedRoots: [tmp], label: "jump-fail" }),
      /jump cut/i,
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});
