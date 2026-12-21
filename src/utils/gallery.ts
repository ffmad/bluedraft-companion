import { shallowReactive, type ObjectDirective } from "vue";
import { cover as catalogCover, rev, title, recentModels, nextBuildStep, type Asset } from "./projectSpace";
import type { ProjectSummary } from "../types";

// Missing covers are filled only for visible cards. Keep the render cache in this
// window, independent of the source files and the project revision history.
const previews = shallowReactive(new Map<string,string>());
const key = (p:ProjectSummary) => JSON.stringify([p.id, rev(p), p.primaryGlbUrl, p.primaryGlbMtimeMs||p.updatedAtMs]);

export function galleryCover(p:ProjectSummary) {
  return previews.get(key(p)) || catalogCover(p);
}
export function rememberPreview(p:ProjectSummary, source:HTMLCanvasElement) {
  if(!source.width || !source.height)return;
  const frame=document.createElement("canvas");
  frame.width=840; frame.height=560;
  const ctx=frame.getContext("2d",{willReadFrequently:true});
  if(!ctx)return;
  ctx.drawImage(source,0,0,840,560);
  const center = ctx.getImageData(420,280,1,1).data;
  if (!center[3]) return;
  const jpeg=frame.toDataURL("image/jpeg",.9);
  if(!jpeg.startsWith("data:image/jpeg"))return;
  if(previews.size>=48)previews.delete(previews.keys().next().value!);
  previews.set(key(p),jpeg);
}
export function galleryTitle(p:ProjectSummary) {
  const full=title(p);
  // Shorten only titles copied verbatim from a long brief. Keep user names intact.
  if (full.length<=26 || !p.notes?.toLowerCase().startsWith(full.toLowerCase())) return full;
  const label=full.replace(/^(?:please )?(?:make|create|recreate|build|design|model) (?:me )?(?:an? )?/i,"")
    .split(/ (?:as an? |based on |using |from (?:the|this) )/i)[0].trim();
  return label?label.charAt(0).toUpperCase()+label.slice(1):full;
}
// Display labels belong to the list, not to the source or the iteration log.
// Keep user-chosen names first, and distinguish collisions by stable project ID.
export function namedLibrary(models:ProjectSummary[]) {
  const items=models.map(p=>({p,label:galleryTitle(p),sort:p.series?.projectId||p.id}));
  const identity=(s:string)=>s.normalize("NFKC").trim().toLowerCase();
  const reserved=new Set(items.map(({label})=>identity(label)));
  const used=new Set<string>();
  const names=new Map<string,string>();
  const derived=(row:typeof items[number])=>Number(row.label!==title(row.p));
  for(const item of [...items].sort((a,b)=>derived(a)-derived(b)||a.sort.localeCompare(b.sort))){
    let label=item.label,n=1;
    if(used.has(identity(label))){
      do{label=item.label+" ("+(++n)+")"}while(used.has(identity(label))||reserved.has(identity(label)));
    }
    used.add(identity(label));names.set(item.p.id,label);
  }
  return models.map(p=>names.get(p.id)===title(p)?p:{...p,displayName:names.get(p.id)});
}

export function recentGallery(models:Asset[]){
  let history:unknown;
  try { history=JSON.parse(localStorage.getItem("bd:recent-models") || "[]"); } catch {}
  return recentModels(models,history).filter(({build})=>!nextBuildStep(build));
}

// Render one on-screen legacy build at a time. Only read self-contained local
// models. Scrolling away, changing revisions or leaving cancels the queued work.
type Ticket={allowBaked:boolean;model:ProjectSummary;id:string;visible:boolean};
const cards=new Map<Element,Ticket>();
let observer:IntersectionObserver|undefined;
let active:{id:string;controller:AbortController}|undefined;
const unavailable=new Set<string>();
function desired(ticket:Ticket){
  const p=ticket.model,url=catalogCover(p);
  // A product may already have a baked model while its other styles are building.
  const built=ticket.allowBaked && /_baked\.glb$/i.test(p.primaryGlbUrl||"");
  return !!p.primaryGlbUrl && (built||!p.pipeline?.active) && !p.archived && !p.tags?.includes("environment") &&
    (built||!nextBuildStep(p)) && !previews.has(ticket.id) && !unavailable.has(ticket.id) &&
    (!url||/\/refs\/|\.svg(?:\?|$)|(?:sheet|4view|contact)[-_.]/i.test(url));
}
function schedule(){
  if(active){
    if(![...cards.values()].some(t=>t.visible && t.id===active!.id))active.controller.abort();
    return;
  }
  const ticket=[...cards.values()].find(t=>t.visible && desired(t));
  if(!ticket||document.hidden)return;
  const controller=new AbortController(),{signal}=controller;
  active={id:ticket.id,controller};
  void (async()=>{
    try{
      const p=ticket.model;
      const url=new URL(p.primaryGlbUrl!,location.origin);
      if(url.origin!==location.origin || !url.pathname.startsWith("/api/file/") || (p.primaryGlbSizeKb||0)>65536)throw Error();
      url.searchParams.set("web","1");url.searchParams.set("maxTex","768");
      url.searchParams.set("v","4");url.searchParams.set("t",String(p.primaryGlbMtimeMs||0));
      const [{createBooth},response]=await Promise.all([import("./studioCapture"),fetch(url,{signal,redirect:"error"})]);
      if(!response.ok || Number(response.headers.get("content-length"))>64*1024*1024)throw Error();
      const canvas=document.createElement("canvas");
      const scene=await createBooth(canvas,await response.arrayBuffer(),signal);
      try {
        signal.throwIfAborted();
        scene.draw({pan:32,tilt:26,zoom:.88,lamp:{angle:0,power:1,elevation:49},background:"Paper"},840,560);
        rememberPreview(p,canvas);
        if(!previews.has(ticket.id))unavailable.add(ticket.id);
      } finally {scene.dispose()}
    } catch{if(!signal.aborted)unavailable.add(ticket.id)}
    finally{active=undefined;window.setTimeout(schedule,75)}
  })();
}
function register(el:Element,model?:ProjectSummary,allowBaked=false){
  if(!model){observer?.unobserve(el);cards.delete(el);schedule();return}
  if(!(navigator as Navigator & {gpu?: unknown}).gpu || !window.IntersectionObserver ||
     (navigator as Navigator & {connection?:{saveData:boolean}}).connection?.saveData)return;
  const id=key(model);
  if(cards.get(el)?.id===id)return;
  observer?.unobserve(el);cards.delete(el);
  const t={model,id,visible:false,allowBaked};
  if(!desired(t)){schedule();return}
  if(!observer){
    document.addEventListener("visibilitychange",schedule);
    observer=new IntersectionObserver(changes=>{
      for(const entry of changes){
        const ticket=cards.get(entry.target);
        if(ticket)ticket.visible=entry.isIntersecting;
      }
      schedule();
    });
  }
  cards.set(el,t);observer.observe(el);
}
export const vModelCover:ObjectDirective<HTMLElement,ProjectSummary|undefined>={
  mounted(el,{value,arg}){register(el,value,arg==='built')},
  updated(el,{value,arg}){register(el,value,arg==='built')},
  beforeUnmount(el){
    cards.delete(el);observer?.unobserve(el);
    if(!cards.size){
      observer?.disconnect();observer=undefined;
      document.removeEventListener("visibilitychange",schedule);
    }
    schedule();
  }
};
