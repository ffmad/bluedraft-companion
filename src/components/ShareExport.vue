<script setup lang="ts">
import {computed, nextTick, onMounted, onBeforeUnmount, reactive, ref, watch} from "vue";
import type {ProjectManifest, GlbEntry} from "../types";
import type {Shot,Booth} from "../utils/studioCapture";
import {saveFile} from "@bluedraft/project-runtime/blueprint.ts";
import Icon from "./StudioIcon.vue";
import ProjectDownload from "./ProjectDownload.vue";
import LightPad from "./LightPad.vue";
import LocalPackages from "./LocalPackages.vue";
import {tr} from "../i18n";

const props=defineProps<{project:ProjectManifest; model?:GlbEntry; title:string; access:string; files:boolean}>();
const emit=defineEmits<{close:[];publish:[]}>();
const dialog=ref<HTMLDialogElement>(), frame=ref<HTMLCanvasElement>();
const tabs=["Image","Turntable","Files"] as const;
const tab=ref<typeof tabs[number]>(props.files || !props.model?"Files":"Image");
const ratios={"1:1":1,"4:5":.8,"16:9":16/9};
const ratio=ref<keyof typeof ratios>("1:1");
const size=ref(1);
const backgrounds=["Paper","Slate","Clear"] as const;
const pose=():Shot=>({pan:32,tilt:26,zoom:1,lamp:{angle:0,power:1,elevation:49},background:"Paper"});
const shot=reactive<Shot>(pose());
const busy=ref(""), progress=ref(0), ready=ref(false), problem=ref(""), message=ref(""), gpuError=ref("");
const packaging=ref(false), spinning=ref(false);
const saving=computed(()=>!!busy.value||packaging.value);
const close=()=>{if(!saving.value)emit("close")};
const life=new AbortController();
let task:AbortController|undefined, booth:Booth|undefined, bytes:Promise<ArrayBuffer>|undefined;
const presets=[["Studio",32,26],["Front",0,0],["Side",90,0],["Top",0,90]] as const;
const cacheKey="bd:studio-views:"+props.project.id;
type View={pan:number;tilt:number;zoom:number};
function loadViews():View[]{
  try{
    const v:unknown=JSON.parse(localStorage.getItem(cacheKey)||"[]");
    if(Array.isArray(v))return v.filter(o=>o&&[o.pan,o.tilt,o.zoom].every(Number.isFinite) &&
      o.tilt>=0&&o.tilt<=90&&o.zoom>=.6&&o.zoom<=2.5).slice(0,6)
        .map(({pan,tilt,zoom})=>({pan,tilt,zoom}));
  } catch { /* Storage is optional. */ }
  return [];
}
const views=ref<View[]>(loadViews());
function storeViews(remove?:number){
  if(remove!==undefined)views.value.splice(remove,1);
  else {
    const {pan,tilt,zoom}=shot;
    views.value=[{pan,tilt,zoom},...views.value.filter(v=>v.pan!==pan||v.tilt!==tilt||v.zoom!==zoom)].slice(0,6);
  }
  try{localStorage.setItem(cacheKey,JSON.stringify(views.value))}catch{message.value="Saved only while this panel is open."}
}
const video=computed(()=>tab.value==="Turntable");
function dims(px:number){
  const a=ratios[ratio.value];
  const even=(x:number)=>Math.round(x/2)*2;
  return a>=1?[px,even(px/a)]:[even(px*a),px];
}
const dimensions=computed(()=>dims(video.value?1280:size.value*1024));
const name=props.project.id.replace(/[^a-z0-9._~-]/gi,"_");
async function readFile(){
  const src=props.model;
  if(!src)throw Error("No saved 3D model.");
  if(bytes)return bytes;
  const url=new URL(src.url,location.origin);
  if(url.origin!==location.origin || !url.pathname.startsWith("/api/file/"))throw Error("Select a local build first.");
  url.searchParams.set("t",String(src.mtimeMs||0));
  bytes=fetch(url,{redirect:"error",signal:life.signal}).then(async res=>{
    if(!res.ok)throw Error("Could not load this model. Reopen the version and try again.");
    const b=await res.arrayBuffer();
    if(b.byteLength<12||new DataView(b).getUint32(0,true)!==0x46546c67)throw Error("Invalid GLB file.");
    return b;
  }).catch(e=>{bytes=undefined;throw e});
  return bytes;
}
let raf=0, start=0;
function redraw(){
  if(!booth||raf||saving.value||tab.value==="Files")return;
  raf=requestAnimationFrame(t=>{
    raf=0;
    if(!booth||saving.value||tab.value==="Files")return;
    const [w,h]=dims(1000);
    try{
      const turn=video.value?(spinning.value?(t-start)*Math.PI/3000:0):undefined;
      booth.draw(shot,w,h,turn);
      ready.value=true;
      if(video.value&&spinning.value)redraw();
    } catch(e){gpuError.value=String(e);ready.value=false}
  })
}
let loading=false;
async function prepare(){
  if(!frame.value||!props.model||tab.value==="Files"||booth||loading)return;
  loading=true;
  try{
    const [studio,b]=await Promise.all([import("../utils/studioCapture"),readFile()]);
    life.signal.throwIfAborted();
    booth=await studio.createBooth(frame.value,b,life.signal);
    if(life.signal.aborted){booth.dispose();booth=undefined;return}
    redraw();
  }catch(e){if(!life.signal.aborted)gpuError.value=e instanceof Error?e.message:String(e)}
  finally{loading=false}
}
function turn(){
  start=performance.now();
  spinning.value=!spinning.value;
  redraw();
}
watch([shot,ratio,size],()=>{message.value=problem.value="";redraw()},{deep:true});
watch(tab,t=>{
  problem.value=message.value="";spinning.value=false;
  if(t==="Turntable"&&shot.background==="Clear")shot.background="Paper";
  void nextTick(()=>{void prepare();redraw()});
});
function adjust(dx:number,dy:number){
  shot.pan=(shot.pan+dx+360)%360;
  shot.tilt=Math.min(90,Math.max(0,shot.tilt+dy));
}
let drag:{x:number;y:number;id:number}|undefined;
function down(e:PointerEvent){
  if(saving.value||!ready.value||e.button||drag)return;
  frame.value?.setPointerCapture(e.pointerId);
  drag={x:e.clientX,y:e.clientY,id:e.pointerId};
}
function move(e:PointerEvent){
  if(!drag||e.pointerId!==drag.id||saving.value)return;
  adjust((e.clientX-drag.x)*.47,(e.clientY-drag.y)*.37);
  drag.x=e.clientX;drag.y=e.clientY;
}
async function download(kind:"png"|"mp4"|"glb"|"usdz"){
  if(saving.value)return;
  const abort=task=new AbortController();
  const {signal}=abort;
  busy.value=kind;progress.value=0;spinning.value=false;message.value=problem.value="";
  try {
    let result:Blob;
    if(kind==="glb")result=new Blob([await readFile()],{type:"model/gltf-binary"});
    else if(kind==="usdz"){
      const {convertAR}=await import("../utils/studioCapture");
      result=await convertAR(await readFile(),signal);
    } else {
      const target=frame.value, scene=booth;
      if(!target||!scene||!ready.value)throw Error("The preview is still loading.");
      const [w,h]=dimensions.value;
      if(kind==="mp4"){
        const {encodeFilm}=await import("../creation/encode");
        signal.throwIfAborted();
        scene.draw(shot,w,h,0);
        result=await encodeFilm({frame:target,audio:null,signal,edit:{duration:6,keys:[0]},
          render:t=>scene.draw(shot,w,h,t*Math.PI/3),progress:p=>progress.value=p});
      }else{
        scene.draw(shot,w,h);
        result=await new Promise<Blob>((resolve,reject)=>target.toBlob(blob=>blob?resolve(blob):reject(Error("Try a smaller size.")),"image/png"));
      }
    }
    signal.throwIfAborted();
    saveFile(result,name+"."+kind);
    message.value=kind.toUpperCase()+" ready · "+(result.size/1048576).toFixed(1)+" MB";
  } catch(e){if(!signal.aborted)problem.value=e instanceof Error?e.message:String(e)}
  finally{busy.value="";task=undefined;redraw()}
}
onMounted(()=>{dialog.value?.showModal();void prepare()});
onBeforeUnmount(()=>{life.abort();task?.abort();cancelAnimationFrame(raf);booth?.dispose();booth=undefined;bytes=undefined;dialog.value?.close()});
</script>

<template>
  <dialog ref="dialog" class="share-desk" :class="{files:tab==='Files'}" :aria-label="tr('Share & export')" @keydown.stop @click.self="close" @cancel.prevent="close">
    <div class="desk">
      <header>
        <div><strong>{{tr('Share & export')}}</strong><span>{{title}}</span></div>
        <button class="exit" :disabled="saving" :aria-label="tr('Close')" @click="close"><Icon name="x"/></button>
      </header>
      <nav :aria-label="tr('Export format')">
        <button v-for="(item,i) in tabs" :aria-pressed="tab===item" :disabled="saving||(!model&&i<2)" @click="tab=item">
          <Icon :name="['camera','orbit','cube'][i]" :size="16"/>{{tr(item)}}
        </button>
        <button class="cloud" :disabled="saving" @click="emit('publish')" :title="access"><Icon name="share" :size="16"/>{{tr('Share')}}<span> · {{access}}</span></button>
      </nav>
      <div class="layout">
        <div v-show="tab!=='Files'" class="preview">
          <div class="frame" :class="{clear:shot.background==='Clear'}" :style="{'--ar':ratios[ratio]}">
            <canvas ref="frame" :aria-label="tr('Drag or use arrow keys to turn the model')" tabindex="0"
              @pointerdown="down" @pointermove="move" @lostpointercapture="drag=undefined"
              @keydown.left.prevent="!saving&&adjust(-10,0)" @keydown.right.prevent="!saving&&adjust(10,0)"
              @keydown.up.prevent="!saving&&adjust(0,5)" @keydown.down.prevent="!saving&&adjust(0,-5)"/>
            <span v-if="!ready" role="status">{{tr(gpuError||'Lighting the studio…')}}</span>
          </div>
          <div class="caption"><span v-if="problem&&tab==='Image'" class="problem" role="alert">{{problem}}</span><button v-else-if="video" :disabled="saving||!ready" @click="turn"><Icon :name="spinning?'pause':'play'" :size="14"/>{{tr(spinning?'Stop':'Preview')}}</button>
            <span v-else-if="message&&tab!=='Image'" role="status">{{message}}</span>
            <span v-else>{{tr('Drag to turn')}}</span>
            <span>{{dimensions.join(' × ')}}{{video?' · 6s':''}}</span></div>
        </div>
        <aside v-if="tab!=='Files'">
          <fieldset :disabled="saving">
            <legend>{{tr('Frame')}}</legend>
            <div class="strip format"><button v-for="(a,k) in ratios" :aria-pressed="ratio===k" @click="ratio=k"><i :style="{width:Math.min(16,13*a)+'px',height:Math.min(16,13/a)+'px'}"/>{{k}}</button></div>
            <div class="strip"><button v-for="[label,pan,tilt] in presets" :aria-pressed="shot.pan===pan&&shot.tilt===tilt" @click="Object.assign(shot,{pan,tilt,zoom:1})">{{tr(label)}}</button></div>
            <label class="zoom">{{tr('Zoom')}}<input type="range" min=".6" max="2.5" step=".02" v-model.number="shot.zoom"/><output>{{Math.round(shot.zoom*100)}}%</output></label>
            <div class="bookmarks"><button @click="storeViews()"><Icon name="star" :size="14"/>{{tr('Save view')}}</button>
              <div v-for="(v,i) in views"><button @click="Object.assign(shot,v)">{{tr('View')}} {{i+1}}</button><button :aria-label="tr('Remove view')+' '+(i+1)" @click="storeViews(i)"><Icon name="x" :size="13"/></button></div>
            </div>
          </fieldset>
          <fieldset :disabled="saving" :inert="saving">
            <legend>{{tr('Lighting')}}</legend>
            <LightPad compact :value="shot.lamp" @adjust="Object.assign(shot.lamp,$event)"/>
            <div class="strip color"><button v-for="bg in backgrounds" v-show="!video||bg!=='Clear'" :aria-pressed="shot.background===bg" @click="shot.background=bg"><i :class="bg.toLowerCase()"/>{{tr(bg==='Clear'?'Transparent':bg)}}</button></div>
          </fieldset>
        </aside>
        <div v-else class="file-grid">
          <section v-if="model" :inert="packaging">
            <div class="sketch solid" aria-hidden="true"><Icon name="cube" :size="38" :stroke-width="1.4"/></div>
            <b>{{tr('3D model')}}</b><p>{{tr('Save the original GLB, or choose USDZ for a still model in Apple AR. Studio lighting is for images and movies only.')}}</p>
            <div><button :disabled="saving" @click="download('glb')"><Icon name="download" :size="16"/>GLB</button>
            <button :disabled="saving" @click="download('usdz')"><Icon name="download" :size="16"/>USDZ · AR</button></div>
          </section>
          <ProjectDownload v-if="project.tomlFile" :project="project" @busy="packaging=$event" :inert="saving">
            <div class="sketch drawing" aria-hidden="true"><Icon name="blueprint" :size="38" :stroke-width="1.4"/></div>
          </ProjectDownload>
          <section v-if="project.tomlFile&&model" :inert="saving">
            <div class="sketch layers" aria-hidden="true"><Icon name="layers" :size="38" :stroke-width="1.4"/></div>
            <LocalPackages :id="project.id" @busy="packaging=$event"/></section>
          <section v-if="!model&&!project.tomlFile"><p>{{tr('Build a model to download it here.')}}</p></section>
        </div>
      </div>
      <footer>
        <span v-if="problem&&tab!=='Image'" class="problem" role="alert">{{problem}}</span>
        <span v-else-if="busy" role="status">{{busy==='mp4'?tr('Rendering')+' '+Math.round(progress*100)+'%':tr('Preparing')+' '+busy.toUpperCase()+'…'}}</span>
        <span v-else-if="message&&tab!=='Image'" role="status">{{message}}</span>
        <div class="strip sizes" v-else-if="tab==='Image'"><button v-for="n in [1,2,4]" :aria-pressed="size===n" @click="size=n">{{n}}K</button></div>
        <span v-else>{{tr(video?'A silent 360° orbit':'Downloads stay on this device.')}}</span>
        <button v-if="busy==='mp4'" @click="task?.abort()">{{tr('Cancel')}}</button>
        <button v-else-if="tab!=='Files'" class="primary" :disabled="saving||!ready" @click="download(video?'mp4':'png')"><Icon name="download"/>{{video?'MP4':'PNG'}}</button>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.share-desk{position:fixed;inset:0;margin:auto;border:none;background:none;color:var(--text-main);width:min(1110px,calc(100% - 40px));height:min(788px,calc(100dvh - 42px));max-height:none;max-width:none;padding:0;overflow:visible;color-scheme:inherit}
.share-desk::backdrop{background:rgba(5,13,31,.52);backdrop-filter:blur(10px)}
.desk{background:var(--bg-panel);border:1px solid var(--border);border-radius:26px;display:flex;flex-direction:column;overflow:hidden;height:100%;box-shadow:0 26px 96px #030a213d;font-size:14px}
@media(prefers-reduced-motion:no-preference){.desk{animation:arrive .24s ease-out}@keyframes arrive{from{transform:translateY(15px) scale(.982);opacity:.1}}}
header,nav,footer,.caption{display:flex;align-items:center;justify-content:space-between;flex:none}
header{padding:14px 20px 6px;gap:10px}
header div{display:flex;gap:14px;align-items:baseline;min-width:0}
header strong{font-size:23px;line-height:1.16;flex:none;letter-spacing:-.04em}
header span,.caption,.zoom output{font-size:13px;color:var(--text-muted);font-variant-numeric:tabular-nums}
header span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
button{background:transparent;color:inherit;cursor:pointer;border:0;display:inline-flex;justify-content:center;align-items:center;gap:6px;font:inherit;font-weight:570;min-height:42px;border-radius:12px;padding:0 12px;white-space:nowrap}
button:disabled{opacity:.45;cursor:default}
button:not(:disabled):hover,.exit{background:var(--bg-hover)}
button:focus-visible,canvas:focus-visible{outline:2px solid #5679ff;outline-offset:-3px}
nav{padding:4px 20px 15px;gap:4px;justify-content:flex-start}
nav .cloud{margin-left:auto;color:var(--cyan);border:1px solid var(--border)}
nav .cloud span{font-weight:450;font-size:13px;color:var(--text-muted)}
nav button[aria-pressed=true]{background:color-mix(in srgb,#5679ff 16%,transparent);color:light-dark(#2141b6,#a3c5ff)}
.layout{flex:1;display:grid;grid-template-columns:minmax(0,1fr) 337px;min-height:0;border-block:1px solid var(--border-subtle);overflow:hidden}
.preview{container-type:size;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:16px;min-height:0;background:var(--bg-root);border-right:1px solid var(--border-subtle)}
.frame{position:relative;flex:none;width:min(100%,calc((100cqh - 48px)*var(--ar)));height:auto;aspect-ratio:var(--ar);border-radius:13px;overflow:hidden;display:grid;place-items:center;background:#c9cdd7}
.frame.clear,.color i.clear{background:repeating-conic-gradient(#d7dce4 0 25%,#f4f5f9 0 50%) center/20px 20px}
.frame canvas{width:100%;height:100%;position:absolute;inset:0;touch-action:none;cursor:grab;object-fit:contain}
.frame canvas:active{cursor:grabbing}
.frame span{position:absolute;inset:0;display:grid;place-items:center;overflow:auto;padding:16px;font-size:15px;line-height:1.5;color:#15264e}
.caption{padding:6px 4px 0;width:100%;height:44px;gap:10px}
.caption>span:last-child{white-space:nowrap}.caption button{color:var(--text-main);min-height:38px;background:var(--bg-panel)}
aside,.file-grid{overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;min-height:0;padding:21px;min-width:0}
fieldset{padding:0;margin:0;min-width:0;border:none;display:grid;gap:10px}
legend{padding:0;font-weight:650;letter-spacing:-.025em;font-size:17px;margin-bottom:12px}
fieldset+fieldset{margin-top:18px}
.strip{display:flex;align-items:center;padding:3px;background:var(--bg-root);border-radius:14px}
.strip button{font-size:13px;flex:1;padding:4px;min-height:38px}
.strip button[aria-pressed=true]{background:var(--bg-panel);box-shadow:0 1px 4px #1825421c,0 0 0 1px var(--border)}
.format i{border:1.5px solid currentColor;border-radius:3px}
.color i{width:14px;height:14px;border-radius:50%;box-shadow:inset 0 0 0 1px #6c758837}
.color i.paper{background:#f3f1ed}.color i.slate{background:#293144}
.color i.clear{background-size:7px 7px}
.strip.color button:last-child{flex:1.6}
.zoom,.bookmarks,.bookmarks div{display:flex;gap:6px;align-items:center;font-size:13px}
.zoom input{accent-color:#4164ec;width:0;flex:1;height:32px}
.zoom output{min-width:38px;text-align:right}
.bookmarks{flex-wrap:wrap}
.bookmarks div{gap:0;border:1px solid var(--border);border-radius:12px}
.bookmarks button{font-size:13px;min-height:37px;padding:0 8px}
.bookmarks>button{color:var(--cyan);border:1px solid var(--border)}
.files .layout{display:block}
.file-grid{height:100%;background:var(--bg-root);display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(min(295px,100%),1fr));align-items:start;align-content:start}
.file-grid section{padding:18px;display:flex;flex-direction:column;gap:10px;border-radius:18px;background:var(--bg-panel);border:1px solid var(--border-subtle);line-height:1.5;min-width:0}
.file-grid :deep(b),.file-grid :deep(strong){font-size:17px;letter-spacing:-.02em}
.file-grid section :deep(p),.file-grid section :deep(.shared-scope){margin:0;color:var(--text-muted);font-size:13px}
.file-grid section :deep(.sketch){--tint:#2059ca;display:flex;height:104px;align-items:center;justify-content:center;isolation:isolate;overflow:hidden;position:relative;border-radius:12px;margin-bottom:4px;background:linear-gradient(115deg,var(--tint),color-mix(in srgb,var(--tint) 52%,#8ad8ff));color:white}
.file-grid section :deep(.drawing){--tint:#5336bc}
.file-grid section :deep(.layers){--tint:#016c76}
.file-grid section :deep(.sketch::before){content:"";pointer-events:none;width:180%;height:300%;position:absolute;left:-40%;top:-100%;transform:rotate(28deg) skew(-30deg);background-image:linear-gradient(90deg,#ccedff26 1px,transparent 1px),linear-gradient(#ccedff26 1px,transparent 1px);background-size:21px 21px;mask-image:radial-gradient(#000 20%,transparent 75%);z-index:-1}
.file-grid section :deep(.sketch svg){padding:11px;box-sizing:content-box;filter:drop-shadow(0 5px 8px #00103140);border-radius:50%;background:#b6e0ff26;outline:1px solid #e4fdff78;box-shadow:0 0 0 10px #ffffff08,0 0 0 11px #cdedff2b,0 0 0 21px #cddfff0a,0 0 0 22px #cdedff1a}
.file-grid section :deep(button:not(.btn)){background:color-mix(in srgb,var(--cyan) 9%,var(--bg-panel));font-size:13px;min-height:44px}
.file-grid section :deep(button:not(.btn):hover){background:color-mix(in srgb,var(--cyan) 17%,var(--bg-panel))}
@media(max-width:800px){
 .file-grid section{position:relative;gap:9px;padding:16px}
 .file-grid section :deep(.sketch){height:36px;width:36px;position:absolute;top:12px;left:14px;border-radius:10px}
 .file-grid section :deep(.sketch svg){width:22px;height:22px;padding:0;box-shadow:none;background:none;outline:0}
 .file-grid section :deep(b),.file-grid section :deep(strong){padding:2px 0 6px 45px}
}
.file-grid section>div{display:flex;gap:8px;flex-wrap:wrap}
.file-grid section>div button{border:1px solid var(--border)}
footer{gap:8px;padding:12px 20px;min-height:71px}
footer>span{font-size:13px;color:var(--text-muted);overflow:auto;max-height:70px;line-height:1.35;overflow-wrap:anywhere}
.problem{max-height:42px;overflow:auto;color:var(--orange)}
footer .sizes button{min-width:52px}
footer button.primary{min-width:135px;justify-content:center;min-height:46px;border-radius:14px;background:linear-gradient(125deg,#265fee,#5049db);color:white;box-shadow:0 4px 16px #2042b61c}
footer button.primary:hover{background:#274ce0}
@media(max-width:800px) and (orientation:portrait){
 .share-desk{width:100%;height:100dvh}.desk{border:0;border-radius:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}
 header{padding:6px 12px 2px}header div{display:grid;gap:1px}header strong{font-size:20px}
 nav{padding:5px 10px 9px;gap:2px}nav button{padding:0 8px;font-size:13px;min-height:44px}nav .cloud span{display:none}
 .layout{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) minmax(0,1.02fr)}
 .preview{padding:10px 12px 0;border-right:0;border-bottom:1px solid var(--border)}
 aside,.file-grid{padding:14px 16px}
 .strip button,.bookmarks button{min-height:43px}
 footer{padding:9px 12px;min-height:63px}footer .sizes button{min-width:43px}
}
@media(max-width:370px){nav :deep(svg){display:none}}
@media(max-height:540px) and (orientation:landscape){
 .share-desk{width:100%;height:100dvh}.desk{border-radius:0}header{position:absolute;right:8px;top:4px;padding:0}
 header>div,nav .cloud span{display:none}nav{padding:4px 60px 4px 10px}.layout{grid-template-columns:minmax(0,1fr) 300px}
 .preview{padding:8px}aside{padding:12px}footer{padding:6px 16px;min-height:54px}
}
</style>
