<script setup lang="ts">
import { computed } from "vue";
import {keyPosition,dialLight,type LightAngles} from "@bluedraft/viewer/creationLights.ts";

const props=defineProps<{angles:LightAngles;changed:boolean;left:boolean}>();
const emit=defineEmits<{adjust:[LightAngles];reset:[]}>();
const pos=computed(()=>keyPosition(props.angles));
function point(e:PointerEvent){
  const disc=e.currentTarget as HTMLElement;
  if(e.type==="pointerdown"){
    if(!e.isPrimary||e.button!==0)return;
    disc.setPointerCapture(e.pointerId);
  }else if(!disc.hasPointerCapture(e.pointerId))return;
  const r=disc.getBoundingClientRect();
  emit("adjust",dialLight((e.clientX-r.left)*2/r.width-1,(e.clientY-r.top)*2/r.height-1,props.angles.az));
}
function keys(e:KeyboardEvent){
  let {az,elevation}=props.angles;
  if(e.key==="Home"){emit("reset");e.preventDefault();return}
  const step=e.shiftKey?15:5;
  if(e.key==="ArrowLeft")az-=step;
  else if(e.key==="ArrowRight")az+=step;
  else if(e.key==="ArrowUp")elevation+=step;
  else if(e.key==="ArrowDown")elevation-=step;
  else return;
  e.preventDefault();
  emit("adjust",{az:(az+540)%360-180,elevation:Math.min(90,Math.max(4,elevation))});
}
</script>
<template>
  <aside class="light" :class="{left}" aria-label="Preview lighting">
    <div class="dial" role="slider" tabindex="0" aria-label="Key light. Left and right rotate, up and down change height. Home resets."
      :aria-valuenow="angles.az" aria-valuemin="-180" aria-valuemax="180" :aria-valuetext="angles.az+'° around, '+angles.elevation+'° high'"
      @keydown="keys" @pointerdown="point" @pointermove="point">
      <svg viewBox="-60 -60 120 120" width="100%" height="100%" aria-hidden="true">
        <circle r="59" stroke="#34699d" stroke-opacity=".42" fill="#e2ebf57d"/>
        <circle v-for="radius of [20,40]" :key="radius" :r="radius" stroke="#5481ae8c" stroke-width=".65" stroke-dasharray="1 3" fill="none"/>
        <path d="M0 -59 V59 M-59 0 H59" stroke="#5481ae5c" stroke-width=".7"/>
        <line v-for="i of 36" :key="i" :transform="'rotate('+10*i+')'" y1="-59" :y2="i%3===0?-53:-56.5" stroke="#34699d" stroke-width="1"/>
        <path :d="'M0 0 L'+(-pos.x*43)+' '+(-pos.y*43)" stroke="#19375644" stroke-width="9" stroke-linecap="round"/>
        <line :x2="pos.x*59" :y2="pos.y*59" stroke="#d98a1b" stroke-width="1.6"/>
        <circle r="4.5" fill="#f2f8ff" stroke="#315778"/>
        <circle :cx="pos.x*59" :cy="pos.y*59" class="sun" r="7" fill="#ffb532" stroke="#fff" stroke-width="2"/>
      </svg>
    </div>
    <div class="caption"><strong>Drag the light</strong><span>{{angles.az}}° · {{angles.elevation}}° high</span></div>
    <button v-if="changed" @click="emit('reset')">Reset light</button>
  </aside>
</template>
<style scoped>
.light{position:absolute;top:48%;right:4%;transform:translateY(-50%);display:flex;align-items:center;flex-direction:column;gap:16px;color:#224766;pointer-events:none;min-width:130px}
.left{right:auto;left:4%}
.dial{border-radius:50%;width:clamp(98px,10cqw,150px);aspect-ratio:1;cursor:grab;background:#fff9;touch-action:none;pointer-events:auto;box-shadow:0 5px 24px #1239660c}
.dial:active{cursor:grabbing}
.dial:focus-visible{outline:3px solid #1776ff;outline-offset:6px}
.dial svg{overflow:visible;display:block}
.sun{filter:drop-shadow(0 0 3px #ffa62eaa)}
.caption{display:grid;text-align:center;font-size:13px;gap:3px;text-shadow:0 0 6px white}
strong{font-weight:600}
span{font-size:12px;color:#506a83;font-variant-numeric:tabular-nums}
.light{padding-bottom:53px;box-sizing:content-box;top:51%}
button{font-size:13px;border:1px solid #a7bacc;border-radius:10px;color:#183e65;background:#ffffffe0;padding:9px 12px;cursor:pointer;pointer-events:auto;position:absolute;bottom:5px}
button:hover{color:white;background:#193d61}
@container (max-width:960px) or (max-height:470px){
 .light,.light.left{padding-bottom:0;top:auto;bottom:6px;right:4%;left:auto;transform:none;gap:12px;flex-direction:row;min-width:0}
 .dial{width:76px}
 .caption{display:none}
 button{position:static;order:-1;font-size:12px;padding:10px}
}
@container (max-height:280px){
 .light,.light.left{bottom:0;right:2%;flex-direction:column;gap:6px}
 .dial{width:61px}button{order:1;padding:7px 9px}
}

@container (max-width:960px) and (min-height:300px){
 .light:not(:has(button)) .caption{display:flex;order:-1;padding:5px 8px;background:#f8fbffe6;border-radius:10px;font-size:12px}
 .light:not(:has(button)) .caption span{display:none}
 .light:not(:has(button)){gap:5px}
}
</style>
