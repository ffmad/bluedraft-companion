// Only bounded, normalized facts may pass from local reasoning into provider context.
// A small summary is a navigation aid. The compiler checks the authoritative plan.
import {inspectComponentPlanPage} from "@bluedraft/brain/component-plan.mjs";
const short=v=>typeof v==="string"?v.slice(0,100):undefined;
function* facts(plan){
  for(const section of ["relations","dependencies","interactions","scene_instances","constraints","user_preferences","openings"]){
    let cursor=0;
    do{
      const page=inspectComponentPlanPage(plan,{section,cursor,limit:16});
      if(!page.items?.length)break;
      for(const x of page.items)if(x&&typeof x==="object")yield {section,id:short(x.id),kind:short(x.kind??x.type),
        target:short(x.target??x.part_id),from:short(x.a??x.from),to:short(x.b??x.to),basis:short(x.epistemic_class)};
      cursor=page.nextCursor;
    }while(Number.isSafeInteger(cursor)&&cursor>0);
  }
  for(const rule of plan.hard_rules??[])yield {rule:short(rule.id),kind:short(rule.kind),target:short(rule.target)};
  for(const e of plan.entities??[])yield {
    id:short(e.id),part:short(e.part_id),basis:short(e.epistemic_class),
    size:e.geometry_hint?.size_mm?.slice?.(0,3)?.map?.(Number),support:short(e.physics?.support_surface_id),
    motion:short(e.permitted_movement?.mode),surface:short(e.surfaces?.finish_class),
    wear:e.surfaces?.preserve_wear===true,prints:e.surface_marks?.length||Number(e.surfaces?.preserve_print===true)
  };
}
export function planPage(plan,cursor=0){
  if(!Number.isSafeInteger(cursor)||cursor<0)throw Error("Invalid plan page");
  const result={digest:plan.plan_digest,items:[],next:null};
  let i=0;
  for(const entry of facts(plan)){
    if(i++<cursor)continue;
    result.items.push(entry);
    if(JSON.stringify(result).length>2920){
      result.items.pop();
      if(!result.items.length)throw Error("The plan has an unsupported fact.");
      result.next=i-1;
      break;
    }
  }
  return result;
}
export function enforceStudioRules(plan,bp,prints){
  if(!plan?.hard_rules?.length)return;
  const failed=[];
  for(const rule of plan.hard_rules){
    const entities=plan.entities.filter(e=>e.id===rule.target||e.part_id===rule.target);
    const id=entities[0]?.part_id||rule.target;
    const parts=(bp.parts||[]).filter(p=>p.id===id);
    const inMotion=(bp.joints||[]).filter(j=>(j.part_ids||j.parts||[]).includes(id));
    let valid=entities.length<=1&&parts.length===1;
    switch(rule.kind){
      case "require_part":case "preserve_part":break;
      case "preserve_print":valid&&=prints?.some(p=>p.part===id&&p.matched);break;
      case "fixed":valid&&=!inMotion.length;break;
      case "require_joint":valid&&=inMotion.some(j=>j.kind===rule.spec?.kind);break;
      case "size_mm":{
        const factor={mm:1,cm:10,m:1000}[String(bp.units).toLowerCase()];
        const expected=rule.spec?.size_mm;
        const actual=parts[0]?.size;
        valid&&=!!factor&&expected?.length===3&&actual?.length===3&&expected.every((x,i)=>
          Number.isFinite(x)&&Number.isFinite(actual[i])&&Math.abs(actual[i]*factor-x)<=.01);
        break;
      }
      default:valid=false; // User review is required for unsupported obligations.
    }
    if(!valid)failed.push(short(rule.id));
  }
  if(failed.length)throw Error("Protected design requirements need review: "+failed.slice(0,8).join(", "));
}
