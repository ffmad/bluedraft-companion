import {computed,shallowRef,watch} from "vue";
import type {PlatePhoto} from "./creationBrief";
import {checkedBytes} from "./creationTrack";

type View={url:string;ratio:number};
export function useCreationPhotos(entries:()=>PlatePhoto[],heroUrl:()=>string,heroRatio:()=>number=()=>1){
  const failed=shallowRef<Record<string,boolean>>({});
  const extras=shallowRef<Record<string,View>>({});
  const key=computed(()=>entries().map(p=>p.asset.hash||p.asset.url).join("|"));
  watch(key,(_,__,invalidate)=>{
    const ac=new AbortController();
    const owned:string[]=[];
    extras.value={};failed.value={};
    invalidate(()=>{ac.abort();for(const u of owned)URL.revokeObjectURL(u)});
    for(const {hero,asset} of entries()){
      if(hero||!asset.hash)continue;
      void checkedBytes(asset,ac.signal).then(async bytes=>{
        if(ac.signal.aborted)return;
        const url=URL.createObjectURL(new Blob([bytes]));
        owned.push(url);
        const img=new Image();img.src=url;await img.decode();
        if(!ac.signal.aborted)extras.value={...extras.value,[asset.hash!]:{url,ratio:img.naturalWidth/img.naturalHeight}};
      }).catch(()=>{if(!ac.signal.aborted)failed.value={...failed.value,[asset.hash!]:true}}); // Never replace the source with a missing or changed view.
    }
  },{immediate:true});
  const photos=computed(()=>entries().map(p=>({...p,unavailable:!!failed.value[p.asset.hash||""],...(p.hero?{url:heroUrl(),ratio:heroRatio()}:extras.value[p.asset.hash||""])})));
  return {key,photos};
}
