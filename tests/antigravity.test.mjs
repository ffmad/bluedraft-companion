import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
import {desktopModels} from "../server/desktop-models.mjs";
import {antigravityCatalog,antigravitySender,antigravity} from "../server/antigravity.mjs";
import {agyInstallVersion,installAgy} from "../server/antigravity-install.mjs";
import {findDesktopTools,readCatalog} from "../server/desktop-catalog.mjs";
import {fixture} from "./acp-fixture.mjs";

function temp(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),"acp-test-"));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}

test("ACP gets per-model choices, keeps fixed models fixed and validates the saved selection",async t=>{
  const store=temp(t),{file,log}=fixture(store);
  const clients=desktopModels({store,findTools:()=>({Antigravity:file})});
  const {models}=await clients.info(antigravity);
  assert.deepEqual(models.map(m=>[m.id,m.efforts.map(e=>e.id),m.defaultEffort]),
    [["new-model",["medium","high"],"high"],["fixed",[],undefined]]);
  assert.ok(models.every(m=>m.images));
  assert.equal(log().some(r=>r.method==="session/prompt"),false);
  assert.throws(()=>clients.choose(antigravity,"fixed","high"));
  assert.throws(()=>clients.choose(antigravity,"new-model","max"));
  clients.choose(antigravity,"new-model","medium");
  assert.deepEqual(clients.options().choice,{id:"new-model",effort:"medium",provider:antigravity});
  const model=await clients.prepare("new-model",antigravity,"medium");
  fs.mkdirSync(path.join(store,"refs"));
  fs.writeFileSync(path.join(store,"refs/photo.png"),"png");
  const steps=[];
  const raw=await model.send("test input",["refs/photo.png"],store,new AbortController().signal,s=>steps.push(s));
  assert.deepEqual(JSON.parse(raw),{files:[{path:"root.sculta",text:"unit test"}]});
  const messages=log();
  assert.equal(steps.length,2);
  assert.ok(messages.filter(m=>m.method==="session/new").every(m=>m.empty));
  assert.ok(messages.filter(m=>m.method==="initialize").every(m=>m.flags.includes("--sandbox")&&!m.hasKey));
  assert.deepEqual(messages.find(m=>m.method==="session/prompt"),{method:"session/prompt",model:"new-model",
    mode:"default",effort:"medium",blocks:["text","text","image"],media:[["image/png",4]],brief:"test input"});
});
test("ACP rejects unavailable choices, unexpected permissions, partial turns and writes no prompt for invalid inputs",async t=>{
  for(const scenario of ["text","permission","partial","stale","path","unknown"]){
    const root=temp(t),{file,log}=fixture(root,scenario);
    const send=antigravitySender(file,scenario==="unknown"?"bad-id":"new-model","medium");
    const refs=scenario==="text"?["refs/test.png"]:scenario==="path"?["../test.jpg"]:[];
    await assert.rejects(send("test",refs,root,new AbortController().signal));
    assert.equal(log().some(m=>m.method==="session/prompt"),["permission","partial"].includes(scenario),scenario);
    if(scenario==="permission")assert.ok(log().some(m=>m.denied==="cancelled"));
  }
});
test("ACP auth failure stays private, cancellation reaches the active session",async t=>{
  const auth=fixture(temp(t),"auth");
  assert.deepEqual(await readCatalog(antigravity,{file:auth.file}),{models:[],state:"signedOut"});
  const dir=temp(t),{file,log}=fixture(dir,"wait"),controller=new AbortController();
  const send=antigravitySender(file,"new-model","medium");
  const pending=assert.rejects(send("test",[],dir,controller.signal),{name:"AbortError"});
  for(let i=0;i<150&&!log().some(m=>m.method==="session/prompt");i++)await sleep(20);
  controller.abort();
  await pending;
  assert.ok(log().some(m=>m.method==="session/cancel"));
  await assert.rejects(antigravityCatalog(path.join(dir,"absent")));
});
test("One-click installation is exclusive, repeatable and cleans up after a failed download",{skip:!agyInstallVersion},async t=>{
  const home=temp(t);
  const bin=path.join(home,".local/bin");
  await assert.rejects(installAgy(home,async()=>{throw Error("download")}));
  assert.deepEqual(fs.readdirSync(bin),[]);
  let count=0;
  const cfg=desktopModels({store:home,home,findTools:()=>findDesktopTools(home),
    installClient:dir=>installAgy(dir,async f=>{count++;fs.writeFileSync(f,"first",{mode:0o755})})});
  await Promise.all([cfg.install(),cfg.install()]);
  await cfg.install();
  assert.equal(count,1);
  await assert.rejects(installAgy(home,async file=>fs.writeFileSync(file,"other")),{code:"EEXIST"});
  assert.equal(fs.readFileSync(path.join(bin,"agy"),"utf8"),"first");
  assert.deepEqual(fs.readdirSync(bin),["agy"]);
});
