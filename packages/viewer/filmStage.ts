import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { unpaintedImport } from './intakeLight'
import { playbackTake } from './takeFile'
export type Framing={t:number,yaw:number,pitch:number,zoom:number}
type Entry={eye:number[],target:number[],fov:number}
const smooth=(x:number)=>{const a=T.MathUtils.clamp(x,0,1);return a*a*(3-2*a)}
const cameraAt=(records:Framing[],time:number)=>{
 const right=records.findIndex(f=>f.t>=time)
 if(right<0)return records.at(-1)
 if(right===0)return records[0]
 const a=records[right-1],b=records[right],u=smooth((time-a.t)/(b.t-a.t))
 const lerp=(k:keyof Framing)=>a[k]+(b[k]-a[k])*u
 return {yaw:lerp('yaw'),pitch:lerp('pitch'),zoom:lerp('zoom'),t:time}
}
// A contour is drawn first. A bead of ink then fills the exact same
// outlines. All distances are in film space, so a revisited take and a
// high-resolution export share the same layout.
function drawSignature(ctx:CanvasRenderingContext2D, text:string, x:number,y:number,size:number,age:number,w:number,h:number,colour:string){
 if(age<=0||!text)return
 const appear=smooth(age/.32),draw=smooth(age/.64),fill=smooth((age-.16)/.65)
 ctx.save()
 ctx.font='650 '+(size*w)+'px "Avenir Next","Helvetica Neue",sans-serif'
 ctx.letterSpacing=(-size*w*.028)+'px'
 ctx.textBaseline='alphabetic'
 ctx.textAlign='left'
 const box=ctx.measureText(text)
 const scale=Math.min(1,.412*w/Math.max(box.width,1))
 ctx.translate(w*x,h*y)
 ctx.scale(scale,scale)
 const left=-box.width*.5,bottom=(box.actualBoundingBoxAscent-box.actualBoundingBoxDescent)*.5
 const em=size*w
 ctx.save()
 ctx.beginPath()
 ctx.rect(left-em*.06,-em,box.width*draw+em*.1,2*em)
 ctx.clip()
 ctx.strokeStyle=colour
 ctx.globalAlpha=appear*(1-fill)*.74
 ctx.lineWidth=Math.max(1,em*.009)
 ctx.strokeText(text,left,bottom)
 ctx.restore()
 ctx.save()
 ctx.beginPath()
 ctx.rect(left-.05*em,-em,(box.width+.12*em)*fill,2*em)
 ctx.clip()
 ctx.fillStyle=colour
 ctx.globalAlpha=appear
 ctx.fillText(text,left,bottom)
 ctx.restore()
 const accent=1-smooth((age-.7)/.27)
 ctx.globalAlpha=accent*appear
 ctx.fillStyle='#1e76ff'
 ctx.beginPath()
 ctx.arc(left+box.width*draw,bottom+em*(.115-.09*Math.sin(draw*Math.PI)),em*.045,0,2*Math.PI)
 ctx.fill()
 ctx.restore()
}
export function saveFilm(bytes:ArrayBuffer,index:number,name:string,frames:Framing[],entry?:Entry){
 // Never re-serialize geometry. Skin weights, all texture/image payloads, and
 // the chosen clip's exact input/output streams stay in the source BIN.
 const input=new DataView(bytes)
 const clips=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,input.getUint32(12,true)))).animations
 const only=clips?.length===1&&index===0&&clips[0]?.name===name
 const raw=name&&!only?playbackTake(bytes,index,name):bytes
 const v=new DataView(raw),bin=20+v.getUint32(12,true)
 const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,20,bin-20)))
 doc.extras??={};doc.extras.bluedraftFilm={...doc.extras.bluedraftFilm,frames,entry:entry||doc.extras.bluedraftFilm?.entry}
 const json=new TextEncoder().encode(JSON.stringify(doc)),size=(json.length+3)&~3
 const result=new Uint8Array(20+size+raw.byteLength-bin)
 result.set(new Uint8Array(raw,0,20));result.fill(32,20,20+size);result.set(json,20);result.set(new Uint8Array(raw,bin),20+size)
 const head=new DataView(result.buffer);head.setUint32(8,result.length,true);head.setUint32(12,size,true)
 return result.buffer
}
export async function filmStage(canvas:HTMLCanvasElement,bytes:ArrayBuffer,width:number,height:number,index=0,entry?:Entry,alpha=false){
 const v=new DataView(bytes)
 if(bytes.byteLength<28||v.getUint32(0,true)!==0x46546c67||v.getUint32(8,true)!==bytes.byteLength)throw Error('Choose a self-contained GLB.')
 const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,v.getUint32(12,true))))
 if([...(doc.buffers||[]),...(doc.images||[])].some(x=>x.uri&&!/^data:/.test(x.uri)))throw Error('Embed all scene assets first.')
 const neutral=unpaintedImport(doc)
 const base=doc.extras?.bluedraftFilm||{}
 const stage={...base,...base.readings?.[doc.animations?.[index]?.name]}
 const dolly:number[][]=Array.isArray(stage.camera)&&stage.camera.length>1&&stage.camera.length<=2000&&
   stage.camera.every((r:number[],i:number)=>Array.isArray(r)&&r.length===7&&r.every(Number.isFinite)&&(!i||r[0]>stage.camera[i-1][0]))?stage.camera:[]
 const soundtrack=typeof stage.soundtrack==='string'&&stage.soundtrack.length<16*1024*1024&&/^data:audio\/wav;base64,UklGR[a-z0-9+/]+=*$/i.test(stage.soundtrack)?stage.soundtrack:undefined
 const data=await new GLTFLoader().setCrossOrigin('anonymous').parseAsync(bytes,'')
 const root=data.scene
 const renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true,powerPreference:'high-performance'})
 renderer.setSize(width,height,false)
 renderer.setClearColor(0,0)
 const scene=new T.Scene()
 scene.add(root)
 const gen=new T.PMREMGenerator(renderer),room=new RoomEnvironment()
 const env=gen.fromScene(room,.035)
 scene.environment=env.texture;scene.environmentIntensity=stage.environment??(neutral ? .34 : .58)
 gen.dispose();room.dispose()
 const hemi=new T.HemisphereLight(0xe8f5ff,0xacc5ee,stage.fill??(neutral ? .5 : .94))
 scene.add(hemi)
 function light(p:number[],color:number,intensity:number){
  const l=new T.DirectionalLight(color,intensity);l.position.fromArray(p);scene.add(l);return l
 }
 const key=light([-4,7,4],0xfff7ea,stage.key??(neutral ? 1.65 : 2))
 light([2,4,-4],0xe2fcff,stage.rim??(neutral ? 2.1 : 3.6))
 light([5,0,2],0xadcdff,.4)
 if(stage.cast){
   renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap;key.castShadow=true
   key.position.multiplyScalar(3)
   const d=stage.cast
   Object.assign(key.shadow.camera,{near:.01,far:60,left:-d,right:d,top:d,bottom:-d});key.shadow.camera.updateProjectionMatrix()
   key.shadow.mapSize.set(2048,2048);key.shadow.bias=-.00017;key.shadow.normalBias=.007;key.shadow.radius=5
 }
 if(Number.isFinite(stage.ground)&&!alpha){
   const floor=new T.Mesh(new T.PlaneGeometry(150,150),new T.ShadowMaterial({color:0x1a3166,opacity:.26}))
   floor.rotation.x=-Math.PI/2;floor.position.y=stage.ground-.0002;floor.receiveShadow=true;root.add(floor)
 }
 const mixer=new T.AnimationMixer(root),clip=data.animations[index],action=clip?mixer.clipAction(clip):null
 if(action){action.setLoop(T.LoopOnce,1);action.clampWhenFinished=true;action.play()}
 const duration=clip?.duration||stage.duration||1
 const cam=(data.cameras[0] as T.PerspectiveCamera)||new T.PerspectiveCamera(36,width/height,.001,2000)
 cam.aspect=width/height
 const frame=entry||stage.entry
 const bounds=new T.Box3().setFromObject(root,true),center=bounds.getCenter(new T.Vector3()),extent=bounds.getSize(new T.Vector3()).length()
 if(frame)center.fromArray(frame.target)
 const eye=frame?new T.Vector3().fromArray(frame.eye):center.clone().add(new T.Vector3(.05,.06,1.6).multiplyScalar(extent))
 if(!data.cameras.length){cam.fov=frame?.fov||36;cam.position.copy(eye);cam.lookAt(center)}
 cam.updateProjectionMatrix()
 const time={value:0}
 const drawables:{mesh:T.Mesh,rule:any,material:T.Material}[]=[]
 const dispose=new Set<T.Material>()
 root.traverse(o=>{
   if(!(o instanceof T.Mesh))return
   const mat=o.material as T.MeshStandardMaterial
   if(Array.isArray(mat))return
   dispose.add(mat)
   o.frustumCulled=false
   const rule=o.userData?.film||{}
   if(rule.tag==='overlay'&&alpha)o.visible=false
   if(stage.cast&&!rule.unlit&&!rule.shadow&&!rule.ghost){o.receiveShadow=true;o.castShadow=true}
   if(!stage.studio&&!o.userData?.film)return
   const m=mat.clone()
   o.material=m;dispose.add(m);drawables.push({mesh:o,rule,material:m})
   if(rule.shadow){
    const sh=new T.ShaderMaterial({transparent:true,depthWrite:false,side:T.FrontSide,vertexShader:'varying vec3 p; void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec3 p;void main(){gl_FragColor=vec4(.024,.06,.15,.20*max(0.,exp(-4.8*dot(p.xz,p.xz))-.009));}'})
    dispose.add(sh);o.material=sh;return
   }
   const g=rule.ink||[100,101,0,0],axis=rule.axis||[0,1,0],returnInk=rule.returnInk||[150,151,0,0]
   const key=JSON.stringify([g,axis,rule.unlit,rule.reveal,rule.ghost])
   m.customProgramCacheKey=()=>key
   m.onBeforeCompile=shader=>{
     shader.uniforms.returnInk={value:new T.Vector4(...returnInk)}
     shader.uniforms.clock=time;shader.uniforms.ink={value:new T.Vector4(...g)};shader.uniforms.inkAxis={value:new T.Vector3(...axis)}
     shader.vertexShader='varying vec3 bdPos;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n bdPos=position;')
     shader.fragmentShader='uniform float clock; uniform vec4 ink; uniform vec4 returnInk; uniform vec3 inkAxis; varying vec3 bdPos;\n'+shader.fragmentShader.replace('#include <opaque_fragment>',`
      float front = max(dot(normal,normalize(vViewPosition)),0.);
      float edge = pow(1.-front,3.);
      outgoingLight += vec3(.11,.21,.27)*edge;
      ${rule.unlit?'outgoingLight=diffuseColor.rgb;':''}
      float t=smoothstep(ink.x,ink.y,clock);
      float q=dot(bdPos,inkAxis);
      float amount=clamp((t-q*ink.z+ink.w)*1.3,0.,1.);
      ${rule.reveal?'':'amount*=t;'}
      ${rule.reveal?'amount=1.-amount;':''}
      float back=smoothstep(returnInk.x,returnInk.y,clock);
      amount=max(amount,back*clamp((back-q*returnInk.z+returnInk.w)*1.3,0.,1.));
      float contour=1.-smoothstep(${rule.reveal?'.20,.47':'.40,.67'},front);
      vec3 blue=mix(vec3(.0006,.035,1.),vec3(.85,.97,1.),1.-contour);
      outgoingLight=mix(outgoingLight,blue,amount);
      #include <opaque_fragment>`)
   }
 })
 // Paper and impact waves are scene-space so the perspective follows
 // the shot, even in a reframed cut. Transparent exports omit the ground.
 const paper=stage.paper,inkRoot=root.getObjectByName('Support')
 const hit=(stage.cues||[]).find?.((e:any)=>e.kind==='jump'||e.event==='jump')
 if(!alpha&&Number.isFinite(paper?.scale)&&paper.scale>0&&paper.origin?.length===3){
   const mat=new T.ShaderMaterial({
     transparent:true,depthWrite:false,uniforms:{clock:time,landing:{value:hit?.t??-10},deck:{value:new T.Vector3()},height:{value:paper.scale}},
     vertexShader:`varying vec2 grid; varying vec2 location;
       void main(){
         grid=position.xy;
         vec4 world=modelMatrix*vec4(position,1.);
         location=world.xz;
         gl_Position=projectionMatrix*viewMatrix*world;
       }`,
     fragmentShader:`varying vec2 grid; varying vec2 location;
       uniform float clock,landing,height;
       uniform vec3 deck;
       void main(){
         vec2 q=grid*6.;
         vec2 f=max(fwidth(q),vec2(.0001));
         vec2 stroke=abs(fract(q+.5)-.5)/f;
         float line=1.-smoothstep(.08,.75,min(stroke.x,stroke.y));
         float fade=1.-smoothstep(.6,2.9,length(grid));
         float r=length(location-deck.xz)/height;
         float age=clock-landing;
         float wave=(1.-smoothstep(.005,.014,abs(r-1.25*age)))*smoothstep(0.,.16,age)*(1.-smoothstep(.27,.95,age));
         float ao=deck.y>-100.?exp(-8.*r*r)*.18:0.;
         gl_FragColor=vec4(.045,.225,.78,(.105*line*fade+.49*wave+ao)*min(1.,fade*3.));
       }`})
   const matDeck=mat.uniforms.deck.value as T.Vector3
   if(!inkRoot)matDeck.y=-200
   const ground=new T.Mesh(new T.PlaneGeometry(7,7),mat)
   ground.scale.setScalar(paper.scale);ground.rotation.x=-Math.PI/2
   ground.position.fromArray(paper.origin);ground.position.y-=.0003
   ground.onBeforeRender=()=>{inkRoot?.getWorldPosition(matDeck)}
   ground.renderOrder=-2
   dispose.add(mat);root.add(ground)
 }
 const composite=document.createElement('canvas');composite.width=width;composite.height=height
 const ctx=composite.getContext('2d',{alpha:true})!
 // Explicit readback prevents the Metal compositor from racing an offscreen
 // multisampled WebGL canvas when compositing into the 2D title layer.
 const pixels=new Uint8Array(width*height*4)
 const layer=document.createElement('canvas');layer.width=width;layer.height=height
 const layerCtx=layer.getContext('2d')!
 const bitmap=layerCtx.createImageData(width,height)
 const framing:Framing[]=stage.frames||[]
 const bg=ctx.createRadialGradient(width*.48,height*.34,0,width*.48,height*.34,width*.69)
 if(neutral){
   bg.addColorStop(0,'#4a6283');bg.addColorStop(.57,'#263a58');bg.addColorStop(1,'#101b2e')
 }else{
   bg.addColorStop(0,'#ffffff');bg.addColorStop(.57,paper?'#f3f7ff':'#fafdff');bg.addColorStop(1,paper?'#d8e5ff':'#e0edfc')
 }
 function draw(t:number,override?:Framing){
    t=T.MathUtils.clamp(t,0,duration);time.value=t
    if(action){action.paused=false;mixer.setTime(t)}
    root.updateMatrixWorld(true)
    const move=override||cameraAt(framing,t)
    if(!data.cameras.length){
      if(dolly.length){
        const j=dolly.findIndex(row=>row[0]>=t),b=j<0?dolly.length-1:Math.max(1,j),a=b-1
        const f=T.MathUtils.clamp((t-dolly[a][0])/(dolly[b][0]-dolly[a][0]),0,1)
        const pos=dolly[a].map((x,k)=>x+(dolly[b][k]-x)*f)
        center.fromArray(pos,1);eye.fromArray(pos,4)
      }
      const orbit=new T.Spherical().setFromVector3(eye.clone().sub(center))
      orbit.theta+=(move?.yaw??0)*Math.PI/180;orbit.phi-=(move?.pitch??0)*Math.PI/180;orbit.makeSafe()
      cam.position.setFromSpherical(orbit).add(center);cam.lookAt(center)
    }
    cam.zoom=move?.zoom||1;cam.updateProjectionMatrix()
    for(const {mesh,rule,material} of drawables){
      if(rule.trace&&mesh.geometry.index){
        // An indexed loft can draw itself one successive cross section at a time.
        const [start,end,erase,finish]=rule.trace
        const total=mesh.geometry.index.count
        const at=(s:number,e:number)=>3*Math.floor(total*T.MathUtils.clamp((t-s)/(e-s),0,1)/3)
        const first=finish>erase?at(erase,finish):0
        mesh.geometry.setDrawRange(first,Math.max(0,at(start,end)-first))
      }
      if(rule.hide)mesh.visible=t>=rule.hide[0]&&t<rule.hide[1]
      if(rule.fade){
        const [a,b,c,d]=rule.fade
        material.transparent=true;material.opacity=smooth((t-a)/(b-a))*(1-smooth((t-c)/(d-c)));mesh.visible=material.opacity>.001
      }
      if(alpha&&rule.tag==='overlay')mesh.visible=false
    }
    renderer.render(scene,cam)
    ctx.clearRect(0,0,width,height)
    if(!alpha){
      ctx.fillStyle=dolly.length?bg:stage.background||bg;ctx.fillRect(0,0,width,height)
      if(stage.sky){
       const [a,b,c,d]=stage.sky
       ctx.globalAlpha=smooth((t-a)/(b-a))*(1-smooth((t-c)/(d-c)))
       const sky=ctx.createLinearGradient(0,0,0,height)
       sky.addColorStop(0,'#719cf5');sky.addColorStop(.54,'#c3efff');sky.addColorStop(1,'#f6fbff');ctx.fillStyle=sky;ctx.fillRect(0,0,width,height)
       ctx.globalAlpha=1
      }
    }
    const gl=renderer.getContext()
    gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels)
    for(let y=0;y<height;y++)bitmap.data.set(pixels.subarray(y*width*4,(y+1)*width*4),(height-y-1)*width*4)
    layerCtx.putImageData(bitmap,0,0)
    ctx.drawImage(layer,0,0)
    if(!alpha&&stage.title){
      const {text,start=0,x=.5,y=.8,size=.07,colour='#101c38'}=stage.title
      const fade=smooth((t-start)/.5)
      if(stage.title.style==='ink')drawSignature(ctx,String(text).slice(0,32),x,y,size,t-start,width,height,colour)
      else if(fade>0){ctx.save();ctx.fillStyle=colour;ctx.globalAlpha=fade;ctx.font='700 '+(size*width)+'px "Avenir Next", "Helvetica Neue", sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.letterSpacing=(-size*width*.05)+'px';ctx.fillText(text,x*width,(y+.022*(1-fade))*height);ctx.restore()}
    }
    return composite
 }
 return {draw,duration,soundtrack,framing,entry:frame,name:clip?.name||'',scripted:!!data.cameras.length,close(){
    mixer.stopAllAction();root.traverse(o=>{if(o instanceof T.Mesh)o.geometry.dispose()})
    dispose.forEach(m=>{for(const v of Object.values(m))if(v instanceof T.Texture)v.dispose();m.dispose()})
    env.dispose();renderer.dispose();renderer.forceContextLoss()
 }}
}
