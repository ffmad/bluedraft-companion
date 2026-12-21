export type Effort={id:string;description?:string;modelId?:string};
export type AvailabilityWindow={
  window:string;remainingPct:number;usedPct:number;exhausted:boolean;resetAt:string|null;
};
export type ModelAvailability={
  scope:"model"|"shared_pool"|"plan";poolId:string|null;poolLabel:string|null;
  state:"available"|"low"|"exhausted"|"unknown";exhausted:boolean;
  remainingPct:number|null;usedPct:number|null;limitingWindow:string|null;
  resetAt:string|null;stale:boolean;windows:AvailabilityWindow[];
};
export type PoolAvailability={
  id:string;label:string;scope:"model"|"shared_pool"|"plan";
  state:"available"|"low"|"exhausted"|"unknown";exhausted:boolean;
  remainingPct:number|null;usedPct:number|null;limitingWindow:string|null;
  resetAt:string|null;windows:AvailabilityWindow[];
};
export type ProviderAvailability={
  schema:string;provider:string;supported:boolean;
  state:"ready"|"unavailable"|"unsupported"|"signedOut";
  reason?:string;stale:boolean;checkedAt:string|null;
  pools:PoolAvailability[];byModel:Record<string,ModelAvailability>;
};
export type DesktopModel={
  id:string;name:string;provider:string;images:boolean;default:boolean;
  efforts:Effort[];defaultEffort?:string;variantGroup?:string;variantEffort?:string
};
export type Choice={provider:string;id:string;effort?:string};

export function formatResetCountdown(resetAt?:string|null,nowMs=Date.now()){
  if(!resetAt)return "";
  const ms=Date.parse(resetAt)-nowMs;
  if(!Number.isFinite(ms)||ms<=0)return "soon";
  const mins=Math.ceil(ms/60000);
  if(mins<60)return `${mins}m`;
  const hrs=Math.floor(mins/60),remM=mins%60;
  if(hrs<24)return remM?`${hrs}h ${remM}m`:`${hrs}h`;
  const days=Math.floor(hrs/24),remH=hrs%24;
  return remH?`${days}d ${remH}h`:`${days}d`;
}

export function availabilityBadge(avail?:ModelAvailability|null){
  if(!avail)return "";
  if(avail.exhausted||avail.state==="exhausted")return "Limit reached";
  if(avail.remainingPct===null||avail.state==="unknown")return "Unknown";
  if(avail.state==="low")return `Low · ${avail.remainingPct}%`;
  return `${avail.remainingPct}% left`;
}

export function availabilityTooltip(avail?:ModelAvailability|null,nowMs=Date.now()){
  if(!avail)return "";
  const scope=avail.scope==="model"?"Model quota":avail.scope==="shared_pool"?`Shared pool (${avail.poolLabel||"pool"})`:"Plan quota";
  const pct=avail.remainingPct===null?"availability unknown":`${avail.remainingPct}% remaining (${avail.usedPct}% used)`;
  const win=avail.limitingWindow?` · ${avail.limitingWindow}`:"";
  const reset=avail.resetAt?` · resets in ${formatResetCountdown(avail.resetAt,nowMs)}`:"";
  const stale=avail.stale?" · saved snapshot (may be outdated)":"";
  return `${scope}: ${pct}${win}${reset}${stale}`;
}

export function effortLabel(id?:string){
  if(!id)return "Auto";
  if(id==="xhigh")return "Extra high";
  return id[0].toUpperCase()+id.slice(1).replace(/[_-]/g," ");
}

// Cursor gives each reasoning level its own model ID. Only group variants that
// actually exist, keeping context and speed variants apart. Never construct a new ID.
export function groupModels(models:DesktopModel[],choice:Choice|null){
  const groups=new Map<string,DesktopModel[]>();
  const keys=new Set(models.map(m=>m.variantGroup).filter(Boolean));
  for(const m of models){
    const key=m.variantGroup||m.id;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(m);
  }
  return [...groups].map(([key,items])=>{
    const first=items[0];
    if(!keys.has(key)){
      if(!first.efforts.length||first.defaultEffort)return first;
      return {...first,efforts:[{id:""},...first.efforts]};
    }
    const current=items.find(row=>choice?.provider===row.provider&&choice.id===row.id)
      ||items.find(row=>row.default)||items.find(row=>row.id===key)
      ||items.find(row=>row.variantEffort==="medium")||first;
    return {
      ...current,default:items.some(row=>row.default),
      name:current.name.replace(/\s+(?:minimal|low|medium|extra high|xhigh|high|max|ultra)(?=\s+fast$|$)/i,""),
      defaultEffort:current.variantEffort,
      efforts:items.map(row=>({id:row.variantEffort||"",modelId:row.id}))
    };
  });
}

export function selectedEffort(model:DesktopModel,choice:Choice|null){
  if(choice?.provider===model.provider&&choice.id===model.id&&choice.effort!==undefined)return choice.effort;
  return model.defaultEffort||"";
}
