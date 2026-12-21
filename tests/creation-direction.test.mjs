import assert from "node:assert/strict";
import test from "node:test";
import {Box3, BoxGeometry, Group, Mesh, Vector3} from "three";
import {planCreation} from "@bluedraft/brain/creation-plan.mjs";
import {creationDirection} from "../packages/viewer/creationDirection.ts";
import {assemblyLayers} from "../packages/viewer/creationAssembly.ts";

const part=(id,y,meta={})=>({id,lo:[0,y,0],hi:[2,y+1,2],...meta});
function verify(plan){
  const done=new Set();
  for(const c of plan.cues){
    assert.ok(c.start>=0&&c.end<=1&&c.end>c.start);
    for(const {id} of c.after)assert.ok(done.has(id),id);
    assert.equal(done.has(c.id),false);
    done.add(c.id);
  }
  assert.equal(plan.cues[0].start,0);
  assert.equal(plan.cues.at(-1).end,1);
}

test("measured footprints override name order and related colour gets the same timing on a re-export",()=>{
  const parts=[part("plinth",0),part("cap",2,{label:"Carved walnut"}),part("tray",1)];
  const prior=structuredClone(parts);
  const result=planCreation({parts});
  verify(result);
  assert.deepEqual(parts,prior);
  assert.deepEqual(result,planCreation({parts:parts.toReversed()}));
  assert.deepEqual(result.cues.map(c=>c.id),["plinth","tray","cap"]);
  assert.equal(result.cues[2].surface,"Wood");
  assert.equal(result.cues[1].after[0].evidence,"footprint");
  const miss=planCreation({parts:[part("a",0),{id:"b",lo:[4,1,0],hi:[5,2,2]}]});
  assert.ok(miss.cues.every(c=>c.after.length===0));
});

test("declared supports outrank spatial guesses, even in a cycle",()=>{
  const parts=[part("a",0),part("b",1),part("c",2)];
  const plan=planCreation({parts,relations:[{kind:"mounted_on",from:"a",to:"c"}]});
  verify(plan);
  assert.equal(plan.conflicts,1);
  assert.equal(plan.cues.find(c=>c.id==="a").after[0].evidence,"declared");
  const cycle=planCreation({parts,relations:["a","b"].map((from,i)=>({kind:"supports",from,to:i?"a":"b"}))});
  verify(cycle);
  assert.equal(cycle.conflicts,1);
});

test("a handle seats after its shell and a child joint follows its carrier",()=>{
  const parts=[part("skin",0,{role:"shell_outer",family:"one",joint:"hinge"}),
    part("pull",0,{label:"handle",family:"one",role:"structure",lo:[2,.5,0],hi:[2.3,.7,.3]}),
    part("fin",-1,{joint:"fold",parentJoint:"hinge"})];
  const plan=planCreation({parts});
  verify(plan);
  assert.equal(plan.cues[0].id,"skin");
  assert.equal(plan.cues.find(c=>c.id==="pull").after[0].evidence,"housing");
  assert.equal(plan.cues.find(c=>c.id==="fin").after[0].evidence,"joint");
});

test("fused assets, repeated primitives, malformed bounds, dense scenes and unknown references",()=>{
  const single=part("cast",0);
  const mono=planCreation({parts:[single,single],relations:[{kind:"supports",from:"other",to:"cast"}]});
  verify(mono);
  assert.equal(mono.cues.length,1);
  assert.deepEqual(mono.cues[0].after,[]);
  assert.equal(planCreation({parts:[]}),undefined);
  assert.equal(planCreation({parts:[part("bad",NaN)]}),undefined);
  const dense=planCreation({parts:Array.from({length:600},(_,i)=>part("strut"+i,i))});
  verify(dense);
  assert.ok(dense.cues.at(-2).start<dense.cues.at(-1).start);
});

function mock(names){
  const group=new Group(),world=new Box3();
  const items=names.map((name,i)=>{
    const mesh=new Mesh(new BoxGeometry(1,.9,1));
    group.add(mesh);
    mesh.name=name;
    mesh.position.y=i;
    const bounds=new Box3().setFromObject(mesh);
    world.union(bounds);
    return {mesh,bounds,name,center:bounds.getCenter(new Vector3()),size:bounds.getSize(new Vector3()).length(),original:mesh.material};
  });
  return {items,world};
}

test("distinct instance paths, exact port endpoints, reversible sweeps, final assembly and mesh-only replay",()=>{
  const {items,world}=mock(["first__lever","second__lever","foot"]);
  const bp={parts:[{id:"lever",instance_path:"first/lever",mount_port:"seat"},{id:"lever",instance_path:"second/lever"},{id:"foot"}],
    joints:[],ports:[{id:"seat",part_id:"foot"}]};
  const d=creationDirection(items,world,bp);
  verify(d.plan);
  assert.equal(d.pieces[0].cue.after[0].id,"foot");
  assert.notEqual(d.pieces[0].cue.id,d.pieces[1].cue.id);
  const clay=d.pieces[1].form;
  clay.move(.38);
  const prior=clay.plane.clone();
  assert.equal(clay.move(1),1);
  clay.move(.38);
  assert.ok(prior.equals(clay.plane));
  assert.equal(d.closeUp(0),0);
  assert.equal(d.closeUp(1),0);
  const layers=assemblyLayers(items,world,bp);
  const original=items.map(i=>i.mesh.position.clone());
  layers.layout(.25,d.pieces);
  assert.ok(items.some((item,i)=>!item.mesh.position.equals(original[i])));
  layers.layout(1,d.pieces);
  assert.deepEqual(items.map(i=>i.mesh.position),original);
  verify(creationDirection(items,world,null).plan);
});
