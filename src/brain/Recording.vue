<script setup lang="ts">
import {ref,onBeforeUnmount,watch} from "vue";
import type {Domain} from "@bluedraft/simulation/response.ts";
const props=defineProps<{domain:Domain; label:string}>();
const emit=defineEmits<{change:[v:any]}>();
const data=ref(""), start=ref(0), url=ref(""), player=ref<HTMLVideoElement>(), error=ref(""), scale=ref(100);
const points=ref<{t:number;x:number;y:number}[]>([]);
function parse(){
  error.value="";
  try{
    const rows=data.value.trim().split(/\r?\n/).filter(Boolean);
    const sensor=props.domain==="swing"&&/^time,angle\b/i.test(rows[0]);
    if(rows.length&&/^[a-z]/i.test(rows[0]))rows.shift();
    const values=rows.map(r=>r.trim().split(/[,;\s]+/).slice(0,2).map(Number));
    if(values.some(r=>r.length<2||r.some(x=>!Number.isFinite(x))))throw Error("Use two numeric columns.");
    const x=values.map(r=>r[0]),y=values.map(r=>r[1]);
    emit("change",values.length?{input:props.domain==="swing"?y[0]:start.value,x,y,...(sensor?{unit:"rad"}:{})}:null);
  }catch(e){emit("change",null);error.value=(e as Error).message}
}
watch([data,start],parse);
function clear(){if(url.value)URL.revokeObjectURL(url.value);url.value="";points.value=[];}
onBeforeUnmount(()=>{wave++;clear()});
let wave=0;
async function load(e:Event){
  const el=e.target as HTMLInputElement,file=el.files?.[0];el.value="";
  if(!file)return;
  const epoch=++wave;
  clear();data.value="";error.value="";emit("change",null);
  if(file.type.startsWith("video/")){url.value=URL.createObjectURL(file);return}
  if(file.size>500000){error.value="Choose a CSV under 500 KB.";return}
  try{const s=await file.text();if(epoch===wave)data.value=s}catch{error.value="Could not read recording."}
}
function scrub(step:number){
  const v=player.value;if(!v)return;
  v.pause();v.currentTime=Math.max(0,Math.min(v.duration,v.currentTime+step));
}
function updatePoints(){
  const [a,b,...trace]=points.value;
  if(!a||!b||!trace.length){data.value="";return}
  const dx=b.x-a.x,dy=b.y-a.y,dist=Math.hypot(dx,dy);
  if(dist<5||!(scale.value>0)){error.value="Pick two distinct reference points.";data.value="";return}
  data.value=trace.map(p=>{
    const v=props.domain==="swing"?Math.abs(Math.atan2(dx*(p.y-a.y)-dy*(p.x-a.x),dx*(p.x-a.x)+dy*(p.y-a.y))*180/Math.PI):
      ((p.x-trace[0].x)*dx+(p.y-trace[0].y)*dy)*scale.value/(dist*dist);
    return (p.t-trace[0].t).toFixed(5)+","+v.toFixed(5);
  }).join("\n");
}
watch(scale,updatePoints);
function mark(e:MouseEvent){
  const v=player.value;if(!v||!v.videoWidth)return;
  v.pause();
  const r=v.getBoundingClientRect(),prev=points.value.at(-1);
  if(points.value.length>2&&prev&&prev.t>=v.currentTime){error.value="Move to a later frame before marking.";return}
  error.value="";
  points.value.push({x:(e.clientX-r.left)/r.width*v.videoWidth,y:(e.clientY-r.top)/r.height*v.videoHeight,t:v.currentTime});
  updatePoints();
}
</script>
<template>
<details class="recording">
  <summary>{{ label }} <span>{{ data.trim()?data.trim().split(/\n/).length+' rows':'Add recording' }}</span></summary>
  <label v-if="domain==='slide'||domain==='strap'">{{domain==='slide'?'Initial speed (mm/s)':'Mass (g)'}} <input type="number" min="0" v-model.number="start"/></label>
  <input type="file" :aria-label="label" :accept="['swing','slide'].includes(domain)?'.csv,.txt,video/*':'.csv,.txt'" @change="load"/>
  <template v-if="url">
    <p>Keep the camera fixed. {{domain==='swing'?'Tap the pivot, then a point straight below it. Mark each turning point on the moving tip.':'Tap two points along the slide direction for scale. Mark the same feature from release to rest.'}}</p>
    <label v-if="domain==='slide'">Known distance (mm) <input type="number" min="1" v-model.number="scale"></label>
    <video :src="url" ref="player" playsinline muted preload="auto" @click="mark"/>
    <div><button v-for="n in [-.25,-.01,.01,.25]" :key="n" @click="scrub(n)">{{n>0?'+':''}}{{n}} s</button>
      <button @click="points.pop();updatePoints()">Undo point</button></div>
    <p>{{points.length}} points · Video stays on this device.</p>
  </template>
  <textarea :aria-label="label+' data'" v-model="data" rows="4" placeholder="Paste two CSV columns"/>
  <p v-if="error" role="alert">{{error}}</p>
</details>
</template>
<style scoped>
summary{cursor:pointer;padding:10px 0}summary span{float:right;color:var(--accent,#2961e1)}
input,textarea,video{box-sizing:border-box;display:block;width:100%;margin:6px 0;max-width:100%;font:inherit;color:inherit}
textarea,input[type=number]{background:#8298aa12;border:1px solid #8393a85c;border-radius:8px;padding:8px}
video{cursor:crosshair;height:auto}details{border-bottom:1px solid #9ba9ba45;padding:3px 0}p{font-size:13px}
</style>
