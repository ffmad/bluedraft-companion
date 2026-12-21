<script setup lang="ts">
import {computed,ref,onBeforeUnmount,watch,nextTick} from "vue";
import {tr} from "../i18n";
import Icon from "./StudioIcon.vue";
import FramePins from "./FramePins.vue";
import ReferenceRibbon from "./ReferenceRibbon.vue";
import {chooseMoment,type ReferenceFrame} from "../utils/generationMedia";
const props=defineProps<{frames:ReferenceFrame[];subjects:string[];reading:boolean;busy:boolean;progress:number;origin?:{x:number;y:number}}>();
const emit=defineEmits<{move:[from:number,to:number];remove:[i:number];save:[i:number,f:ReferenceFrame,note:string,main:boolean];add:[];pending:[state:boolean]}>();
const viewer=ref<HTMLDialogElement>();
const video=ref<HTMLVideoElement>();
const index=ref(-1);
const current=computed(()=>props.frames[index.value]);
const note=ref(""),main=ref(false),message=ref(""),preview=ref(""),time=ref(0),decoding=ref(false);
const zoom=ref(false),aim=ref("50% 50%");
const marks=computed(()=>props.frames.flatMap((f,i)=>i!==index.value&&f.video&&f.video.file===current.value?.video?.file?[f.video.time]:[]));
const tray=ref<HTMLElement>();
const dragging=ref(-1),destination=ref(-1),deltaX=ref(0),deltaY=ref(0),status=ref("");
let pressOrigin:{x:number;y:number;id:number;slot:number;centers:number[]}|undefined;
let suppress=false;
function reorder(from:number,to:number){
  if(props.busy||from===to||!props.frames[to])return;
  emit("move",from,to);
  status.value=tr("Reference")+" "+(from+1)+" → "+(to+1);
  nextTick(()=>tray.value?.querySelector<HTMLButtonElement>('[data-slot="'+to+'"] .image')?.focus({preventScroll:true}));
}
function pickUp(e:PointerEvent,slot:number){
  suppress=false;
  if(props.busy||pressOrigin||props.frames.length<2||!e.isPrimary||e.button!==0||!tray.value)return;
  const centers=Array.from(tray.value.querySelectorAll("figure"),el=>{
    const b=el.getBoundingClientRect();return b.x+b.width/2;
  });
  pressOrigin={x:e.clientX,y:e.clientY,id:e.pointerId,slot,centers};
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function carry(e:PointerEvent){
  const p=pressOrigin;
  if(!p||e.pointerId!==p.id)return;
  const x=e.clientX-p.x;
  if(dragging.value<0&&Math.abs(x)<7)return;
  dragging.value=p.slot;
  suppress=true;
  const q=p.centers[p.slot]+x;
  deltaX.value=Math.min(p.centers.at(-1)!+10,Math.max(p.centers[0]-10,q))-p.centers[p.slot];
  deltaY.value=Math.max(-6,Math.min(6,e.clientY-p.y));
  destination.value=p.centers.reduce((near,c,i)=>Math.abs(c-q)<Math.abs(p.centers[near]-q)?i:near,p.slot);
}
function putDown(commit:boolean,id?:number){
  if(!pressOrigin||id!==undefined&&id!==pressOrigin.id)return;
  if(commit&&dragging.value>=0)reorder(dragging.value,destination.value);
  pressOrigin=undefined;
  dragging.value=destination.value=-1;
}
function shift(i:number){
  const a=dragging.value,b=destination.value;
  if(a===-1||!pressOrigin)return;
  if(i===a)return "translate3d("+deltaX.value+"px,"+deltaY.value+"px,0) scale(1.04) rotate(-2deg)";
  if((a<i&&i<=b)||(b<=i&&i<a)){
    const c=pressOrigin.centers;
    return "translateX("+(c[i+Math.sign(a-b)]-c[i])+"px)";
  }
}
function inspect(i:number,from:MouseEvent){
  if(suppress&&from.detail){suppress=false;return}
  const origin=(from.currentTarget as HTMLElement).getBoundingClientRect();
  selectReference(i);
  nextTick(()=>{
    const el=viewer.value;
    if(!el||!current.value)return;
    el.showModal();
    animateOpen(el,origin);
  });
}
const roleLabels:Record<string,string>={structure:"Shape",scene:"Scene",finish:"Material",printed_artwork:"Printed detail",pose:"Pose",style:"Style"};
const role=ref(""),view=ref("unknown"),group=ref(""),region=ref<number[]>([]);
function selectReference(i:number){
  const item=props.frames[i];
  role.value=item?.role||"";view.value=item?.view||"unknown";group.value=item?.group||"";
  region.value=item?.region?.slice()||[];
  note.value=props.subjects[i]||"";
  main.value=i===0;
  message.value="";index.value=i;
  zoom.value=false;
  const clip=props.frames[i]?.video;
  decoding.value=!!clip;
  if(clip){
    preview.value=URL.createObjectURL(clip.file);
    time.value=clip.time;
  }
}
function animateOpen(el:HTMLDialogElement,origin:DOMRect){
    if(!el.animate||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
    const box=el.getBoundingClientRect();
    const x=origin.left+origin.width/2-box.left-box.width/2,y=origin.top+origin.height/2-box.top-box.height/2;
    el.animate([{opacity:.35,transform:"translate("+x*.7+"px,"+y*.7+"px) scale(.48)"},{opacity:1,transform:"none"}],
      {duration:335,easing:"cubic-bezier(.2,.8,.22,1)"});
}
function dispose(){
  if(preview.value){
    video.value?.pause();
    video.value?.removeAttribute("src");
    video.value?.load();
    URL.revokeObjectURL(preview.value);
    preview.value="";
  }
  index.value=-1;
}
onBeforeUnmount(dispose);
function press(e:PointerEvent){
  const rect=(e.currentTarget as HTMLElement).getBoundingClientRect();
  aim.value=(e.clientX-rect.left)*100/rect.width+"% "+(e.clientY-rect.top)*100/rect.height+"%";
}
function toggleZoom(e:MouseEvent){
  if(swiped&&e.detail){swiped=false;return}
  swiped=false;
  // A portrait photo leaves wide empty bands on either side. Treat these
  // like the backdrop, reserving taps on the photograph itself for zoom.
  const image=(e.currentTarget as HTMLElement).querySelector("img");
  if(!zoom.value&&e.detail&&image?.naturalWidth&&image.naturalHeight){
    const b=image.getBoundingClientRect();
    const scale=Math.min(b.width/image.naturalWidth,b.height/image.naturalHeight);
    const dx=Math.abs(e.clientX-b.x-b.width/2),dy=Math.abs(e.clientY-b.y-b.height/2);
    if(dx>image.naturalWidth*scale/2||dy>image.naturalHeight*scale/2){save();return}
  }
  zoom.value=!zoom.value;
}
function scrub(){
  if(video.value && Number.isFinite(time.value)){
    if(!video.value.seeking&&video.value.readyState>=2&&Math.abs(video.value.currentTime-time.value)<.00001){decoding.value=false;return}
    decoding.value=true;video.value.currentTime=time.value;
  }
}
let swipe:{x:number;y:number}|undefined;
let swiped=false;
function startSwipe(e:TouchEvent){
  swiped=false;
  const t=e.touches[0];
  swipe=t&&e.touches.length===1&&!zoom.value?{x:t.clientX,y:t.clientY}:undefined;
}
function endSwipe(e:TouchEvent){
  const t=e.changedTouches[0],s=swipe;
  swipe=undefined;
  if(!s||!t||e.touches.length||props.frames.length<2)return;
  const dx=t.clientX-s.x;
  if(Math.abs(dx)<36||Math.abs(dx)<1.4*Math.abs(t.clientY-s.y))return;
  swiped=true;
  if(e.cancelable)e.preventDefault();
  step(dx>0?-1:1);
}
function key(e:KeyboardEvent){
  if(e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement||e.altKey||e.ctrlKey||e.metaKey||props.frames.length<2)return;
  if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
    e.preventDefault();step(e.key==="ArrowLeft"?-1:1);
  }
}
function outside(e:MouseEvent){
  if(e.target!==viewer.value||!viewer.value)return;
  const b=viewer.value.getBoundingClientRect();
  if(e.clientX<b.left||e.clientX>b.right||e.clientY<b.top||e.clientY>b.bottom){
    if(decoding.value)viewer.value.close();else save();
  }
}
function step(direction:number){
  if(props.frames.length<2||decoding.value||props.busy)return;
  const target=props.frames[(index.value+direction+props.frames.length)%props.frames.length];
  if(!commit())return;
  const focusNav=viewer.value?.ownerDocument.activeElement?.classList.contains("browse");
  dispose();
  nextTick(()=>{
    const i=props.frames.indexOf(target);
    if(i<0||!viewer.value?.open){viewer.value?.close();return}
    selectReference(i);
    nextTick(()=>{
      if(focusNav)viewer.value?.querySelector<HTMLButtonElement>(direction>0?".browse.next":".browse:not(.next)")?.focus({preventScroll:true});
      const el=viewer.value?.querySelector(".zoom,video");
      if(el?.animate&&!matchMedia("(prefers-reduced-motion: reduce)").matches)
        el.animate([{opacity:.45,transform:"translateX("+direction*32+"px)"},{opacity:1,transform:"none"}],{duration:235,easing:"ease-out"});
    });
  });
}
function save(){if(commit())viewer.value?.close()}
function commit(){
  if(!current.value||props.busy||decoding.value)return;
  try{
    const frame=current.value.video&&video.value&&Math.abs(current.value.video.time-time.value)>.00001?
      chooseMoment(video.value,current.value):current.value;
    if(props.frames.reduce((s,f,i)=>s+(index.value===i?frame:f).dataUrl.length,0)>16*1024*1024)
      throw Error(tr("Use smaller reference images."));
    emit("save",index.value,{...frame,role:role.value,view:view.value,group:group.value.trim(),
      region:frame===current.value&&region.value.length?region.value.slice():undefined},note.value,main.value);
    return true;
  }catch(err){message.value=String(err)}
}
function arrive(node:Element){
  if(!("animate" in node)||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  const b=node.getBoundingClientRect();
  const i=Number((node as HTMLElement).dataset.slot);
  const dx=props.origin?Math.max(-200,Math.min(200,props.origin.x-b.x-b.width/2)):0;
  const dy=props.origin?Math.max(-144,Math.min(144,props.origin.y-b.y-b.height/2)):16;
  node.animate([{transform:"translate("+dx+"px,"+dy+"px) scale(.6) rotate("+(-10+i*6)+"deg)",opacity:0},
    {transform:"translateY(-4px) scale(1.035) rotate("+(-2+i*1.6)+"deg)",opacity:1,offset:.64},
    {transform:"none",opacity:1}],{duration:510,delay:68+i*48,easing:"cubic-bezier(.2,.76,.25,1)",fill:"backwards"});
}
const localId=new WeakMap<ReferenceFrame,number>();
let id=0;
function frameKey(f:ReferenceFrame){
  if(!localId.has(f))localId.set(f,++id);
  return localId.get(f);
}
const singleClip=computed(()=>{const files=new Set(props.frames.flatMap(f=>f.video?[f.video.file]:[]));return files.size===1?[...files][0]:undefined});
function change(i:number,frame:ReferenceFrame){emit('save',i,frame,props.subjects[i]||'',i===0)}
const hasVideo=computed(()=>props.frames.some(f=>f.video));

watch(()=>props.frames.length,()=>{if(!props.frames.length)viewer.value?.close()});
</script>
<template>
 <div v-if="reading" class="pending" role="status" :aria-label="tr('Reading…')"><progress max="1" :value="progress"/></div>
 <div class="expand" :class="{opened:!!frames.length}">
  <div class="crop">
   <div class="tray" ref="tray" :class="{carrying:dragging>=0}" @keydown.esc="putDown(false)">
    <span class="sr" role="status">{{status}}</span>
    <TransitionGroup name="frame" @enter="arrive" :css="true">
      <figure v-for="(f,i) in frames" :key="frameKey(f)" :data-slot="i" :class="{lifted:i===dragging}" :style="{transform:shift(i)}">
        <button class="image" :class="{movable:frames.length>1}" @contextmenu.prevent type="button" :aria-label="tr('Inspect reference')+' '+(i+1)+' · '+f.name" :title="f.name" :disabled="busy" @click="inspect(i,$event)"
          :aria-keyshortcuts="frames.length>1?'Alt+ArrowLeft Alt+ArrowRight':undefined"
          @keydown.alt.left.stop.prevent="reorder(i,i-1)" @keydown.alt.right.stop.prevent="reorder(i,i+1)"
          @pointerdown="pickUp($event,i)" @pointermove="carry" @pointerup="putDown(true,$event.pointerId)"
          @lostpointercapture="putDown(false,$event.pointerId)" @pointercancel="putDown(false,$event.pointerId)" @dragstart.prevent>
          <img draggable="false" :src="f.dataUrl" :alt="f.name">
          <small v-if="f.video"><b v-if="singleClip">{{i+1}} · </b><Icon v-else name="film" :size="11"/>{{f.video.time.toFixed(1)}}s</small>
          <small v-else-if="i===0">{{tr('Main')}}</small>
          <span v-if="subjects[i]" class="flag"><Icon name="check" :size="12"/></span>
        </button>
        <button class="remove" type="button" :disabled="busy" @click="emit('remove',i)" :aria-label="tr('Remove')+' '+f.name"><Icon name="x" :size="13"/></button>
      </figure>
    </TransitionGroup>
    <button v-if="frames.length&&frames.length<4" type="button" class="another" :disabled="busy" @click="emit('add')" :aria-label="tr('Add reference')"><Icon name="plus"/></button>
    <span v-if="frames.length" class="edit-hint">{{tr(hasVideo?'Select a frame to enlarge it':frames.length>1?'Drag to reorder · Click to add a note':'Select a photo to add a note')}}</span>
   </div>
   <FramePins v-if="singleClip" :file="singleClip" :frames :busy @pending="emit('pending',$event)" @change="change"/>
  </div>
 </div>
 <Teleport to="body">
  <dialog ref="viewer" class="view-frame" aria-labelledby="frame-title" @close="dispose" @keydown.stop="key" @click="outside">
   <template v-if="current">
    <header><strong id="frame-title" aria-live="polite">{{tr(current.video?'Choose a frame':'Photo')}} {{index+1}} / {{frames.length}}</strong>
      <button type="button" :aria-label="tr('Close')" @click="viewer?.close()"><Icon name="x"/></button></header>
    <div class="monitor" :class="{movie:current.video}" @touchstart.passive="startSwipe" @touchcancel="swipe=undefined" @touchend="endSwipe">
      <video v-if="current.video" :src="preview" :key="preview" playsinline muted preload="auto" ref="video"
        @loadedmetadata="scrub" @seeked="decoding=false" @error="message=tr('Could not read this video.')"></video>
      <button v-else type="button" class="zoom" @pointerdown="press" @click="toggleZoom" :aria-pressed="zoom" :aria-label="tr('Zoom photo')">
        <img :src="current.dataUrl" :alt="current.name" :style="{transform:zoom?'scale(2.25)':'',transformOrigin:aim}">
      </button>
      <template v-if="frames.length>1">
        <button v-for="d in [-1,1]" :key="d" type="button" class="browse" :class="{next:d>0}"
          :aria-label="tr(d<0?'Previous reference':'Next reference')" :disabled="busy||decoding" @click="step(d)">
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m14.5 5-7 7 7 7" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
      </template>
    </div>
    <div class="time" v-if="current.video">
      <ReferenceRibbon v-model="time" :url="preview" :duration="current.video.duration" :markers="marks" @scrub="scrub"/>
      <output>{{time.toFixed(2)}} s</output>
    </div>
    <div class="annotate">
      <span v-if="current.video">{{tr('Your model sees the selected frames and any enabled movement cue. The video stays here.')}}</span>
      <label>{{tr("What matters in this view?")}}<input v-model="note" :placeholder="tr('Add a detail or leave blank')" maxlength="120" @keydown.enter.prevent="save"></label>
      <details class="intent">
        <summary>{{tr("Reference settings")}} <span>{{tr(roleLabels[role]||"Automatic")}}</span></summary>
        <div class="field-pair">
          <label>{{tr("Use for")}}<select v-model="role">
            <option value="">{{tr("Automatic")}}</option>
            <option v-for="(text,key) in roleLabels" :key="key" :value="key">{{tr(text)}}</option>
          </select></label>
          <label>{{tr("Angle")}}<select v-model="view">
            <option value="unknown">{{tr("Unspecified")}}</option>
            <option v-for="angle in ['front','side','back','top','oblique','detail','context']" :key="angle" :value="angle">{{tr(angle)}}</option>
          </select></label>
        </div>
        <label>{{tr("Same object across views")}}<input v-model="group" maxlength="48" :placeholder="tr('Repeat a name to link views')"></label>
        <button type="button" class="focus-region" @click="region=region.length?[]:[0.2,0.2,0.6,0.6]">{{region.length?tr("Use full image"):tr("Focus on a detail")}}</button>
        <div v-if="region.length" class="detail-box">
          <img :src="current.dataUrl" alt=""><i :style="{left:region[0]*100+'%',top:region[1]*100+'%',width:region[2]*100+'%',height:region[3]*100+'%'}"></i>
        </div>
        <div v-if="region.length" class="field-pair">
          <label v-for="(label,n) in ['Left','Top','Width','Height']" :key="label">{{tr(label)}}
            <input type="range" v-model.number="region[n]" :min="n<2?0:0.05" :max="1-region[(n+2)%4]" step="0.01">
          </label>
        </div>
      </details>
      <footer><label v-if="index!==0"><input type="checkbox" v-model="main">{{tr("Use as main reference")}}</label>
      <span v-else>{{tr("Main reference")}}</span>
      <button type="button" @click="save" :disabled="busy||decoding">{{tr("Done")}}</button></footer>
      <p v-if="message" role="alert">{{message}}</p>
    </div>
   </template>
  </dialog>
 </Teleport>
</template>
<style scoped>
.expand{display:grid;grid-template-rows:0fr;transition:grid-template-rows .48s cubic-bezier(.29,.18,.18,1)}
.opened{grid-template-rows:1fr}
.crop{overflow:hidden;min-height:0;margin:0 -9px}
.tray{display:flex;align-items:center;gap:15px;padding:12px 12px 17px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.tray .image.movable{touch-action:none;cursor:grab}
.tray .image>*{pointer-events:none;-webkit-user-drag:none}
.tray .image{touch-action:pan-y;user-select:none;-webkit-touch-callout:none}
.carrying figure:not(.lifted){transition:transform .19s ease}
.carrying .lifted{z-index:3}
.carrying .lifted .image{cursor:grabbing;box-shadow:0 8px 18px #101b4a55}
.carrying .image:hover{transform:none}
.tray button,.view-frame button{appearance:none;border:none;background:none;cursor:pointer;padding:0;display:grid;place-items:center;color:inherit}
.tray button:disabled{cursor:default}
figure{position:relative;margin:0;width:90px;height:90px;flex-shrink:1;min-width:0}
.image{overflow:hidden;border-radius:15px;box-shadow:0 3px 8px #0e285927,0 1px 3px #1337641a}
.image{width:100%;height:100%;position:relative;transition:transform .22s}
.image:hover{transform:translateY(-3px)}
.image img{height:100%;width:100%;object-fit:cover;min-height:0;min-width:0}
.image small,.flag{position:absolute;left:6px;bottom:5px;background:#0e142ac9;color:white;padding:3px 6px;font-size:10px;border-radius:7px;display:flex;gap:4px;align-items:center;font-variant-numeric:tabular-nums}
.flag{background:#175ae6;top:5px;bottom:auto;border-radius:50%;padding:4px}
.tray .remove{position:absolute;right:-6px;top:-6px;border-radius:50%;width:24px;height:24px;background:#1c2537;color:white;box-shadow:0 0 0 2px var(--bg-panel)}
.tray .remove:after{content:"";position:absolute;inset:-10px}
.tray .another{width:52px;height:58px;background:var(--bg-root);color:var(--text-muted);border-radius:14px;flex-shrink:0;outline:1px dashed var(--line)}
.tray .another:hover{color:var(--cyan);outline-color:currentColor}
.pending{position:absolute;inset:0 7% auto;pointer-events:none;height:3px;overflow:hidden;border-radius:8px;mask-image:linear-gradient(90deg,transparent,#000 10%,#000 90%,transparent);background:#426ae940}
.pending progress{appearance:none;height:100%;display:block;width:100%;border:0;accent-color:#456af7}
.pending progress::-webkit-progress-bar{background:transparent}
.pending progress::-webkit-progress-value{background:#4267ef;transition:width .2s}
.pending:after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,transparent,#38c7ff,#3c53ff,transparent);animation:reading 1.25s infinite}
@keyframes reading{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
.edit-hint{margin-left:auto;color:var(--text-muted);font-size:12px;max-width:174px;text-wrap:balance}
.frame-move,.frame-leave-active{transition:transform .32s cubic-bezier(.19,.77,.25,1),opacity .24s}
.frame-leave-to{transform:scale(.65);opacity:0}
.view-frame{background:var(--bg-panel);color:var(--text-main);border:none;padding:0;overflow:auto;width:min(520px,96vw);max-height:95dvh;border-radius:22px;box-shadow:0 22px 100px #0005;font:14px/1.4 var(--font-sans)}
.view-frame::backdrop{background:#07112588;backdrop-filter:blur(10px)}
header,footer,.time{display:flex;align-items:center;justify-content:space-between;gap:14px}
header{padding:9px 13px 9px 21px}
.view-frame header{position:sticky;top:0;z-index:2;background:var(--bg-panel)}
.view-frame:has(.intent[open]) .monitor{height:clamp(150px,95dvh - 477px,340px)}
.view-frame header button{width:40px;height:40px}
.monitor{position:relative;touch-action:pan-y pinch-zoom;height:min(47dvh,440px);background:#10151c}
.monitor *{width:100%;height:100%;min-height:0;object-fit:contain}
.monitor button.browse{position:absolute;left:8px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:44px;height:44px;min-height:44px;border:1px solid #ffffff47;background:#0b162b8c;color:white;border-radius:50%;padding:11px;backdrop-filter:blur(10px);box-shadow:0 2px 12px #0002}
.monitor button.next{left:auto;right:8px}
.browse.next svg{transform:rotate(180deg)}
.monitor button.browse:active{background:#1857cc}
button.zoom{overflow:hidden;cursor:zoom-in}
.zoom[aria-pressed=true]{cursor:zoom-out}
.zoom img{transition:transform .32s ease}
.time,.annotate{padding:16px 22px}
.time{background:#10151c;color:#e2eafa;padding:17px 19px 20px;gap:16px}
.time output{min-width:58px;text-align:center}
.monitor.movie{height:min(42dvh,340px)}
.view-frame:has(.movie){width:min(620px,94vw)}
@media(max-width:630px){.monitor.movie{height:min(40dvh,63vw)}.annotate input{font-size:16px!important}.time{padding-inline:15px;gap:10px}}
.time output{font:13px ui-monospace,monospace}
.annotate{display:grid;gap:14px}
.intent summary{cursor:pointer;font-weight:550}.intent summary span{float:right;color:var(--text-muted);text-transform:capitalize}
.intent>label,.field-pair,.focus-region{margin-top:12px}.field-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-bottom:12px}
.field-pair label{min-width:0}.field-pair select{color:inherit;background:var(--bg-root);border:1px solid var(--border-subtle);font:inherit;border-radius:10px;min-height:42px;padding:0 8px;text-transform:capitalize}
.field-pair input[type=range]{width:100%;padding:0!important;height:30px!important}.focus-region{font-weight:600;color:var(--cyan)}
.detail-box{position:relative;width:fit-content;margin:12px auto 0;overflow:hidden}.detail-box img{display:block;max-width:100%;max-height:200px}.detail-box i{position:absolute;border:2px solid white;box-shadow:0 0 0 200px #04132977}
.annotate label{display:grid;gap:7px;font-weight:580}
.annotate>span,footer>span{font-size:12px;color:var(--text-muted)}
.annotate label>input:not([type=checkbox]){font:inherit;color:inherit;background:var(--bg-root);border:1px solid var(--border-subtle);height:44px;padding:0 12px;border-radius:10px;width:100%}
footer label{display:flex!important;align-items:center;font-weight:480!important}
.view-frame footer button{background:#215bec;color:#fff;font-weight:630;min-height:44px;border-radius:12px;padding:0 22px}
.view-frame footer button:disabled{opacity:.5}
@media(max-width:630px){.tray{gap:11px}figure{max-width:19vw;max-height:19vw}.edit-hint{display:none}.image small{font-size:9px;left:4px;bottom:4px}.tray .another{width:44px}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>
