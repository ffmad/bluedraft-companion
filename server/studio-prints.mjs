import {createHash} from "node:crypto";
import {matchesGlob} from "node:path";

// Match Baker's ordered named/inline part styles. A later override can
// replace an earlier map, so only the effective binding is counted.
export function mappedPrints(recipe,ids=Object.keys(recipe.part_styles||{})){
  const entries=Object.entries(recipe.part_styles||{}),out=[];
  for(const part of ids){
    if(typeof part!=="string")continue;
    let map=recipe.styles?.[part]?.base_color_map;
    for(const [pattern,value] of entries){
      if(pattern!==part&&!matchesGlob(part,pattern))continue;
      const style=typeof value==="string"?recipe.styles?.[value]:value;
      if(style&&Object.hasOwn(style,"base_color_map"))map=style.base_color_map;
    }
    if(typeof map==="string"&&map)out.push({part,map});
  }
  return out;
}

// Keep two impressions of the same source distinct. Bind anonymous marks to
// their physical receiving box, never to traversal order or the part alone.
export function printId({part,mode,map,name,at,normal,up,size}){
  const locator=mode==="direct"?["baseColor"]:name?["name",name]:["box",at,normal,up,size];
  return "print_"+createHash("sha256").update(JSON.stringify([part,mode,map,locator])).digest("hex").slice(0,24);
}

// Advice in the shape phase. Only the completed GLB can pass verification.
export function printPlan(recipe,bp){
  const ids=new Set((bp.parts||[]).map(p=>p.id));
  const plan=[];
  for(const decal of recipe.decals||[]){
    if(!decal?.map)continue;
    const area=decal.size?.slice?.(0,2);
    const mm=Array.isArray(area)&&area.length===2&&area.every(v=>Number.isFinite(v)&&v>0)?area.map(n=>Math.round(n*1000)):undefined;
    const span=mm&&Math.max(...mm);
    const pxPerMm=span?(span<=70?14:Math.min(7,Math.max(.5,512/span))):undefined;
    const minPixels=pxPerMm&&Math.ceil(mm[0]*mm[1]*pxPerMm**2);
    plan.push({part:decal.target_part,map:decal.map,mode:"atlas",name:decal.name||"",at:decal.at,normal:decal.normal,up:decal.up,size:decal.size,mm,matched:ids.has(decal.target_part),
      exteriorEstimate:pxPerMm?{pxPerMm:+pxPerMm.toFixed(3),minPixels}:undefined});
  }
  for(const binding of mappedPrints(recipe,ids))plan.push({...binding,mode:"direct",matched:true});
  for(const item of plan)item.id=printId(item);
  const capacity=(recipe.res??recipe.resolution??2048)**2;
  const area=plan.reduce((a,b)=>a+(b.exteriorEstimate?.minPixels||0),0);
  if(!recipe.atlas_groups?.length&&area>capacity&&plan.length)
    plan[0].advice="Projected exterior prints alone may exceed the atlas budget. Use separate mapped surfaces for large graphics. Confirm on the actual bake.";
  return plan;
}
export function checkPhotoBindings(photos,plan){
  const missing=photos.filter(p=>p.startsWith("decals/")&&!plan.some(v=>v.matched&&v.map===p));
  if(missing.length)throw Error("Unbound reference graphics: "+missing.join(", ")+". Bind to real parts with decals[].map and target_part or part_styles and styles.<id>.base_color_map. Preserve the artwork.");
}
