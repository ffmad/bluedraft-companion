import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {compileDesign,separateFaces} from "../server/design-plan.mjs";
import {author} from "../server/build-input.mjs";

const part={id:"plinth",shape:"oval",color:"#758294",finish:"satin",at:[0,0,0],size:[100,15,100]};
const cap={...part,id:"cap",at:[0,520,0],size:[80,25,50],shape:"rounded",yaw:37,on:"plinth"};
function workspace(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"bd-plan-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("An isolated model receives only the scoped brief and returns a complete, editable assembly",async t=>{
  const dir=workspace(t);
  const request={name:"Study",root:"root.bp.toml",brief:"Keep the two visible parts",photos:["refs/front.jpg"],scope:{motion:"fixed"}};
  const plan={parts:[part,cap]};
  const result=await author("",request,dir,new AbortController().signal,{send:async(text,photos)=>{
    assert.ok(!text.includes(dir));
    assert.match(text,/Keep the two visible parts/);
    assert.deepEqual(photos,request.photos);
    return JSON.stringify(plan);
  }});
  assert.deepEqual(result,plan);
  assert.deepEqual(fs.readdirSync(dir).sort(),["bake_config.json","root.bp.toml","root.sculta"]);
  const read=f=>fs.readFileSync(path.join(dir,f),"utf8");
  assert.match(read("root.sculta"),/move\(0,0,27.5\)/);
  assert.match(read("root.bp.toml"),/part_cap/);
  assert.equal(JSON.parse(read("bake_config.json")).styles.part_cap.roughness,0.38);
});

test("Reject unsupported geometry, oversized plans, unsafe expressions and inconsistent motion",()=>{
  for(const bad of [{size:[1,0,2]},{shape:"lathe",profile:[[0,1],[0,0],[1,1]]},
    {at:["1+1",2,3]},{id:"end()\nexec('x')"},{finish:"__proto__"},{yaw:Infinity},
    {shape:"script"},{color:"./local-file"},{on:"missing"}]){
    assert.throws(()=>compileDesign({parts:[{...part,...bad}]}));
  }
  assert.throws(()=>compileDesign({parts:[part,part]}));
  assert.throws(()=>compileDesign({parts:Array.from({length:33},(_,i)=>({...part,id:"a"+i}))}));
  assert.throws(()=>compileDesign({parts:[part]},{scope:{motion:"movable"}}));
  assert.throws(()=>compileDesign({parts:[part],joints:[{id:"open",kind:"hinge",parts:["absent"]}]}));
});

test("Coplanar relief correction is bounded, preserves source and excludes measured parts and unrelated failures",()=>{
  const detail={...part,id:"accent",at:[20,14,0],size:[8,1,4]};
  const plan={parts:[part,detail]};
  const defects=[{category:"z_fighting",part:"part_plinth vs part_accent"}];
  const next=separateFaces(plan,{defects});
  assert.equal(next.parts[1].at[1],14.2);
  assert.equal(detail.at[1],14);
  assert.deepEqual(next.parts[0],part);
  assert.equal(separateFaces(plan,{defects},{scale:"measured"}),undefined);
  assert.equal(separateFaces(plan,{defects:[...defects,{category:"floating_parts"}]}),undefined);
});

const bin=process.env.BLUEDRAFT_BIN||"bluedraft";
const native=[bin,"bluedraft-baker","sculta"].every(f=>spawnSync(f,["--version"]).status===0);
test("Generated shapes, rotated bevels and native surface styles pass the strict pipeline",{skip:!native},t=>{
  const cwd=workspace(t);
  const shapes=["box","rounded","cushion","oval","ellipsoid","taper","lathe","loop","ring"];
  const parts=shapes.map((shape,i)=>({
    ...part,id:"test"+i,shape,at:[(i-4)*130,0,0],yaw:i===1?40:i===7?-30:0,
    size:i===8?[70,12,70]:i===7?[72,66,8]:[68,32,60],profile:[[0,0.8],[0.3,0.9],[1,1]],
    finish:["matte","cloth","brass","stone","rubber","gloss","metal","satin","wood"][i]
  }));
  for(const [file,text] of Object.entries(compileDesign({parts})))fs.writeFileSync(path.join(cwd,file),text);
  const r=spawnSync(bin,["build","root.bp.toml","--native-only","--strict","--json"],{cwd,encoding:"utf8",timeout:45000});
  assert.equal(r.status,0,r.stderr);
  assert.ok(JSON.parse(r.stdout).passed);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd,"verify_geo.json"))).watertight_meshes,parts.length);
});

test("Only an unambiguous overall measurement sets the scale of the whole design",()=>{
  const plan={parts:[{...part,at:[50,0,0]}]};
  const scope={scale:"measured",measurement:"Overall width",length:15,unit:"cm"};
  const result=compileDesign(plan,{scope});
  assert.match(result["root.bp.toml"],/W = 300\n/);
  assert.match(result["root.sculta"],/span = 300 # @bluedraft W/);
  assert.match(compileDesign(plan,{scope:{...scope,measurement:"spindle width"}})["root.sculta"],/span = 200 # @bluedraft W/);
});
