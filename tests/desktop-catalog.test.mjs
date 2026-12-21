import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import {claudeFixture} from "./claude-fixture.mjs";
import {desktopModels} from "../server/desktop-models.mjs";
import {readCatalog,findDesktopTools,codexCatalog} from "../server/desktop-catalog.mjs";

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"companion-models-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test("Codex shows listed models, scopes config defaults and filters duplicate or unsafe IDs",t=>{
  const home=temp(t);
  fs.writeFileSync(path.join(home,"config.toml"),'model = "abc-2"\nmodel_reasoning_effort = "max"\n[profiles.dev]\nmodel = "abc-1"');
  const models=[{slug:"abc-1",visibility:"list",input_modalities:["text"],supported_reasoning_levels:[{effort:"low"}],default_reasoning_level:"low"},
    {slug:"abc-2",visibility:"list",input_modalities:["text","image"],supported_reasoning_levels:[{effort:"medium"},{effort:"--flag"},{effort:"max"}],default_reasoning_level:"medium"},
    {slug:"private",visibility:"hide"}];
  const entries=codexCatalog(JSON.stringify({models}),home);
  assert.deepEqual(entries.map(m=>m.defaultEffort),["low","max"]);
  assert.deepEqual(entries[1].efforts.map(e=>e.id),["medium","max"]);
  assert.deepEqual(entries.map(m=>[m.id,m.default,m.images]),[["abc-1",false,false],["abc-2",true,true]]);
});
test("The picker remembers the exact provider, rechecks IDs, and never substitutes a newly available model",async t=>{
  let id="test-1",calls=0;
  const config={store:temp(t),codex:"codex",findTools:()=>({"Cursor Agent":"cursor"}),run:async (file,operation)=>{
    calls++;
    if(file==="cursor")return operation==="status"?"Logged in as me@fake.invalid":"Available models\n"+id+" - Other provider (default)\n--flag - Drop\n";
    if(operation==="login")return "";
    return JSON.stringify({models:[{slug:id,visibility:"list"},{slug:id,visibility:"list"},{slug:"--unsafe",visibility:"list"}]});
  }};
  const c=desktopModels(config);
  assert.equal((await c.info()).models.length,1);
  assert.equal(calls,2);
  assert.throws(()=>c.choose("Codex","--unsafe"));
  const cursor=await c.info("Cursor Agent");
  assert.equal(cursor.models.length,1);
  assert.equal(cursor.models[0].images,false);
  assert.ok(!JSON.stringify(cursor).includes("me@"));
  c.choose("Cursor Agent",id);
  id="new";
  const next=desktopModels(config);
  const info=await next.info();
  assert.equal(info.provider,"Cursor Agent");
  assert.equal(info.choice.id,"test-1");
  await assert.rejects(next.prepare("test-1","Cursor Agent"),/currently offered/);
  await assert.rejects(next.prepare("new","Terminal"),/provider/);
  const choice=await next.prepare("new","Cursor Agent");
  await assert.rejects(choice.send("text",["a.jpg"],config.store,new AbortController().signal),/photos/);
});
test("Disconnected tools and malformed listings advertise zero models",async()=>{
  for(const [p,raw] of [["Claude Code",'{"loggedIn":false}'],["Cursor Agent","Not authenticated"],["Grok","You are not authenticated.\n* grok-future (default)"],["Codex",null]]){
    const result=await readCatalog(p,{file:"fake",run:async()=>raw});
    assert.equal(result.state,"signedOut");
    assert.deepEqual(result.models,[]);
  }
  assert.equal((await readCatalog("Codex",{file:"fake",run:async()=>"unparseable"})).state,"unavailable");
});
test("Model search only uses the host client catalog and hands the chosen ID to its local executable",async t=>{
  const home=temp(t),bin=path.join(home,".local/bin"),folder=path.join(home,".claude/cache/model-catalog");
  fs.mkdirSync(bin,{recursive:true});
  fs.mkdirSync(folder,{recursive:true});
  // An outdated cache must never supply choices or effort levels.
  fs.writeFileSync(path.join(folder,"models.json"),JSON.stringify({catalog:{config:{models:[
    {id:"obsolete",name:"Obsolete",section:"main"}
  ]}}}));
  const cli=claudeFixture(bin,{models:[
    {value:"alpha",displayName:"Alpha",supportsImages:true,supportedEffortLevels:["high","max"]},
    {value:"beta",displayName:"Beta",supportsImages:false}
  ]});
  const exe="#!/usr/bin/env node\nlet input='';process.stdin.on('data',s=>input+=s).on('end',()=>console.log(JSON.stringify({args:process.argv.slice(2),input})))";
  fs.writeFileSync(path.join(bin,"cursor-agent"),exe,{mode:0o700});
  const grok=path.join(home,".grok/bin/grok");
  fs.mkdirSync(path.dirname(grok),{recursive:true});
  fs.writeFileSync(grok,exe,{mode:0o700});
  const c=desktopModels({store:home,findTools:()=>findDesktopTools(home),home,run:async (_file,op)=>({
    auth:'{"loggedIn":true}',status:"Logged in",models:"Available models\n* grok-new (default)\n- grok-older\ncursor-one - Cursor One"
  })[op]});
  const info=await c.info("Claude Code");
  assert.deepEqual(info.models.map(m=>m.id),["alpha","beta"]);
  fs.mkdirSync(path.join(home,"refs"));
  fs.writeFileSync(path.join(home,"refs/test.jpg"),"sample");
  for(const [provider,id] of [["Grok","grok-older"],["Claude Code","alpha"],["Cursor Agent","cursor-one"]]){
    const model=await c.prepare(id,provider,provider==="Claude Code"?"max":undefined);
    const result=JSON.parse(await model.send("prompt data",model.images?["refs/test.jpg"]:[],home,new AbortController().signal));
    const mock=provider==="Claude Code"?cli.log().at(-1):result;
    if(provider==="Claude Code"){
      assert.equal(result.files[0].path,"root.bp.toml");
      assert.equal(mock.args[mock.args.indexOf("--output-format")+1],"stream-json");
      assert.ok(mock.args.includes("--verbose"));
      mock.input=JSON.stringify(mock.input);
    }
    assert.equal(mock.args[mock.args.indexOf("--model")+1],id);
    assert.ok(!mock.args.join("").includes("prompt data"));
    assert.ok(mock.input.includes("prompt data"));
    if(provider==="Claude Code"){
      assert.equal(mock.args[mock.args.indexOf("--effort")+1],"max");
      assert.ok(mock.input.includes(Buffer.from("sample").toString("base64")));
    }
  }
});
test("Gemini only requests metadata with the connected key and follows pages",async()=>{
  let count=0;
  const info=await readCatalog("Gemini",{key:"never-leak",request:async(url,opts)=>{
    assert.equal(url.pathname,"/v1beta/models");
    assert.equal(opts.body,undefined);
    assert.equal(opts.headers["x-goog-api-key"],"never-leak");
    count++;
    return Response.json({models:[
      {name:"models/gemini-image-test",supportedGenerationMethods:["generateContent"]},
      {name:"models/gemini-text-only",supportedGenerationMethods:["embedContent"]},
      {name:"models/gemini-listed-"+count,supportedGenerationMethods:["generateContent"]}
    ],nextPageToken:count===1?"next":""});
  }});
  assert.equal(count,2);
  assert.deepEqual(info.models.map(m=>m.id),["gemini-listed-1","gemini-listed-2"]);
  assert.ok(!JSON.stringify(info).includes("never-leak"));
});

test("Old editor preferences are ignored and cannot be selected",t=>{
  const store=temp(t);
  fs.writeFileSync(path.join(store,"generation-model.json"),JSON.stringify({provider:"Editor",model:"Cursor"}));
  const picker=desktopModels({store,codex:"codex"});
  assert.equal(picker.options().choice,null);
  assert.throws(()=>picker.choose("Editor","Cursor"),/available model/);
});

test("Cursor variant groups preserve the actual ID, speed mode and saved effort",async t=>{
  const {groupModels,selectedEffort}=await import("../src/utils/modelOptions.ts");
  const raw=["alpha-low - Alpha Low","alpha-medium - Alpha","alpha-high - Alpha High","alpha-max - Alpha Max",
    "alpha-low-fast - Alpha Low Fast","alpha-high-fast - Alpha High Fast","beta - Beta","beta-high - Beta High"].join("\n");
  const config={store:temp(t),codex:"",findTools:()=>({"Cursor Agent":"cursor"}),
    run:async (_file,op)=>op==="status"?"Logged in":raw};
  const catalog=desktopModels(config);
  const {models}=await catalog.info("Cursor Agent");
  const group=groupModels(models,null);
  assert.equal(group.length,3);
  assert.equal(group[0].id,"alpha-medium");
  assert.equal(group[1].name,"Alpha Fast");
  assert.deepEqual(group[1].efforts.map(o=>o.modelId),["alpha-low-fast","alpha-high-fast"]);
  assert.equal(group[2].efforts[0].id,"");
  assert.throws(()=>catalog.choose("Cursor Agent","alpha-high-fast","max"),/effort/);
  catalog.choose("Cursor Agent","alpha-high-fast","high");
  const {choice}=await desktopModels(config).info();
  assert.equal(choice.id,"alpha-high-fast");
  assert.equal(selectedEffort(groupModels(models,choice)[1],choice),"high");
  await assert.rejects(catalog.prepare("alpha-high","Cursor Agent","low"),/effort/);
});
test("The model list is rechecked if the same Codex ID loses access to an effort",async t=>{
  let levels=["high","max"];
  const c=desktopModels({store:temp(t),codex:"codex",run:async (_file,op)=>op==="login"?"":
    JSON.stringify({models:[{slug:"local",visibility:"list",supported_reasoning_levels:levels.map(effort=>({effort}))}]})});
  await c.info("Codex");
  c.choose("Codex","local","max");
  levels=["high"];
  await assert.rejects(c.prepare("local","Codex","max"),/effort/);
  assert.equal((await c.prepare("local","Codex","high")).effort,"high");
});
