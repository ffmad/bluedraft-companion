import sharp from 'sharp'
import {evaluateStageShotCinematographyFrames} from '../stage-shot.mjs'
import {preflightStageShot} from '../stage-shot.mjs'
import {resolveConfinedPath} from '../editorial.mjs'

const actor=/^(?:Canopy|Drive|Toe\d+|Link\d+|Axle\d+|Rotor\d+|Pod\d+)$/
const contact=/^(Toe|Pod)\d+$/

// Measure only the legs / wheels. An actor-only render controls for
// self-occlusion, perspective and gait at the same instant.
export async function visibility(session,dir,plan,signal){
  const counts=[]
  const maskActors=plan.actors.map(o=>o.id).filter(id=>contact.test(id))
  const frames=Array.from({length:Math.ceil(plan.frames/8)},(_,i)=>i*8)
  for(const isolated of [false,true]){
    const stage=structuredClone(plan)
    if(isolated)stage.actors=stage.actors.filter(o=>actor.test(o.id))
    stage.cinema.intent={subjectId:maskActors[0],maskActors,style:'follow',radius:.016}
    const pre=await preflightStageShot(stage,{baseDir:dir,allowedRoots:[dir],resolveConfinedPath})
    const poses=evaluateStageShotCinematographyFrames(pre)
    const pixels=[]
    for(const frame of frames){
      signal.throwIfAborted()
      const f=await session.renderFrame(pre,poses,{frame,width:448,height:252,engine:'realtime',spp:1,preview:true,returnMask:true})
      const mask=await sharp(f.mask).removeAlpha().greyscale().raw().toBuffer()
      pixels.push(mask.reduce((sum,k)=>sum+(k>=128?1:0),0))
    }
    counts.push(pixels)
  }
  const samples=frames.map((frame,i)=>({frame,visible:counts[0][i],alone:counts[1][i],
    ratio:counts[1][i]>0?Math.min(1,counts[0][i]/counts[1][i]):0}))
  const mean=samples.reduce((sum,p)=>sum+p.ratio,0)/samples.length
  return {mean,samples,passed:mean>=.7&&!samples.some((p,i)=>p.ratio<.45&&samples[i+1]?.ratio<.45)}
}
