import type {BlueprintJoint} from "./types.ts";
import {swingSeries,position,type Params,type Domain} from "./response.ts";

// A kinematic preview on the authored joint. Never change the pivot, travel,
// collision policy, motor or published animation. Positions are in blueprint units.
export function releaseDomain(j:BlueprintJoint):Domain|null{
  if(j.driven_by||j.parent_joint||j.step_deg||j.lift||j.motion_profile==="momentary"||
    Math.abs(j.axis[1])>.01||j.range[0]===j.range[1])return null;
  const lo=Math.min(...j.range),hi=Math.max(...j.range);
  if(j.kind==="hinge"&&lo<0&&hi>0&&!j.initial)return "swing";
  if(j.kind==="slide"&&lo<=0&&hi>=0)return "slide";
  return null;
}
export function releaseValues(j:BlueprintJoint,p:Params,lengthMm:number,unitsToM:number,input:number,times:number[]){
  const domain=releaseDomain(j);
  if(!domain||!(unitsToM>0)||!Number.isFinite(input)||input<=0)throw Error("Choose a passive, horizontal joint.");
  const lo=Math.min(...j.range),hi=Math.max(...j.range);
  if(domain==="swing"){
    if(input>Math.min(hi,-lo,60))throw Error("Reduce the starting angle to fit the joint travel.");
    return swingSeries(input,times,p,lengthMm);
  }
  const origin=j.initial??0,direction=hi-origin>=origin-lo?1:-1;
  return times.map(t=>Math.min(hi,Math.max(lo,origin+direction*position(input,t,p)/(1000*unitsToM))));
}
