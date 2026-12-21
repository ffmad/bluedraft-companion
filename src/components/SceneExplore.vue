<template>
  <div class="explore">
    <div ref="surface" class="viewport" tabindex="0" aria-label="Explore the scene. Drag to look, move with arrows or WASD." @keydown="down" @keyup="up" @blur="keys.clear()">
      <span v-if="notice" role="status">{{notice}}</span>
    </div>
    <div v-if="!director" class="nav">
      <button v-if="!poses" type="button" @click="toggle">{{walk?'Orbit':'Walk'}}</button>
      <button type="button" @click="reset">Reset view</button>
      <button v-if="animated&&duration>0" type="button" class="play" @click="playing=!playing">{{playing?'Pause':'Play'}}</button>
      <template v-if="walk">
        <button v-for="[key,label] in movement" :key="key" :aria-label="label" type="button" class="move" @pointerdown="hold($event,key)" @lostpointercapture="keys.delete(key)" @pointercancel="keys.delete(key)" @pointerup="keys.delete(key)" @click="step(key,$event)">{{label}}</button>
      </template>
    </div>
    <div v-if="!director&&takes.length>1" class="takes" aria-label="Compare movement">
      <button v-for="(take,i) in takes" :key="take" type="button" :aria-pressed="selected===i" @click="choose(i)">
        {{takeTitle(take,i)}}
      </button>
      <button v-if="canSave" class="save" type="button" :aria-label="'Download '+takeTitle(takes[selected]!,selected)+' as a GLB file'" @click="download">Save take ↓</button>
    </div>
    <p v-if="saveError" role="alert">{{saveError}}</p>
    <label v-if="!director&&duration>0" class="scrub">
      <input type="range" aria-label="Performance time" min="0" :max="duration" step="any" :value="cursor" @input="seek" />
      <output>{{cursor.toFixed(2)}} / {{duration.toFixed(2)}} s</output>
    </label>
    <small>{{walk?'Drag to look around. Use WASD or hold the arrows to move.':'Drag to orbit. Pinch or scroll to zoom.'}} · Interactive lighting</small>
  </div>
</template>
<script setup lang="ts">
import {unpaintedImport} from '../../packages/viewer/intakeLight'
import {playbackTake} from '../../packages/viewer/takeFile'
import {rigidPlayback,type RigidLayout} from '../../packages/viewer/rigidPlayback'
import {ref,onMounted,onBeforeUnmount} from 'vue'
import * as T from 'three'
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js'
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js'
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js'
const props=defineProps<{src:string;entry:{eye:number[];target:number[];fov:number};autoFrame?:boolean;animated?:boolean;director?:boolean;bones?:boolean;rate?:number;floor?:number;primaryTake?:string;poses?:{layout:RigidLayout;bytes:ArrayBuffer}}>()
function takeTitle(take:string,i:number){
  if(props.autoFrame)return take||'Clip '+(i+1)
  const friendly=(v:string)=>v.replace('take_measured','Measured').replace('take_alert','Alert').replace('take_playful','Playful')
  if(i===0)return props.primaryTake?friendly(props.primaryTake):'Director’s take'
  return friendly(props.primaryTake?take.split(' / ').at(-1)??take:take)
}
const surface=ref<HTMLDivElement>(),walk=ref(false),notice=ref("Opening the scene…")
const playing=ref(false),cursor=ref(0),duration=ref(0)
let source: ArrayBuffer|undefined
const canSave=ref(false),saveError=ref('')
function download(){
  const i=selected.value,clip=takes.value[i]
  if(!source||!clip)return
  saveError.value=''
  try{
    const file=new Blob([playbackTake(source,i,clip)],{type:'model/gltf-binary'})
    const link=document.createElement('a')
    const url=URL.createObjectURL(file)
    link.href=url
    link.download='Bluedraft '+takeTitle(clip,i).replace(/[^a-zA-Z0-9 _-]+/g,' ').trim()+'.glb'
    document.body.appendChild(link)
    try{link.click()}finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
  }catch{saveError.value='Could not extract this take. The complete 3D file is still available.'}
}
const takes=ref<string[]>([]),selected=ref(0)
const emit=defineEmits<{(e:'clipIndex',index:number):void;(e:'clip',name:string):void;(e:'position',time:number,active:boolean):void;(e:'ready'):void;(e:'draws',metrics:{color:number;shadow:number;triangles:number;buffers:number;table:number}):void;(e:'error',message:string):void}>()
let choose=(_index:number)=>{}
let scrub=(_t:number)=>{}
let restorePose=(_p:typeof props.entry)=>{}
let pose=()=>props.entry
defineExpose({
  camera:()=>pose(),
  jump(t:number){playing.value=false;scrub(Math.max(0,Math.min(t,duration.value)))},
  restore(p:typeof props.entry){restorePose(p)},
  togglePlay(){if(cursor.value>=duration.value)scrub(0);playing.value=!playing.value},
  switchTo(i:number){choose(i)}, resetView(){reset()},download
})
function seek(e:Event){playing.value=false;scrub(Number((e.target as HTMLInputElement).value))}
const movement=[['a','←'],['w','↑'],['s','↓'],['d','→']] as const
const keys=new Set<string>()
let reset=()=>{},toggle=()=>{},advance=(_key:string,_dt:number)=>{},dispose=()=>{}
let alive=true
const normalized=(key:string)=>({arrowleft:'a',arrowright:'d',arrowup:'w',arrowdown:'s'} as Record<string,string>)[key.toLowerCase()]||key.toLowerCase()
function down(e:KeyboardEvent){
  const k=normalized(e.key)
  if(walk.value&&['w','s','a','d'].includes(k)){keys.add(k);e.preventDefault();e.stopPropagation()}
}
function up(e:KeyboardEvent){keys.delete(normalized(e.key))}
function hold(e:PointerEvent,k:string){
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  keys.add(k);advance(k,.055)
}
function step(k:string,e:MouseEvent){if(!e.detail)advance(k,.15)}
function release(model:T.Object3D){
  model.traverse(o=>{
    if(o instanceof T.Mesh){
      if(o instanceof T.SkinnedMesh)o.skeleton.dispose()
      o.geometry.dispose()
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        for(const v of Object.values(m))if(v instanceof T.Texture)v.dispose()
        m.dispose()
      }
    }
  })
}
onMounted(async()=>{
  try{
    const el=surface.value!
    const scene=new T.Scene(),cam=new T.PerspectiveCamera(props.entry.fov,16/9,.0005,2000)
    const renderer=new T.WebGLRenderer({antialias:true})
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.75))
    renderer.toneMapping=T.ACESFilmicToneMapping
    const canvas=renderer.domElement
    canvas.style.touchAction='none'
    el.appendChild(canvas)
    const pm=new T.PMREMGenerator(renderer),room=new RoomEnvironment()
    const env=pm.fromScene(room,.04)
    scene.environment=env.texture
    room.dispose();pm.dispose()
    const isDarkTheme=()=>document.documentElement.getAttribute('data-theme')==='dark'
    const applyStageTheme=(groundMat?:T.ShadowMaterial)=>{
      if(unpaintedDark)return
      const dark=isDarkTheme()
      scene.background=new T.Color(dark?0x162033:props.director?0xe9ebef:0xdde4ec)
      if(groundMat)groundMat.opacity=dark?.42:.24
    }
    let unpaintedDark=false
    let stageShadowMat:T.ShadowMaterial|undefined
    applyStageTheme()
    const themeObs=new MutationObserver(()=>applyStageTheme(stageShadowMat))
    themeObs.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
    const ro=new ResizeObserver(()=>{
      renderer.setSize(el.clientWidth,el.clientHeight)
      cam.aspect=el.clientWidth/Math.max(1,el.clientHeight)
      cam.updateProjectionMatrix()
    })
    ro.observe(el)
    const orbit=new OrbitControls(cam,canvas)
    orbit.enableDamping=true
    let mixer:T.AnimationMixer|undefined,playback:Awaited<ReturnType<typeof rigidPlayback>>|undefined
    dispose=()=>{
      themeObs.disconnect();ro.disconnect();renderer.setAnimationLoop(null);orbit.dispose();mixer?.stopAllAction()
      playback?.dispose();release(scene);env.dispose();renderer.dispose();canvas.remove()
    }
    // Save from the bytes being previewed, even if the project changes on disk.
    let bytes:ArrayBuffer|undefined
    if(props.poses||props.animated){
      const res=await fetch(props.src)
      if(!res.ok){
        const payload=await res.json().catch(()=>null)
        throw Error(payload?.error||`Failed to load 3D model (HTTP ${res.status}).`)
      }
      bytes=await res.arrayBuffer()
    }
    const loader=new GLTFLoader()
    const gltf=bytes?await loader.parseAsync(bytes,T.LoaderUtils.extractUrlBase(props.src)):await loader.loadAsync(props.src)
    if(!alive){release(gltf.scene);return}
    if(props.autoFrame&&unpaintedImport(gltf.parser.json)){
      unpaintedDark=true
      scene.background=new T.Color(0x2d4462)
      scene.environmentIntensity=.76
    }
    scene.add(gltf.scene)
    let skeleton:T.SkeletonHelper|undefined
    if(props.director&&props.animated){
      const helper=new T.SkeletonHelper(gltf.scene)
      if(helper.bones.length){
        skeleton=helper
        helper.renderOrder=999
        helper.frustumCulled=false
        helper.visible=!!props.bones
        scene.add(helper)
        const clean=dispose
        dispose=()=>{scene.remove(helper);helper.dispose();clean()}
      }else helper.dispose()
    }
    let floorY=0
    if(props.director){
      const bounds=new T.Box3().setFromObject(gltf.scene)
      const center=bounds.getCenter(new T.Vector3())
      const span=Math.max(.05,bounds.getSize(new T.Vector3()).length())
      floorY=props.floor??bounds.min.y
      if(!props.animated){
        // Preview unanimated local files from their measured bounds.
        orbit.target.copy(center)
        cam.position.copy(center).addScaledVector(new T.Vector3(1.19,.48,1.06),span)
      }
      renderer.shadowMap.enabled=true
      renderer.shadowMap.type=T.PCFShadowMap
      const key=new T.DirectionalLight(0xfff2de,2.05)
      key.position.copy(center).addScaledVector(new T.Vector3(1.3,2.9,1.6),span)
      key.target.position.copy(center)
      key.castShadow=true
      key.shadow.mapSize.set(1536,1536)
      const d=span*2.4
      Object.assign(key.shadow.camera,{left:-d,right:d,top:d,bottom:-d,near:span*.05,far:d*5})
      key.shadow.camera.updateProjectionMatrix()
      key.shadow.normalBias=span*.001
      key.shadow.bias=-.00007
      scene.environmentIntensity=.83
      stageShadowMat=new T.ShadowMaterial({color:0x0b1220,opacity:isDarkTheme()?.42:.24})
      const ground=new T.Mesh(new T.PlaneGeometry(span*40,span*40),stageShadowMat)
      ground.rotation.x=-Math.PI/2
      ground.position.set(center.x,floorY,center.z)
      ground.receiveShadow=true
      gltf.scene.traverse(o=>{if(o instanceof T.Mesh)o.castShadow=o.receiveShadow=true})
      scene.add(ground,key,key.target)
      const clean=dispose
      dispose=()=>{key.shadow.dispose();clean()}
      orbit.maxPolarAngle=Math.PI*.494
      orbit.minDistance=span*.07
      orbit.maxDistance=span*14
    }
    restorePose=p=>{cam.position.fromArray(p.eye);orbit.target.fromArray(p.target);cam.fov=p.fov;cam.updateProjectionMatrix();orbit.update()}
    pose=()=>({eye:cam.position.toArray(),target:orbit.target.toArray(),fov:cam.fov})
    if(props.autoFrame){
      gltf.scene.updateMatrixWorld(true)
      const bounds=new T.Box3().setFromObject(gltf.scene,true)
      if(!bounds.isEmpty()){
        const radius=Math.max(.0001,bounds.getSize(new T.Vector3()).length()*.5)
        const fov=cam.fov*Math.PI/360,aspect=el.clientWidth/Math.max(1,el.clientHeight)
        const distance=radius*1.14/Math.sin(Math.atan(Math.tan(fov)*Math.min(1,Math.max(.12,aspect))))
        bounds.getCenter(orbit.target)
        cam.position.copy(orbit.target).addScaledVector(new T.Vector3(.46,.22,1).normalize(),distance)
        cam.near=radius*.001;cam.far=radius*500;cam.updateProjectionMatrix()
      }
    }
    const initialEye=cam.position.clone(),initialTarget=orbit.target.clone()
    if(props.poses&&bytes){
      const bound=await rigidPlayback(gltf.scene,bytes,props.poses.layout,props.poses.bytes)
      if(!alive){bound.dispose();return}
      playback=bound
      duration.value=bound.duration
      scrub=t=>{cursor.value=t;bound.seek(t)}
    }else if(gltf.animations[0]&&(!props.director||props.animated)){
      mixer=new T.AnimationMixer(gltf.scene)
      takes.value=gltf.animations.map(c=>c.name)
      if(bytes&&!props.autoFrame&&takes.value.length>1&&takes.value[0]==='Performance'){
        source=bytes
        canSave.value=true
      }
      choose=i=>{
        saveError.value=''
        if(!mixer||!gltf.animations[i])return
        const clip=gltf.animations[i]
        mixer.stopAllAction()
        const action=mixer.clipAction(clip)
        action.setLoop(T.LoopOnce,1)
        action.clampWhenFinished=true
        duration.value=clip.duration
        selected.value=i
        scrub=t=>{action.reset().play();mixer?.setTime(t);cursor.value=t}
        scrub(Math.min(cursor.value,duration.value))
        emit('clip',clip.name)
        emit('clipIndex',i)
      }
      choose(0)
    }
    const span=new T.Box3().setFromObject(gltf.scene).getSize(new T.Vector3()).length()
    const speed=T.MathUtils.clamp(span*.18,.02,3)
    const ray=new T.Raycaster()
    advance=(k,dt)=>{
      const d=cam.getWorldDirection(new T.Vector3()).setY(0).normalize()
      if(k==='a'||k==='d')d.cross(cam.up)
      if(k==='a'||k==='s')d.negate()
      const delta=speed*dt
      ray.set(cam.position,d);ray.far=delta+Math.min(.12,speed*.1)
      if(!ray.intersectObject(gltf.scene,true).length)cam.position.addScaledVector(d,delta)
    }
    reset=()=>{
      keys.clear();walk.value=false;orbit.enabled=true
      playing.value=false;scrub(0)
      if(props.autoFrame||(props.director&&!props.animated)){
        cam.position.copy(initialEye);orbit.target.copy(initialTarget)
      }else{
        cam.position.fromArray(props.entry.eye)
        orbit.target.fromArray(props.entry.target)
      }
      if(props.director)cam.position.lerp(orbit.target,1-Math.max(1,1.17/Math.max(.5,el.clientWidth/Math.max(1,el.clientHeight))))
      cam.fov=props.entry.fov;cam.updateProjectionMatrix();orbit.update()
    }
    reset()
    toggle=()=>{
      keys.clear();walk.value=!walk.value
      orbit.enabled=!walk.value
      if(walk.value){cam.rotation.reorder('YXZ');cam.fov=65;el.focus()}
      else orbit.target.copy(cam.position).addScaledVector(cam.getWorldDirection(new T.Vector3()),Math.min(2,speed))
      cam.updateProjectionMatrix()
    }
    let x=0,y=0
    canvas.onpointerdown=e=>{
      el.focus({preventScroll:true})
      if(!walk.value)return
      x=e.clientX;y=e.clientY;canvas.setPointerCapture(e.pointerId)
    }
    canvas.onpointermove=e=>{
      if(!walk.value||!canvas.hasPointerCapture(e.pointerId))return
      cam.rotation.y-=(e.clientX-x)*.005
      cam.rotation.x=T.MathUtils.clamp(cam.rotation.x-(e.clientY-y)*.005,-1.5,1.5)
      x=e.clientX;y=e.clientY
    }
    let last=performance.now()
    let reported=-1,wasPlaying=false
    let firstFrame=true
    renderer.setAnimationLoop(now=>{
      if(skeleton)skeleton.visible=!!props.bones
      const dt=Math.max(0,Math.min(.05,(now-last)/1000));last=now
      if(walk.value)keys.forEach(k=>advance(k,dt))
      else orbit.update()
      const playScale=Math.max(.1,Math.min(2,Number(props.rate)||1))
      if(playing.value&&playback){
        if(cursor.value>=duration.value)scrub(0)
        scrub(Math.min(duration.value,cursor.value+dt*playScale))
        if(cursor.value>=duration.value)playing.value=false
      }else if(playing.value&&mixer){
        if(cursor.value>=duration.value)scrub(0)
        mixer.update(dt*playScale)
        cursor.value=Math.min(duration.value,mixer.time)
        if(cursor.value>=duration.value)playing.value=false
      }
      if(props.director&&(reported!==cursor.value||wasPlaying!==playing.value)){
        emit('position',reported=cursor.value,wasPlaying=playing.value)
      }
      if(firstFrame&&props.director){
        let color=0,shadow=0,triangles=0,buffers=0
        const nodes:T.Mesh[]=[]
        const arrays=new Set<ArrayBufferLike>()
        gltf.scene.traverseVisible(o=>{
          if(!(o instanceof T.Mesh))return
          nodes.push(o)
          o.onAfterRender=()=>{color++;triangles+=(o.geometry.index?.count??o.geometry.getAttribute('position').count)/3}
          o.onAfterShadow=()=>{shadow++}
          const geometry:T.BufferGeometry=o.geometry
          for(const a of [...Object.values(geometry.attributes),geometry.index]){
            if(!a||arrays.has(a.array.buffer))continue
            arrays.add(a.array.buffer);buffers+=a.array.buffer.byteLength
          }
        })
        renderer.render(scene,cam)
        for(const o of nodes){o.onAfterRender=o.onAfterShadow=()=>{}}
        emit('draws',{color,shadow,triangles,buffers,table:props.poses?.bytes.byteLength??0})
        firstFrame=false
      }else renderer.render(scene,cam)
    })
    notice.value=''
    emit('ready')
  }catch(e){notice.value='Cannot display this scene here. Download the 3D file or open the project.';emit('error',(e as Error).message)}
})
onBeforeUnmount(()=>{alive=false;dispose()})
</script>
<style scoped>
.takes{display:flex;gap:4px;overflow:auto;padding:4px;background:var(--ring,#708ac51c);border-radius:16px;margin-bottom:12px}
.takes button{flex:1;white-space:nowrap;font-weight:550;background:transparent}
.takes .save{font-size:13px;color:var(--accent,#224fd7);border:1px solid var(--ring,#708ac54a)}
.takes button[aria-pressed=true]{background:#224fd7;color:white}
.play{background:#224fd7;color:white;order:-1;min-width:76px}
button:focus-visible,.scrub input:focus-visible{outline:2px solid var(--accent,#3474fa);outline-offset:-2px}
.scrub{display:flex;gap:14px;align-items:center;font-size:12px;font-variant-numeric:tabular-nums}
.scrub input{flex:1;min-width:60px;cursor:ew-resize;accent-color:var(--accent,#3474fa)}
.scrub output{white-space:nowrap}
.viewport{aspect-ratio:16/9;position:relative;overflow:hidden;border-radius:14px;background:#11151e}
.viewport span{position:absolute;inset:25% 10%;text-align:center;color:white}
.viewport :deep(canvas){display:block}
.nav{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}
button{border:none;border-radius:12px;min-height:44px;padding:0 14px;font:inherit;font-size:14px;color:inherit;background:var(--ring);cursor:pointer}
.move{touch-action:none;user-select:none;min-width:44px}
button:active{background:#215aff;color:white}
small{color:var(--text-muted)}
</style>
