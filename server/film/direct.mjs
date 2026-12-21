import {visibility} from "./visibility.mjs"
import {join} from 'node:path'
import {writeFile} from 'node:fs/promises'
import {adviseCinematography} from '@bluedraft/brain/cinema-direction.mjs'
import {createCineSession} from '../cine-session.mjs'
import {preflightStageShot,evaluateStageShotCinematographyFrames} from '../stage-shot.mjs'
import {resolveConfinedPath} from '../editorial.mjs'
import {json} from './compile.mjs'

const mean=xs=>xs.reduce((sum,n)=>sum+n,0)/xs.length
const bound=(x,limit)=>Math.max(-limit,Math.min(limit,x))
export const resolvePlan=(dir,plan)=>preflightStageShot(plan,{baseDir:dir,allowedRoots:[dir],resolveConfinedPath})
export function evaluate(plan,frames,poses){
  const intent=plan.cinema.intent
  // Camera impulses need adjacent poses. Only observed frames carry light and visibility.
  const seen=new Map(frames.map(e=>[e.frame,e]))
  const dense=poses.map(({frame,t,eye,target,fov,roll,shift})=>seen.get(frame)??{frame,t,eye,target,fov,roll,shift})
  const advice=adviseCinematography({frames:dense,intent:{...intent,sensorHeightMm:36}})
  const x=mean(frames.map(f=>f.subject.x))-intent.framing[0]
  const y=mean(frames.map(f=>f.subject.y))-intent.framing[1]
  const subject=mean(frames.map(f=>f.light.subjectLuma))
  const background=mean(frames.map(f=>f.light.backgroundLuma))
  const visible=Math.min(...frames.map(f=>f.subject.visibleFraction))
  const clipped=Math.max(...frames.map(f=>f.light.clippedFraction))
  const errors=advice.findings.filter(f=>f.severity==='error').length
  return {x,y,subject,background,visible,clipped,advice,errors,frames,
    cost:errors*10+(100-(advice.score??0))/100+Math.hypot(x,y)*3+Math.max(0,.7-visible)+Math.max(0,clipped-.035)}
}
const mismatch=(a,b)=>Math.abs(a.subject-b.subject)+Math.abs(a.background-b.background)
export async function direct(dir,plan,signal,preview){
  const session=createCineSession({workDir:join(dir,'.scouts'),signal})
  const sample=async(engine,label)=>{
    const pre=await resolvePlan(dir,plan),frames=evaluateStageShotCinematographyFrames(pre)
    const evidence=[]
    for(const frame of [0,Math.floor(plan.frames/2),plan.frames-1]){
      signal.throwIfAborted()
      const f=await session.renderFrame(pre,frames,{frame,engine,width:640,height:360,spp:engine==='pt'?6:1,preview:true})
      if(!f.strictPass)throw Error('Scout render rejected')
      evidence.push(f.evidence)
      if(frame>0&&frame<plan.frames-1){
        await writeFile(join(dir,label+'.png'),f.image)
        preview(label)
      }
    }
    return evaluate(plan,evidence,frames)
  }
  try{
    const initial=await sample('pt','before')
    let final=initial,attempt=null
    const {x,y,subject,clipped}=initial
    if(Math.hypot(x,y)>.012 || subject<.25 || clipped>.055 || subject>.67){
      const original=structuredClone(plan.camera),ev=plan.ev
      const v=1.6*Math.tan(plan.camera.fov*Math.PI/360)
      const dx=bound(x,.042)*v*16/9,dz=-bound(y,.08)*v
      for(let i=0;i<plan.camera.target.length;i++){
        const u=plan.camera.target[i][1],p=plan.camera.pos[i][1],a=Math.atan2(p[1]-u[1],p[0]-u[0])
        for(const t of [u,p]){t[0]-=Math.sin(a)*dx;t[1]+=Math.cos(a)*dx;t[2]+=dz}
      }
      plan.ev+=clipped>.055?-.32:subject<.25?.32:subject>.67?-.24:0
      attempt=await sample('pt','adjusted')
      if(attempt.errors<=initial.errors && attempt.visible>=initial.visible-.025 && attempt.cost<initial.cost &&
         (attempt.advice.score??0)>=(initial.advice.score??0)) final=attempt
      else {plan.camera=original;plan.ev=ev}
    }
    const rt=await sample('realtime','viewport')
    const viewport=plan.cinema.viewport
    const delta=target=>bound(Math.log2(Math.max(.02,target[0])/Math.max(.02,target[1]))*2,.78)
    viewport.ev=bound(delta([final.background,rt.background]),.42)
    viewport.fill=bound(delta([final.subject,rt.subject])-viewport.ev*.62,.79)
    const adjusted=await sample('realtime','balanced')
    const keep=mismatch(adjusted,final)<mismatch(rt,final)&&adjusted.errors<=rt.errors&&adjusted.clipped<Math.max(rt.clipped+.01,.05)
    if(!keep){viewport.ev=0;viewport.fill=0}
    const support=await visibility(session,dir,plan,signal)
    const decisions={support,initial,attempt,chosen:final===initial?'before':'adjusted',rt,adjusted,keep,
      visibility:final.visible,viewport,unbalanced:mismatch(rt,final),balanced:mismatch(keep?adjusted:rt,final)}
    await json(dir,'direction',decisions)
    if(!support.passed)throw Error('The terrain hides the moving parts. Reduce planting or raise the camera.')
    if(final.advice.score===null||final.errors||final.visible<.5||!Number.isFinite(final.cost))
      throw Error('Preview stopped before final rendering. '+final.advice.summary)
    preview(decisions.chosen)
    return {score:final.advice.score,correction:decisions.chosen,viewportMatched:keep}
  }finally{await session.close()}
}
