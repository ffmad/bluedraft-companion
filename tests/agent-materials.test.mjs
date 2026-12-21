import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import {surfaces,materialContext} from '../server/agent-materials.mjs';
import {detailViews} from '../server/agent-review.mjs';
import {applyChanges,renderArt} from '../server/agent-source.mjs';

function fixture(t){
  const work=fs.mkdtempSync(path.join(os.tmpdir(),'bd-test-material-'));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  fs.mkdirSync(path.join(work,'refs'));
  const job={work,request:{photos:['refs/label.png']},audit:[]};
  const go=patch=>surfaces(job,patch,new AbortController().signal);
  return {job,go,file:n=>path.join(work,n)};
}

test("Printed artwork reuses only approved pixels, and rejects a different reference on replay",async t=>{
  const {go,file}=fixture(t);
  const src=file('refs/label.png');
  const create=background=>sharp({create:{width:48,height:32,channels:3,background}}).png().toBuffer();
  fs.writeFileSync(src,await create('#00aacc'));
  const input={photo:1,crop:[0,.1,1,.8],shape:'circle'};
  const output='decals/logo.png';
  await assert.rejects(go({'../decals/bad.png':input}));
  await assert.rejects(go({[output]:{...input,photo:0}}));
  await assert.rejects(go({[output]:{...input,crop:[.8,0,.6,.9]}}));
  await assert.rejects(go({[output]:{...input,crop:[0,0,1,2]}}));
  const before=fs.readFileSync(src);
  assert.deepEqual(await go({[output]:input}),[output]);
  const generated=fs.readFileSync(file(output));
  const px=await sharp(generated).raw().toBuffer();
  assert.equal(px[3],0);
  assert.deepEqual([...px.subarray(4*(384*768+384),4*(384*768+385))],[0,170,204,255]);
  assert.deepEqual(fs.readFileSync(src),before);
  await go();
  assert.deepEqual(fs.readFileSync(file(output)),generated);
  fs.writeFileSync(src,await create('#ff0000'));
  await assert.rejects(go(),/Reference changed/);
});

test("Material broker rejects unsafe links, forged recipes, duplicate ownership and invalid preset names",async t=>{
  const {go,file,job}=fixture(t);
  fs.symlinkSync(file("refs"),file("decals"));
  const decal={'decals/logo.png':{photo:1,crop:[0,0,1,1]}};
  await assert.rejects(go(decal),/regular/);
  await assert.rejects(go({"materials/grain":{preset:"../outside"}}));
  assert.throws(()=>applyChanges(job.work,{files:[{path:"studio.surfaces.json",text:{}}]}),/surfaces/);
  job.generatedArt=["materials/print/albedo.png"];
  await assert.rejects(go({"materials/print":{preset:"honey-oak"}}),/either art/);
});

test("Converts decimal stroke widths, rejecting arbitrary strings",async t=>{
  const {job,file}=fixture(t);
  const art='decals/art.png';
  const write=width=>applyChanges(job.work,{art:{[art]:[['#99aa00','M1 3 L4 2',width]]}});
  write("18");
  assert.equal(JSON.parse(fs.readFileSync(file("studio.art.json")))[art][0][2],18);
  await renderArt(job.work);
  write("18px");
  await assert.rejects(renderArt(job.work),/Invalid artwork/);
});

test("Part cameras use solved units, support decal prioritization and reject injected coordinates",()=>{
  const part={id:'lever',pos:[2,3,4],size:[1,2,3]};
  const bp={units:'cm',parts:[part,{id:'bad',pos:['x',0,0],size:[1,1,1]}, {...part,id:'label'}]};
  const v=detailViews(bp,[{part:"bad"},{part:"lever",el:"malicious"}],[{target_part:"label"}]);
  assert.deepEqual(v.map(d=>d.id),['lever','label']);
  assert.deepEqual(v[0].target,[.02,-.04,.03]);
  assert.ok(v[0].eye.every(Number.isFinite));
  assert.deepEqual(detailViews({...bp,units:'not-a-unit'}),[]);
});

test("Native material generation for wood is audited, reproducible and reused",{
  skip:!materialContext("Oak desk").platePresets.length
},async t=>{
  const {go,file,job}=fixture(t);
  const paths=await go({"materials/grain":{preset:"honey-oak",seed:52}});
  assert.equal(paths.length,3);
  for(const f of paths)assert.equal((await sharp(file(f)).metadata()).width,512);
  const prev=fs.readFileSync(file(paths[0]));
  await go();
  assert.equal(job.audit.at(-1).updated,0);
  fs.writeFileSync(file(paths[0]),"corrupted");
  await go();
  assert.deepEqual(fs.readFileSync(file(paths[0])),prev);
});

test("Clay close-ups preserve the world frame even far from the origin",async t=>{
  const {Document,NodeIO,getBounds}=await import("@gltf-transform/core");
  const {inspectDetails}=await import("../server/agent-review.mjs");
  const {job,file}=fixture(t);
  const doc=new Document(),io=new NodeIO();
  const pos=doc.createAccessor().setType("VEC3").setBuffer(doc.createBuffer()).setArray(new Float32Array([0,0,0, .5,0,0, 0,.75,.25]));
  const mesh=doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute("POSITION",pos));
  const obj=doc.createNode().setTranslation([8,2,4]).setMesh(mesh);
  doc.createScene().addChild(obj);
  await io.write(file("scene.glb"),doc);
  fs.writeFileSync(file("blueprint.json"),JSON.stringify({units:"m",parts:[{id:"offset-panel",pos:[8.25,2.375,4.125],size:[.5,.75,.25]}]}));
  job.model={images:true};
  const inspect=async(cmd,args)=>{
    const clay=await io.read(file(".studio-detail.glb"));
    assert.deepEqual(getBounds(clay.getRoot().listScenes()[0]),getBounds(doc.getRoot().listScenes()[0]));
    assert.match(fs.readFileSync(file("detail.jolt"),"utf8"),/target=\(8\.250000000,-4\.125000000,2\.375000000\)/);
    fs.writeFileSync(file(args.at(-1)),"test frame");
  };
  const views=await inspectDetails(job,"clay","scene.glb","test",inspect,new AbortController().signal);
  assert.equal(views.length,1);
  job.request.photos=[];
  job.request.scope={detail:"hero"};
  assert.equal((await inspectDetails(job,"clay","scene.glb","test",inspect,new AbortController().signal)).length,1);
  job.request.scope={detail:"standard"};
  assert.deepEqual(await inspectDetails(job,"clay","scene.glb","test",inspect,new AbortController().signal),[]);
  job.request.pins=[{part:"offset-panel"}];
  assert.equal((await inspectDetails(job,"clay","scene.glb","test",inspect,new AbortController().signal))[0].id,"offset-panel");
  assert.equal(views[0].id,"offset-panel");
  assert.equal(fs.existsSync(file(".studio-detail.glb")),false);
});

test("A validated clay reaches the user with finish credit reserved, even when a provider tries one more edit",async t=>{
  const {agentPhase}=await import("../server/agent-loop.mjs");
  const {Document,NodeIO}=await import("@gltf-transform/core");
  const {job,file}=fixture(t);
  const doc=new Document(),io=new NodeIO();
  const pos=doc.createAccessor().setType("VEC3").setBuffer(doc.createBuffer()).setArray(new Float32Array([0,0,0,1,0,0,0,1,0]));
  doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute("POSITION",pos))));
  await io.write(file("root_raw.glb"),doc);
  const root="root.bp.toml";
  const host={signal:new AbortController().signal,bin:"bluedraft",ensure(){},notify(){},checkpoint(){},
    toolRunner:async (tool,args)=>{
      if(tool==="bluedraft-mcp")return JSON.stringify({id:2,result:{content:[{text:"{}"}]}});
      if(tool==="bluedraft"&&args[0]==="solve"){
        const outIdx=args.indexOf("--out-json");
        if(outIdx>=0&&args[outIdx+1]){
          fs.writeFileSync(file(args[outIdx+1]),JSON.stringify({parts:[{id:"plane",size:[1,1,0.01],pos:[0,0.5,0]}],name:"Plane",units:"m",spec_hash:"spec",joints:[],ports:[]}));
        }
      }
      if(tool==="jolteon")fs.writeFileSync(file(args.at(-1)),"overview");
      return "{}";
    },
    build:async()=>({final_glb:"root_raw.glb"})};
  let n=0;
  Object.assign(job,{root,request:{root,brief:"Test plane",photos:[]},turn:6,stage:1,model:{images:true,send:async text=>{
    if(++n===1)return JSON.stringify({tool:"design",files:[{path:root,text:"[meta]"}]});
    assert.match(text,/Clay review deadline/);
    return JSON.stringify({tool:"design",files:[{path:root,text:"late edit"}]});
  }}});
  const result=await agentPhase(job,"clay",host);
  assert.equal(result.rel,"root_raw.glb");
  assert.equal(fs.readFileSync(file(root),"utf8"),"[meta]");
  assert.equal(job.turn,8);
  assert.equal(job.audit.at(-1).tool,"checkpoint");
  assert.ok(!job.audit.some(entry=>entry.tool==="review"));
});
