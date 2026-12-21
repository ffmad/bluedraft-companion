<template>
  <section class="structure" aria-label="Structure rehearsal" @drop.prevent.stop @keydown.esc.stop="back">
    <FilmStage v-if="film&&item" :catalog :source="file('take.glb')" :clip="0" :camera="item.audit.entry" @close="film=false"/>
    <template v-else>
      <header>
        <button type="button" :disabled="!!busy" @click="back">← Direction</button>
        <strong>Structures</strong>
        <select v-if="scenes.length" aria-label="Saved structures" :value="item?.id||''" :disabled="!!busy" @change="open(($event.target as HTMLSelectElement).value)">
          <option value="" disabled>Recent scenes</option>
          <option v-for="s in scenes" :key="s.id" :value="s.id">{{s.title}} · v{{s.version}}</option>
        </select>
        <span class="grow"/>
        <button v-if="item" :disabled="!!busy" @click="reset">New</button>
        <button v-if="item" :disabled="!!busy||dirty" @click="action('reuse')">New scene from this</button>
        <button v-if="item" class="blue" :disabled="!!busy||dirty" @click="film=true">Edit shots ↗</button>
      </header>
      <div class="alert" v-if="error" role="alert">{{error}}</div>
      <div v-if="busy" role="status" class="working">{{busy}}</div>
      <div v-if="!item||!recipe" class="welcome">
        <div class="plate">
          <svg viewBox="0 0 360 306" aria-hidden="true">
            <defs><pattern id="grid-st" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M0 20V0H20" fill="none" stroke="white" opacity=".17"/></pattern></defs>
            <rect width="360" height="306" fill="url(#grid-st)"/>
            <g fill="none" stroke="white" opacity=".72"><path d="M16 265L235 195L350 240M126 285L340 216M84 302V42L320 112M58 234L301 290" stroke-dasharray="4 5"/><path d="M280 127C315 174 246 236 211 240" stroke-dasharray="5 5"/></g>
            <g stroke="#ebf9ff" stroke-width="1.2" stroke-linejoin="round">
              <path fill="#bdd6ff" d="M94 232V44L115 36V224Z"/><path fill="#709dff" d="M94 232V44L74 38V226Z"/><path fill="white" d="M74 38L95 30L115 36L94 44Z"/>
              <path fill="#2d5bcd" d="M94 65L243 112V130L94 83Z"/><path fill="#a2caff" d="M94 65L115 57L264 104L243 112Z"/><path fill="#6297ff" d="M243 112L264 104V122L243 130Z"/>
              <path fill="#ff865a" d="M203 120L237 131V159L203 148Z"/><path fill="#ffbf81" d="M237 131L260 122V150L237 159Z"/>
            </g>
            <circle cx="104" cy="77" r="17" fill="none" stroke="white"/><circle cx="104" cy="77" r="4" fill="white"/>
            <path d="M234 174V218M224 208L234 218L244 208" stroke="white" fill="none" stroke-width="3"/>
          </svg>
          <span>01 &nbsp; LIGHT MAST</span>
        </div>
        <div class="start">
          <small>STRUCTURE REHEARSAL</small>
          <h1>Where will it give?</h1>
          <p>Set the load, follow the first joint to let go and turn the fall into a shot.</p>
          <button class="blue" :disabled="!!busy" @click="run({action:'example'})">Rehearse the light mast →</button>
          <details class="stock">
            <summary>Cut a solid into pieces</summary>
            <p>Place a break in a painted rail. Follow the exposed faces as the loose section falls.</p>
            <div class="rail" :style="{'--cut':breakPoint+'%'}"><i/><b/></div>
            <label>Shoulder position · {{breakPoint}}%
              <input type="range" min="23" max="52" v-model.number="breakPoint" aria-label="Shoulder position"/>
            </label>
            <button :disabled="!!busy" @click="run({action:'cut-sample',position:breakPoint/100})">Cut and rehearse rail →</button>
          </details>
          <details>
            <summary>Use your own assembly</summary>
            <p>Use 3–8 rigid parts with one fixed support. Each collider needs its own closed box mesh. Choose an assembly JSON or an embedded GLB and a matching recipe.</p>
            <p>For a single solid, select the GLB with a cut plan JSON. Planes use mesh-local coordinates. Leave out the load setup for a static split.</p>
            <select v-if="assets.length" v-model="project" aria-label="Use a project model">
              <option value="">Local GLB or assembly</option>
              <option v-for="p in assets" :key="p.id" :value="p.id">{{p.displayName||p.name}}</option>
            </select>
            <input aria-label="Assembly files" :disabled="!!busy" type="file" accept=".glb,.json" multiple @change="attach">
          </details>
          <section v-if="still" class="result" role="status">
            <small>GEOMETRY ONLY</small><strong>{{still.cut.parts}} pieces · No motion proof</strong>
            <span>{{still.reason}}</span>
            <button @click="saveSplit(false)">Download split GLB</button>
            <button @click="saveSplit(true)">Download surface origins</button>
          </section>
        </div>
      </div>
      <div v-else class="work">
        <div class="stage">
          <div class="stagebar">
            <strong>{{item.title}}</strong><span>v{{item.version}}</span><span class="grow"/>
            <button :aria-pressed="!gpu" @click="toggle(false)">GLB</button>
            <button :aria-pressed="gpu" @click="toggle(true)">GPU poses</button>
          </div>
          <div class="picture">
            <SceneExplore ref="viewer" :key="item.key+gpu" :src="file('take.glb')" :poses="gpu?poses:undefined"
              :entry="item.audit.entry" :director="true" :animated="true" :floor="recipe.floor_y_m"
              @draws="stats=$event" @ready="ready" @position="position" @error="error=$event"/>
            <span class="inset">{{eventName}}</span>
          </div>
          <div v-if="rated" class="transport">
            <strong>Rated hold</strong><span>{{item.recipe.load.rated_n}} N · assembly stayed fixed</span>
          </div>
          <div v-else class="transport">
            <button class="play" :disabled="!loaded" @click="viewer?.togglePlay()">{{playing?'Pause':'Play'}}</button>
            <time>{{time.toFixed(2)}} s</time>
            <input type="range" min="0" :max="recipe.duration_s" step=".001" :value="time" aria-label="Rehearsal time" @input="viewer?.jump(Number(($event.target as HTMLInputElement).value))"/>
            <time>{{recipe.duration_s.toFixed(2)}} s</time>
          </div>
          <div v-if="!rated" class="events">
            <button v-for="(e,i) in important" :key="i" @click="viewer?.jump(e.time_s)">
              <i :class="e.kind"/>{{describe(e)}} · {{e.time_s.toFixed(3)}} s
            </button>
          </div>
        </div>
        <aside>
          <div class="result" :class="{verified:!dirty&&item.status==='verified'}">
            <small>{{dirty?'UNREHEARSED EDIT':item.stale?'RECHECK REQUIRED':item.status.toUpperCase()}}</small>
            <strong>{{dirty?'Showing the previous take':item.checks.rated_hold?'Rated load held':'Rated hold unproven'}}</strong>
            <span>Authored limits · simulation only</span>
            <button type="button" v-if="item.status==='verified'&&!dirty&&!playing" @click="compare">{{rated?'Return to overload':'Compare with rated hold'}}</button>
          </div>
          <details v-if="item.cut" class="surface">
            <summary>{{item.cut.parts}} pieces · {{item.cut.interfaces.length}} cuts</summary>
            <p>All {{item.cut.faces}} exterior triangles accounted for. {{item.cut.images}} embedded {{item.cut.images===1?'image':'images'}} retained. {{item.cut.interior}} new interior triangles.</p>
            <div class="check" v-for="c in item.cut.interfaces" :key="c.id">{{c.id}}<span class="grow"/>{{(c.area_m2*10000).toFixed(2)}} cm²</div>
          </details>
          <form @submit.prevent="action('edit')">
            <label>Connection
              <select v-model.number="edge" aria-label="Connection">
                <option v-for="(b,i) in recipe.bonds" :value="i" :key="b.id">{{b.a}} → {{b.b}} · {{b.id}}</option>
              </select>
            </label>
            <div class="pair">
              <label>Force · N<input type="number" min=".001" step="any" required v-model.number="recipe.bonds[edge].max_force_n"/></label>
              <label>Torque · Nm<input type="number" min=".001" step="any" required v-model.number="recipe.bonds[edge].max_torque_nm"/></label>
            </div>
            <table v-if="!dirty&&peaks.length">
              <caption>Peak load at {{recipe.bonds[edge].id}}</caption>
              <thead><tr><th>Test</th><th>Force</th><th>Torque</th></tr></thead>
              <tbody><tr v-for="p in peaks" :key="p.kind">
                <td>{{p.kind}}</td>
                <td :class="{exceeds:p.force>recipe.bonds[edge].max_force_n}">{{p.force.toFixed(1)}} N</td>
                <td :class="{exceeds:p.torque>recipe.bonds[edge].max_torque_nm}">{{p.torque.toFixed(1)}} Nm</td>
              </tr></tbody>
            </table>
            <label>Load on
              <select v-model="recipe.load.body" @change="moveLoad">
                <option v-for="p in recipe.bodies.filter(v=>!v.held)" :key="p.id" :value="p.id">{{p.id}}</option>
              </select>
            </label>
            <div class="pair">
              <label>Rated · N<input type="number" min="0" step="any" required v-model.number="recipe.load.rated_n"/></label>
              <label>Overload · N<input type="number" min=".001" step="any" required v-model.number="recipe.load.overload_n"/></label>
            </div>
            <details><summary>Mass, anchor & timing</summary>
              <label v-for="body in recipe.bodies" :key="body.id">{{body.id}} · kg
                <input type="number" min=".001" step="any" required v-model.number="body.mass_kg">
              </label>
              <div class="pair">
                <label>Start · s<input type="number" min="0" step=".001" required v-model.number="recipe.load.start_s"></label>
                <label>Pulse · s<input type="number" min=".001" step=".001" required v-model.number="recipe.load.duration_s"></label>
              </div>
              <div class="coords" v-for="(point,k) in [recipe.bonds[edge].at_m,recipe.load.at_m]" :key="k">
                <label v-for="(axis,i) in ['X','Y','Z']" :key="axis">{{k?'Load':'Joint'}} {{axis}} · m
                  <input type="number" step="any" :readonly="!!item.cut&&k===0" required v-model.number="point[i]">
                </label>
              </div>
            </details>
            <div class="pair actions">
              <button type="button" :disabled="!!busy||(!item.previous&&!dirty)" @click="undo">{{dirty?'Discard edit':'Undo'}}</button>
              <button class="blue" type="submit" :disabled="!!busy">Rehearse</button>
            </div>
          </form>
          <details>
            <summary>Evidence & playback</summary>
            <p>Comparison of two integration steps through first impact. Final settling can vary.</p>
            <p v-if="item.diagnostics?.convergence">Final pose difference {{(1000*item.diagnostics.convergence.final_pos_diff_m).toFixed(1)}} mm · {{item.diagnostics.convergence.final_rot_diff_deg.toFixed(2)}}°</p>
            <p>Maximum playback error {{(item.audit.max_m*1000).toFixed(4)}} mm · {{item.audit.max_deg.toFixed(4)}}°</p>
            <p v-if="stats">{{stats.color}} color / {{stats.shadow}} shadow draws · {{stats.triangles}} triangles<br>{{stats.buffers}} geometry + {{stats.table}} pose bytes</p>
            <div v-for="(ok,key) of item.checks" :key="key" class="check">
              <span>{{String(key).replaceAll('_',' ').replace(/ (m|s)$/, ' · $1')}}</span><span>{{ok===true?'Pass':ok===false?'Fail':Number(ok.toFixed(6))}}</span>
            </div>
            <p>Saving keeps this observation in the local Brain for this exact revision.</p>
            <button :disabled="!!busy||dirty||!item.remembered&&(!item.enabled||item.status!=='verified')" @click="action(item.remembered?'forget':'remember')">{{item.remembered?'Forget observation':'Remember observation'}}</button>
          </details>
          <details>
            <summary>Download this take</summary>
            <a v-for="name in downloads" :key="name" :href="file(name)" :download="name">{{name}} ↓</a>
          </details>
        </aside>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import {computed,onMounted,ref,shallowRef,watch} from 'vue'
import type {ProjectSummary} from '../types'
import type {useDesktopModels} from '../utils/desktopModels'
import type {RigidLayout} from '../../packages/viewer/rigidPlayback'
import FilmStage from './FilmStage.vue'
import SceneExplore from './SceneExplore.vue'
const {catalog,projects}=defineProps<{catalog:ReturnType<typeof useDesktopModels>;projects?:ProjectSummary[]}>()
const emit=defineEmits<{close:[]}>()
type EventKey={time_s:number;kind:string;body_id:string;bond_id?:string;other_id?:string}
type Recipe={duration_s:number;floor_y_m:number;load:{body:string;duration_s:number;start_s:number;rated_n:number;overload_n:number;at_m:number[]};
  bodies:{id:string;held:boolean;mass_kg:number}[];bonds:{id:string;a:string;b:string;at_m:number[];max_force_n:number;max_torque_nm:number}[]}
type Row={id:string;title:string;version:number}
type Peak={id:string;peak_force_n:number;peak_torque_nm:number}
type Cut={parts:number;images:number;faces:number;interior:number;interfaces:{id:string;area_m2:number}[]}
const breakPoint=ref(35)
const still=shallowRef<{cut:Cut;reason:string;model:string;provenance:string}>()
function saveSplit(report:boolean){
  if(!still.value)return
  const bytes=Uint8Array.from(atob(report?still.value.provenance:still.value.model),c=>c.charCodeAt(0))
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([bytes],{type:report?'application/json':'model/gltf-binary'}))
  a.download=report?'provenance.json':'split.glb'
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
type Take=Row&{cut?:Cut;diagnostics?:{rated_bonds?:Peak[];overload_bonds?:Peak[];convergence?:{final_pos_diff_m:number;final_rot_diff_deg:number}};key:string;recipe:Recipe;layout:RigidLayout;enabled:boolean;remembered:boolean;status:string;previous?:Recipe;stale:boolean;
  checks:Record<string,boolean|number>;events:EventKey[];moments:{id:string;center_m:number[]}[];
  audit:{entry:{eye:number[];target:number[];fov:number};max_m:number;max_deg:number}}
const assets=computed(()=>projects?.filter(p=>p.primaryGlbUrl&&!p.archived)??[])
const scenes=ref<Row[]>([]),item=shallowRef<Take>(),recipe=ref<Recipe>(),edge=ref(0),project=ref('')
const busy=ref(''),error=ref(''),gpu=ref(false),film=ref(false),time=ref(0),playing=ref(false),loaded=ref(false)
const stats=ref<{color:number;shadow:number;triangles:number;buffers:number;table:number}>()
const viewer=ref<InstanceType<typeof SceneExplore>>(),poses=shallowRef<{layout:RigidLayout;bytes:ArrayBuffer}>()
const downloads=computed(()=>['take.glb','poses.bin','layout.json','source.glb','recipe.json','result.json','binding.json',...(item.value?.cut?['split.glb','cuts.json','provenance.json']:[])])
const dirty=computed(()=>!!item.value&&JSON.stringify(item.value.recipe)!==JSON.stringify(recipe.value))
const rated=ref(false)
let compareTime=0
function compare(){
  if(!rated.value){compareTime=time.value; viewer.value?.jump(0)}
  else viewer.value?.jump(compareTime)
  rated.value=!rated.value
}
watch(dirty,changed=>{if(changed&&rated.value)compare()})
const peaks=computed(()=>{
  const id=recipe.value?.bonds[edge.value]?.id
  const d=item.value?.diagnostics
  return (['rated_bonds','overload_bonds'] as const).flatMap(k=>{
    const r=d?.[k]?.find(p=>p.id===id)
    return r?[{kind:k==='rated_bonds'?'Rated':'Overload',force:r.peak_force_n,torque:r.peak_torque_nm}]:[]
  })
})
const important=computed(()=>item.value?.events.filter((e,i,all)=>e.kind==='release'||i===all.findIndex(x=>x.kind==='impact'&&x.body_id===e.body_id)).slice(0,12)??[])
const describe=(e:EventKey)=>e.kind==='release'?'Release · '+e.bond_id:'Contact · '+e.body_id+' / '+e.other_id
const eventName=computed(()=>{
  if(rated.value)return 'Rated hold · '+item.value?.recipe.load.rated_n+' N'
  const event=important.value.filter(e=>e.time_s<=time.value+1e-5).at(-1)
  return event?describe(event):'Assembled'
})
function position(t:number,p:boolean){time.value=t;playing.value=p}
let viewPose:Take['audit']['entry']|undefined
let restoreTime=0
function toggle(v:boolean){if(v!==gpu.value){viewPose=viewer.value?.camera();restoreTime=time.value;loaded.value=false;gpu.value=v;stats.value=undefined}}
function ready(){loaded.value=true;if(viewPose)viewer.value?.restore(viewPose);viewPose=undefined;if(restoreTime)viewer.value?.jump(restoreTime);restoreTime=0}
function address(id=''){
  const url=new URL(location.href)
  url.searchParams.set('structure',id)
  window.history.replaceState(window.history.state,'',url)
}
function reset(){still.value=undefined;item.value=undefined;recipe.value=undefined;poses.value=undefined;error.value='';address()}
function back(){if(film.value)film.value=false;else if(!busy.value)emit('close')}
function moveLoad(){
  if(!recipe.value)return
  const center=item.value?.moments.find(m=>m.id===recipe.value!.load.body)?.center_m
  if(center)recipe.value.load.at_m=[...center]
}
function file(name:string,take=item.value!){
  return '/api/structure?'+new URLSearchParams({id:take.id,key:take.key,file:name})
}
function open(id:string){return run({action:'open',id})}
function action(action:string){
  const take=item.value!
  return run({action,id:take.id,key:take.key,...(action==='edit'?{recipe:recipe.value}:{})})
}
function undo(){if(dirty.value)recipe.value=structuredClone(item.value!.recipe);else void action('undo')}
async function request(data:object){
  const res=await fetch('/api/structure',{method:'POST',headers:{'Content-Type':'application/json','X-Bluedraft-Build':'1'},body:JSON.stringify(data)})
  const value=await res.json()
  if(!res.ok)throw Error(value.error||'Rehearsal unavailable.')
  return value
}
async function run(input:{action:string;[key:string]:unknown}){
  if(busy.value)return
  still.value=undefined
  busy.value=input.action.startsWith('cut')?'Tracing surfaces and checking each cut…':['edit','example','assembly','project','import','undo','reuse'].includes(input.action)?'Checking loads and contacts…':'Opening…'
  error.value=''
  try{
    const result=await request(input)
    if(result.staticOnly){still.value=result;return}
    scenes.value=result.scenes
    if(input.action==='list')return
    const take:Take=result
    if(item.value?.key!==take.key){
      const res=await fetch(file('poses.bin',take))
      if(!res.ok)throw Error('Could not open these poses.')
      poses.value={layout:take.layout,bytes:await res.arrayBuffer()}
      rated.value=false;restoreTime=0;loaded.value=false;time.value=0;gpu.value=false;edge.value=0
    }
    item.value=take;recipe.value=structuredClone(take.recipe);address(take.id)
  }catch(e){error.value=(e as Error).message}finally{busy.value=''}
}
async function attach(event:Event){
  const input=event.target as HTMLInputElement,files=Array.from(input.files??[]);input.value=''
  try{
    const json=files.find(f=>f.name.toLowerCase().endsWith('.json')),model=files.find(f=>f.name.toLowerCase().endsWith('.glb'))
    if(!json||json.size>1024*1024)throw Error('Select a small assembly or recipe JSON.')
    const spec=JSON.parse(await json.text())
    const cut=spec.plan?{action:'cut',plan:spec.plan,setup:spec.setup}:undefined
    if(cut&&project.value)return run({...cut,project:project.value})
    if(cut&&!model)throw Error('Select the cut plan and original GLB together.')
    if(project.value)return run({action:'project',project:project.value,recipe:spec})
    if(!model)return run({action:'assembly',design:spec})
    if(model.size>16*1024*1024)throw Error('Use an embedded model under 16 MB.')
    const glb=await new Promise<string>((resolve,reject)=>{
      const r=new FileReader()
      r.onerror=()=>reject(Error('Unreadable model.'))
      r.onload=()=>resolve(String(r.result).split(',')[1])
      r.readAsDataURL(model)
    })
    if(cut)return run({...cut,title:model.name.replace(/\.glb$/i,''),glb})
    await run({action:'import',title:model.name.replace(/\.glb$/i,''),glb,recipe:spec})
  }catch(e){error.value=(e as Error).message}
}
onMounted(async()=>{
  const id=new URLSearchParams(location.search).get('structure')
  address(id??'')
  if(id)await open(id)
  else await run({action:'list'})
})
</script>

<style scoped>
.rail{height:28px;background:repeating-linear-gradient(117deg,#275bbb 0 24px,#d2e5ff 24px 33px);border-radius:4px;position:relative;margin:14px 0}
.rail i,.rail b{position:absolute;top:-3px;bottom:-3px;width:3px;background:#ed591c;outline:2px solid #fff}
.rail i{left:var(--cut)}
.rail b{left:76.67%}
.stock input{padding:0;accent-color:#2155dd}
.stock button{width:100%}
.surface{margin-top:12px}
.structure{flex:1;min-height:0;display:flex;flex-direction:column;background:#f4f6fa;color:#19263a}
header,.stagebar,.transport,.events,.check{display:flex;align-items:center;gap:9px}
header,.stagebar{padding:12px 16px;background:#fff;border-bottom:1px solid #dde3ed}
header strong{font-weight:650;font-size:18px;letter-spacing:-.04em;margin-right:12px}
.grow{flex:1}
button,select,input{font:inherit;min-width:0;min-height:38px;background:#f2f5f9;color:#16223c;border:1px solid transparent;border-radius:10px;padding:7px 12px;line-height:1.35}
select{display:block;width:196px;max-width:230px;height:38px;appearance:none !important;-webkit-appearance:none !important;-moz-appearance:none !important;padding:0 30px 0 12px;line-height:36px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%234b5a72' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:12px}
select::picker-icon,select::-ms-expand{display:none}
button,select,summary{cursor:pointer}
button:hover,button[aria-pressed=true]{background:#e5edff;color:#153ab2}
button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #99b9ff}
button:disabled{opacity:.52;cursor:default}
.blue,.play{background:#214ee9;color:white;font-weight:600}
.blue:hover,.play:hover{background:#133bbf;color:white}
.welcome{display:grid;grid-template-columns:1fr 1fr;max-width:880px;gap:56px;padding:40px;margin:auto;align-items:center}
.plate{border-radius:24px;background:linear-gradient(147deg,#265eff,#1434b0);color:white;overflow:hidden;box-shadow:0 12px 34px #173c9e26}
.plate span{display:block;margin:12px 26px 26px;letter-spacing:.1em;font-size:11px}
.start{display:grid;gap:16px}
.start small{color:#234bd1}
.start h1{font-size:clamp(34px,4vw,58px);line-height:1.01;letter-spacing:-.06em;font-weight:650;margin:0}
.start p{font-size:16px;line-height:1.55;margin:0;color:#525d74}
.start .blue{min-height:48px;justify-self:start;padding-inline:20px}
.start details p{font-size:13px}
.start details>*{margin-block:10px;max-width:100%}
.work{display:grid;grid-template-columns:minmax(0,1fr) 310px;min-height:0;flex:1;gap:12px;padding:12px}
.stage,aside{background:white;border-radius:18px;border:1px solid #e2e7f0;overflow:auto}
.stage{display:flex;flex-direction:column}
.stagebar span,.transport time,.check{color:#536178;font-variant-numeric:tabular-nums;font-size:12px}
.stagebar button{font-size:12px;min-height:32px}
.picture{position:relative;flex:1;min-height:300px}
.picture :deep(.explore),.picture :deep(.viewport){height:100%;width:100%;border-radius:0;aspect-ratio:auto}
.picture :deep(.explore>small){display:none}
.picture :deep(.viewport span){color:#20314b}
.inset{position:absolute;inset:16px auto auto 16px;padding:6px 11px;background:#fffD;backdrop-filter:blur(12px);border-radius:30px;font-size:12px;pointer-events:none}
.transport,.events{padding:14px 18px}
.transport input{flex:1;width:100%;accent-color:#214ee9;padding:0}
.play{min-width:72px}
.events{padding-top:0;overflow:auto;min-height:52px}
.events button{flex:0 0 auto;white-space:nowrap;font-size:12px}
.events i{display:inline-block;width:7px;height:7px;background:#2457d9;border-radius:100%;margin-right:5px}
.events .release{background:#db541a}
aside{padding:15px}
.result{display:grid;gap:5px;padding:15px;border-radius:12px;background:#fff4dd;color:#83410d}
.verified{background:#e1f5ef;color:#115c4d}
small{font-size:10px;letter-spacing:.13em;font-weight:700}
.result strong{font-size:17px;letter-spacing:-.025em}
.result span,details,.alert,.working{font-size:13px}
form{display:grid;gap:15px;margin-block:18px}
label{display:grid;gap:5px;color:#505e74;font-size:12px;font-weight:550}
label input{display:block;width:100%;max-width:none;border:1px solid #e0e6ef;background:white;font-size:14px}
label select{display:block;width:100%;max-width:none;height:38px;padding:0 30px 0 12px;line-height:36px;border:1px solid #e0e6ef;background-color:white;appearance:none;-webkit-appearance:none;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%234b5a72' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:12px;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pair,.coords{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
.coords{grid-template-columns:repeat(3,minmax(0,1fr))}
.coords input{padding:4px}
.actions{grid-template-columns:1fr 1.4fr}
.result button{font-size:12px;min-height:32px;margin-top:6px;background:#ffffffbb;color:inherit}
table{font-size:12px;text-align:right;font-variant-numeric:tabular-nums}
caption{text-align:left;font-weight:600;margin-bottom:4px}
th{font-weight:500;color:#576884}
td,th{padding:2px 0}
tr>:first-child{text-align:left}
.exceeds{color:#a63a12;font-weight:650}
details{border-top:1px solid #e4e8ef;padding-block:12px}
details label,details .pair,details .coords{margin-top:9px}
summary{font-weight:600}
.check{justify-content:space-between;padding-block:4px}
details a{display:block;color:#143ebc;padding:7px 0}
.working,.alert{padding:10px 18px;background:#e5efff;color:#183b8c}
.alert{background:#ffe9e6;color:#932919}
@media(max-width:760px){
  .structure{overflow:auto;display:block}
  .welcome,.work{grid-template-columns:minmax(0,1fr);padding:10px}
  .welcome{gap:20px;max-width:400px;padding:22px}
  .plate{width:min(100%,235px)}
  header{flex-wrap:wrap;padding:10px;gap:6px}
  header select{max-width:148px}
  .grow{display:none}
  header button{font-size:12px}
  .stagebar{padding:10px;gap:6px}
  .stagebar strong{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .stagebar button{padding:6px 8px}
  .picture{flex:none;height:38svh;overflow:hidden}
  .transport,.events{padding:9px}
  aside{overflow:visible}
}
</style>

<style>
/* Native Dark Mode support for Structures Studio */
html[data-theme="dark"] .structure.structure{background:#0b101b;color:#eef2fb;color-scheme:dark}
html[data-theme="dark"] .structure.structure header,
html[data-theme="dark"] .structure.structure .stagebar{background:#121926;border-bottom-color:#243044}
html[data-theme="dark"] .structure.structure .stage,
html[data-theme="dark"] .structure.structure aside{background:#121926;border-color:#243044}
html[data-theme="dark"] .structure.structure button,
html[data-theme="dark"] .structure.structure input{background:#192233;color:#eef2fb;border-color:#2b384f}
html[data-theme="dark"] .structure.structure select::picker-icon,
html[data-theme="dark"] .structure.structure select::-ms-expand{display:none}
html[data-theme="dark"] .structure.structure select{appearance:none !important;-webkit-appearance:none !important;background-color:#192233;color:#eef2fb;border-color:#2b384f;padding:0 30px 0 12px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%2394a3b8' d='M2.4 4.2a.75.75 0 0 1 1.06.04L6 6.96l2.54-2.72a.75.75 0 1 1 1.1 1.02l-3.1 3.32a.75.75 0 0 1-1.08 0L2.36 5.26a.75.75 0 0 1 .04-1.06z'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 10px center;background-size:12px}
html[data-theme="dark"] .structure.structure button:hover,
html[data-theme="dark"] .structure.structure button[aria-pressed=true]{background:#1d3257;color:#93c5fd;border-color:#3b66b8}
html[data-theme="dark"] .structure.structure .blue,
html[data-theme="dark"] .structure.structure .play{background:#2563eb;color:#ffffff;border-color:transparent}
html[data-theme="dark"] .structure.structure .blue:hover,
html[data-theme="dark"] .structure.structure .play:hover{background:#1d4ed8;color:#ffffff}
html[data-theme="dark"] .structure.structure .start small{color:#60a5fa}
html[data-theme="dark"] .structure.structure .start p,
html[data-theme="dark"] .structure.structure .stagebar span,
html[data-theme="dark"] .structure.structure .transport time,
html[data-theme="dark"] .structure.structure .check,
html[data-theme="dark"] .structure.structure label,
html[data-theme="dark"] .structure.structure th{color:#94a3b8}
html[data-theme="dark"] .structure.structure .inset{background:rgba(15,23,42,.86);color:#e2e8f0;border:1px solid rgba(148,163,184,.22)}
html[data-theme="dark"] .structure.structure .result{background:rgba(245,158,11,.16);color:#fcd34d}
html[data-theme="dark"] .structure.structure .verified{background:rgba(16,185,129,.16);color:#6ee7b7}
html[data-theme="dark"] .structure.structure .result button{background:rgba(15,23,42,.55);color:inherit;border-color:rgba(255,255,255,.18)}
html[data-theme="dark"] .structure.structure details{border-top-color:#243044}
html[data-theme="dark"] .structure.structure details a{color:#60a5fa}
html[data-theme="dark"] .structure.structure .working{background:rgba(59,130,246,.16);color:#93c5fd}
html[data-theme="dark"] .structure.structure .alert{background:rgba(244,63,94,.16);color:#fda4af}
html[data-theme="dark"] .structure.structure .exceeds{color:#fb923c}
</style>
