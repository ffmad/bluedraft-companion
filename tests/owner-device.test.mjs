import {test} from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {ownerDevice,ownerEndpoint,ownerAction} from "../server/owner-device.mjs";

test("Serve access requires the local proxy, the enabled HTTPS host and its exact owner",t=>{
  const store=fs.mkdtempSync(path.join(os.tmpdir(),"bd-owner-"));
  t.after(()=>fs.rmSync(store,{recursive:true,force:true}));
  const host="device.tailnet.ts.net:4444";
  const headers={host,origin:"https://"+host,"x-bluedraft-build":"1","sec-fetch-site":"same-origin",
    "tailscale-user-login":"tester@owner.example","x-forwarded-for":"100.77.22.4","x-forwarded-proto":"https"};
  const check=(more={},ip="127.0.0.1")=>ownerDevice({headers:{...headers,...more},socket:{remoteAddress:ip},method:"POST"},store);
  assert.equal(check(),false);
  const file=path.join(store,"owner-device.json");
  fs.writeFileSync(file,JSON.stringify({version:1,host,owner:createHash("sha256").update(headers["tailscale-user-login"]).digest("hex")}),{mode:0o600});
  assert.equal(check(),true);
  assert.equal(check({},"100.88.1.1"),false);
  for(const delta of [{"tailscale-user-login":"other@example.org"},{"tailscale-user-login":undefined},{"sec-fetch-site":"same-site"},{origin:"http://"+host},{origin:undefined},{"x-forwarded-proto":"http"},{"x-forwarded-for":""},{"x-forwarded-host":"attacker.ts.net"},{"x-bluedraft-build":undefined},{host:"127.0.0.1:4177"}])
    assert.equal(check(delta),false);
  fs.chmodSync(file,0o644);assert.equal(check(),false);
});
test("An owner device may pick a connected model but has no installer, login, editor or generic runner access",()=>{
  const path="/api/desktop/",params=new URLSearchParams("select=abc");
  assert(ownerEndpoint(path+"models","GET",params));
  assert(ownerEndpoint(path+"models","POST",params));
  assert(!ownerEndpoint(path+"models","POST",new URLSearchParams()));
  for(const suffix of ["install-antigravity","install-claude","editor","update-claude"])assert(!ownerEndpoint(path+suffix,"POST",params));
  const data={action:"start",mode:"agent",share:true,consent:true,model:"m",agent:"Codex",workflow:"studio"};
  assert(ownerAction(data));
  for(const patch of [{mode:"source"},{model:""},{workflow:undefined},{share:false},{consent:false}])assert(!ownerAction({...data,...patch}));
});

test("A paired phone can select effort, start a studio run and cancel, other devices cannot",async t=>{
  const {request}=await import("node:http");
  const {createStudioServer}=await import("../server/studio-server.mjs");
  const {claudeFixture}=await import("./claude-fixture.mjs");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-owner-flow-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const projectsDir=path.join(root,"projects"),liveDir=path.join(root,"live");
  fs.mkdirSync(liveDir);fs.mkdirSync(projectsDir);
  const host="test.tailnet.ts.net:4187",owner="owner@example.invalid";
  const provider="Claude Code",model="claude-sonnet-5-5",effort="high";
  fs.writeFileSync(path.join(projectsDir,"owner-device.json"),JSON.stringify({
    host,version:1,owner:createHash("sha256").update(owner).digest("hex")
  }),{mode:0o600});
  const {file,configure}=claudeFixture(root);
  configure([{value:"test",resolvedModel:model,supportsEffort:true,supportedEffortLevels:[effort]}],"wait");
  const {server}=createStudioServer({liveDir,projectsDir,roots:[{dir:liveDir,workspace:"live"}],
    brainDir:path.join(root,"brain"),scenesDir:path.join(root,"scenes"),buildAgent:"",
    desktopTools:()=>({[provider]:file}),includeRegisteredWorkspaces:false,seedBrain:false,watch:false});
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections()}));
  async function api(path,data,status=200,login=owner){
    const result=await new Promise((resolve,reject)=>{
      const req=request({hostname:"127.0.0.1",port:server.address().port,path,method:data?"POST":"GET",
        headers:{host,origin:"https://"+host,"x-forwarded-for":"100.80.9.10","x-forwarded-proto":"https",
          "tailscale-user-login":login,"sec-fetch-site":"same-origin","x-bluedraft-build":"1","content-type":"application/json"}},res=>{
        let text="";res.on("data",s=>text+=s);res.on("end",()=>resolve([res.statusCode,text]));
      });
      req.on("error",reject);req.end(data?JSON.stringify(data):undefined);
    });
    assert.equal(result[0],status,path+" "+result[1].slice(0,200));
    return JSON.parse(result[1]);
  }
  const list="/api/desktop/models?provider=Claude%20Code";
  await api(list,null,403,"other@example.invalid");
  await api(list,{},403);
  const catalog=await api(list);
  assert.equal(catalog.models[0]?.id,model);
  await api(list+"&select="+model+"&effort=high",{});
  const id=(await api("/api/projects/create",{name:"Test study",workspace:"live",description:"A clay vase"})).project.id;
  const pathRun="/api/projects/"+id+"/run",info=await api(pathRun);
  assert.equal(info.local,true);
  const command={action:"start",agent:provider,model,effort,workflow:"studio",mode:"agent",share:true,consent:true,revision:info.revision,token:info.token};
  await api(pathRun,command,403,"other@example.invalid");
  await api(pathRun,{...command,consent:false},403);
  const {run}=await api(pathRun,command,202);
  try{
    assert.equal(run.modelId,model);assert.equal(run.effort,effort);
  }finally{
    const current=await api(pathRun);
    await api(pathRun,{action:"cancel",runId:run.runId,token:current.token},202);
    for(let i=0;i<80;i++){
      if((await api(pathRun)).run.state==="cancelled")return;
      await new Promise(r=>setTimeout(r,30));
    }
    assert.fail("cancel did not finish");
  }
});
