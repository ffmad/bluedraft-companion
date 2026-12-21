// All scene measurements come from the bound rig. The director only chooses
// relative placement and intent. The host resolves these to metres once.
import {ok} from './scene-shapes.mjs'
const add=(a,b)=>a.map((x,i)=>x+b[i])
const mul=(a,s)=>a.map(x=>x*s)
export function planMarks({body,parent,keep,beats,rig}){
  const old=parent?.stage
  const p=body.stage??old?.settings??{}
  ok(p&&typeof p==='object'&&!Array.isArray(p),'Choose a stage.')
  const hasStage=p.enabled??(beats.some(b=>['tap','reach'].includes(b.kind))||/\b(platform|marker|plinth|step onto)\b/i.test(body.prompt))
  if(!hasStage){
    ok(!keep||!old,'Keep the set while protecting a beat.')
    return
  }
  const [lo,hi]=rig.bounds
  const a=rig.joints[0].position,span=hi[1]-lo[1]
  ok(span>=.015&&span<=25,'Check the model scale before setting marks.')
  const val=(k,f,l,h)=>{
    const v=p[k]??f
    ok(Number.isFinite(v)&&v>=l&&v<=h,'Choose a valid '+k+' for this stage.')
    return v
  }
  const deck=!!(p.deck??/platform|plinth|shelf/i.test(body.prompt))
  const settings={enabled:true,deck,side:val('side',.5,-1,1),depth:val('depth',.42,0,1),
    height:val('height',.22,.01,3),speed:val('speed',/moving|drift/i.test(body.prompt)?.085:0,-.6,.6),
    offset:val('offset',.52,-1.2,1.2),distance:val('distance',.46,.15,1.5)}
  if(p.signature!=null){
    ok(typeof p.signature==='string'&&p.signature.length<=32&&!/[\x00-\x1f]/.test(p.signature),'Use up to 32 characters for your closing title.')
    if(p.signature.trim())settings.signature=p.signature.trim()
  }
  if(keep&&old)ok((old.settings.signature??'')===(settings.signature??'')&&Object.keys(settings).every(k=>settings[k]===old.settings[k]),'Clear protection to move the set.')
  const {side,depth,height,speed,distance,offset}=settings
  const direction=side<0?-1:1
  const chains=rig.joints.map((joint,j)=>{
    const seq=[]
    const role=/^(forelimb|hindlimb)/.exec(joint?.role)?.[1]
    while(role&&joint?.role?.startsWith(role)){
      seq.unshift(joint.position)
      joint=rig.joints.find(x=>x.id===joint.parent)
      if(seq.length>rig.joints.length)throw Error('Invalid arm chain')
    }
    if(seq.length<3)return
    const length=seq.slice(1).reduce((sum,pt,i)=>sum+Math.hypot(...pt.map((v,k)=>v-seq[i][k])),0)
    return {seq,length,j,role}
  }).filter(Boolean).sort((u,v)=>direction*(v.seq.at(-1)[0]-u.seq.at(-1)[0]))
  // Prefer a free manipulator. A floor-bearing limb can only reach
  // briefly: keep the lifted goal near its own rest pose.
  const tips=chains.filter(c=>!rig.joints.some(j=>j.parent===rig.joints[c.j].id))
  // Match the rig's support_band. A tall crest or antenna changes framing
  // but should not move the target from a free hand down to a foot.
  const heightRef=Math.max(span,.25*Math.hypot(...hi.map((x,i)=>x-lo[i])))
  const bodyHeight=Math.min(heightRef,2.5*Math.max(.25*heightRef,a[1]-lo[1]))
  const lowest=Math.min(...tips.map(c=>c.seq.at(-1)[1]))
  const band=Math.max(lowest+.16*bodyHeight,lo[1]+.22*bodyHeight)
  const free=tips.find(c=>c.role==='forelimb'&&c.seq.at(-1)[1]>band)
  const candidates=tips.length>=4?tips:tips.filter(c=>c.role==='forelimb')
  const middle=candidates.reduce((s,c)=>s+c.seq.at(-1)[0],0)/Math.max(1,candidates.length)
  const chosen=free??candidates.filter(c=>direction*(c.seq.at(-1)[0]-middle)>0)
    .sort((u,v)=>v.seq.at(-1)[2]-u.seq.at(-1)[2])[0]??chains[0]
  const paw=chosen&&!free
  const shoulder=chosen?.seq[0]??a
  const arm=chosen?.length??.2*span
  const marker=paw?add(chosen.seq.at(-1),mul([.054*side,.095+.072*depth,.125+.115*depth],arm)):
    add(shoulder,mul([.56*side,-.24+.19*depth,.46+.45*depth],arm))
  const velocity=[speed,0,0]
  const soles=rig.joints.filter(j=>j.position[1]<=lo[1]+span*.15&&/^(?:fore|hind)limb/.test(j.role))
  const footprint=Math.max(0,...soles.map(j=>Math.max(Math.abs(j.position[0]-a[0]),Math.abs(j.position[2]-a[2]))))
  const width=Math.max(span*.32,(hi[0]-lo[0])*.57,footprint+span*.128)
  const deckAt=[a[0]+offset*span,lo[1]+height,a[2]+Math.max(span*distance,width+footprint+.075*span)]
  const base=add(deckAt,mul(velocity,-body.seconds*.76))
  const eye=add(a,[.32*span*direction,.48*span,2.6*span])
  // Expose a target, not a wrist position, to the eyes. Aim through
  // the reaching palm to the near hemisphere of the held object.
  const attention=add(marker,mul([direction*.53,paw?.065:-.14,.84],.087*span))
  let time=parent?.frames.slice(0,keep).reduce((x,y)=>x+y,0)??0
  let landed=parent?.score?.slice(0,keep).some(b=>b.deck_origin)
  const inputs=beats.map(b=>{
    const beat={...b}
    const dynamic=add(base,mul(velocity,(time+.77*b.frames)/48))
    if(b.kind==='look'){
      if(b.focus==='camera'){
        const center=landed?dynamic:a
        beat.target_world=add(center,[.34*span*direction,lo[1]+.72*span-(landed?lo[1]:a[1]),1.25*span])
      }
      else if(b.focus==='away'){delete beat.target_world;beat.yaw_deg=-direction*45;beat.pitch_deg=-15}
      else beat.target_world=b.focus==='platform'||landed?dynamic:attention
    }
    if(b.kind==='tap'||b.kind==='reach'){
      beat.target_world=marker;beat.side=direction;beat.gaze_world=attention
    }
    if(b.kind==='jump'&&deck){
      ok(!landed,'Use one jump per platform.')
      landed=true
      Object.assign(beat,{target_world:dynamic,deck_origin:base,height_m:Math.max(.25*span,height*1.14),distance_m:Math.hypot(dynamic[0]-a[0],dynamic[2]-a[2])})
    }
    if(landed){beat.support_height_m=base[1];beat.support_velocity_mps=velocity}
    if(b.kind==='recoil')beat.distance_m=0
    time+=b.frames
    return beat
  })
  return {inputs,stage:{settings,base,velocity,span,width,marker,paw:!!paw,floor:lo[1],root:a,eye,side:direction}}
}
