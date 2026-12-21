import {test} from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import {createStudioServer,writeLiveStageFile} from "../server/studio-server.mjs";
import {solveTemplate} from "../server/creation-evidence.mjs";
import {formStudy} from "../server/build-input.mjs";

test("Only numeric variables are wildcarded in simple Companion source receipts",()=>{
  const a="[vars]\nt=10\nx=4.5\n[[parts]]\nsize=[10,15,10]\n";
  assert.ok(solveTemplate(a));
  assert.equal(solveTemplate(a),solveTemplate(a.replace("t=10","t=-3.2")));
  assert.notEqual(solveTemplate(a),solveTemplate(a.replace(",15,",",16,")));
  assert.notEqual(solveTemplate(a),solveTemplate(a.replace("x=4.5",'x="t*2"')));
  assert.equal(solveTemplate(a+'sub_blueprint="part.bp.toml"'),undefined);
});

test("Companion automatically reads recorded failures, survives reload and gates HTTP access",async t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"bd-history-"));
  const root=path.join(tmp,"private"),dir=path.join(root,"study");
  fs.mkdirSync(dir,{recursive:true});
  const config={roots:[{dir:root,workspace:"private"}],watch:false,brainDir:path.join(tmp,"brain"),
    includeRegisteredWorkspaces:false,projectsDir:path.join(tmp,"versions"),liveDir:root,allowAutoUpdate:false};
  const spec=formStudy({shape:"block",width:60,height:20,depth:30,color:"#467292"});
  for (const [file,content] of Object.entries(spec)) fs.writeFileSync(path.join(dir,file),content);
  const obj=()=>createStudioServer(config);
  let app=obj();
  const listen=async()=>{
    await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
    return "http://127.0.0.1:"+app.server.address().port;
  };
  const close=()=>new Promise(resolve=>app.server.close(resolve));
  t.after(async()=>{if(app.server.listening) await close();fs.rmSync(tmp,{recursive:true,force:true});});
  let base=await listen();
  const p=app.getProjects()[0],id=p.id;
  assert.equal(p.workspace,"private");
  assert.ok(!app.brain.listPages({scope:"all"}).some(p=>p.id.startsWith("samples/projects/")));
  function attempt(runId,width,offset) {
    const source=spec["root.bp.toml"].replace("W = 60","W = "+width+"\nlift = "+offset);
    fs.writeFileSync(path.join(dir,"root.bp.toml"),source);
    const data={vars:{width,offset},units:"mm",parts:[{id:"base",aabb:{min:[0,offset,0],max:[width,offset+20,30]}}],
      constraints:[{kind:"grounded",index:0,summary:"grounded(base, y=0 ± 0.05)",passed:!offset,margin:0.05-offset}]};
    fs.writeFileSync(path.join(dir,"solve.json"),JSON.stringify(data));
    writeLiveStageFile(dir,{runId,stage:2,phase:"solve",status:"running",producer:"companion-build",
      templateHash:solveTemplate(source),checkpointFile:"solve.json",checkpointRole:"solve"});
    writeLiveStageFile(dir,{runId,stage:5,phase:"verify",status:offset?"error":"done",producer:"companion-build"});
    app.refreshProjects();
  }
  attempt("first",60,4);
  attempt("second",62,4);
  assert.equal(app.brain.db.prepare("SELECT count(*) AS n FROM repair_receipts").get().n,2);
  const url=()=>base+"/api/projects/"+encodeURIComponent(id)+"/advisor";
  assert.equal((await fetch(url())).status,404);
  assert.equal((await fetch(url()+"?scope=other")).status,404);
  assert.equal((await fetch(url()+"?scope=private",{headers:{"x-forwarded-for":"192.0.2.1"}})).status,403);
  const response=await fetch(url()+"?scope=private");
  assert.match(response.headers.get("cache-control"),/no-store/);
  const report=await response.json();
  assert.equal(report.next[0].action,"change_approach");
  assert.ok(!JSON.stringify(report).includes(dir));
  const brief=(extra,headers={})=>fetch(base+"/api/brain/brief",{method:"POST",headers:{"content-type":"application/json",...headers},
    body:JSON.stringify({assetId:id,scope:"private",...extra})});
  const state=await (await brief({})).json();
  assert.equal(state.advisor.next[0].change.key,"width");
  assert.equal((await (await brief({discover:false})).json()).advisor,undefined);
  assert.equal((await (await brief({},{"x-forwarded-for":"192.0.2.1"})).json()).advisor,undefined);
  assert.equal((await brief({scope:"elsewhere"})).status,404);
  assert.equal((await brief({spaceProject:"gone"})).status,404);
  app.brain.upsertPage({id:"private/projects/extra",scope:"private",type:"project",
    title:"PrivateCanary",compiledTruth:"PrivateCanary"});
  app.brain.upsertPage({id:"private/lessons/linked",scope:"private",type:"lesson",
    title:"PrivateCanary lesson",compiledTruth:"PrivateCanary",edges:[{rel:"review_of",target:"private/projects/extra"}]});
  for(const route of ["graph","pages","search"]) {
    for(const suffix of ["","&scope=other","&scope=private&discover=false","&scope=private&exclude=extra"]){
      const r=await fetch(base+"/api/brain/"+route+"?q=PrivateCanary"+suffix);
      assert.equal(r.status,200);
      assert.doesNotMatch(await r.text(),/PrivateCanary|private\/projects\/extra|private\/lessons\/linked/);
    }
    const allowed=await fetch(base+"/api/brain/"+route+"?q=PrivateCanary&scope=private");
    assert.match(await allowed.text(),/PrivateCanary/);
  }
  await close();
  app=obj();
  base=await listen();
  assert.deepEqual(await (await fetch(url()+"?scope=private")).json(),report);
  attempt("resolved",62,0);
  const after=await (await fetch(url()+"?scope=private")).json();
  assert.equal(after.open,0);
  assert.equal(after.latest.effects[0].effect,"resolved");
});
