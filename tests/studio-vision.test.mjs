import {compareTransferredSurfaces} from "../server/studio-surface-transfer.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import sharp from "sharp";
import {Document,NodeIO} from "@gltf-transform/core";
import {beginVerification,endVerification,isCurrentPreview,measurePreview} from "../server/studio-vision.mjs";
import {inspectModel} from "../server/studio-vision-render.mjs";
import {printPlan} from "../server/studio-prints.mjs";
import {registeredPhoto} from "../server/agent-survey.mjs";

const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const image=(size,background)=>sharp({create:{width:size,height:size,channels:3,background}}).png().toBuffer();
const bp={parts:[{id:"panel",size:[2,2,.01],pos:[0,1,0]}],name:"Board",units:"m",spec_hash:"spec",joints:[],ports:[]};
async function board({texture,obstacle=false,rough=.36,twoSided=false}={}){
  const doc=new Document(),scene=doc.createScene(),buffer=doc.createBuffer();
  const acc=(type,values)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(new Float32Array(values));
  const p=doc.createPrimitive()
    .setAttribute("POSITION",acc("VEC3",[-1,0,0,1,0,0,1,2,0,-1,0,0,1,2,0,-1,2,0]))
    .setAttribute("TEXCOORD_0",acc("VEC2",[0,1,1,1,1,0,0,1,1,0,0,0]));
  if(texture)p.setMaterial(doc.createMaterial().setBaseColorTexture(doc.createTexture().setMimeType("image/png").setImage(texture))
    .setDoubleSided(twoSided).setRoughnessFactor(rough).setMetallicFactor(.22));
  const mesh=doc.createMesh().addPrimitive(p);
  scene.addChild(doc.createNode(texture?"merged_atlas":"panel").setMesh(mesh));
  if(obstacle)scene.addChild(doc.createNode("cover").setMesh(mesh).setTranslation([0,0,.1]));
  return Buffer.from(await new NodeIO().writeBinary(doc));
}
function workspace(t){
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"vision-measure-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  fs.mkdirSync(path.join(work,"refs"));
  return {work,write:(rel,value)=>fs.writeFileSync(path.join(work,rel),Buffer.isBuffer(value)?value:JSON.stringify(value))};
}
test("A combined baked mesh is attributed by visible geometric hits, with separate direct source and PBR checks",async ()=>{
  const art=await image(64,"#00ff00"),rawBytes=await board();
  const config={part_styles:{panel:{base_color_map:"decals/mark.png"}}};
  const prints=printPlan(config,bp);
  Object.assign(prints[0],{source:sha(art),bytes:art});
  const seen=await inspectModel({rawBytes,finalBytes:await board({texture:art}),bp,prints,links:[],targets:[]});
  const front=seen.parts[0].views.find(v=>v.side===0);
  assert.ok(front.count>=1000);
  assert.equal(front.marks[0].delta,0);
  assert.deepEqual(front.material.rough,[.36,.36,.36]);
  assert.deepEqual(front.material.metal,[.22,.22,.22]);
  assert.equal(prints[0].bytes,undefined);
  const hidden=await inspectModel({rawBytes:await board({obstacle:true}),bp:{...bp,parts:[...bp.parts,{id:"cover"}]},prints:[],links:[],targets:[]});
  assert.ok(!hidden.parts.find(p=>p.id==="panel").views.some(v=>v.side===0));
});

test("A real decal keeps a distinct identity by its receiving box even when another stamp reuses the map",()=>{
  const stamp={map:"decals/mark.png",size:[.1,.1,.01],normal:[0,0,1],up:[0,1,0],target_part:"panel"};
  const recipe={decals:[{...stamp,at:[.1,0,0]},{...stamp,at:[.9,0,0]}]};
  const [a,b]=printPlan(recipe,bp);
  assert.notEqual(a.id,b.id);
  assert.equal(printPlan({decals:recipe.decals.reverse()},bp)[1].id,a.id);
});

test("Current reports, reference and GLB are all required before using a correction token",async t=>{
  const {work,write}=workspace(t),raw=await board(),hash=sha(raw),photo="refs/agent-clay.png";
  const overview=await image(1024,"#445566");
  write("fixture_raw.glb",raw);write(photo,overview);
  const before=beginVerification(work);
  write("blueprint.json",bp);
  const report={glb_sha256:hash,spec_hash:bp.spec_hash,units:"m",blueprint_name:bp.name,passed:true,p0_count:0,p1_count:0};
  write("verify_geo.json",report);
  const mech={...report,passed:false,min_required_margin_mm:2,min_tip_margin_mm:1,
    poses:[{pose_id:"rest",tip_margin_mm:1,joint_states:{}}]};
  write("verify_mech.json",mech);
  const job={work,request:{photos:[]},audit:[{tool:"jolteon.clay",model:hash,image:sha(overview)}]};
  const result={rel:"fixture_raw.glb",hash,photo,details:[],verification:endVerification(work,before)};
  result.assessment=await measurePreview(job,"clay",result);
  assert.ok(result.assessment.review.findings.some(f=>f.repair));
  assert.equal(isCurrentPreview(job,result),true);
  const previous=beginVerification(work);
  const old={...result,verification:endVerification(work,previous)};
  const stale=await measurePreview(job,"clay",old);
  assert.equal(stale.review.automatic,false);
  assert.ok(stale.missing.includes("current verify_mech.json"));
  write("verify_mech.json",{...mech,min_tip_margin_mm:4});
  assert.equal(isCurrentPreview(job,result),false);
  assert.equal((await measurePreview(job,"clay",result)).review.automatic,false);
  write("verify_mech.json",mech);
  write("fixture_raw.glb",Buffer.from("different model"));
  assert.equal(isCurrentPreview(job,result),false);
});

test("Photo correspondence uses signed labels from the approved image, and invalidates on changed bytes",async t=>{
  const {work,write}=workspace(t),file="refs/label.png",input=await image(64,"#118833");
  write(file,input);
  const rgbHash=sha(await sharp(input).raw().toBuffer()),ids=new Uint16Array(64*64);
  for(let y=12;y<60;y++)for(let x=6;x<48;x++)ids[64*y+x]=(x>15&&x<36&&y>20&&y<40)?2:1;
  const job={work,request:{photos:[file]},brainPlan:{source_digest:rgbHash,plan_digest:"P"},
    brainVision:{width:64,height:64,ids,rgbHash,planDigest:"P"}};
  const photo=await registeredPhoto(job);
  const target=photo.observe({id:"part_1",surface_marks:[{id:"mark_part_2"}]});
  assert.deepEqual(target.box,[6,12,48,60]);
  assert.equal(target.marks[0].ref.samples,20*19);
  write(file,await image(64,"#ee8844"));
  assert.equal(await registeredPhoto(job),null);
});


test("Learned finishes must improve real GLB samples without changing protected channels",async()=>{
  const art=await image(64,"#00ff00"),rawBytes=await board();
  async function scan(rough,texture=art){
    return inspectModel({rawBytes,finalBytes:await board({texture,rough,twoSided:true}),bp,prints:[],links:[],targets:[],fingerprint:true});
  }
  const first=await scan(.8),candidate=await scan(.36),edits=[{partId:"panel",targetRoughness:.37}];
  assert.equal(compareTransferredSurfaces(first,candidate,edits).get("panel"),.8);
  assert.throws(()=>compareTransferredSurfaces(candidate,candidate,edits),/improvement/);
  const wrong=await scan(.36,await image(64,"#ff0000"));
  assert.throws(()=>compareTransferredSurfaces(first,wrong,edits),/protected/);
  const missing=structuredClone(candidate);missing.missing.push("print");
  assert.throws(()=>compareTransferredSurfaces(first,missing,edits),/Incomplete/);
});
