import test from "node:test";
import assert from "node:assert/strict";
import {nextObservation,sampleLight} from "../src/utils/nextObservation.ts";
import {probeRepair,assertRepairIntent,repairIntent} from "../server/repair-intent.mjs";
import {fitLoadResponse} from "../packages/simulation/loadStudy.ts";
import {Ribbon} from "../packages/simulation/ribbon.ts";
import {Vector3} from "three";
test("Ask for evidence that changes the decision and respect unknowns",()=>{
  const scope={scale:"unknown",motion:"movable",purpose:"fabrication"};
  const shot=x=>sampleLight(new Uint8ClampedArray(256*4).fill(x));
  assert.equal(nextObservation(scope,false,1,[]).id,"measure");
  scope.scale="measured";
  assert.equal(nextObservation(scope,false,2,[shot(150),shot(150)]).id,"motion");
  assert.equal(nextObservation(scope,false,2,[shot(150),shot(180)]),undefined);
  scope.motion="fixed";scope.photoTarget="scene";
  assert.equal(nextObservation(scope,false,1,[shot(250)]).id,"light");
  assert.equal(nextObservation(scope,false,1,[shot(150)]).id,"bridge");
  assert.equal(nextObservation(scope,true,0,[]),undefined);
});
test("A failure survives deleting the constraint, the support or shortening the stroke",async()=>{
  const bp={joints:[{id:"slide",range:[0,70],axis:[0,0,1],part_ids:["tray"],obstacles:["rail"]}],
    parts:[{id:"tray"},{id:"rail"}],sweep_requirements:[{joint:"slide",min_gap:.4,obstacles:["rail"]}]};
  const guard=repairIntent(bp,{sweep_checks:[{joint_id:"slide",passed:false,clearance_failure:{measured_gap:.2,required:.4}}]});
  assertRepairIntent(bp,guard);
  for(const edit of [b=>b.parts.pop(),b=>b.joints[0].range.pop(),b=>b.sweep_requirements.pop(),b=>b.joints[0].obstacles.push("other")]){
    const changed=structuredClone(bp);edit(changed);
    assert.throws(()=>assertRepairIntent(changed,guard),/protected/);
  }
  await assert.rejects(probeRepair({variable:"depth",from:1,to:2,steps:99},()=>{}));
});
test("A separate known load can reject a fitted response. Identical traces never identify the strap.",()=>{
  const path=Array.from({length:13},(_,i)=>new Vector3(-.15*Math.cos(i*Math.PI/12),.22*Math.sin(i*Math.PI/12),0));
  const replay=(response,grams)=>{
    const strip=new Ribbon(path,[],{span:.22,width:.022});
    strip.setResponse(response);
    for(let i=15;i<24;i++)strip.load[i]+=grams/30;
    // A nearly static unloaded web cannot identify damping. Observe its
    // release from the same measured displacement under each load.
    const grip=strip.points[19].clone();
    strip.hold(grip);
    strip.move(grip.add(new Vector3(0,-.065,.036)));
    for(let frame=0;frame<30;frame++)strip.step();
    strip.release();
    const sag=[];
    for(let frame=0;frame<60;frame++){
      strip.step();
      if(frame%5===0)sag.push(1000*(strip.rest[19].y-strip.points[19].y));
    }
    return sag;
  };
  const trace=grams=>({grams,sagMm:replay({returnRate:310,retention:.91},grams)});
  assert.equal(fitLoadResponse([trace(0),trace(0)],replay).status,"needs_load");
  assert.equal(fitLoadResponse([trace(0),trace(25)],(_,g)=>trace(g).sagMm).status,"ambiguous");
  const fitted=fitLoadResponse([trace(0),trace(25)],replay,.01);
  assert.equal(fitted.status,"candidate");
  assert.equal(fitted.verify(trace(25)).status,"needs_independent_load");
  assert.equal(fitted.verify(trace(60)).status,"improved");
  assert.equal(fitted.verify({grams:40,sagMm:replay({returnRate:178,retention:.958},40)}).status,"no_improvement");
});
