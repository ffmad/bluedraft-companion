<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,watch} from "vue";
import {predict,swingSeries,standards,type Domain,type Params} from "@bluedraft/simulation/response.ts";
import Recording from "./Recording.vue";

const props=defineProps<{
  projectId:string; domains?:Domain[]; target?:string;
  joint?:boolean;tryResponse?:(domain:Domain,params:Params,index:number,length:number,input:number)=>()=>void; straps?:number;
}>();
const local=["localhost","127.0.0.1","[::1]"].includes(location.hostname);
const types={
  swing:{name:"Swing",category:"mount",choices:["pivot","ring","cord","swivel"],dims:["lengthMm"],noise:.1,
    hint:"Seconds and peak amplitude in degrees, starting at zero seconds. For sensor data use time,angle in radians. Or mark a video."},
  slide:{name:"Slide",category:"contact",choices:["polymer","wood","metal","roller"],dims:["travelMm"],noise:.1,
    hint:"Seconds and displacement in mm. Start at 0,0. Use three different launch speeds with no stops or changes in slope. CSV or video."},
  strap:{name:"Strap",category:"construction",choices:["woven","leather","elastic"],dims:["spanMm","widthMm"],noise:.1,
    hint:"Vertical drop in mm after releasing the centre. Use three masses. Sample seconds and drop at steps 1, 6, …, 56 at 120 Hz. Arch rise is 11/15 of its base. Pull down 29.55% of rise and forward 16.36%."},
  surface:{name:"Gloss",category:"material",choices:["ceramic","polymer","metal","fabric"],dims:[],noise:.01,
    hint:"Half-angle in degrees and reflected intensity divided by the highlight peak. Measure three sweeps under identical light. This estimates gloss only."},
};
const options=computed<Domain[]>(()=>props.domains??["swing","slide","strap","surface"]);
const domain=ref<Domain>(options.value[0]);
const launch=ref(domain.value==="swing"?25:350);
const kind=computed(()=>types[domain.value]);
const selection=ref(kind.value.choices[0]), dims=ref<Record<string,number>>({lengthMm:250,travelMm:200,widthMm:22,spanMm:220});
const labels:Record<string,string>={lengthMm:"Length (mm)",travelMm:"Travel (mm)",widthMm:"Width (mm)",spanMm:"Rise (mm)"};
const noise=ref(kind.value.noise),files=ref<any[]>([null,null,null]),scope=ref("once"),index=ref(0);
const recordingKey=ref(0);
const dlg=ref<HTMLDialogElement>(),summary=ref<any>(),model=ref<any>(),records=ref<any[]>([]),enabled=ref(true);
const busy=ref(false),message=ref(""),error=ref(""),chosen=ref(""),trusted=ref(""),text=ref(""),checked=ref(false);
const features=computed(()=>({...Object.fromEntries(kind.value.dims.map(k=>[k,dims.value[k]])),[kind.value.category]:selection.value}));
const suggestions=computed(()=>model.value?.matched??[]);
const proposed=computed(()=>suggestions.value.find((s:any)=>s.id===chosen.value));
const settings=computed(()=>summary.value?.saveAction==="verify-shadow"?null:summary.value?.ok?summary.value.params:summary.value?null:proposed.value?{...standards[domain.value],...proposed.value.params}:null);
const anglePlot=ref(false);
const caption=computed(()=>{
  const s=proposed.value;if(!s)return "";
  const source=kind.value.dims.map(key=>s.features[key]+" mm").join(" × ");
  return "Matched "+selection.value+(source?" at "+source:"")+" · "+s.independentOrigins+
    (s.independentOrigins===1?" project":" projects")+" · "+Math.round(s.confidence*100)+"% match score";
});
const graph=computed(()=>{
  if(summary.value)return summary.value.chart;
  const d=domain.value;
  if(d==="strap")return null;
  const x=Array.from({length:400},(_,i)=>i/399*(d==="swing"?12:d==="surface"?60:.35));
  const input=props.joint?Number(launch.value):d==="slide"?350:25;
  const line=(p:Params)=>d==="swing"&&anglePlot.value&&dims.value.lengthMm>=50&&dims.value.lengthMm<=10000?
    swingSeries(input,x,p,dims.value.lengthMm):predict(d,p,input,x);
  return {x,standard:line(standards[d]),predicted:settings.value?line(settings.value):[],observed:[]};
});
function line(values:number[]){
  const {x,observed,standard,predicted}=graph.value;
  const ys=[...observed,...standard,...predicted];
  const lo=Math.min(0,...ys),hi=Math.max(.0001,...ys);
  return values.map((v,i)=>(4+292*(x[i]-x[0])/(x.at(-1)-x[0]))+","+(93-86*(v-lo)/(hi-lo))).join(" ");
}
function params(p:Params){
  const name:Record<string,string>={pivotOffsetMm:"Effective offset (mm)",returnRate:"Return",damping:"Damping (/s)",retention:"Retention",friction:"Friction",roughness:"Roughness"};
  return Object.entries(p??{}).map(([k,v])=>(name[k]??k)+" "+Number(v.toPrecision(4))).join(" · ")
}
const num=(n:number)=>Number(n.toPrecision(4));
let epoch=0;
let restore:(()=>void)|undefined;
const trying=ref(false);
function revert(){try{restore?.()}finally{restore=undefined;trying.value=false}}
function invalidate(){epoch++;busy.value=false;summary.value=null;scope.value="once";message.value="";error.value="";revert()}
function reset(){recordingKey.value++;invalidate();chosen.value="";model.value=null;files.value=[null,null,null];records.value=[];text.value="";trusted.value="";checked.value=false}
watch(domain,()=>{reset();selection.value=kind.value.choices[0];noise.value=kind.value.noise;index.value=0});
watch([features,index],()=>{invalidate();chosen.value="";model.value=null},{deep:true});
watch(noise,invalidate);
watch(()=>[props.projectId,props.target],()=>{reset();dlg.value?.close()});
onBeforeUnmount(reset);
function select(id:string){invalidate();chosen.value=id}
async function inspectShadow(s:any){
  domain.value=s.domain;
  await nextTick();
  selection.value=s.features[kind.value.category];
  for(const key of kind.value.dims)dims.value[key]=s.features[key];
  await nextTick();
  select(s.id);
  message.value="Checking imported response locally. Use fresh recordings from this project.";
  dlg.value?.scrollTo(0,0);
}
async function request(path:string,args:object={}){
  const r=await fetch("/api/brain/physical/"+path,{method:"POST",headers:{"Content-Type":"application/json","X-Bluedraft-Build":"1"},body:JSON.stringify({projectId:props.projectId,...args})});
  const data=await r.json();if(!r.ok)throw Error(data.error||"Observation unavailable.");return data;
}
async function run(fn:(alive:()=>boolean)=>Promise<void>){
  if(busy.value)return;
  const rev=++epoch,alive=()=>epoch===rev;
  busy.value=true;error.value="";message.value="";
  try{await fn(alive)}catch(e){if(alive())error.value=(e as Error).message}
  finally{if(alive())busy.value=false}
}
async function refresh(alive:()=>boolean){
  const out=await request("list");
  if(!alive())return;
  enabled.value=out.enabled;records.value=out.profiles||[];
  model.value=null;chosen.value="";summary.value=null;
  if(enabled.value){
    const q=await request("forecast",{domain:domain.value,features:features.value});
    if(alive()){model.value=q;chosen.value=q.profileId||""}
  }
}
function open(){if(!trying.value)reset();dlg.value?.showModal();dlg.value?.scrollTo(0,0);if(!trying.value)run(refresh)}
function study(){
  revert();
  run(async alive=>{
    const result=await request("study",{domain:domain.value,features:features.value,id:chosen.value||undefined,
      noise:noise.value,training:files.value.slice(0,2),holdout:files.value[2]});
    if(alive()){summary.value=result;scope.value="once"}
  });
}
function act(action:string,id?:string){
  run(async alive=>{
    const args:any={id,consent:true};
    if(summary.value){args.ticket=summary.value.ticket;args.scope=scope.value}
    if(action==="import"){args.bundle=JSON.parse(text.value);args.trustedKey=trusted.value.trim()}
    const result=await request(action,args);
    if(!alive())return;
    if(["export","public-key"].includes(action)){
      text.value=action==="export"?JSON.stringify(result):result.publicKeyPem;
      message.value="Copy this separately. Share the key over a trusted channel.";return
    }
    revert();
    message.value=action==="teach"?"Saved for "+(scope.value==="personal"?"personal use.":"this project."):
      action==="feedback"?"Result recorded · "+result.status:action==="forget"?"Forgotten.":action==="import"?"Imported for local checks only.":"Updated.";
    await refresh(alive);
  });
}
function preview(plain=false){
  run(async alive=>{
    const p=plain?standards[domain.value]:settings.value;if(!props.tryResponse||!p)return;
    if(props.joint&&(!Number.isFinite(launch.value)||launch.value<=0||launch.value>(domain.value==="swing"?60:10000)))throw Error("Check the release input.");
    if(!plain&&chosen.value){
      const choice=await request("forecast",{domain:domain.value,features:features.value,id:chosen.value});
      if(!alive()||params(choice.params)!==params(p))throw Error("Profile changed. Review again.");
    }
    restore=props.tryResponse(domain.value,p,index.value,dims.value.lengthMm,launch.value);trying.value=true;dlg.value?.close();
  });
}
</script>
<template>
  <button v-if="local" class="lab-trigger" @click="trying?revert():open()">{{trying?"Undo motion preview":joint?"Compare release":"Learn from motion & light"}}</button>
  <Teleport to="body">
    <dialog ref="dlg" class="response-lab" aria-label="Learn from observation" @click.self="dlg?.close()" @close="!trying&&reset()" @keydown.stop>
      <article>
        <header><strong>Learn from observation</strong><button aria-label="Close" @click="dlg?.close()">×</button></header>
        <p v-if="target">Preview on {{target}} · reversible until you leave</p>
        <p v-else>Fit a physical response to measurements. Your recordings stay on this computer.</p>
        <p v-if="chosen&&!proposed">Local check only · imported response inactive</p>
        <aside v-if="!enabled">Learning is paused. You can still remove saved responses.</aside>
        <fieldset :disabled="busy||!enabled">
          <nav><button v-for="d in options" :key="d" :aria-pressed="domain===d" @click="domain=d">{{types[d].name}}</button></nav>
          <div class="row">
            <label>{{kind.category[0].toUpperCase()+kind.category.slice(1)}}<select v-model="selection"><option v-for="o in kind.choices" :key="o">{{o}}</option></select></label>
            <label v-for="k in kind.dims" :key="k">{{labels[k]}}<input v-model.number="dims[k]" min="1" type="number"/></label>
            <label v-if="domain==='strap'&&straps">Strap<select v-model="index"><option v-for="n in straps" :value="n-1" :key="n">{{n}}</option></select></label>
          </div>
          <button v-if="!model" @click="run(refresh)">Find similar responses</button>
          <template v-else>
            <label v-if="suggestions.length">Prediction
              <select :value="chosen" @change="select(($event.target as HTMLSelectElement).value)">
                <option value="">Fit from scratch</option>
                <option v-for="s in suggestions" :key="s.id" :value="s.id">{{s.scope}} · {{s.features[kind.category]}} · {{Math.round(s.confidence*100)}}%</option>
              </select>
            </label>
            <p v-else-if="!chosen">No matching response yet. Start with three recordings.</p>
            <div v-if="proposed"><p>{{caption}}</p>
              <button @click="act('dismiss',chosen)">Ignore for this project</button></div>
            <button v-for="m in model.excluded.filter((p:any)=>p.reason==='dismissed_by_user')" :key="m.id" @click="act('undo-dismissal',m.id)">Restore ignored response</button>
          </template>
          <figure v-if="graph">
            <figcaption>{{summary?'Check recording':domain==='surface'?'Highlight falloff':domain==='swing'?(anglePlot?'Angle over 12 seconds':'Amplitude over 12 seconds'):'Slide distance'}} · <span>Default</span> <b v-if="graph.predicted.length">Prediction</b> <i v-if="summary">Recorded</i></figcaption>
            <svg viewBox="0 0 300 100" role="img" aria-label="Predicted and measured response">
              <path d="M4 6V94H297" fill="none" stroke="currentColor" opacity=".25"/>
              <polyline v-for="(key,j) in ['standard','predicted','observed']" :key="key" :points="line(graph[key])" fill="none" :stroke="['#98a1b2','#3c78ff','#16b292'][j]" :stroke-width="j===1?3:2" :stroke-dasharray="j===2?'3 3':undefined"/>
            </svg>
            <button v-if="domain==='swing'&&!summary&&dims.lengthMm>=50&&dims.lengthMm<=10000" @click="anglePlot=!anglePlot">{{anglePlot?'Show amplitude':'Show timing'}}</button>
          </figure>
          <template v-if="joint">
            <p>Motion preview within the slider limits. Check physical clearance separately.</p>
            <label>{{domain==='swing'?'Release angle (°)':'Launch speed (mm/s)'}}<input type="number" v-model.number="launch" min="0"/></label>
            <button @click="preview(true)">Play default</button>
          </template>
          <template v-if="settings">
            <p>{{params(settings)}} · {{summary?'Checked locally':'Suggested, unverified on this model'}}</p>
            <button v-if="tryResponse" class="main" @click="preview()">{{joint?"Play prediction":"Try on "+target}}</button>
            <p v-if="tryResponse&&!joint&&domain==='swing'">The 3D preview uses damping. The timing plot also accounts for effective pivot length.</p>
          </template>
          <p>{{kind.hint}}</p>
          <Recording v-for="(label,i) in ['First recording','Second recording','Independent check']" :key="recordingKey+domain+label" :domain="domain" :label="label" @change="v=>{files[i]=v;invalidate()}"/>
          <div class="row"><label>Measurement noise<input type="number" v-model.number="noise" min=".001" step=".01"/></label>
          <button class="main" :disabled="files.some(v=>!v)" @click="study">{{chosen?'Check prediction':'Fit & compare'}}</button></div>
          <section v-if="summary" role="status">
            <strong>{{summary.ok?'Improved on the separate check':'No reliable improvement'}}</strong>
            <p v-if="summary.timing">Angle error {{num(summary.timing.errors[2].baseline)}}° → {{num(summary.timing.errors[2].candidate)}}°</p>
            <p>RMS error {{num(summary.baseline)}} → {{num(summary.candidate)}} {{summary.unit}}</p>
            <details v-if="summary.range"><summary>Uncertainty</summary>
              <p v-for="(r,key) in summary.range" :key="key">{{key}} {{num(r[0])}} – {{num(r[1])}} among sampled fits within the noise tolerance</p>
            </details>
            <p>{{summary.suggestion}}</p>
            <template v-if="summary.ok&&summary.saveAction==='teach'">
              <select v-model="scope" aria-label="Remember response">
                <option value="once">This time only</option><option value="project">This project</option><option value="personal">Personal · across projects</option>
              </select>
              <button v-if="scope!=='once'" class="main" @click="act('teach')">Remember response</button>
            </template>
            <button v-else-if="summary.ticket" @click="act(summary.saveAction)">{{summary.saveAction==='feedback'?'Record this result':'Verify local copy'}}</button>
          </section>
        </fieldset>
        <p v-if="busy" role="status">Checking locally…</p>
        <aside v-if="error" role="alert">{{error}}</aside><p v-if="message" role="status">{{message}}</p>
        <details><summary>Saved responses · {{records.filter(s=>['active','shadow'].includes(s.status)).length}}</summary>
          <section v-for="s in records.filter(s=>!['forgotten','revoked','invalidated'].includes(s.status))" :key="s.id">
            {{s.domain}} · {{s.scope}} · {{s.status}}<p>{{params(s.params)}}</p>
            <template v-if="s.status==='shadow'">
              <button v-if="options.includes(s.domain)" @click="inspectShadow(s)">Check against recordings</button>
              <button @click="act('promote',s.id)">Activate verified copy</button>
            </template>
            <button v-if="s.tier==='community'" @click="act('revoke',s.id)">Revoke</button>
            <template v-else>
              <button @click="act('forget',s.id)">Forget</button>
              <button v-if="s.independentOrigins>=2" @click="act('export',s.id)">Export signed copy</button>
            </template>
          </section>
          <button :disabled="busy||!enabled" @click="act('consolidate')">Combine compatible evidence once</button>
        </details>
        <details><summary>Private exchange</summary><p>Only share a signed response supported by independent projects. Obtain the sender’s public key separately. Imports stay inactive until checked locally.</p>
          <button @click="act('public-key')">Show my public key</button>
          <textarea v-model="text" placeholder="Signed response JSON" rows="3"/><textarea v-model="trusted" placeholder="Trusted sender’s public key" rows="2"/>
          <label><input type="checkbox" v-model="checked"/> I checked this key separately</label>
          <button :disabled="!checked||!trusted||!text" @click="act('import')">Import for comparison</button>
        </details>
      </article>
    </dialog>
  </Teleport>
</template>
<style scoped>
.lab-trigger{font:inherit;color:inherit;border:1px solid #8295b75e;background:#819ab614;border-radius:10px;padding:9px;cursor:pointer}
.response-lab{width:min(450px,calc(100vw - 20px));padding:0;max-height:92dvh;overflow:auto;overscroll-behavior:contain;border:1px solid #899ab250;background:var(--panel,#fcfdff);color:var(--text,#1a2839);border-radius:20px;box-shadow:0 26px 90px #13264a40;font:14px/1.4 system-ui;text-align:left;margin:auto}
.response-lab::backdrop{background:#0a1c3f60}
article{padding:20px;overflow-wrap:anywhere}header,nav,.row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.row{align-items:end;margin:12px 0}header strong{font-size:18px}nav{margin:14px 0}nav button{flex:1;min-width:0;white-space:nowrap;padding:8px 2px;font-size:13px}.row>label{flex:1}
label{display:block;text-transform:none;font-size:12px;min-width:80px}
fieldset{border:0;min-inline-size:0;margin:0;padding:0}
button,select,input,textarea{box-sizing:border-box;max-width:100%;background:#7d94b313;border:1px solid #8295b75e;border-radius:9px;color:inherit;font:inherit;padding:9px}
button{cursor:pointer;min-height:40px}button:disabled{opacity:.5}button[aria-pressed=true],button.main{background:#245af0;color:white}
input[type=number],select,textarea{display:block;width:100%;font-size:14px;margin-top:4px}
p{margin:9px 0;font-size:13px}figure,section,aside{margin:12px 0;padding:12px;border-radius:12px;background:#7d94b312}
aside{border-left:3px solid #eb6142}figcaption{font-size:12px}figcaption span{color:#8491a4}b{color:#3c78ff}i{color:#079376}
summary{cursor:pointer;padding:12px 0}details{border-bottom:1px solid #9ba9ba45}
</style>
