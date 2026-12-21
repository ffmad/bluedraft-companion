<script setup lang="ts">
import {computed, ref, onBeforeUnmount, watch} from "vue";
import type {ToneSurvey,BuildRun} from "../utils/buildSession";
import GuideIllustration from "./GuideIllustration.vue";
import {photoInk} from "../utils/photoInk";
import type {PlatePhoto} from "../utils/creationBrief";

type View=PlatePhoto & {url?:string};
const props=defineProps<{
  photos:View[]; samples:ToneSurvey[]; guides:NonNullable<BuildRun["studies"]>;
  plan:boolean; running:boolean;
}>();
const emit=defineEmits<{photo:[index:number]}>();
const index=ref(0),focus=ref(4),touched=ref(false),edges=ref(false);
const canvas=ref<HTMLCanvasElement>();
const ratio=ref(0);
const matched=computed(()=>props.photos.flatMap((p,i)=>{
  const study=props.samples.find(s=>s.hash===p.asset.hash);
  return p.url&&study&&study.median.length===9?[{...p,index:i,study}]:[];
}));
const view=computed(()=>props.plan?undefined:matched.value[index.value]||matched.value[0]);
const colors=computed(()=>(view.value?.study.median??[]).map(row=>
  row?'#'+row.map(n=>n.toString(16).padStart(2,'0')).join("").toUpperCase():null));
function loaded(e:Event){
  const img=e.currentTarget as HTMLImageElement;
  if(img.currentSrc!==view.value?.url||!img.naturalHeight)return;
  ratio.value=img.naturalWidth/img.naturalHeight;
  const el=canvas.value;
  if(!el)return;
  el.hidden=true;
  try{
    const ink=photoInk(img);
    if(!ink)return;
    el.width=ink.width;el.height=ink.height;
    const c=el.getContext("2d");
    if(!c)return;
    c.drawImage(ink,0,0);el.hidden=false;
  }catch{/* A photo is sufficient. */}
}
const descriptions:Record<string,string>={
  reference:"Check secondary details, prints and wear against the original photos.",
  placement:"Place everything on a common floor and check contact points.",
  travel:"Keep the base still and move everything attached to the sliding part together.",
  foliage:"Vary the angle and shape of each leaf while keeping its stem attached.",
  movement:"Define pivots and travel so attached parts move together.",
  formed:"Shape the silhouette first, then check thickness and curves.",
  finishes:"Separate the surface pattern from reflections and shadows.",
  print:"Check markings at close range and preserve their orientation.",
  fabrication:"Keep clearances, wall thickness and physical fit in view.",
  realtime:"Balance fine detail with the cost of rendering in motion.",
  shot:"Check framing and the paths of moving parts through the shot.",
  revise:"Keep the requested changes local and preserve accepted details."
};
const notes=computed(()=>props.guides.filter(g=>Object.hasOwn(descriptions,g.id)));
const active=computed(()=>notes.value[index.value]??notes.value[0]);
function pick(i:number){index.value=i;touched.value=true}
function cell(i:number){focus.value=i;touched.value=true}
function more(){
  if(props.plan)pick((index.value+1)%Math.max(1,notes.value.length));
  else if(view.value)emit("photo",view.value.index);
}
const reduce=matchMedia("(prefers-reduced-motion: reduce)");
let ticks=0;
const timer=setInterval(()=>{
  if(reduce.matches||document.hidden||touched.value||!props.running)return;
  if(props.plan){
    index.value=(index.value+1)%Math.max(1,notes.value.length);
  }else{
    const path=[4,1,2,5,8,7,6,3,0];
    if(++ticks%9===0)index.value=(index.value+1)%Math.max(1,matched.value.length);
    focus.value=path[ticks%9];
  }
},props.plan?7000:1350);
onBeforeUnmount(()=>clearInterval(timer));
watch(()=>view.value?.url,()=>{ratio.value=0});
</script>
<template>
  <div class="desk" :class="{plan}" @focusin="touched=true">
    <template v-if="view">
      <div class="space">
        <button class="frame" @click="more" :style="{'--ratio':ratio||1,opacity:ratio?1:0}" aria-label="Open photo detail">
          <img :key="view.url" :src="view.url" :alt="view.label" @load="loaded" />
          <canvas ref="canvas" hidden aria-hidden="true" :class="{edges}"></canvas>
          <i v-for="(_,i) in colors" :key="i" :class="{hot:i===focus}" @pointermove="cell(i)"/>
          <b class="target" :style="{left:(focus%3)*100/3+'%',top:Math.floor(focus/3)*100/3+'%'}"/>
        </button>
      </div>
      <section>
        <small><span class="title">Photo study</span> · {{String(view.index+1).padStart(2,"0")}}</small>
        <h3>Sampled colours</h3>
        <p>These tones include the light in the photo. They guide the first material choices.</p>
        <div class="palette">
          <div class="grid">
            <button v-for="(c,i) in colors" :key="i" :style="{backgroundColor:c||'transparent'}"
              :aria-pressed="i===focus" @click="cell(i)" @pointermove="cell(i)"
              :aria-label="'Sample '+(i+1)+' · '+(c||'No colour')" />
          </div>
          <div class="detail">
            <b>{{colors[focus]||"Unsampled"}}</b><span>Median sRGB</span>
            <button class="ink" :aria-pressed="edges" @click="edges=!edges;touched=true">{{edges?"Original":"Show edges"}}</button>
          </div>
        </div>
        <div class="strip" v-if="matched.length>1">
          <button v-for="(v,i) in matched" :key="v.asset.hash" :aria-label="'Photo '+(v.index+1)" :aria-pressed="view.index===v.index" @click="pick(i)">
            <img :src="v.url" alt=""/>
          </button>
        </div>
      </section>
    </template>
    <template v-else-if="active">
      <GuideIllustration :key="active.id" :topic="active.id" :photo="photos.find(v=>v.url)?.url"
        :play="running" @interact="touched=true"/>
      <section>
        <small>Guidance shared with the model</small>
        <h3>{{active.title}}</h3>
        <p :key="active.id">{{descriptions[active.id]}}</p>
        <div class="guide-list" v-if="notes.length>1">
          <button aria-label="Previous design guide" @click="pick((index+notes.length-1)%notes.length)">←</button>
          <span>{{String(index+1).padStart(2,'0')}} / {{String(notes.length).padStart(2,'0')}}</span>
          <button aria-label="Next design guide" @click="more">→</button>
        </div>
      </section>
    </template>
  </div>
</template>
<style scoped>
.desk{position:absolute;inset:2% 5% 13%;display:flex;align-items:center;justify-content:center;gap:clamp(25px,6cqw,90px);color:#f4fbff;}
button{border:0;padding:0;background:none;color:inherit;cursor:pointer;font:inherit;touch-action:manipulation}
button:focus-visible{outline:3px solid #8cf5e4;outline-offset:3px}
button:disabled{cursor:default}
.space{display:grid;place-items:center;width:50%;height:100%}
.frame{width:min(47cqw,calc(75cqh * var(--ratio)));aspect-ratio:var(--ratio);position:relative;display:grid;grid-template:repeat(3,1fr)/repeat(3,1fr);isolation:isolate;box-shadow:0 18px 64px #0005;border-radius:7px;transition:opacity .25s}
.frame img,.frame canvas{position:absolute;inset:0;width:100%;height:100%;z-index:-1;border-radius:inherit}
.frame canvas{opacity:0;transition:opacity .24s}.frame canvas.edges{opacity:1}
.frame i{outline:1px solid #fff3;outline-offset:-.5px;background:#00193445;transition:background .34s}.frame i.hot{background:transparent}
.target{position:absolute;width:33.3333%;height:33.3333%;box-shadow:0 0 0 2px #97ffe5,inset 0 0 0 1px #0d3f61;pointer-events:none;transition:top .38s,left .38s}
section{width:42%;max-height:100%;overflow:auto;padding:5px;color:#fff}
small{font:600 clamp(10px,1cqw,14px)/1.5 ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;color:#82f5d9}
h3{margin:.38em 0 0;letter-spacing:-.035em;font-size:clamp(20px,min(3.6cqw,8cqh),56px);line-height:1.12;font-weight:550}
p{font-size:clamp(14px,min(1.6cqw,4.1cqh),21px);line-height:1.45;margin:10px 0 0;color:#bdd0e6;text-wrap:balance}
.palette,.strip{display:flex;align-items:center;gap:clamp(12px,3cqw,44px);margin-top:min(3.2cqh,19px)}
.grid{display:grid;grid-template:repeat(3,1fr)/repeat(3,1fr);width:clamp(120px,min(31cqh,18cqw),205px);aspect-ratio:1;gap:5px;flex-shrink:0}
.grid button{border-radius:5px;box-shadow:inset 0 0 0 1px #fff3}
.grid button[aria-pressed=true],.strip button[aria-pressed=true]{outline:2px solid #96ffe4;outline-offset:1px}
.detail{display:grid;gap:4px}
.detail b{font:500 clamp(16px,2cqw,28px)/1.2 ui-monospace,monospace}
.detail span{color:#b3cee8;font-size:13px}
.ink{padding:9px 12px;background:#e7f5ff16;border-radius:9px;margin-top:6px;font-size:13px}
.ink[aria-pressed=true]{background:#9ee4ff;color:#0b2845}
.desk:has(canvas[hidden]) .ink{display:none}
.strip{gap:10px}.strip button{width:46px;aspect-ratio:1;border-radius:6px}
.strip img{width:100%;height:100%;display:block;object-fit:cover;border-radius:inherit}
.guide-list{display:flex;align-items:center;gap:16px;margin-top:3cqh}
.guide-list button{font:400 22px system-ui;display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:#c1e5ff14;border:1px solid #94d6ff52}
.guide-list button:hover{color:#142f4e;background:#92f6e1}
.guide-list span{font:13px ui-monospace,monospace;color:#9fcded;white-space:nowrap}
@media(prefers-reduced-motion:no-preference){
  .desk,.plan p{animation:intro .45s ease both}
  @keyframes intro{from{opacity:0;transform:translateY(6px)}}
}
@media(prefers-reduced-motion:reduce){.desk *{transition:none}}
@container(max-height:405px){
  .desk{inset:0 5% 50px}.palette,.strip{margin-top:9px}
  .space{width:44%}.desk:not(.plan) section{width:52%}
  .desk:not(.plan) p{display:none}.grid{width:min(110px,52cqh)}.strip button{width:33px}
}
@container(max-width:695px) and (min-height:406px), (max-width:460px){
  .desk{inset:0 4% 55px;flex-direction:column;gap:1.5cqh}
  .space{height:54%;width:100%}.frame{width:min(86cqw,calc(44cqh * var(--ratio)))}
  .desk:not(.plan) section{width:100%;display:grid;grid-template-columns:auto minmax(44px,1fr);align-items:center;column-gap:12px;justify-content:center}
  .desk:not(.plan) small{grid-column:1/-1;letter-spacing:.1em}
  .desk:not(.plan) :is(p,h3){display:none}
  .palette,.strip{margin-top:8px}.palette{gap:12px}.grid{width:clamp(97px,min(31cqw,29cqh),145px)}
  .strip{display:grid;gap:6px;grid-template-columns:repeat(auto-fit, minmax(32px,1fr));max-height:125px;overflow:auto;padding:4px}
  .strip button{width:100%;max-width:46px}
}
@container(max-height:405px) and (min-width:461px){
  .desk{gap:18px;inset-inline:3%}.space{width:35%}
  .desk:not(.plan) section{width:60%;align-items:center;display:flex;flex-wrap:wrap;gap:7px 18px}
  .frame{width:min(31cqw,calc((100cqh - 59px)*var(--ratio)))}
  .desk:not(.plan) small{width:100%;font-size:10px}
  .palette,.strip{margin:0}.palette{gap:10px}.strip{padding:3px;gap:5px}
  .desk:not(.plan) h3{display:none}.grid{width:clamp(84px,27cqh,106px);gap:3px}
  .detail b{font-size:15px}.ink{padding:8px 10px;font-size:12px;margin-top:2px}
}
@container(max-height:280px) and (min-width:461px){
  .desk{inset-inline:1%;gap:0}.desk:not(.plan) section{width:72%;gap:9px;flex-wrap:nowrap}
  .desk:not(.plan) small{display:none}.space{width:25%}
  .frame{width:min(23cqw,calc((100cqh - 59px) * var(--ratio)))}
  .strip{max-width:38%;flex-wrap:wrap}
  .grid{width:clamp(70px,100cqh - 68px,102px)}
  .strip button{width:clamp(27px,5.4cqw,41px)}
  .detail span{font-size:11px}
}
@container(max-width:460px){
  .desk:not(.plan) .title{font-size:0}.desk:not(.plan) .title:after{content:"Photo samples";font-size:10px}
  .strip{display:grid;grid-template-columns:repeat(2,minmax(30px,42px));justify-content:center;padding:3px;gap:5px}
  .detail b{font-size:14px}.detail span{font-size:11px}
  .ink{font-size:11px;padding:8px 5px}
}
@container(max-width:460px) and (max-height:405px){
  .desk{gap:0;inset:0 3% 51px}.desk:not(.plan) section{width:100%;gap:0 6px}
  .palette,.strip{margin-top:2px}.palette{gap:8px}
  .desk:not(.plan) small{display:none}
  .space{height:calc(100% - 106px)}
  .frame{width:min(88cqw,calc((100cqh - 160px) * var(--ratio)))}
  .grid{width:91px;gap:4px}.strip button{width:37px}
  .plan h3{font-size:16px}.plan p{font-size:13px;margin-top:5px}
}
.desk.plan{gap:5cqw;inset:2% 5% max(52px,11%)}
.plan section{width:43%}
@container(max-width:695px) and (min-height:406px), (max-width:460px){
  .desk.plan{inset:0 4% 52px;gap:0;flex-direction:column}
  .plan section{width:100%;text-align:center}
  .plan small{letter-spacing:.06em;font-size:10px}
  .plan h3{margin-top:.15em}
  .plan p{margin:6px auto 0;max-width:39ch}
  .guide-list{justify-content:center;margin-top:8px}
}
@container (max-height:405px) and (min-width:461px){
  .desk.plan{inset:0 4% 43px;gap:3cqw}
  .plan section{width:50%}
  .plan small{font-size:10px;letter-spacing:.04em}
  .plan p{font-size:13px;line-height:1.22;margin:4px 0}
  .plan h3{margin-top:.15em}
  .guide-list{margin-top:6px}
}
@container (max-height:245px) and (min-width:461px){
  .desk.plan{inset-inline:2%}
  .plan h3{font-size:17px}
  .plan small{font-size:10px}
  .guide-list{margin:0;gap:10px}
  .guide-list button{width:34px;height:34px}
}
@container(max-width:460px) and (max-height:450px){
  .plan section{flex:none;padding:0 3px}
  .plan h3{font-size:17px}.plan p{font-size:12px;line-height:1.3;margin-top:4px}
  .guide-list{margin:3px auto 0}
  .guide-list button{height:37px;width:37px}
}
</style>
