import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import runner from "../packages/project-runtime/project-runner.cjs";
import { lookFile, projectLook } from "../packages/design-brain/shaders.mjs";
import { readLook, saveLook, renderLookModel } from "../server/project-look.mjs";

const look = {version:1,enabled:true,gains:{nap:.55,glaze:.17}};
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"bd-project-look-test-"));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const dir = path.join(root,"source");
  fs.mkdirSync(dir);
  return { project:{id:"test",dir,canDelete:true}, store:path.join(root,"metadata"),
    file:path.join(dir,lookFile) };
}
test("look revision protects an editor against stale writes and malformed source",t=>{
  const {project,store,file} = fixture(t);
  assert.deepEqual(readLook(project,store),{lookRevision:"new"});
  const first = saveLook(project,store,{look,revision:"new"});
  assert.deepEqual(readLook(project,store),first);
  assert.equal(first.look.gains.glaze,.17);
  assert.throws(()=>saveLook(project,store,{look,revision:"new"}),{status:409});
  const off = saveLook(project,store,{look:{...look,enabled:false},revision:first.lookRevision});
  assert.equal(readLook(project,store).look.enabled,false);
  assert.notEqual(off.lookRevision,first.lookRevision);
  fs.writeFileSync(file,"broken");
  assert.ok(readLook(project,store).lookError);
  assert.throws(()=>saveLook(project,store,{look,revision:off.lookRevision}),{status:409});
  assert.equal(fs.readFileSync(file,"utf8"),"broken");
  fs.unlinkSync(file);
  fs.symlinkSync("missing",file);
  assert.ok(readLook(project,store).lookError);
  assert.throws(()=>saveLook(project,store,{look,revision:"new"}),{status:409});
});
test("read-only samples and history get a private overlay, archives remain locked",t=>{
  const {project,store,file} = fixture(t);
  fs.writeFileSync(file,JSON.stringify(look));
  for (const fields of [{canDelete:false},{historyRoot:project.dir}]) {
    const item={...project,id:JSON.stringify(fields),...fields};
    const first=readLook(item,store);
    saveLook(item,store,{look:{...look,enabled:false},revision:first.lookRevision});
    assert.equal(readLook(item,store).look.enabled,false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)),look);
  }
  assert.throws(()=>saveLook({...project,archived:true},store,{look,revision:"new"}),{status:403});
});
test("portable look edits carry a digest and reject invalid settings or programs",()=>{
  const base = runner.applyChanges(null,{"main.bp.toml":"[meta]\n"});
  const edited=runner.applyChanges(base,{[lookFile]:JSON.stringify(look)});
  assert.notEqual(edited.revision,base.revision);
  const file=edited.files.find(f=>f.path===lookFile);
  assert.deepEqual(JSON.parse(Buffer.from(file.data,"base64")),look);
  for(const malformed of [{version:2},{gains:{foo:0}},{gains:{nap:1.1}},{shader:"fn arbitrary() {}"},{gains:{metal:null}},{enabled:0}]){
    const input={...look,...malformed};
    assert.equal(projectLook(input),undefined);
    assert.throws(()=>runner.applyChanges(base,{[lookFile]:JSON.stringify(input)}),/project look/);
  }
});
test("preview can only read an original model in the selected project",async t=>{
  const {project} = fixture(t);
  project.glbs=[{name:"foo.glb"},{name:"../foo.glb"}];
  for(const asset of ["bar.glb","../foo.glb"]){
    await assert.rejects(renderLookModel(project,{look,asset},"not-invoked"),{status:400});
  }
});

test("one shared material can serve two distinct roles without leaking into the next model",async()=>{
  const T = await import("three/webgpu");
  const { StageFinishes } = await import("../packages/viewer/stageFinishes.ts");
  const root = new T.Group();
  const first = new StageFinishes();
  const other = new StageFinishes();
  const geo = new T.BoxGeometry();
  const original = new T.MeshStandardMaterial({roughness:.47,map:new T.Texture()});
  const spare = new T.MeshStandardMaterial();
  spare.userData.bluedraftShader = "off";
  const metal = new T.Mesh(geo,original), wood = new T.Mesh(geo,original), skip = new T.Mesh(geo,spare);
  metal.name="brushed brass"; wood.name="wood"; skip.name="glazed porcelain";
  root.add(metal,wood,skip);
  first.apply({enabled:false,gains:{timber:.1}});
  first.mount(root);
  assert.equal(metal.material.map,original.map);
  assert.notEqual(metal.material,wood.material);
  assert.equal(skip.material,spare);
  assert.deepEqual(first.plan.map(x=>x.id).sort(),["metal","timber"]);
  const independent = new T.Mesh(geo,original);
  independent.name = metal.name;
  other.mount(independent);
  assert.notEqual(independent.material,metal.material);
  first.dispose();
  assert.equal(metal.material,original);
  assert.equal(wood.material,original);
  assert.notEqual(independent.material,original);
  assert.equal(original.roughness,.47);
  other.dispose();
  assert.equal(independent.material,original);
  original.map.dispose(); original.dispose(); spare.dispose(); geo.dispose();
});

test("standalone preview carries data only, with backward compatibility for older players",async()=>{
  const {playerLook,playerPrefix} = await import("../src/shaders/playerLook.ts");
  const html=playerPrefix('<script id="bd-model" type="application/octet-stream">',look);
  const restored=playerLook(html.match(/data-look="([^"]+)"/)[1]);
  assert.deepEqual(restored,projectLook(look));
  assert.deepEqual(playerLook(),{enabled:true,gains:{}});
  assert.throws(()=>playerLook(encodeURIComponent('{"version":2}')),/Unsupported/);
  assert.throws(()=>playerPrefix("no model here",look),/Missing/);
});
