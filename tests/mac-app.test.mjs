import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {createStudioServer} from "../server/studio-server.mjs";
import {fixture} from "./acp-fixture.mjs";
import {agyInstallVersion} from "../server/antigravity-install.mjs";
import {claudeFixture} from "./claude-fixture.mjs";
import {claudeInstallVersion} from "../server/claude-install.mjs";
import {grokFixture} from "./grok-fixture.mjs";
import {grokInstallVersion} from "../server/grok-install.mjs";
import {desktopModels} from "../server/desktop-models.mjs";
import {initialScope} from "../src/utils/designScope.ts";

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"companion-desktop-"));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  return dir;
}
test("Provider selection stores only a known model ID and hides credentials",async t=>{
  const config={store:temp(t),codex:"",geminiKey:()=>"private-value",request:async()=>Response.json({models:[
    {name:"models/gemini-test-only",supportedGenerationMethods:["generateContent"]}
  ]})};
  const providers=desktopModels(config);
  const info=await providers.info();
  assert.ok(!JSON.stringify(info).includes("private-value"));
  assert.ok(!info.providers.includes("Codex"));
  await assert.rejects(providers.prepare("--bad-option","Gemini"));
  await assert.rejects(providers.prepare("gpt-6.3-astra"),/Connect/);
  const g=await providers.prepare("gemini-test-only","Gemini");
  g.remember();
  const result=await desktopModels({...config,geminiKey:()=>""}).info();
  assert.equal(result.preferred,g.id);
  assert.equal(result.state,"signedOut");
  assert.deepEqual(result.models,[]);
  assert.throws(()=>providers.signIn(),/Sign in/);
});

async function local(t,native=true,overrides={}){
  const root=temp(t),liveDir=path.join(root,"live"),store=path.join(root,"projects");
  fs.mkdirSync(liveDir);
  // Stop at the provider boundary. No external requests or fabricated GLBs.
  const codex=path.join(root,"codex"),receipt=path.join(root,"request.json");
  fs.writeFileSync(codex,"#!/usr/bin/env node\n"+[
    'if(process.argv[2]==="login") process.exit(0);',
    'if(process.argv[2]==="debug"){console.log(JSON.stringify({models:[{slug:"gpt-6.2-astra",supported_reasoning_levels:[{effort:"high"},{effort:"max"}],default_reasoning_level:"high",input_modalities:["text","image"],visibility:"list"},{slug:"text-test",input_modalities:["text"],visibility:"list"}]}));process.exit(0)}',
    'let input="";process.stdin.setEncoding("utf8").on("data",s=>input+=s).on("end",()=>{',
    'require("node:fs").writeFileSync('+JSON.stringify(receipt)+',JSON.stringify({args:process.argv.slice(2),input}));',
    'process.stderr.write("private-stderr");process.exitCode=1;});',
  ].join("\n"),{mode:0o700});
  const {server}=createStudioServer({roots:[{dir:liveDir,workspace:"live"}],liveDir,projectsDir:store,
    brainDir:path.join(root,"brain"),scenesDir:path.join(root,"scenes"),buildAgent:codex,watch:false,desktopTools:()=>({}),
    desktopSession:native?"test-cookie":undefined,geminiKey:()=>"",
    seedBrain:false,includeRegisteredWorkspaces:false,allowAutoUpdate:false,...overrides});
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections()}));
  const host="http://127.0.0.1:"+server.address().port;
  async function request(url,body=null,status=200,extra={}){
    const response=await fetch(host+url,{method:body!==null?"POST":"GET",headers:{"Content-Type":"application/json",Origin:host,
      ...(native?{Cookie:"bd_mac=test-cookie"}:{}),"X-BlueDraft-Build":"1",...extra},...(body?{body:JSON.stringify(body)}:{})});
    const raw=await response.text();
    assert.equal(response.status,status,raw.slice(0,150));
    return response.ok?JSON.parse(raw):null;
  }
  const dataUrl="data:image/jpeg;base64,"+fs.readFileSync(new URL("../samples/bd01-earbuds-case-v2/refs/ref_front.jpg",import.meta.url)).toString("base64");
  const {project}=await request("/api/projects/create",{name:"Headphones",intake:{idea:"A pair of earbuds",memory:[]},
    designScope:initialScope(),workspace:"live",objective:"family_relative",discover:false,
    refs:[{name:"case.jpg",subject:"",view:"unknown",dataUrl}]});
  const run="/api/projects/"+project.id+"/run";
  const {revision,token}=await request(run);
  const command={action:"start",mode:"agent",revision,token,agent:"Codex",model:"gpt-6.2-astra",effort:"high",consent:true,share:true};
  return {request,run,command,receipt};
}
const models="/api/desktop/models";
test("The desktop cookie, host, origin, revision and provider consent are required",async t=>{
  const {request,run,command,receipt}=await local(t);
  await request(models,null,403,{Cookie:""});
  await request(models,null,403,{Origin:"https://invalid.example"});
  await request(models,null,403,{"X-Forwarded-For":"10.0.0.1"});
  await request(models,null);
  await request(models+"?provider=Codex&select=text-test",{},403,{"X-BlueDraft-Build":""});
  await request(models+"?provider=Codex&select=unknown",{},400);
  await request(models+"?provider=Codex&select=text-test",{});
  assert.equal((await request(models)).preferred,"text-test");
  await request(run,{...command,model:"text-test",effort:undefined},400);
  await request(run,{...command,effort:"unsupported"},400);
  await request(models+"?provider=Codex&select="+command.model+"&effort=bogus",{},400);
  await request(models+"?provider=Codex&select="+command.model+"&effort=max",{});
  assert.equal((await request(models)).choice.effort,"max");
  await request(models+"?provider=Editor&select=Terminal",{},400);
  await request(models+"?provider=Editor&select=Cursor",{},400);
  assert.deepEqual((await request(models)).choice,{provider:"Codex",id:command.model,effort:"max"});
  for(const patch of [{share:false},{mode:"form"},{agent:"Gemini"},{token:"old"}])
    await request(run,{...command,...patch},403);
  await request(run,{...command,model:"--bad-option"},400);
  await request(run,{...command,revision:"old"},409);
  assert.equal(fs.existsSync(receipt),false);
});
test("Start forwards the selected model, idea and photos through the existing agent and handles a provider failure",async t=>{
  const {request,run,command,receipt}=await local(t);
  const start=await request(run,command,202);
  assert.equal(start.run.mode,"agent");
  assert.equal(start.run.modelId,command.model);
  assert.equal(start.run.effort,"high");
  assert.equal(start.run.provider,"Codex");
  for(let n=0;n<100;n++){
    const {run:current}=await request(run);
    if(current.state==="failed"){
      assert.doesNotMatch(current.message,/private-stderr/);
      const {args,input}=JSON.parse(fs.readFileSync(receipt));
      assert.equal(args[args.indexOf("--model")+1],command.model);
      assert.equal(args[args.indexOf("--config")+1],'model_reasoning_effort="high"');
      assert.match(args[args.indexOf("--image")+1],/^refs\/ref_hero\.jpg$/);
      assert.match(input,/A pair of earbuds/);
      assert.equal((await request(models)).preferred,command.model);
      return;
    }
    await new Promise(r=>setTimeout(r,50));
  }
  assert.fail("The provider did not receive the brief");
});

test("The same picker and model selection work in a local browser without a native cookie",async t=>{
  const {request,run,command,receipt}=await local(t,false);
  const apps="/api/desktop/apps",open="/api/desktop/editor";
  const info=await request(apps);
  assert.deepEqual(info.providers,["Codex",...(agyInstallVersion?["Antigravity"]:[]),...(claudeInstallVersion?["Claude Code"]:[]),...(grokInstallVersion?["Grok Build"]:[]),"Gemini"]);
  assert.ok(info.apps.every(a=>a.name&&!a.file&&!a.path&&!("editor" in a)&&!/IDE|Code Editor|Visual Studio|Cursor|Grok Bot/.test(a.name)));
  const result=await request(models);
  assert.deepEqual(result.models.map(m=>m.id),[command.model,"text-test"]);
  for(const headers of [{"X-Forwarded-Host":"example.ts.net"},{"X-Forwarded-For":"10.0.0.2"},
    {"X-Real-IP":"127.0.0.1"},{Forwarded:"for=localhost"},{Origin:"https://invalid.example"},{"X-BlueDraft-Build":""}]){
    await request(models,null,403,headers);
    await request(apps,null,403,headers);
    await request(models+"?provider=Codex&select=text-test",{},403,headers);
    await request(open,{id:"anything",editor:"Cursor"},403,headers);
    await request(run,command,403,headers);
  }
  await request(open,{id:"unknown",editor:"Terminal",folder:"/"},410);
  await request(models+"?provider=Codex&select="+command.model+"&effort=high",{});
  assert.deepEqual((await request(apps)).choice,{provider:"Codex",id:command.model,effort:"high"});
  const started=await request(run,command,202);
  assert.equal(started.run.modelId,command.model);
  for(let n=0;n<120;n++){
    if((await request(run)).run?.state==="failed"){
      const {args}=JSON.parse(fs.readFileSync(receipt));
      assert.equal(args[args.indexOf("--model")+1],command.model);
      assert.equal(args[args.indexOf("--config")+1],'model_reasoning_effort="high"');
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.fail("The local recorder did not receive the selected model");
});

for(const native of [true,false])test("Antigravity install and ACP handoff from "+(native?"Mac":"browser"),{skip:!agyInstallVersion},async t=>{
  const {file,log}=fixture(temp(t),"wait");
  let installs=0;
  const {request,run,command}=await local(t,native,{
    desktopTools:()=>installs?{Antigravity:file}:{},
    installAntigravity:async()=>{installs++}
  });
  const install="/api/desktop/install-antigravity",menu=models+"?provider=Antigravity";
  assert.equal((await request(menu)).installVersion,agyInstallVersion);
  await request(install,null,403);
  await request(install,{file:"bad"},400);
  await request(install+"?url=bad","",400);
  for(const headers of [{Origin:""},{Origin:"https://example.invalid"},{"X-Forwarded-Host":"example.ts.net"},{"X-BlueDraft-Build":""},...(native?[{Cookie:""}]:[])])
    await request(install,"",403,headers);
  assert.equal(installs,0);
  await request(install,"");
  await request(install,"");
  assert.equal(installs,1);
  const listing=await request(menu);
  assert.equal(listing.state,"ready");
  await request(menu+"&select=new-model&effort=medium",{});
  assert.equal((await request("/api/desktop/apps")).choice.effort,"medium");
  const start={...command,agent:"Antigravity",model:"new-model",effort:"medium"};
  await request(run,{...start,share:false},403);
  await request(run,{...start,effort:"unsupported"},400);
  const {run:job}=await request(run,start,202);
  assert.deepEqual([job.provider,job.modelId,job.effort],["Antigravity","new-model","medium"]);
  for(let i=0;i<150&&!log().some(m=>m.method==="session/prompt");i++)await new Promise(r=>setTimeout(r,25));
  const prompt=log().find(m=>m.method==="session/prompt");
  assert.ok(prompt);
  assert.equal(prompt.media[0][0],"image/jpeg");
  assert.match(prompt.brief,/A pair of earbuds/);
  await request(run,{token:command.token,action:"cancel",runId:job.runId},202);
  for(let i=0;i<150;i++){
    if((await request(run)).run.state==="cancelled")break;
    await new Promise(r=>setTimeout(r,25));
  }
  assert.equal((await request(run)).run.state,"cancelled");
  assert.ok(log().some(m=>m.method==="session/cancel"));
});

for(const native of [true,false])test("Claude Code setup, sign-in and approved build from "+(native?"Mac":"browser"),{skip:!claudeInstallVersion},async t=>{
  const {file,log,configure}=claudeFixture(temp(t),{signedIn:false,delay:170});
  let installs=0;
  const {request,run,command}=await local(t,native,{
    desktopTools:()=>installs?{"Claude Code":file}:{},
    installClaudeCode:async()=>{installs++}
  });
  const install="/api/desktop/install-claude",menu=models+"?provider=Claude%20Code";
  const update="/api/desktop/update-claude";
  await request(update,null,403);
  await request(update,"",403,{Origin:"https://example.invalid"});
  await request(update+"?target=latest","",400);
  await request(update,"",409);
  assert.equal((await request(menu)).installVersion,claudeInstallVersion);
  await request(install,null,403);
  await request(install,{file:"unexpected"},400);
  await request(install+"?target=ignored","",400);
  for(const headers of [{Origin:""},{Origin:"https://example.invalid"},{"X-Forwarded-Host":"invalid.test"},{"X-Forwarded-For":"203.0.113.1"},{"X-BlueDraft-Build":""},...(native?[{Cookie:""}]:[])])
    await request(install,"",403,headers);
  assert.equal(installs,0);
  await Promise.all([request(install,""),request(install,"")]);
  assert.equal(installs,1);
  await request(update,"",409);
  assert.equal((await request(menu)).state,"signedOut");
  await request(menu,{},403,{Origin:"https://example.invalid"});
  await request(menu,{},202);
  assert.equal((await request(menu)).signingIn,"Claude Code");
  let listing;
  for(let i=0;i<100;i++){
    listing=await request(menu);
    if(listing.state==="ready")break;
    await new Promise(r=>setTimeout(r,20));
  }
  assert.equal(listing.state,"ready");
  assert.equal(listing.cached,false);
  assert.equal(log().filter(m=>m.args[1]==="login").length,1);
  assert.ok(!JSON.stringify(listing).includes("should-stay-private"));
  const selection=menu+"&select=claude-sonnet-5-5";
  await request(selection+"&effort=xhigh",{},400);
  await request(selection+"&effort=max",{});
  assert.deepEqual((await request("/api/desktop/apps")).choice,{provider:"Claude Code",id:"claude-sonnet-5-5",effort:"max"});
  const start={...command,agent:"Claude Code",model:"claude-sonnet-5-5",effort:"max"};
  await request(run,{...start,share:false},403);
  await request(run,{...start,effort:"xhigh"},400);
  assert.ok(!log().some(m=>m.input?.type==="user"));
  configure([{value:"sonnet",resolvedModel:"claude-sonnet-5-5",supportedEffortLevels:["high","max"]}],"wait");
  const {run:job}=await request(run,start,202);
  assert.deepEqual([job.provider,job.modelId,job.effort],["Claude Code",start.model,"max"]);
  for(let i=0;i<150&&!log().some(m=>m.input?.type==="user");i++)await new Promise(r=>setTimeout(r,20));
  const {args,input}=log().find(m=>m.input?.type==="user");
  assert.equal(args[args.indexOf("--model")+1],start.model);
  assert.equal(args[args.indexOf("--effort")+1],"max");
  assert.equal(args[args.indexOf("--tools")+1],"");
  assert.ok(args.includes("--safe-mode"));
  assert.match(input.message.content[0].text,/A pair of earbuds/);
  assert.equal(input.message.content.find(block=>block.type==="image").source.media_type,"image/jpeg");
  await request(run,{token:command.token,action:"cancel",runId:job.runId},202);
  for(let i=0;i<100&&(await request(run)).run.state!=="cancelled";i++)await new Promise(r=>setTimeout(r,20));
  assert.equal((await request(run)).run.state,"cancelled");
});

for(const native of [true,false])test("Grok Build installs once, uses browser sign-in and confirms an image turn from "+(native?"Mac":"web"),
  {skip:!grokInstallVersion},async t=>{
  let installed=false,count=0;
  const {file,log}=grokFixture(temp(t),"wait");
  const {request,run,command}=await local(t,native,{
    desktopTools:()=>({"Cursor Agent":"previous",...(installed?{"Grok Build":file}:{})}),
    installGrokBuild:async()=>{count++;await new Promise(r=>setTimeout(r,30));installed=true}
  });
  const install="/api/desktop/install-grok",menu=models+"?provider=Grok%20Build";
  const before=await request(menu);
  assert.equal(before.installVersion,grokInstallVersion);
  assert.deepEqual(before.legacy,["Cursor Agent"]);
  assert.ok(!before.providers.includes("Cursor Agent"));
  await request(install,null,403);
  await request(install+"?url=no","",400);
  await request(install,{file:"no"},400);
  for(const headers of [{Origin:""},{Origin:"https://example.invalid"},{"X-Forwarded-For":"10.0.1.2"},
      {"X-BlueDraft-Build":""},...(native?[{Cookie:""}]:[])])await request(install,"",403,headers);
  assert.equal(count,0);
  await Promise.all([request(install,""),request(install,"")]);
  assert.equal(count,1);
  const info=await request(menu);
  assert.equal(info.state,"signedOut");
  assert.ok(!JSON.stringify(info).includes("secret"));
  await request(menu,{},403,{Origin:"https://example.invalid"});
  await request(menu,{},202);
  let list;
  for(let i=0;i<100;i++){
    list=await request(menu);
    if(list.state==="ready")break;
    await new Promise(r=>setTimeout(r,20));
  }
  assert.equal(list.state,"ready");
  assert.ok(log().some(m=>m.args?.join(" ")==="login --oauth"));
  const select=menu+"&select=grok-4.5";
  await request(select+"&effort=xhigh",{},400);
  await request(select+"&effort=medium",{});
  const desktop=await request("/api/desktop/apps");
  const {provider:agent,id:model,effort}=desktop.choice;
  assert.deepEqual([agent,model,effort],["Grok Build","grok-4.5","medium"]);
  const start={...command,agent,model,effort};
  await request(run,{...start,share:false},403);
  await request(run,{...start,model:"fixed",effort:undefined},400);
  assert.ok(!log().some(r=>r.method==="session/prompt"));
  const {run:job}=await request(run,start,202);
  assert.deepEqual([job.provider,job.modelId,job.effort],[agent,model,effort]);
  assert.ok(job.modelName);
  assert.equal((await request(run)).run.modelName,job.modelName);
  for(let i=0;i<150&&!log().some(r=>r.method==="session/prompt");i++)await new Promise(r=>setTimeout(r,20));
  const sent=log().find(r=>r.method==="session/prompt");
  assert.deepEqual([sent.model,sent.effort],[model,effort]);
  assert.deepEqual(sent.blocks,["text","text","image"]);
  assert.match(sent.brief,/A pair of earbuds/);
  assert.doesNotMatch(sent.brief,/Run bluedraft schema/);
  await request(run,{token:command.token,action:"cancel",runId:job.runId},202);
  for(let i=0;i<100&&(await request(run)).run.state!=="cancelled";i++)await new Promise(r=>setTimeout(r,20));
  assert.equal((await request(run)).run.state,"cancelled");
  assert.ok(log().some(r=>r.method==="session/cancel"));
});
