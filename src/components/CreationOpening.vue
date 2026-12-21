<script setup lang="ts">
import {computed,ref,watch,nextTick,onBeforeUnmount} from "vue";
import CreationDesk from "./CreationDesk.vue";
import type {BuildRun} from "../utils/buildSession";
import {photoInk} from "../utils/photoInk";
import {useCreationPhotos} from "../utils/creationPhotos";
import type {openingFor} from "../utils/creationBrief";

const props=defineProps<{opening:ReturnType<typeof openingFor>;source:string;headline?:string;at:number;live:boolean;fallback:string;job?:BuildRun|null}>();
const emit=defineEmits<{hold:[]}>();
const panel=ref<"brief"|"tones"|"plan">("brief");
const touched=ref(false);
const enlarged=ref(-1);
const tracing=ref(false);
function placeInk(e:Event){
  const photo=e.target as HTMLImageElement;
  const layer=photo.nextElementSibling;
  if(!(layer instanceof HTMLCanvasElement))return;
  layer.hidden=true;
  try{
    const study=photoInk(photo);
    if(!study)return;
    layer.width=study.width;layer.height=study.height;
    const ctx=layer.getContext("2d");
    if(!ctx)return;
    ctx.drawImage(study,0,0);
    layer.hidden=false;
  }catch{ /* Original still works when a study is unavailable. */ }
}
const words=ref<HTMLElement>();
const overflow=ref(false);
const reading=ref(false);
const dialog=ref<HTMLElement>();
let prior:HTMLElement|null=null;
let resize:ResizeObserver|undefined;
function measure(){
  const el=words.value;
  if(!el){overflow.value=false;return}
  const title=el.querySelector("h3"),body=el.querySelector("p");
  if(body){
    const style=getComputedStyle(body);
    const space=el.clientHeight-(title?.offsetHeight||0)-parseFloat(style.marginTop);
    const rows=Math.max(0,Math.floor((space+1)/parseFloat(style.lineHeight)));
    body.style.webkitLineClamp=String(Math.max(1,rows));
    body.hidden=!rows;
  }
  overflow.value=el.scrollHeight>el.clientHeight+1 || !!(body && (body.hidden||body.scrollHeight>body.clientHeight+1));
}
watch(words,el=>{
  resize?.disconnect();
  if(el){
    resize=new ResizeObserver(measure);
    resize.observe(el);
  }
});
onBeforeUnmount(()=>resize?.disconnect());
function hold(){
  touched.value=true;
  if(enlarged.value<0&&!reading.value)prior=document.activeElement as HTMLElement;
  emit("hold");
  nextTick(()=>dialog.value?.querySelector("button")?.focus({preventScroll:true}));
}
function read(){hold();reading.value=true}
const position=ref("50% 50%");
const zoom=ref(false);
const {key,photos}=useCreationPhotos(()=>props.opening.photos,()=>props.source);
watch(key,()=>{enlarged.value=-1;zoom.value=false});
const surveys=computed(()=>props.job?.activity?.samples??[]);
const hasStudy=computed(()=>photos.value.some(p=>p.url&&surveys.value.some(s=>s.hash===p.asset.hash)));
const guides=computed(()=>props.job?.studies||[]);
const tabs=computed(()=>hasStudy.value||!!guides.value.length);
const study=computed(()=>panel.value==="tones"?hasStudy.value:panel.value==="plan"&&!!guides.value.length);
function selectPanel(id:typeof panel.value){touched.value=true;panel.value=id}
watch([key,()=>props.job?.runId],()=>{panel.value="brief";touched.value=false});
// Show one pass through the available evidence. No fake task completion,
// no loops through the same tabs, and no navigation after interaction.
watch([()=>props.live,tabs,()=>props.job?.runId],([live,ready],_,invalidate)=>{
  if(!live||!ready)return;
  const reduce=matchMedia("(prefers-reduced-motion: reduce)");
  let elapsed=0;
  const timer=setInterval(()=>{
    if(touched.value||reading.value||enlarged.value>=0||reduce.matches){clearInterval(timer);return}
    if(document.hidden||props.headline)return;
    elapsed++;
    if(elapsed===8)panel.value=hasStudy.value?"tones":"plan";
    const studied=8+Math.max(1,photos.value.length)*13;
    if(elapsed>=studied&&panel.value==="tones"&&guides.value.length){
      panel.value="plan";clearInterval(timer);
    }
    if(elapsed>=studied+10)clearInterval(timer);
  },1000);
  invalidate(()=>clearInterval(timer));
},{immediate:true});
const featured=computed(()=>photos.value[enlarged.value]);
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const ease=(x:number)=>1-(1-clamp(x))**3;
function slide(i:number,n:number){
  const span=(n-1)*.5;
  const f=ease((props.at-.075*i)/.46);
  const sign=i-span;
  const scan=clamp((props.at-.39-.05*i)/.28);
  const clear=props.headline?0:clamp((props.at-.75-.025*i)/.19);
  const spread=props.headline?1.3:1;
  return {
    '--rotation':(sign*(3.5*spread+7*(1-f)))+'deg',
    '--arrive':(1-f)*-sign*35+'%',
    '--offset':(1-f)*10+sign*sign*1.5+'%',
    '--alpha':props.headline?ease((props.at-.045*i+.04)/.22):1,
    '--tail':props.headline?1-ease((props.at-.73-.05*i)/.16):1,
    '--push':props.headline?(1+props.at*.065):1,
    '--scan':(100*scan)+'%', '--clear':(100*clear)+'%'
  }
}
const lead=computed(()=>props.opening.lead||props.fallback.split("\n")[0]);
const body=computed(()=>props.opening.rest||(!props.opening.lead?props.fallback.split("\n").slice(1).join("  ·  "):""));
watch([lead,body],()=>nextTick(measure));
function choose(i:number){
  if(!featured.value)hold();
  position.value="50% 50%";
  zoom.value=false;tracing.value=false;enlarged.value=i;
}
function close(){
  if(enlarged.value<0&&!reading.value)return false;
  reading.value=false;enlarged.value=-1;zoom.value=false;
  const target=prior;prior=null;
  nextTick(()=>{if(target?.isConnected)target.focus({preventScroll:true})});
  return true;
}
function aim(e:PointerEvent){
  const b=(e.currentTarget as HTMLElement).getBoundingClientRect();
  position.value=clamp((e.clientX-b.x)/b.width)*100+"% "+clamp((e.clientY-b.y)/b.height)*100+"%";
}
defineExpose({close});
</script>
<template>
  <div class="opening" :class="{text:!photos.length,live,headline:!!headline}" :style="{'--stroke':1-ease(at/.92),'--progress':at,'--enter':ease(at/.44),'--reveal':ease((at-.10)/.68)}">
    <div v-if="tabs&&!headline" class="opening-tabs" :inert="!!featured||reading" role="group" aria-label="Explore design inputs">
      <button :aria-pressed="!study" @click="selectPanel('brief')">Brief</button>
      <button :aria-pressed="panel==='tones'" v-if="hasStudy" @click="selectPanel('tones')">Photo study</button>
      <button :aria-pressed="panel==='plan'" v-if="guides.length" @click="selectPanel('plan')">Design guides</button>
    </div>
    <CreationDesk v-if="study&&!headline" @pointerdown="touched=true" @keydown="touched=true" @focusin="touched=true" :inert="!!featured||reading" :key="panel" :guides :photos :samples="surveys" :plan="panel==='plan'" :running="live" @photo="choose"/>
    <template v-else>
    <div class="album" :inert="!!featured||reading" v-if="photos.length" :style="{'--count':photos.length}">
      <button v-for="(photo,i) in photos" :key="photo.asset.url" class="print" type="button"
        :disabled="!photo.url" :class="{pending:!photo.url&&!photo.unavailable}" :style="slide(i,photos.length)" @click="choose(i)"
        :title="photo.label" :aria-label="'Inspect '+photo.label">
        <div v-if="photo.url" class="study">
          <img :src="photo.url" @load="placeInk" :alt="photo.label" draggable="false"/>
          <canvas hidden aria-hidden="true"></canvas>
        </div>
        <div v-else class="missing">{{photo.unavailable?"View unavailable":"Loading photo…"}}</div>
        <span><i>0{{i+1}}</i><b>{{photo.label==="Reference"?"Photo "+(i+1):photo.label}}</b></span>
      </button>
    </div>
    <div v-if="headline" class="copy">
      <div class="eyebrow"><span class="cross">✳</span> BlueDraft Studio</div>
      <h3>{{headline}}</h3>
      <ul v-if="opening.settings.length||photos.length">
        <li v-if="photos.length">{{photos.length}} {{photos.length===1?"reference photo":"reference photos"}}</li>
        <li v-for="s of opening.settings.slice(0,2)" :key="s">{{s}}</li>
      </ul>
    </div>
    <div v-else-if="lead||body" class="copy" :inert="!!featured||reading">
      <div class="eyebrow"><span class="cross">✳</span> {{opening.recorded?"Design brief":"Project brief"}}
        <button v-if="overflow" class="read" @click="read">Read all</button>
      </div>
      <div class="words" ref="words" :tabindex="overflow?0:-1" @wheel="overflow && emit('hold')" @pointerdown="touched=true" aria-label="Read the design brief">
        <h3>{{lead}}</h3>
        <p v-if="body">{{body}}</p>
      </div>
      <ul v-if="opening.settings.length">
        <li v-for="s of opening.settings" :key="s">{{s}}</li>
      </ul>
    </div>
    <svg v-if="!photos.length" class="compass" viewBox="0 0 360 360" aria-hidden="true">
      <path d="M180 0V360M0 180H360M0 360L360 0" stroke-dasharray="12 4 2 4"/>
      <path d="M50 50H310V310H50Z M50 180L180 50L310 180L180 310Z" pathLength="1"/>
      <circle cx="180" cy="180" r="130" pathLength="1" class="trace"/>
      <circle cx="180" cy="180" r="88" pathLength="1" class="trace inner"/>
      <g class="ticks">
        <path v-for="i in 72" :key="i" :d="'M180 36V'+(i%9===0?60:i%3===0?46:40)" :transform="'rotate('+i*5+' 180 180)'"/>
      </g>
      <circle cx="180" cy="180" r="6" fill="currentColor"/>
      <path class="marker" pathLength="1" d="M180 50A130 130 0 1 1 179.99 50" stroke="#7fffe5" stroke-width="3" stroke-dasharray="1"/>
      <g class="needle"><path d="M180 180L272 88"/><circle cx="272" cy="88" r="4" fill="#7afce9"/></g>
    </svg>
    </template>
    <div v-if="reading" class="loupe reading" role="region" aria-label="Full brief" ref="dialog">
      <button @click="close">Back</button>
      <article tabindex="0"><h3>{{lead}}</h3><p>{{body}}</p></article>
    </div>
    <div v-else-if="featured" class="loupe" role="region" aria-label="Photo detail" ref="dialog">
      <button class="zoom" :aria-pressed="zoom" :aria-label="zoom?'Zoom out':'Zoom in'" @pointermove="aim" @pointerdown="aim" @click="zoom=!zoom">
        <div class="study" :class="{zoomed:zoom,tracing}" :style="{transformOrigin:position}">
          <img :src="featured.url" :key="featured.url" @load="placeInk" :alt="featured.label"/>
          <canvas hidden aria-hidden="true"></canvas>
        </div>
      </button>
      <div class="chooser">
        <button v-for="(p,i) of photos" :key="i" :aria-pressed="i===enlarged" :disabled="!p.url" @click="choose(i)">0{{i+1}}</button>
        <b :title="featured.label">{{featured.label}}</b>
        <button class="edges" :aria-pressed="tracing" title="Show edges from this photo" @click="tracing=!tracing">Edges</button>
        <button @click="close">Back to brief</button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.opening:has(.opening-tabs){padding-bottom:54px}
.opening-tabs{display:flex;position:absolute;bottom:6px;left:50%;transform:translateX(-50%);gap:2px;padding:3px;background:#071c3399;border:1px solid #badeff38;border-radius:12px;max-width:100%;overflow:auto;flex:none}
.opening-tabs button{background:none;color:#cbe5ff;padding:11px 16px;border:0;font-size:13px;font-weight:600;border-radius:8px;cursor:pointer;white-space:nowrap}
.opening-tabs button[aria-pressed=true]{background:#c1eaff;color:#102b4d}
@container(max-height:380px) or (max-width:520px){.opening-tabs button{font-size:12px;padding:10px}.opening-tabs{bottom:3px}}
.opening{position:absolute;inset:0;display:flex;gap:clamp(24px,5cqw,98px);align-items:center;justify-content:center;padding:3cqh 5cqw;color:#fff}
.copy{display:flex;gap:clamp(8px,2.7cqh,22px);flex-direction:column;max-height:100%;width:36%;z-index:1}
.eyebrow{color:#a5e7ff;font:600 11px/1.4 ui-monospace,monospace;letter-spacing:.15em;text-transform:uppercase;display:flex;gap:10px;align-items:center}
.cross{font-size:24px;color:#8df4e3;line-height:1}
.words{min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:#89bade63 transparent;text-wrap:pretty;overflow-wrap:anywhere;padding-right:.6em}
h3{font-size:clamp(20px,min(2.28cqw,7.8cqh),46px);font-weight:560;line-height:1.13;letter-spacing:-.035em;margin:0;color:inherit;text-wrap:balance}
p{font-size:clamp(14px,min(1.26cqw,4.8cqh),20px);color:#c2d5eb;line-height:1.48;margin:1em 0 0}
ul{list-style:none;display:flex;gap:4px 16px;margin:0;padding:1.05em 0 0;border-top:1px solid #a1c0ee44;flex-wrap:wrap;font-size:clamp(11px,1cqw,15px);color:#caebff}
li{display:flex;gap:7px;align-items:center} li:before{content:'';width:4px;height:4px;border-radius:50%;background:#86d8f5}
.text{gap:9cqw}.text .copy{width:min(45cqw,720px)}
.text h3{font-size:clamp(24px,min(3.65cqw,10cqh),62px)}
.album{display:flex;justify-content:center;align-items:center;width:53%;height:92%;isolation:isolate;min-width:0}
.album:only-child{width:85%}
.print{flex:none;display:flex;flex-direction:column;gap:0;border:0;padding:4px;background:#ecf2fc;color:#132333;width:min(calc(54cqw / var(--count)),48cqh);height:min(93%,calc(90cqw / var(--count)));min-height:0;min-width:0;border-radius:5px;box-shadow:0 13px 35px #00122f72,0 3px 6px #01172947;cursor:zoom-in;transform:translate(var(--arrive),var(--offset)) rotate(var(--rotation));opacity:var(--alpha)}
.print+.print{margin-left:-4%}
.study{position:relative;overflow:hidden}.study img,.study canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.print .study,.missing{width:100%;flex:1;min-height:0;object-fit:cover;border-radius:3px;background:#172f4a;color:white;display:block}
.print span{display:flex;align-items:center;gap:8px;padding:9px 19px 7px 7px;font-size:clamp(11px,1cqw,14px);text-align:left;width:100%;box-sizing:border-box}
.print b{font-weight:600;text-overflow:ellipsis;overflow:hidden;white-space:nowrap;min-width:0}
.print i{font:500 11px ui-monospace,monospace;color:#53718e}
.print:is(:hover,:focus-visible){z-index:2;transform:translateY(-1.8%) rotate(0)}
.compass{width:min(29cqw,76cqh);fill:none;stroke:#c8e8ff55;stroke-width:1;color:#a9ebff}
.trace,.compass>path:nth-child(2){stroke-dasharray:1;stroke-dashoffset:var(--stroke)}
.trace{stroke:#95daff;stroke-width:1.7}.inner{stroke:#b2d7ff6e}.needle{stroke:#7afce9;transform-origin:center;transform:rotate(-65deg)}
.ticks{stroke:#8ed4fd}
@media(prefers-reduced-motion:no-preference){
.live .needle{animation:orbit 18s infinite linear}
@keyframes orbit{from{transform:rotate(-65deg)}to{transform:rotate(295deg)}}
}
.loupe{position:absolute;inset:0;z-index:8;background:#0d243e;display:flex;align-items:center;flex-direction:column;gap:8px}
.zoom{padding:0;flex:1;min-height:0;display:grid;grid-template:minmax(0,1fr) / minmax(0,1fr);place-items:center;overflow:hidden;width:100%;cursor:zoom-in;touch-action:pan-y}
.print canvas{clip-path:inset(0 calc(100% - var(--scan)) 0 var(--clear))}
.study::after{content:"";position:absolute;inset:0;pointer-events:none}
.print .study::after{background:linear-gradient(90deg,transparent calc(var(--scan) - 8%),#80fcff70 calc(var(--scan) - 2%),#e9ffff var(--scan));clip-path:inset(0 calc(100% - var(--scan)) 0 var(--clear))}
.zoom :is(img,canvas){object-fit:contain}
.zoom canvas{opacity:0;transition:opacity .2s}.zoom .tracing canvas{opacity:1}
.loupe:has(canvas[hidden]) .edges{display:none}
.zoom .study{width:100%;height:100%;min-height:0;min-width:0;transition:transform .15s ease}
.zoomed{transform:scale(2.8);cursor:zoom-out}
.loupe button{border:0;background:none;color:inherit}
.chooser{display:flex;align-items:center;gap:5px;width:min(90%,680px)}
.chooser b{flex:1;min-width:0;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-size:13px}
.chooser button{border-radius:9px;padding:12px;background:#203c5c;cursor:pointer}
.chooser button[aria-pressed=true]{background:#a5e7ff;color:#0c3256}
.read,.reading button{margin-left:auto;border:1px solid #8cc1e94d;background:#315171;color:#fff;font-size:12px;letter-spacing:0;padding:6px 12px;border-radius:8px;cursor:pointer}
.reading{padding:8px 5%}.reading article{width:min(680px,100%);overflow:auto;padding:0 5px 20px;overflow-wrap:anywhere}.reading h3{font-size:22px}
@media(prefers-reduced-motion:reduce){.zoom :is(canvas,.study){transition:none}.print canvas,.print .study::after{display:none}}
@container(max-width:520px){.chooser{width:100%;justify-content:center}.chooser b{display:none}.chooser button{font-size:12px;padding:13px 10px}}
@container(max-width:760px) and (min-height:310px){
.opening,.opening.text{flex-direction:column;gap:3cqh;justify-content:center;padding:1.5cqh 6cqw}
.album{height:42%;width:100%}.print{width:min(calc(95cqw / var(--count)),29cqh);height:93%;padding:3px}.print span{padding:6px;gap:4px;font-size:10px;justify-content:center}
.print span b{display:none}.print span i{font-size:10px;letter-spacing:.09em}
.words p{font-size:13px;line-height:1.4}.words{padding-right:0}
.copy,.text .copy{width:100%;max-height:55%}.text .copy{max-height:94%}.text .compass{position:absolute;bottom:4%;right:-14%;opacity:.12;width:85%}
.eyebrow{font-size:10px}.cross{font-size:17px}.words p{margin-top:8px}.copy{gap:8px}ul{padding:8px 0 0;gap:4px 10px}
}
@container(max-height:309px){
.copy{width:49%}.album{width:47%}.print span,.eyebrow:not(:has(.read)),ul{display:none}.eyebrow:has(.read){position:absolute;top:0;left:3%;font-size:0}.eyebrow .cross{display:none}.print{padding:2px;height:86%}.words h3{font-size:clamp(14px,6.8cqh,22px)}.words p{margin-top:7px;font-size:13px;line-height:1.35}
}
.headline .copy{gap:clamp(12px,3cqh,26px)}
.headline h3{font-size:clamp(28px,min(5.2cqw,11cqh),105px);line-height:1.02;letter-spacing:-.055em;font-weight:590;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.headline .eyebrow{font-size:clamp(11px,1.2cqw,16px);color:#98ffe3}
.headline ul{font-size:clamp(12px,1.25cqw,20px);margin-top:0}
.headline .print{scale:var(--push,1);padding:2px}
.headline .print span{padding:8px 10px}
.print.pending{opacity:0}
.headline .print canvas{clip-path:inset(0 calc(100% - var(--scan)) 0 0)}
.headline .print .study:after{opacity:var(--tail)}
@container(max-width:760px) and (min-height:310px){
  .headline .copy,.headline.text .copy{align-items:center;text-align:center;width:100%;gap:2.8cqh}
  .headline h3{font-size:clamp(25px,min(9cqw,8cqh),61px);-webkit-line-clamp:3}
  .headline ul{justify-content:center;font-size:12px}
  .headline .print span{padding:4px}
  .headline .print span b{display:none}
  .headline.text .compass{opacity:.24}
}
@container(max-height:310px){
  .headline .copy,.headline.text .copy{max-height:100%;overflow:hidden}
  .headline h3{font-size:min(4.6cqw,10cqh);-webkit-line-clamp:3}
}
.opening{user-select:none;-webkit-user-select:none;overflow:hidden}
.reading{user-select:text;-webkit-user-select:text}
.words p:not([hidden]){display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden}
.headline .copy{min-width:0;overflow-wrap:anywhere}
.headline h3{transform:translateY(calc((1 - var(--enter))*18px));opacity:calc(.4 + .6*var(--enter))}
.headline ul{opacity:var(--reveal);transform:translateY(calc((1 - var(--reveal))*18px))}
.headline .eyebrow{letter-spacing:calc(.11em + (1 - var(--enter))*.16em)}
.marker{stroke-dashoffset:calc(1 - var(--progress));opacity:.85}
.headline .needle{transform:rotate(calc(-45deg + 360deg*var(--progress)))}
.headline .compass{transform:scale(calc(.76 + .24*var(--reveal)))}
@container(max-width:760px) and (min-height:310px){
 .album{max-width:100%;width:100%}
 .album .print{width:min(calc(83cqw / var(--count)),27cqh);max-height:88%}
 .copy,.text .copy{max-width:100%}
 .headline.text{gap:1cqh;justify-content:center}
 .headline.text .compass{position:relative;order:-1;width:min(74cqw,47cqh);opacity:1;bottom:auto;right:auto}
 .headline .copy ul{padding:8px 0}
 .headline .copy h3{max-height:24cqh}
 .headline .copy{flex-shrink:1;min-height:0}
 .album .print:nth-child(n+4){max-width:17cqw}
}
@container(max-height:310px){.headline .compass{width:min(29cqw,67cqh)}.headline h3{font-size:min(4.6cqw,10cqh)}}
</style>
