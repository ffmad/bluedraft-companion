import {test} from "node:test";
import assert from "node:assert/strict";
import {Document, NodeIO} from "@gltf-transform/core";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {rigidView} from "../server/rigid-views.mjs";

test("layout views preserve original material, geometry and joint boundaries", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),"bd-rigid-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const io = new NodeIO();
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  const surface = doc.createMaterial("surface");
  const joint = doc.createNode("moving").setTranslation([0,2,0]);
  const other = doc.createNode("fixed");
  scene.addChild(joint).addChild(other);
  function triangle(parent,name,x,material=surface) {
    const xyz = doc.createAccessor().setBuffer(buffer).setType("VEC3")
      .setArray(new Float32Array([x,0,0,x+1,0,0,x,1,0]));
    const p = doc.createPrimitive().setAttribute("POSITION",xyz).setMaterial(material);
    const node = doc.createNode(name).setMesh(doc.createMesh().addPrimitive(p));
    parent.addChild(node);
    return node;
  }
  triangle(joint,"left",1);
  triangle(joint,"right",4);
  triangle(other,"base",0);
  triangle(joint,"coating",10,doc.createMaterial("other"));
  triangle(joint,"offset",20).setTranslation([4,1,0]);
  const driven = triangle(joint,"servo",30);
  const input = doc.createAccessor().setBuffer(buffer).setArray(new Float32Array([0,1])).setType("SCALAR");
  const output = doc.createAccessor().setBuffer(buffer).setArray(new Float32Array([0,0,0,0,0,1])).setType("VEC3");
  const sampler = doc.createAnimationSampler().setInput(input).setOutput(output);
  const channel = doc.createAnimationChannel().setTargetNode(driven).setTargetPath("translation").setSampler(sampler);
  doc.createAnimation().addSampler(sampler).addChannel(channel);
  const original = path.join(dir,"model.glb");
  const preview = path.join(dir,"render.glb");
  await io.write(original,doc);
  const bytes = await fs.readFile(original);
  const audit = await rigidView(original,preview);
  assert.deepEqual(audit,{triangles:6,batches:[{name:"moving",members:["left","right"]}]});
  assert.deepEqual(await fs.readFile(original), bytes);
  const check = (await io.read(preview)).getRoot();
  assert.equal(check.listAnimations()[0].listChannels()[0].getTargetNode().getName(),"servo");
  const mesh = check.listMeshes().find(m=>m.getName()==="moving");
  const p = mesh.listPrimitives()[0];
  assert.equal(p.getMaterial().getName(),"surface");
  assert.deepEqual(Array.from(p.getAttribute("POSITION").getArray()),[1,0,0,2,0,0,1,1,0,4,0,0,5,0,0,4,1,0]);
});
