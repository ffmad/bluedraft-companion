<template>
  <div class="capture">
    <strong>{{bound?'Bring the rig to life':'Bind the character'}}</strong>
    <p v-if="!bound">Use a neutral GLB with visible limbs, Y up. We’ll build the bones and skin from its shape. Old clips stay in the original.</p>
    <p>Film the same character against a plain contrasting background. Start at rest, keep the camera still and leave space around the edges.</p>
    <div class="slot" v-for="side in (clips[0]?[0,1]:[0])" :key="side">
      <label>
        <img v-if="clips[side]" :src="'data:image/jpeg;base64,'+clips[side]!.frames[0]" alt="">
        <span v-else class="plus">+</span>
        <span><b>{{side?'Right view (+X)':'Front view (+Z)'}}</b>
          <small>{{clips[side]?.name || (side?'Optional · adds depth':bound?'0.5 to 8 seconds':'Optional · recover motion')}}</small></span>
        <input type="file" accept="video/mp4,video/quicktime" :aria-label="side?'Right video':'Front video'" :disabled="disabled||reading" @change="pick(side,$event)">
      </label>
      <button v-if="clips[side]" :disabled="disabled||reading" type="button" :aria-label="side?'Remove right video':'Remove front video'" @click="remove(side)">×</button>
    </div>
    <small v-if="message" role="status">{{message}}</small>
    <small v-if="clips[0]&&!clips[1]">One camera follows the visible outline in 2D. Add a synchronized view from 90° to the right to estimate depth.</small>
    <small v-if="clips[1]">Both views must start together and show the same performance.</small>
    <small v-if="error" role="alert">{{error}}</small>
    <small v-else>Processed on the host. No files sent to an AI service.</small>
  </div>
</template>
<script setup lang="ts">
import {onBeforeUnmount,ref} from 'vue'
defineProps<{disabled:boolean;bound:boolean}>()
const emit=defineEmits<{use:[{frontVideo?:string;sideVideo?:string;seconds?:number}];pending:[boolean]}>()
type Clip={video:string;frames:string[];name:string;duration:number}
const clips=ref<Clip[]>([]),message=ref(''),error=ref(''),reading=ref(false)
let controller:AbortController|undefined
function sync(){
  const [a,b]=clips.value
  emit('use',{frontVideo:a?.video,sideVideo:b?.video,seconds:a?Math.round(a.duration*12)/12:undefined})
  message.value=a?a.duration.toFixed(2)+'s · decoded on this computer':''
}
function remove(i:number){clips.value.splice(i);error.value='';sync()}
function wait(video:HTMLVideoElement,event:string,signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    const done=()=>end(true),fail=()=>end(false)
    const timer=window.setTimeout(fail,6000)
    function end(ok:boolean){
      window.clearTimeout(timer)
      video.removeEventListener(event,done);video.removeEventListener('error',fail);signal.removeEventListener('abort',fail)
      if(ok)resolve()
      else reject(Error('Could not read the video. Try a local MP4.'))
    }
    video.addEventListener(event,done);video.addEventListener('error',fail);signal.addEventListener('abort',fail)
  })
}
async function pick(index:number,e:Event){
  const input=e.target as HTMLInputElement,file=input.files?.[0]
  input.value=''
  if(!file||reading.value)return
  const video=document.createElement('video'),url=URL.createObjectURL(file)
  controller=new AbortController()
  const {signal}=controller
  emit('pending',true);reading.value=true;error.value=''
  try{
    video.muted=true;video.playsInline=true;video.preload='auto'
    const ready=wait(video,'loadeddata',signal)
    video.src=url;await ready
    const duration=video.duration
    if(!(duration>=.5&&duration<=8))throw Error('Choose a clip between half a second and eight seconds.')
    if(index&&Math.abs(duration-clips.value[0].duration)>.045)throw Error('Match the start and length of the front video.')
    const c=document.createElement('canvas')
    const scale=320/Math.max(video.videoWidth,video.videoHeight)
    c.width=Math.round(video.videoWidth*scale);c.height=Math.round(video.videoHeight*scale)
    if(Math.min(c.width,c.height)<72)throw Error('Crop the clip closer to the character.')
    const ctx=c.getContext('2d')!
    if(file.size>12*1024*1024)throw Error('Use a short MP4 under 12 MB.')
    ctx.drawImage(video,0,0,c.width,c.height)
    const encoded=await new Promise<string>((resolve,reject)=>{
      const reader=new FileReader()
      reader.onload=()=>resolve(String(reader.result).split(',')[1])
      reader.onerror=()=>reject(Error('Could not read this clip.'))
      reader.readAsDataURL(file)
    })
    if(!signal.aborted)clips.value.splice(index,2,{name:file.name,duration,video:encoded,frames:[c.toDataURL('image/jpeg',.9).split(',')[1]]})
  }catch(cause){error.value=(cause as Error).message}
  finally{
    video.removeAttribute('src');video.load();URL.revokeObjectURL(url)
    if(!signal.aborted){reading.value=false;sync();emit('pending',false)}
  }
}
onBeforeUnmount(()=>controller?.abort())
</script>
<style scoped>
.capture{display:grid;gap:12px;line-height:1.42}
.capture p{font-size:14px;color:var(--quiet);margin:0}
.slot{display:flex;align-items:center;background:#f1f6ff;border:1px solid #cfdef7;border-radius:14px}
.slot label{display:flex;gap:12px;align-items:center;cursor:pointer;min-width:0;flex:1;position:relative;padding:10px;font-size:14px}
.slot label:focus-within{outline:2px solid #2454eb;border-radius:13px}
.slot span{min-width:0}
.slot small{display:block;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.slot input{position:absolute;opacity:0;width:1px;height:1px}
.slot img,.plus{width:46px;height:46px;flex:none;border-radius:10px;background:white;object-fit:contain}
.plus{display:grid;place-items:center;font-size:26px;color:#194deb}
.slot button{font-size:22px;color:#365079;background:none;border:none;width:42px;height:46px;cursor:pointer}
small{font-size:12px;color:#43516e}
small[role=alert]{color:#993522}
</style>
