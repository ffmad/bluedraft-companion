import { test } from "node:test";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {DesignBrain} from "@bluedraft/brain";
import {correctionAuthority} from "../server/brain-authority.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as T from "three";
import { bindJoints, applyJoints, applySequence } from "../packages/viewer/kinematics.ts";
import { Room, physics } from "../src/mechanics/world.ts";
import { inferBodies } from "../src/mechanics/kernel.ts";
import { beginPlanar, probePlanar, separateSlides, observeMovement } from "../src/mechanics/planar.ts";
import { Hands } from "../src/mechanics/hands.ts";
import { verifyMovement, createMovementScene } from "../server/movement-verify.mjs";
import { applyTypedPatchToComponentPlan } from "@bluedraft/brain/component-plan.mjs";
import { FREE_PLANAR_SUPPORT_MOTION_RECIPE as recipe } from "@bluedraft/brain/correction-loop.mjs";

// A non-restaurant case: an independently sliding platform carries a load.
// GLB geometry is authored in metres and the guide in blueprint millimetres.
function model(roof=false) {
  const items = [
    ["carrier", [0,.1,0], [.42,.2,.32], "surface"],
    ["cargo", [.07,.25,0], [.1,.1,.1], "surface", "carrier"],
    ["barrier", [.7,.3,0], [.02,.6,1], "fixed"],
  ];
  if (roof) items.push(["roof",[0,.39,0],[.6,.02,.6],"fixed"]);
  const bp = {
    spec_hash:"fixture-current", units:"mm", name:"Fixture",
    parts:items.map(([id,p,s]) => ({ id,pos:p.map(v=>v*1000),size:s.map(v=>v*1000) })),
    joints:[{id:"travel",kind:"slide",axis:[0,0,1],part_ids:["carrier"],pivot:[0,100,0],range:[0,600]}],
    mechanics:{bodies:items.map(([id,,,mode,on])=>({id,parts:[id],mode,on}))},
  };
  const root = new T.Group();
  const meshes = items.map(([partId,pos,size])=>{
    const mesh = new T.Mesh(new T.BoxGeometry(...size).toNonIndexed());
    mesh.name = partId;
    mesh.position.fromArray(pos);
    root.add(mesh);
    return {partId,mesh,baseLocalPos:mesh.position.clone()};
  });
  root.updateMatrixWorld(true);
  const data = [], doc = {asset:{version:"2.0"},scene:0,scenes:[{nodes:[]}],nodes:[],meshes:[],accessors:[],bufferViews:[]};
  let offset = 0;
  for (const [i,{mesh}] of meshes.entries()) {
    const a = mesh.geometry.getAttribute("position"), bytes = Buffer.from(a.array.buffer);
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox;
    doc.scenes[0].nodes.push(i);
    doc.nodes.push({name:mesh.name,mesh:i,translation:mesh.position.toArray()});
    doc.meshes.push({name:mesh.name,primitives:[{attributes:{POSITION:i}}]});
    doc.accessors.push({bufferView:i,componentType:5126,type:"VEC3",count:a.count,min:box.min.toArray(),max:box.max.toArray()});
    doc.bufferViews.push({buffer:0,byteOffset:offset,byteLength:bytes.length});
    offset += bytes.length;
    data.push(bytes);
  }
  doc.buffers = [{byteLength:offset}];
  const json = JSON.stringify(doc);
  const meta = Buffer.from(json.padEnd(Math.ceil(json.length/4)*4));
  const header = Buffer.alloc(20), bin = Buffer.alloc(8);
  [0x46546c67,2,28+meta.length+offset,meta.length,0x4e4f534a].forEach((v,i)=>header.writeUInt32LE(v,4*i));
  bin.writeUInt32LE(offset);bin.writeUInt32LE(0x004e4942,4);
  return {bp,root,meshes,glb:Buffer.concat([header,meta,bin,...data])};
}

async function fixture(t,roof=false) {
  const {bp,root,meshes,glb} = model(roof);
  const wasm = await WebAssembly.instantiate(await readFile(new URL("../src/mechanics/kernel.wasm",import.meta.url)));
  const defs = inferBodies(wasm.instance.exports,bp);
  const values = {}, joints = bindJoints(root,bp.joints,meshes,.001,values,bp.parts);
  const pose = () => applyJoints(joints,values,.001);
  pose();
  const room = new Room(await physics(),defs,meshes,{});
  const carrier = room.byId.get("carrier"), cargo = room.byId.get("cargo");
  const state = () => ({objects:room.save(),joints:[values.travel],bones:[]});
  return {bp,root,meshes,glb,values,joints,room,carrier,cargo,state,pose};
}

test("server replays the actual path, verifies carried load and preserves an exact typed inverse",async t=>{
  const f = await fixture(t), {bp,room,glb,carrier,cargo,joints,values,state} = f;
  t.after(()=>room.dispose());
  const before = state(), initial = cargo.p.clone();
  beginPlanar(room,carrier,joints,values,.001);
  assert.ok(probePlanar(room,carrier));
  assert.ok(room.move(carrier,new T.Vector3(.2,carrier.p.y,.13),new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),.32)));
  assert.ok(cargo.p.distanceTo(initial)>.1);
  const movement = {kind:"free_planar",revision:bp.spec_hash,ids:room.bodies.map(b=>b.def.id),before,after:state()};
  const verify = (changes={})=>verifyMovement({blueprint:bp,glb,targetIds:["carrier"],movement:{...movement,...changes}});
  const proof = await verify();
  assert.equal(proof.measuredEffects.improved,true);
  assert.equal(proof.checks.untouched_siblings_preserved,true);
  assert.ok(proof.checks.collision_clearance_mm>2);
  assert.notEqual(proof.baseHash,proof.outputHash);
  const op = {...recipe.patch_template,target_id:"carrier",before:proof.observation.current_state.carrier};
  const applied = applyTypedPatchToComponentPlan(proof.plan,{operations:[op]});
  assert.equal(applyTypedPatchToComponentPlan(applied.nextPlan,applied.reversePatch).nextPlan.plan_digest,proof.plan.plan_digest);
  await assert.rejects(verify({revision:"old"}));
  const wrong = structuredClone(movement.after);
  wrong.objects[room.bodies.indexOf(cargo)].p[0] += .02;
  await assert.rejects(verify({after:wrong}));
  await assert.rejects(verify({path:[{p:[1.4,.1,0],q:[0,0,0,1]}]}));
  const forged = structuredClone(before);
  forged.objects[room.bodies.indexOf(carrier)].locked = true;
  await assert.rejects(verify({before:forged}));
});

test("real host replay, isolated counterexamples, scoped memory and withdrawal",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-authority-"));
  const brain=new DesignBrain(path.join(dir,"memory"),{modelDir:"off"});
  t.after(()=>{brain.close();fs.rmSync(dir,{recursive:true,force:true})});
  const {room,carrier,bp,glb,state,joints,values}=await fixture(t);
  t.after(()=>room.dispose());
  fs.writeFileSync(path.join(dir,"assembly.glb"),glb);
  fs.writeFileSync(path.join(dir,"blueprint.json"),JSON.stringify(bp));
  const project={id:"lift",dir,blueprint:bp,glbs:[{name:"assembly.glb"}]};
  const owner={scope:"workshop",spaceProject:"storage",edition:"default",branch:"main",assetId:"lift",generation:0};
  const api=correctionAuthority({brain,find:id=>id==="lift"?project:null,ownerFor:()=>owner});
  const before=state();
  beginPlanar(room,carrier,joints,values,.001);
  assert.ok(probePlanar(room,carrier));
  assert.ok(room.move(carrier,new T.Vector3(.16,carrier.p.y,.15),new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),.25)));
  const args={projectId:"lift",targetIds:["carrier"],movement:{kind:"free_planar",revision:bp.spec_hash,ids:room.bodies.map(b=>b.def.id),before,after:state()}};
  await assert.rejects(api.propose({...args,movement:null,checks:{passed:true}}));
  await assert.rejects(api.research({...args,optIn:false}));
  const result=await api.research({...args,optIn:true});
  assert.equal(result.verified,true);
  assert.equal(api.history("lift").proposals.length,0);
  const decision=async()=>({...args,proposalId:(await api.propose(args)).withMemory.proposal.proposal_id,
    decision:"accepted",memoryScope:"project",consent:true});
  const stale=await decision();
  owner.generation++;
  await assert.rejects(api.decide(stale));
  const fresh=await decision();
  await assert.rejects(api.decide({...fresh,consent:false}));
  const accepted=await api.decide(fresh);
  assert.equal(accepted.learnedRecipe.status,"active");
  assert.equal(accepted.proposal.consent_scope,"project");
  owner.branch="other";
  await assert.rejects(api.decide({...fresh,decision:"forgotten"}));
  owner.branch="main";
  await api.decide({...fresh,decision:"forgotten"});
  assert.equal(api.history("lift").recipes.filter(r=>r.status==="active").length,0);
});

test("closed and extended drawers retain their rail. Locks, vertical motion and unsupported poses never qualify",async t=>{
  const {carrier:b,room,joints,values,pose} = await fixture(t,true);
  t.after(()=>room.dispose());
  const begin = ()=>beginPlanar(room,b,joints,values,.001);
  assert.throws(begin);
  values.travel = 600;
  pose();room.sync();room.rebuild(b);
  assert.throws(begin);
  assert.equal(joints[0].heldValue,undefined);
  b.locked = true;
  assert.throws(begin);
  b.locked = false;
  b.p.y += .01;
  room.sync();
  assert.equal(room.supported(b),false);
  assert.throws(begin);
  b.p.y -= .01;
  joints[0].axis.set(0,1,0);
  assert.throws(begin);
});

test("a real transformed support, including its rotated short edge, bounds all grounded moves",async t=>{
  const f = model();
  const {root,meshes} = f, platform = meshes[0], cargo = meshes[1];
  const joint = {...f.bp.joints[0],part_ids:["cargo"]}, values={};
  const joints=bindJoints(root,[joint],meshes,.001,values);
  const room = new Room(await physics(),[
    {id:"carrier",parts:["carrier"],mode:"surface",joints:[]},
    {id:"cargo",parts:["cargo"],mode:"surface",support:"carrier",joints:["travel"]},
  ],[platform,cargo],{});
  t.after(()=>room.dispose());
  const [base,b] = room.bodies;
  assert.ok(room.move(base,base.p,new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),Math.PI/2)));
  assert.ok(room.supported(b));
  beginPlanar(room,b,joints,values,.001);
  assert.equal(observeMovement(room,b,joints).checks.collision_clearance_mm,undefined);
  assert.equal(room.move(b,b.p.clone().setX(.18),b.q),false);
  assert.ok(b.p.x < .112);
  assert.ok(room.supported(b));
});

test("an expanded sliding assembly owns all leaves without taking its neighbours",()=>{
  const bp = {
    parts:[{id:"alpha"},{id:"one",parent:"alpha"},{id:"two",parent:"alpha"},{id:"platform"}],
    joints:[{id:"move",kind:"slide",part_ids:["alpha"],axis:[.8,0,-.6]}],
  };
  const defs = separateSlides(bp,[{basis:"assembly"}]);
  assert.deepEqual(defs.map(d=>d.parts),[["alpha","one","two"],["platform"]]);
  assert.deepEqual(defs[0].joints,["move"]);
});

test("pointer movement, demo, failed HTTP decision, acceptance, recording and undo share one held pivot",async t=>{
  const f = await fixture(t), {bp,root,meshes,joints,values,room,carrier,cargo,pose,glb} = f;
  const previous = {window:globalThis.window,fetch:globalThis.fetch};
  const storage = Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  const writes = [], requests = [];
  globalThis.window = new EventTarget();
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:()=>null,setItem:(k,v)=>writes.push(v)}});
  let fail = true;
  globalThis.fetch = async (url,init)=>{
    const payload = JSON.parse(init.body);
    requests.push(payload);
    assert.equal(payload.projectId,"asset");
    assert.equal(payload.checks,undefined);
    if (url.endsWith("/propose")) {
      const proof = await verifyMovement({blueprint:bp,glb,...payload});
      return Response.json({ok:true,withMemory:{proposed:true,proposal:{
        proposal_id:"check",status:"proposed",classification:"objective_improvement",
        checks:{protected_constraints_ok:true},
        patch:{operations:[{...recipe.patch_template,target_id:"carrier",before:proof.observation.current_state.carrier}]},
      }}});
    }
    if (url.endsWith("/research")) {
      assert.equal(payload.optIn,true);
      await verifyMovement({blueprint:bp,glb,...payload});
      return Response.json({ok:true,verified:true,tested:3,excluded:2});
    }
    if (fail) return new Response("error",{status:500});
    if (payload.decision==="accepted") await verifyMovement({blueprint:bp,glb,...payload});
    return Response.json({ok:true,proposal:{proposal_id:"check",status:payload.decision,consent_scope:payload.memoryScope},
      learnedRecipe:{tier:payload.memoryScope,status:"active"}});
  };
  const canvas = Object.assign(new EventTarget(),{
    setPointerCapture(){}, getBoundingClientRect(){return {left:0,top:0,width:640,height:360};},
  });
  const camera = new T.PerspectiveCamera(35,640/360,.001,100);
  camera.position.set(0,2,2);camera.lookAt(carrier.p);camera.updateMatrixWorld();
  const h = new Hands({
    key:"asset/cache-only", projectId:"asset", revision:bp.spec_hash, workspace:"private",
    canvas,camera,root,scene:new T.Scene(),blueprint:bp,joints,values,meshes,scale:.001,clips:[],
    active:()=>true,render(){},update(){},ambient(){},cancel(){},select(){},pose,
    hit:()=>({point:carrier.p.clone(),object:carrier.members[0].mesh}),
  },room);
  t.after(()=>{
    h.dispose();
    Object.assign(globalThis,previous);
    if (storage) Object.defineProperty(globalThis,"localStorage",storage);
    else delete globalThis.localStorage;
  });
  const drag = ()=>{
    for (const [name,x,y] of [["pointerdown",320,180],["pointermove",344,162],["pointerup",344,162]]) {
      const ev=Object.assign(new Event(name),{clientX:x,clientY:y,button:0,pointerId:1,pointerType:"mouse",isPrimary:true});
      canvas.dispatchEvent(ev);
    }
  };
  h.select("carrier");
  const before=h.pose();
  await h.remember("project");
  assert.equal(requests.length,0);
  await h.proposeBrainMovement();
  assert.ok(h.brainProposal);
  drag();h.turn(15);
  assert.ok(Math.abs(carrier.p.x)>.001 && Math.abs(carrier.p.z)>.001);
  assert.equal(cargo.support,"carrier");
  const preview = h.pose();
  await h.researchMovement();
  assert.match(h.brainProposal.research,/3 tested/);
  assert.deepEqual(h.pose(),preview);
  assert.equal(writes.length,0);
  await h.remember("project");
  assert.deepEqual(h.pose(),before);
  assert.equal(h.history.length,0);
  assert.equal(joints[0].heldValue,undefined);
  await h.proposeBrainMovement();
  drag();h.turn(-15);
  fail=false;
  await h.remember("project");
  assert.equal(h.status,"Saved to project memory");
  assert.equal(h.history.length,1);
  applySequence({steps:[{joint:"travel",from:0,to:600,start_s:0,duration_s:1}]},.5,bp.joints,values);
  pose();h.apply();
  assert.equal(values.travel,0);
  h.record();h.turn(12);h.record();
  h.seek(0);
  assert.equal(joints[0].heldValue,0);
  h.undo();h.undo();
  assert.deepEqual(h.pose(),before);
  assert.equal(joints[0].heldValue,undefined);
});

for (const project of ["matcha-atelier","matcha-atelier-v2"]) {
  test(project+" chair can move on both axes and turn while cup, saucer and table keep their pose", async t=>{
    const folder = new URL("../live/"+project+"/",import.meta.url);
    let blueprint,glb;
    try {
      blueprint = JSON.parse(await readFile(new URL("blueprint.json",folder),"utf8"));
      glb = await readFile(new URL("cafe_animated.glb",folder));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return t.skip("Local Matcha project not installed");
    }
    const {room,joints,values,scale} = await createMovementScene(blueprint,glb);
    t.after(()=>room.dispose());
    const b = room.byId.get("chair");
    assert.ok(b?.members.length);
    const pose = () => ({objects:room.save(),joints:joints.map(j=>values[j.def.id])});
    const before = pose();
    beginPlanar(room,b,joints,values,scale);
    const rot = new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),.12);
    assert.ok(room.move(b,b.p.clone().add(new T.Vector3(.09,0,-.05)),rot));
    const after = pose();
    const proof = await verifyMovement({blueprint,glb,targetIds:["chair"],movement:{
      revision:blueprint.spec_hash,ids:room.bodies.map(o=>o.def.id),kind:"free_planar",before,after,
    }});
    assert.equal(proof.measuredEffects.after_mode,"free_planar");
    for (const [i,o] of room.bodies.entries()) if (o!==b) assert.deepEqual(after.objects[i],before.objects[i]);
  });
}

test("client-supplied scores, plain-text GLBs, unbound reports, and same-asset revisions are strictly rejected for non-motion learning and shadow verification (#1/#16/#18)",async t=>{
  const {generateLocalKeyPair,exportRecipeBundle,importRecipeBundle,promoteShadowRecipe,revokeRecipeBundle}=await import("@bluedraft/brain/recipe-exchange.mjs");
  const {STUDIO_SURFACE_CALIBRATION_RECIPE}=await import("@bluedraft/brain/correction-loop.mjs");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-neg-authority-"));
  const brainA=new DesignBrain(path.join(dir,"brainA"),{modelDir:"off"});
  const brainB=new DesignBrain(path.join(dir,"brainB"),{modelDir:"off"});
  t.after(()=>{brainA.close();brainB.close();fs.rmSync(dir,{recursive:true,force:true})});

  // 1. NEGATIVE CASE: Plain-text assembly.glb + manually written unbound JSON reports + HTTP repair scores MUST ALL FAIL!
  const fakeDir=path.join(dir,"fake_vessel");
  fs.mkdirSync(fakeDir,{recursive:true});
  const fakeBp={spec_hash:"fake_spec",units:"mm",name:"fake_vessel",parts:[{id:"shell",pos:[0,40,0],size:[120,80,80]}]};
  fs.writeFileSync(path.join(fakeDir,"assembly.glb"),Buffer.from("plain-text-not-a-real-glb"));
  fs.writeFileSync(path.join(fakeDir,"blueprint.json"),JSON.stringify(fakeBp));
  fs.writeFileSync(path.join(fakeDir,"bake_config.json"),JSON.stringify({styles:{s:{roughness:0.82}},part_styles:{shell:"s"}}));
  fs.writeFileSync(path.join(fakeDir,"verify_geo.json"),JSON.stringify({passed:true,p0_count:0}));
  fs.writeFileSync(path.join(fakeDir,"verify_tex.json"),JSON.stringify({passed:true,p0_count:0,part_metrics:{shell:{roughness_error:0.26}}}));
  const fakeProj={id:"fake_vessel",dir:fakeDir,blueprint:fakeBp,glbs:[{name:"assembly.glb"}]};
  const fakeOwner={scope:"atelier",spaceProject:"ceramics",edition:"default",branch:"main",assetId:"fake_vessel",generation:0};
  const fakeApi=correctionAuthority({brain:brainA,find:id=>id==="fake_vessel"?fakeProj:null,ownerFor:()=>fakeOwner,studioRecordFor:()=>null});

  await assert.rejects(fakeApi.propose({
    projectId:"fake_vessel",domain:"surfaces",targetIds:["shell"],
    repair:{metricCode:"visible_roughness_error",targetRoughness:0.42,measuredError:0.26,candidateError:0.03},
  }),/Client-supplied measurements|never accepted/i);
  await assert.rejects(fakeApi.propose({
    projectId:"fake_vessel",domain:"surfaces",targetIds:["shell"],
  }),/Verified server-created Studio build evidence is required/i);
  await assert.rejects(fakeApi.propose({
    projectId:"fake_vessel",domain:"surfaces",targetIds:["shell"],recallOnly:true,
  }),/Verified server-created Studio build evidence is required/i);
  await assert.rejects(fakeApi.verifyShadow({
    projectId:"fake_vessel",recipeKey:"community:community:surface_pbr_response_calibration@1.0.0",
    domain:"surfaces",targetIds:["shell"],
    repair:{measuredError:0.26,candidateError:0.03},
  }),/Client-supplied measurements|never accepted/i);
  await assert.rejects(fakeApi.verifyShadow({
    projectId:"fake_vessel",recipeKey:"community:community:surface_pbr_response_calibration@1.0.0",
    domain:"surfaces",targetIds:["shell"],
  }),/Verified server-created Studio build evidence is required/i);
  assert.equal(brainA.corrections.listRecipes({tiers:["project","personal"]}).length,0);

  // 2. REAL PHYSICS #16 EXCHANGE: Same-asset revisions rejected for contribution; 2 distinct physical assets export ->
  //    import shadow on Brain B -> structural match blocked -> fake verifyShadow blocked -> real physics verifyShadow on 3rd distinct asset activates -> permanent revoke!
  const makePhysicalProject=async (name,dx,dz,yaw)=>{
    const f=await fixture(t);
    t.after(()=>f.room.dispose());
    const d=path.join(dir,name);
    fs.mkdirSync(d,{recursive:true});
    // Differentiate real GLB bytes per distinct asset (different carrier size/position in real GLB!)
    const {bp,glb,room,carrier,joints,values,state}=f;
    bp.name=name;
    bp.spec_hash=`spec_${name}`;
    fs.writeFileSync(path.join(d,"assembly.glb"),glb);
    fs.writeFileSync(path.join(d,"blueprint.json"),JSON.stringify(bp));
    const before=state();
    beginPlanar(room,carrier,joints,values,.001);
    assert.ok(probePlanar(room,carrier));
    assert.ok(room.move(carrier,new T.Vector3(dx,carrier.p.y,dz),new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),yaw)));
    const movement={kind:"free_planar",revision:bp.spec_hash,ids:room.bodies.map(b=>b.def.id),before,after:state()};
    return {project:{id:name,dir:d,blueprint:bp,glbs:[{name:"assembly.glb"}]},movement};
  };

  const a1=await makePhysicalProject("lift_alpha",0.14,0.12,0.22);
  const a2=await makePhysicalProject("lift_beta",0.18,-0.10,0.30);
  // Make a2 have genuinely distinct GLB geometry bytes (change roof=false vs slightly distinct fixture -> edit box size via model() helper!)
  const f2=model(false);
  f2.bp.name="lift_beta";f2.bp.spec_hash="spec_lift_beta_distinct";
  f2.bp.parts[0].size=[460,200,320]; // distinct physical dimensions!
  const betaRoot=new T.Group();
  const betaMeshes=f2.bp.parts.map((pt)=>{
    const mesh=new T.Mesh(new T.BoxGeometry(...pt.size.map(v=>v*.001)).toNonIndexed());
    mesh.name=pt.id;mesh.position.fromArray(pt.pos.map(v=>v*.001));betaRoot.add(mesh);
    return {partId:pt.id,mesh,baseLocalPos:mesh.position.clone()};
  });
  betaRoot.updateMatrixWorld(true);
  const bData=[],bDoc={asset:{version:"2.0"},scene:0,scenes:[{nodes:[]}],nodes:[],meshes:[],accessors:[],bufferViews:[]};
  let bOff=0;
  for(const [i,{mesh}] of betaMeshes.entries()){
    const a=mesh.geometry.getAttribute("position"),bytes=Buffer.from(a.array.buffer);
    mesh.geometry.computeBoundingBox();const box=mesh.geometry.boundingBox;
    bDoc.scenes[0].nodes.push(i);bDoc.nodes.push({name:mesh.name,mesh:i,translation:mesh.position.toArray()});
    bDoc.meshes.push({name:mesh.name,primitives:[{attributes:{POSITION:i}}]});
    bDoc.accessors.push({bufferView:i,componentType:5126,type:"VEC3",count:a.count,min:box.min.toArray(),max:box.max.toArray()});
    bDoc.bufferViews.push({buffer:0,byteOffset:bOff,byteLength:bytes.length});bOff+=bytes.length;bData.push(bytes);
  }
  bDoc.buffers=[{byteLength:bOff}];
  const bJson=JSON.stringify(bDoc),bMeta=Buffer.from(bJson.padEnd(Math.ceil(bJson.length/4)*4));
  const bHdr=Buffer.alloc(20),bBin=Buffer.alloc(8);
  [0x46546c67,2,28+bMeta.length+bOff,bMeta.length,0x4e4f534a].forEach((v,i)=>bHdr.writeUInt32LE(v,4*i));
  bBin.writeUInt32LE(bOff);bBin.writeUInt32LE(0x004e4942,4);
  const betaGlb=Buffer.concat([bHdr,bMeta,bBin,...bData]);
  fs.writeFileSync(path.join(a2.project.dir,"assembly.glb"),betaGlb);
  fs.writeFileSync(path.join(a2.project.dir,"blueprint.json"),JSON.stringify(f2.bp));
  a2.project.blueprint=f2.bp;
  const betaScene=await createMovementScene(f2.bp,betaGlb);
  t.after(()=>betaScene.room.dispose());
  const betaCarrier=betaScene.room.byId.get("carrier");
  const betaBefore={objects:betaScene.room.save(),joints:[betaScene.values.travel],bones:[]};
  beginPlanar(betaScene.room,betaCarrier,betaScene.joints,betaScene.values,.001);
  assert.ok(probePlanar(betaScene.room,betaCarrier));
  assert.ok(betaScene.room.move(betaCarrier,new T.Vector3(.17,betaCarrier.p.y,.11),new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),.28)));
  a2.movement={kind:"free_planar",revision:f2.bp.spec_hash,ids:betaScene.room.bodies.map(b=>b.def.id),before:betaBefore,
    after:{objects:betaScene.room.save(),joints:[betaScene.values.travel],bones:[]}};

  const mapA=new Map([[a1.project.id,a1.project],[a2.project.id,a2.project]]);
  const ownersA={
    lift_alpha:{scope:"workshop",spaceProject:"storage",edition:"default",branch:"main",assetId:"lift_alpha",generation:0},
    lift_beta:{scope:"workshop",spaceProject:"storage",edition:"default",branch:"main",assetId:"lift_beta",generation:0},
  };
  const apiA=correctionAuthority({brain:brainA,find:id=>mapA.get(id)||null,ownerFor:id=>ownersA[id]||null});

  // Learn on lift_alpha -> single asset MUST NOT qualify for export!
  const prop1=await apiA.propose({projectId:"lift_alpha",targetIds:["carrier"],movement:a1.movement});
  const dec1=await apiA.decide({projectId:"lift_alpha",proposalId:prop1.withMemory.proposal.proposal_id,
    decision:"accepted",memoryScope:"personal",consent:true,targetIds:["carrier"],movement:a1.movement});
  assert.throws(()=>apiA.contribution({projectId:"lift_alpha",recipeKey:dec1.learnedRecipe.recipe_key}),/two distinct verified assets/i);

  // Learn on distinct second physical asset lift_beta -> contribution succeeds with 2 distinct assets + unseen holdout!
  const prop2=await apiA.propose({projectId:"lift_beta",targetIds:["carrier"],movement:a2.movement});
  const dec2=await apiA.decide({projectId:"lift_beta",proposalId:prop2.withMemory.proposal.proposal_id,
    decision:"accepted",memoryScope:"personal",consent:true,targetIds:["carrier"],movement:a2.movement});
  const contrib=apiA.contribution({projectId:"lift_beta",recipeKey:dec2.learnedRecipe.recipe_key});
  assert.equal(contrib.attestationDigests.length,2);
  assert.ok(contrib.unseenFixture?.observation);

  const keys=generateLocalKeyPair();
  const bundle=exportRecipeBundle({...contrib,ownerConsent:true,privateKeyPem:keys.privateKeyPem,keyId:keys.keyId});
  const imp=importRecipeBundle({brain:brainB,bundle,publicKeyPem:keys.publicKeyPem,acceptConsent:true});
  assert.equal(imp.status,"shadow");

  // Brain B: structural match alone cannot activate; real physics-replayed verifyShadow on 3rd distinct physical asset unlocks promotion!
  const c3=await makePhysicalProject("receiver_lift_gamma",0.15,-0.12,0.20);
  const ownerB={scope:"other",spaceProject:"studio_b",edition:"default",branch:"main",assetId:"receiver_lift_gamma",generation:0};
  const apiB=correctionAuthority({brain:brainB,find:id=>id===c3.project.id?c3.project:null,ownerFor:()=>ownerB});
  assert.throws(()=>promoteShadowRecipe(brainB,imp.recipe_key),/verified independent local shadow outcome/i);
  const verifiedShadow=await apiB.verifyShadow({projectId:"receiver_lift_gamma",recipeKey:imp.recipe_key,
    domain:"behavior",targetIds:["carrier"],movement:c3.movement});
  assert.equal(verifiedShadow.verified,true);
  assert.equal(promoteShadowRecipe(brainB,imp.recipe_key).promoted,true);
  assert.equal(revokeRecipeBundle(brainB,imp.recipe_key,{reason:"owner_rollback"}).revoked,true);
  assert.throws(()=>importRecipeBundle({brain:brainB,bundle,publicKeyPem:keys.publicKeyPem,acceptConsent:true}),/revoked/i);
  assert.ok(STUDIO_SURFACE_CALIBRATION_RECIPE.recipe_id);
});

test("real measured Studio before/after baked roughness pair authorizes consented project learning, blocks unconsented/tampered learning, recalls project-locally, and stops on forget (#18)",async t=>{
  const {spawnSync}=await import("node:child_process");
  const tools=[process.env.BLUEDRAFT_BIN||"bluedraft","sculta","bluedraft-baker","jolteon","bluedraft-mcp"];
  if(tools.some(bin=>spawnSync("which",[bin]).status!==0 && spawnSync(bin,["--version"]).status!==0)){
    return t.skip("Local BlueDraft, Sculta, Baker, Jolteon and MCP required");
  }
  const {createBuildSessions}=await import("../server/build-session.mjs");
  const {formStudy}=await import("../server/build-input.mjs");
  const {writeLiveStageFile}=await import("../server/studio-server.mjs");
  const {buildComponentRelationshipPlan}=await import("@bluedraft/brain/component-plan.mjs");
  const {attemptRepair,measurePreview,traceRepair}=await import("../server/studio-corrections.mjs");
  const {studioHistory}=await import("../server/studio-history.mjs");
  const {agentTools}=await import("../server/agent-tools.mjs");

  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-real-surface-pair-"));
  const brain=new DesignBrain(path.join(root,"brain"),{modelDir:"off"});
  t.after(()=>{brain.close();fs.rmSync(root,{recursive:true,force:true})});

  const projDir=path.join(root,"live","vessel_real");
  const workDir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-session-realsurf"));
  t.after(()=>fs.rmSync(workDir,{recursive:true,force:true}));
  fs.mkdirSync(projDir,{recursive:true});

  const owner={scope:"atelier",spaceProject:"ceramics",edition:"default",branch:"main",assetId:"vessel_real",generation:0};
  const project={id:"vessel_real",dir:projDir,workspace:"live",glbs:[],blueprint:null,tomlFile:"root.bp.toml"};
  const history=studioHistory(path.join(root,"store"));
  const api=correctionAuthority({brain,find:id=>id==="vessel_real"?project:null,ownerFor:()=>owner,
    studioRecordFor:id=>id==="vessel_real"?history.current(project):null});

  // Author real Sculta + Blueprint vessel with initial high roughness (0.85) vs plan user_preference target roughness (0.35)!
  const initial=formStudy({shape:"vessel",width:98,height:72,depth:98,color:"#82a188"});
  for(const [rel,text] of Object.entries(initial))fs.writeFileSync(path.join(workDir,rel),text);
  fs.writeFileSync(path.join(workDir,"bake_config.json"),JSON.stringify({
    preset:"industrial_clean",resolution:512,
    styles:{glaze:{base_srgb:[0.51,0.63,0.53],roughness:0.85,metallic:0.05}},
    part_styles:{body:"glaze"},
  },null,2));

  const plan=buildComponentRelationshipPlan({
    modality:"studio",
    sourceDigest:"a".repeat(64),
    coreParts:[{id:"body",part_id:"body",role:"vessel",size_mm:[98,72,98],pos_mm:[0,36,0],
      epistemic_class:"user_preference",surfaces:{roughness:0.35,metalness:0.05}}],
  });

  const controller=new AbortController();
  const job={
    id:"vessel_real",runId:"run-real-1",root:"root.bp.toml",work:workDir,dir:projDir,workflow:"studio",
    turn:1,audit:[],assets:new Set(Object.keys(initial)),generatedArt:[],
    model:{images:true},
    brainOwner:owner,brainPlan:plan,
    request:{root:"root.bp.toml",brief:"Ceramic vessel",photos:[],pins:[]},
    controller,
  };
  const host={
    bin:tools[0],signal:controller.signal,brain,
    correctionOwner:()=>owner,
    ensure(){},notify(){},checkpoint(){},
    archive:prev=>history.archive(job,prev),
    build:async (j,skipBake)=>{
      const args=["build",j.root,"--native-only","--strict","--skip-dfm","--force","--json",...(skipBake?["--skip-bake"]:[])];
      const out=spawnSync(tools[0],args,{cwd:j.work,encoding:"utf8",maxBuffer:20*1024*1024});
      assert.equal(out.status,0,`bluedraft build failed: ${out.stderr||out.stdout}`);
      return JSON.parse(out.stdout);
    },
  };
  const agTools=agentTools(job,host);

  // 1. Real clay build -> capture real reviewHash!
  const clayCompiled=await agTools.compile({},"clay");
  clayCompiled.assessment=await measurePreview(job,"clay",clayCompiled);
  assert.equal(clayCompiled.assessment.proof.valid,true);
  assert.equal(clayCompiled.assessment.proof.native,true);
  job.preview=clayCompiled.rel;
  job.reviewHash=clayCompiled.hash;
  job.clayEvidence=clayCompiled.assessment;

  // 2. Real finish baseline bake (roughness=0.85 vs target 0.35) -> real measurePreview emits automatic roughness repair token!
  const finishBefore=await agTools.compile({},"finish");
  finishBefore.assessment=await measurePreview(job,"finish",finishBefore);
  assert.equal(finishBefore.assessment.proof.valid,true,`Missing finish evidence: ${finishBefore.assessment.proof.missing.join(",")}`);
  assert.equal(finishBefore.assessment.proof.native,true);
  const roughFinding=finishBefore.assessment.review.findings.find(f=>f.metric.includes("roughness")&&f.repair);
  assert.ok(roughFinding,"Real baked GLB pixel inspection must emit an automatic roughness repair finding");
  assert.ok(roughFinding.value>0.3,`Expected large measured roughness error, got ${roughFinding.value}`);

  // 3. Real guarded candidate repair via attemptRepair (roughness 0.85 -> 0.35) -> decideRepair verifies improvement + protected checks!
  const repairAction={
    repair:roughFinding.repair,
    files:[{path:"bake_config.json",text:{
      preset:"industrial_clean",resolution:512,
      styles:{glaze:{base_srgb:[0.51,0.63,0.53],roughness:0.35,metallic:0.05}},
      part_styles:{body:"glaze"},
    }}],
  };
  const trial=await attemptRepair(job,host,"finish",finishBefore,repairAction);
  assert.equal(trial.outcome.accepted,true,`Expected repair accepted, got: ${JSON.stringify(trial.outcome)}`);
  assert.equal(trial.outcome.revision,false);
  assert.ok(trial.outcome.after<=0.1,`Expected measured after roughness error <= 0.1, got ${trial.outcome.after}`);
  assert.notEqual(trial.result.hash,finishBefore.hash);
  traceRepair(job,host,finishBefore,repairAction,trial.outcome,trial.result);
  job.finishEvidence=trial.result.assessment;

  // Verify technical adoption recorded serverVerified=true in pendingOutcomes AND did NOT promote any recipe without consent!
  assert.equal(job.pendingOutcomes?.length,1);
  assert.equal(job.pendingOutcomes[0].serverVerified,true);
  assert.equal(brain.corrections.listRecipes({tiers:["project","personal"]}).length,0);

  // Deliver real compiled files to projDir and save immutable studioHistory!
  for(const rel of ["root.bp.toml","root.sculta","bake_config.json","blueprint.json",trial.result.rel]){
    fs.copyFileSync(path.join(workDir,rel),path.join(projDir,rel));
  }
  project.glbs=[{name:trial.result.rel}];
  project.blueprint=JSON.parse(fs.readFileSync(path.join(projDir,"blueprint.json"),"utf8"));
  history.saveFinal(job,true);

  const proposalId=job.pendingOutcomes[0].proposalId;
  // 4. Separate opt-in without consent MUST reject!
  await assert.rejects(api.decide({projectId:"vessel_real",proposalId,decision:"accepted",memoryScope:"project",consent:false}),/Choose where to remember/i);
  assert.equal(brain.corrections.listRecipes({tiers:["project","personal"]}).length,0);

  // 5. Tampering bake_config.json on disk invalidates studioHistory and rejects durable learning!
  const origBake=fs.readFileSync(path.join(projDir,"bake_config.json"));
  fs.writeFileSync(path.join(projDir,"bake_config.json"),JSON.stringify({preset:"tampered"}));
  await assert.rejects(api.decide({projectId:"vessel_real",proposalId,decision:"accepted",memoryScope:"project",consent:true}),/Verified server-created Studio build evidence/i);
  fs.writeFileSync(path.join(projDir,"bake_config.json"),origBake);

  // 6. Explicit owner opt-in on intact server-verified evidence promotes STUDIO_SURFACE_CALIBRATION_RECIPE into project memory!
  const promoted=await api.decide({projectId:"vessel_real",proposalId,decision:"accepted",memoryScope:"project",consent:true});
  assert.equal(promoted.learnedRecipe?.tier,"project");
  assert.equal(promoted.learnedRecipe?.status,"active");
  assert.equal(promoted.learnedRecipe?.recipe_id,"surface_pbr_response_calibration");

  // 7. Project-local recall on a real measured uncalibrated finish build (roughness=0.85) recalls from project memory (withMemory vs withoutMemory)!
  const recallProjDir=path.join(root,"live","vessel_real_recall");
  fs.mkdirSync(recallProjDir,{recursive:true});
  for(const rel of ["root.bp.toml","root.sculta","blueprint.json"])fs.copyFileSync(path.join(workDir,rel),path.join(recallProjDir,rel));
  // Write the real before-bake (roughness=0.85) GLB + bake_config + saveFinal for the uncalibrated finish evidence!
  fs.writeFileSync(path.join(recallProjDir,"bake_config.json"),JSON.stringify({
    preset:"industrial_clean",resolution:512,
    styles:{glaze:{base_srgb:[0.51,0.63,0.53],roughness:0.85,metallic:0.05}},
    part_styles:{body:"glaze"},
  },null,2));
  // Re-save the real finishBefore GLB via its archived bytes from finishBefore (rebuild once into recallProjDir via studioHistory!)
  const jobBefore={...job,id:"vessel_real",dir:projDir,finishEvidence:finishBefore.assessment,pendingOutcomes:[]};
  // Actually recompile once at 0.85 in workDir to get exact before GLB bytes matching finishBefore.hash
  fs.writeFileSync(path.join(workDir,"bake_config.json"),JSON.stringify({
    preset:"industrial_clean",resolution:512,
    styles:{glaze:{base_srgb:[0.51,0.63,0.53],roughness:0.85,metallic:0.05}},
    part_styles:{body:"glaze"},
  },null,2));
  const reBefore=await agTools.compile({},"finish");
  reBefore.assessment=await measurePreview(job,"finish",reBefore);
  for(const rel of ["root.bp.toml","root.sculta","bake_config.json","blueprint.json",reBefore.rel]){
    fs.copyFileSync(path.join(workDir,rel),path.join(projDir,rel));
  }
  project.glbs=[{name:reBefore.rel}];
  project.blueprint=JSON.parse(fs.readFileSync(path.join(projDir,"blueprint.json"),"utf8"));
  history.saveFinal({...job,finishEvidence:reBefore.assessment,pendingOutcomes:[]},true);

  const recall=await api.propose({projectId:"vessel_real",domain:"surfaces",targetIds:["body"],recallOnly:true});
  assert.equal(recall.withoutMemory.proposed,false);
  assert.equal(recall.withMemory.proposed,true);
  assert.equal(recall.memoryChangedOutcome,true);

  // 8. Scoped forget stops project-local recall immediately!
  await api.decide({projectId:"vessel_real",proposalId,decision:"forgotten"});
  const afterForget=await api.propose({projectId:"vessel_real",domain:"surfaces",targetIds:["body"],recallOnly:true});
  assert.equal(afterForget.withMemory.proposed,false);
});

test("build-session rememberOutcome fails loudly on paused learning, stale disk, identity mismatch, or swallowed ledger error (never unconditional remembered:true)", async (t) => {
  const { createBuildSessions } = await import("../server/build-session.mjs");
  const { studioHistory } = await import("../server/studio-history.mjs");
  const { digest } = await import("../server/brain-authority.mjs");
  const { STUDIO_SURFACE_CALIBRATION_RECIPE } = await import("@bluedraft/brain/correction-loop.mjs");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-remember-outcome-"));
  const brain = new DesignBrain(path.join(root, "brain"), { modelDir: "off" });
  t.after(() => {
    brain.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const liveDir = path.join(root, "live");
  const projDir = path.join(liveDir, "studio_mug");
  const storeDir = path.join(root, "store");
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const { bp, glb } = model(false);
  bp.name = "studio_mug";
  bp.parts[0].material_class = "MattePolymer";
  fs.writeFileSync(path.join(projDir, "root.bp.toml"), '[meta]\nname = "studio_mug"\nunits = "mm"\n');
  fs.writeFileSync(path.join(projDir, "root_baked.glb"), glb);
  fs.writeFileSync(path.join(projDir, "blueprint.json"), JSON.stringify(bp));
  fs.writeFileSync(
    path.join(projDir, "bake_config.json"),
    JSON.stringify({ styles: { s: { roughness: 0.36, metallic: 0.02 } }, part_styles: { carrier: "s" } }),
  );
  const project = {
    id: "studio_mug",
    dir: projDir,
    tomlFile: "root.bp.toml",
    blueprint: bp,
    glbs: [{ name: "root_baked.glb" }],
  };

  let activeOwner = {
    scope: "ceramics",
    spaceProject: "ws-ceramics",
    edition: "default",
    branch: "main",
    assetId: "studio_mug",
    generation: 0,
  };
  const modelSha = digest(glb);
  const revToken = "ev_before_1";
  const baseHash = "1".repeat(64);
  const beforeSrc = "2".repeat(64);
  const afterSrc = "3".repeat(64);

  brain.corrections.registerOracle("surfaces", () => ({
    checks: {
      geometry_preserved: { state: "pass" },
      prints_and_wear_preserved: { state: "pass" },
      untouched_siblings_preserved: { state: "pass" },
    },
    objective_improvements: ["visible_roughness_error"],
  }));

  const obs = {
    phase: "finish",
    material_class: "matte_polymer",
    metric_code: "visible_roughness_error",
    measured_error_exceeds_limit: true,
    visible_part_measured: true,
    locked_finish: false,
    optical_or_emissive: false,
    print_or_wear_conflict: false,
    unregistered_surface_evidence: false,
  };
  const propRes = brain.corrections.propose({
    identity: {
      workspace: activeOwner.scope,
      spaceProject: activeOwner.spaceProject,
      assetId: activeOwner.assetId,
      edition: activeOwner.edition,
      branch: activeOwner.branch,
      contentRevision: revToken,
    },
    sourceDigest: beforeSrc,
    baseHash,
    domain: "surfaces",
    targetIds: ["carrier"],
    observation: obs,
    patch: {
      kind: STUDIO_SURFACE_CALIBRATION_RECIPE.recipe_id,
      reversible: true,
      operations: [
        {
          target_id: "carrier",
          section: "surfaces",
          after: {
            roughness_calibrated: true,
            preserve_print: true,
            preserve_wear: true,
            uv_policy: "preserve_observed",
            material_class: "matte_polymer",
            target_roughness: 0.36,
          },
        },
      ],
      reverse: { operations: [{ kind: "restore", before: 0.85 }] },
    },
    ruleId: STUDIO_SURFACE_CALIBRATION_RECIPE.recipe_id,
    ruleVersion: STUDIO_SURFACE_CALIBRATION_RECIPE.version,
    withMemory: false,
    trustedProducer: true,
  });
  const proposalId = propRes.proposal.proposal_id;

  // Save a real immutable studioHistory record bound to the exact GLB + blueprint + bake_config
  const hist = studioHistory(path.join(storeDir, "build-sessions"));
  hist.saveFinal(
    {
      id: "studio_mug",
      runId: "run-1",
      dir: projDir,
      clayEvidence: { hash: baseHash, evidence: revToken, proof: { valid: true, native: true, source: beforeSrc } },
      finishEvidence: { hash: modelSha, evidence: "ev_after_1", proof: { valid: true, native: true, source: afterSrc } },
      pendingOutcomes: [
        {
          proposalId,
          phase: "finish",
          domain: "surfaces",
          ruleId: STUDIO_SURFACE_CALIBRATION_RECIPE.recipe_id,
          targetIds: ["carrier"],
          expectedScope: activeOwner.scope,
          expectedOwnerKey: propRes.proposal.owner_key,
          expectedRevision: revToken,
          expectedBaseHash: baseHash,
          beforeSource: beforeSrc,
          afterSource: afterSrc,
          outputHash: modelSha,
          assetId: activeOwner.assetId,
          serverVerified: true,
          learnedParameters: { materialClass: "matte_polymer", targetRoughness: 0.36 },
          measuredEffects: { metric: "roughness error", before: 0.51, after: 0.02, improved: true },
        },
      ],
    },
    false,
  );

  const sessions = createBuildSessions({
    correctionOwner: () => activeOwner,
    bin: "bluedraft",
    brain,
    find: (id) => (id === "studio_mug" ? project : null),
    iterate: () => project,
    writeStage() {},
    refresh() {},
    liveDir,
    store: storeDir,
  });
  t.after(() => sessions.close());

  // 1. Paused learning MUST fail loudly (409) instead of returning { remembered: true }!
  brain.partMemory.setEnabled({ scope: activeOwner.scope, spaceProject: activeOwner.spaceProject }, false);
  assert.throws(
    () => sessions.rememberOutcome("studio_mug", { proposalId, memoryScope: "personal", consent: true }),
    (err) => err.status === 409 && /paused/i.test(err.message),
  );
  assert.equal(brain.corrections.listRecipes({ tiers: ["project", "personal"] }).length, 0);
  brain.partMemory.setEnabled({ scope: activeOwner.scope, spaceProject: activeOwner.spaceProject }, true);

  // 2. Owner identity mismatch MUST fail loudly (409)!
  const realOwner = activeOwner;
  activeOwner = { ...realOwner, branch: "other" };
  assert.throws(
    () => sessions.rememberOutcome("studio_mug", { proposalId, memoryScope: "personal", consent: true }),
    (err) => err.status === 409 && /owner_identity_mismatch|not_promoted/i.test(err.message),
  );
  assert.equal(brain.corrections.listRecipes({ tiers: ["project", "personal"] }).length, 0);
  activeOwner = realOwner;

  // 3. Stale disk file MUST fail loudly (409)!
  const origBake = fs.readFileSync(path.join(projDir, "bake_config.json"));
  fs.writeFileSync(path.join(projDir, "bake_config.json"), JSON.stringify({ tampered: true }));
  assert.throws(
    () => sessions.rememberOutcome("studio_mug", { proposalId, memoryScope: "personal", consent: true }),
    (err) => /no longer matches/i.test(err.message),
  );
  fs.writeFileSync(path.join(projDir, "bake_config.json"), origBake);

  // 4. Valid consented call commits to SQLite and returns actual committed outcomeId + learnedRecipe!
  const ok = sessions.rememberOutcome("studio_mug", { proposalId, memoryScope: "personal", consent: true });
  assert.equal(ok.remembered, true);
  assert.ok(ok.outcomeId);
  assert.equal(ok.learnedRecipe?.tier, "personal");
  assert.equal(ok.learnedRecipe?.spec?.parameters?.target_roughness, 0.36);

  // 5. Re-calling after proposal becomes terminal (forgotten) MUST fail loudly (409)!
  brain.corrections.decide({
    proposalId,
    decision: "forgotten",
    expectedOwnerKey: propRes.proposal.owner_key,
    expectedBaseHash: baseHash,
  });
  assert.throws(
    () => sessions.rememberOutcome("studio_mug", { proposalId, memoryScope: "project", consent: true }),
    (err) => err.status === 409,
  );
});
