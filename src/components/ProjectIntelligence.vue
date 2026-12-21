<script setup lang="ts">
import {computed,ref,shallowRef,watch} from "vue";
import {tr} from "../i18n";
const metrics=["tris","draws","vram","lod1","lod2"] as const;
type Metric=typeof metrics[number];
const metricTitle:Record<Metric,string>={tris:"Triangles",draws:"Draw calls",vram:"Texture MB",lod1:"LOD1 triangles",lod2:"LOD2 triangles"};
type Placement={id:string;build:string;revision:string|null;state:string;n:number;title:string;environment:string;source:string;asset:string;count:number;version:string;indirect:boolean;flags:string[];triangleDelta:number|null};
interface Impact {
  scope:{workspace:string;edition:string;branch:string;faction:string;platform:string;complete:boolean};
  controls:{revision:number;asset:string;revisionId:string;proof:string;approved:boolean;granted:boolean;enabled:boolean;limits:Partial<Record<Metric,number>>};
  lods:{level:number;tris:number|null}[];
  dependencyImpact:{summary:{stale_pins:number;total_affected:number}};
  title:string;version:string;category:string;peerCount:number;parts:number;unresolved:number;dimensions:number[]|null;
  tip:number|null;stable:boolean|null;mechanisms:string[];materials:string[];
  placements:Placement[];parents:{id:string;title:string;version:string;part:string}[];
  patterns:{kind:string;value:string;examples:string[]}[];budgets:{label:string;value:number;median:number;max:number}[];
  comparisons:{source:string;version:string;complete:boolean;review?:{checks:string[];joints:string[];sequences:string[]};changes:{type:string;id:string;fields:string[]}[]}[];
  network:{approved:number;missing:number;stale:number;unknown:number;links:{status:string;title:string;version:string|null}[]};
  compatible:{status:string;id:string;name:string;port:string;other:string}[];
  risks:{id:string;title:string;reasons:string[]}[];
}
type Instance={id:string;yaw:number;scale:number;pin?:string;path?:string[];clip?:string;ride?:string;label:string;source:string;at:number[];reasons:string[]};
const props=defineProps<{space:string;model:string;sync?:number;scenes:unknown}>();
const emit=defineEmits<{open:[id:string];select:[id:string]}>();
const saving=ref(false),limits=ref<Partial<Record<Metric,number|string>>>({});
async function change(action:"convention"|"scene-limits") {
  const controls=impact.value?.controls;
  if(!controls||saving.value)return;
  const {revision,asset,revisionId,proof}=controls,project=props.space,model=props.model;
  const payload=action==="convention"?{enabled:!controls.granted}:{limits:Object.fromEntries(
    Object.entries(limits.value).filter(([,n])=>n!=="").map(([key,n])=>[key,Number(n)]))};
  saving.value=true;
  try {
    const r=await fetch("/api/project-space",{method:"POST",headers:{"Content-Type":"application/json","X-Bluedraft-Build":"1"},
      body:JSON.stringify({action,revision,project,asset,revisionId,model,proof,...payload})});
    if(!r.ok)throw Error((await r.json()).error||"Refresh before changing project settings.");
    if(project===props.space&&model===props.model)refresh.value++;
  }catch(e){if(project===props.space&&model===props.model)issue.value=(e as Error).message}
  finally{saving.value=false}
}
const expanded=ref(false),impact=shallowRef<Impact>(),instances=shallowRef<Instance[]>(),selected=ref("");
const issue=ref(""),filter=ref(""),refresh=ref(0),limit=ref(8);
const rows=computed(()=>impact.value?.placements.filter(p=>[p.environment,p.title,p.version,p.asset,...p.flags].join(" ").toLowerCase().includes(filter.value.trim().toLowerCase()))||[]);
function endpoint(){
  return "/api/project-space/intelligence?"+new URLSearchParams({space:props.space,model:props.model});
}
async function request<T>(url:string,signal:AbortSignal):Promise<T>{
  const r=await fetch(url,{cache:"no-store",signal,headers:{"X-Bluedraft-Build":"1"}});
  if(!r.ok)throw Error(r.status===403?"Open this view on the host or a paired device.":"The project changed. Refresh the map.");
  return r.json();
}
watch([expanded,()=>props.space,()=>props.model,()=>props.sync,()=>props.scenes,refresh],async(_,__,cleanup)=>{
  const c=new AbortController();cleanup(()=>c.abort());
  impact.value=undefined;issue.value="";selected.value="";instances.value=undefined;limit.value=8;
  if(!expanded.value)return;
  try{
    const data=await request<Impact>(endpoint(),c.signal);
    if(!c.signal.aborted){impact.value=data;limits.value={...data.controls.limits}}
  }catch(e){if(!c.signal.aborted)issue.value=(e as Error).message}
});
watch(selected,async(key,_,cleanup)=>{
  instances.value=undefined;if(!key)return;
  const c=new AbortController();cleanup(()=>c.abort());
  try{
    const data=await request<Instance[]>(endpoint()+"&"+key,c.signal);
    if(!c.signal.aborted)instances.value=data;
  }catch(e){if(!c.signal.aborted)issue.value=(e as Error).message}
});
watch(()=>props.model,()=>{filter.value=""});
function sceneKey(p:Placement){return new URLSearchParams({scene:p.id,version:String(p.n),source:p.source,member:p.build}).toString()}
</script>
<template>
  <details class="insight" @toggle="expanded=($event.target as HTMLDetailsElement).open">
    <summary>{{tr('Project intelligence')}} <small>{{tr('Trace dependencies, compare versions and check placements')}}</small></summary>
    <div v-if="issue" role="status">{{issue}} <button @click="refresh++">{{tr('Refresh')}}</button></div>
    <template v-else-if="impact">
      <div class="brief"><b>{{impact.title}} · {{impact.version}}</b>
        <span>{{impact.parts||'—'}} {{tr('parts')}} · {{impact.dimensions?.join(' × ')||'—'}} {{impact.dimensions?'mm':''}}</span>
        <span v-if="impact.tip!=null">{{tr('Tip margin')}} {{impact.tip}} mm</span>
        <span v-if="impact.stable===false" class="risk">{{tr('Mechanical check failed')}}</span>
      </div>
      <p>{{ impact.scope.workspace }} · {{ impact.scope.edition }} · {{ impact.scope.branch }} · {{ impact.scope.faction }} · {{ impact.scope.platform }}</p>
      <p v-if="!impact.scope.complete" class="risk">{{tr("Conventions and bulk updates are unavailable. For Warzone, add one edition tag (original or remake) and tags for branch, faction and platform.")}}
        <br/><code>edition:remake · branch:main · faction:nexus · platform:pc</code></p>
      <div class="columns">
        <section>
          <h4>{{tr('What changes if I use this version?')}}</h4>
          <p v-if="!impact.comparisons.length">{{tr('No other version to compare yet.')}}</p>
          <details v-for="c in impact.comparisons" :key="c.source">
            <summary>{{c.version}} → {{impact.version}} · {{!c.complete?tr('Incomplete blueprint'):c.changes.length+' '+tr('blueprint differences')}}</summary>
            <button @click="emit('select',c.source)">{{tr('Inspect')}} {{c.version}}</button>
            <div v-if="c.complete && c.review?.checks.length">
              <strong>{{tr('Suggested checks')}}</strong>
              <p v-for="check in c.review.checks" :key="check">{{tr(check)}}</p>
              <p v-if="c.review.joints.length">{{tr("Motion")}} · {{c.review.joints.join(", ")}}</p>
              <p v-if="c.review.sequences.length">{{tr("Sequences")}} · {{c.review.sequences.join(", ")}}</p>
            </div>
            <div v-if="c.complete" class="scroll"><p v-for="(d,i) in c.changes" :key="i"><b>{{d.id}}</b> · {{d.type}} · {{d.fields.join(', ')}}</p></div>
          </details>
          <p v-if="impact.unresolved" class="risk">{{impact.unresolved}} {{tr('subassembly sources could not be linked to a separate asset.')}}</p>
          <h4>{{tr('Used in')}} · {{impact.parents.length}} {{tr('assembly links')}}</h4>
          <div class="scroll"><button v-for="(p,i) in impact.parents" :key="i" @click="emit('open',p.id)">{{p.title}} · {{p.version}} / {{p.part}} ↗</button></div>
          <input v-if="impact.placements.length>6" v-model="filter" type="search" aria-label="Filter placements" placeholder="Scene, environment, version or risk"/>
          <article v-for="p in rows.slice(0,limit)" :key="p.id+p.source+p.build+p.revision">
            <b>{{p.title}} · {{p.environment}}</b>
            <p>{{p.count}} × {{p.asset}} {{p.version}} · {{p.flags.join(' · ')}}</p>
            <p v-if="p.triangleDelta!=null">{{tr('Estimated triangle change across placements')}} {{p.triangleDelta>0?'+':''}}{{p.triangleDelta.toLocaleString()}}</p>
            <p v-if="p.revision"><small>{{tr("Pinned revision")}} · {{p.revision.slice(0,12)}}</small></p>
            <button @click="selected=selected===sceneKey(p)?'':sceneKey(p)">{{selected===sceneKey(p)?tr('Close'):tr('Check placements')}}</button>
            <div v-if="selected===sceneKey(p)" class="scroll">
              <p v-if="!instances">{{tr('Reading scene…')}}</p>
              <template v-for="(o,i) in instances" :key="o.id+i">
                <p v-if="o.source===p.source&&!!o.path===p.indirect&&(!p.indirect||o.pin===p.revision)">
                  <b>{{o.label}}</b> {{o.path?.join(" / ")}} · {{o.at.join(', ')}} m · ×{{o.scale}} · {{o.yaw}}°
                  {{o.clip||o.ride||""}} · {{o.reasons.join(' · ')||tr('No binding flags')}}
                </p>
              </template>
            </div>
          </article>
          <button v-if="rows.length>limit" @click="limit+=12">{{tr('Show more')}}</button>
          <small>{{tr('Current scene versions and registered assemblies only. Footprints estimate horizontal overlap for centered, static objects. Height and mesh collisions need a scene check.')}}</small>
        </section>
        <section>
          <h4>{{tr("Project conventions")}}</h4>
          <p>{{tr("An approved version can contribute to suggestions in this category and scope. Sending suggestions still requires confirmation at build time.")}}</p>
          <button v-if="impact.controls.granted||impact.controls.approved" :disabled="saving" @click="change('convention')">
            {{tr(impact.controls.granted?"Withdraw this version":"Allow this version as an example")}}
          </button>
          <p v-if="impact.controls.granted&&!impact.controls.enabled" class="risk">{{tr("Paused because the reviewed files or scope changed.")}}</p>
          <p v-else-if="!impact.controls.approved">{{tr("A current approval with verified geometry and texture reports is required.")}}</p>
          <details v-if="impact.controls.proof&&impact.scope.complete">
            <summary>{{tr("Scene budgets for this scope")}}</summary>
            <p>{{tr("Blank leaves a metric unrestricted. Missing measurements block updates for budgeted metrics.")}}</p>
            <form @submit.prevent="change('scene-limits')">
              <label v-for="metric in metrics" :key="metric">{{tr(metricTitle[metric])}}
                <input type="number" :step="metric==='vram'?'any':1" :min="metric==='vram'?0.00001:1" v-model.number="limits[metric]" />
              </label>
              <button :disabled="saving">{{tr("Save scene budgets")}}</button>
            </form>
            <p v-for="l in impact.lods" :key="l.level">LOD{{l.level}} · {{l.tris??"—"}} {{tr("triangles")}}</p>
          </details>
          <h4>{{tr('Shared across')}} {{impact.peerCount}} {{tr('approved examples')}} · {{impact.category}}</h4>
          <p v-if="!impact.patterns.length">{{tr('Allow two approved assets in this category and scope to see what they share.')}}</p>
          <div class="scroll">
            <details v-for="p in impact.patterns" :key="p.kind+p.value">
              <summary>{{p.value}} · {{p.examples.length}}/{{impact.peerCount}}</summary>
              <button v-for="id in p.examples" :key="id" @click="emit('open',id)">{{id}} ↗</button>
            </details>
          </div>
          <p v-for="b in impact.budgets" :key="b.label" :class="{risk:b.value>b.max}">{{b.label}} · {{b.value}} · {{tr('peer median')}} {{b.median}} · {{tr('highest')}} {{b.max}}</p>
          <details v-if="impact.compatible.length">
            <summary>{{tr('Similar connectors')}} · {{impact.compatible.length}}</summary>
            <p>{{tr('Type, size, declared tolerance and partner checked. Verify alignment, clearance and loads in the assembly.')}}</p>
            <div class="scroll"><button v-for="(p,i) in impact.compatible" :key="i" @click="emit('open',p.id)">{{p.port}} → {{p.name}} / {{p.other}} · {{p.status}} ↗</button></div>
          </details>
          <h4>{{tr('Across this project')}} · {{impact.network.approved}} {{tr('verified approvals')}}</h4>
          <p v-if="impact.network.stale||impact.network.unknown" class="risk">{{impact.network.stale}} {{tr("stale")}} · {{impact.network.unknown}} {{tr("unverified scene bindings")}}</p>
          <p v-if="impact.dependencyImpact.summary.stale_pins">{{impact.dependencyImpact.summary.stale_pins}} {{tr("saved instances pinned to another revision")}}</p>
          <p v-if="impact.network.missing" class="risk">{{impact.network.missing}} {{tr('unresolved placements')}}</p>
          <div class="scroll">
            <p v-for="(l,i) in impact.network.links" :key="i">{{l.title}} {{l.version}} · {{l.status}}</p>
            <button v-for="p in impact.risks" :key="p.id" @click="emit('select',p.id)">{{p.title}} · {{p.reasons.join(' · ')}}</button>
          </div>
        </section>
      </div>
    </template>
    <p v-else-if="expanded" role="status">{{tr('Tracing revisions and scene placements…')}}</p>
  </details>
</template>
<style scoped>
.insight{padding:13px 16px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:15px;font-size:13px;overflow-wrap:anywhere}
summary{cursor:pointer;font-weight:580;line-height:1.7}small{opacity:.76;font-weight:420;line-height:1.5}.insight>summary small{margin-left:10px}
.brief{display:flex;flex-wrap:wrap;gap:6px 16px;padding:16px 0 0}
.columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:24px}
section{min-width:0}article{padding:10px 0;border-bottom:1px solid color-mix(in srgb,currentColor 10%,transparent)}
h4{margin:18px 0 8px}p{margin:5px 0;line-height:1.5}.scroll{max-height:230px;overflow:auto}
.insight button{max-width:100%;white-space:normal;text-align:left;min-height:36px;margin:3px 5px 3px 0}
form label{display:grid;grid-template-columns:1fr 100px;gap:10px;align-items:center;margin:6px 0}input{max-width:100%;width:100%;box-sizing:border-box}.risk{color:light-dark(#974115,#ffba86)}
@media(max-width:600px){.insight>summary small{display:block;margin:3px 0}.insight button{min-height:44px}}
</style>
