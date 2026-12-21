<script setup lang="ts">
// These diagrams explain the selected guide. There is deliberately no
// relationship to build percentage or to the shape of the output model.
import {computed,onBeforeUnmount,onMounted,ref,useId,watch} from "vue";
const props=defineProps<{topic:string;photo?:string;play:boolean}>();
const emit=defineEmits<{interact:[]}>();
const id="diagram-"+useId();
const at=ref(.57);
const stopped=ref(false);
const reduced=matchMedia("(prefers-reduced-motion: reduce)");
let frame=0, origin=0;
function move(t:number){
  if(!origin)origin=t;
  if(!stopped.value && props.play && !reduced.matches && !document.hidden){
    at.value=.5-.5*Math.cos(.5+(t-origin)*Math.PI/3150);
    frame=requestAnimationFrame(move);
  }
}
function sync(){
  cancelAnimationFrame(frame);origin=0;
  if(!stopped.value && props.play && !reduced.matches && !document.hidden)frame=requestAnimationFrame(move);
}
watch([stopped,()=>props.play],sync);
onMounted(()=>{sync();reduced.addEventListener("change",sync);document.addEventListener("visibilitychange",sync)});
onBeforeUnmount(()=>{
  cancelAnimationFrame(frame);reduced.removeEventListener("change",sync);document.removeEventListener("visibilitychange",sync);
});
function scrub(){stopped.value=true;emit("interact")}
const label=computed(()=>({
  reference:"Inspect the photo", placement:"Assemble the layers",movement:"Swing the joint",
  travel:"Move the carrier",foliage:"Spread the leaves",
  formed:"Turn the profile",realtime:"Change the facet count",finishes:"Move the light",print:"Place the graphic",
  fabrication:"Test the fit",shot:"Frame the subject",revise:"Change the radius"
} as Record<string,string>)[props.topic]||"Explore");
const angle=computed(()=>25+97*at.value);
const num=(n:number)=>+n.toFixed(2);
const lensX=computed(()=>165+122*at.value);
const lensY=computed(()=>108+108*at.value);
const profile=computed(()=>{
  const n=props.topic==="realtime"?4+Math.round(25*at.value):32;
  const turn=props.topic==="formed" ? .04+at.value*.96 : 1;
  // A surface of revolution, with a face-on and an oblique silhouette.
  const point=(i:number,j:number)=>{
    const a=2*Math.PI*i/n, v=j/16;
    const r=52+45*Math.sin(Math.PI*v)**.72+12*Math.cos(v*2*Math.PI+.6)-18*Math.sin(v*2*Math.PI);
    return [num(257+r*Math.cos(a)),num(55+216*v+.25*r*Math.sin(a))].join(",");
  };
  const line=(count:number,fn:(i:number)=>string)=>"M"+Array.from({length:count+1},(_,i)=>fn(i)).join("L");
  const angular=Math.max(1,Math.round(n*turn));
  const contours=Array.from({length:17},(_,j)=>line(angular,i=>point(i,j))).join("");
  const sides=Array.from({length:angular+1},(_,i)=>line(16,j=>point(i,j))).join("");
  return {contours,sides,last:line(16,j=>point(angular,j)),first:line(16,j=>point(0,j))};
});
</script>

<template>
  <div class="plate">
    <svg viewBox="0 0 512 336" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <defs>
        <pattern :id="id+'h'" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
          <path d="M1 0V10" stroke="#94d5ff" stroke-width="2" opacity=".43"/>
        </pattern>
        <linearGradient :id="id+'g'" x1="0" x2="1" y2=".28">
          <stop stop-color="#48c6fe" stop-opacity=".32"/>
          <stop offset="1" stop-color="#42adff" stop-opacity=".03"/>
        </linearGradient>
        <radialGradient :id="id+'s'" :cx=".22+at*.56" cy=".27" r=".76">
          <stop stop-color="#e4f5ff"/><stop offset=".2" stop-color="#83c7f6"/>
          <stop offset=".63" stop-color="#357bb4"/><stop offset=".94" stop-color="#163653"/><stop offset="1" stop-color="#509dcc"/>
        </radialGradient>
        <clipPath :id="id+'c'"><circle cx="381" cy="163" r="100"/></clipPath>
        <clipPath :id="id+'d'"><circle cx="252" cy="173" r="114"/></clipPath>
        <path :id="id+'t'" d="M-12 0H12M0-12V12"/>
      </defs>
      <g class="thin">
        <use v-for="(p,i) in [[28,24],[484,24],[28,312],[484,312]]" :key="i" :href="'#'+id+'t'" :x="p[0]" :y="p[1]"/>
        <path d="M28 65V274 M484 65V274 M68 24H444 M68 312H444" stroke-dasharray="1 9"/>
      </g>

      <g v-if="topic==='reference' && photo">
        <image :href="photo" x="84" y="38" width="230" height="260" preserveAspectRatio="xMidYMid slice"/>
        <path v-for="n in [1,2]" :key="n" :d="'M84 '+(38+n*260/3)+'h230M'+(84+n*230/3)+' 38v260'" stroke="#fff" opacity=".53"/>
        <path class="fine" d="M84 38H314V298H84Z"/>
        <path class="line" :d="'M'+lensX+' '+(lensY-33)+' L381 63 M'+lensX+' '+(lensY+33)+' L381 263'"/>
        <circle :cx="lensX" :cy="lensY" r="33" class="accent"/>
        <g :clip-path="'url(#'+id+'c)'">
          <image :href="photo" :x="381+3*(84-lensX)" :y="163+3*(38-lensY)" width="690" height="780" preserveAspectRatio="xMidYMid slice"/>
        </g>
        <circle cx="381" cy="163" r="100" class="line"/>
        <circle cx="381" cy="163" r="107" class="thin" stroke-dasharray="2 5"/>
      </g>

      <g v-else-if="topic==='placement' || topic==='fabrication'">
        <g v-if="topic==='placement'">
          <path class="thin" d="M42 229L257 134L470 229L255 324Z M256 8V309 M94 160V234 M418 160V234" stroke-dasharray="5 6"/>
          <path class="line" d="M94 229L256 158L418 229V247L256 318L94 247Z M94 229L256 300L418 229M256 300V318" :fill="'url(#'+id+'g)'"/>
          <ellipse cx="256" cy="229" rx="83" ry="35" class="fine" stroke-dasharray="3 7"/>
          <g :transform="'translate(0,'+(52*at-52)+')'">
            <path class="line" :fill="'url(#'+id+'h)'" d="M183 205V229A73 30 0 0 0 329 229V205"/>
            <ellipse cx="256" cy="205" rx="73" ry="30" fill="#134168" class="line"/>
            <ellipse cx="256" cy="205" rx="30" ry="12" class="fine"/>
            <path class="thin" d="M183 205L183 110M329 205V110" stroke-dasharray="4 7"/>
          </g>
          <g :transform="'translate(0,'+(94*at-94)+')'">
            <path class="mint" fill="#113450" d="M226 149V205A30 12 0 0 0 286 205V149"/>
            <path class="line" :fill="'url(#'+id+'g)'" d="M153 131V149A103 42 0 0 0 359 149V131"/>
            <ellipse cx="256" cy="131" rx="103" ry="42" fill="#15476f" class="line"/>
            <ellipse cx="256" cy="131" rx="82" ry="33" class="fine"/>
            <use :href="'#'+id+'t'" x="256" y="131" class="mint"/>
            <circle cx="256" cy="131" r="4" fill="#8efae3"/>
          </g>
        </g>
        <g v-else>
          <path class="thin" d="M60 167H455M281 29V294" stroke-dasharray="12 4 2 4"/>
          <path class="line" :fill="'url(#'+id+'h)'" d="M214 61H397V94H425V128H214Z M214 273H397V240H425V206H214Z"/>
          <path class="mint" :transform="'translate('+(120*at)+',0)'" d="M42 104H89V137H270L283 147V187L270 197H89V230H42Z M89 137V197" :fill="'url(#'+id+'g)'"/>
          <path class="fine" d="M425 128H464M425 206H464M452 128V206M446 140L452 128L458 140M446 194L452 206L458 194"/>
          <path class="accent" d="M220 132H261M220 202H261"/>
        </g>
      </g>

      <g v-else-if="topic==='travel'">
        <path class="thin" stroke-dasharray="7 7" d="M140 74V280M322 74V280M231 30V320"/>
        <path d="M118 276H344V300H118Z" :fill="'url(#'+id+'h)'" class="line"/>
        <path class="line" fill="#143b5f" d="M130 276V100Q140 89 150 100V276ZM312 276V100Q322 89 332 100V276Z"/>
        <path class="thin" stroke-dasharray="5 5" d="M96 276V230H366V276"/>
        <path class="mint" d="M378 96H424M401 96V276M378 276H424M395 105L401 96L407 105M395 267L401 276L407 267"/>
        <g :transform="'translate(0,'+num(-180*at)+')'">
          <path class="line" fill="#174166" d="M100 230H362V276H100Z"/>
          <path v-for="x in [140,322]" :key="x" class="mint" :d="'M'+(x-21)+' 230v46h42v-46Z'" :fill="'url(#'+id+'g)'"/>
          <path class="fine" d="M185 253H277M185 260H277"/>
          <circle v-for="x in [140,322]" :key="x" class="line" fill="#164e72" :cx="x" cy="253" r="10"/>
          <path class="accent" d="M378 276H412M420 267L410 276L420 285"/>
        </g>
      </g>
      <g v-else-if="topic==='foliage'">
        <path class="thin" stroke-dasharray="6 7" d="M88 140H424M256 20V316M136 240H376"/>
        <path class="line" d="M250 306Q264 180 256 96M256 306Q266 200 256 96"/>
        <g v-for="(leaf,i) in [[-1,259,104,44],[1,232,132,48],[-1,183,141,26],[1,148,126,19],[-1,113,86,8],[1,99,76,-6]]"
          :key="i" :transform="'translate('+(i<2?258:256)+' '+leaf[1]+') scale('+leaf[0]+' 1) rotate('+num(leaf[3]+at*(26-i))+') scale('+leaf[2]/138+')'">
          <path d="M0 0V-29" class="mint"/>
          <path class="line" :fill="'url(#'+id+'g)'" d="M0-29C-33-39-43-85 0-138C-4-118 70-70 0-29Z"/>
          <path class="mint" fill="#78e1be22" d="M0-29Q15-80 0-138Q-34-73 0-29Z"/>
          <path class="fine" d="M1-40L-24-70M5-58L-23-89M6-78L-12-103M2-46L26-69M6-66L24-90M5-85L14-106"/>
          <circle r="4.5" class="accent" fill="#172d44"/>
        </g>
      </g>
      <g v-else-if="topic==='movement'">
        <path class="thin" d="M48 252H462 M192 311V16 M84 76L336 279 M124 285L374 117" stroke-dasharray="10 6 2 6"/>
        <path class="line" :fill="'url(#'+id+'h)'" d="M66 297V274H155L164 242Q192 196 220 242L229 274H312V297Z"/>
        <path class="thin" d="M92 90A190 190 0 0 1 364 172"/>
        <g v-for="n in 27" :key="n" :transform="'rotate('+(-124+n*4)+' 192 252)'">
          <path :d="'M383 252h'+(n%5===0?15:6)" class="fine"/>
        </g>
        <path class="mint" :d="'M364 172 A190 190 0 0 0 '+(192+190*Math.cos(angle*Math.PI/180))+' '+(252-190*Math.sin(angle*Math.PI/180))"/>
        <g :transform="'rotate('+(-angle)+' 192 252)'">
          <path d="M191 227L362 234A18 18 0 1 1 362 270L191 277A25 25 0 1 1 191 227Z" class="line" fill="#103357"/>
          <path d="M234 245H326A7 7 0 1 1 326 259H234A7 7 0 1 1 234 245Z" class="fine" fill="#1f5f91"/>
          <path d="M115 252H399" class="thin" stroke-dasharray="8 4"/>
          <circle cx="362" cy="252" r="10" class="accent"/><circle cx="362" cy="252" r="3" fill="#ffc872"/>
        </g>
        <circle cx="192" cy="252" r="15" class="mint"/><use :href="'#'+id+'t'" class="mint" x="192" y="252"/>
        <g class="number" transform="translate(384 240)"><text text-anchor="middle">{{Math.round(angle)}}°</text></g>
      </g>

      <g v-else-if="topic==='formed'||topic==='realtime'">
        <path class="thin" d="M257 7V315 M113 55H404 M113 271H404" stroke-dasharray="9 4 2 4"/>
        <path :d="profile.sides" class="thin"/><path :d="profile.contours" class="fine"/>
        <path :d="profile.first" class="line"/><path :d="profile.last" class="mint"/>
        <path d="M127 55V271 M121 61L133 49 M121 277L133 265" class="fine"/>
        <path d="M213 293 Q253 310 301 293 L295 301 M301 293L291 291" class="accent"/>
      </g>

      <g v-else-if="topic==='finishes'">
        <path class="thin" d="M77 173H430 M252 24V312" stroke-dasharray="9 4 2 4"/>
        <circle cx="252" cy="173" r="124" class="thin" stroke-dasharray="1 6"/>
        <circle cx="252" cy="173" r="114" :fill="'url(#'+id+'s)'" class="line"/>
        <g :clip-path="'url(#'+id+'d)'">
          <path v-for="n in 16" :key="n" :d="'M'+(50+n*19)+' 44 C'+(8+n*22)+' 154 '+(130+n*10)+' 218 '+(26+n*25)+' 302'" stroke="#0c3555" stroke-width="4" opacity=".26"/>
          <ellipse :cx="185+125*at" cy="109" rx="37" ry="19" fill="#f5fcff" opacity=".7" :transform="'rotate('+(-27+54*at)+' '+(185+125*at)+' 109)'"/>
        </g>
        <g :transform="'rotate('+(-58+116*at)+' 252 173)'">
          <circle cx="252" cy="32" r="6" fill="#ffe39c"/><path d="M241 43L235 51 M263 43L269 51 M252 42V48" class="accent"/>
        </g>
      </g>

      <g v-else>
        <g :transform="topic==='shot'?'translate('+(at*92-46)+',0)':''">
          <rect x="136" y="56" width="240" height="224" :rx="topic==='revise'?8+at*81:28" class="line" :fill="'url(#'+id+'g)'"/>
          <circle cx="256" cy="166" r="80" class="thin" stroke-dasharray="3 5"/>
          <g :transform="'translate(256 166) scale('+(topic==='print' ? .48+.52*at : 1)+')'">
            <ellipse v-for="n in 12" :key="n" cx="0" cy="-34" rx="18" ry="35" class="mint" :transform="'rotate('+n*30+')'"/>
          </g>
          <use v-for="(p,i) in [[114,166],[398,166],[256,34],[256,302]]" :key="i" :href="'#'+id+'t'" :x="p[0]" :y="p[1]" class="fine"/>
        </g>
        <rect v-if="topic==='revise'" x="136" y="56" width="240" height="224" rx="8" class="fine" stroke-dasharray="4 5"/>
        <path v-if="topic==='shot'" class="accent" d="M33 102V43H98 M414 43H479V102 M33 234V293H98 M414 293H479V234"/>
        <path v-else class="thin" d="M78 166H434 M256 20V316" stroke-dasharray="6 6"/>
      </g>
    </svg>
    <label>{{topic==='reference'&&photo?"Photo detail":"Example"}}<span>·</span>{{label}}
      <input :aria-label="label" type="range" min="0" max="1" step=".01" v-model.number="at" @pointerdown="scrub" @input="scrub" @keydown="scrub"/>
    </label>
  </div>
</template>

<style scoped>
.plate{display:flex;flex-direction:column;justify-content:center;align-items:center;align-self:stretch;width:52%;min-width:0;min-height:0}
.plate svg{overflow:visible;width:100%;min-width:0;min-height:0;max-height:calc(100% - 60px);aspect-ratio:512/336}
.line,.thin,.fine,.mint,.accent{stroke:#e4f6ff;stroke-width:2}
.fine{stroke:#a6daff;stroke-width:1.35}.thin{stroke:#79bffb;stroke-width:1;opacity:.52}
.mint{stroke:#7ffae0;stroke-width:2.5}.accent{stroke:#ffcf89;stroke-width:2.5}
.number{fill:#e3f5ff;font:21px ui-monospace,monospace}
label{display:flex;gap:7px;align-items:center;justify-content:center;font-size:clamp(12px,1.13cqw,16px);font-weight:500;flex-wrap:wrap;color:#c6e8ff;line-height:1.3}
label span{color:#79dac8}input{accent-color:#94f8e5;touch-action:pan-y;margin:0;cursor:ew-resize;height:40px;width:min(36%,148px)}
@container(max-width:695px) and (min-height:406px), (max-width:460px){
  .plate{width:100%;height:55%}label{gap:5px;font-size:12px}input{width:29%}
}
@container(max-height:310px){.plate svg{max-height:calc(100% - 35px)}input{height:28px;width:25%}label{font-size:11px;gap:4px}}
@container (max-width:460px) and (max-height:450px){
  .plate{flex:1;height:auto;overflow:hidden}
  .plate svg{max-height:calc(100% - 38px)}
  label{width:100%;display:flex;flex-wrap:nowrap;gap:4px;white-space:nowrap;font-size:11px}
  input{height:36px;width:auto;min-width:40px;max-width:26%;flex:1}
}
</style>

