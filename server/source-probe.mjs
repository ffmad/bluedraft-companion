// A registered mesh is a distinct observation. Model inspection cameras,
// user captions and generated reverse views never become source viewpoints.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {localFile} from "./agent-source.mjs";
import {runTool} from "./build-input.mjs";

export const probeFiles=["refs/source-probe.json","refs/source.glb"];
const hash=b=>createHash("sha256").update(b).digest("hex");
const required=(v)=>{if(!v)throw Error("Unbound reference comparison")};
const read=(root,name,limit)=>{
  const file=localFile(root,name);
  required(fs.statSync(file).size<=limit);
  return fs.readFileSync(file);
};

export function probeIdentity(work){
  const [manifest,mesh]=probeFiles;
  if(!fs.existsSync(localFile(work,manifest)))return null;
  return {manifest:hash(read(work,manifest,128*1024)),mesh:hash(read(work,mesh,64*1024*1024))};
}
const directions=["front","back","right","left","top","bottom"];
function checkReport(r,options,source,raw){
  required(r.schema==="bluedraft.source-probe.v1"&&r.source_binding?.reference_sha256===source&&
    r.source_binding.candidate_sha256===raw&&r.source_binding.frame==="Y-up"&&r.source_binding.pose==="rest");
  required(options.scale_mode===r.scale_mode&&r.units===(r.scale_mode==="relative"?"relative":"mm")&&
    Number.isFinite(r.cell_resolution)&&r.cell_resolution>0&&Number.isFinite(r.sub_cell_uncertainty)&&r.sub_cell_uncertainty>=0);
  required(r.views?.length===options.views.length&&r.slices?.length===(options.slices?.length||0));
  for(const axis of directions)required(options.views.includes(axis)===r.views.some(v=>v.view===axis));
  for(const arr of [r.translation,r.thickness_delta]){
    required(Array.isArray(arr)&&arr.length===3&&arr.every(v=>v===null||Number.isFinite(v)));
    if(r.views.length===1){
      const i=Math.floor(directions.indexOf(r.views[0].view)/2);
      required(arr[[2,0,1][i]]===null);
    }
  }
  for(const view of r.views){
    const size=options.resolution??128;
    required(view.grid.width===size&&view.grid.height===size&&["measured","partial","unknown"].includes(view.status));
    const counts={common:0,reference_only:0,candidate_only:0,unknown:0,background:0};
    for(const [k,n] of view.visibility_rle){
      required(Object.hasOwn(counts,k)&&Number.isSafeInteger(n)&&n>0);
      counts[k]+=n;
    }
    required(Object.entries(counts).every(([k,n])=>view[k]===n)&&Object.values(counts).reduce((a,b)=>a+b,0)===size*size);
  }
  for(const [i,s] of r.slices.entries()){
    const spec=options.slices[i];
    required(["axis","at","scan_axis","scan_at"].every(k=>s[k]===spec[k])&&
      ["measured","partial","unknown"].includes(s.status)&&s.visibility_supported===(s.status==="measured"));
    for(const spans of [s.reference_intervals,s.candidate_intervals]){
      required(Array.isArray(spans)&&spans.every((p,j)=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&
        p[0]<=p[1]&&(!j||spans[j-1][1]<=p[0])));
    }
  }
  required(Array.isArray(r.peaks)&&r.peaks.length<=(options.max_peaks??8));
}
export async function probeSource({work,bin,rawPath,rawHash,signal}){
  if(!fs.existsSync(localFile(work,probeFiles[0])))return null;
  let tmp;
  try{
    const identity=probeIdentity(work);
    const meta=JSON.parse(read(work,probeFiles[0],128*1024));
    required(meta.schema==="bluedraft.registered-source.v1"&&meta.frame==="Y-up"&&meta.pose==="rest"&&
      meta.reference_sha256===identity.mesh&&bin&&rawPath);
    const options=meta.options;
    required(Array.isArray(options.views)&&options.views.length>0&&options.views.every(v=>directions.includes(v)));
    tmp=fs.mkdtempSync(path.join(os.tmpdir(),"bd-probe-"));
    const optionPath=path.join(tmp,"options.json");
    fs.writeFileSync(optionPath,JSON.stringify(options),{mode:0o600});
    const output=await runTool(bin,["source-probe",localFile(work,probeFiles[1]),localFile(work,rawPath),"--options",optionPath],
      tmp,signal??new AbortController().signal,"",30000);
    const r=JSON.parse(output);
    checkReport(r,options,identity.mesh,rawHash);
    required(JSON.stringify(probeIdentity(work))===JSON.stringify(identity)&&hash(read(work,rawPath,64*1024*1024))===rawHash);
    const unknown=r.views.some(v=>v.status==="unknown"||!v.common);
    const measured=r.views.every(v=>v.status==="measured")&&r.translation.every(Number.isFinite)&&
      r.thickness_delta.every(Number.isFinite)&&!r.warnings.length;
    // The prompt only sees four sections. Preserve all requested witnesses
    // for verification, including the ones beyond that display limit.
    const coverage=r.slices.map(s=>({
      status:s.status,reference:s.reference_intervals.length,candidate:s.candidate_intervals.length,
      delta:s.exact_span_delta
    }));
    return {identity,reportHash:hash(output),coverage,summary:{
      status:unknown?"unknown":measured?"measured":"partial",units:r.units,cell:r.cell_resolution,
      uncertainty:r.sub_cell_uncertainty,translation:r.translation,thickness:r.thickness_delta,
      maxLocalResidual:r.max_local_residual,peaks:r.peaks.slice(0,5),
      views:r.views.map(({view,common,unknown,reference_only,candidate_only,status,raw_silhouette_mismatch_cells})=>
        ({view,common,unknown,reference_only,candidate_only,status,raw_silhouette_mismatch_cells})),
      sectionCount:coverage.length,sections:r.slices.slice(0,4).map(s=>({axis:s.axis,at:s.at,scan_axis:s.scan_axis,scan_at:s.scan_at,
        supported:s.visibility_supported,status:s.status,
        reference:s.reference_intervals.slice(0,8),candidate:s.candidate_intervals.slice(0,8),
        clipped:s.reference_intervals.length>8||s.candidate_intervals.length>8})),
      warnings:r.warnings.slice(0,4),advisory:true}};
  }catch(e){
    signal?.throwIfAborted();
    return {summary:{status:"unknown",advisory:true,warnings:["Check the registered GLB, its revision and the installed source-probe tool."]}};
  }finally{if(tmp)fs.rmSync(tmp,{recursive:true,force:true})}
}

// A comparison cannot invent a target or waive any native check. A measured
// regression or losing previously registered coverage vetoes automatic repair.
export function preservesProbe(prior,next){
  if(!prior&&!next)return true;
  if(!prior?.reportHash||!next?.reportHash||JSON.stringify(prior.identity)!==JSON.stringify(next.identity))return false;
  const a=prior.summary,b=next.summary;
  if(a.status==="unknown"||b.status==="unknown"||a.units!==b.units||a.status==="measured"&&b.status!=="measured")return false;
  const noise=Math.max(a.cell,b.cell,a.uncertainty,b.uncertainty);
  const worse=(v,w,k=1)=>Number.isFinite(v)&&(!Number.isFinite(w)||Math.abs(w)>Math.abs(v)+k*noise);
  if(a.translation.some((x,i)=>worse(x,b.translation[i]))||a.thickness.some((x,i)=>worse(x,b.thickness[i],2))||
     worse(a.maxLocalResidual,b.maxLocalResidual))return false;
  const rank={unknown:0,partial:1,measured:2};
  if(!prior.coverage||prior.coverage.length!==next.coverage?.length||prior.coverage.some((s,i)=>{
    const w=next.coverage[i];
    return !w||!(rank[w.status]>=rank[s.status])||w.reference!==s.reference||
      (s.status==="measured"&&(Math.abs(w.candidate-w.reference)>Math.abs(s.candidate-s.reference)||
        (Number.isFinite(s.delta)&&(!Number.isFinite(w.delta)||Math.abs(w.delta)>Math.abs(s.delta)+1e-4))));
  }))return false;
  return a.views.every(v=>{
    const w=b.views.find(row=>row.view===v.view);
    return w&&rank[w.status]>=rank[v.status]&&w.common>0&&w.unknown<=v.unknown+1&&
      w.raw_silhouette_mismatch_cells<=v.raw_silhouette_mismatch_cells+1;
  });
}
