import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { createStudioServer } from "../server/studio-server.mjs";
import { formStudy, resolveAgent, author } from "../server/build-input.mjs";
import { initialScope, normalizedScope, measuredDimension } from "../src/utils/designScope.ts";

const tools=[process.env.BLUEDRAFT_BIN||"bluedraft","sculta","bluedraft-baker"];
const native={skip:tools.some(bin=>spawnSync(bin,["--version"]).status!==0) && "Local BlueDraft, Baker and Sculta required"};
const form={shape:"vessel",width:98,height:72,depth:98,color:"#82a188"};
function tmp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"companion-build-test-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function adapter(dir,script){
  const file=path.join(dir,"test-designer");
  fs.writeFileSync(file,"#!/usr/bin/env node\n"+script,{mode:0o700});
  return file;
}
async function app(t,script,root=tmp(t)){
  const liveDir=path.join(root,"live");
  fs.mkdirSync(liveDir,{recursive:true});
  const system=createStudioServer({roots:[{dir:liveDir,workspace:"live"}],liveDir,
    projectsDir:path.join(root,"projects"),brainDir:path.join(root,"brain"),scenesDir:path.join(root,"scenes"),
    buildAgent:script?adapter(root,script):"",includeRegisteredWorkspaces:false,seedBrain:false,watch:false});
  const {server}=system;
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const stop=()=>server.listening?new Promise(r=>{server.close(r);server.closeAllConnections()}):Promise.resolve();
  t.after(stop);
  const host="http://127.0.0.1:"+server.address().port;
  async function http(route,data,status=data?202:200,headers={}){
    const res=await fetch(host+route,{method:data?"POST":"GET",headers:{Origin:host,"content-type":"application/json","X-BlueDraft-Build":"1",...headers},
      ...(data?{body:JSON.stringify(data)}:{})});
    const result=await res.json();
    assert.equal(res.status,status,result.error||route);
    return result;
  }
  const model=async (args={})=>(await http("/api/projects/create",{name:"Cup",description:"Sage vessel",...args},200)).project.id;
  const call=(id,...args)=>http("/api/projects/"+id+"/run",...args);
  const dir=id=>system.getProjects().find(p=>p.id===id)?.dir;
  async function wait(id,state){
    for(let i=0;i<300;i++){
      const {run}=await call(id);
      if(run?.state===state)return run;
      if(run?.state==="failed"||run?.state==="cancelled")assert.fail(run.message);
      await new Promise(r=>setTimeout(r,80));
    }
    assert.fail("Did not reach "+state);
  }
  async function start(id,fields={}){
    const {token,revision,agent}=await call(id);
    return (await call(id,{token,revision,agent,consent:true,action:"start",mode:"form",form,...fields})).run;
  }
  async function act(id,action,fields={},status=202){
    const {token,run}=await call(id);
    return call(id,{token,action,runId:run.runId,reviewHash:run.reviewHash,...fields},status);
  }
  return {http,model,call,dir,wait,start,act,stop};
}

test("Measurement, hidden answers and shape parameters are bounded and explicit",()=>{
  const s={...initialScope(),scale:"measured",length:9.8,measurement:"Diameter",unit:"cm",movingParts:"hidden",keep:"hidden"};
  assert.deepEqual(measuredDimension(s),{mm:98,dimension:"width"});
  assert.equal(measuredDimension({...s,measurement:"Seat height"}).dimension,undefined);
  const cleaned=normalizedScope(s,false);
  assert.equal(cleaned.keep,"");assert.equal(cleaned.movingParts,"");
  assert.throws(()=>normalizedScope({...s,length:0},false));
  assert.throws(()=>formStudy({...form,width:Infinity}));
  assert.throws(()=>formStudy({...form,shape:"not-a-form"}));
  assert.equal(resolveAgent(""),"");
});
test("Untrusted adapter output must be declarative and stay inside the build",async t=>{
  const root=tmp(t);
  const exe=adapter(root,'console.log(JSON.stringify({files:[{path:"../blocked.sculta",text:"no"}]}))');
  fs.mkdirSync(path.join(root,"work"));
  await assert.rejects(author(exe,{},path.join(root,"work"),new AbortController().signal),/Unsupported agent file/);
  assert.ok(!fs.existsSync(path.join(root,"blocked.sculta")));
});
test("Only a local reviewed draft with current inputs and an explicit method can launch",async t=>{
  const {model,call,dir}=await app(t);
  const id=await model();
  const {token,revision,agent}=await call(id);
  assert.equal(agent,"");
  const data={action:"start",token,revision,mode:"form",form,consent:true};
  const proxy={"X-Forwarded-For":"192.168.1.30"};
  assert.equal((await call(id,null,200,proxy)).token,undefined);
  await call(id,data,403,proxy);
  await call(id,{...data,token:"stale"},403);
  await call(id,data,403,{"X-BlueDraft-Build":""});
  await call(id,{...data,consent:false},400);
  await call(id,{...data,mode:"agent",agent:"codex",share:true},403);
  await call(id,{...data,mode:"source"},409);
  fs.writeFileSync(path.join(dir(id),"evidence.json"),"{}");
  await call(id,data,409);
});
test("Native form, clay approval bound to the reviewed GLB, open-pin edit, immutable parent and replay",native,async t=>{
  const {model,dir,start,call,http,wait,act}=await app(t,`
    const fs=require("node:fs");
    const req=JSON.parse(fs.readFileSync(0,"utf8"));
    if(req.pins[0]?.part!=="body"||req.pins[0].note!=="Increase height")process.exit(2);
    const text=fs.readFileSync(req.root,"utf8").replace("H = 72","H = 90");
    console.log(JSON.stringify({files:[{path:req.root,text}]}));
  `);
  const id=await model();
  await start(id);
  await wait(id,"clay");
  assert.ok(!fs.existsSync(path.join(dir(id),"root_baked.glb")));
  await act(id,"approve",{runId:"wrong"},409);
  await act(id,"approve",{reviewHash:"wrong"},409);
  await act(id,"approve");
  const done=await wait(id,"done");
  const parent=dir(id);
  const parentGlb=fs.readFileSync(path.join(parent,done.output));
  const portable=JSON.parse(fs.readFileSync(path.join(parent,"build-report.json"))).portable;
  assert.match(portable.model,/^[0-9a-f]{64}$/);
  assert.match(portable.inputs["root.bp.toml"],/^[0-9a-f]{64}$/);
  const changedDate=new Date(Date.now()+60000);
  fs.utimesSync(path.join(parent,"root.bp.toml"),changedDate,changedDate);
  const archive=await http("/api/portable/"+id+"?finish=1");
  assert.ok(archive.files.some(f=>f.sha256===portable.model));
  const rootFile=path.join(parent,"root.bp.toml");
  const original=fs.readFileSync(rootFile);
  fs.appendFileSync(rootFile,"\n# stale\n");
  fs.utimesSync(rootFile,new Date(0),new Date(0));
  await http("/api/portable/"+id+"?finish=1",undefined,400);
  fs.writeFileSync(rootFile,original);

  const stages=JSON.parse(fs.readFileSync(path.join(parent,"live_stage.json"))).events;
  for(const phase of ["concept","solve","geometry","materials","lighting","verify"])
    assert.ok(stages.some(x=>x.runId===done.runId&&x.phase===phase),phase);
  for(const ev of stages.filter(x=>x.artifact))assert.ok(fs.statSync(path.join(parent,ev.artifact.relPath)).size>0);
  await http("/api/reviews/"+id,{part:"body",note:"Increase height"},200);
  const {token,agent,revision}=await call(id);
  await call(id,{action:"start",token,revision,mode:"agent",agent,consent:true},403);
  const command={action:"start",token,revision,mode:"agent",agent,consent:true,share:true};
  const [first,duplicate]=await Promise.all([call(id,command),call(id,command)]);
  const fork=first.run;
  assert.equal(fork.id,duplicate.run.id);
  assert.equal(fork.id,(await call(id)).related.id);
  assert.notEqual(fork.id,id);
  await wait(fork.id,"clay");
  await act(fork.id,"approve");
  await wait(fork.id,"done");
  const changed=dir(fork.id);
  const record=JSON.parse(fs.readFileSync(path.join(changed,"iteration.json")));
  assert.notEqual(record.sourceRevision,record.parentRevision);
  assert.equal(record.parentId,id);
  assert.match(fs.readFileSync(path.join(changed,"root.bp.toml"),"utf8"),/H = 90/);
  assert.match(fs.readFileSync(path.join(parent,"root.bp.toml"),"utf8"),/H = 72/);
  assert.ok(parentGlb.equals(fs.readFileSync(path.join(parent,done.output))));
});
test("Cancellation and concurrent edits never approve or overwrite a draft",native,async t=>{
  const {model,start,act,wait,dir}=await app(t);
  const id=await model();
  await start(id);
  await wait(id,"clay");
  await act(id,"cancel");
  await wait(id,"cancelled");
  await act(id,"approve",{},409);
  await start(id);
  await wait(id,"clay");
  fs.writeFileSync(path.join(dir(id),"root.sculta"),"external edit");
  await act(id,"approve");
  assert.match((await wait(id,"failed")).message,/changed outside/);
  assert.equal(fs.readFileSync(path.join(dir(id),"root.sculta"),"utf8"),"external edit");
});

test("A local photo decision binds the confirmed width and actual source to the clay",native,async t=>{
  const {model,dir,call,http,start,wait,act}=await app(t);
  const image=fs.readFileSync(new URL("../samples/bd01-earbuds-case-v2/refs/ref_front.jpg",import.meta.url));
  const id=await model({intake:{idea:"Earbud case",memory:[]},refs:[{name:"front.jpg",dataUrl:"data:image/jpeg;base64,"+image.toString("base64")}],
    designScope:{...initialScope(),scale:"measured",measurement:"Width",length:66,unit:"mm"}});
  const {refs:[source],scope}=await call(id);
  assert.equal(scope.length,66);
  const review=async body=>(await http("/api/spatial/"+id,body,200)).report;
  const initial=await review({action:"analyze",source});
  const anchored=await review({action:"decide",claim:"scale",revision:initial.revision,choice:"set_width",width_mm:66});
  const proposal=await review({action:"propose",source});
  assert.equal(proposal.revision,anchored.revision);
  const answers=Object.fromEntries(Object.keys(proposal.questions).map(k=>[k,"yes"]));
  const result=await review({action:"choose",source,proposal:proposal.proposal_id,answers});
  assert.equal(result.ready,true);
  const changeWidth=async length=>{
    const {token,revision,intake}=await call(id);
    return call(id,{action:"revise",token,revision,intake,scope:{...scope,length}});
  };
  const newer=await changeWidth(79);
  await call(id,{token:newer.token,revision:newer.revision,consent:true,action:"start",mode:"photo",source},409);
  assert.equal((await call(id)).run,null);
  await changeWidth(66);
  await start(id,{mode:"photo",source});
  await wait(id,"clay");
  const bp=JSON.parse(fs.readFileSync(path.join(dir(id),"blueprint.json")));
  assert.equal(bp.units,"m");
  assert.ok(Math.abs(bp.envelope.width-0.066)<0.000001);
  await act(id,"approve");
  await wait(id,"done");
  assert.ok(fs.readFileSync(path.join(dir(id),"root.bp.toml"),"utf8").includes(result.revision));
});

test("Stopping a running adapter terminates the job without accepting late files",async t=>{
  const {model,start,act,wait,dir}=await app(t,'setTimeout(()=>process.exit(0),60000)');
  const id=await model();
  await start(id,{mode:"agent",share:true});
  await wait(id,"running");
  await act(id,"cancel");
  await wait(id,"cancelled");
  assert.ok(!fs.existsSync(path.join(dir(id),"root.bp.toml")));
});

test("A saved brief can be corrected in place and does not silently carry an earlier answer into a run",native,async t=>{
  const {model,call,dir,wait,act}=await app(t);
  const id=await model({description:"untrusted duplicate",intake:{idea:"A cup",memory:["Satin glaze"]},
    designScope:{...initialScope(),motion:"movable",movingParts:"handle",scale:"measured",measurement:"Height",length:82}});
  const first=await call(id);
  assert.match(first.brief,/A cup.*82 mm.*handle.*Satin glaze/s);
  assert.doesNotMatch(first.brief,/untrusted duplicate/);
  const change={action:"revise",token:first.token,revision:first.revision,
    intake:{idea:"A small vessel",memory:[]},
    scope:{...first.scope,detail:"hero",motion:"fixed",scale:"relative",photoTarget:"scene"}};
  await call(id,{...change,token:"invalid"},403);
  await call(id,{...change,intake:{idea:"cup",memory:["unrelated"]}},400);
  const updated=await call(id,change);
  assert.notEqual(first.revision,updated.revision);
  assert.match(updated.brief,/small vessel.*Hero.*Static model/s);
  assert.doesNotMatch(updated.brief,/82|handle|Satin|scene/);
  assert.equal(updated.scope.photoTarget,"unknown");
  assert.equal(updated.scope.movingParts,"");
  assert.equal(updated.scope.length,"");
  assert.match(updated.promptLine,/small vessel/);
  for(const [file,key] of [["bluedraft.meta.json","notes"],["live_stage.json","description"]])
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir(id),file)))[key],updated.brief);
  await call(id,change,409);
  const start={action:"start",mode:"form",consent:true,token:first.token,revision:first.revision,form};
  await call(id,start,409);
  const actual=await call(id,{...start,revision:updated.revision});
  assert.equal(actual.run.id,id);
  await wait(id,"clay");
  await call(id,{...change,revision:updated.revision},409);
  await act(id,"approve");
  await wait(id,"done");
  assert.equal((await call(id)).intake,undefined);
});

test("Whole scenes and style references reach the agent with explicit view labels, without single-subject geometry",async t=>{
  const {model,call,dir,start,wait}=await app(t,`
    const fs=require("node:fs");
    const req=JSON.parse(fs.readFileSync(0,"utf8"));
    if(req.references?.[0].view!=="context" || req.references[0].subject!=="seating" ||
       req.outline!==null || req.scope?.photoTarget!=="scene" || !req.brief.includes("full scene") ||
       fs.existsSync("spatial") || req.objective!=="original_design")process.exit(3);
    console.log(JSON.stringify({files:[]}));
  `);
  const img=fs.readFileSync(new URL("../samples/bd01-earbuds-case-v2/refs/ref_front.jpg",import.meta.url));
  const id=await model({intake:{idea:"A café",memory:[]},
    designScope:{...initialScope(),photoTarget:"scene"},
    refs:[{dataUrl:"data:image/jpeg;base64,"+img.toString("base64"),view:"context",subject:"seating"}]});
  const state=await call(id);
  await call(id,{action:"start",mode:"photo",source:state.refs[0],consent:true,revision:state.revision,token:state.token},409);
  await start(id,{mode:"agent",share:true});
  assert.match((await wait(id,"failed")).message,/no valid design files/);
  assert.ok(!fs.existsSync(path.join(dir(id),"root.bp.toml")));
});

test("Clay survives a cold restart. Recovery is local and is tied to the run, source, preview and session",native,async t=>{
  const root=tmp(t);
  const a=await app(t,null,root);
  const id=await a.model(), token=(await a.call(id)).token;
  await a.start(id);
  const clay=await a.wait(id,"clay");
  assert.equal(clay.savedClay,true);
  const file=path.join(a.dir(id),"blueprint.json");
  const original=fs.readFileSync(file);
  const second=await app(t,null,root);
  assert.equal((await second.call(id)).run.elsewhere,true);
  await second.act(id,"recover",{},403);
  await second.stop();
  await a.stop();
  const b=await app(t,null,root);
  const {run}=await b.call(id);
  assert.equal(run.state,"interrupted");
  assert.equal(run.recoverable,true);
  assert.equal(run.checkpoint,undefined);
  await b.act(id,"recover",{token},403);
  await b.act(id,"recover",{runId:"other"},409);
  fs.appendFileSync(file," ");
  await b.act(id,"recover",{},409);
  fs.writeFileSync(file,original);
  const rel=path.join(b.dir(id),"root.sculta");
  fs.writeFileSync(rel,"Changed outside the app");
  await b.act(id,"recover",{},409);
  fs.unlinkSync(rel);
  const restored=(await b.act(id,"recover")).run;
  assert.equal(restored.state,"clay");
  assert.equal(restored.reviewHash,clay.reviewHash);
  assert.ok(restored.restored);
  await b.act(id,"recover",{},409);
  await b.act(id,"approve",{reviewHash:"stale"},409);
  await b.act(id,"approve");
  assert.equal((await b.wait(id,"done")).runId,clay.runId);
  assert.ok(fs.existsSync(rel));
  const sessions=path.join(root,"projects","build-sessions");
  assert.ok(!fs.readdirSync(sessions).some(n=>n.endsWith(".clay")));
});

test("A restored studio never calls a provider on open or substitutes a different effort",{
  skip:native.skip||["jolteon","bluedraft-mcp"].some(bin=>spawnSync("which",[bin]).status!==0)&&"Local studio tools required"
},async t=>{
  const {createBuildSessions}=await import("../server/build-session.mjs");
  const root=tmp(t),dir=path.join(root,"scene");
  fs.mkdirSync(dir);
  const p={dir,id:"scene",notes:"A ceramic vessel",refs:[]};
  const stage=path.join(dir,"live_stage.json");
  fs.writeFileSync(path.join(dir,"reference-intent.json"),JSON.stringify({schema:"bluedraft.brief.v1",objective:"original_design",discover:false,references:[]}));
  const calls=[],auth=[];
  let effort="high";
  const system=()=>createBuildSessions({
    bin:tools[0],agent:"",store:path.join(root,"storage"),liveDir:root,find:()=>p,
    refresh(){},writeStage(_,event){fs.writeFileSync(stage,JSON.stringify(event))},
    models:{async prepare(id,provider,requested){
      auth.push([id,provider,requested]);
      return {id,provider,effort,images:true,remember(){},name:"Test",label:"Test",secret:"runtime-only",
        async send(prompt,photos){
          calls.push({prompt,photos});
          if(calls.length===1)return JSON.stringify({tool:"design",files:Object.entries(formStudy(form)).map(([path,text])=>({path,text}))});
          if(!photos.length)throw Error("No render");
          return JSON.stringify({tool:"finish",review:"Vessel preview attached."});
        }};
    }}});
  let server=system();
  t.after(()=>server.close());
  const info=()=>server.request(p.id,true);
  async function action(action,fields={}){
    const {token,revision,run}=await info();
    return server.request(p.id,true,{action,token,runId:run?.runId,reviewHash:run?.reviewHash,revision,...fields});
  }
  async function settle(){
    for(let i=0;i<250;i++){
      const {run}=await info();
      if(run.state!=="running")return run;
      await new Promise(r=>setTimeout(r,80));
    }
    assert.fail("Studio did not settle");
  }
  const approved={share:true,consent:true};
  await assert.rejects(action("start",{...approved,mode:"agent",workflow:"studio",model:"test",agent:"Test",effort,callLimit:999}),/limit/);
  assert.equal(auth.length,0);
  await action("start",{...approved,mode:"agent",workflow:"studio",model:"test",agent:"Test",effort,callLimit:8});
  const clay=await settle();
  assert.equal(clay.state,"clay",clay.message+" "+calls.at(-1)?.prompt.slice(-420));
  assert.equal(clay.used,2);
  assert.equal(clay.callLimit,8);
  assert.ok(clay.savedClay);
  server.close();
  const savedDir=path.join(root,"storage","build-sessions");
  const cp=fs.readdirSync(savedDir).find(n=>n.endsWith(".clay"));
  assert.ok(!fs.readFileSync(path.join(savedDir,cp,"checkpoint.json"),"utf8").includes("runtime-only"));
  server=system();
  await action("recover");
  assert.equal(auth.length,1);
  await assert.rejects(action("approve"),/Confirm/);
  effort="low";
  await assert.rejects(action("approve",approved),/unavailable/);
  assert.equal(calls.length,2);
  effort="high";
  await action("approve",approved);
  const done=await settle();
  assert.equal(done.state,"done",done.message);
  assert.equal(done.turn,3);
  assert.equal(calls.length,3);
  assert.ok(auth.every(([id,provider,effort])=>id==="test"&&provider==="Test"&&effort==="high"));
  assert.ok(!fs.existsSync(path.join(savedDir,cp)));
});

test("Studio adjust -> reload -> undoClay -> finish (bake_config + look) -> second shape iteration -> restoreSource with immutable parent and stale-source guard (#11)",{
  skip:native.skip||["jolteon","bluedraft-mcp"].some(bin=>spawnSync("which",[bin]).status!==0)&&"Local studio tools required"
},async t=>{
  const {createBuildSessions}=await import("../server/build-session.mjs");
  const {createIteration}=await import("../server/iterations.mjs");
  const {writeLiveStageFile}=await import("../server/studio-server.mjs");
  const {lookFile}=await import("@bluedraft/brain/shaders.mjs");
  const {createHash}=await import("node:crypto");
  const sha=b=>createHash("sha256").update(b).digest("hex");
  const root=tmp(t),liveDir=path.join(root,"live"),store=path.join(root,"storage");
  const p1Dir=path.join(liveDir,"vessel");
  fs.mkdirSync(path.join(p1Dir,"refs"),{recursive:true});
  const refBytes=fs.readFileSync(new URL("../samples/bd01-earbuds-case-v2/refs/ref_front.jpg",import.meta.url));
  fs.writeFileSync(path.join(p1Dir,"refs","front.jpg"),refBytes);
  fs.writeFileSync(path.join(p1Dir,"reference-intent.json"),JSON.stringify({
    schema:"bluedraft.brief.v1",objective:"original_design",discover:false,
    references:[{file:"front.jpg",view:"front",subject:"vessel"}],
  }));

  const projectMap=new Map();
  const glbRank=n=>/_animated\.glb$/i.test(n)?0:/_baked\.glb$/i.test(n)?1:/_raw\.glb$/i.test(n)?2:3;
  const refreshEntry=(id,dir,extra={})=>{
    const files=fs.existsSync(dir)?fs.readdirSync(dir):[];
    const glbs=files.filter(f=>f.endsWith(".glb")).sort((a,b)=>glbRank(a)-glbRank(b)||a.localeCompare(b)).map(name=>({name}));
    const tomlFile=files.includes("root.bp.toml")?"root.bp.toml":null;
    const bpPath=path.join(dir,"blueprint.json");
    const blueprint=fs.existsSync(bpPath)?JSON.parse(fs.readFileSync(bpPath,"utf8")):null;
    const refsDir=path.join(dir,"refs");
    const refs=fs.existsSync(refsDir)
      ? fs.readdirSync(refsDir).filter(f=>/\.(png|jpe?g|webp)$/i.test(f)&&!/^agent-/.test(f)).map(name=>({name}))
      : [];
    const lookPath=path.join(dir,lookFile);
    const look=fs.existsSync(lookPath)?JSON.parse(fs.readFileSync(lookPath,"utf8")):null;
    const prev=projectMap.get(id)||{};
    const entry={...prev,id,name:id,dir,workspace:"live",notes:"A ceramic vessel",glbs,blueprint,tomlFile,refs,look,...extra};
    projectMap.set(id,entry);
    return entry;
  };
  refreshEntry("vessel",p1Dir);
  const refreshAll=()=>{for(const [id,p] of projectMap)refreshEntry(id,p.dir)};
  const iterate=(source,opts)=>{
    refreshAll();
    const list=[...projectMap.values()];
    const dir=createIteration({projects:list,source,store,...opts});
    const rec=JSON.parse(fs.readFileSync(path.join(dir,"iteration.json"),"utf8"));
    const childId=`${rec.projectId}~v${rec.number}`;
    return refreshEntry(childId,dir,{iteration:rec,historyRoot:source.historyRoot||source.dir});
  };

  let step=0;
  const calls=[];
  const system=()=>createBuildSessions({
    bin:tools[0],agent:"",store,liveDir,
    find:id=>{refreshAll();return projectMap.get(id)||null},
    iterate,
    refresh:refreshAll,
    writeStage(dir,ev){writeLiveStageFile(dir,ev);refreshAll()},
    models:{async prepare(id,provider,requested){
      return {id,provider,effort:requested||"high",images:true,remember(){},name:"Test",label:"Test",
        async send(prompt,photos){
          calls.push({step:++step,prompt,photos});
          if(step===1){
            const files=Object.entries(formStudy(form)).map(([p,text])=>({path:p,text}));
            return JSON.stringify({tool:"design",files,look:{version:1,enabled:true,gains:{nap:0.25}}});
          }
          if(step===2)return JSON.stringify({tool:"finish",review:"Initial H=72 clay ready."});
          if(step===3){
            // Adjust clay height to H=86
            return JSON.stringify({tool:"design",edits:[{path:"root.bp.toml",find:"H = 72",replace:"H = 86"}]});
          }
          if(step===4)return JSON.stringify({tool:"finish",review:"Adjusted H=86 clay ready."});
          if(step===5){
            // Finish phase: legitimately modify BOTH bake_config.json AND project.look.json!
            return JSON.stringify({
              tool:"design",
              files:[{path:"bake_config.json",text:{
                preset:"industrial_clean",resolution:1024,
                styles:{satin:{base_srgb:[0.51,0.63,0.53],roughness:0.42,metallic:0.05}},
                part_styles:{body:"satin"},
              }}],
              look:{version:1,enabled:true,gains:{nap:0.45}},
            });
          }
          if(step===6)return JSON.stringify({tool:"finish",review:"Finished satin glaze and project.look.json."});
          if(step===7){
            // First try an unauthorized extreme shape collapse/jump (H=72 -> H=30) -> MUST be rejected & discarded!
            return JSON.stringify({tool:"design",edits:[{path:"root.bp.toml",find:"H = 72",replace:"H = 30"}]});
          }
          if(step===8){
            // Confirm rejection feedback was returned, then apply a valid second shape iteration edit (H=72 -> H=80)!
            if(!/discarded|collapsed|regressed/i.test(prompt))throw Error("Expected rejection feedback on extreme collapse");
            return JSON.stringify({tool:"design",edits:[{path:"root.bp.toml",find:"H = 72",replace:"H = 80"}]});
          }
          if(step===9)return JSON.stringify({tool:"finish",review:"Second shape iteration H=80 clay ready."});
          return JSON.stringify({tool:"finish",review:"Second iteration finished."});
        }};
    }},
  });

  let server=system();
  t.after(()=>server.close());
  const info=id=>server.request(id,true);
  async function action(id,act,fields={}){
    const {token,revision,run}=await info(id);
    return server.request(id,true,{action:act,token,runId:run?.runId,reviewHash:run?.reviewHash,revision,...fields});
  }
  async function settle(id){
    for(let i=0;i<350;i++){
      const {run}=await info(id);
      if(run&&run.state!=="running")return run;
      await new Promise(r=>setTimeout(r,80));
    }
    assert.fail("Studio did not settle for "+id);
  }
  const approved={share:true,consent:true};

  // 1. Start -> clay (H=72)
  await action("vessel","start",{...approved,mode:"agent",workflow:"studio",model:"test",agent:"Test",effort:"high",callLimit:8});
  const clay1=await settle("vessel");
  assert.equal(clay1.state,"clay",clay1.message);
  assert.equal(clay1.canUndo,false);

  // 2. Adjust -> clay (H=86), creating undo history; verify failed/stale adjust leaves clay intact
  await assert.rejects(action("vessel","adjust",{...approved,reviewHash:"stale",changes:"Bad hash"}),/clay changed/i);
  await assert.rejects(action("vessel","adjust",{...approved,changes:""}),/change request or a pin/i);
  await action("vessel","adjust",{...approved,changes:"Raise vessel height to 86mm"});
  const clay2=await settle("vessel");
  assert.equal(clay2.state,"clay",clay2.message);
  assert.notEqual(clay2.reviewHash,clay1.reviewHash);
  assert.equal(clay2.canUndo,true);

  // 3. Cold reload -> recover -> undoClay back to clay1!
  await server.close();
  server=system();
  const interrupted=(await info("vessel")).run;
  assert.equal(interrupted.state,"interrupted");
  assert.equal(interrupted.recoverable,true);
  const recovered=(await action("vessel","recover")).run;
  assert.equal(recovered.state,"clay");
  assert.equal(recovered.reviewHash,clay2.reviewHash);
  assert.equal(recovered.canUndo,true);

  const undone=(await action("vessel","undoClay")).run;
  assert.equal(undone.state,"clay");
  assert.equal(undone.reviewHash,clay1.reviewHash);
  assert.equal(undone.canUndo,false);

  // 4. Approve -> finish modifies bake_config.json AND project.look.json -> done!
  await action("vessel","approve",approved);
  const done1=await settle("vessel");
  assert.equal(done1.state,"done",done1.message);
  assert.match(fs.readFileSync(path.join(p1Dir,"bake_config.json"),"utf8"),/0\.42/);
  assert.ok(fs.existsSync(path.join(p1Dir,lookFile)),"look.bdlook.json must be delivered");
  assert.match(fs.readFileSync(path.join(p1Dir,lookFile),"utf8"),/0\.45/);
  const hasLook=true;

  const parentSnap={
    glb:sha(fs.readFileSync(path.join(p1Dir,done1.output))),
    bp:sha(fs.readFileSync(path.join(p1Dir,"blueprint.json"))),
    toml:sha(fs.readFileSync(path.join(p1Dir,"root.bp.toml"))),
    bake:sha(fs.readFileSync(path.join(p1Dir,"bake_config.json"))),
    look:hasLook?sha(fs.readFileSync(path.join(p1Dir,lookFile))):null,
    ref:sha(fs.readFileSync(path.join(p1Dir,"refs","front.jpg"))),
  };
  const infoAfterDone=await info("vessel");
  assert.ok(Array.isArray(infoAfterDone.sourceHistory)&&infoAfterDone.sourceHistory.length>=1,"sourceHistory must be recorded");

  // 5. Second shape iteration on finished parent MUST succeed even though finish edited bake_config.json & project.look.json!
  const iter2Start=await action("vessel","start",{
    ...approved,mode:"agent",workflow:"studio",model:"test",agent:"Test",effort:"high",callLimit:8,
    changes:"Make taller to 92mm",
  });
  const v2Id=iter2Start.run.id;
  assert.notEqual(v2Id,"vessel");
  const v2Clay=await settle(v2Id);
  assert.equal(v2Clay.state,"clay",v2Clay.message);
  assert.notEqual(v2Clay.reviewHash,clay1.reviewHash);
  await action(v2Id,"approve",approved);
  const v2Done=await settle(v2Id);
  assert.equal(v2Done.state,"done",v2Done.message);
  assert.match(fs.readFileSync(path.join(projectMap.get(v2Id).dir,"root.bp.toml"),"utf8"),/H = 80/);
  assert.match(fs.readFileSync(path.join(projectMap.get(v2Id).dir,"bake_config.json"),"utf8"),/0\.42/);
  if(hasLook)assert.ok(fs.existsSync(path.join(projectMap.get(v2Id).dir,lookFile)));

  // 6. restoreSource creates a new editable child retaining materials & references while keeping parent 100% immutable!
  const restoredRes=await action("vessel","restoreSource",{sourceKey:infoAfterDone.sourceHistory[0].key});
  const restoredId=restoredRes.id;
  assert.ok(restoredId&&restoredId!=="vessel"&&restoredId!==v2Id);
  const restoredDir=projectMap.get(restoredId).dir;
  assert.ok(fs.existsSync(path.join(restoredDir,"root.bp.toml")));
  assert.ok(fs.existsSync(path.join(restoredDir,"root.sculta")));
  assert.ok(fs.existsSync(path.join(restoredDir,"bake_config.json")));
  assert.ok(fs.existsSync(path.join(restoredDir,"refs","front.jpg")),"restored child must retain reference images");
  assert.equal(sha(fs.readFileSync(path.join(restoredDir,"refs","front.jpg"))),parentSnap.ref);
  // Parent bytes remain 100% immutable!
  assert.equal(sha(fs.readFileSync(path.join(p1Dir,done1.output))),parentSnap.glb);
  assert.equal(sha(fs.readFileSync(path.join(p1Dir,"blueprint.json"))),parentSnap.bp);
  assert.equal(sha(fs.readFileSync(path.join(p1Dir,"root.bp.toml"))),parentSnap.toml);
  assert.equal(sha(fs.readFileSync(path.join(p1Dir,"bake_config.json"))),parentSnap.bake);
  if(hasLook)assert.equal(sha(fs.readFileSync(path.join(p1Dir,lookFile))),parentSnap.look);

  // 7. Stale blueprint.json or editable source with unchanged GLB MUST invalidate studioHistory!
  const origBp=fs.readFileSync(path.join(p1Dir,"blueprint.json"));
  fs.writeFileSync(path.join(p1Dir,"blueprint.json"),JSON.stringify({stale:true}));
  assert.equal((await info("vessel")).sourceHistory,undefined);
  await assert.rejects(action("vessel","restoreSource",{sourceKey:infoAfterDone.sourceHistory[0].key}),/no longer matches/i);
  fs.writeFileSync(path.join(p1Dir,"blueprint.json"),origBp);
  assert.ok((await info("vessel")).sourceHistory?.length>=1);

  const origBake=fs.readFileSync(path.join(p1Dir,"bake_config.json"));
  fs.writeFileSync(path.join(p1Dir,"bake_config.json"),JSON.stringify({preset:"tampered"}));
  assert.equal((await info("vessel")).sourceHistory,undefined);
  await assert.rejects(action("vessel","restoreSource",{sourceKey:infoAfterDone.sourceHistory[0].key}),/no longer matches/i);
  fs.writeFileSync(path.join(p1Dir,"bake_config.json"),origBake);
});

test("Full Studio rechecks a seeded surface against the original native bake and every protected channel",{
  skip:native.skip||["jolteon","bluedraft-mcp"].some(bin=>spawnSync("which",[bin]).status!==0)&&"Local studio tools required"
},async t=>{
  const {createBuildSessions}=await import("../server/build-session.mjs");
  const root=tmp(t),dir=path.join(root,"scene");
  fs.mkdirSync(dir);
  const p={dir,id:"scene",notes:"A ceramic vessel",refs:[]};
  const stage=path.join(dir,"live_stage.json");
  fs.writeFileSync(path.join(dir,"reference-intent.json"),JSON.stringify({schema:"bluedraft.brief.v1",objective:"original_design",discover:false,references:[]}));
  const calls=[],auth=[];
  let effort="high";
  const {DesignBrain}=await import("@bluedraft/brain");
  const {buildParameterizedSurfaceRecipe}=await import("@bluedraft/brain/correction-loop.mjs");
  const {identityFor,correctionAuthority}=await import("../server/brain-authority.mjs");
  const brain=new DesignBrain(path.join(root,"brain"),{modelDir:"off"});
  t.after(()=>brain.close());
  const owner={scope:"workshop",spaceProject:"instrument",assetId:p.id,branch:"main",edition:"default",generation:0};
  const identity=identityFor(owner,"fixture-revision");
  const spec=buildParameterizedSurfaceRecipe({materialClass:"matte_polymer",targetRoughness:.83,tier:"personal"});
  brain.corrections.upsertRecipe({tier:"personal",ownerScope:identity.personalOwnerKey,spec});
  correctionAuthority({brain,find:()=>p,ownerFor:()=>owner});
  const system=()=>createBuildSessions({
    brain,correctionOwner:()=>owner,
    bin:tools[0],agent:"",store:path.join(root,"storage"),liveDir:root,find:()=>p,
    refresh(){},writeStage(_,event){fs.writeFileSync(stage,JSON.stringify(event))},
    models:{async prepare(id,provider,requested){
      auth.push([id,provider,requested]);
      return {id,provider,effort,images:true,remember(){},name:"Test",label:"Test",secret:"runtime-only",
        async send(prompt,photos){
          calls.push({prompt,photos});
          if(calls.length===1)return JSON.stringify({tool:"design",files:Object.entries(formStudy(form)).map(([path,text])=>({path,text}))});
          if(!photos.length)throw Error("No render");
          return JSON.stringify({tool:"finish",review:"Vessel preview attached."});
        }};
    }}});
  let server=system();
  t.after(()=>server.close());
  const info=()=>server.request(p.id,true);
  async function action(action,fields={}){
    const {token,revision,run}=await info();
    return server.request(p.id,true,{action,token,runId:run?.runId,reviewHash:run?.reviewHash,revision,...fields});
  }
  async function settle(){
    for(let i=0;i<600;i++){
      const {run}=await info();
      if(run.state!=="running")return run;
      await new Promise(r=>setTimeout(r,80));
    }
    assert.fail("Studio did not settle");
  }
  const approved={share:true,consent:true};
  await action("start",{...approved,mode:"agent",workflow:"studio",model:"test",agent:"Test",effort,callLimit:8});
  const clay=await settle();
  assert.equal(clay.state,"clay",clay.message);
  assert.ok(!fs.existsSync(path.join(dir,".studio-geometry")));
  await action("approve",approved);
  const done=await settle();
  assert.equal(done.state,"done",done.message);
  const report=JSON.parse(fs.readFileSync(path.join(dir,"build-report.json")));
  const transfer=report.brainSurfaceTransfer;
  assert.ok(transfer?.applied,JSON.stringify(report.agent?.activities?.filter(a=>a.tool.startsWith("brain."))||done).slice(-900));
  assert.notEqual(transfer.comparison.baseline,transfer.finalGlbSha256);
  assert.equal(transfer.appliedParts.length,1);
  assert.ok(Math.abs(transfer.appliedParts[0].measuredRoughness-.83)<.12);
  assert.equal(transfer.proposalIds.length,1);
  assert.equal(transfer.userPreference,"unreviewed");
  const outcome=brain.db.prepare("SELECT decision FROM brain_outcomes WHERE proposal_id=?").get(transfer.proposalIds[0]);
  assert.equal(outcome.decision,"applied");
  assert.ok(report.stages.some(s=>s.status==="cached" && s.detail==="restored compiled native geometry"),JSON.stringify(report.stages.map(s=>[s.stage,s.status])));
  assert.ok(report.stages.some(s=>s.stage==="assemble" && s.status!=="cached"));
  assert.ok(!fs.existsSync(path.join(dir,".studio-geometry")));
});
