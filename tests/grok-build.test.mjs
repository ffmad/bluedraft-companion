import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {findDesktopTools} from "../server/desktop-catalog.mjs";
import {desktopModels} from "../server/desktop-models.mjs";
import {grokInstallVersion,grokLauncher,installGrok} from "../server/grok-install.mjs";
import {grokBuild,grokEnv} from "../server/grok-build.mjs";
import {grokFixture} from "./grok-fixture.mjs";

function temp(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-grok-test-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}
test("The unified agent-host aliases produce just one Grok Build entry",t=>{
  const home=temp(t),bin=path.join(home,".grok/bin"),userBin=path.join(home,".local/bin");
  fs.mkdirSync(bin,{recursive:true});
  fs.mkdirSync(userBin,{recursive:true});
  fs.writeFileSync(path.join(bin,"agent-host-2.0.21-macos-aarch64"),"",{mode:0o700});
  fs.symlinkSync("agent-host-2.0.21-macos-aarch64",path.join(bin,"agent-host"));
  fs.symlinkSync("agent-host",path.join(bin,"grok"));
  fs.symlinkSync(path.join(bin,"agent-host"),path.join(userBin,"cursor-agent"));
  const found=findDesktopTools(home);
  assert.equal(found[grokBuild],path.join(bin,"grok"));
  assert.equal(found["Cursor Agent"],undefined);
  assert.equal(found.Grok,undefined);
  assert.equal(grokEnv().XAI_API_KEY,undefined);
});
test("The private Grok installation leaves earlier connections in place and rejects invalid or conflicting files",
  {skip:!grokInstallVersion},async t=>{
  const home=temp(t),target=grokLauncher(home);
  const legacy=path.join(home,".grok/bin/grok");
  fs.mkdirSync(path.dirname(legacy),{recursive:true});
  fs.writeFileSync(legacy,"legacy",{mode:0o700});
  await assert.rejects(installGrok(home,async(file,url)=>{
    assert.match(url,/^https:\/\/storage\.googleapis\.com\/grok-build-public-artifacts\/cli\/unified\/agent-host-/);
    fs.writeFileSync(file,"invalid");
  }),/Checksum mismatch/);
  assert.equal(fs.existsSync(target),false);
  fs.writeFileSync(target,"existing",{mode:0o700});
  await assert.rejects(installGrok(home),{code:"EEXIST"});
  assert.equal(fs.readFileSync(target,"utf8"),"existing");
  assert.equal(fs.readFileSync(legacy,"utf8"),"legacy");
  const tools=findDesktopTools(home);
  assert.equal(tools[grokBuild],target);
  assert.equal(tools.Grok,legacy);
  const {providers}=desktopModels({store:home,findTools:()=>tools}).options();
  assert.deepEqual(providers.filter(name=>/Grok|Cursor/.test(name)),[grokBuild]);
});
for(const scenario of ["ok","stale","permission"])test("Grok Build uses the advertised model, image and effort contract · "+scenario,async t=>{
  const root=temp(t),{file,log}=grokFixture(root,scenario);
  const opts={store:root,findTools:()=>({[grokBuild]:file})};
  const picker=desktopModels(opts);
  const info=await picker.info(grokBuild);
  assert.equal(info.state,"ready");
  assert.deepEqual(info.models.map(m=>m.efforts.map(e=>e.id)),[["low","high","xhigh"],["medium","high"],[]]);
  assert.equal(info.models.at(-1).images,false);
  assert.ok(!log().some(r=>r.method==="session/prompt"));
  assert.throws(()=>picker.choose(grokBuild,"grok-4.5","xhigh"),/effort/);
  picker.choose(grokBuild,"grok-4.5","medium");
  assert.deepEqual(desktopModels(opts).options().choice,{provider:grokBuild,id:"grok-4.5",effort:"medium"});
  const m=await picker.prepare("grok-4.5",grokBuild,"medium");
  const send=()=>m.send("chosen brief",[],root,new AbortController().signal);
  if(scenario==="ok"){
    assert.equal(JSON.parse(await send()).files[0].path,"root.sculta");
    const msg=log().find(r=>r.method==="session/prompt");
    assert.deepEqual([msg.model,msg.effort],["grok-4.5","medium"]);
  }else{
    await assert.rejects(send(),/Grok Build/);
    if(scenario==="permission")assert.ok(log().some(msg=>msg.denied==="cancelled"));
    else assert.ok(!log().some(msg=>msg.method==="session/prompt"));
  }
  assert.ok(log().filter(r=>r.method==="session/new").every(r=>r.empty));
  const {args}=log()[0];
  assert.deepEqual(args.slice(-3),["agent","--no-leader","stdio"]);
  assert.equal(args[args.indexOf("--tools")+1],"");
  assert.equal(args[args.indexOf("--sandbox")+1],"enabled");
  assert.ok(args.includes("--no-subagents")&&args.includes("--no-memory"));
});
