<template>
  <section class="bench">
    <div class="paper">
      <header><span>{{sketch?.plane.toUpperCase()||'2D'}} · {{result?.units||'—'}}</span>
        <div class="switch-view">
          <button type="button" :aria-pressed="!solid" @click="solid=false">Drawing</button>
          <button type="button" :aria-pressed="solid" :disabled="!canPreview" @click="solid=true">3D preview</button>
        </div>
      </header>
      <SketchSolid v-if="solid&&sketch&&canPreview" :profile="sketch"/>
      <svg v-else-if="sketch&&box" :viewBox="box" aria-label="Solved profile" role="img">
        <g transform="scale(1,-1)">
          <path v-for="l in sketch.lines" :key="l.id" :class="{guide:!sketch.profile.includes(l.id)}" :d="'M'+l.start+'L'+l.end" />
          <path v-for="a in sketch.arcs" :key="a.id" :d="arcPath(a)" />
          <circle v-for="c in sketch.circles" :key="c.id" :cx="c.cx" :cy="c.cy" :r="c.radius" :class="{guide:c.role!=='hole'&&!sketch.profile.includes(c.id)}"/>
          <circle class="dot" v-for="p in sketch.points" :key="p.id" :cx="p.x" :cy="p.y" :r="span*.005"/>
        </g>
        <g v-if="guided">
          <text :font-size="span*.048" :x="mid.x" :y="-mid.y" dy=".3em">Ø {{num(2*sketch.circles[0]!.radius)}}</text>
          <text :font-size="span*.042" :x="mid.x" :y="span*.095">{{num(sketch.lines[0]!.length)}}</text>
          <text :font-size="span*.042" :x="span*-.095" :y="-mid.y">{{num(sketch.lines[1]!.length)}}</text>
        </g>
      </svg>
      <strong v-else>{{running?'Solving…':'No solved geometry'}}</strong>
      <footer><span>{{sketch?num(sketch.net_area)+' '+result?.units+'²':''}}</span>
        <span>{{sketch?.extrude_depth?'Depth '+num(sketch.extrude_depth)+' '+result?.units:' '}}</span></footer>
    </div>
    <aside>
      <div v-if="guided" class="params">
        <label v-for="d in parameters" :key="d.key">{{d.name}} · mm
          <input :aria-label="d.name" v-model.number="settings[d.key]" type="number" min="0.01" :step="d.step">
        </label>
      </div>
      <label v-else>Blueprint source
        <textarea aria-label="Blueprint source" rows="7" spellcheck="false" v-model="raw"></textarea>
      </label>
      <select v-if="result&&result.sketches.length>1" aria-label="Profile" v-model="index" @change="audit=undefined">
        <option v-for="(s,i) in result.sketches" :key="s.id" :value="i">{{s.id}}</option>
      </select>
      <div aria-live="polite">
        <div v-if="sketch" class="status" :class="{warn:!canExport}">
          <strong>{{sketch.status==='fully_constrained'?'Fully constrained':sketch.status.replaceAll('_',' ')}}</strong>
          <span v-if="sketch.dof"> · {{sketch.dof}} free</span>
          <p v-if="sketch.offending_constraints.length">Check constraints {{sketch.offending_constraints.map(x=>x.label).join(', ')}}</p>
          <p v-if="sketch.plane!=='xy'||!sketch.extrude_depth">STEP needs an extruded XY profile.</p>
          <p v-for="m in result?.mates" :key="m.id">{{m.passed?'Fit in range':'Fit blocked'}}
            <span v-if="guided&&m.measurements.mmc_diametral_clearance_mm!=null&&m.measurements.mmc_diametral_clearance_mm<0"> · Pin is {{num(-m.measurements.mmc_diametral_clearance_mm)}} mm wider than the bore.</span>
            <span v-else-if="m.measurements.mmc_diametral_clearance_mm!=null"> · {{num(m.measurements.mmc_diametral_clearance_mm)}} mm clearance</span>
            <span v-if="guided&&settings.bore>.4&&!m.passed&&m.failure_codes.some(c=>c==='mate_jam_mmc'||c==='mate_loose_lmc')"> For this bore, choose a pin between {{num(settings.bore-.4)}} and {{num(settings.bore-.05)}} mm.</span>
            <span v-else-if="!m.passed"> · {{m.failure_codes.join(', ').replaceAll('_',' ')}}</span>
          </p>
          <small v-if="result?.mates.length">Calculated fit. Actual meshes still need inspection.</small>
        </div>
        <p v-if="error" role="alert">{{error}}</p>
        <p v-if="audit" class="status">Solid checked · {{num(audit.computed_volume_mm3)}} mm³ · {{audit.unbalanced_edges}} open edges</p>
      </div>
      <div class="actions">
        <button type="button"  :disabled="!sourceText" @click="emit('save',file())">Keep in browser</button>
        <button type="button" :disabled="!sourceText" @click="download(file(),name)">Save .bp.toml</button>
      </div>
      <button type="button" class="primary" :disabled="!canExport||running" @click="run(true)">{{running?'Checking…':'Export STEP ↓'}}</button>
      <small>Exports the selected solid. No assembly or manufacturing checks are included.</small>
    </aside>
  </section>
</template>
<script setup lang="ts">
import {ref,reactive,computed,watch,onBeforeUnmount} from 'vue'
import {mountBlueprint as blueprint} from '../structure/mountBlueprint'
import SketchSolid from './SketchSolid.vue'
import {convert,download,problem} from '../structure/exchange'
const props=defineProps<{source:string;name:string}>()
const emit=defineEmits<{save:[file:File]}>()
const raw=ref(props.source)
const parameters=[{key:'w',name:'Width',step:1},{key:'h',name:'Height',step:1},{key:'t',name:'Depth',step:1},
  {key:'bore',name:'Bore diameter',step:.1},{key:'pin',name:'Pin diameter',step:.1}] as const
const settings=reactive({w:60,h:40,t:12,bore:16,pin:15.8})
// Restore the controls only when they can reproduce every source byte.
// Edited blueprints retain their own constraints, materials and comments.
function resume(){
  if(!props.source)return true
  const number=(key:string)=>Number(props.source.split('\n').find(l=>l.startsWith(key+'='))?.split('=')[1])
  const w=number('plate_w')
  const values={w,h:number('plate_h'),t:number('plate_t'),pin:number('peg_d'),bore:+(w-2*number('wall_x')).toPrecision(14)}
  if(blueprint(values)!==props.source)return false
  Object.assign(settings,values)
  return true
}
const guided=resume()
const sourceText=computed(()=>guided?blueprint(settings):raw.value)
type Vec=[number,number]
type Arc={id:string;start_pt:Vec;end_pt:Vec;cx:number;cy:number;radius:number;ccw:boolean}
type Solved={id:string;plane:string;lines:{id:string;length:number;start:Vec;end:Vec}[];circles:{id:string;cx:number;cy:number;radius:number;role:string}[];
  points:{id:string;x:number;y:number}[];arcs:Arc[];profile:string[];net_area:number;extrude_depth?:number;offending_constraints:{label:string;residual:number}[];dof:number;status:string}
type Audit={computed_volume_mm3:number;unbalanced_edges:number}
type Report={sketches:Solved[];units:string;source_sha256:string;step?:string;export?:{audit:Audit};
  mates:{id:string;passed:boolean;failure_codes:string[];measurements:{mmc_diametral_clearance_mm?:number}}[]}
const solid=ref(false),index=ref(0),result=ref<Report>(),running=ref(false),error=ref(''),audit=ref<Audit>()
const file=()=>new File([sourceText.value],props.name,{type:'text/plain'})
const num=(v:number)=>String(+v.toFixed(4))
const sketch=computed(()=>result.value?.sketches[index.value])
const canPreview=computed(()=>sketch.value?.status==='fully_constrained'&&!!sketch.value?.profile?.length&&!!sketch.value.extrude_depth&&sketch.value.plane==='xy')
const canExport=computed(()=>sketch.value?.status==='fully_constrained'&&!sketch.value.dof&&
  !!sketch.value.extrude_depth&&sketch.value.plane==='xy'&&result.value?.mates.every(m=>m.passed))
const bounds=computed(()=>{
  const s=sketch.value
  if(!s)return
  const xs=s.points.map(p=>p.x),ys=s.points.map(p=>p.y)
  for(const a of [...s.arcs,...s.circles]){xs.push(a.cx-a.radius,a.cx+a.radius);ys.push(a.cy-a.radius,a.cy+a.radius)}
  if(!xs.length)return
  const l=Math.min(...xs),r=Math.max(...xs),b=Math.min(...ys),t=Math.max(...ys)
  return {l,r,b,t,span:Math.max(.0001,r-l,t-b)}
})
const mid=computed(()=>({x:settings.w/2,y:settings.h/2}))
const span=computed(()=>bounds.value?.span||1)
const box=computed(()=>{
  const b=bounds.value
  if(!b)return
  const p=b.span*.17
  return [b.l-p,-b.t-p,b.r-b.l+p*2,b.t-b.b+p*2].join(' ')
})
function arcPath(a:Arc){
  const angle=(p:Vec)=>Math.atan2(p[1]-a.cy,p[0]-a.cx)
  const delta=(angle(a.end_pt)-angle(a.start_pt))*(a.ccw?1:-1)
  return 'M'+a.start_pt+'A'+a.radius+' '+a.radius+' 0 '+((delta+Math.PI*2)%(2*Math.PI)>Math.PI?1:0)+' '+Number(a.ccw)+' '+a.end_pt
}
let op:AbortController|undefined,timer:number
async function run(save=false){
  op?.abort();error.value='';audit.value=undefined
  const current=op=new AbortController()
  running.value=true
  try{
    if(!sourceText.value)throw Error('Enter positive dimensions in millimetres.')
    const id=sketch.value?.id
    const {report}=await convert<{report:Report}>({action:'sketch',source:sourceText.value,id,export:save},current.signal)
    if(current.signal.aborted)return
    if(save){
      if(!report.step||!report.export||report.source_sha256!==result.value?.source_sha256||id!==sketch.value?.id)
        throw Error('The sketch changed. Export again.')
      audit.value=report.export.audit
      download(new Blob([report.step],{type:'model/step'}),id+'.step')
    }else result.value=report
  }catch(e){if(!current.signal.aborted)error.value=problem(e)}
  finally{if(!current.signal.aborted)running.value=false}
}
watch(sourceText,()=>{
  clearTimeout(timer);op?.abort();result.value=audit.value=undefined;index.value=0;running.value=true;error.value=''
  timer=window.setTimeout(()=>run(),260)
},{immediate:true,flush:'sync'})
onBeforeUnmount(()=>{clearTimeout(timer);op?.abort()})
</script>
<style scoped>
.bench{display:grid;grid-template-columns:minmax(0,1fr) 310px;gap:20px}
.paper{border-radius:16px;min-height:330px;color:#f2f8ff;background:linear-gradient(#d8ecff18 1px,transparent 1px),linear-gradient(90deg,#d8ecff18 1px,transparent 1px),radial-gradient(circle at 57% 32%,#2063ee,#093ba9);background-size:28px 28px,28px 28px,100% 100%;display:flex;flex-direction:column;justify-content:space-between;align-items:center}
.paper header,.paper footer{box-sizing:border-box;display:flex;justify-content:space-between;padding:18px;width:100%;font-variant-numeric:tabular-nums}
.paper svg{width:100%;height:clamp(230px,43vh,515px);display:block}
svg path,svg circle{fill:none;stroke:white;stroke-width:2;vector-effect:non-scaling-stroke}svg .dot{fill:white}svg .guide{stroke-dasharray:5 5;opacity:.6;stroke-width:1}
svg text{text-anchor:middle;fill:white;font-family:ui-monospace,monospace}
aside{display:grid;gap:13px;align-content:start;min-width:0}.params{display:grid;grid-template-columns:1fr 1fr;gap:10px}
label,small{display:block;color:#4d6178;font-size:12px}.bench input,textarea,select{display:block;box-sizing:border-box;width:100%;background:white;color:#14263e;font-size:16px;padding:9px;border:1px solid #cdd6e3;border-radius:10px;margin-top:4px}textarea{font:12px/1.4 ui-monospace,monospace}
.status{border-radius:10px;padding:11px 13px;background:#e5f8f1;color:#105944;overflow-wrap:anywhere}.status.warn{background:#fff1dd;color:#773b04}
.paper header{align-items:center}.paper .switch-view{border-radius:22px;padding:3px;background:#102e8099;display:flex;gap:3px}.bench .switch-view button{font-size:12px;min-height:32px;color:#fff;padding:5px 12px;background:transparent;border-radius:18px}.bench .switch-view button[aria-pressed=true]{background:white;color:#133784}
.status strong{font-weight:650}p{margin:3px 0}.status small{color:inherit}
.actions{display:flex;gap:8px}.actions button{flex:1}
.bench button{border:none;border-radius:11px;min-height:44px;background:#edf2f9;color:#14263e;font-size:13px;font-weight:600;cursor:pointer}
.bench .primary{background:#1556de;color:white;font-size:15px}.bench button:disabled{opacity:.5;cursor:default}
[role=alert]{color:#892222;white-space:pre-wrap;overflow-wrap:anywhere;max-height:170px;overflow:auto}
@media(max-width:760px){.bench{grid-template-columns:1fr;gap:10px}.paper{min-height:235px}.paper svg{height:23vh}.paper header,.paper footer{padding:9px}}
</style>
