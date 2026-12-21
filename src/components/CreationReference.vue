<script setup lang="ts">
import {computed,ref,watch,nextTick,onBeforeUnmount} from "vue";
import {pinned,checkedBytes,type Pin} from "../utils/creationTrack"
const props=defineProps<{projectId:string;swatches?:Array<Pin & {name:string}>;source:string; inventory?:Inventory; at:number; previous:number}>();
const surfaces=ref<{url:string;name:string}[]>([]);
const cache=new Map<string,string>();
watch(()=>props.swatches,async (swatches,_old,invalidate)=>{
  const worker=new AbortController();
  invalidate(()=>worker.abort());
  if(!swatches?.length){surfaces.value=[];return}
  const current=await Promise.all(swatches.slice(0,12).map(async sample=>{
    const a=pinned(props.projectId,sample,"plate");
    if(!a)return;
    let url=cache.get(sample.hash);
    if(!url){
      try {
        const bytes=await checkedBytes(a,worker.signal);
        if(worker.signal.aborted)return;
        url=cache.get(sample.hash)??URL.createObjectURL(new Blob([bytes]));
        cache.set(sample.hash,url);
      }catch{return}
    }
    return {url,name:sample.name.replaceAll("_"," ")};
  }));
  if(!worker.signal.aborted)surfaces.value=current.filter(s=>!!s);
},{immediate:true});
onBeforeUnmount(()=>{for(const u of cache.values())URL.revokeObjectURL(u)});
interface Inventory {source_dimensions?:number[];items?:{label:string;id:string;region:string}[]}
const photo=ref<HTMLImageElement>(),edges=ref<HTMLCanvasElement>();
const width=ref(1),height=ref(1), selected=ref(-1);
const regions=computed(()=>{
  const [w,h]=props.inventory?.source_dimensions||[];
  if(w!==width.value||h!==height.value)return [];
  return (props.inventory?.items||[]).flatMap((item,i)=>{
    if(!item||typeof item.id!=="string"||typeof item.region!=="string")return [];
    const m=/\[(\d+)\.\.(\d+),\s*(\d+)\.\.(\d+)\]/.exec(item.region);
    if(!m)return [];
    const [x,r,y,b]=m.slice(1).map(Number);
    if(x>=r||r>w||y>=b||b>h)return [];
    return [{x,y,w:r-x,h:b-y,id:i+1,name:item.id.replace(/_/g," "),label:item.label}];
  });
});
const visible=computed(()=>regions.value.slice(0,Math.ceil(props.previous+(regions.value.length-props.previous)*Math.min(1,props.at*1.2))));
const current=computed(()=>visible.value[selected.value]||visible.value.at(-1));
const cards=computed(()=>visible.value.slice(-4).reverse());
const format=(i:number)=>String(i).padStart(2,"0");
let pixels:Uint8ClampedArray|undefined;
function imageReady(){
  const im=photo.value;if(!im)return;
  width.value=im.naturalWidth;height.value=im.naturalHeight;
  nextTick(trace);
}
function readPixels(){
  const im=photo.value;
  if(!im?.complete||!im.naturalWidth)return;
  // A synchronous readback from a GPU canvas stalls behind any in-flight
  // rendering. Read the small CPU copy only when a region needs its edges.
  const c=document.createElement("canvas");
  const sc=Math.min(1,1400/Math.max(width.value,height.value));
  c.width=width.value*sc;c.height=height.value*sc;
  const g=c.getContext("2d",{willReadFrequently:true})!;
  g.drawImage(im,0,0,c.width,c.height);
  pixels=g.getImageData(0,0,c.width,c.height).data;
}
function trace(){
  const c=edges.value;if(!c)return;
  const sc=Math.min(1,1400/Math.max(width.value,height.value));
  c.width=width.value*sc;c.height=height.value*sc;
  const ctx=c.getContext("2d")!, item=current.value;
  if(!item)return;
  if(!pixels)readPixels();
  if(!pixels)return;
  const a=ctx.createImageData(c.width,c.height);
  const x0=Math.max(1,Math.floor(item.x*sc)),y0=Math.max(1,Math.floor(item.y*sc));
  const luma=(i:number)=>pixels![i]*.21+pixels![i+1]*.72+pixels![i+2]*.07;
  for(let y=y0;y<Math.min(c.height-1,(item.y+item.h)*sc);y++)
    for(let x=x0;x<Math.min(c.width-1,(item.x+item.w)*sc);x++){
      const i=(y*c.width+x)*4;
      const d=Math.abs(luma(i-4)-luma(i+4))+Math.abs(luma(i-c.width*4)-luma(i+c.width*4));
      if(d>54){a.data[i]=105;a.data[i+1]=255;a.data[i+2]=241;a.data[i+3]=235}
    }
  ctx.putImageData(a,0,0);
}
watch(current,trace);
watch(()=>props.source,()=>{pixels=undefined;selected.value=-1});
</script>
<template>
  <div class="sources">
    <div class="sheet">
      <div class="sheet-inner" :style="{'--ratio':width/height}">
        <img :src="source" ref="photo" @load="imageReady" alt="Source reference"/>
        <canvas ref="edges"/>
        <svg :viewBox="'0 0 '+width+' '+height" v-if="width>1" aria-label="Observed reference regions">
          <g v-for="(r,i) in visible" :key="r.id" @click="selected=i">
            <rect :x="r.x" :y="r.y" :width="r.w" :height="r.h" :class="{picked:current?.id===r.id}"/>
            <circle :cx="r.x+10" :cy="r.y+10" r="10" :fill="current?.id===r.id?'#9df9ea':'#f8fdff'"/>
            <text :x="r.x+10" :y="r.y+14" fill="#152744" font-size="11" font-weight="700" text-anchor="middle">{{ format(r.id) }}</text>
          </g>
        </svg>
      </div>
    </div>
    <aside>
      <div class="eyebrow">Source · {{width}} × {{height}} px</div>
      <h3>{{current?.name || "Original reference"}}</h3>
      <template v-if="current">
        <p>Crop {{format(current.id)}} &nbsp;·&nbsp; {{current.w}} × {{current.h}} px</p>
        <div class="samples"><button v-for="r of cards" :key="r.id" :aria-label="r.name" @click="selected=regions.indexOf(r)">
          <svg :viewBox="[r.x,r.y,r.w,r.h].join(' ')" preserveAspectRatio="xMidYMid slice">
            <image :href="source" :width="width" :height="height"/>
          </svg><span>{{format(r.id)}}</span>
        </button></div>
        <p class="explain">Observed edges · {{visible.length}} regions<br/>Physical scale inferred unless measured</p>
      </template>
      <p v-else>Source image · no registered regions yet</p>
      <div v-if="surfaces.length" class="plates">
        <div class="eyebrow">Prepared surfaces</div>
        <div class="samples-row"><img v-for="s in surfaces" :key="s.name" :src="s.url" :alt="s.name" :title="s.name"/></div>
      </div>
    </aside>
  </div>
</template>
<style scoped>
.sources{position:absolute;inset:0;display:flex;gap:clamp(18px,4vw,70px);align-items:center;justify-content:center;container-type:size}
.sheet{height:100%;width:fit-content;max-width:64%;display:flex;align-items:center;justify-content:center}
.sheet-inner{position:relative;width:min(64cqw,100cqh * var(--ratio));aspect-ratio:var(--ratio);box-shadow:0 10px 55px #08172e55}
.sheet-inner>*{position:absolute;inset:0;width:100%;height:100%}
.sheet-inner rect{stroke:#fff9;fill:transparent;stroke-width:1;stroke-dasharray:5 4;cursor:pointer;vector-effect:non-scaling-stroke}
.sheet-inner rect.picked{stroke:#96ffec;stroke-width:2;stroke-dasharray:none;fill:#85fcf619}
aside{width:clamp(165px,24cqw,310px);text-align:left}
h3{font-size:clamp(18px,2.3cqw,32px);line-height:1.15;letter-spacing:-.03em;margin:14px 0;color:#f5faff;text-wrap:balance}
h3::first-letter{text-transform:uppercase}
.eyebrow{font:600 11px ui-monospace,monospace;color:#a4deed;letter-spacing:.07em;text-transform:uppercase}
p{color:#bdcee2;font-size:13px;line-height:1.55}
.samples{display:grid;grid-template-columns:repeat(2,1fr);gap:6px;margin-top:18px}
.samples button{height:min(15cqh,110px);padding:0;overflow:hidden;border:1px solid #ffffff42;border-radius:6px;cursor:pointer;position:relative;background:#273b56}
.samples svg{display:block;width:100%;height:100%}
.samples span{position:absolute;top:5px;left:5px;background:#102846cb;color:white;font:bold 11px monospace;padding:3px 5px;border-radius:3px}
.samples-row{display:flex;gap:3px;margin-top:7px}
.samples-row img{width:0;min-width:0;max-width:38px;flex:1;height:clamp(17px,4.5cqh,36px);border-radius:4px;object-fit:cover}
@container (max-height:520px){.plates{display:none}}
@container (max-width:600px){.samples-row{gap:1px}.plates .eyebrow{font-size:8px}.samples-row img{border-radius:1px}.sources{gap:10px}aside{width:30cqw}.sheet-inner{width:min(59cqw,96cqh * var(--ratio))}.samples{grid-template-columns:1fr}.samples button:nth-child(n+3){display:none}h3{font-size:15px}.eyebrow,p{font-size:10px}.explain{line-height:1.25}}
@container (max-height:350px){.samples,.explain{display:none}}
</style>
