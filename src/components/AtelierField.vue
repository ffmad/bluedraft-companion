<script setup lang="ts">
import {ref,watch,onBeforeUnmount} from "vue";

const props=defineProps<{cover?:string}>();
const wash=ref<HTMLElement>();
const media=ref<string>();
const movement=ref<HTMLElement>();
let frame=0;
function follow(x:number,y:number){
  if(frame||!movement.value||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  frame=requestAnimationFrame(()=>{
    frame=0;
    if(!movement.value)return;
    const px=(x/innerWidth-.5)*-24,py=(y/innerHeight-.5)*-16;
    movement.value.style.transform="translate3d("+px+"px,"+py+"px,0)";
  });
}
onBeforeUnmount(()=>cancelAnimationFrame(frame));
defineExpose({follow});

// The selected main view lends the edge lighting a muted tint. Only
// decoded local previews reach this tiny canvas. No image is stored.
watch(()=>props.cover,async(src,_,cleanup)=>{
  let ignore=false;
  cleanup(()=>{ignore=true});
  if(!src){media.value=undefined;return}
  const image=new Image();
  if(!src.startsWith("data:image/"))return;
  try{
    image.src=src;
    await image.decode();
    if(ignore)return;
    const canvas=document.createElement("canvas");
    canvas.width=canvas.height=16;
    const ctx=canvas.getContext("2d");
    if(!ctx)return;
    ctx.drawImage(image,0,0,16,16);
    const {data}=ctx.getImageData(0,0,16,16);
    const bands=Array.from({length:12},()=>({w:0,x:0,y:0}));
    for(let i=0;i<data.length;i+=4){
      const r=data[i],g=data[i+1],b=data[i+2],d=Math.max(r,g,b)-Math.min(r,g,b);
      if(d<28||data[i+3]<160)continue;
      const hue=Math.atan2(Math.sqrt(3)*(g-b),2*r-g-b);
      const bin=bands[(Math.round(hue*6/Math.PI)+12)%12];
      bin.w+=d;bin.x+=d*Math.cos(hue);bin.y+=d*Math.sin(hue);
    }
    const best=bands.sort((a,b)=>b.w-a.w)[0];
    media.value=best.w>900?"hsl("+Math.round(Math.atan2(best.y,best.x)*180/Math.PI)+" 84% 64%)":undefined;
    if(!matchMedia("(prefers-reduced-motion: reduce)").matches)
      wash.value?.animate([{opacity:0,transform:"translateY(15%)"},{opacity:.52,offset:.45},{opacity:.28,transform:"none"}],
        {duration:1240,easing:"cubic-bezier(.21,.68,.21,1)"});
  }catch{if(!ignore)media.value=undefined}
},{immediate:true});

// A pair of ruled surfaces. Their individual contours stay on the
// compositor. No animation loop competes with a camera or a video decoder.
const strands=(n:number,fn:(u:number)=>string)=>Array.from({length:n},(_,i)=>fn(i/(n-1)));
const a=strands(88,u=>{
  const z=Math.pow(u,1.6);
  return `M-120,${295+690*z} C125,${370+545*z} ${196+200*u},${848-152*z} ${518+248*u},${809+205*z} S1050,740 1445,${1102+190*z}`;
});
const b=strands(90,u=>{
  const z=Math.pow(u,1.45);
  return `M1565,${193+650*z} C${1158+155*u},${359+391*z} ${1394-134*u},${667-90*z} ${1021-262*u},${752+235*z} S${418+24*u},${733+178*z} -120,${995-135*z}`;
});
const c=strands(56,u=>`M-50,${785+99*u} Q302,${590+245*u} 724,${866+140*u} T1510,${575+208*u}`);
</script>
<template>
  <div class="field" aria-hidden="true">
    <div class="mist"></div>
    <div ref="movement" class="parallax">
      <div ref="wash" class="wash" :class="{lit:media}" :style="{'--tone':media}"></div>
    <svg viewBox="0 0 1440 950" preserveAspectRatio="none">
      <defs>
        <linearGradient id="dawn-line">
          <stop stop-color="#ebfbff"/><stop offset=".18" stop-color="#568afa"/><stop offset=".41" stop-color="#70bdfa" stop-opacity=".25"/>
          <stop offset=".7" stop-color="#fff"/><stop offset=".96" stop-color="#b7ffff"/>
        </linearGradient>
        <linearGradient id="dawn-a" x2=".8" y2=".5">
          <stop stop-color="#c1faff" stop-opacity=".1"/><stop offset=".21" stop-color="#6896ff"/><stop offset=".34" stop-color="#2740e1"/>
          <stop offset=".58" stop-color="#588fff"/><stop offset=".88" stop-color="#accbff" stop-opacity=".1"/>
        </linearGradient>
        <linearGradient id="dawn-b" x1="1" y1=".2" x2=".26" y2=".67">
          <stop stop-color="#dcf9ff" stop-opacity="0"/><stop offset=".13" stop-color="#84d7ff"/><stop offset=".27" stop-color="#2763ec"/>
          <stop offset=".53" stop-color="#452cdc"/><stop offset=".9" stop-color="#6f87fb" stop-opacity=".08"/>
        </linearGradient>
        <linearGradient id="dawn-c" x2=".42" y2="1">
          <stop stop-color="#416dfc"/><stop offset=".36" stop-color="#c8f8ff"/><stop offset=".63" stop-color="#72c4ff"/><stop offset=".97" stop-color="#396efa"/>
        </linearGradient>
      </defs>
      <g class="crest">
        <path :d="a[0]+' L1470 1370H-150Z'" fill="url(#dawn-a)"/>
        <path v-for="(line,i) in a" :key="i" :d="line" stroke="url(#dawn-line)" :opacity=".95-.76*i/a.length" fill="none" stroke-width=".84"/>
      </g>
      <g class="fold">
        <path :d="b[0]+' L-145 1200H1660Z'" fill="url(#dawn-b)"/>
        <path v-for="(line,i) in b" :key="i" :d="line" stroke="url(#dawn-line)" :opacity=".9-.71*i/b.length" fill="none" stroke-width=".88"/>
      </g>
      <g class="tide">
        <path :d="c[0]+' L1630 1300H-165Z'" fill="url(#dawn-c)" opacity=".45"/>
        <path v-for="(line,i) in c" :key="i" :d="line" stroke="#e5feff" :opacity=".86-.71*i/c.length" fill="none" stroke-width=".65"/>
      </g>
    </svg>
    </div>
    <div class="paper"></div>
  </div>
</template>
<style scoped>
.parallax{position:absolute;inset:-13px;transition:transform 1.8s cubic-bezier(.16,.7,.23,1)}
.wash{position:absolute;inset:0;opacity:0;transition:opacity .7s;background:radial-gradient(ellipse 39% 46% at 9% 59%,var(--tone,#91bbff),transparent 97%),radial-gradient(ellipse 38% 44% at 96% 32%,var(--tone,#91bbff),transparent 97%)}
.wash.lit{opacity:.28}
@media(prefers-reduced-motion:reduce){.parallax,.wash{transition:none}}
.field,.paper,.mist,.field svg{position:absolute;inset:0;pointer-events:none}
.field{overflow:hidden;isolation:isolate;background:var(--dawn,#f7faff);--edge:#6587f2;--cold:#9acfff}
.mist{background:radial-gradient(ellipse 51% 50% at 50% 37%,var(--dawn,#f7faff) 12%,transparent 96%),
 radial-gradient(ellipse 60% 80% at -16% 81%,var(--edge),transparent 92%),
 radial-gradient(ellipse 60% 64% at 106% 50%,var(--cold),transparent 91%),
 radial-gradient(ellipse 88% 32% at 58% 118%,#99bcff 12%,transparent 100%)}
.field svg{width:100%;height:100%;overflow:visible;mask-image:radial-gradient(ellipse 45% 43% at 50% 40%,transparent 5%,#000 99%)}
.paper{opacity:.19;background-image:radial-gradient(#47608b 0.72px,transparent .84px);background-size:21px 21px;mask-image:radial-gradient(ellipse at center,transparent 15%,#000 84%)}
.crest,.fold,.tide{transform-origin:50% 90%}
.crest{animation:drift 17s ease-in-out -5s infinite alternate}
.fold{animation:rise 14s ease-in-out -1s infinite alternate}
.tide{animation:drift 22s ease-in-out -8s infinite alternate-reverse}
@keyframes rise{from{transform:translate3d(-1%,-.6%,0) scale(1.05,1) rotate(-1deg)}to{transform:translate3d(1%,3%,0) scale(1.02,.88) rotate(2deg)}}
@keyframes drift{from{transform:translate3d(1%,3%,0) scale(1.04,.91) rotate(-2deg)}to{transform:translate3d(-2%,-1.8%,0) scale(1.07,1.12) rotate(1deg)}}
@media(max-aspect-ratio:1/1){.field svg{inset:auto -28% 0;width:156%;height:77%}.paper{opacity:.115}}
@media(prefers-reduced-motion:reduce){.crest,.fold,.tide{animation:none}}
:global(:root[data-theme="dark"] .quick-create .field){--dawn:#080f1b;--cold:#123058;--edge:#112b74}
</style>
