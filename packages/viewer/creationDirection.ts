import {Box3,Vector3,type Mesh,type Material,type MeshStandardMaterial} from "three";
import {planCreation,type CreationRelation} from "@bluedraft/brain/creation-plan.mjs";
import {matchMesh} from "./kinematics.ts";
import {sweep,ramp,sat} from "./creationMotion.ts";
import {selectDetail,type Feature} from "./creationDetail.ts";
import type {SolvedBlueprint} from "../../src/types.ts";

type Item=Feature&{mesh:Mesh;original:Material|Material[]};
type Port={id:string;part_id:string;partner_port?:string};
type Source=SolvedBlueprint&{ports?:Port[];relations?:CreationRelation[]};

// Match a component path before considering a leaf. GLTFLoader may put the
// original name on the parent of a multi-material node. Keep repeated parts
// distinct even if their leaf name is shared.
export function creationDirection(items:Item[],bounds:Box3,bp:Source|null){
  if(!items.length||items.length>8192||bounds.isEmpty())return;
  const parts=bp?.parts||[];
  const byPath=new Map(parts.map(p=>[p.instance_path||p.id,p]));
  const unique=new Map<string,string|null>();
  for(const p of parts)unique.set(p.id,unique.has(p.id)?null:p.instance_path||p.id);
  const resolve=(s:string)=>byPath.has(s)?s:unique.get(s);
  const drivers=new Map<string,string>();
  for(const j of bp?.joints||[])for(const id of j.part_ids||[])drivers.set(id,j.id);
  const parents=new Map((bp?.joints||[]).map(j=>[j.id,j.parent_joint]));
  const floor=new Set((bp?.constraints||[]).filter(c=>c.kind==="grounded"&&c.passed)
    .map(c=>/^grounded\(([^, )]+)/.exec(c.summary)?.[1]));
  const facts=items.map((item,i)=>{
    const mesh=item.mesh;
    const name=String(mesh.userData.name||mesh.name||"");
    const parent=String(mesh.parent?.userData.name||mesh.parent?.name||"");
    const path=name.replaceAll("__","/");
    const exact=resolve(path)||resolve(parent.replaceAll("__","/"));
    const key=exact||resolve(matchMesh(parts,name,mesh).partId);
    const definition=key?byPath.get(key):undefined;
    const id=key||path||"mesh "+(i+1);
    const top=id.split("/")[0];
    const family=top!==id?top:definition?.parent||undefined;
    const mat=(Array.isArray(item.original)?item.original[0]:item.original) as MeshStandardMaterial;
    const joint=drivers.get(id)||drivers.get(definition?.id||"")||drivers.get(top);
    return {id,family,layer:definition?.layer,role:definition?.role,label:definition?.label,
      joint,parentJoint:parents.get(joint||"")||undefined,
      material:[mat?.name,definition?.material_class].filter(Boolean).join(" "),metalness:mat?.metalnessMap?undefined:mat?.metalness,
      grounded:floor.has(id),lo:item.bounds.min.toArray(),hi:item.bounds.max.toArray()};
  });
  const relations:CreationRelation[]=[];
  const add=(kind:string,from:string,to:string)=>{
    const a=resolve(from),b=resolve(to);
    if(a&&b&&a!==b)relations.push({kind,from:a,to:b});
  };
  for(const rel of bp?.relations||[])add(rel.kind,rel.from,rel.to);
  const ports=new Map((bp?.ports||[]).map(p=>[p.id,p]));
  for(const p of parts){
    const port=ports.get((p as typeof p & {mount_port?:string}).mount_port||"");
    if(!port)continue;
    const host=port.part_id===p.id?ports.get(port.partner_port||""):port;
    if(host)add("mounted_on",p.instance_path||p.id,host.part_id);
  }
  const plan=planCreation({parts:facts,relations});
  if(!plan)return;
  const byId=new Map(plan.cues.map(c=>[c.id,c]));
  const boxes=new Map<string,Box3>();
  for(const [i,p] of facts.entries()){
    if(!boxes.has(p.id))boxes.set(p.id,new Box3());
    boxes.get(p.id)!.union(items[i].bounds);
  }
  const pieces=facts.map((p,i)=>{
    const cue=byId.get(p.id)!,world=boxes.get(p.id)!;
    return {cue,form:sweep(items[i].bounds,world,cue.direction==="across"),coat:sweep(items[i].bounds,world,true)};
  });
  // The Brain nominates a detail. The renderer gets the final vote on
  // line of sight so that a hidden internal part cannot fill the frame.
  let focus:Item|undefined;
  for(const id of plan.shots){
    const candidates=new Set(items.filter((_,i)=>facts[i].id===id).map(i=>i.mesh));
    focus=selectDetail(items,bounds,new Set(),candidates);
    if(focus)break;
  }
  const focusIndex=focus?items.indexOf(focus):-1;
  const target=pieces[focusIndex]?.cue;
  const aim=target?Math.max(.34,Math.min(.79,(target.start+target.end)/2)):.56;
  const focusBounds=focus?.bounds.clone();
  if(focusBounds&&focus){
    const span=bounds.getSize(new Vector3()).length();
    focusBounds.expandByScalar(Math.min(.038*span,.22*focus.size));
  }
  function cueAt(t:number){
    let best=plan!.cues[0],score=-Infinity;
    for(const c of plan!.cues){
      const distance=Math.abs(t-(c.start+c.end)*.5);
      const value=-distance/Math.max(.1,c.end-c.start);
      if(value>score){best=c;score=value}
    }
    return best;
  }
  function caption(t:number,chapter:number){
    const c=cueAt(t);
    const noun=plan!.cues.length<=6?c.name:c.group;
    if(chapter===4)return c.surface?c.surface+" · "+noun:"Finishing · "+noun;
    return (chapter===2?"Drawing":"Forming")+" · "+noun;
  }
  function pose(t:number){
    const ink=sat(t/.826);
    const turn=ramp(.755,1,t);
    return {ink,turn,tilt:turn,exposure:1,close:0,label:ink<1?caption(ink,2):"From drawing to form"};
  }
  function closeUp(t:number){
    return ramp(Math.max(0,aim-.37),aim-.045,t)*(1-ramp(aim+.076,Math.min(.996,aim+.40),t));
  }
  return {plan,pose,caption,focus,focusIndex,focusBounds,closeUp,pieces};
}
export type Direction=NonNullable<ReturnType<typeof creationDirection>>;
