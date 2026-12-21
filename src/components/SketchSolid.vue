<template>
  <div class="solid-view" ref="surface">
    <canvas ref="canvas" aria-label="Orbit the extruded profile" v-show="!issue"></canvas>
    <span v-if="issue" role="alert">{{issue}}</span>
    <button v-else type="button" @click="reset">Reset view</button>
  </div>
</template>
<script setup lang="ts">
// Display only. The Rust profile, mate and analytic export never consume
// vertices or measurements from this tessellation.
import {ref,onMounted,onBeforeUnmount,watch} from 'vue'
import * as T from 'three'
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js'
type XY=[number,number]
type Profile={id:string;profile:string[];net_area:number;extrude_depth?:number
  lines:{id:string;start:XY;end:XY}[]
  arcs:{id:string;start_pt:XY;end_pt:XY;cx:number;cy:number;radius:number;ccw:boolean}[]
  circles:{cx:number;cy:number;radius:number;role:string}[]}
const props=defineProps<{profile:Profile}>()
const surface=ref<HTMLDivElement>(),canvas=ref<HTMLCanvasElement>(),issue=ref('')
let reset=()=>{},refresh=()=>{},clear=()=>{}
function extrusion(s:Profile){
  if(!s.profile.length||s.profile.length>256||!s.extrude_depth||s.net_area<=0)throw Error()
  const shape=new T.Shape()
  for(const [i,id] of s.profile.entries()){
    const l=s.lines.find(r=>r.id===id),a=s.arcs.find(r=>r.id===id)
    if(l){
      if(!i)shape.moveTo(...l.start)
      shape.lineTo(...l.end)
    }else if(a){
      const theta=(p:XY)=>Math.atan2(p[1]-a.cy,p[0]-a.cx)
      if(!i)shape.moveTo(...a.start_pt)
      shape.absarc(a.cx,a.cy,a.radius,theta(a.start_pt),theta(a.end_pt),!a.ccw)
    }else throw Error()
  }
  shape.closePath()
  const holes=s.circles.filter(c=>c.role==='hole')
  if(holes.length+s.arcs.length>64)throw Error()
  for(const c of holes){
    const ring=new T.Path()
    ring.absarc(c.cx,c.cy,c.radius,0,Math.PI*2,true)
    shape.holes.push(ring)
  }
  const geometry=new T.ExtrudeGeometry(shape,{depth:s.extrude_depth,steps:1,curveSegments:72,bevelEnabled:false})
  geometry.center()
  // A missing cap or a skipped hole must not masquerade as the solution.
  const p=geometry.getAttribute('position'),a=new T.Vector3(),b=a.clone(),c=b.clone()
  let volume=0
  for(let i=0;i<p.count;i+=3)volume+=a.fromBufferAttribute(p,i).dot(b.fromBufferAttribute(p,i+1).cross(c.fromBufferAttribute(p,i+2)))/6
  const target=s.net_area*s.extrude_depth
  if(!Number.isFinite(volume)||Math.abs(volume-target)>target*.002){
    geometry.dispose();throw Error()
  }
  geometry.computeBoundingSphere()
  geometry.scale(...new T.Vector3().setScalar(1/geometry.boundingSphere!.radius).toArray())
  return geometry
}
onMounted(()=>{
  try{
    const el=surface.value!,renderer=new T.WebGLRenderer({canvas:canvas.value!,alpha:true,antialias:true})
    const cam=new T.PerspectiveCamera(36,1,.01,40),scene=new T.Scene()
    const controls=new OrbitControls(cam,canvas.value)
    controls.rotateSpeed=.55;controls.minDistance=1.1;controls.maxDistance=9;controls.enablePan=false
    const cap=new T.MeshStandardMaterial({color:0xeaf3ff,roughness:.48,metalness:.1,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1})
    const edges=new T.LineBasicMaterial({color:0xeef7ff,opacity:.47,transparent:true})
    const side=new T.MeshStandardMaterial({color:0x5785bc,roughness:.56,metalness:.16})
    const key=new T.DirectionalLight(0xfff4dc,2.5),rim=new T.DirectionalLight(0xbbe9ff,3.2)
    key.position.set(3,5,4);rim.position.set(-4,-1,-4)
    scene.add(key,rim,new T.HemisphereLight(0xf8fcff,0x7a95cd,1.55))
    let mesh:T.Mesh|undefined,outline:T.LineSegments|undefined
    const render=()=>renderer.render(scene,cam)
    controls.addEventListener('change',render)
    reset=()=>{
      cam.position.copy(new T.Vector3(.60,.39,1)).setLength(3.56/Math.max(.52,Math.min(1,cam.aspect)))
      controls.update();render()
    }
    let positioned=false
    const resize=()=>{
      if(!el.clientWidth||!el.clientHeight)return
      renderer.setPixelRatio(Math.min(2,devicePixelRatio));renderer.setSize(el.clientWidth,el.clientHeight,false)
      cam.aspect=el.clientWidth/el.clientHeight;cam.updateProjectionMatrix()
      if(!positioned){reset();positioned=true}
      render()
    }
    const ro=new ResizeObserver(resize)
    ro.observe(el)
    refresh=()=>{
      if(mesh){scene.remove(mesh);mesh.geometry.dispose();outline?.geometry.dispose();mesh=undefined;outline=undefined}
      try{
        mesh=new T.Mesh(extrusion(props.profile),[cap,side])
        outline=new T.LineSegments(new T.EdgesGeometry(mesh.geometry,22),edges)
        mesh.add(outline);scene.add(mesh)
        issue.value='';render()
      }catch{issue.value='Solid preview unavailable for this profile. Review the drawing.'}
    }
    clear=()=>{ro.disconnect();controls.dispose();mesh?.geometry.dispose();outline?.geometry.dispose();edges.dispose();cap.dispose();side.dispose();renderer.dispose()}
    resize();refresh()
  }catch{issue.value='3D preview needs WebGL. The drawing is still available.'}
})
watch(()=>props.profile,()=>refresh())
onBeforeUnmount(()=>clear())
</script>
<style scoped>
.solid-view{flex:1;min-height:230px;width:100%;height:clamp(230px,43vh,515px);position:relative}
canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none}
button{position:absolute;bottom:5px;right:12px;border:1px solid #ffffff80;padding:8px 12px;border-radius:22px;color:white;background:#103278aa;font-size:12px;cursor:pointer}
span{display:block;text-align:center;padding:16px}
@media(max-width:760px){.solid-view{min-height:165px;height:23vh}}
</style>
