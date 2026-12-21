import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {checkBuiltFits,checkPredictions,fitSummary,runFitTechnique} from "../server/typed-mates.mjs";
import {agentTools,digest} from "../server/agent-tools.mjs";
import {mateRows} from "../packages/project-runtime/typed-mates.mjs";

const hash = digest("model");
function example() {
  const limits = {min_contact_ratio:0.72,min_gap_mm:0,max_gap_mm:0.15};
  const common = {id:"lid",kind:"seat_face",constraint_index:1,receiver_ids:["lid","base"],
    limits, passed:true,failure_codes:[]};
  const bp = {spec_hash:"f20b134729ab3412",constraints:[{kind:"seat_face",index:1,passed:true}],
    mates:[{...common,coverage:"analytic_plus_parametric_sweep",authority:"solver_prediction",
      measurements:{contact_ratio:1}}]};
  const geo = {passed:true,spec_hash:bp.spec_hash,glb_sha256:hash,
    mate_checks:[{...common,authority:"verified_mesh",coverage:"continuous_swept_and_projected_union",
      spec_hash:bp.spec_hash,glb_sha256:hash,f32_uncertainty_mm:0.0004,
      travel_witness:{method:"continuous_swept_collision_and_containment",blocked:false,unresolved:false},
      measurements:{contact_ratio:0.81,min_local_gap_mm:0,max_land_gap_mm:0.01}}]};
  return {bp,geo};
}
test("legacy reports stay small and a recorded fit is distinct from a measured model",()=>{
  const {bp,geo}=example();
  assert.equal(fitSummary({},{}),undefined);
  assert.deepEqual(mateRows({},{}),[]);
  assert.equal(mateRows(bp)[0].state,"prediction");
  assert.equal(mateRows(bp,geo)[0].state,"recorded");
  assert.equal(mateRows(bp,geo,hash)[0].state,"measured");
  assert.equal(mateRows(bp,geo,digest("edited"))[0].state,"unverified");
  assert.equal(fitSummary(bp,geo,hash).samples[0].measurements.contact_ratio,0.81);
  assert.throws(()=>checkPredictions(bp,{...bp,mates:[]}),/Incomplete/);
  assert.throws(()=>checkPredictions({...bp,spec_hash:"other"},bp),/between solves/);
});
test("never display stale, incomplete, ambiguous or unsupported results as measured",()=>{
  const {bp,geo}=example(),m=geo.mate_checks[0];
  for(const patch of [
    {receiver_ids:["base","lid"]},{kind:"peg_socket"},{id:"elsewhere"},{constraint_index:0},
    {spec_hash:"stale"},{glb_sha256:digest("previous")},{coverage:"unsupported_unknown"},
    {coverage:"unresolved_sweep"},{authority:"solver_prediction"},{measurements:{}},{limits:{}},
    {travel_witness:null},{travel_witness:{...m.travel_witness,blocked:true}},
    {failure_codes:["mate_insertion_blocked"]},{claim_scope:"dimensional_interference_only"},
  ])assert.equal(mateRows(bp,{...geo,mate_checks:[{...m,...patch}]},hash)[0].state,"unverified",JSON.stringify(patch));
  for(const mate_checks of [[],[m,m],null])assert.equal(mateRows(bp,{...geo,mate_checks},hash)[0].state,"unverified");
  assert.equal(mateRows(bp,{...geo,spec_hash:"earlier"},hash)[0].state,"unverified");
  assert.equal(mateRows(bp,{...geo,glb_sha256:digest("previous")},hash)[0].state,"unverified");
});
test("a failed pair is shown before successes and unresolved geometry stays a refusal",()=>{
  const {bp,geo}=example();
  for(let i=2;i<=9;i++){
    bp.mates.push({...bp.mates[0],id:"lid"+i,constraint_index:i});
    geo.mate_checks.push({...geo.mate_checks[0],id:"lid"+i,constraint_index:i});
  }
  Object.assign(geo.mate_checks.at(-1),{passed:false,coverage:"unresolved_sweep",authority:"unsupported_unknown",
    failure_codes:["mate_insertion_unresolved"]});
  const {attention,samples}=fitSummary(bp,geo,hash);
  assert.equal(attention,1);
  assert.equal(samples[0].id,"lid9");
  assert.deepEqual(samples[0].errors,["mate_insertion_unresolved"]);
});
test("fit evidence must belong to this compile, including changed export bytes",t=>{
  const {bp,geo}=example();
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"studio-mates-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  const hashes={};
  function save(name,data){
    const text=JSON.stringify(data);
    hashes[name]=digest(text);
    fs.writeFileSync(path.join(work,name),text);
  }
  save("blueprint.json",bp); save("verify_geo.json",geo);
  fs.writeFileSync(path.join(work,"raw.glb"),"model");
  const check=h=>checkBuiltFits(work,bp,{hashes},"raw.glb",h);
  assert.equal(check(hash).attention,0);
  const final=digest("export");
  assert.throws(()=>check(final),/verify_geo_final/);
  save("verify_geo_final.json",geo);
  assert.throws(()=>check(final),/mismatched/);
  save("verify_geo_final.json",{...geo,glb_sha256:final,mate_checks:geo.mate_checks.map(m=>({...m,glb_sha256:final}))});
  assert.equal(check(final).samples[0].state,"measured");
  fs.appendFileSync(path.join(work,"verify_geo.json")," ");
  assert.throws(()=>check(final),/stale/);
});
test("inspect calls cannot select an alternate executable, fixture or model",async()=>{
  await assert.rejects(runFitTechnique("../../swap",process.execPath),/Choose/);
  const job={audit:[],request:{}};
  const host=agentTools(job,{toolRunner(){throw Error("unexpected command");}});
  await assert.rejects(host.query({tool:"verify_fit",file:"victim.glb",hash}),/Build the assembly/);
});
test("a saved pass cannot hide an out-of-bounds measurement inside a seat or bore",()=>{
  const {bp,geo}=example();
  const m=geo.mate_checks[0];
  const rejected=patch=>{
    const stale={...geo,mate_checks:[{...m,measurements:{...m.measurements,...patch}}]};
    assert.equal(mateRows(bp,stale,hash)[0].state,"unverified");
    assert.equal(mateRows(bp,stale)[0].state,"unverified");
    assert.equal(fitSummary(bp,stale,hash).attention,1);
  };
  rejected({contact_ratio:0.7199});
  rejected({contact_ratio:1.3});
  rejected({max_land_gap_mm:0.16});
  rejected({min_local_gap_mm:-0.05});

  const limits={min_radial_clearance_mm:0.04,max_radial_clearance_mm:0.18,min_insertion_depth_mm:10};
  Object.assign(bp.mates[0],{kind:"peg_socket",fit_class:"clearance",limits});
  Object.assign(m,{kind:"peg_socket",coverage:"continuous_swept_and_bore_sampled",limits,
    measurements:{measured_radial_clearance_min_mm:0.1,measured_radial_clearance_max_mm:0.1802,
      bore_angular_coverage_ratio:1,measured_axial_engagement_mm:12,sealed_slices:0}});
  assert.equal(mateRows(bp,geo,hash)[0].state,"measured");
  rejected({measured_radial_clearance_max_mm:0.58});
  rejected({measured_radial_clearance_min_mm:0.02});
  rejected({measured_radial_clearance_max_mm:0.06});
  rejected({bore_angular_coverage_ratio:0.71});
  rejected({sealed_slices:1});
  rejected({measured_axial_engagement_mm:9.9});
});
test("a saved geometry summary cannot pass with contradictory or missing fit evidence",async t=>{
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"studio-saved-fit-"));
  t.after(()=>fs.rmSync(work,{recursive:true,force:true}));
  const {bp,geo}=example();
  fs.writeFileSync(path.join(work,"blueprint.json"),JSON.stringify(bp));
  const tools=agentTools({audit:[],work,request:{}},{});
  for(const invalid of [undefined,[],[{...geo.mate_checks[0],measurements:{contact_ratio:0}}]]){
    fs.writeFileSync(path.join(work,"verify_geo.json"),JSON.stringify({...geo,mate_checks:invalid}));
    const [result]=await tools.query({tool:"reports"});
    assert.equal(result.passed,false);
    assert.equal(result.fits.samples[0].state,"unverified");
  }
});
