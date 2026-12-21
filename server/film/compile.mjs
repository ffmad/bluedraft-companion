import {writeFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {Matrix4,Quaternion} from 'three'
import {V,vec,d,unit,tau,seed} from './geometry.mjs'
import {landscape,ground} from './terrain.mjs'
import {mechanism} from './motion.mjs'
import {validateStageShotPlan,evaluateStageShotCinematographyFrames} from '../stage-shot.mjs'

const exec=promisify(execFile)
const round=n=>+n.toFixed(8),mm=v=>vec(v).multiplyScalar(.001).toArray().map(round)
const {sin,cos}=Math
export const digest=s=>createHash('sha256').update(s).digest('hex')
export const json=(dir,name,data)=>writeFile(join(dir,name+'.json'),JSON.stringify(data))
function unwrap(frames){
  for(let i=1;i<frames.length;i++)for(let j=0;j<3;j++){
    const v=frames[i][1];v[j]-=360*Math.round((v[j]-frames[i-1][1][j])/360)
  }
}
function verifyMotion(plan,b,rig,elevation){
  const spec=validateStageShotPlan(plan)
  const frames=evaluateStageShotCinematographyFrames({spec,resolvedActors:spec.actors})
  const last=[],positions=[],report={frames:frames.length,method:b.motion,stanceChecks:0,maxSlipMm:0,maxJointGapMm:0,maxStanceErrorMm:0}
  for(const [i,{actors}] of frames.entries()){
    const point=(id,length)=>{
      const {translation,rotation,scale}=actors[id]
      const p=V(length*.001,0,0).applyMatrix4(new Matrix4().compose(V(...translation),new Quaternion(...rotation),V(...scale)))
      return V(p.x,-p.z,p.y).multiplyScalar(1000)
    }
    positions.push(point('Canopy',0).x)
    if(b.motion==='walk')for(let j=0;j<b.count;j++){
      const p=point('Toe'+j,rig.lower)
      report.maxJointGapMm=Math.max(report.maxJointGapMm,point('Toe'+j,0).distanceTo(point('Link'+j,rig.upper)))
      if(!rig.leg(i/24,j).planted){last[j]=null;continue}
      report.stanceChecks++
      report.maxStanceErrorMm=Math.max(report.maxStanceErrorMm,Math.abs(p.z-elevation(p.x,p.y)-rig.sole))
      if(last[j])report.maxSlipMm=Math.max(report.maxSlipMm,p.distanceTo(last[j]))
      last[j]=p
    }
  }
  report.travelMm=positions.at(-1)-positions[0]
  if(!(report.travelMm>0&&report.maxSlipMm<.2&&report.maxStanceErrorMm<.2&&report.maxJointGapMm<.2))throw Error('Motion failed the contact or travel check')
  return report
}
// Relighting, renaming or recalling a personal finish must not move the set.
export function setSeed(b){
  const placement=[b.terrain,b.density,b.motion,b.count,b.span,b.profile]
  return parseInt(digest(JSON.stringify(placement)).slice(0,8),16)
}
export async function compileFilm(dir,b,seconds,signal){
  const models=new Map(),actors=[],geometry={},hash=setSeed(b)
  const elevation=ground(hash,b.terrain),rig=mechanism(b,seconds,elevation)
  const track=(rate,f,transform=x=>x)=>Array.from({length:seconds*rate+1},(_,i)=>[round(i/rate),transform(f(i/rate)),'linear'])
  async function save(id,object,pose,hz=48){
    signal.throwIfAborted()
    let model=models.get(object)
    if(!model){model=id+'.glb';models.set(object,model);geometry[model]={triangles:await object.save(dir,id)}}
    const a={id,model}
    if(pose){
      const data=track(hz,pose)
      for(let j=0;j<3;j++){
        if(!data[0][1][j])continue
        const list=data.map(([t,res,e])=>[t,j===0?mm(res[j]):res[j].map(round),e])
        if(j===1)unwrap(list)
        a[['pos','rot','scale'][j]]=list.every(f=>String(f[1])===String(list[0][1]))?list[0][1]:list
      }
    }
    actors.push(a)
  }
  await rig.emit(save)
  const az=t=>d*(b.yaw+b.orbit*.5*sin(t*tau/seconds))
  const target=t=>{
    const a=az(t),offset=9+1.4*sin(t*tau/5)
    return V(rig.forward(t)-sin(a)*offset,cos(a)*offset,elevation.guide(rig.forward(t),0)+(b.motion==='roll'?58:b.motion==='walk'?72:90)+.5*sin(t*tau/5))
  }
  const camera={pos:track(24,t=>target(t).add(unit(az(t)).multiplyScalar(830*cos(d*b.pitch)+7*cos(t*tau/5)))
    .add(V(0,0,830*sin(d*b.pitch)+6*cos(t*tau/seconds))),mm),
    target:track(24,target,mm),roll:b.roll,fov:b.fov,fstop:b.aperture}
  const [el,temp,power]={dusk:[9,4010,10],noon:[42,5570,14],golden:[15,4520,18],sunrise:[12,4160,16]}[b.time]
  const plan={frames:seconds*24,fps:24,size:seconds===3?[768,432]:[1280,720],seed:hash%2000000,engine:'pt',spp:seconds===3?8:32,denoise:'oidn',
    tone:'agx_punchy',ev:.12,bloom:.11,sun:{az:b.sunAngle,el,temp,power,angle:2.8},
    cinema:{shutter:150,samples:3,lockFocus:true,viewport:{taa:4,fill:0,ev:0},
      intent:{subjectId:'Canopy',anchor:rig.anchor,framing:[.48,.36],radius:.029,style:'follow',allowCrossings:true}},
    camera,actors}
  await landscape(save,dir,plan,b,hash,elevation)
  const motion=verifyMotion(plan,b,rig,elevation)
  for(const [file,record] of Object.entries(geometry)){
    signal.throwIfAborted()
    try{
      const {stdout}=await exec('gltf_validator',['-o','-m',join(dir,file)],{signal,timeout:12000})
      const result=JSON.parse(stdout)
      Object.assign(record,{validator:result.validatorVersion,errors:result.issues.numErrors,warnings:result.issues.numWarnings})
      if(record.errors!==0)throw Error('Invalid GLB '+file)
    }catch(e){
      if(e.code!=='ENOENT')throw Error('Asset validation failed on '+file,{cause:e})
      record.validator='unavailable'
    }
  }
  const timeline={schema:'bluedraft.editorial.v1',title:b.title,fps:24,size:plan.size,
    shots:[{id:'crossing',kind:'stage_shot',plan:'plan.json'}],
    audio:{score:'footsteps.wav',score_db:0,master_gain_db:0},qa:{verify_visual:true,verify_boundaries:true,verify_sync:true,max_lag_ms:8}}
  await writeFile(join(dir,'footsteps.wav'),score(seconds,rig.contacts,hash,b))
  await json(dir,'assembly',{geometry,motion,actorCount:actors.length,setSeed:hash})
  return {plan,timeline,motion}
}

// A seeded stereo sound bed. Impacts follow the actual support transitions.
function score(seconds,contacts,hash,b){
  const hz=48000,len=seconds*hz,bytes=Buffer.alloc(44+len*4),rnd=seed(hash)
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8)
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(2,22)
  bytes.writeUInt32LE(hz,24);bytes.writeUInt32LE(hz*4,28);bytes.writeUInt16LE(4,32)
  bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(len*4,40)
  const pulse=new Float32Array(len)
  for(const time of contacts){
    const start=Math.round(time*hz),key=rnd(149,206)
    for(let j=0;j<hz*.17&&start+j<len;j++){
      const t=j/hz
      pulse[start+j]+=.064*Math.exp(-42*t)*(sin(t*tau*key)+.6*sin(t*tau*2.2*key))+
        .045*Math.exp(-t*94)*rnd(-1,1)+.011*Math.exp(-24*t)*sin(t*tau*key*12.3)
    }
  }
  const wind=[0,0]
  for(let i=0;i<len;i++){
    const t=i/hz,pan=sin(t*.85),fade=Math.min(1,t*8,(seconds-t)*8)
    for(let c=0;c<2;c++){
      wind[c]=wind[c]*.966+rnd(-1,1)*.034
      const hum=.012*sin(tau*(b.motion==='hover'?107:69)*t+sin(tau*b.cycles*t))
      const chirp=(t+c*.25)%2.71
      const meadow=b.terrain==='meadow'?.008*Math.exp(-chirp*10)*sin(tau*chirp*(2810+chirp*2630)):0
      const out=(pulse[i]||0)*(1+(c*2-1)*.19*pan)+hum+meadow+wind[c]*(.14+.06*sin(3*t))
      bytes.writeInt16LE(Math.round(Math.tanh(out*2.3)*fade*30000),44+i*4+c*2)
    }
  }
  return bytes
}
