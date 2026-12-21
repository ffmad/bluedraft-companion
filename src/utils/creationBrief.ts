import type {ProjectManifest} from "../types";
import {pinned,type Asset,type Beat,type Opening} from "./creationTrack.ts";

export type PlatePhoto={asset:Asset;label:string;hero:boolean};
const title=(v:unknown)=>typeof v==="string" && v!=="unknown"?v.trim().slice(0,85):"";

// Older recordings pinned only one photo. Additional views can be recovered
// only from the current declared brief, bound to the same hero and SHA-256.
// When inspecting history we use strictly the recorded revision.
export function openingFor(p:ProjectManifest,beat:Beat,history=false){
  const saved=beat.evidence?.intake;
  const current=history?undefined:p.creationIntake;
  const source=beat.source;
  const fallback=current&&(!source&&!current.views?.length||
    source?.hash&&current.views?.some(v=>v?.hash===source.hash))?current:undefined;
  const brief:Opening|undefined=saved??fallback;
  const photos:PlatePhoto[]=[];
  const views=Array.isArray(brief?.views)?brief.views.slice(0,4):[];
  if(source){
    const hero=views.find(v=>v?.hash===source.hash);
    photos.push({asset:source,hero:true,label:title(hero?.label)||title(hero?.view)||"Reference"});
    for(const v of (hero?views:[])){
      if(!v || !/^[a-f0-9]{64}$/.test(v.hash)||photos.some(f=>f.asset.hash===v.hash))continue;
      const entry=!saved&&v.file?p.refs?.find(r=>r.name===v.file&&r.kind!=="debug"):undefined;
      const asset=saved&&v.relPath?pinned(p.id,{hash:v.hash,relPath:v.relPath},"view"):
        entry?{url:entry.url,hash:v.hash,role:"brief reference"}:undefined;
      if(asset)photos.push({asset,hero:false,label:title(v.label)||title(v.view)||"Reference"});
    }
  }
  const scope=brief?.scope||{};
  const idea=typeof brief?.idea==="string"?brief.idea.trim():"";
  const [lead,...rest]=idea.split(/(?<=[.!?。])\s+/u);
  const settings=[
    scope.photoTarget==="scene"?"Whole scene":scope.photoTarget==="subject"?"Single subject":scope.photoTarget==="style"?"Style reference":"",
    scope.detail==="hero"?"Fine detail":scope.detail==="blockout"?"Blockout":"",
    scope.motion==="movable"?"Moving parts":scope.motion==="fixed"?"Static":"",
    scope.scale==="measured"&&Number.isFinite(scope.length)?[scope.measurement,scope.length,scope.unit].join(" "):scope.scale==="relative"?"Relative scale":"",
    scope.finish==="observed"?"Keep wear":scope.finish==="clean"?"Clean finish":""
  ].filter(Boolean);
  return {lead,rest:rest.join(" "),settings,photos,recorded:!!saved};
}
