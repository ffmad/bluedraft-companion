<script setup lang="ts">
// A paper study, independent of the WebGPU device. Draw measured stations
// and dimensions, never a fabricated mesh or a simulated completion meter.
import { computed, ref, watch, watchEffect } from "vue";
import type { SolvedBlueprint } from "../types";
import {tr} from "../i18n";

const props=defineProps<{
  title:string; plan?:SolvedBlueprint|null; photo?:string; playing:boolean;
  time?:string|null; live:boolean; playhead?:number;
}>();
const now=ref(Date.now());
const liveIndex=ref(0);
const clocked=computed(()=>props.playhead!==undefined);
const age=computed(()=>Math.floor((now.value-Date.parse(props.time||""))/60000));
const fmt=(v:number)=>Number(v.toFixed(2));
const sheet=computed(()=>{
  const p=props.plan, box=p?.envelope?.aabb;
  if(!p||!box||![box.min,box.max].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)))return;
  const [w,h,d]=box.max.map((v,i)=>v-box.min[i]);
  if(!(w>0&&h>0&&d>=0))return;
  const scale=342/Math.max(w,h);
  const x=(n:number)=>fmt((n-(box.min[0]+w/2))*scale);
  const y=(n:number)=>fmt(((box.min[1]+h/2)-n)*scale);
  // Project the solved bounds, including rotated parts. The receding lines
  // give the active footprint depth, without inventing its final silhouette.
  const parts=(p.parts||[]).filter(a=>a.pos?.length===3 && a.size?.length===3 &&
    a.pos.every(Number.isFinite)&&a.size.every(n=>Number.isFinite(n)&&n>=0)).slice(0,48).map(a=>{
      const b=a.aabb;
      const measured=b?.max?.length===3 && b.min?.length===3 &&
        b.max.every((v,i)=>Number.isFinite(v-b.min[i])&&v>=b.min[i]);
      const [width,height,depth]=(measured?b.max.map((v,i)=>v-b.min[i]):a.size).map(v=>fmt(v*scale));
      const offset=fmt(Math.min(42,depth*.48));
      const disc=width>0 && ((p.vars?.Diameter===a.size[0] && height>=width) || (a.shape==="cylinder" && width===height));
      const left=-width/2,top=-height/2,right=width/2,bottom=height/2;
      const face=disc?'M'+left+' 0a'+right+' '+right+' 0 1 0 '+width+' 0a'+right+' '+right+' 0 1 0 '+(-width)+' 0Z':
        'M'+left+' '+top+'h'+width+'v'+height+'h'+(-width)+'Z';
      const anchors=disc?[[left*.6,left*.8],[right*.6,right*.8]]:[[left,top],[right,top],[right,bottom]];
      return {id:a.id,label:a.label||a.id,x:x(measured?(b.min[0]+b.max[0])/2:a.pos[0]),
        y:y(measured?(b.min[1]+b.max[1])/2:a.pos[1]),size:a.size.map(fmt).join(" × "),
        offset,face,sides:anchors.map(([u,v])=>'M'+u+' '+v+'l'+offset+' '+(-offset*.55)).join('')};
    });
  return {parts,units:p.units||"mm",w:fmt(w),h:fmt(h),d:fmt(d),a:fmt(w*scale/2),b:fmt(h*scale/2)};
});
// On replay, take a short tour of the layout on the same clock as the
// contour reveal. Seeking backwards reconstructs the same callout and ink.
const calloutMs=1700;
const index=computed(()=>{
  if(props.playhead===undefined)return liveIndex.value;
  return props.playhead>=calloutMs && (sheet.value?.parts.length??0)>1 ? 1 : 0;
});
const clockStyle=computed(()=>props.playhead===undefined?undefined:{
  "--clock":-props.playhead+"ms","--part-clock":-(props.playhead-index.value*calloutMs)+"ms"
});
const point=computed(()=>sheet.value?.parts[index.value]||sheet.value?.parts[0]);
watchEffect(stop=>{
  if(!props.live || !props.time)return;
  const timer=window.setInterval(()=>now.value=Date.now(),10000);
  stop(()=>clearInterval(timer));
});
watch([()=>sheet.value?.parts.length||0,()=>props.playing&&!clocked.value],([n,playing],_,stop)=>{
  if(liveIndex.value>=n)liveIndex.value=0;
  if(!playing||n<2)return;
  const timer=window.setInterval(()=>liveIndex.value=(liveIndex.value+1)%n,3400);
  stop(()=>clearInterval(timer));
},{immediate:true});
</script>
<template>
  <section class="draft" :class="{moving:playing||clocked,clocked}" :style="clockStyle">
    <div class="study">
      <svg v-if="sheet" viewBox="-250 -223 500 446" fill="none" stroke="currentColor"
           :aria-label="tr('Blueprint')+' · '+title" role="img">
        <defs>
          <pattern id="draft-hatch" width="7" height="7" patternUnits="userSpaceOnUse">
            <path d="M0 7L7 0" stroke="#7feaff" opacity=".18" stroke-width=".75"/>
          </pattern>
        </defs>
        <g class="underlay">
          <path d="M-214 0H214 M0 -189V189" stroke-dasharray="8 4 1 4"/>
          <path v-for="i in 41" :key="i" :d="'M'+((i-21)*10)+' 0v'+(i%5===1?7:3)"/>
          <circle r="186" stroke-dasharray="1 5"/>
        </g>
        <g :transform="'translate('+(-sheet.a)+' '+(-sheet.b)+')'">
          <path :d="'M0 -13v-12M'+(2*sheet.a)+' -13v-12 M0 -19h'+(2*sheet.a)+' M-12 0h-12 M-12 '+(2*sheet.b)+'h-12 M-18 0v'+(2*sheet.b)" stroke="#87cced"/>
          <path v-for="(v,i) in [0,2*sheet.a]" :key="'x'+i" :d="'M'+(v-3)+' -16l6 -6'" stroke-width="2"/>
          <path v-for="(v,i) in [0,2*sheet.b]" :key="'y'+i" :d="'M-21 '+(v+3)+'l6 -6'" stroke-width="2"/>
          <text :x="sheet.a" y="-27">{{sheet.w}} {{sheet.units}}</text>
          <text :transform="'translate(-26 '+sheet.b+') rotate(-90)'">{{sheet.h}} {{sheet.units}}</text>
        </g>
        <rect :x="-sheet.a" :y="-sheet.b" :width="2*sheet.a" :height="2*sheet.b" stroke-dasharray="4 5" opacity=".48"/>
        <g v-for="part in sheet.parts" :key="part.id" :transform="'translate('+part.x+' '+part.y+')'">
          <g v-if="point===part && part.offset" class="section" stroke="#75ffdf">
            <path :d="part.face" :transform="'translate('+part.offset+' '+(-part.offset*.55)+')'" stroke-dasharray="5 3" fill="#65eeff" fill-opacity=".07"/>
            <path :d="part.sides"/>
          </g>
          <path :d="part.face" class="outline" :class="{current:point===part}" :fill="point===part?'url(#draft-hatch)':'none'" :opacity="point===part?1:.66"/>
          <path v-if="clocked&&point===part" class="pen" :d="part.face" pathLength="1"/>
          <path d="M-6 0H6 M0 -6V6" stroke-width="1.4"/>
        </g>
        <g v-if="point" :key="point.id" :transform="'translate('+point.x+' '+point.y+')'" stroke="#7cffe0">
          <circle class="locator" r="15" stroke-width="1.3"/>
          <circle r="4" fill="#7cffe0" stroke="#124578"/>
          <path :d="'M7 0h'+(191-point.x)+'l12 -12h17'" stroke-width="1.1"/>
          <text x="0" :transform="'translate('+(217-point.x)+' -19)'">{{String(index+1).padStart(2,'0')}}</text>
        </g>
      </svg>
      <template v-else>
        <svg viewBox="-250 -223 500 446" fill="none" stroke="#8acfff" aria-hidden="true">
          <path d="M-213 0H213 M0 -193V193" opacity=".4" stroke-dasharray="10 4 1 4"/>
          <circle r="156" opacity=".4" stroke-dasharray="1 5"/>
          <circle class="current" r="147" stroke-dasharray="140 91"/>
          <path d="M-110 -86v-24h24 M86 -110h24v24 M110 86v24h-24 M-86 110h-24v-24"/>
        </svg>
        <img :class="{mark:!photo}" :src="photo||'/icons/icon-192.png?switch'" alt=""/>
      </template>
    </div>
    <div class="legend">
      <strong>{{title}}</strong>
      <span v-if="sheet">{{sheet.w}} × {{sheet.h}} × {{sheet.d}} {{sheet.units}}</span>
      <div class="component" v-if="sheet && point" :key="point.id">
        <small>{{String(index+1).padStart(2,'0')}} / {{String(sheet.parts.length).padStart(2,'0')}}</small>
        <b>{{point.label}}</b><span>{{point.size}} {{sheet.units}}</span>
      </div>
      <div class="delay" v-if="live && age>=1">{{tr('Last update')}} · {{age}} min</div>
      <slot/>
    </div>
  </section>
</template>
<style scoped>
.draft{position:absolute;inset:0;display:grid;grid-template-columns:1fr minmax(0,58%) 1fr;
  align-items:center;color:#eaf8ff;overflow:hidden;user-select:none;pointer-events:none}
.study{grid-area:1/2;position:relative;display:grid;place-items:center;height:100%;min-height:0}
.study>svg{position:absolute;height:94%;width:100%;overflow:visible}
.underlay{opacity:.32;stroke:#8acfff}
text{font:500 13px ui-monospace,monospace;text-anchor:middle;fill:#d1f3ff;paint-order:stroke;stroke:#13467c;stroke-width:4px}
.outline{stroke-width:1.5;stroke:#d9f5ff}
.current{stroke:#a8ffed;stroke-width:2;filter:drop-shadow(0 0 3px #63f6fe88)}
.section{opacity:.7}
.study img{position:absolute;max-width:84%;max-height:80%;object-fit:contain;border-radius:16px}
.study img.mark{width:min(25cqw,26cqh)}
.legend{grid-area:1/1;padding-left:3cqw;min-width:0;display:grid;gap:8px}
.legend strong,.component b{font-size:clamp(18px,2.2cqw,34px);font-weight:570;line-height:1.1;letter-spacing:-.04em;overflow-wrap:anywhere;text-wrap:balance;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.legend span,.legend small,.delay{font:500 clamp(11px,1cqw,15px)/1.4 ui-monospace,monospace;color:#b0dbfa}
.component{display:grid;gap:6px;padding-top:clamp(10px,4cqh,38px)}
.component b{font-size:clamp(15px,1.38cqw,23px);letter-spacing:-.02em}
.component small{color:#78ffdc}
.delay{color:#fff;opacity:.8}
@container creation (min-width:810px) and (min-height:540px){
 .draft{padding-block:72px 60px}
}
@container (max-width:809px) and (min-height:310px){
 .draft{grid-template-columns:100%;grid-template-rows:minmax(0,1fr) auto;gap:4px}
 .study{grid-area:1/1}
 .legend{grid-area:2/1;text-align:center;padding:0 8px 6px;gap:3px}
 .component{padding-top:4px;gap:2px;display:flex;justify-content:center;align-items:baseline;flex-wrap:wrap;column-gap:8px}
 .component span{display:none}
}
@container (max-height:309px){
 .draft{grid-template-columns:30% 70%}
 .legend strong{font-size:15px}
 .component{display:none}
}
@media(prefers-reduced-motion:no-preference){
 .moving .current{animation:trace 3.4s ease-in-out infinite;stroke-dasharray:260 14}
 .moving .section{animation:project 3.4s ease-in-out infinite}
 .moving .locator{animation:locate 1.7s ease-out infinite;transform-box:fill-box;transform-origin:center}
 .moving .component{animation:write .5s ease-out both}
 .moving .study::after{content:"";position:absolute;inset:8% 4% auto;height:15%;background:linear-gradient(transparent,#60def717 94%,#75f8fc82 99%,transparent);mask-image:linear-gradient(90deg,transparent,#000 40% 60%,transparent);animation:scan 6.8s ease-in-out infinite}
 .clocked .pen{stroke:#fff;stroke-width:2.6;stroke-dasharray:1;animation:draw .96s ease-out both}
 .clocked .section{animation-duration:1.7s}
 .clocked .current,.clocked .study::after,.clocked .locator,.clocked .section,.clocked .component,.clocked .pen{
   animation-play-state:paused;animation-delay:var(--clock)}
 .clocked .component,.clocked .pen{animation-delay:var(--part-clock)}
 @keyframes draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
 @keyframes trace{to{stroke-dashoffset:-274}}
 @keyframes project{0%,100%{opacity:.05}20%,83%{opacity:.86}}
 @keyframes locate{to{transform:scale(1.75);opacity:0}}
 @keyframes write{from{opacity:.35;translate:0 6px}}
 @keyframes scan{0%,64%,100%{transform:translateY(-70%);opacity:0}9%,44%{opacity:1}55%{transform:translateY(485%);opacity:0}}
}
</style>
