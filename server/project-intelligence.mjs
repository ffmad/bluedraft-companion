import { projectIndex, pinnedUses } from "@bluedraft/brain/project-intelligence.mjs";
import { failed, problems, resolveLink, reviewFor, rev, title, version } from "../src/utils/projectSpace.ts";
import { catalogFor, digest, pinStatus, sameDomain } from "./project-pins.mjs";
import { limitsFor, previewScene } from "./project-compatibility.mjs";

// A historical review alone is not consent to influence another build.
function inspectVersion(group,catalog,row) {
  const {a,v,p,scope}=row, id=v.id;
  const grant=group.conventionGrants?.[digest([a.key,id])];
  let node,proof;
  try {
    node=catalog.pin(id);
    proof=catalog.proof(id);
  } catch { /* absent, busy, unverified and unresolved builds stay visible */ }
  const review=a.decisions && reviewFor(a,v);
  const approved=!!(proof && scope.complete && review?.verdict==="approved" && review.proof===proof &&
    !v.pipeline?.active && !v.openPins && !failed(v) && v.summary && !problems(v).length &&
    p.geoReport?.passed===true && p.texReport?.passed===true && p.mechReport?.passed!==false &&
    [p.geoReport,p.texReport].every(r=>r.glb_sha256===node.glb));
  const authority=approved && grant?.approved===review.at && grant?.proof===proof &&
    grant?.model===id && grant.asset===a.key && grant.category===a.category && sameDomain(scope,grant.scope)
    ? grant.authority : null;
  const links=catalog.links(row);
  return {id,version:version(v),scope,workspace:scope.workspace,approved,authority,granted:!!grant,proof,
    revision:node?.revision??null,buildRevision:rev(v),facts:catalog.facts(id),
    children:links.children,unresolved:node?.reasons.length||links.gaps.length||(!node?1:0)};
}
function projectAssets(group,versions) {
  const out=[];
  for(const a of group.assets) {
    const rows=a.versions.flatMap(v=>versions.has(v.id)?[versions.get(v.id)]:[]);
    if(rows.length)out.push({key:a.key,title:title(a.build),head:a.build.id,category:a.category,versions:rows});
  }
  return out;
}

export function createProjectIntelligence(space,projectMap,models,catalogEpoch) {
  // All mutable material is private to this server and project. Metadata-only
  // changes reuse file digests and unchanged immutable scene projections.
  const projects=new Map();
  const memberships=new WeakMap(), guidanceCatalogs=new WeakMap();
  function scopeCache(group) {
    let entry=projects.get(group.id);
    if(!entry){
      if(projects.size>=8)projects.delete(projects.keys().next().value);
      entry={cache:new Map(),factsCache:new WeakMap(),uses:new WeakMap()};
      projects.set(group.id,entry);
    }
    return entry;
  }
  function index(board,group,id) {
    const entry=scopeCache(group);
    const epoch=catalogEpoch?.(), sceneEpoch=projectMap.epoch?.(group.id);
    const unchanged=!!catalogEpoch && entry.catalog && entry.group===group &&
      entry.epoch===epoch && entry.state===board.state.revision;
    let rebuild=!unchanged;
    if(unchanged){
      entry.catalog.reset();
      // Watchers may miss in-place rewrites. Re-resolve the selected pins,
      // including indirect uses, even on a warm metadata epoch.
      if(id){
        const row=entry.catalog.rows.get(id);
        if(row) {
          const previous=entry.versions.get(id);
          if(inspectVersion(group,entry.catalog,row).revision!==previous?.revision)rebuild=true;
          for(const scene of entry.dependents.get(row.a.key)||[]){
            if(digest(pinStatus(scene.pins,entry.catalog))!==digest(scene.status)){rebuild=true;break}
          }
        }
      }
      if(!rebuild && sceneEpoch!==undefined && entry.sceneEpoch===sceneEpoch)return entry;
    }
    if(rebuild){
      const catalog=catalogFor(group,models(),entry);
      const versions=new Map();
      for(const row of catalog.rows.values())versions.set(row.v.id,inspectVersion(group,catalog,row));
      const assets=projectAssets(group,versions);
      const links=(group.links||[]).map(l=>{
        const {status,source,pinned}=resolveLink(board,l);
        return {status,title:source?title(source.build):"Unresolved source",version:pinned?version(pinned):null};
      });
      Object.assign(entry,{group,epoch,state:board.state.revision,catalog,versions,assets,links});
    }
    const scenes=projectMap.index?projectMap.index(group.id):projectMap.get(group.id);
    const dependents=new Map();
    for(const scene of scenes){
      scene.status=pinStatus(scene.pins,entry.catalog);
      const cached=scene.pins && entry.uses.get(scene.pins);
      const fingerprint=digest(scene.status);
      if(cached?.fingerprint===fingerprint)scene.uses=cached.uses;
      else{
        scene.uses=pinnedUses(scene);
        if(scene.pins)entry.uses.set(scene.pins,{fingerprint,uses:scene.uses});
      }
      for(const family of new Set(scene.uses.map(u=>u.family).filter(Boolean))){
        if(!dependents.has(family))dependents.set(family,[]);
        dependents.get(family).push(scene);
      }
    }
    const graph=projectIndex({id:group.id,assets:entry.assets,scenes,links:entry.links});
    Object.assign(entry,{scenes,graph,sceneEpoch,dependents});
    return entry;
  }
  function guidance(id,owner) {
    if(!owner?.spaceProject)return null;
    const board=space.board();
    let groups=memberships.get(board);
    if(!groups){
      groups=new Map();
      for(const group of board.projects.values())for(const a of group.assets)for(const v of a.versions)
        groups.set(v.id,groups.has(v.id)?null:group);
      memberships.set(board,groups);
    }
    const group=groups.get(id);
    if(!group||group.id!==owner.spaceProject)return null;
    // Guidance is privileged. Rehash the target and actual donors, without
    // reading unrelated GLBs, before every send (including resumed work).
    let catalog=catalogEpoch && guidanceCatalogs.get(group);
    if(!catalog){
      catalog=catalogFor(group,models(),{force:true});
      if(catalogEpoch)guidanceCatalogs.set(group,catalog);
    } else catalog.reset();
    const target=catalog.rows.get(id);
    if(!target||!target.scope.complete||target.scope.workspace!==(owner.workspace||owner.scope)||
      target.scope.edition!==owner.edition||target.scope.branch!==owner.branch||
      (owner.faction&&owner.faction!==target.scope.faction)||(owner.platform&&owner.platform!==target.scope.platform))return null;
    let revision;
    try{revision=catalog.guidanceTarget(id)}catch{return null}
    if(!revision)return null;
    const versions=new Map([[id,{...inspectVersion(group,catalog,target),revision}]]);
    const members=new Set([target.a]);
    for(const grant of Object.values(group.conventionGrants||{})){
      const row=catalog.rows.get(grant.model);
      if(!row||row.a.category!==target.a.category||!sameDomain(row.scope,target.scope))continue;
      const evidence=inspectVersion(group,catalog,row);
      if(evidence.authority&&grant.model!==id){versions.set(grant.model,evidence);members.add(row.a)}
    }
    const result=projectIndex({id:group.id,assets:projectAssets({assets:[...members]},versions)}).guidance(id);
    return result&&{...result,key:digest([result.key,owner.generation??null])};
  }
  function get(q) {
    const board=space.board(),g=board.projects.get(q.get("space"));
    if(!g)return null;
    const id=q.get("model");
    const {graph,catalog,scenes,versions}=index(board,g,id);
    if(!id)return graph.summary;
    const impact=graph.impact(id);
    if(!impact)return null;
    const v=versions.get(id),row=catalog.rows.get(id);
    if(!q.has("scene")){
      const {approved,missing,links,risks,stale,unknown}=graph.summary;
      return {...impact,network:{approved,missing,links,stale,unknown},risks,
        controls:{revision:board.state.revision,asset:row.a.key,revisionId:v.buildRevision,proof:v.proof,
          approved:v.approved,granted:v.granted,enabled:!!v.authority,limits:limitsFor(g,v.scope)}};
    }
    const scene=scenes.find(s=>s.id===q.get("scene")&&String(s.n)===q.get("version"));
    if(!scene||!impact.placements.some(p=>p.id===scene.id))return null;
    const doc=projectMap.get(g.id,scene.id,scene.n);
    const byId=new Map(doc.stage.objects.map(o=>[o.id,o]));
    const rows=[];
    try {
      const preview=previewScene(g,catalog,scene,doc,id);
      for(const item of preview.rows)rows.push({...item,reasons:[...new Set([...item.reasons,...(preview.count?preview.reasons:[])])]});
    } catch {
      for(const o of doc.stage.objects)if(row.a.versions.some(v=>v.id===o.project))rows.push({
        id:o.id,label:o.label,source:o.project,at:o.at,scale:o.scale,yaw:o.yaw,reasons:["Target unavailable"]});
    }
    for(const u of scene.uses)if(u.indirect&&u.family===row.a.key)for(const o of u.instances){
      rows.push({id:o.id,label:byId.get(o.id)?.label,source:u.source,at:o.at,scale:o.scale,yaw:o.yaw,path:o.path,
        pin:u.revision,reasons:["Rebuild the containing assembly before updating",...scene.status.reasons]});
    }
    return rows;
  }
  return {get,guidance};
}
