import test from "node:test";
import assert from "node:assert/strict";
import {evaluate,trace,webbing,runFit} from "../server/physical-fit.mjs";
import {physicalLab} from "../server/physical-lab.mjs";
import {predict,position,swingAngle} from "../packages/simulation/response.ts";
import {physics} from "../src/mechanics/world.ts";
import {previewMotion} from "../src/mechanics/responsePreview.ts";

test("highlight with independent angular sweeps, duplicate and contradictory measurements",async()=>{
  const sample=(offset,r=.32)=>{
    const x=Array.from({length:30},(_,i)=>i+offset);
    return {x,y:x.map(a=>1/(1+Math.sin(a*Math.PI/180)**2*(1/r**4-1))**2)};
  };
  const req={domain:"surface",features:{material:"metal"},training:[sample(0),sample(.6)],noise:.01};
  const fit=await runFit({...req,holdout:sample(.1)});
  assert.equal(fit.ok,true);
  assert.ok(Math.abs(fit.params.roughness-.32)<.001);
  await assert.rejects(evaluate({...req,holdout:sample(.6)}),/itself/);
  assert.equal((await evaluate({...req,holdout:sample(.1,.6)})).ok,false);
});
test("local cloth fit replays the actual webbing solver with a third mass",async()=>{
  const features={construction:"woven",spanMm:220,widthMm:22};
  const run=await webbing(features);
  const params={returnRate:310,retention:.91};
  const sample=input=>({input,x:Array.from({length:12},(_,i)=>(1+i*5)/120),y:run(params,input)});
  const result=await runFit({domain:"strap",features,training:[sample(5),sample(25)],holdout:sample(60),noise:.05});
  assert.ok(result.ok,JSON.stringify(result.range));
  assert.deepEqual(result.params,params);
});
test("invalid inputs fail and brakes never reverse velocity",async()=>{
  assert.throws(()=>trace("swing",{lengthMm:100},{input:4,x:[0,2,1,3],y:[4,3,2,1]}));
  assert.throws(()=>trace("slide",{travelMm:120},{input:200,x:[0,.1,.2,.3],y:[0,3,6,123]}));
  const p={friction:.8,damping:.05};
  assert.equal(position(150,1,p),position(150,2,p));
  assert.equal(position(100,1,{damping:0,friction:0}),100);
  assert.ok(Number.isFinite(swingAngle(30,12,{damping:30},1200)));
  assert.ok(predict("surface",{roughness:.5},1,[0,30])[1]<1);
});
test("the host refuses client scores, foreign owners and actions while disabled",async()=>{
  const handler=physicalLab({ownerFor:id=>id==="a"?{scope:"one",assetId:"a",spaceProject:"x"}:null,
    brain:{partMemory:{isEnabled:()=>false}}});
  await assert.rejects(handler("teach",{projectId:"a",proof:{verified:true}}),/observations/);
  await assert.rejects(handler("list",{projectId:"b"}),/local project/);
  await assert.rejects(handler("forecast",{projectId:"a"}),/paused/);
});
test("temporary motion previews restore the exact live Rapier settings",async()=>{
  const R=await physics(),world=new R.World({x:0,y:-9.81,z:0});
  try{
    const rb=world.createRigidBody(R.RigidBodyDesc.dynamic().setAngularDamping(.6).setLinearDamping(.14));
    const col=world.createCollider(R.ColliderDesc.ball(.01).setFriction(.62),rb);
    const hands={room:{R},active:{rb,cols:[col]}};
    const state=()=>[rb.angularDamping(),rb.linearDamping(),col.friction(),col.frictionCombineRule()];
    const orig=state(),undo=previewMotion(hands,"slide",{friction:.11,damping:1.75});
    assert.equal(rb.linearDamping(),1.75);assert.ok(col.friction()<.12);undo();assert.deepEqual(state(),orig);
    const back=previewMotion(hands,"swing",{damping:1.25});
    assert.equal(rb.angularDamping(),1.25);back();assert.deepEqual(state(),orig);
  }finally{world.free()}
});

import {releaseDomain,releaseValues} from "../packages/simulation/release.ts";
import {swingSeries} from "../packages/simulation/response.ts";
test("measured releases respect authored travel, units and unsupported mechanisms",()=>{
  const slide={kind:"slide",range:[-3,0],axis:[1,0,0]};
  assert.deepEqual(releaseValues(slide,{friction:0,damping:0},0,.01,20,[0,1,2]),[0,-2,-3]);
  const pivot={kind:"hinge",range:[-30,40],axis:[0,0,1]};
  assert.equal(releaseDomain({...pivot,driven_by:{joint:"motor"}}),null);
  assert.equal(releaseDomain({...pivot,axis:[0,1,0]}),null);
  assert.throws(()=>releaseValues(pivot,{damping:1},400,.001,40,[0,1]));
  const x=Array.from({length:240},(_,i)=>i/100),p={damping:.13,pivotOffsetMm:6};
  const q=releaseValues(pivot,p,400,.001,29,x);
  assert.equal(q.length,240);
  assert.ok(q.every(v=>Math.abs(v)<30));
  assert.ok(q.some(v=>v< -24));
  assert.deepEqual(q,swingSeries(29,x,p,400));
  assert.throws(()=>swingSeries(10,[0,1,.1],p,450));
});
test("signed sensor timing is independently checked. Good amplitudes alone cannot certify timing",async()=>{
  const x=Array.from({length:1400},(_,i)=>i/100);
  const r=(a,length)=>({unit:"rad",x,y:swingSeries(a,x,{damping:.035},length).map(y=>y*Math.PI/180)});
  const base={domain:"swing",features:{mount:"pivot",lengthMm:300},training:[r(24,308),r(-28,308)],noise:.1};
  const good=await evaluate({...base,holdout:r(30,308)});
  assert.ok(good.ok&&good.timing.ok);
  assert.ok(Math.abs(good.params.pivotOffsetMm-8)<1);
  const bad=await evaluate({...base,holdout:r(30,278)});
  assert.ok(!bad.timing.ok&&!bad.ok);
  assert.deepEqual(bad.params,good.params);
});
