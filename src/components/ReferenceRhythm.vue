<template>
  <details>
    <summary>Match a rhythm</summary>
    <p>Choose a steady clip with a clear back-and-forth movement. Only the period is used for pauses and reactions. The first four seconds stay on this Mac.</p>
    <input type="file" accept="video/*,.json" :disabled="busy||disabled" aria-label="Reference rhythm" ref="input" @change="pick">
    <video ref="video" hidden muted playsinline preload="auto"></video>
    <div v-if="url">
      <p>{{busy?progress:points.length===0?'Mark a distinct point on the moving part.':points.length<5?'Mark four stationary details around it. '+(points.length-1)+' of 4 marked.':'Ready to track when you direct.'}}</p>
      <div class="sample">
        <canvas ref="still" @click="mark"/>
        <i v-for="([x,y],i) in points" :key="i" :style="{left:x/w*100+'%',top:y/h*100+'%'}">{{i||'✦'}}</i>
      </div>
      <button type="button" v-if="points.length" :disabled="busy||disabled" @click="points.pop();emit('use',undefined);emit('pending',true)">Undo mark</button>
    </div>
    <button type="button" v-if="url||json" :disabled="busy||disabled" @click="reset">Remove reference</button>
    <p v-if="error" role="alert">{{error}}</p>
  </details>
</template>
<script setup lang="ts">
import {ref,nextTick,onBeforeUnmount} from 'vue'
const {disabled}=defineProps<{disabled:boolean}>()
const emit=defineEmits<{use:[data:Record<string,unknown>|undefined];pending:[value:boolean]}>()
const input=ref<HTMLInputElement>(),video=ref<HTMLVideoElement>(),still=ref<HTMLCanvasElement>()
const url=ref(''),json=ref(false),w=ref(1),h=ref(1),points=ref<number[][]>([]),error=ref(''),busy=ref(false),progress=ref('')
let alive=true,frames:{time_s:number;png_base64:string}[]=[]
function reset(){
  if(url.value)URL.revokeObjectURL(url.value)
  url.value=error.value='';points.value=[];frames=[];json.value=false
  if(input.value)input.value.value=''
  if(video.value){video.value.removeAttribute('src');video.value.load()}
  emit('use',undefined);emit('pending',false)
}
onBeforeUnmount(()=>{alive=false;if(url.value)URL.revokeObjectURL(url.value)})
function frame(v:HTMLVideoElement,at:number){
  return new Promise<void>((resolve,reject)=>{
    const done=(ok:boolean)=>{clearTimeout(timer);v.onseeked=v.onloadeddata=v.onerror=null;ok?resolve():reject(Error('Cannot decode this clip.'))}
    const timer=setTimeout(()=>done(false),5000)
    v.onerror=()=>done(false)
    if(at===0){v.onloadeddata=()=>done(true);v.src=url.value;v.load()}
    else{v.onseeked=()=>done(true);v.currentTime=at}
  })
}
async function pick(){
  const file=input.value?.files?.[0]
  reset()
  if(!file)return
  busy.value=true;emit('pending',true)
  try{
    if(file.name.toLowerCase().endsWith('.json')){
      if(file.size>1500000)throw Error('Choose a smaller observation file.')
      const data=JSON.parse(await file.text())
      if(data.op!=='observe_video_motion')throw Error('Choose motion observations or a video.')
      json.value=true;emit('use',data);return
    }
    if(file.size>128*1024**2)throw Error('Choose a file up to 128 MB.')
    progress.value='Opening clip…';url.value=URL.createObjectURL(file)
    await nextTick()
    const v=video.value!
    await frame(v,0)
    const end=Math.min(v.duration-.06,4)
    if(!Number.isFinite(end)||end<1.2)throw Error('Choose at least 1.3 seconds of motion.')
    const scale=256/Math.max(v.videoWidth,v.videoHeight)
    w.value=Math.round(v.videoWidth*scale);h.value=Math.round(v.videoHeight*scale)
    if(Math.min(w.value,h.value)<48)throw Error('The clip is too narrow.')
    const canvas=document.createElement('canvas')
    canvas.width=w.value;canvas.height=h.value
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!
    const steps=Math.floor(24*end)
    for(let i=0;i<=steps&&alive;i++){
      if(i)await frame(v,i/24)
      ctx.drawImage(v,0,0,w.value,h.value)
      if(!i){
        still.value!.width=w.value;still.value!.height=h.value
        still.value!.getContext('2d')!.drawImage(canvas,0,0)
      }
      const data=ctx.getImageData(0,0,w.value,h.value)
      for(let k=0;k<data.data.length;k+=4){
        const g=.299*data.data[k]+.587*data.data[k+1]+.114*data.data[k+2]
        data.data[k]=data.data[k+1]=data.data[k+2]=g
      }
      ctx.putImageData(data,0,0)
      frames.push({time_s:i/24,png_base64:canvas.toDataURL().split(',')[1]})
      progress.value='Reading frames · '+Math.round(100*i/steps)+'%'
    }
  }catch(e){reset();error.value=(e as Error).message}
  finally{busy.value=false;emit('pending',!!url.value)}
}
function mark(e:MouseEvent){
  if(busy.value||disabled||points.value.length>=5||!frames.length)return
  const area=still.value!.getBoundingClientRect()
  const x=Math.floor((e.clientX-area.left)*w.value/area.width),y=Math.floor((e.clientY-area.top)*h.value/area.height)
  if(x<6||y<6||x>=w.value-6||y>=h.value-6||points.value.some(([u,v])=>Math.hypot(x-u,y-v)<12)){
    error.value='Choose a point farther from the edges and other markers.';return
  }
  error.value='';points.value.push([x,y])
  if(points.value.length===5)emit('pending',false)
  if(points.value.length===5)emit('use',{op:'observe_frames',calibration:{kind:'rhythm'},joint:'mark',marker_px:points.value[0],background_px:points.value.slice(1),frames})
}
</script>
<style scoped>
details{color:var(--quiet);font-size:13px}summary,button{cursor:pointer}input{max-width:100%}.sample{position:relative}.sample canvas{cursor:crosshair;width:100%;display:block;border-radius:9px}.sample i{position:absolute;pointer-events:none;transform:translate(-50%,-50%);width:18px;line-height:18px;text-align:center;border-radius:50%;background:var(--blue);color:#fff;box-shadow:0 0 0 1px #fff;font-style:normal}.sample i:first-of-type{background:#b03e00}button{margin:8px 6px 0 0;border-radius:6px;min-height:32px;border:1px solid var(--edge);background:white;color:var(--ink)}[role=alert]{color:#982e23}
</style>