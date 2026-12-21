<template>
  <dialog ref="dialog" class="darkroom" aria-label="Live shot editor" @cancel.prevent="leave" @keydown="hotkeys">
    <template v-if="!shot">
      <div class="picker">
        <header>
          <div><small>BLUEDRAFT / FILM</small><h2>{{ target ? 'Preparing the shot' : 'Film a model' }}</h2></div>
          <button aria-label="Close" :disabled="saving" @click="leave"><Icon name="x"/></button>
        </header>
        <p v-if="error" class="warn" role="alert">{{error}}</p>
        <template v-if="!target">
          <p>Pick a model for a three-second camera move. The film gets its own copy. Your model stays as it is.</p>
          <input type="search" v-model="query" placeholder="Find a model or workspace" aria-label="Find a model"/>
          <div class="choose">
            <button v-for="m in choices" :key="m.id" :disabled="saving" @click="newFilm(m)">
              <img v-if="m.cover" :src="m.cover" loading="lazy" alt="" /><Icon v-else name="cube" :size="26"/>
              <span><strong>{{m.label}}</strong><em>{{m.workspace}} · {{m.id}}</em></span><Icon name="chevron-right" />
            </button>
            <p v-if="!choices.length && !error">{{models===null?'Loading models…':query?'No matching models.':'Build a model to start filming.'}}</p>
          </div>
        </template>
        <p v-else-if="!error">Loading the camera and subjects…</p>
      </div>
    </template>
    <section v-else class="room">
      <header>
        <button class="back" aria-label="Back to the timeline" @click="leave" :disabled="saving"><Icon name="chevron-left"/></button>
        <div class="title"><small>LIVE SHOT<span> &nbsp; / &nbsp; {{ shot.shotId }}</span></small><b>{{shot.title}}</b></div>
        <button aria-label="Undo" @click="undo" :disabled="!past.length || saving"><Icon name="undo"/></button>
        <button aria-label="Redo" @click="redo" :disabled="!future.length || saving"><Icon name="redo"/></button>
        <button class="apply" :disabled="saving" @click="save(false)">{{saving?'Saving…':dirty?'Save draft':'Done'}}</button>
        <button class="primary" :disabled="saving" @click="save(true)"><Icon name="film"/><span>Build film</span></button>
      </header>
      <div class="workspace">
        <main class="monitor" :data-mounts="result?.mounts">
          <div class="topstrip">
            <span role="status" :class="{busy:working}"><i></i>{{status}}</span>
            <button v-if="result && !working && !stale" @click="refine" :disabled="result.spp>=96 || saving" title="Refine to 96 samples per pixel">
              <Icon name="sparkles" :size="15"/>{{result.spp===96?'Refined':'Refine'}}
            </button>
            <button @click="grid=!grid" title="Rule of thirds" aria-label="Rule of thirds" :aria-pressed="grid"><Icon name="grid" :size="16"/></button>
            <button @click="compare=!compare" aria-label="Compare realtime and final" :aria-pressed="compare" :disabled="!canCompare">
              <Icon name="compare" :size="17"/><span>Compare</span>
            </button>
          </div>
          <div class="matte">
            <div ref="screen" class="screen" :class="{compare,grid,grabbing:dragging,pick:tool==='focus'}"
              :style="{'--aspect':String(aspect),'--wipe':wipe+'%'}"
              @pointerdown="begin" @pointermove="move" @pointerup="end" @pointercancel="cancel">
              <img v-if="result" :src="result.image" :alt="'Rendered frame '+(result.frame+1)" draggable="false"/>
              <div v-else class="loading"><Icon name="camera" :size="38"/> {{error?'Frame unavailable':'Setting the light…'}}</div>
              <template v-if="compare && canCompare">
                <img :src="fastImage" alt="Realtime preview" class="fast" draggable="false"/>
                <strong class="lt">Realtime</strong><strong class="rt">Path traced</strong><div class="split"></div>
                <input class="wipe" aria-label="Realtime and path-traced split" type="range" min="0" max="100" v-model.number="wipe" />
              </template>
              <span v-if="focusPin && !compare" class="pin" :style="{left:focusPin.x*100+'%',top:focusPin.y*100+'%'}"></span>
            </div>
          </div>
          <div class="hint">
            <span>{{tip || (compare?'Slide across the frame to compare lighting.':tools[tool].tip)}}</span>
            <span v-if="result" class="detail">{{result.backend}} · {{result.width}} × {{result.height}}</span>
          </div>
          <div class="scrub">
            <button @click="frame--" aria-label="Previous frame" :disabled="frame===0"><Icon name="chevron-left"/></button>
            <output>{{time.toFixed(2)}}s</output>
            <div class="track">
              <i v-for="k in ticks" :key="k" :style="{left:k+'%'}"></i>
              <input aria-label="Frame" type="range" v-model.number="frame" :max="shot.frames-1" min="0" step="1"/>
            </div>
            <output>{{frame+1}} / {{shot.frames}}</output>
            <button @click="frame++" aria-label="Next frame" :disabled="frame>=shot.frames-1"><Icon name="chevron-right"/></button>
          </div>
        </main>
        <aside>
          <nav aria-label="Edit tools">
            <button v-for="(option,id) in tools" :key="id" :aria-pressed="tool===id" @click="tool=id; compare=false">
              <Icon :name="option.icon"/>{{option.name}}
            </button>
          </nav>
          <div class="controls" :inert="saving">
            <div v-if="error" class="warn" role="alert">{{error}} <button @click="schedule()">Retry</button></div>
            <div v-if="discard" class="warn" role="alert" ref="warning">
              Discard these shot edits?
              <div class="pair"><button @click="discard=false">Keep editing</button><button @click="exit(false,true)">Discard</button></div>
            </div>
            <div class="pair mode">
              <button :aria-pressed="!animate" @click="animate=false">Whole shot</button>
              <button :aria-pressed="animate" @click="animate=true">◇ Keyframe</button>
            </div>
            <label v-if="tool==='subject'" class="who">
              <span>Subject</span>
              <select v-model.number="actor" aria-label="Subject">
                <option v-for="(name,i) in shot.actors" :key="name" :value="i">{{name}}</option>
              </select>
            </label>
            <div v-if="tool==='focus' && shot.lockFocus" class="lock">
              <span v-if="!changes['camera.focus']"><Icon name="focus" :size="16"/> Following {{shot.subjectId}} {{result?.focus?.toFixed(3)}} m</span>
              <button v-else @click="restoreFocus">Follow {{shot.subjectId}} again</button>
            </div>
            <div v-if="tool==='focus'" class="focuschoice">
              <button :aria-pressed="scalar('camera.fstop')===0" @click="set('camera.fstop',0)">Deep focus</button>
              <button v-for="a in [1.6,2.8,5.6]" :key="a" :aria-pressed="scalar('camera.fstop')===a" @click="set('camera.fstop',a)">ƒ{{a}}</button>
            </div>
            <label v-for="c in (sliderBase?.list || sliders)" :key="c.path+'_'+c.axis" class="control">
              <span>{{c.title}} <b>{{displayReading(c)}}</b></span>
              <input :aria-label="c.title" type="range" :min="c.min" :max="c.max" :step="c.step" :value="reading(c)"
                :disabled="saving" @input="adjust(c,Number(($event.target as HTMLInputElement).value))" @change="releaseSlider"/>
            </label>
            <p v-if="shot.direct && (tool==='camera'||tool==='focus')" class="modehint">Reframing or zooming converts subject tracking into editable camera keys.</p>
            <p class="modehint">{{animate?'Changes here set a key at frame '+(frame+1)+'.':'Adjusts the whole take, including existing keyframes.'}}</p>
            <section v-if="result?.advice && !stale" class="notes">
              <h3><Icon name="brain" :size="16"/> Director’s notes</h3>
              <p v-if="changes['camera.focus'] && findings.some(f=>f.code==='FOCUS_MISS')">Focus is set by hand. These notes still refer to the original subject.</p>
              <p v-if="!findings.length">No issues flagged in this preview.</p>
              <p v-for="(f,i) in findings" :key="i">{{f.message||f.code}}</p>
              <button v-for="(s,i) in result.advice.suggestions" :key="i" @click="applyHint(s)"><Icon name="sparkles" :size="14"/>{{s.label}}</button>
            </section>
            <p v-if="shot.external" class="modehint">Saving embeds this shot in the film. Its original source file stays unchanged.</p>
          </div>
        </aside>
      </div>
    </section>
  </dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, nextTick } from "vue";
import Icon from "./StudioIcon.vue";
import { cineRequest, edit, sample, shiftInFrame, unpackDepth, type Tracks, type Shot, type Preview, type Hint, type Value } from "../scene/cineEdit";

type Target={workspaceId:string;shotId:string};
type Model={id:string;label:string;workspace:string;cover:string|null};
const props=defineProps<{source:Target|null}>();
const emit=defineEmits<{close:[workspaceId:string|null,build:boolean,still?:{workspaceId:string;shotId:string;frame:number;image:string}]}>();
const target=ref(props.source),shot=shallowRef<Shot>(),dialog=ref<HTMLDialogElement>(),screen=ref<HTMLDivElement>();
const models=shallowRef<Model[]|null>(null),query=ref("");
const choices=computed(()=>(models.value||[]).filter(m=>(m.id+' '+m.label+' '+m.workspace).toLowerCase().includes(query.value.toLowerCase())));
const saving=ref(false),discard=ref(false),error=ref(""),tip=ref(""),working=ref(false),status=ref("Preparing…");
const actor=ref(0),frame=ref(0),time=computed(()=>frame.value/(shot.value?.fps||24));
const aspect=computed(()=>shot.value?shot.value.size[0]/shot.value.size[1]:16/9);
const tool=ref<"camera"|"focus"|"light"|"subject">("focus");
const tools={
  camera:{icon:"camera",name:"Frame",tip:"Drag the image to reframe the camera."},
  focus:{icon:"focus",name:"Focus",tip:"Tap a surface in the picture to bring it into focus."},
  light:{icon:"sun",name:"Light",tip:"Drag left or right to turn the sun. Drag up to raise it."},
  subject:{icon:"cube",name:"Subject",tip:"Drag in the image to move the selected subject."},
};
const grid=ref(false),compare=ref(false),wipe=ref(50),animate=ref(false),dragging=ref(false);
const focusPin=ref<{x:number;y:number}|null>(null);
const result=shallowRef<Preview>(),fastImage=ref(""),stale=ref(true);
const findings=computed(()=>result.value?.advice?.findings?.slice(0,3) || []);
const canCompare=computed(()=>!stale.value && !!fastImage.value && result.value?.engine==="pt");
let active:AbortController|undefined, timer:number|undefined, revision=0,seq=0,alive=true,created=false;
let framing=false;
let decoded:Float32Array|undefined;
const changes=shallowRef<Tracks>({}),past=shallowRef<Tracks[]>([]),future=shallowRef<Tracks[]>([]);
const dirty=computed(()=>Object.keys(changes.value).length>0);

async function newFilm(m:Model){
  saving.value=true;
  error.value="";
  try {
    target.value=await cineRequest<Target>("create",{projectId:m.id});
    created=true;
    await open(target.value);
  } catch(e:any){error.value=e.message}
  finally{saving.value=false}
}
async function open(id:Target){
  const data=await cineRequest<Shot>("open",id);
  if(!alive){void cineRequest("close",{token:data.token}).catch(()=>{});return}
  actor.value=Math.max(0,data.actors.indexOf(data.subjectId));
  shot.value=data;
  saving.value=false;
  schedule(0);
}
function releaseOnExit(e:PageTransitionEvent){
  if(!e.persisted&&shot.value)void cineRequest("close",{token:shot.value.token}).catch(()=>{});
}
onMounted(async()=>{
  window.addEventListener('pagehide',releaseOnExit);
  dialog.value?.showModal();
  try{
    if(target.value)await open(target.value);
    else models.value=(await cineRequest<{models:Model[]}>("models")).models;
  }catch(e:any){error.value=e.message}
});
function stop(){
  revision++;
  framing=false;
  window.clearTimeout(timer);
  active?.abort();
  working.value=false;
}
onBeforeUnmount(()=>{
  window.removeEventListener('pagehide',releaseOnExit);
  alive=false;
  stop();
  if(shot.value)void cineRequest("close",{token:shot.value.token}).catch(()=>{});
  dialog.value?.close();
});
function exit(build:boolean,discarding=false){
  const still=!discarding && target.value && result.value && !stale.value ? {...target.value,frame:result.value.frame,image:result.value.image}:undefined;
  emit("close", created?target.value?.workspaceId||null:null, build, still);
}
const warning=ref<HTMLElement>();
function leave(){
  if(saving.value)return;
  if(dirty.value){discard.value=true;void nextTick(()=>warning.value?.scrollIntoView({block:"nearest"}));return}
  exit(false);
}
async function save(build:boolean){
  const s=shot.value;
  if(!s || saving.value)return;
  saving.value=true;
  error.value="";
  stop();
  try{
    if(dirty.value || build){
      await cineRequest("save",{token:s.token,changes:changes.value});
      created=true;
      shot.value=undefined;
    }
    exit(build);
  } catch(e:any){error.value=e.message;status.value="Save failed"}
  finally{saving.value=false}
}
async function render(id:number,engine:"pt"|"realtime",spp:number){
  if(!shot.value||revision!==id||!alive)return;
  const request=++seq;
  const c=new AbortController();
  active=c;
  working.value=true;
  status.value=engine==="pt"?"Refining · "+spp+" spp":"Framing…";
  try{
    const r=await cineRequest<Preview>("frame",{
      token:shot.value.token,seq:request,frame:frame.value,engine,spp,changes:changes.value,
    },c.signal);
    if(revision!==id||r.seq!==request||!alive)return;
    const depth=r.depth&&typeof DecompressionStream!=="undefined"?await unpackDepth(r.depth):undefined;
    if(revision!==id||!alive)return;
    decoded=depth;
    result.value=r;
    stale.value=false;
    if(engine==="realtime")fastImage.value=r.image;
    status.value=engine==="pt"?"Path traced · "+spp+" spp":"Realtime";
    if(engine==="realtime"&&!dragging.value)timer=window.setTimeout(()=>render(id,"pt",4),220);
    if(spp===4)timer=window.setTimeout(()=>render(id,"pt",24),310);
  }catch(e:any){
    if(e.name==="AbortError" || revision!==id)return;
    status.value="Paused";
    error.value=e.message;
  }finally{if(revision===id){working.value=false;framing=false}}
}
function schedule(delay=90){
  if(!shot.value||saving.value)return;
  if(dragging.value && framing)return;
  stop();
  framing=true;
  stale.value=true;
  compare.value=false;
  fastImage.value="";
  status.value="Updating…";
  tip.value="";
  error.value="";
  const id=revision;
  timer=window.setTimeout(()=>render(id,"realtime",1),dragging.value?0:delay);
}
function refine(){stop();void render(revision,"pt",96)}
watch(frame,()=>{focusPin.value=null; schedule()});
watch(tool,()=>{focusPin.value=null;tip.value=""});

function val(key:string,src=changes.value):Value{return sample(src[key]||shot.value!.tracks[key],time.value)}
function scalar(key:string,src=changes.value){return val(key,src) as number}
function vec(key:string,src=changes.value){return val(key,src) as number[]}
const ticks=computed(()=>{
  if(!shot.value || shot.value.frames<2)return [];
  const s=shot.value;
  const values=Object.values({...s.tracks,...changes.value}).flatMap(t=>t.length>1&&t.length<=20?t.map(k=>k.t*s.fps):[]);
  return [...new Set(values.filter(t=>t>=0&&t<s.frames).map(t=>100*t/(s.frames-1)))].slice(0,32);
});

function patch(values:Record<string,Value>,source=changes.value,record=true){
  if(!shot.value||saving.value)return;
  const next={...source};
  for(const [key,target] of Object.entries(values)){
    const track=source[key]||shot.value.tracks[key];
    next[key]=edit(track,key,time.value,target,animate.value);
  }
  if(record){
    past.value=[...past.value.slice(-39),source];
    future.value=[];
  }
  changes.value=next;
  schedule();
}
function set(key:string,target:Value){patch({[key]:target})}
function restoreFocus(){
  const next={...changes.value};
  delete next["camera.focus"];
  past.value=[...past.value.slice(-39),changes.value];
  future.value=[];
  changes.value=next;
  focusPin.value=null;
  schedule();
}
function undo(){
  if(!past.value.length||saving.value)return;
  future.value=[...future.value,changes.value];
  changes.value=past.value.at(-1)!;
  past.value=past.value.slice(0,-1);focusPin.value=null;
  schedule(0);
}
function redo(){
  if(!future.value.length||saving.value)return;
  past.value=[...past.value,changes.value];
  changes.value=future.value.at(-1)!;
  future.value=future.value.slice(0,-1);focusPin.value=null;
  schedule(0);
}
function hotkeys(e:KeyboardEvent){
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="z"){
    e.preventDefault();
    e.shiftKey?redo():undo();
  }
  if((e.target as HTMLElement).matches("input,select")||saving.value)return;
  if(e.key==="ArrowRight")frame.value=Math.min(frame.value+1,(shot.value?.frames||1)-1);
  if(e.key==="ArrowLeft")frame.value=Math.max(frame.value-1,0);
}

function offset(source:Tracks,dx:number,dy:number,depth:number,subject=false):Record<string,Value>{
  const eye=vec("camera.pos",source),aim=vec("camera.target",source);
  const d=shiftInFrame(eye,aim,scalar("camera.roll",source),scalar("camera.fov",source),aspect.value,depth,dx,dy);
  const translate=(v:number[])=>v.map((x,i)=>x+d[i]);
  const pos="actors."+actor.value+".pos";
  return subject?{[pos]:translate(vec(pos,source))}:{"camera.pos":translate(eye),"camera.target":translate(aim)};
}
function distance(src:Tracks){
  const eye=vec("camera.pos",src),aim=vec("camera.target",src);
  return Math.max(.05,Math.hypot(...eye.map((x,i)=>x-aim[i])));
}
function applyHint(s:Hint){
  const p=s.patch;
  const values:Record<string,Value>={};
  if(Number.isFinite(p.evDelta))values.ev=scalar("ev")+p.evDelta!;
  if(Number.isFinite(p.focus))values["camera.focus"]=p.focus!;
  if(Number.isFinite(p.fstop))values["camera.fstop"]=p.fstop!;
  if(p.panX||p.panY)Object.assign(values,offset(changes.value,p.panX??0,p.panY??0,distance(changes.value)));
  if(Object.keys(values).length){focusPin.value=null;patch(values)}
}

type Slider={title:string;path:string;min:number;max:number;step:number;precision:number;unit:string;axis?:number};
const sliders=computed<Slider[]>(()=>{
  if(!shot.value)return [];
  const list:Slider[]=[];
  function add(title:string,path:string,min:number,max:number,step:number,precision:number,unit:string,axis?:number){
    list.push({title,path,min,max,step,precision,unit,axis});
  }
  const d=distance(changes.value);
  const near=scalar("camera.focus");
  if(tool.value==="focus"){
    add("Aperture","camera.fstop",0,Math.max(16,scalar("camera.fstop")),.1,1,"");
    add("Focus distance","camera.focus",.05,Math.max(.15,d*2,near*1.01),d>20?.1:.001,d>20?1:3," m");
    add("Field of view","camera.fov",2,150,1,1,"°");
  }else if(tool.value==="light"){
    add("Exposure","ev",-6,6,.05,2," EV");
    add("Direction","sun.az",-360,360,1,0,"°");
    add("Sun height","sun.el",-10,90,1,0,"°");
    add("Sun power","sun.power",0,Math.max(30,scalar("sun.power")),.1,1,"");
    add("Temperature","sun.temp",1000,10000,50,0," K");
  }else if(tool.value==="camera"){
    add("Field of view","camera.fov",2,150,1,1,"°");
    add("Roll","camera.roll",-90,90,.1,1,"°");
    const pos=vec("camera.pos");
    add("Camera height","camera.pos",pos[2]-d,pos[2]+d,d/500,3," m",2);
    const aim=vec("camera.target");
    add("Aim across","camera.target",aim[0]-d,aim[0]+d,d/500,3," m",0);
    add("Aim height","camera.target",aim[2]-d,aim[2]+d,d/500,3," m",2);
    add("Lens shift X","camera.shift",-1,1,.005,3,"",0);
    add("Lens shift Y","camera.shift",-1,1,.005,3,"",1);
  }else{
    const key="actors."+actor.value, pos=vec(key+".pos");
    add("Turn",key+".rot",-180,180,1,0,"°",2);
    add("Scale",key+".scale",.05,3,.01,2," ×",0);
    for(const [i,name] of ["Across","Depth","Height"].entries())add(name,key+".pos",pos[i]-d,pos[i]+d,d/500,3," m",i);
  }
  return list;
});
function reading(c:Slider,src=changes.value){
  return c.axis===undefined?scalar(c.path,src):vec(c.path,src)[c.axis];
}
function displayReading(c:Slider){
  if(c.path==="camera.focus" && shot.value?.lockFocus && !changes.value[c.path])return "Auto";
  if(c.path==="camera.fstop")return reading(c)===0?"Deep focus":"ƒ/"+reading(c).toFixed(c.precision);
  return reading(c).toFixed(c.precision)+c.unit;
}
const sliderBase=shallowRef<{key:string;source:Tracks;list:Slider[]}>();
function adjust(c:Slider,v:number){
  const id=c.path+"_"+c.axis;
  const first=sliderBase.value?.key!==id;
  if(first)sliderBase.value={key:id,source:changes.value,list:sliders.value};
  const source=sliderBase.value!.source;
  let target:Value=v;
  if(c.axis!==undefined){
    const old=vec(c.path,source);
    if(c.path.endsWith(".scale"))target=old.map(x=>x*v/old[0]);
    else {target=[...old];target[c.axis]=v}
  }
  focusPin.value=null;
  patch({[c.path]:target},source,first);
}
function releaseSlider(){sliderBase.value=undefined}

type Gesture={id:number;x:number;y:number;source:Tracks;depth:number;width:number;height:number;past:Tracks[];future:Tracks[]};
let gesture:Gesture|undefined;
function begin(e:PointerEvent){
  if(!screen.value||e.button!==0||compare.value||saving.value||gesture||!result.value)return;
  const {left,top,width,height}=screen.value.getBoundingClientRect();
  const x=(e.clientX-left)/width,y=(e.clientY-top)/height;
  const ix=Math.max(0,Math.min(result.value.width-1,Math.floor(x*result.value.width)));
  const iy=Math.max(0,Math.min(result.value.height-1,Math.floor(y*result.value.height)));
  const z=stale.value?0:decoded?.[iy*result.value.width+ix]||0;
  if(tool.value==="focus"){
    if(stale.value){tip.value="Wait for the new frame before choosing focus.";return}
    if(!decoded){tip.value="Use the distance control. No depth map is available.";return}
    if(!Number.isFinite(z)||z<.05||z>1e5){tip.value="Choose a solid surface in the frame.";return}
    focusPin.value={x,y};
    patch({"camera.focus":z,...(scalar("camera.fstop")?{}:{"camera.fstop":2.8})});
    return;
  }
  screen.value.setPointerCapture(e.pointerId);
  gesture={id:e.pointerId,x:e.clientX,y:e.clientY,width,height,source:changes.value,depth:z>.05&&z<1e5?z:distance(changes.value),past:past.value,future:future.value};
}
function move(e:PointerEvent){
  if(!gesture||gesture.id!==e.pointerId)return;
  const {source,x,y,depth,width,height}=gesture;
  const dx=(e.clientX-x)/width,dy=(e.clientY-y)/height;
  if(!dragging.value&&Math.abs(dx)+Math.abs(dy)<.002)return;
  const values=tool.value==="light"?{
    "sun.az":scalar("sun.az",source)+dx*360,
    "sun.el":Math.max(-10,Math.min(90,scalar("sun.el",source)-dy*120)),
    "sun.power":scalar("sun.power",source)||3,
  }:tool.value==="subject"?offset(source,dx,dy,depth,true):offset(source,-dx,-dy,depth);
  const first=!dragging.value;
  dragging.value=true;
  patch(values,source,first);
}
function end(e:PointerEvent){
  if(!gesture||gesture.id!==e.pointerId)return;
  gesture=undefined;
  if(dragging.value){dragging.value=false;schedule(0)}
}
function cancel(e:PointerEvent){
  if(!gesture||gesture.id!==e.pointerId)return;
  changes.value=gesture.source;
  past.value=gesture.past;
  future.value=gesture.future;
  end(e);
}
</script>

<style scoped>
.darkroom{
  color-scheme:dark; background:#11151b; color:#f6f7fb; font:13px/1.45 var(--font-sans); border:1px solid #363e48;
  --rule:#2b313b; --muted:#a9b3c1; --glow:#a7ccff; --key:#88baff;
  border-radius:20px; padding:0; max-width:calc(100vw - 32px); max-height:calc(100dvh - 32px); margin:auto;
  box-shadow:0 30px 100px #000b;overflow:hidden;
}
.darkroom::backdrop{background:#060911cc;backdrop-filter:blur(16px)}
.darkroom *{box-sizing:border-box}
.darkroom :where(button,input,select){font:inherit;line-height:1.25;color:inherit;margin:0;min-width:0;}
.darkroom :where(button,select,input[type=search]){
  display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;min-width:36px;
  padding:0 10px;border:1px solid transparent;border-radius:9px;background:none;
}
.darkroom :where(button,select){cursor:pointer;white-space:nowrap;font-weight:560;}
.darkroom :where(button,input,select):focus-visible{outline:2px solid var(--key);outline-offset:2px;}
.darkroom button:not(:disabled):hover{background:#ffffff14}
.darkroom button[aria-pressed=true]{color:var(--glow);background:#223552}
.darkroom button:disabled{cursor:default;opacity:.4}
.darkroom :is(.primary,.apply){padding-inline:16px}
.darkroom .apply{border-color:#3c485a}
.darkroom .primary{background:#b5d4ff;color:#071832}
.darkroom .primary:not(:disabled):hover{background:#d9eaff}
.darkroom header{display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--rule);padding:12px 18px;}
.darkroom small{font:600 10px/1.6 var(--font-mono);letter-spacing:1.1px;color:var(--glow)}
.darkroom p{margin:0;color:var(--muted)}
.picker{width:min(540px,90vw);height:min(650px,85dvh);display:flex;flex-direction:column;gap:15px;padding:22px;}
.picker header{justify-content:space-between;border:0;padding:0;}
.picker h2{font:620 24px/1.2 var(--font-sans);margin:4px 0 0;letter-spacing:-.8px}
.picker input[type=search],.darkroom select{background:#0d1015;border-color:#35404d;min-height:42px;}
.choose{overflow:auto;min-height:0;display:flex;flex-direction:column;gap:6px}
.darkroom .choose button{min-height:64px;width:100%;padding:4px 10px;text-align:left;gap:15px;background:#191f28}
.choose button span{flex:1;min-width:0}
.choose button img{width:52px;height:50px;border-radius:7px;object-fit:cover}
.choose :is(em,strong),.title :is(small,b){display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.choose em{font-size:11px;font-style:normal;color:var(--muted);margin-top:4px}
.room{width:min(1450px,calc(100vw - 34px));height:min(940px,calc(100dvh - 34px));display:grid;grid-template-rows:auto minmax(0,1fr);grid-template-columns:minmax(0,1fr)}
.title{flex:1;min-width:0}
.title b{font-size:16px;font-weight:560;letter-spacing:-.4px;}
.workspace{display:grid;grid-template-columns:minmax(0,1fr) 314px;min-height:0;}
.monitor{background:#090c11;min-width:0;min-height:0;display:grid;grid-template-rows:auto 1fr auto auto;padding:8px 20px 14px;gap:10px}
.topstrip,.hint,.scrub,.who{display:flex;align-items:center;gap:6px}
.topstrip,.hint,.modehint,.detail{color:var(--muted);font-size:12px}
.hint{min-height:20px;justify-content:space-between;gap:9px}
.topstrip>span{display:flex;align-items:center;gap:8px;margin-right:auto}
.topstrip i{width:7px;height:7px;background:#9ae4d1;display:block;border-radius:50%}
.topstrip .busy i{background:#e9b77d;box-shadow:0 0 10px #e9b77d}
.detail{white-space:nowrap}
.matte{min-width:0;min-height:0;container-type:size;display:grid;place-items:center}
.screen{width:min(100cqw, calc(100cqh * var(--aspect)));position:relative;aspect-ratio:var(--aspect);cursor:grab;touch-action:none;overflow:hidden;user-select:none;border-radius:5px;background:#141923;box-shadow:0 5px 35px #0004;}
.screen.pick{cursor:crosshair}.screen.grabbing{cursor:grabbing}
.screen>*{position:absolute;pointer-events:none}
.screen img,.loading{width:100%;height:100%;inset:0}
.loading{display:flex;gap:12px;flex-direction:column;align-items:center;justify-content:center;color:var(--muted)}
.fast{clip-path:inset(0 calc(100% - var(--wipe)) 0 0)}
.split{inset:0 auto 0 var(--wipe);width:2px;background:#fff;box-shadow:0 0 6px #16191870}
.split::after{position:absolute;top:50%;left:50%;translate:-50% -50%;background:#fff;border-radius:50%;height:28px;width:28px;display:grid;place-items:center;content:'↔';font-size:17px;color:#1c2742}
.lt,.rt{top:12px;font-size:11px;font-weight:550;border-radius:5px;background:#10151bca;color:#fff;padding:6px 10px}
.lt{left:12px}.rt{right:12px}
.screen .wipe{inset:0;pointer-events:auto;opacity:0;cursor:ew-resize;width:100%;height:100%;touch-action:none;}
.screen.grid::after{content:'';position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,transparent calc(100% - 1px),#fff6 0) 0 0 / 33.333% 100%,linear-gradient(0deg,#fff6 1px,transparent 1px) 0 0 / 100% 33.333%}
.pin{width:35px;height:35px;border:2px solid #a6ffcf;border-radius:50%;translate:-50% -50%;box-shadow:0 0 2px #0008,inset 0 0 2px #0008;}
.scrub{border-top:1px solid var(--rule);padding-top:10px;gap:10px}
.scrub output,.control b,.detail{font:12px/1.2 var(--font-mono);font-variant-numeric:tabular-nums}
.scrub output{white-space:nowrap}
.track{flex:1;min-width:0;position:relative;background:repeating-linear-gradient(90deg,#576377 0 1px,transparent 1px 9px) center 9% / 100% 4px no-repeat}
.track i{position:absolute;top:1px;width:6px;height:6px;transform:translateX(-3px) rotate(45deg);background:var(--glow);pointer-events:none}
.darkroom input[type=range]{cursor:pointer;padding:0;width:100%;min-height:24px;accent-color:var(--key);display:block;background:none;}
.track input[type=range]{height:37px}
.darkroom aside{display:grid;grid-template-rows:auto 1fr;min-width:0;min-height:0;border-left:1px solid var(--rule);background:#141922}
.darkroom nav{display:flex;align-items:stretch;padding:12px 10px;gap:3px;border-bottom:1px solid var(--rule)}
.darkroom nav button{flex-direction:column;flex:1;min-height:54px;font-size:12px;color:var(--muted);padding:3px 5px;gap:5px}
.controls>*{flex-shrink:0}
.controls{min-height:0;min-width:0;overflow:auto;overscroll-behavior:contain;padding:20px;display:flex;flex-direction:column;gap:17px}
.pair,.focuschoice{display:flex;gap:5px}
.pair button{flex:1}
.mode{background:#0d1118;border-radius:11px;padding:3px;}
.lock{color:var(--glow);font-size:12px;overflow-wrap:anywhere}.lock button{background:#1c2f4b}
.focuschoice button{border:1px solid #364257;padding:0 7px;flex:1}
.focuschoice button:first-child{flex:1.55}
.who select{max-width:72%;overflow:hidden;text-overflow:ellipsis}
.who{justify-content:space-between}
.control{display:grid;gap:4px;font-size:13px;font-weight:500;}
.control span{display:flex;justify-content:space-between;align-items:center;gap:8px}
.control b{color:var(--glow)}
.notes{padding-top:17px;border-top:1px solid #333c4b;display:grid;gap:10px}
.notes h3{font-size:13px;display:flex;align-items:center;gap:6px;margin:0}
.notes button{white-space:normal;background:#23314b;color:var(--glow);text-align:left;justify-content:flex-start}
.darkroom .warn{color:#ffdebc;background:#3b271a;padding:12px;border-radius:8px;overflow-wrap:anywhere}
.warn .pair{margin-top:10px}.warn button{background:#573922}
@media(max-width:900px){
  .workspace{grid-template-columns:minmax(0,1fr) 280px}
  .detail{display:none}.monitor{padding:8px 12px}.controls{padding:14px}
}
@media(max-width:760px){
  .darkroom{max-width:100vw;max-height:100dvh;border:0;border-radius:0;}
  .room{width:100vw;height:100dvh;padding-top:env(safe-area-inset-top);}
  .room header{padding:8px;gap:2px;min-width:0}
  .room header button{padding:0 7px;font-size:12px;min-height:39px}
  .room header .primary{margin-left:4px;padding-inline:11px}
  .room header .primary svg{display:none!important;}
  .title b{font-size:13px}
  .title small{font-size:9px}
  .title small span{display:none}
  .room header :is(.back,[aria-label="Undo"],[aria-label="Redo"]){padding:0 3px;min-width:34px}
  .monitor{gap:6px;padding:2px 12px 4px}
  .topstrip button{font-size:11px;padding:0 6px;gap:4px}
  .topstrip{gap:2px;font-size:11px}
  .hint{font-size:11px}
  .scrub{padding-top:4px;gap:5px}
  .scrub output{font-size:11px}
  .workspace{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(242px,min(calc(54vw + 160px),55dvh)) 1fr;}
  .darkroom aside{border-left:0;border-top:1px solid var(--rule)}
  .darkroom nav{padding:5px 8px}
  .darkroom nav button{flex-direction:row;min-height:41px;gap:4px;padding:2px 2px;}
  .controls{gap:13px;padding:12px 16px max(16px,env(safe-area-inset-bottom))}
  .darkroom input[type=range]{min-height:30px;}
  .control{gap:2px}
}
@media(max-width:760px) and (max-height:510px){
  .workspace{grid-template-columns:minmax(0,1fr) minmax(230px,36vw);grid-template-rows:1fr}
  .darkroom nav button{flex-direction:column;font-size:11px}
  .topstrip button span,.hint{display:none}
  .scrub{grid-row:4}
}
</style>
