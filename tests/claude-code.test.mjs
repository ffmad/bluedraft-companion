import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {claudeCode,claudeSender,claudeEnv} from "../server/claude-code.mjs";
import {installClaude,claudeInstallVersion} from "../server/claude-install.mjs";
import {desktopModels} from "../server/desktop-models.mjs";
import {readCatalog} from "../server/desktop-catalog.mjs";
import {claudeFixture} from "./claude-fixture.mjs";

function temp(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-claude-test-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("Claude checks auth, lists via initialization only, validates the specific live ID and never copies account data",async t=>{
  const home=temp(t),{file,configure,log}=claudeFixture(home);
  const config={home,store:home,findTools:()=>({[claudeCode]:file})};
  const host=desktopModels(config);
  const listing=await host.info(claudeCode);
  assert.equal(listing.cached,false);
  assert.deepEqual(listing.models.map(m=>[m.id,m.default,m.efforts.map(e=>e.id)]),[
    ["claude-sonnet-5-5",true,["high","max"]],["claude-fixed",false,[]]
  ]);
  assert.ok(!JSON.stringify(listing).includes("should-stay-private"));
  assert.deepEqual(log()[0].args,["auth","status","--json"]);
  assert.deepEqual(log()[1].input.request,{subtype:"initialize"});
  assert.ok(log()[1].args.includes("--no-session-persistence"));
  assert.throws(()=>host.choose(claudeCode,"claude-fixed","max"),/effort/);
  host.choose(claudeCode,"claude-sonnet-5-5","max");
  assert.deepEqual(desktopModels(config).options().choice,{provider:claudeCode,id:"claude-sonnet-5-5",effort:"max"});
  configure([{value:"alias",resolvedModel:"claude-sonnet-5-5",supportedEffortLevels:["high","high","--bad"]}]);
  await assert.rejects(host.prepare("claude-sonnet-5-5",claudeCode,"max"),/effort/);
  configure([{value:"other",displayName:"New",supportedEffortLevels:["medium"]},{value:"--flag"}]);
  await assert.rejects(host.prepare("claude-sonnet-5-5",claudeCode),/currently offered/);
  const next=await host.info(claudeCode);
  assert.deepEqual(next.models.map(m=>m.id),["other"]);
  assert.equal(next.choice.id,"claude-sonnet-5-5");
  assert.ok(log().every(row=>!row.input||row.input.type==="control_request"));
  assert.ok(!("ANTHROPIC_API_KEY" in claudeEnv()));
  configure([{value:"injected"}],"mismatch");
  assert.equal((await readCatalog(claudeCode,{file})).state,"unavailable");
});

test("Only a complete Claude Code result returns files and cancellation stops the CLI",async t=>{
  const home=temp(t),{file,configure,log}=claudeFixture(home);
  const send=claudeSender(file,"claude-sonnet-5-5","max");
  const controller=new AbortController();
  await assert.rejects(send("never",["../test.png"],home,controller.signal),/reference/);
  assert.equal(log().length,0);
  for(const scenario of ["error","partial","tool","limit"]){
    configure([],scenario);
    await assert.rejects(send("the brief",[],home,controller.signal),/complete design/);
  }
  configure([],"wait");
  const pending=assert.rejects(send("cancel",[],home,controller.signal),{name:"AbortError"});
  for(let i=0;i<100&&log().length<5;i++)await sleep(20);
  controller.abort();
  await pending;
  assert.equal(log().length,5);
});

test("Claude Code never executes an invalid download or overwrites a broken launcher",{skip:!claudeInstallVersion},async t=>{
  const home=temp(t),bin=path.join(home,".local/bin"),dest=path.join(bin,"claude");
  await assert.rejects(installClaude(home,async f=>fs.writeFileSync(f,"wrong bytes")),/Checksum mismatch/);
  assert.deepEqual(fs.readdirSync(bin),[]);
  assert.deepEqual(fs.readdirSync(path.join(home,".local/share/claude/versions")),[]);
  fs.symlinkSync("missing-launcher",dest);
  await assert.rejects(installClaude(home,async()=>assert.fail()),{code:"EEXIST"});
  assert.equal(fs.readlinkSync(dest),"missing-launcher");
});

test("Update only recognizes old native releases and rejects an unsigned client before launch",{skip:!claudeInstallVersion},async t=>{
  const {nativeUpgrade,upgradeClaude}=await import("../server/claude-install.mjs");
  const home=temp(t),versions=path.join(home,".local/share/claude/versions");
  fs.mkdirSync(versions,{recursive:true});
  const bin=path.join(home,".local/bin"),file=path.join(bin,"claude");
  fs.mkdirSync(bin,{recursive:true});
  const old=path.join(versions,"2.1.307");
  fs.writeFileSync(old,"#!/bin/sh\ntouch was-run\n",{mode:0o755});
  fs.symlinkSync(old,file);
  assert.deepEqual(await nativeUpgrade(file,home),{from:"2.1.307",to:claudeInstallVersion});
  await assert.rejects(upgradeClaude(file,home));
  assert.equal(fs.existsSync(path.join(versions,"was-run")),false);
  assert.equal(fs.readlinkSync(file),old);
  for(const target of [path.join(versions,claudeInstallVersion),path.join(versions,"9.99.999"),path.join(home,"2.0.0")]){
    fs.unlinkSync(file);
    fs.writeFileSync(target,"");
    fs.symlinkSync(target,file);
    assert.equal(await nativeUpgrade(file,home),undefined);
  }
});
