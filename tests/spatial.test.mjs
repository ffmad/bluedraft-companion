import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createStudioServer } from "../server/studio-server.mjs";
import { spatialRequest, spatialSources } from "../server/spatial.mjs";

import { imagePoint, outline, validMark } from "../src/utils/spatialMarks.ts";

const binary = process.env.BLUEDRAFT_BIN || "bluedraft";
const hasMarks = spawnSync(binary, ["spatial","mark","--help"]).status === 0;
const cli = spawnSync(binary, ["interpret", "--help"]).status === 0;

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spatial-review-"));
  t.after(() => fs.rmSync(root, {force: true, recursive: true}));
  fs.mkdirSync(path.join(root, "project/refs"), {recursive:true});
  return root;
}

test("spatial routes only accept local references under the registered directory", async t => {
  const root = temp(t);
  const dir = path.join(root,"project");
  fs.writeFileSync(path.join(root,"other.jpg"),"");
  fs.symlinkSync(path.join(root,"other.jpg"),path.join(dir,"refs/unsafe.jpg"));
  assert.deepEqual(spatialSources(dir),[]);
  for(const source of ["unsafe.jpg","../other.jpg","-i","http://example.org/clip.mp4"]) {
    await assert.rejects(spatialRequest(binary,dir,{action:"analyze",source}), /Select a project reference/);
  }
  fs.symlinkSync(root,path.join(dir,"spatial"));
  await assert.rejects(spatialRequest(binary,dir,null), /Invalid spatial directory/);
});

test("spatial review round-trips through the local CLI and rejects stale choices", {
  skip: !cli && "requires a BlueDraft binary with the interpret command"
}, async t => {
  const root = temp(t);
  const dir = path.join(root,"project");
  const ref = fileURLToPath(new URL("../samples/bd01-earbuds-case-v2/refs/ref_front.jpg",import.meta.url));
  fs.copyFileSync(ref,path.join(dir,"refs","front.jpg"));
  const {server,getProjects}=createStudioServer({
    roots:[dir], brainDir:path.join(root,"brain"),projectsDir:path.join(root,"projects"),
    watch:false,includeRegisteredWorkspaces:false,
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  try {
    const [p]=getProjects();
    assert.deepEqual(p.spatial.sources,["front.jpg"]);
    const url="http://127.0.0.1:"+server.address().port+"/api/spatial/"+encodeURIComponent(p.id);
    const call=async (body,status=200,query="")=>{
      const res=await fetch(url+query,body ? {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)} : {});
      const result=await res.json();
      assert.equal(res.status,status,JSON.stringify(result));
      return result.report;
    };
    assert.equal(await call(),null);
    const a=await call({action:"analyze",source:"front.jpg"});
    assert.equal(a.scale,"uncalibrated");
    assert.equal(getProjects()[0].spatial.available,true);
    const choice={action:"decide",revision:a.revision,claim:"scale",choice:"set_width",width_mm:213};
    const b=await call(choice);
    assert.equal(b.width_mm,213);
    assert.notEqual(a.revision,b.revision);
    await call({...choice,width_mm:50},400);
    assert.deepEqual(await call(),b);
    if (hasMarks) {
      assert.equal(b.image_size.length, 2);
      assert.ok(Array.isArray(b.suggestions) && b.suggestions.length <= 64);
      for (const points_px of b.suggestions) {
        assert.ok(validMark({kind:"edge",points_px},b.image_size));
      }
      assert.equal(b.marks, undefined);
      const refPath = path.join(dir, "refs", "front.jpg");
      const other = fileURLToPath(new URL("../samples/bd01-earbuds-case-v2/refs/ref_side.jpg", import.meta.url));
      fs.copyFileSync(other, path.join(dir, "refs", "other.jpg"));
      const verify = "?source=front.jpg";
      assert.deepEqual(await call(null, 200, verify), b);
      await call(null, 400, "?source=other.jpg");
      await call(null, 400, "?source=..%2Ffront.jpg");
      const marks = [
        { kind:"edge", points_px:[[1,5],[20,5]], radius_px:1 },
        { kind:"keep_open", points_px:[[10,1],[10,10]], radius_px:2 },
        { kind:"plate", points_px:[[2,20],[12,22],[5,27]] },
        { kind:"unknown", points_px:[[3,25],[11,25],[11,35]] },
        { kind:"lattice", points_px:[[1,1],[30,1],[25,15],[1,15]], pitch_px:6 },
      ];
      const save = { action:"mark", source:"front.jpg", marks, revision:b.revision };
      await call({...save,source:"other.jpg"}, 400);
      await call({...save,revision:a.revision}, 400);
      await call({...save,marks:[{kind:"edge",points_px:[[0,1],[1,1]]}],source:"-i"}, 400);
      assert.deepEqual(await call(), b);
      const c = await call(save);
      assert.notEqual(c.revision, b.revision);
      assert.equal(c.width_mm, 213);
      assert.deepEqual(c.marks, marks);
      assert.deepEqual(await call(null, 200, verify), c);
      await call(save, 400);
      fs.copyFileSync(other, refPath);
      await call(null, 400, verify);
      await call({...save,revision:c.revision,marks:[]}, 400);
      assert.deepEqual(await call(), c);
      fs.copyFileSync(ref, refPath);
      assert.deepEqual(await call({...save,revision:c.revision,marks:[]}), b);
    }
    assert.deepEqual(fs.readdirSync(path.join(dir,"spatial")).filter(f=>f.endsWith(".json")).sort(),
      ["decisions.json","interpretation.json","observations.json"]);
  } finally { await new Promise(r=>server.close(r)); }
});

test("spatial points use analyzed pixels and oriented plates project to the opposite edge", () => {
  const rect = { left:10, top:20, width:640, height:480 };
  assert.deepEqual(imagePoint(rect, [320,240], 210,120), [100,50]);
  assert.deepEqual(imagePoint(rect, [320,240], -400,920), [0,240]);
  assert.deepEqual(outline({kind:"plate",points_px:[[2,2],[6,6],[1,5]]}), [[2,2],[6,6],[4,8],[0,4]]);
  assert.ok(validMark({kind:"edge",points_px:[[0,1],[3,8]]}, [3,8]));
  assert.ok(!validMark({kind:"edge",points_px:[[0,1],[3,8]]}, [3,7]));
});

test("mark requests reject unsafe sources and malformed annotations before launching the CLI", async t => {
  const root = temp(t);
  const dir = path.join(root, "project");
  fs.mkdirSync(path.join(dir, "spatial"));
  fs.writeFileSync(path.join(dir, "spatial", "interpretation.json"), "{}");
  for (const file of ["a.png", "b.mp4"]) fs.writeFileSync(path.join(dir,"refs",file),"");
  fs.symlinkSync(path.join(dir,"refs","a.png"), path.join(dir,"refs","linked.png"));
  const valid = { kind:"edge", points_px:[[1,1],[4,1]] };
  const data = { action:"mark", source:"a.png", marks:[valid], revision:"f".repeat(64) };
  for (const source of ["linked.png","../a.png","b.mp4",false]) {
    await assert.rejects(spatialRequest("no-cli",dir,{...data,source}), /still image/);
    await assert.rejects(spatialRequest("no-cli",dir,null,source), /still image/);
  }
  for (const marks of [
    null, Array(65).fill(valid), [null], [{...valid,source:"/var"}], [{...valid,kind:"hidden"}],
    [{...valid,radius_px:-1}], [{...valid,radius_px:65}], [{...valid,pitch_px:6}], [{...valid,points_px:[[1,1]]}],
    [{kind:"edge",points_px:[[1,1],[Infinity,1]]}], [{kind:"edge",points_px:[[1,1],[1,1]]}],
    [{kind:"plate",points_px:[[0,1],[1,1],[2,1]]}], [{kind:"lattice",pitch_px:0,points_px:[[1,1],[5,1],[5,8]]}],
  ]) await assert.rejects(spatialRequest("no-cli",dir,{...data,marks}), /Invalid spatial marks/);
});

test("automatic fit accepts bounded decisions only and keeps the original review on invalid requests", async t => {
  const dir = path.join(temp(t), "project");
  const report = path.join(dir, "spatial", "interpretation.json");
  fs.mkdirSync(path.dirname(report));
  fs.writeFileSync(report, "{}");
  fs.writeFileSync(path.join(dir, "refs", "input.png"), "");
  const request = {action:"choose", source:"input.png", proposal:"b".repeat(64), answers:{split:"yes"}};
  for (const action of ["propose", "choose"]) {
    const input = action === "propose" ? {action, source:request.source} : request;
    await assert.rejects(spatialRequest("missing-cli", dir, {...input, marks:[]}), /Unexpected proposal input/);
  }
  for (const answers of [
    {split:[0,1]}, {split:"yes, move right"}, {split:false}, ["yes"], null,
    {a:"yes", b:"no", c:"yes", d:"yes", e:"yes", f:"unknown"}
  ]) {
    await assert.rejects(spatialRequest("missing-cli", dir, {...request, answers}), /Invalid decision set/);
  }
  assert.equal(fs.readFileSync(report, "utf8"), "{}");
});

test("dual-view spatial propose/choose rejects unsafe side refs and fits real two-tone enclosure", {
  skip: !cli && "requires a BlueDraft binary with the interpret command"
}, async t => {
  const dir = path.join(temp(t), "project");
  const front = fileURLToPath(new URL("../samples/bd01-earbuds-case-v2/refs/ref_front.jpg", import.meta.url));
  const side = fileURLToPath(new URL("../samples/bd01-earbuds-case-v2/refs/ref_side.jpg", import.meta.url));
  fs.copyFileSync(front, path.join(dir, "refs", "front.jpg"));
  fs.copyFileSync(side, path.join(dir, "refs", "side.jpg"));
  const r0 = await spatialRequest(binary, dir, { action: "analyze", source: "front.jpg" });
  const r1 = await spatialRequest(binary, dir, { action: "decide", revision: r0.revision, claim: "scale", choice: "set_width", width_mm: 66 });
  assert.equal(r1.width_mm, 66);
  await assert.rejects(
    spatialRequest(binary, dir, { action: "propose", source: "front.jpg", side: "../front.jpg" }),
    /still image/
  );
  const prop = await spatialRequest(binary, dir, { action: "propose", source: "front.jpg", side: "side.jpg" });
  assert.equal(prop.method, "general_shape_v1");
  assert.equal(prop.shape.kind, "rounded_enclosure");
  assert.equal(prop.shape.side_depth_measured, true);
  assert.ok(prop.shape.color_split && prop.shape.color_split.y_split_frac > 0.5, JSON.stringify(prop.shape));
  const answers = Object.fromEntries(Object.keys(prop.questions || {}).map(k => [k, "yes"]));
  const chosen = await spatialRequest(binary, dir, {
    action: "choose",
    source: "front.jpg",
    side: "side.jpg",
    proposal: prop.proposal_id,
    answers,
  });
  assert.equal(chosen.ready, true);
  assert.equal(chosen.automatic.method, "general_shape_v1");
  assert.ok(chosen.automatic.side_digest && chosen.automatic.side_digest.length === 64);
});

test("depth survey spatial inspect maps ObjectProxy min_m/max_m into center_m/size_m for SpatialSurvey", {
  skip: !cli && "requires a BlueDraft binary with the interpret command"
}, async t => {
  const dir = path.join(temp(t), "project");
  const spatialDir = path.join(dir, "spatial");
  const bundleDir = path.join(dir, "refs");
  // Build a minimal 6-view RGB-D bundle with a floor + cylindrical column using Python PIL
  const py = spawnSync("python3", ["-c", `
import json, math, pathlib
from PIL import Image
b = pathlib.Path(${JSON.stringify(bundleDir)})
w, h, fx, fy, cx, cy = 80, 60, 60.0, 60.0, 40.0, 30.0
frames = []
for idx, (ox, oz, yaw) in enumerate([(0,-0.3,0),(0.8,-0.2,-0.25),(1.8,0.8,-1.0),(1.8,1.7,-1.9),(0.8,2.1,3.14),(-0.1,1.3,1.57)]):
    cyaw, syaw = math.cos(yaw), math.sin(yaw)
    d_im = Image.new("I;16", (w, h), 0)
    r_im = Image.new("RGB", (w, h), (128, 128, 128))
    dp, rp = d_im.load(), r_im.load()
    for v in range(h):
        for u in range(w):
            rx, ry, rz = (u - cx) / fx, (v - cy) / fy, 1.0
            dx, dy, dz = cyaw * rx + syaw * rz, ry, -syaw * rx + cyaw * rz
            bt, bc = 1e9, (128, 128, 128)
            if dy > 1e-4:
                t = (1.0 - 0.0) / dy
                if 0.2 < t < bt and abs(ox + dx * t) <= 2.5 and 0.0 <= oz + dz * t <= 3.0: bt, bc = t, (190, 170, 140)
            a = dx * dx + dz * dz
            if a > 1e-6:
                bx, bz = ox - 0.85, oz - 1.3
                b1, cc = 2 * (bx * dx + bz * dz), bx * bx + bz * bz - 0.24 * 0.24
                disc = b1 * b1 - 4 * a * cc
                if disc >= 0:
                    t = (-b1 - math.sqrt(disc)) / (2 * a)
                    if 0.2 < t < bt and -0.4 <= dy * t <= 0.98: bt, bc = t, (76, 104, 152)
            dp[u, v] = int(round(bt * 1000)) if bt < 1e8 else 0
            rp[u, v] = bc
    d_im.save(b / f"d{idx}.png"); r_im.save(b / f"r{idx}.png")
    frames.append({"rgb": f"r{idx}.png", "depth": f"d{idx}.png", "time_ms": idx * 200, "intrinsics": [fx, fy, cx, cy], "camera_to_world": [[cyaw, 0, syaw, ox], [0, 1, 0, 0], [-syaw, 0, cyaw, oz], [0, 0, 0, 1]]})
(b / "room.json").write_text(json.dumps({"frames": frames}))
`]);
  if (py.status !== 0) { t.skip("requires python3 + PIL"); return; }
  const interp = spawnSync(binary, ["interpret", path.join(bundleDir, "room.json"), "--out", spatialDir, "--subject", "room"], { encoding: "utf8" });
  assert.equal(interp.status, 0, interp.stderr);
  const inspected = await spatialRequest(binary, dir, null);
  assert.ok(inspected.survey.objects >= 1, JSON.stringify(inspected.survey));
  assert.ok(Array.isArray(inspected.objects) && inspected.objects.length === inspected.survey.objects);
  const obj = inspected.objects[0];
  assert.equal(obj.center_m.length, 3);
  assert.equal(obj.size_m.length, 3);
  assert.ok(obj.center_m.every(Number.isFinite) && obj.size_m.every(n => Number.isFinite(n) && n > 0));
  assert.ok(obj.cylindrical_score >= 0.74, JSON.stringify(obj));
});

test("instant_twin builds photo-projected GLB + verify_mech.json and rejects invalid side_facing", {
  skip: !cli && "requires a BlueDraft binary with Spatial 3.0 commands"
}, async t => {
  const dir = path.join(temp(t), "project");
  fs.copyFileSync("samples/bd01-earbuds-case-v2/refs/ref_front.jpg", path.join(dir, "refs", "front.jpg"));
  fs.copyFileSync("samples/bd01-earbuds-case-v2/refs/ref_side.jpg", path.join(dir, "refs", "side.jpg"));
  const r0 = await spatialRequest(binary, dir, { action: "analyze", source: "front.jpg" });
  await spatialRequest(binary, dir, { action: "decide", revision: r0.revision, claim: "scale", choice: "set_width", width_mm: 66 });
  await assert.rejects(
    spatialRequest(binary, dir, { action: "propose", source: "front.jpg", side: "side.jpg", side_facing: "up" }),
    /Invalid side_facing/
  );
  const prop = await spatialRequest(binary, dir, { action: "propose", source: "front.jpg", side: "side.jpg", side_facing: "left" });
  const answers = Object.fromEntries(Object.keys(prop.questions || {}).map(k => [k, "yes"]));
  await spatialRequest(binary, dir, {
    action: "choose",
    source: "front.jpg",
    side: "side.jpg",
    side_facing: "left",
    proposal: prop.proposal_id,
    answers,
  });
  const built = await spatialRequest(binary, dir, {
    action: "instant_twin",
    source: "front.jpg",
    side: "side.jpg",
    side_facing: "left",
    project_photos: true,
  });
  assert.ok(built.twin, JSON.stringify(built));
  assert.equal(built.twin.projected, true);
  assert.ok(fs.existsSync(path.join(dir, built.twin.blueprint)));
  assert.ok(fs.existsSync(path.join(dir, built.twin.glb)));
  assert.ok(!fs.existsSync(path.join(dir, "spatial_twin_projected.glb")));
  const bakedTwin = path.join(dir, "spatial_twin_baked.glb");
  if (fs.existsSync(bakedTwin) && path.resolve(bakedTwin) !== path.resolve(path.join(dir, built.twin.glb))) {
    assert.deepEqual(fs.readFileSync(bakedTwin), fs.readFileSync(path.join(dir, built.twin.glb)));
  }
  assert.ok(fs.existsSync(path.join(dir, "verify_mech.json")));
  assert.ok(built.twin.mech && built.twin.mech.total_mass_g > 0 && built.twin.mech.passed === true, JSON.stringify(built.twin));
});

test("match_proxies matches scanned PLY room objects via catalogDirs without leaking spec_path and preserves project ID", {
  skip: !cli && "requires a BlueDraft binary with Spatial 3.0 commands"
}, async t => {
  const root = temp(t);
  const scanDir = path.join(root, "room-scan");
  const catDir = path.join(root, "catalog-assets");
  fs.mkdirSync(path.join(scanDir, "refs"), { recursive: true });
  fs.mkdirSync(catDir, { recursive: true });
  // Write a simple ASCII PLY room (4 walls + floor + a 0.50m diameter x 1.2m cylindrical column)
  const pts = [];
  for (let x = -2.0; x <= 2.0; x += 0.12) {
    for (let z = -2.0; z <= 2.0; z += 0.12) pts.push([x, 0.0, z, 180, 175, 165]);
  }
  for (let y = 0.0; y <= 2.4; y += 0.12) {
    for (let a = -2.0; a <= 2.0; a += 0.12) {
      pts.push([a, y, -2.0, 210, 205, 198]);
      pts.push([a, y, 2.0, 210, 205, 198]);
      pts.push([-2.0, y, a, 205, 200, 194]);
      pts.push([2.0, y, a, 205, 200, 194]);
    }
  }
  for (let y = 0.04; y <= 1.24; y += 0.05) {
    for (let k = 0; k < 28; k++) {
      const th = (k / 28) * Math.PI * 2;
      pts.push([0.4 + 0.25 * Math.cos(th), y, -0.3 + 0.25 * Math.sin(th), 140, 110, 90]);
    }
  }
  const ply = [
    "ply",
    "format ascii 1.0",
    `element vertex ${pts.length}`,
    "property float x",
    "property float y",
    "property float z",
    "property uchar red",
    "property uchar green",
    "property uchar blue",
    "end_header",
    ...pts.map(p => `${p[0].toFixed(3)} ${p[1].toFixed(3)} ${p[2].toFixed(3)} ${p[3]} ${p[4]} ${p[5]}`),
  ].join("\n") + "\n";
  fs.writeFileSync(path.join(scanDir, "refs", "room.ply"), ply);
  fs.writeFileSync(path.join(catDir, "column_pedestal.bp.toml"), `[meta]
name = "column_pedestal"
category = "prop"
units = "m"
[layout]
palette = { stone = "8899aa" }
solids = """
:body
col stone cy 0.25,1.20 x=0 y=0.60 z=0 segs=24 r=0
"""
`);
  const { server, getProjects } = createStudioServer({
    roots: [scanDir, catDir],
    brainDir: path.join(root, "brain"),
    projectsDir: path.join(root, "projects"),
    watch: false,
    includeRegisteredWorkspaces: false,
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    const p0 = getProjects().find(p => p.dir === scanDir);
    assert.ok(p0 && p0.id === "room-scan", JSON.stringify(p0));
    assert.ok(p0.spatial.sources.includes("room.ply"));
    const api = "http://127.0.0.1:" + server.address().port + "/api/spatial/" + encodeURIComponent(p0.id);
    const rAnalyze = await fetch(api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "analyze", source: "room.ply" }),
    });
    assert.equal(rAnalyze.status, 200, await rAnalyze.clone().text());
    const analyzed = (await rAnalyze.json()).report;
    assert.ok(analyzed.survey && analyzed.survey.objects >= 1, JSON.stringify(analyzed.survey));

    const rMatch = await fetch(api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "match_proxies", top: 3 }),
    });
    assert.equal(rMatch.status, 200, await rMatch.clone().text());
    const matched = (await rMatch.json()).report;
    assert.ok(matched.proxy_matches && matched.proxy_matches.results.length >= 1, JSON.stringify(matched.proxy_matches));
    const top = matched.proxy_matches.results[0].matches[0];
    assert.equal(top.name, "column_pedestal");
    assert.ok(top.score >= 0.80, JSON.stringify(top));
    assert.equal("spec_path" in top, false, "must never leak host filesystem paths");
    // Ensure project ID remained room-scan even after spatial analysis
    assert.ok(getProjects().some(p => p.id === "room-scan"));
  } finally {
    await new Promise(r => server.close(r));
  }
});
