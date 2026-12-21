import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { projectSpace } from "../server/project-space.mjs";
import { createProjectIntelligence } from "../server/project-intelligence.mjs";
import { projectScope, catalogFor } from "../server/project-pins.mjs";
import { projectScenes } from "../server/project-scenes.mjs";
import { starter } from "../src/environment/document.ts";

test("Warzone editions and unknown classifications fail closed without burdening ordinary projects",()=>{
  assert.equal(projectScope({workspace:"atelier"}).complete,true);
  assert.equal(projectScope({workspace:"wz2100"}).invalid,true);
  assert.equal(projectScope({workspace:"atelier"},{name:"Warzone 2100"}).invalid,true);
  assert.equal(projectScope({workspace:"wz2100",tags:["edition:original","remake"]}).invalid,true);
  assert.equal(projectScope({workspace:"wz2100",tags:["edition:original"]}).complete,false);
  const s=projectScope({workspace:"warzone",tags:["Original 1999","branch:prod","platform:mobile","faction:nexus"]});
  assert.equal(s.complete,true);
  assert.equal(s.edition,"original");
});

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-authority-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const projects=["turret","barrel","hull"].map(id=>{
    const root=path.join(dir,id);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root,"model.glb"),id);
    const glb_sha256=createHash("sha256").update(id).digest("hex");
    return {dir:root,id,name:id,workspace:"wz2100",taxonomy:["armour"],assetKey:"family-"+id,
      tags:["remake","branch:main","platform:pc","faction:nexus"],buildRevision:"revision-"+id,
      summary:{geoPassed:true,texPassed:true},primaryGlbUrl:"/api/file/"+id+"/model.glb",
      glbs:[{name:"model.glb",sizeKb:5,mtimeMs:1}],
      blueprint:{units:"mm",parts:[{id:"case",material_class:"steel"}],envelope:{width:500,height:400,depth:200}},
      geoReport:{glb_sha256,passed:true,total_tris:300},
      texReport:{glb_sha256,passed:true,estimated_vram_mb:10,draw_calls:3}};
  });
  const scope="ws-wz2100";
  const owner={scope:"wz2100",spaceProject:scope,edition:"remake",branch:"main",generation:1};
  let epoch=1,scans=0;
  const space=projectSpace(dir,()=>{scans++;return {projects,iterations:[],workspaces:[]}},()=>projects,()=>epoch);
  const map=projectScenes(dir,id=>space.board().projects.get(id),()=>projects);
  const intelligence=createProjectIntelligence(space,map,()=>projects,()=>epoch);
  const inspect=model=>intelligence.get(new URLSearchParams({space:scope,model}));
  const action=(model,cmd)=>{
    const {revision,asset,revisionId,proof}=inspect(model).controls;
    return space.write({revision,asset,revisionId,model,project:scope,proof,...cmd});
  };
  function approve(id){
    action(id,{action:"review",verdict:"approved",actor:"Reviewer",note:"Confirmed"});
  }
  return {projects,space,map,scope,owner,intelligence,inspect,action,approve,refresh:()=>epoch++,scans:()=>scans};
}
test("approval, explicit grants, withdrawal, generation and byte-bound evidence reach the normal project boundary",t=>{
  const {projects,owner,intelligence,inspect,action,approve,refresh}=fixture(t);
  const guidance=()=>intelligence.guidance("turret",owner);
  for(const id of ["barrel","hull"])approve(id);
  assert.equal(guidance(),null);
  for(const id of ["barrel","hull"])action(id,{action:"convention",enabled:true});
  const first=guidance();
  assert.match(first.text,/steel/);
  assert.equal(intelligence.guidance("turret",{...owner,edition:"original"}),null);
  assert.equal(intelligence.guidance("turret",{...owner,spaceProject:"another"}),null);
  assert.notEqual(intelligence.guidance("turret",{...owner,generation:3}).key,first.key);
  action("barrel",{action:"convention",enabled:false});
  assert.equal(guidance(),null);
  action("barrel",{action:"convention",enabled:true});
  assert.notEqual(guidance().key,first.key);
  projects[1].tags[2]="platform:mobile";
  refresh();
  assert.equal(guidance(),null);
  projects[1].tags[2]="platform:pc";
  refresh();
  fs.writeFileSync(path.join(projects[1].dir,"model.glb"),"zzzzzz");
  assert.equal(guidance(),null);
  assert.equal(inspect("barrel").controls.enabled,false);
  action("barrel",{action:"convention",enabled:false});
  assert.throws(()=>action("barrel",{action:"convention",enabled:true}),/Approve/);
});

test("ordinary project reads reuse a scoped index and refresh saved scene heads and changed bytes",t=>{
  const {projects,map,scope,inspect,scans,action}=fixture(t);
  assert.equal(inspect("turret").placements.length,0);
  inspect("barrel");
  assert.equal(scans(),1);
  const doc=starter("blank");
  doc.stage.objects=[{id:"a",label:"arm",project:"turret",asset:"model.glb",at:[1,0,2],scale:2,yaw:90,center:true}];
  const {id}=map.write(scope,{action:"create",base:{id:"flat",title:"Flat"},doc});
  assert.equal(inspect("turret").placements[0].state,"current");
  map.write(scope,{action:"lock",id,n:1,locked:true});
  assert.equal(inspect("turret").placements[0].locked,true);
  action("turret",{action:"scene-limits",limits:{vram:20,tris:2000}});
  assert.deepEqual(inspect("barrel").controls.limits,{vram:20,tris:2000});
  assert.throws(()=>action("turret",{action:"scene-limits",limits:{vram:-1}}),/positive/);
  fs.writeFileSync(path.join(projects[0].dir,"model.glb"),"xxxxxx");
  assert.equal(inspect("turret").placements[0].state,"stale");
});

test("registered nested references cannot cross a production scope or substitute a same-name file",t=>{
  const {projects,space,scope}=fixture(t);
  const root=projects[0],g=space.board().projects.get(scope);
  root.blueprint.parts[0].sub_glb="../barrel/model.glb";
  assert.equal(catalogFor(g,projects).pin(root.id).edges[0].id,"barrel");
  projects[1].tags[0]="original";
  const wrong=catalogFor(g,projects).pin(root.id);
  assert.equal(wrong.edges.length,0);
  assert.match(wrong.reasons.join(),/scope/);
  root.blueprint.parts[0].sub_glb="../missing/model.glb";
  assert.match(catalogFor(g,projects).pin(root.id).reasons.join(),/Unresolved/);
});

