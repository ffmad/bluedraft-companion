import {computed,ref,onBeforeUnmount,onMounted,reactive} from "vue";
import {tr} from "../i18n";

import {groupModels,selectedEffort,type DesktopModel,type Choice,type ProviderAvailability} from "./modelOptions";
type App={name:string;icon:string};
type Listing={
  provider:string;providers:string[];legacy?:string[];models:DesktopModel[];preferred?:string;choice:Choice|null;
  state:"ready"|"missing"|"signedOut"|"unavailable";signingIn:string;cached?:boolean;installVersion?:string;update?:{from:string;to:string};
  loadingUsage?:boolean;availability?:ProviderAvailability
};
const host=()=> (window as any).webkit?.messageHandlers;
const endpoint="/api/desktop/models";
const headers={"X-BlueDraft-Build":"1"};
async function post(params:Record<string,string>){
  const res=await fetch(endpoint+"?"+new URLSearchParams(params),{method:"POST",headers});
  if(!res.ok)throw Error((await res.json()).error);
}

export function useDesktopModels(auto=true){
  const hostBrowser=["localhost","127.0.0.1","[::1]"].includes(location.hostname);
  const viaServe=location.protocol==="https:"&&location.hostname.endsWith(".ts.net");
  const local=ref(hostBrowser||viaServe);
  const nativeKey=!!host()?.blueDraft;
  const state=reactive({
    apps:[] as App[],providers:[] as string[],legacy:[] as string[],listings:{} as Record<string,Listing>,
    choice:null as Choice|null,initializing:local.value,pending:"",saving:false,signingIn:"",installing:"",error:""
  });
  let poll=0,epoch=0,disposed=false;
  const provider=computed(()=>state.choice?.provider||"");
  const group=(name:string)=>state.legacy.includes(name)?"Grok Build":name;
  const options=(name:string)=>groupModels(state.listings[name]?.models||[],state.choice);
  const model=computed(()=>options(provider.value).find(m=>m.id===state.choice?.id));
  const effort=computed(()=>model.value?selectedEffort(model.value,state.choice):"");
  const invalidEffort=computed(()=>!!effort.value&&!model.value?.efforts.some(item=>item.id===effort.value));
  const icon=(name:string)=>state.apps.find(a=>a.name===group(name))?.icon;
  const availability=(prov:string,modelId?:string)=>{
    const avail=state.listings[prov]?.availability;
    if(!avail?.supported)return null;
    if(modelId)return avail.byModel?.[modelId]??null;
    return avail;
  };
  // Discovery and usage have different latency. Show validated model choices
  // immediately, and update quotas only on the listing that requested them.
  async function loadUsage(listing:Listing,force=false){
    if(listing.loadingUsage||listing.state!=="ready"||listing.availability?.supported===false)return;
    if(!force&&listing.availability?.checkedAt&&Date.now()-Date.parse(listing.availability.checkedAt)<60000)return;
    listing.loadingUsage=true;
    try{
      const qs=new URLSearchParams({provider:listing.provider,usage:"only"});
      if(force)qs.set("refresh","1");
      const res=await fetch(endpoint+"?"+qs,{headers,cache:"no-store"});
      if(!res.ok)throw Error();
      const result=await res.json();
      if(!disposed)listing.availability=result.availability||undefined;
    }catch{
      listing.availability=undefined;
    }finally{
      listing.loadingUsage=false;
    }
  }
  async function refresh(which="",force=false){
    if(!local.value||(!force&&which&&state.pending===which))return;
    if(!force&&which&&which!=="Claude Code"&&which!=="Grok Build"&&state.listings[which]?.state==="ready"){
      void loadUsage(state.listings[which]);
      return;
    }
    const seq=++epoch;
    state.error="";
    state.pending=which||"initial";
    try{
      if(!which||force){
        const scan=await fetch("/api/desktop/apps",{headers,cache:"no-store"});
        if(scan.status===403&&viaServe){local.value=false;return}
        if(!scan.ok)throw Error(tr("Open Bluedraft on the host computer to choose an app."));
        const tools=await scan.json() as {apps:App[];providers:string[];legacy?:string[];choice:Choice|null};
        if(disposed||seq!==epoch)return;
        state.apps=tools.apps;
        state.providers=tools.providers;
        state.legacy=tools.legacy||[];
        if(!state.choice)state.choice=tools.choice;
        state.initializing=false;
        which=which||state.choice?.provider||(viaServe?tools.providers[0]:"");
        if(!which)return;
        state.pending=which;
      }
      if(!state.providers.includes(group(which)))return;
      const qs="provider="+encodeURIComponent(which)+(force?"&refresh=1":"");
      const res=await fetch(endpoint+"?"+qs+"&usage=defer",{headers,cache:"no-store"});
      const info=await res.json() as Listing;
      if(disposed||seq!==epoch)return;
      if(!res.ok)throw Error(tr("Couldn’t load models. Refresh to try again."));
      state.providers=info.providers;
      state.legacy=info.legacy||[];
      state.listings[info.provider]=info;
      if(!info.availability)void loadUsage(state.listings[info.provider],force);
      if(!state.choice){
        state.choice=info.choice??(viaServe&&info.state==="ready"&&info.preferred?{provider:info.provider,id:info.preferred}:null);
      }else if(state.choice.provider===info.provider&&!state.choice.id){
        state.choice.id=(info.models.find(m=>m.default)||info.models[0])?.id||"";
      }
      if(state.signingIn===info.provider&&!info.signingIn&&info.state!=="ready")
        state.error=tr("Sign-in didn’t finish. Try again or refresh after signing in.");
      state.signingIn=info.signingIn;
    }catch(e){if(seq===epoch)state.error=String(e)}
    finally{
      if(!disposed&&seq===epoch){
        state.pending="";
        state.initializing=false;
        window.clearTimeout(poll);
        if(state.signingIn)poll=window.setTimeout(()=>refresh(state.signingIn,true),2000);
      }
    }
  }
  async function installClient(provider:string,update=false){
    const route=provider==="Claude Code"?(update?"update-claude":"install-claude"):
      provider==="Antigravity"?"install-antigravity":provider==="Grok Build"?"install-grok":"";
    if(!hostBrowser||state.installing||!route)return;
    const seq=++epoch;
    state.error="";
    state.installing=provider;
    try{
      const res=await fetch("/api/desktop/"+route,{method:"POST",headers});
      if(!res.ok)throw Error((await res.json()).error||tr("Installation failed. Try again."));
      if(!disposed && seq===epoch)await refresh(provider,true);
    }catch(e){
      if(!disposed&&seq===epoch)state.error=e instanceof Error?e.message:tr("Installation failed. Try again.");
    }finally{state.installing=""}
  }
  async function connect(name:string){
    if(!hostBrowser){state.error=tr("Sign in on the Mac, then refresh here.");return}
    state.error="";
    if(name==="Gemini"){
      if(!host()?.blueDraft){state.error=tr("Connect Gemini from the Mac app.");return}
      host().blueDraft.postMessage("gemini");
      return;
    }
    if(state.signingIn)return;
    state.signingIn=name;
    try{await post({provider:name});await refresh(name,true)}
    catch(e){state.signingIn="";state.error=String(e)}
  }
  async function choose(provider:string,id:string,effort?:string){
    if(state.saving)return false;
    state.error="";state.saving=true;
    try{
      await post({provider,select:id,...(effort?{effort}:{})});
      state.choice={provider,id,effort:effort||undefined};
      return true;
    }catch(e){state.error=String(e);return false}
    finally{state.saving=false}
  }
  const credentials=()=>refresh("Gemini",true);
  onMounted(()=>{if(auto)refresh();window.addEventListener("bd-credentials",credentials)});
  onBeforeUnmount(()=>{disposed=true;window.clearTimeout(poll);window.removeEventListener("bd-credentials",credentials)});
  return reactive({local,hostBrowser,nativeKey,state,group,provider,model,effort,invalidEffort,options,icon,availability,refresh,installClient,connect,choose});
}
export type DesktopCatalog=ReturnType<typeof useDesktopModels>;
