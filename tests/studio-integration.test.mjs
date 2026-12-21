import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {fixture} from "./acp-fixture.mjs";
import {grokFixture} from "./grok-fixture.mjs";
import {antigravitySession} from "../server/antigravity.mjs";
import {grokBuildSession} from "../server/grok-build.mjs";
import {claudeSession} from "../server/claude-code.mjs";
import {desktopModels} from "../server/desktop-models.mjs";
import {samplePhoto,setLook,calibrate} from "../server/agent-survey.mjs";
import {materialRecipe,materialContext} from "../server/agent-materials.mjs";
import {readLook,surfaceHints} from "../server/project-look.mjs";

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-integration-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,"refs"));
  return dir;
}
for(const [provider,session,make,id] of [["Antigravity",antigravitySession,fixture,"new-model"],["Grok Build",grokBuildSession,grokFixture,"grok-4.5"]]){
  test(provider+" uses one isolated ACP session per phase",async t=>{
    const cwd=temp(t),{file,log}=make(cwd),signal=AbortSignal.timeout(5000);
    await session(file,id,"medium",signal,async send=>{
      for(const ask of ["draft","correction"])assert.ok(await send(ask,[],cwd,signal));
    });
    assert.equal(log().filter(e=>e.method==="session/new").length,1);
    assert.equal(log().filter(e=>e.method==="session/prompt").length,2);
  });
}
test("Claude reuses its stream, then closes at the checkpoint",async t=>{
  const cwd=temp(t),file=path.join(cwd,"client");
  fs.writeFileSync(file,"#!"+process.execPath+"\n"+[
    'let i=0;require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
    'const input=JSON.parse(line);if(input.type!=="user")process.exit(1);',
    'console.log(JSON.stringify({type:"result",session_id:"fixture",subtype:"success",is_error:false,result:String(++i)}));});'
  ].join("\n"),{mode:0o700});
  for(let phase=0;phase<2;phase++){
    const signal=AbortSignal.timeout(5000);
    await claudeSession(file,"test","high",signal,async send=>{
      for(let i=1;i<=2;i++)assert.equal(await send("message",[],cwd,signal),String(i));
    });
  }
});
test("Gemini session keeps replies, never carries them to another phase",async t=>{
  const dir=temp(t),requests=[];
  const request=async(_,opts)=>{
    if(!opts.body)return Response.json({models:[{name:"models/gemini-test",displayName:"Gemini Test",supportedGenerationMethods:["generateContent"]}]});
    requests.push(JSON.parse(opts.body).contents);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:"ok",thoughtSignature:"digest"}]}}]});
  };
  const model=await desktopModels({store:dir,codex:"",geminiKey:()=>"fixture",request}).prepare("gemini-test","Gemini");
  for(const messages of [["one","two"],["new"]]){
    await model.withSession(AbortSignal.timeout(5000),async send=>{for(const m of messages)await send(m,[],dir)});
  }
  assert.deepEqual(requests.map(x=>x.length),[1,3,1]);
  assert.equal(requests[1][1].parts[0].thoughtSignature,"digest");
});
test("Photo samples honor the approved list, normalized crop and alpha",async t=>{
  const work=temp(t),job={work,request:{photos:["refs/red.png"]}};
  await sharp({create:{width:32,height:32,channels:4,background:"#ff0000"}}).png().toFile(path.join(work,"refs/red.png"));
  const result=await samplePhoto(job,{photo:1,grid:2,crop:[0,0,.5,1]});
  assert.equal(result.cells.length,4);
  assert.equal(result.cells[0].linearLuma[1],.2126);
  const args={photo:1,grid:2,crop:[0,0,.5,1]};
  result.cells[0].linearLuma[1]=99;
  assert.equal((await samplePhoto(job,args)).cells[0].linearLuma[1],.2126);
  const file=path.join(job.work,"refs/red.png");
  await sharp({create:{width:32,height:32,channels:3,background:"#0000ff"}}).png().toFile(file);
  assert.equal((await samplePhoto(job,args)).cells[0].linearLuma[1],.0722);
  const original=job.request.photos;job.request.photos=[];
  await assert.rejects(samplePhoto(job,args));job.request.photos=original;
  for(const args of [{photo:0},{photo:2},{photo:1,crop:[-1,0,1,1]},{photo:1,grid:12}])await assert.rejects(samplePhoto(job,args));
});
test("Calibration is a narrow metadata change and valid WebGPU settings reopen",t=>{
  const work=temp(t),job={work,root:"root.bp.toml",turn:1,audit:[]};
  const src='[[parts]]\nid = "base"\nlabel = "base"\nlayer = "a"\nrole = "structure"\nshape = "box"\nmaterial_class = "matte_polymer"\nsize = [10,10,10]';
  fs.writeFileSync(path.join(work,job.root),src);
  fs.writeFileSync(path.join(work,"studio.model.json"),"{}");
  assert.throws(()=>calibrate(job,{base:"glossy_polymer",unknown:"dark_rubber"}));
  assert.throws(()=>calibrate(job,{base:"glass\nsize=0"}));
  assert.equal(fs.readFileSync(path.join(work,job.root),"utf8"),src);
  calibrate(job,{base:"dark_rubber"});
  assert.equal(fs.readFileSync(path.join(work,job.root),"utf8"),src.replace("matte_polymer","dark_rubber"));
  setLook(job,{version:1,enabled:true,gains:{timber:.74}});
  assert.throws(()=>setLook(job,{version:1,enabled:true,gains:{timber:1.1}}));
  assert.throws(()=>setLook(job,{version:1,enabled:true,gains:{},script:"bad"}));
  assert.equal(readLook({dir:work,canDelete:true},work).look.gains.timber,.74);
});
test("Bundled preset recipe can be inspected",{skip:!materialContext("oak").platePresets.length},async()=>{
  assert.ok(await materialRecipe("honey-oak",AbortSignal.timeout(5000)));
  await assert.rejects(materialRecipe("../bad",AbortSignal.timeout(5000)));
});
test("One packed material can carry distinct part finishes without applying them to optics",t=>{
  const dir=temp(t),look={enabled:true,gains:{nap:.75,metal:.53,stone:.5}};
  fs.writeFileSync(path.join(dir,"bake_config.json"),JSON.stringify({
    part_styles:{piece:"coating",led:"gold",sign:"copper",strip:"steel",shell:"velvet",frame:"brass",top:"pattern",window:"glass","*":"brass"},
    styles:{coating:{metallic:0.94,emissive:[0,0,0]},gold:{emissive:"#cc4400",metallic:1},
      copper:{emissive:[0,.4,0],metallic:1},steel:{emissive_strength:2,metallic:1},velvet:{},brass:{},pattern:{plate:{dir:"materials/chip"}},glass:{transmission:1}}
  }));
  fs.writeFileSync(path.join(dir,"studio.surfaces.json"),JSON.stringify({"materials/chip":{preset:"breccia"}}));
  for(const state of [undefined,look,{enabled:true,gains:{}},{enabled:false,gains:{nap:0}}]){
    assert.deepEqual(surfaceHints({dir,look:state}),{piece:"metal",shell:"nap",frame:"metal",top:"stone"});
  }
});
