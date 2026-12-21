// Only current native facts may create a repair obligation. A successful
// retry cannot shrink the travel, rotate the axis, drop the pair or delete
// its margin in order to turn the same action green.
function contract(bp,j){
  const members=[...j.part_ids].sort();
  const obstacles=[...(j.obstacles?.length?j.obstacles:bp.parts.map(p=>p.id).filter(id=>!members.includes(id)))].sort();
  const requirements=(bp.sweep_requirements||[]).filter(r=>r.joint===j.id)
    .map(r=>[r.min_gap,[...r.obstacles].sort()]).sort();
  return {id:j.id,units:bp.units,kind:j.kind,axis:j.axis,pivot:j.pivot,lift:j.lift,range:j.range,members,obstacles,
    parent:j.parent_joint??null,driver:j.driven_by??null,minimum:j.min_clearance,requirements,
    timing:[j.initial,j.duration_s,j.freq_hz,j.motion_profile,j.animation_clip,j.pitch_per_rev,j.step_deg],
    sequences:bp.sequences??[],supports:(bp.ports??[]).filter(p=>members.includes(p.part_id)||obstacles.includes(p.part_id))};
}
export function repairIntent(bp,report){
  if(!bp?.joints?.length)return;
  const checks=(report?.sweep_checks||[]).filter(check=>!check.passed);
  const failures=(bp.constraints||[]).filter(c=>c.kind==="sweep_clear"&&!c.passed);
  const failed=new Set(checks.map(c=>c.joint_id));
  for(const j of bp.joints){
    if(failures.some(f=>f.summary?.startsWith("sweep_clear("+j.id+",")))failed.add(j.id);
    if(report?.defects?.some(d=>["swept_clearance","swept_collision"].includes(d.category)&&d.part===j.id))failed.add(j.id);
  }
  if(!failed.size)return;
  const guards=bp.joints.filter(j=>failed.has(j.id)).map(j=>contract(bp,j));
  if(!guards.length)return;
  return {guards, facts:[
    ...checks.map(c=>({joint:c.joint_id,firstCollision:c.first_collision_state,pair:c.first_collision_pair,
      clearance:c.clearance_failure,coverage:c.clearance_coverage})),
    ...failures.map(f=>({requirement:f.summary,observed:f.detail,margin:f.margin}))
  ].slice(0,5),instruction:"Relieve the limiting geometry with a small named edit. Keep the moving parts, supports, joint axis, mounting relationships, obstacles, clearance and full stroke. Recheck the whole motion. If the design needs a shorter stroke, ask for a changed brief."};
}
export function assertRepairIntent(bp,intent){
  for(const guard of intent?.guards||[]){
    const current=bp?.joints?.find(j=>j.id===guard.id);
    const keys=new Set(bp?.parts?.map(p=>p.id));
    if(!current||JSON.stringify(contract(bp,current))!==JSON.stringify(guard)||
       [...guard.members,...guard.obstacles].some(id=>!keys.has(id)))
      throw Error("Repair changed the protected motion contract for "+guard.id+". Restore the original motion and supports.");
  }
}
export function describeRepair(intent){
  if(!intent)return "";
  const summary=intent.guards.map(({id,units,range,members,minimum})=>({id,units,range,members,minimum}));
  return intent.instruction+" "+JSON.stringify({protected:summary,failures:intent.facts}).slice(0,1800);
}

// Search a caller-authorized interval only. No arbitrary commits or file
// writes. The solver can disqualify a candidate but cannot approve a model.
export async function probeRepair({variable,from,to,steps=6},probe){
  if(!/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(variable)||typeof variable!=="string"||
      ![from,to].every(Number.isFinite)||from===to||!Number.isInteger(steps)||steps<1||steps>8)
    throw Error("Choose one named dimension, distinct finite bounds, and 1–8 probes.");
  const trials=[];
  for(let i=1;i<=steps;i++){
    const value=from+(to-from)*i/steps;
    if(!Number.isFinite(value))throw Error("Invalid bounded edit");
    const r=await probe({[variable]:value});
    const previouslyPassingLost=r.constraint_deltas?.some(d=>d.before_margin>=0&&d.after_passed===false);
    const eligible=r.before_passed===false&&r.after_passed===true&&r.after_fail_count===0&&
      r.overrides?.[variable]===value&&Array.isArray(r.constraint_deltas)&&
      r.constraint_deltas.some(d=>d.before_margin<0&&d.after_passed)&&!previouslyPassingLost;
    trials.push({value,eligible,failures:r.after_fail_count});
    if(eligible)return {candidate:{[variable]:value},trials,approval:"unverified_until_rebuild"};
  }
  return {candidate:null,trials,approval:"no_solution_in_probed_values"};
}
