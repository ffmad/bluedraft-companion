import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, Vector3, AnimationMixer } from "three/webgpu";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { StageFinishes } from "../packages/viewer/stageFinishes.ts";
import { isBlueprintInk, inkOffset } from "../packages/viewer/blueprintInk.ts";
import { embeddedFinish } from "../server/portable-finish.mjs";

const style={version:1, axis:[0,1,0],fade:[-.05,.03],lines:[],driver:{node:"pivot_lid",axis:[1,0,0],radians:[.2,1.2],travel:.08}};
test("a project can only specify finite, bounded ink data",()=>{
  assert.equal(isBlueprintInk(style),true);
  for (const change of [{axis:[0,0,0]}, {fade:[1,0]}, {version:2}, {rib:[1,0,0]}, {lines:[0,1,0,-1,0],rib:[0,1,0]},
      {driver:{...style.driver,travel:Infinity}},{driver:{...style.driver,node:"../bad"}}])
    assert.equal(isBlueprintInk({...style,...change}),false);
});
test("a different hinge, axis and material retain their owner across remounts",()=>{
  const group=new Group(), lid=new Group(), base=new MeshStandardMaterial(), poly=new BoxGeometry();
  lid.name="pivot_lid";
  const solid=new Mesh(poly,base), part=new Mesh(poly,base), glass=new Mesh(poly,new MeshStandardMaterial({transparent:true}));
  group.add(solid,lid,glass); lid.add(part);
  part.userData.bluedraftInk=glass.userData.bluedraftInk=style;
  const finishes=new StageFinishes();
  for(let i=0;i<2;i++){
    finishes.mount(group);
    assert.ok(part.material.outputNode);
    assert.equal(solid.material,base);
    assert.ok(!glass.material.isNodeMaterial);
    finishes.dispose();
    assert.equal(part.material,base);
  }
  lid.name="other";finishes.mount(group);assert.equal(part.material,base);
  finishes.dispose();base.dispose();glass.material.dispose();poly.dispose();
});
test("the empty, half and full reveal are stable on forward or reverse scrubs",()=>{
  for(const [angle,value] of [[0,0],[.7,.04],[1.4,.08],[.7,.04],[0,0]]){
    const q=new Quaternion().setFromAxisAngle(new Vector3(1,0,0),angle);
    assert.ok(Math.abs(inkOffset(style.driver,q)-value)<1e-8);
    assert.ok(Math.abs(inkOffset(style.driver,new Quaternion(...q.toArray().map(x=>-x)))-value)<1e-8);
  }
});
test("Switch is an editable project with both clips, seven controls and four compiled ink surfaces",async()=>{
  const pkg=JSON.parse(fs.readFileSync(new URL("../src/atelier/switch.bdproject",import.meta.url)));
  assert.ok(pkg.files.some(f=>f.path==="root.sculta"));
  assert.ok(pkg.files.some(f=>f.path===pkg.root&&Buffer.from(f.data,"base64").includes("[[build.ink]]")));
  const b=Buffer.from(embeddedFinish(pkg).data,"base64");
  const doc=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)));
  const ruled=doc.nodes.filter(n=>n.extras?.bluedraftInk);
  assert.equal(ruled.length,4);
  for(const n of ruled)assert.ok(isBlueprintInk(n.extras.bluedraftInk));
  assert.equal(doc.animations.filter(c=>c.name.startsWith("joint_")).length,7);
  // Evaluate the original tracks in Node, omitting only browser texture decoding.
  for(const mesh of doc.meshes) for(const p of mesh.primitives) delete p.material;
  const clone=Buffer.from(b);
  const header=Buffer.from(JSON.stringify(doc));
  assert.ok(header.length<=b.readUInt32LE(12));
  clone.fill(32,20,20+b.readUInt32LE(12));
  header.copy(clone,20);
  const scene=await new GLTFLoader().parseAsync(Uint8Array.from(clone).buffer,"");
  const mixer=new AnimationMixer(scene.scene);
  const driver=ruled[0].extras.bluedraftInk.driver;
  const hinge=scene.scene.getObjectByName(driver.node);
  for(const key of ["seq_leap","seq_curious"]){
    const clip=scene.animations.find(a=>a.name===key);
    mixer.clipAction(clip).play();
    const value=t=>{mixer.setTime(t);return inkOffset(driver,hinge.quaternion)};
    assert.ok(Math.abs(value(0))<1e-8);
    assert.ok(Math.abs(value(1))>0.01);
    assert.ok(Math.abs(value(0))<1e-8);
    mixer.stopAllAction();
  }
});

