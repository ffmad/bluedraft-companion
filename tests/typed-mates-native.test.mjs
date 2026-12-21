import {test} from "node:test";
import assert from "node:assert/strict";
import {agentTools} from "../server/agent-tools.mjs";

const bin=process.env.BD_W3_CLI;
for(const [kind,reason] of [["peg_socket","mate_jam_mmc"],["seat_face","mate_insufficient_contact_area"]]){
  test("Studio runs both pinned " + kind + " examples through strict solve",{
    skip:bin ? false : "Set BD_W3_CLI to a native typed-mate binary"
  },async()=>{
    const audit=[];
    const tools=agentTools({audit,request:{}},{bin,signal:AbortSignal.timeout(25000)});
    const sample=await tools.query({tool:"mate_technique",kind,bin:"ignored",file:"ignored"});
    assert.match(sample.digest,/^[0-9a-f]{64}$/);
    assert.equal(sample.positive.result.samples[0].kind,kind);
    assert.equal(sample.positive.result.samples[0].state,"prediction");
    assert.equal(sample.negative.result.samples[0].state,"failed");
    assert.ok(sample.negative.result.samples[0].errors.includes(reason));
    assert.equal(audit[0].digest,sample.digest);
  });
}

test("Brain-authored limits and approach travel survive native solve",{
  skip:bin ? false : "Set BD_W3_CLI to a native typed-mate binary"
},async t=>{
  const {buildPegSocketMate,buildSeatFaceMate}=await import("@bluedraft/brain");
  const {execFileSync}=await import("node:child_process");
  const fs=await import("node:fs");
  const os=await import("node:os");
  const path=await import("node:path");
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"bd-mate-roundtrip-"));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const tools=agentTools({audit:[],request:{}},{bin,signal:AbortSignal.timeout(25000)});
  const cases=[
    [buildPegSocketMate,{
      kind:"peg_socket",id:"dowel",peg:"dowel_peg",socket:"socket_housing",
      nominal:10,fit_class:"clearance",clearance_basis:"radial",
      peg_offset:-0.16,socket_offset:0.04,peg_tolerance:[-0.03,0.02],socket_tolerance:[-0.02,0.03],
      min_clearance:0.04,max_clearance:0.18,insertion_axis:[0,-1,0],insertion_depth:10,
      max_axis_offset:0.01,max_angle_deg:0.23,approach_distance:42,steps:16,
    },{max_axis_offset_mm:0.01,max_angle_deg:0.23}],
    [buildSeatFaceMate,{
      kind:"seat_face",id:"pad",part:"seated_cap",support:"support_base",normal:[0,1,0],
      nominal_gap:0,min_gap:0,max_gap:0.04,min_contact_ratio:0.6,
      max_tilt_deg:0.15,approach_distance:30,steps:20,
    },{max_tilt_deg:0.15,min_contact_ratio:0.6}],
  ];
  for(const [make,spec,limits] of cases){
    const {positive}=await tools.query({tool:"mate_technique",kind:spec.kind});
    const generated=make(spec);
    assert.equal(generated.passed,true);
    const file=spec.kind+".bp.toml";
    fs.writeFileSync(path.join(cwd,file),positive.source.split("[[constraints]]")[0]+"\n"+generated.toml+"\n");
    const [row]=JSON.parse(execFileSync(bin,["solve",file,"--strict"],{cwd,timeout:10000,encoding:"utf8"})).mates;
    assert.equal(row.id,spec.id);
    assert.equal(row.measurements.approach_distance_mm,spec.approach_distance);
    for(const [name,value] of Object.entries(limits)){
      assert.equal(generated.limits[name],value);
      assert.equal(row.limits[name],value);
    }
  }
});
