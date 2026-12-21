import {test} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import {createStudioServer} from "../server/studio-server.mjs";
import {formStudy} from "../server/build-input.mjs";
import {libraryPage,libraryQuery} from "@bluedraft/brain/library.mjs";
import {createBrainToolHandler} from "@bluedraft/brain/mcp-server.mjs";

test("The public reader is identical and independent, project knowledge requires all active members",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-private-space-"));
  const root=path.join(dir,"workspace");
  for(const name of ["left","right"]){
    fs.mkdirSync(path.join(root,name),{recursive:true});
    const study=formStudy({shape:"block",width:64,height:35,depth:18,color:"#467292"});
    for(const [file,data] of Object.entries(study))fs.writeFileSync(path.join(root,name,file),data);
  }
  const app=createStudioServer({roots:[{dir:root,workspace:"private"}],watch:false,brainDir:dir+"/db",
    includeRegisteredWorkspaces:false,projectsDir:dir+"/versions",liveDir:root,allowAutoUpdate:false});
  t.after(async()=>{
    if(app.server.listening)await new Promise(resolve=>app.server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const assets=app.getProjects().map(p=>({id:p.id,dir:path.relative(dir,p.dir)}));
  assert.equal(assets.length,2);
  const identity={scope:"private",spaceProject:"ws-private",edition:"paper",branch:"local"};
  fs.writeFileSync(dir+"/rule.md","PrivateSemaphore");
  fs.writeFileSync(dir+"/manifest.json",JSON.stringify({...identity,schema:1,assets,
    sources:[{kind:"note",title:"Finish",path:"rule.md",id:"rule"}]}));
  app.brain.projectMemory.bind(dir+"/manifest.json",identity);
  await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+app.server.address().port;
  const args={...identity,assetId:assets[0].id,query:"clearance",discover:true};
  const brief=async (extra,headers={})=>{
    const r=await fetch(base+"/api/brain/brief",{method:"POST",headers:{"content-type":"application/json",...headers},
      body:JSON.stringify({...args,...extra})});
    return r.json();
  };
  assert.equal(await (await fetch(base+"/library.html")).text(),libraryPage());
  assert.deepEqual(await (await fetch(base+"/api/brain/library?q=clearance")).json(),libraryQuery("clearance"));
  const b=await brief({});
  assert.equal(b.projectKnowledge?.records[0].summary,"PrivateSemaphore",JSON.stringify(b).slice(0,300));
  for(const opt of [{edition:"else"},{branch:"v2"},{discover:false},{scope:"absent"},{spaceProject:"else"}])
    assert.ok(!JSON.stringify(await brief(opt)).includes("PrivateSemaphore"));
  assert.ok(!JSON.stringify(await brief({},{"x-forwarded-for":"198.51.100.1"})).includes("PrivateSemaphore"));
  const handler=createBrainToolHandler({brain:app.brain,provider:app,policy:{boundScope:"private",boundSpaceProject:"ws-private"}});
  assert.equal((await handler("brain_brief",args)).projectKnowledge.records[0].summary,"PrivateSemaphore");
  assert.equal((await handler("brain_library",{query:"clearance"})).digest,b.library.digest);
  assert.doesNotMatch(libraryPage(),/PrivateSemaphore/);
  fs.renameSync(path.join(dir,assets[1].dir),path.join(dir,"removed"));
  assert.ok(!JSON.stringify(await brief({})).includes("PrivateSemaphore"));
});
