import {Quaternion,Vector3} from 'three'
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {runTool} from '../build-input.mjs'
import {only,ok,word} from './scene-shapes.mjs'
import {digest} from './compile.mjs'

// Attach a rigid prop's origin to one picked material point. Every local
// animation uses the parent's own GLB clock, even across an editorial cut.
export async function surfaceTracks(dir,actors,geometry,samples,pose,seconds,signal){
  const attached=actors.filter(a=>a.surface)
  if(!attached.length)return pose
  ok(attached.length<=12,'Use at most twelve deforming attachments per scene')
  const controls=[]
  for(const item of attached){
    const p=item.surface
    only(p,'actor revision node triangle bary swing_length_m','surface')
    const target=actors.find(a=>a.id===word(p.actor)),g=geometry[p.actor]
    ok(target&&!target.surface&&!actors.some(a=>a.parent===item.id)&&g?.performance?.clip&&
      !g.performance.choices?.length,'Pick a surface on one authored clip')
    ok(item!==target&&!item.performance&&!item.parent&&!item.pos&&!item.rot&&!item.motion&&!item.bands,
      'A rigid attachment takes its full pose from the picked triangle')
    if(p.swing_length_m!=null)ok(samples.every(row=>{
      const now=row.get(p.actor)
      return now.p.distanceTo(samples[0].get(p.actor).p)<1e-8&&Math.abs(now.q.w)>1-1e-8&&Math.abs(now.scale-1)<1e-8
    }),'Use an unscaled, upright, fixed outer frame for a swinging charm')
    ok(g.performance.sourceHash===p.revision,'The surface revision changed. Pick the attachment again.')
    const path=join(dir,g.file)
    ok(g.model===digest(await readFile(path)),'Changed attachment source')
    const req={op:'surface_track',node:p.node,triangle:p.triangle,bary:p.bary,revision:g.model,
      duration_s:seconds,clip:g.performance.clip,swing_length_m:p.swing_length_m}
    const reply=JSON.parse(await runTool(process.env.BLUEDRAFT_BIN||'bluedraft',['motion','--model',g.file],dir,signal,JSON.stringify(req)))
    const series=key=>reply.tracks?.find(x=>x.node==='attachment'&&x.path===key)?.values
    const pts=series('translation'),rot=series('rotation')
    ok(reply.revision===g.model&&pts?.length===samples.length&&rot?.length===samples.length,'Invalid attachment track')
    const positions=pts.map(([x,y,z])=>new Vector3(x,-z,y).multiplyScalar(1000))
    const rotations=rot.map(([x,y,z,w])=>new Quaternion(x,-z,y,w).normalize())
    geometry[item.id].surface={...p,indices:reply.indices,track:digest(JSON.stringify(reply.tracks))}
    controls.push((frame,t)=>{
      const k=Math.min(samples.length-2,Math.max(0,Math.floor(t*48))),u=Math.min(1,Math.max(0,t*48-k))
      const parent=frame.get(p.actor)
      frame.set(item.id,{
        p:positions[k].clone().lerp(positions[k+1],u).multiplyScalar(parent.scale).applyQuaternion(parent.q).add(parent.p),
        q:rotations[k].clone().slerp(rotations[k+1],u).premultiply(parent.q),
        scale:parent.scale*(item.scale??1)})
    })
  }
  const apply=(frame,t)=>{for(const control of controls)control(frame,t);return frame}
  samples.forEach((frame,i)=>apply(frame,i/48))
  return t=>apply(pose(t),t)
}
