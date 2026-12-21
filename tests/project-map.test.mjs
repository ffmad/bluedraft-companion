import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectScenes } from "../server/project-scenes.mjs";
import { starter } from "../src/environment/document.ts";
import { usageIndex, locations, affected } from "../src/project/sceneIndex.ts";
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "project-map-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const assets = ["a", "b"].map((key) => {
    const versions = [1, 2].map((n) => ({
      id: key + n,
      dir:path.join(dir,key+n),
      blueprint:{units:"mm",parts:[{id:"box",size:[500,200,450]}],envelope:{width:500,height:200,depth:450}},
      iteration: { number: n },
      name: key,
      glbs: [{ name: "unit" + n + ".glb", mtimeMs: n, sizeKb: 5 }],
    }));
    for(const v of versions){
      fs.mkdirSync(v.dir);
      fs.writeFileSync(path.join(v.dir,v.glbs[0].name),v.id);
    }
    return { key, versions, build: versions[1],decisions:[] };
  });
  const repo = () =>
    projectScenes(
      dir,
      (id) => ["demo", "other"].includes(id) && { id,assets },
      () => assets.flatMap((a) => a.versions),
    );
  const client = repo();
  const add = (name, option = {}) => {
    const doc = starter("blank");
    doc.title = name;
    doc.stage.objects = ["a", "a", "b"].map((key, i) => ({
      project: key + 1,
      asset: "unit1.glb",
      id: "p" + i,
      label: "wheel",
      at: [1, 2, i],
      center:true,
      scale: 2,
      yaw: 80,
      ...option,
    }));
    return client.write("demo", { action: "create", base: { id: "flat", title: "flat" }, doc }).id;
  };
  const update = (...ids) => {
    const selection=ids.map(id=>({id,n:1}));
    const preview=client.write("demo",{action:"preview",to:"a2",selection});
    return {action:"update",to:"a2",revision:"2:5:",selection,key:preview.key};
  };
  return { client, repo, add, update, assets,dir };
}
test("scene updates move only selected model occurrences and keep history after reopening", (t) => {
  const { client, repo, add, update } = fixture(t),
    a = add("A"),
    b = add("B");
  const before = client.get("demo", a, 1);
  client.write("demo", update(a));
  const fresh = repo(),
    after = fresh.get("demo", a, 2);
  assert.deepEqual(fresh.get("demo", a, 1), before);
  assert.deepEqual(
    after.stage.objects,
    before.stage.objects.map((p, i) =>
      i === 2 ? p : { ...p, project: "a2", asset: "unit2.glb", revision: "2:5:" },
    ),
  );
  assert.equal(fresh.get("demo", b).length, 1);
  fresh.write("demo", { action: "restore", id: a, n: 2, from: 1 });
  assert.deepEqual(client.get("demo", a, 3), before);
  assert.deepEqual(client.get("demo", a, 2), after);
  assert.throws(() => fresh.get("other", a, 2));
  assert.deepEqual(fresh.get("other"), []);
});
test("locks, stale heads, changed model, duplicate targets and special bindings fail atomically", (t) => {
  const { client, repo, add, update, assets } = fixture(t),
    a = add("A"),
    b = add("B");
  const editor = repo();
  editor.write("demo", { action: "lock", id: b, n: 1, locked: true });
  assert.throws(() => client.write("demo", update(a, b)), /Unlock/);
  assert.throws(
    () => client.write("demo", { action: "save", id: b, n: 1, doc: starter("blank") }),
    /Unlock/,
  );
  assert.throws(() => client.write("demo", update(a, a)), /elsewhere/);
  assert.throws(() => client.write("demo", update(a, add("C", { clip: "Spin" }))), /individual/);
  editor.write("demo", { action: "lock", id: b, n: 1, locked: false });
  const fresh=update(b);
  fresh.key=editor.write("demo",{...fresh,action:"preview"}).key;
  editor.write("demo",fresh);
  assert.throws(() => client.write("demo", update(a, b)), /elsewhere/);
  assets[0].build.glbs[0].mtimeMs++;
  assert.throws(() => client.write("demo", update(a)), /changed/);
  assert.equal(client.get("demo", a).length, 1);
});
test("384 model families, 72 scenes, 12 environments, distinct scene and placement counts", () => {
  const models = Array.from({ length: 384 }, (_, i) => ({
    key: "m" + i,
    versions: [{ id: "a" + i }, { id: "b" + i }],
  }));
  const scenes = Array.from({ length: 72 }, (_, i) => ({
    id: "s" + i,
    base: { id: "e" + (i % 12), title: "Stage" },
    placements: [
      { build: "a" + i, count: 1 },
      { build: "a383", count: 2 },
      { build: "b383", count: 1 },
    ],
  }));
  const index = usageIndex(models, scenes);
  assert.equal(index.get("m383").length, 72);
  assert.equal(locations(scenes, index.get("m383")).length, 12);
  assert.equal(locations(scenes, index.get("m383"))[0].count, 18);
  assert.equal(
    affected(index.get("m383"), "b383").reduce((n, u) => n + u.count, 0),
    144,
  );
  assert.equal(index.get("m52").length, 1);
});

test("a scene keeps the nested files and props already present in its source environment", (t) => {
  const { assets, client, repo, update } = fixture(t);
  assets[1].versions[0].tags = ["environment"];
  assets[1].versions[0].glbs.push({ name: "sub/barrier.glb", mtimeMs: 10, sizeKb: 2 });
  const env=assets[1].versions[0];
  fs.mkdirSync(path.join(env.dir,"sub"));
  fs.writeFileSync(path.join(env.dir,"sub/barrier.glb"),"barrier");
  fs.writeFileSync(path.join(env.dir,"environment.bdenv.json"),JSON.stringify(starter("range")));
  const doc = starter("range");
  doc.stage.objects = [
    {
      project: "b1",
      asset: "sub/barrier.glb",
      label: "Barrier",
      id: "barrier",center:true,
      at: [2, 0, 7],
      scale: 1,
      yaw: 0,
    },
    { project: "a1", asset: "unit1.glb", label: "Vehicle", id: "truck", center: true, at: [4, 0, 9], scale: 1, yaw: 90 },
  ];
  const original = structuredClone(doc);
  const { id } = client.write("demo", { action: "create", base: { id: "project-b1", title: "Pass" }, doc });
  assert.deepEqual(doc, original);
  const before = client.get("demo", id, 1);
  assert.equal(before.stage.objects[0].revision, "10:2:");
  client.write("demo", update(id));
  const next = repo().get("demo", id, 2);
  assert.equal(next.stage.objects.length, 2);
  assert.deepEqual(next.stage.objects[0], before.stage.objects[0]);
  assert.equal(next.stage.objects[1].project, "a2");
  assert.deepEqual(next.stage.objects[1].at, [4, 0, 9]);
});

test("content pins catch same-size same-time rewrites and stripped revisions cannot adopt them", t=>{
  const {client,add,assets,update}=fixture(t);
  const id=add("Hold"),cmd=update(id),before=client.get("demo",id,1);
  assert.throws(()=>client.write("demo",{...cmd,key:null}),/preview/);
  const source=assets[0].versions[0],file=path.join(source.dir,source.glbs[0].name);
  const stat=fs.statSync(file);
  fs.writeFileSync(file,"zz");
  fs.utimesSync(file,stat.atime,stat.mtime);
  assert.throws(()=>client.write("demo",cmd),/changed/);
  for(const item of before.stage.objects)delete item.revision;
  assert.throws(()=>client.write("demo",{action:"save",id,n:1,doc:before}),/changed/);
  assert.throws(()=>client.write("demo",{action:"inspect",id,n:1}),/changed/);
  assert.equal(client.get("demo",id).length,1);
});

test("a preview is bound to all scene heads, lock transitions and the selected target bytes", t=>{
  const {client,add,assets,update}=fixture(t);
  const id=add("Alpha"),second=add("Bravo"),cmd=update(id,second);
  for(const locked of [true,false])client.write("demo",{action:"lock",id:second,n:1,locked});
  assert.throws(()=>client.write("demo",cmd),/preview/);
  assert.throws(()=>client.write("demo",{...cmd,selection:[{id,n:1}]}),/preview/);
  const newCmd=update(id,second);
  fs.writeFileSync(path.join(assets[0].build.dir,"unit2.glb"),"cc");
  assert.throws(()=>client.write("demo",newCmd),/preview/);
  assert.equal(client.get("demo",id).length,1);
  assert.equal(client.get("demo",second).length,1);
});

test("repeated nested placements retain their exact links and transforms after a parent is changed", async t=>{
  const {client,repo,add,assets,dir}=fixture(t);
  const parent=assets[0].versions[0],child=assets[1].versions[1];
  const leaf={...child,id:"c1",dir:path.join(dir,"c1"),blueprint:{...child.blueprint}};
  fs.mkdirSync(leaf.dir);
  fs.writeFileSync(path.join(leaf.dir,"unit2.glb"),"leaf");
  assets.push({key:"c",versions:[leaf],build:leaf,decisions:[]});
  parent.blueprint.parts=[
    {id:"left",pos:[-10,0,0],sub_glb:"../b2/unit2.glb"},
    {id:"right",pos:[10,0,0],sub_glb:"../b2/unit2.glb"}];
  child.blueprint.parts=[{id:"foot",sub_glb:"../c1/unit2.glb"}];
  const id=add("Road");
  const first=client.index("demo")[0];
  assert.equal(first.pins.nodes.length,4);
  assert.equal(first.pins.instances.length,3);
  const edited=client.get("demo",id,1);
  Object.assign(edited.stage.objects[1],{at:[3,4,8],yaw:32,scale:3});
  client.write("demo",{action:"save",id,n:1,doc:edited});
  parent.blueprint.parts=[];
  leaf.archived=true;
  const latest=repo().index("demo")[0];
  const {pinnedUses}=await import("@bluedraft/brain/project-intelligence.mjs");
  const effects=pinnedUses(latest).find(r=>r.build==="c1");
  assert.equal(effects.count,4);
  assert.deepEqual(effects.instances.map(o=>o.path.join("/")),["left/foot","right/foot","left/foot","right/foot"]);
  assert.deepEqual(effects.instances[3].at,[3,4,8]);
  assert.equal(effects.instances[3].scale,3);
  assert.equal(effects.instances[3].yaw,32);
  assert.equal(first.pins.instances[1].yaw,80);
  assert.throws(()=>client.write("demo",{action:"restore",id,n:2,from:1}),/changed/);
});

test("legacy history stays unknown until an explicit new version is pinned",t=>{
  const {client,repo,add,dir,update}=fixture(t);
  const id=add("Unverified");
  const {DatabaseSync}=process.getBuiltinModule("node:sqlite");
  const db=new DatabaseSync(path.join(dir,"project-scenes.sqlite"));
  try{db.prepare("DELETE FROM scene_pins WHERE id=?").run(id)}finally{db.close()}
  const reopened=repo();
  assert.equal(reopened.index("demo")[0].pins,null);
  assert.throws(()=>client.write("demo",update(id)),/Legacy/);
  const preview=reopened.write("demo",{action:"preview-bind",id,n:1});
  assert.throws(()=>reopened.write("demo",{action:"bind",id,n:1,key:"forged"}),/changed/);
  reopened.write("demo",{action:"bind",id,n:1,key:preview.key});
  assert.equal(reopened.index("demo")[0].n,2);
  assert.throws(()=>client.write("demo",{action:"restore",id,n:2,from:1}),/Legacy/);
});

test("blocked updates cannot bypass connector, animation, edition or footprint checks",t=>{
  const {client,add,assets}=fixture(t);
  const id=add("Bound");
  const to=assets[0].build;
  const report=()=>client.write("demo",{action:"preview",to:"a2",selection:[{id,n:1}]}).scenes[0];
  to.blueprint.ports=[{id:"mount",kind:"pin",pos:[0,0,0],size:[1,2,3],normal:[0,0,1],tolerance:.1}];
  assert.ok(report().reasons.some(s=>s.includes("connector")));
  delete to.blueprint.ports;
  to.blueprint.joints=[{id:"slide",kind:"slide"}];
  assert.ok(report().reasons.some(s=>s.includes("motion")));
  delete to.blueprint.joints;
  to.blueprint.envelope.width=5000;
  assert.ok(report().reasons.some(s=>s.includes("overlap")));
  to.tags=["original"];
  assert.equal(report().blocked,true);
});

