import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {applyChanges,checkSource,readSources,renderArt,measureScene} from "../server/agent-source.mjs";
import {agentTools} from "../server/agent-tools.mjs";
import {sendTurn,agentPhase} from "../server/agent-loop.mjs";
import {claudeFixture} from "./claude-fixture.mjs";
import {fixture} from "./acp-fixture.mjs";
import {grokFixture} from "./grok-fixture.mjs";
import {claudeSender} from "../server/claude-code.mjs";
import {antigravitySender} from "../server/antigravity.mjs";
import {grokBuildSender} from "../server/grok-build.mjs";
import {runTool} from "../server/build-input.mjs";
const temp=t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-studio-test-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
};
function base(t){
  const work=temp(t), root="root.bp.toml", signal=new AbortController().signal;
  const job={root,work,audit:[],turn:0,stage:1,model:{images:true},request:{root,brief:"A simple test",photos:[]}};
  const host={signal,bin:"bluedraft",ensure(){},notify(){},checkpoint(){},toolRunner:async(file)=>file+"_tools"};
  return {job,host,work,signal};
}
test("Studio uses the same authorized image and review transport across the Claude and ACP clients",async t=>{
  const {job,work,signal}=base(t);
  fs.mkdirSync(path.join(work,"refs"));
  fs.writeFileSync(path.join(work,"refs/agent-clay.png"),"synthetic");
  for(const [provider,worker,sender,id,effort] of [
    ["Claude Code",claudeFixture,claudeSender,"claude-opus-5-5","high"],
    ["Antigravity",fixture,antigravitySender,"new-model","medium"],
    ["Grok Build",grokFixture,grokBuildSender,"grok-4.5","medium"]]){
    const {file,log}=worker(temp(t));
    const send=sender(file,id,effort);
    for(const photos of [[],["refs/agent-clay.png"]]){
      const text=await sendTurn({...job,provider,model:{provider,id,effort,send}},"design",photos,signal);
      assert.ok(JSON.parse(text).files);
    }
    const turns=log().filter(m=>m.input?.type==="user"||m.method==="session/prompt");
    assert.equal(turns.length,2);
    const last=turns[1];
    assert.ok((last.blocks??last.input.message.content.map(b=>b.type)).includes("image"));
    if(last.args){
      assert.equal(last.args[last.args.indexOf("--model")+1],id);
      assert.equal(last.args[last.args.indexOf("--effort")+1],effort);
    }else {assert.equal(last.model,id);assert.equal(last.effort,effort)}
  }
});
test("Studio Codex pins model and effort on every round",async t=>{
  const {job,work,signal}=base(t);
  fs.mkdirSync(path.join(work,"refs"));
  fs.writeFileSync(path.join(work,"refs/agent-clay.png"),"fixture");
  const file=path.join(work,"codex");
  fs.writeFileSync(file,"#!"+process.execPath+'\nconst fs=require("node:fs");console.log(JSON.stringify({args:process.argv.slice(2),files:fs.readdirSync(".",{recursive:true}),keys:Object.keys(process.env)}))',{mode:0o700});
  job.model={provider:"Codex",executable:file,id:"fixture",effort:"high"};
  for(const photos of [[],["refs/agent-clay.png"]]){
    const {args,files,keys}=JSON.parse(await sendTurn(job,"do not put this in argv",photos,signal));
    assert.deepEqual(files.sort(),photos.length?["refs",...photos]:[]);
    assert.ok(!keys.some(k=>/(API_KEY|TOKEN|SECRET|PASSWORD)/.test(k)));
    assert.equal(args[args.indexOf("--model")+1],"fixture");
    assert.ok(args.includes('model_reasoning_effort="high"'));
    assert.equal(args.includes("--image"),!!photos.length);
    assert.ok(args.includes("read-only")&&!args.join(" ").includes("do not put"));
  }
});
test("Agent revisions include child blueprints. No scripts, path escapes, ambient files or ambiguous patches",t=>{
  const dir=temp(t),child="sub/shell.bp.toml";
  fs.writeFileSync(path.join(dir,"private.txt"),"hidden");
  applyChanges(dir,{files:[{path:child,text:"A A"}]});
  assert.throws(()=>applyChanges(dir,{edits:[{path:child,find:"A",replace:"B"}]}),/exactly/);
  applyChanges(dir,{edits:[{path:child,find:"A A",replace:"B"}]});
  assert.deepEqual(readSources(dir),{[child]:"B"});
  for(const [p,src] of [
    ["../outside.sculta","a"],["foo.sh","a"],[".env","a"],["sub/read.sculta",'x = load("/other.glb")'],
    ["root.bp.toml",'root_sculta = "../outside.sculta"'],["bake_config.json",'{"map":"/etc/passwd"}'],
    ["bake_config.json",'{"dir":"../parent"}'],["root.bp.toml",'baker_script = "x.py"']
  ])assert.throws(()=>checkSource(p,src));
  fs.symlinkSync(dir,path.join(dir,"parts"));
  assert.throws(()=>applyChanges(dir,{files:[{path:"parts/bad.sculta",text:"x"}]}));
  assert.equal(fs.existsSync(path.join(dir,"bad.sculta")),false);
});
test("Agent drawings create local, portable maps. The renderer accepts no active markup",async t=>{
  const dir=temp(t),key="decals/scale.png";
  applyChanges(dir,{art:{[key]:[["#90a1b2","M0 0 L1000 0 L1000 1000Z"]]}});
  assert.deepEqual(await renderArt(dir),[key]);
  assert.equal(fs.readFileSync(path.join(dir,key)).toString("hex",0,8),"89504e470d0a1a0a");
  for(const art of [{"../scale.png":[]},{[key]:[["#abc123",'<image href="other"/>']]}]){
    applyChanges(dir,{art});
    await assert.rejects(renderArt(dir));
  }
});
test("The tool broker builds its own MCP arguments, only within this project",async t=>{
  const {job,host}=base(t);
  let args;
  host.toolRunner=async (name,argv,dir,s,input)=>{
    if(name==="bluedraft")return "{}";
    assert.equal(name,"bluedraft-mcp");
    args=JSON.parse(input.trim().split("\n").at(-1)).params.arguments;
    return JSON.stringify({id:2,result:{content:[{text:"passed"}]}});
  };
  const tools=agentTools(job,host);
  await tools.query({tool:"try_patch",spec:"../file",commit:true,overrides:{H:99},out_json:"other"});
  assert.deepEqual(args,{spec:job.root,overrides:{H:99}});
  await assert.rejects(tools.query({tool:"publish"}));
  await assert.rejects(tools.query({tool:"read",path:"../anything"}));
});
test("Agent cannot declare success without a verified render or retry a rejected provider call",async t=>{
  const {job,host}=base(t);
  let calls=0;
  job.model.send=async()=>{calls++;return '{"tool":"finish","review":"fake"}'};
  await assert.rejects(agentPhase(job,"clay",host),/limit/);
  assert.equal(calls,12);
  const before=job.audit.length;
  await assert.rejects(agentPhase(job,"finish",host),/limit/);
  assert.equal(job.audit.length,before);
  job.turn=0;
  job.model.send=async()=>{calls++;throw Error("private-token")};
  await assert.rejects(agentPhase(job,"clay",host),e=>/stopped/.test(e.message)&&!e.message.includes("private-token"));
  assert.equal(calls,13);
  assert.equal(job.audit.filter(e=>e.tool==="provider").length,13);
  assert.equal(job.audit.at(-1).status,"interrupted");
  assert.ok(!JSON.stringify(job.audit).includes("private-token"));
});
test("Cancel during a provider reply prevents late source changes",async t=>{
  const {job,host,work}=base(t),controller=new AbortController();
  host.signal=controller.signal;
  job.model.send=async()=>{controller.abort();return '{"tool":"design","files":[{"path":"root.sculta","text":"bad"}]}'};
  await assert.rejects(agentPhase(job,"clay",host),e=>e.name==="AbortError");
  assert.deepEqual(fs.readdirSync(work),[]);
});

test("Gemini uses the selected live model and attaches only the supplied images each turn",async t=>{
  const {desktopModels}=await import("../server/desktop-models.mjs");
  const dir=temp(t);
  fs.mkdirSync(path.join(dir,"refs"));
  fs.writeFileSync(path.join(dir,"refs/Chair (1).PNG"),"preview");
  const turns=[];
  const request=async (url,opts)=>{
    if(!opts.body)return Response.json({models:[{name:"models/gemini-test",displayName:"Gemini Test",supportedGenerationMethods:["generateContent"]}]});
    assert.match(String(url),/models\/gemini-test:generateContent$/);
    const parts=JSON.parse(opts.body).contents[0].parts;
    assert.deepEqual(parts[1].inlineData,{mimeType:"image/png",data:Buffer.from("preview").toString("base64")});
    turns.push(parts[0].text);
    return Response.json({candidates:[{finishReason:"STOP",content:{parts:[{text:'{"tool":"finish","review":"preview received"}'}]}}]});
  };
  const model=await desktopModels({store:dir,codex:"",geminiKey:()=>"fixture",request}).prepare("gemini-test","Gemini");
  for(const prompt of ["clay","finish"])assert.equal(JSON.parse(await sendTurn({model,work:dir},prompt,["refs/Chair (1).PNG"],new AbortController().signal)).tool,"finish");
  assert.deepEqual(turns,["clay","finish"]);
});

test("A print gets its own measured density and preserves the shared base style", async t=>{
  const {allocatePrint,checkSurfaceDensity}=await import("../server/agent-source.mjs");
  const dir=temp(t),file=path.join(dir,"bake_config.json");
  const recipe={resolution:2048,styles:{ink:{roughness:.3}},part_styles:{cap:"ink",bottom:"ink"},decals:[{target_part:"cap"}]};
  fs.writeFileSync(file,JSON.stringify(recipe));
  assert.equal(allocatePrint(dir).resolution,3072);
  const defect={category:"decal_low_texel_density",target:"cap",measured:3,expected:">= 7.0 px/mm"};
  assert.equal(allocatePrint(dir,[{...defect,target:"bottom"}]),undefined);
  allocatePrint(dir,[defect]);
  const applied=JSON.parse(fs.readFileSync(file));
  assert.equal(applied.part_styles.bottom,"ink");
  assert.deepEqual(applied.styles.ink,{roughness:.3});
  assert.equal(applied.styles.print_cap.roughness,.3);
  assert.equal(applied.styles.print_cap.texel_weight,7);
  const mesh=(mesh_name,v)=>({mesh_name,texel_density_px_per_mm:v});
  checkSurfaceDensity(recipe,[mesh("cap",7),mesh("bottom",1),mesh("side",2)]);
  assert.throws(()=>checkSurfaceDensity(recipe,[mesh("cap",7),mesh("bottom",1),mesh("side",3)]),/2.5/);
});

test("Editing a plate retains the other artwork across a clean rebuild",async t=>{
  const work=temp(t),fresh=temp(t);
  const label="decals/maker.png",plate="materials/fabric/albedo.png";
  const ink=[["#112233","M20 40 H80 V180 Z"]];
  applyChanges(work,{art:{[label]:ink}});
  await renderArt(work);
  const original=fs.readFileSync(path.join(work,label));
  applyChanges(work,{art:{[plate]:[["#faf8f6","M0 0 H400 V600 Z"]]}});
  assert.deepEqual(await renderArt(work),[label,plate]);
  const file="studio.art.json";
  applyChanges(fresh,{files:[{path:file,text:readSources(work)[file]}]});
  await renderArt(fresh);
  assert.deepEqual(fs.readFileSync(path.join(fresh,label)),original);
  assert.deepEqual(fs.readFileSync(path.join(fresh,plate)),fs.readFileSync(path.join(work,plate)));
});

test("A fixed ACP effort can be None. Signing out invalidates a cached selection before build",async t=>{
  const {desktopModels}=await import("../server/desktop-models.mjs");
  const dir=temp(t),{file}=fixture(dir,"capitalized");
  const clients=desktopModels({store:dir,findTools:()=>({Antigravity:file})});
  await clients.info("Antigravity");
  const model=await clients.prepare("fixed","Antigravity");
  const answer=await model.send("test",[],dir,new AbortController().signal);
  assert.ok(JSON.parse(answer).files);
  fixture(dir,"auth");
  await assert.rejects(clients.prepare("fixed","Antigravity"),/connection/);
});

test("Gemini pins effort, rejects incomplete and filtered replies and never opens arbitrary paths",async t=>{
  const {desktopModels}=await import("../server/desktop-models.mjs");
  const dir=temp(t), signal=new AbortController().signal;
  fs.writeFileSync(path.join(dir,"private.png"),"test");
  fs.mkdirSync(path.join(dir,"refs"));
  fs.symlinkSync("../private.png",path.join(dir,"refs/link.png"));
  let calls=0;
  const request=async(url,opts)=>{
    if(!opts.body)return Response.json({models:[{name:"models/gemini-4-neon",displayName:"Gemini",supportedGenerationMethods:["generateContent"]}]});
    const config=JSON.parse(opts.body).generationConfig;
    assert.equal(config.thinkingConfig.thinkingLevel,"HIGH");
    const finishReason=["MAX_TOKENS","SAFETY","STOP"][calls++];
    return Response.json({candidates:[{finishReason,content:{parts:[{text:finishReason==="STOP"?" ":"{}"}]}}]});
  };
  const model=await desktopModels({store:dir,geminiKey:()=>"fixture",request}).prepare("gemini-4-neon","Gemini","high");
  for(const photo of ["private.png","refs/../private.png","refs/link.png"])
    await assert.rejects(model.send("test",[photo],dir,signal),/reference/);
  assert.equal(calls,0);
  for(let i=0;i<3;i++)await assert.rejects(model.send("test",[],dir,signal),/complete response/);
  assert.equal(calls,3);
});

test("A locked finish rejects material changes before reaching the working files",async t=>{
  const {applyChanges}=await import("../server/agent-source.mjs");
  const {work}=base(t);
  const edits=[{path:"root.sculta",find:"example",replace:"changed"}];
  for(const patch of [
    {art:{}},{look:{}},{surfaces:{}},{calibration:{}},{model:{bake:{}}},
    {files:[{path:"studio.art.json",text:{}}]},
    {edits:[...edits,{path:"sub/bake_config.json",find:"x",replace:"y"}]},
    {files:[{path:"studio.surfaces.json",text:{}}]}
  ])assert.throws(()=>applyChanges(work,patch,true),/Finishes are locked/);
});
test("Finish-only edits require a compiled or WebGPU change and reject dual locks before a call", async t=>{
  const {compiledFinish}=await import("../server/agent-loop.mjs");
  const {job,host,work}=base(t);
  const model="1".repeat(64), look=path.join(work,"look.bdlook.json");
  const stamp=()=>compiledFinish(work,model);
  const original=stamp();
  fs.writeFileSync(path.join(work,"bake_config.json"),"{ }");
  assert.equal(stamp(),original);
  assert.notEqual(compiledFinish(work,"2".repeat(64)),original);
  fs.writeFileSync(look,JSON.stringify({version:1,enabled:true,gains:{foam:.6,glaze:.3}}));
  const lit=stamp();
  assert.notEqual(lit,original);
  fs.writeFileSync(look,JSON.stringify({version:1,enabled:true,gains:{glaze:.3,foam:.6}},null,2));
  assert.equal(stamp(),lit);
  job.request.keepShape=model;
  job.request.keepFinish=true;
  await assert.rejects(agentPhase(job,"clay",host),/one lock/);
  assert.equal(job.turn,0);
});

test("Measured mode uses each transformed instance's actual vertices, keeping flat ownership", async()=>{
  const {measuredSolids}=await import("../server/agent-source.mjs");
  const {Document,NodeIO}=await import("@gltf-transform/core");
  const d=new Document(),scene=d.createScene(),io=new NodeIO(),buf=d.createBuffer();
  const attr=d.createAccessor().setBuffer(buf).setType("VEC3").setArray(new Float32Array([0,0,0,1,0,0,0,1,0]));
  const mesh=d.createMesh().addPrimitive(d.createPrimitive().setAttribute("POSITION",attr));
  const original=d.createNode("blade").setMesh(mesh);
  const turned=d.createNode("blade_turn").setMesh(mesh).setTranslation([2,1,0])
    .setRotation([0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)]);
  scene.addChild(original).addChild(turned);
  const measure=async()=>measuredSolids(Buffer.from(await io.writeBinary(d)));
  const [a,b]=await measure();
  assert.equal(a.max[1],1000);
  assert.ok(Math.abs(b.max[1]-(1000+1000/Math.sqrt(2)))<.001);
  assert.ok(Math.abs(b.min[0]-(2000-1000/Math.sqrt(2)))<.001);
  turned.setName("blade");
  await assert.rejects(measure(),/distinct/);
  turned.setName("blade_turn");original.addChild(turned);
  await assert.rejects(measure(),/flat static/);
});

test("Only a current regular raw GLB matching its native geometry receipt can supply draft contours",async t=>{
  const {observedDrawing,agentTools,digest}=await import("../server/agent-tools.mjs");
  const {job,host,work}=base(t);
  const rel="form_raw.glb",file=path.join(work,rel);
  const data=Buffer.alloc(40);
  data.write("glTF");data.writeUInt32LE(2,4);data.writeUInt32LE(data.length,8);
  fs.writeFileSync(file,data);
  const receipt={glb_path:file,glb_sha256:digest(data),mesh_count:1,passed:false,defects:[{severity:"P0",category:"floating_parts"}]};
  assert.equal(observedDrawing(work,receipt),rel);
  assert.equal(observedDrawing(work,{...receipt,glb_sha256:"0".repeat(64)}),undefined);
  assert.equal(observedDrawing(work,{...receipt,glb_path:"../outside_raw.glb"}),undefined);
  fs.linkSync(file,path.join(work,"alias.glb"));
  assert.equal(observedDrawing(work,receipt),undefined);
  fs.unlinkSync(path.join(work,"alias.glb"));
  let fresh=true;
  const marks=[];
  const api=agentTools(job,{...host,
    notify:(...entry)=>marks.push(entry),
    toolRunner:async bin=>bin==="bluedraft-mcp"?JSON.stringify({id:2,result:{content:[{text:"{}"}]}}):"{}",
    build:async()=>{
      if(fresh)fs.writeFileSync(path.join(work,"verify_geo.json"),JSON.stringify(receipt));
      throw Error("Native check refused");
    }});
  const action={files:[{path:"root.bp.toml",text:'[meta]\nname="Shape"\nunits="mm"' }]};
  for(fresh of [true,false]){
    marks.length=0;
    await assert.rejects(api.compile(action,"clay"),/Native check refused/);
    const drawing=marks.filter(([stage,phase])=>stage===2&&phase==="drawing");
    assert.equal(drawing.length,Number(fresh));
    if(fresh)assert.equal(drawing[0][3],rel);
    assert.equal(api.issues(new Error("Native check refused")).includes("floating_parts"),fresh);
    assert.equal(api.issues(new Error("Next attempt")).includes("floating_parts"),false);
  }
});

test("A failed visibility oracle can diagnose the current sheet but never return a successful survey",async t=>{
  const {renderSurvey}=await import("../server/agent-tools.mjs");
  const {default:sharp}=await import("sharp");
  const {work}=base(t);
  fs.mkdirSync(path.join(work,"refs"));
  const photo="refs/agent-clay.png",dst=path.join(work,photo);
  const png=await sharp({create:{width:1024,height:1024,channels:3,background:"#6091c0"}}).png().toBuffer();
  const message="Jolteon preview failed. - VIS_OK: hero 'insert' has 0 visible pixels (occluded behind 'shell')";
  for(const [bytes,reason,usable] of [[png,message,true],[null,message,false],[png.subarray(0,120),message,false],[png,"Aborted",false]]){
    fs.writeFileSync(dst,png);
    await assert.rejects(renderSurvey(work,photo,async()=>{
      assert.equal(fs.existsSync(dst),false);
      if(bytes)fs.writeFileSync(dst,bytes);
      throw Error(reason);
    }),e=>e.message===reason&&!!e.survey===usable&&(!usable||e.survey.photo===photo&&e.survey.image.length===64));
  }
  await assert.rejects(renderSurvey(work,"refs/unrelated.png",async()=>{}),/Unexpected/);
  assert.equal(await renderSurvey(work,photo,async()=>"success"),"success");
});
