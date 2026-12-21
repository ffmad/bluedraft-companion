import type {Hands} from "./hands";
import type {Domain,Params} from "@bluedraft/simulation/response.ts";

// Change only the selected body, never global contact rules or project data.
export function previewMotion(h:Hands,domain:Domain,p:Params){
  const b=h.active;
  if(!b || !b.rb.isValid()||b.locked||b.attached)throw Error("Select an unlocked moving part first.");
  const body=b.rb;
  if(domain==="swing"){
    const old=body.angularDamping();
    body.setAngularDamping(p.damping);
    return ()=>{if(body.isValid())body.setAngularDamping(old)};
  }
  if(domain!=="slide")throw Error("Select a motion response.");
  const k=body.linearDamping();
  const colliders=b.cols.map(c=>({c,friction:c.friction(),rule:c.frictionCombineRule()}));
  const rule=h.room.R.CoefficientCombineRule;
  body.setLinearDamping(p.damping);
  for(const {c} of colliders){
    c.setFriction(p.friction);
    c.setFrictionCombineRule(p.friction<=.65?rule.Min:rule.Max);
  }
  return ()=>{
    if(body.isValid())body.setLinearDamping(k);
    for(const {c,friction,rule} of colliders)if(c.isValid()){
      c.setFriction(friction);
      c.setFrictionCombineRule(rule);
    }
  };
}
