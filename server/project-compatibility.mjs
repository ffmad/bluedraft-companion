import { buildIssues, compareBlueprints, placementImpact, sceneCosts } from "@bluedraft/brain/project-intelligence.mjs";
import { failed, problems, reviewFor } from "../src/utils/projectSpace.ts";
import { digest, domain, pinStatus, sameDomain } from "./project-pins.mjs";

export function limitsFor(group,scope) {
  return scope && group.sceneLimits?.[digest(domain(scope))] || {};
}
function budgetEntries(doc, catalog, family, target) {
  return doc.stage.objects.map(o=>{
    try {
      const node=family?.has(o.project)&&o.project!==target?.id ? target : catalog.pin(o.project,o.asset);
      const f=catalog.facts(node.id);
      const bound=node.primary && (!f.geometry||f.geometry===node.glb) && (!f.texture||f.texture===node.glb);
      return {facts:bound?f:null, glb:node.glb};
    } catch {return {}}
  });
}

// Used by both the read-only inspector and the guarded scene transaction.
// Only direct occurrences may change. Child changes require a rebuilt assembly.
export function previewScene(group, catalog, scene, doc, id) {
  const targetRow=catalog.rows.get(id);
  const target=targetRow&&catalog.pin(id);
  if(!target)throw Object.assign(new Error("Target unavailable."),{status:409});
  const {a,v,p}=targetRow;
  const family=new Set(a.versions.map(v=>v.id));
  const blockers=new Set(),warnings=new Set(),rows=[],changes=new Map(),dimensions=new Map();
  const status=pinStatus(scene.pins,catalog);
  const facts=catalog.facts(id);
  const shapeChanged=new Set();
  const selected=doc.stage.objects.filter(o=>family.has(o.project)&&o.project!==id);
  if(scene.locked)blockers.add("Unlock this scene before updating");
  for(const r of status.reasons)blockers.add(r);
  if(scene.pins && scene.pins.document!==digest(doc))blockers.add("Scene and saved pins differ");
  if(!target.scope.complete||!sameDomain(target.scope,scene.pins?.scope))blockers.add("Missing or different workspace, edition, branch, faction or platform");
  for(const reason of target.reasons)blockers.add(reason);
  for(const reason of buildIssues(facts))blockers.add(reason);
  if((facts.geometry&&facts.geometry!==target.glb)||(facts.texture&&facts.texture!==target.glb))
    blockers.add("Verification reports refer to different geometry");
  if(facts.joints.length && facts.geometry!==target.glb)blockers.add("Motion sweep lacks a current geometry binding");
  if(failed(v)||v.openPins||reviewFor({...a,decisions:a.decisions||[]},v)?.verdict==="changes"||
     (v.summary&&problems(v).length)||p.geoReport?.passed===false||p.texReport?.passed===false||p.blueprint?.passed===false)
    blockers.add("Failed verification or unresolved review");
  const limits=limitsFor(group,target.scope);
  const before=sceneCosts(budgetEntries(doc,catalog),limits);
  const after=sceneCosts(budgetEntries(doc,catalog,family,target),limits);
  for(const reason of after.reasons)blockers.add(reason);
  const items=doc.stage.objects.map(o=>{
    const row=catalog.rows.get(o.project);
    if(!row||row.primary?.name!==o.asset||status.state!=="current")return {...o,center:false};
    if(!dimensions.has(o.project))dimensions.set(o.project,catalog.facts(o.project).dimensions);
    return o;
  });
  dimensions.set(id,facts.dimensions);
  const footprints=placementImpact(items,family,id,dimensions);
  const byInstance=new Map(scene.pins?.instances.map(o=>[o.id,o]));
  for(const o of doc.stage.objects){
    if(!family.has(o.project))continue;
    const reasons=[],prior=catalog.rows.get(o.project);
    if(o.project!==id){
      if(!prior||prior.primary?.name!==o.asset||o.clip||o.ride||o.opening||
        doc.stage.views?.some(view=>view.blocking?.clips?.some(c=>c.actor===o.id)||view.blocking?.travel?.actor===o.id))
        reasons.push("Custom file or motion binding requires individual review");
      if(!sameDomain(prior?.scope,target.scope))reasons.push("Different model scope");
      if(!changes.has(o.project)){
        const old=catalog.facts(o.project);
        const diff=compareBlueprints(old,facts);
        const risks=buildIssues(old);
        if(diff.some(c=>c.type==="envelope"||c.type==="part"&&c.fields.some(k=>["added","removed","pos","orientation","shape","size"].includes(k))))
          shapeChanged.add(o.project);
        if(!old.parts.length||!facts.parts.length||!old.dimensions||!facts.dimensions)
          risks.push("Incomplete blueprint or dimensions");
        for(const c of diff){
          if(["motion","sequence","connector"].includes(c.type)||
             (c.type==="part"&&c.fields.some(k=>["removed","ambiguous","mount"].includes(k))))
            risks.push(c.type+" · "+c.id+" · "+c.fields.join(", "));
          if(c.type==="envelope"){
            warnings.add("Envelope size changed");
            if(old.dimensions?.[1]!==facts.dimensions?.[1])risks.push("Vertical clearance requires individual review");
          }
          if(c.type==="lod")warnings.add("LOD geometry or transition changed");
        }
        if(old.lods.some(level=>!facts.lods.some(next=>level.level===next.level)))risks.push("Missing LOD");
        for(const key of ["tris","draws","vram"])if(old[key]!=null&&facts[key]==null)risks.push("Missing "+key+" evidence");
        if(prior && prior.primary){
          try {
            const oldPin=catalog.pin(o.project);
            if(digest([oldPin.edges,oldPin.localBindings])!==digest([target.edges,target.localBindings]))risks.push("Assembly bindings changed");
          } catch {risks.push("Old assembly unavailable")}
        }
        changes.set(o.project,risks);
      }
      reasons.push(...changes.get(o.project));
      const report=footprints.get(o.id);
      if(!dimensions.get(o.project)||!o.center||o.align||report?.incomplete||report?.unknown&&shapeChanged.has(o.project))
        reasons.push("Footprint or neighboring placement requires individual review");
      else if(report?.unknown)warnings.add("Some neighbors lack comparable footprints. The declared footprint is unchanged.");
      for(const w of report?.warnings||[])reasons.push("Check "+w.other+" · projected overlap +"+w.extraMm+" mm");
      for(const reason of reasons)blockers.add(reason);
    }
    const pin=byInstance.get(o.id);
    rows.push({id:o.id,label:o.label,source:o.project,at:o.at,scale:o.scale,yaw:o.yaw,
      pin:pin?.revisionPin,clip:o.clip,ride:o.ride?.path,reasons:[...new Set([...status.reasons,...reasons])]});
  }
  if(!selected.length)blockers.add("No direct version change in this scene");
  return {id:scene.id,n:scene.n,count:selected.length,blocked:blockers.size>0,reasons:[...blockers],
    warnings:[...warnings],before:before.totals,after:after.totals,limits,rows};
}
