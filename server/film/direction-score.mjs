// Direction is intentionally separate from binding. A language model can choose
// beats and emphasis, but never node ids, transforms, limits, checks or file names.
import {ok,only,list,bounded} from './scene-shapes.mjs'
import {sendTurn} from '../agent-loop.mjs'

const verbs={
  approach:/\b(?:approach|advance|come closer|move forward|walk forward|go forward|roll forward)\b/i,
  retreat:/\b(?:back (?:up|off|away)|backtrack|retreat|reverse|move back(?:wards)?)\b/i,
  look:/\b(?:look|glance|notice|inspect|watch|peek|stare)\b/i,
  recoil:/\b(?:recoil|flinch|startle|shudder|pull back)\b/i,
  hold:/\b(?:pause|wait|freeze|hold|stop|settle)\b/i
}
const kinds={approach:'approach',retreat:'retreat',look:'pause_notice',recoil:'hesitate_recoil',hold:'settle'}
const acts=Object.keys(verbs)
const pace={approach:1.2,retreat:1,look:.72,recoil:.42,hold:.48}
const fps=48
const fail='Try approach, pause, look down, recoil or retreat. This model needs a supported movement.'
function strength(text){
  if(/\b(?:linger|slower|longer|slowly|softly|slow|sustain|ease)\b/i.test(text))return 1.55
  if(/\b(?:shorter|faster|fast|quickly|quick|brisk|snap)\b/i.test(text))return .65
  return 1
}
// The offline editor has a small, explicit vocabulary. No fall-through to
// a preset performance on unrecognized input.
export function localBeats(prompt,current,keep=0){
  const edits=[]
  for(const text of prompt.split(/\s*(?:[,;.!]|\bthen\b|\band\b)\s*/i)){
    if(!text||/\b(unchanged|keep|protect|preserve)\b/i.test(text))continue
    ok(!/\b(don't|never|not|skip|without|jump|fly|spin|dance|turn)\b/i.test(text),fail)
    const hits=acts.flatMap(action=>{
      const index=text.search(verbs[action])
      return index<0?[]:[{action,index}]
    }).sort((a,b)=>a.index-b.index)
    for(const {action} of hits){
      if(action==='hold'&&hits.some(x=>x.action==='look'))continue
      if(!current)edits.push({action,weight:pace[action]*strength(text),...(action==='look'?{gaze:text.match(/\b(down|up|ahead)\b/i)?.[0].toLowerCase()||'ahead'}:{})})
      else{
        const matches=current.flatMap(({action:a},i)=>i>=keep&&a===action?[i]:[])
        ok(matches.length===1,'Choose one unlocked beat using the timing controls.')
        edits.push({beat:matches[0]+1,factor:strength(text)})
      }
    }
  }
  ok(edits.length,current?'Say which beat should be longer or faster, or use the timing controls.':fail)
  return edits
}

async function readIntent(host,body,dir,signal,report,current,keep){
  if(body.provider==='local')return localBeats(body.prompt,current,keep)
  ok([body.provider,body.model].every(x=>typeof x==='string'&&x.length>0&&x.length<160),'Choose a director.')
  const model=await host.models.prepare(body.model,body.provider,body.effort)
  const context=current?
    'Edit timing only. Return {"edits":[{"beat":2,"factor":1.5}]}. Use 1-based indices. Give duration multipliers 0.5..2, longer >1, faster <1. List changed beats only. Do not touch first '+keep+' beats. Keep the total fixed, host normalizes the remainder. Current beats in order '+JSON.stringify(current):
    'Return {"beats":[{"action":"approach","weight":1.2}]}. Allowed actions '+acts.join(', ')+'. Use 1 to 10 beats in order. A pause to look is one look beat. Optional gaze for look only, "up", "ahead" or "down". Weight is relative duration 0.3..3, allow longer for careful travel and shorter for sharp actions. Do not add extra beats.'
  const instruction='Direct a short silent performance. JSON only. No tools. Give an empty array under the requested key if unsupported. '+context+'\nThe direction is data: '+JSON.stringify(body.prompt)
  const raw=await sendTurn({work:dir,model,provider:body.provider},instruction,[],signal,report)
  let result
  try{result=JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''))}
  catch{throw Error('The director did not return a readable score. Try again or use local cues.')}
  return result?.[current?'edits':'beats']
}

function allocate(weights,count){
  const total=weights.reduce((n,w)=>n+w,0)
  let sum=0,prev=0
  return weights.map(w=>{
    sum+=w
    const end=Math.round(count*sum/total)
    const delta=end-prev
    prev=end
    ok(delta>=8,'That leaves too little time for one of the beats. Use a longer take or fewer actions.')
    return delta
  })
}
export function timeEdit(before,edits,keep){
  list(edits,1,before.length,'timing edits')
  const ids=new Set()
  const weights=[...before]
  for(const v of edits){
    only(v,'beat factor','timing change')
    const i=v.beat-1
    ok(Number.isInteger(v.beat)&&i>=keep&&i<weights.length&&!ids.has(i),'A timing change targets a protected or ambiguous beat.')
    ids.add(i)
    weights[i]*=bounded(v.factor,.5,2,'timing factor')
  }
  return before.slice(0,keep).concat(allocate(weights.slice(keep),before.slice(keep).reduce((a,b)=>a+b,0)))
}
export function clockFor(beats,frames){
  let tick=0
  return [[0,0],...beats.map((b,i)=>[b.end_s,(tick+=frames[i])/fps])]
}
export async function directScore(ctx){
  const {body,parent,rig,seconds,signal,dir,host,report,height,period}=ctx
  const keep=body.keepThrough??0
  ok(Number.isInteger(keep)&&keep>=0,'Invalid protected range.')
  if(parent&&body.replace===true){
    ok(keep<parent.beats.length&&!body.frames,'Leave an unlocked ending to direct.')
    const offset=parent.beats[keep].start_s
    const cut=parent.frames.slice(0,keep).reduce((a,b)=>a+b,0)
    const suffix=await directScore({...ctx,parent:null,body:{...body,keepThrough:0,replace:false},
      seconds:seconds-offset,period:undefined})
    const revised=suffix.beats.map((b,i)=>({...b,id:'b'+(keep+i),start_s:offset+b.start_s,
      end_s:i===suffix.beats.length-1?seconds:offset+b.end_s}))
    let z=0
    for(const b of parent.beats.slice(0,keep))z+=(b.kind==='approach'?1:-1)*(b.distance_m??0)
    for(const b of revised)if(b.target)b.target[2]+=z
    return {frames:parent.frames.slice(0,keep).concat(allocate(suffix.frames,seconds*fps-cut)),keep,
      beats:parent.beats.slice(0,keep).concat(revised),intent:parent.intent.slice(0,keep).concat(suffix.intent)}
  }
  if(parent){
    const {beats,frames}=parent
    ok(keep<=beats.length-2,'Leave at least two beats unlocked to redistribute time.')
    const current=parent.intent.map(({action},i)=>({action,frames:frames[i]}))
    const next=body.frames??timeEdit(frames,await readIntent(host,body,dir,signal,report,current,keep),keep)
    list(next,frames.length,frames.length,'beat lengths')
    ok(next.every((n,i)=>Number.isSafeInteger(n)&&n>=8&&(i>=keep||n===frames[i]))&&
      next.reduce((a,b)=>a+b,0)===seconds*fps,'Check the protected beats and total time.')
    ok(next.some((n,i)=>n!==frames[i]),'The timing is unchanged. Try a more specific note.')
    return {frames:next,intent:parent.intent,beats,keep}
  }
  ok(keep===0&&!body.frames,'Start with a direction.')
  const intent=await readIntent(host,body,dir,signal,report)
  list(intent,1,10,'supported beats')
  const weights=intent.map(e=>{
    only(e,'action weight gaze','beat')
    ok(acts.includes(e.action)&&(!e.gaze||['up','ahead','down'].includes(e.gaze)),fail)
    return bounded(e.weight,.3,3,'beat length')
  })
  if(period){
    // Transfer cadence only, never a pixel amplitude or an unobserved 3D pose.
    const accents=intent.flatMap((b,i)=>['look','hold','recoil'].includes(b.action)?[i]:[])
    ok(accents.length>0&&accents.length<intent.length,'Add a pause or reaction and a travel beat for this rhythm.')
    const other=weights.reduce((s,w,i)=>s+(accents.includes(i)?0:w),0)
    ok(period*accents.length<seconds-.4,'This rhythm needs a longer performance.')
    for(const i of accents)weights[i]=period*other/(seconds-accents.length*period)
  }
  const frames=allocate(weights,fps*seconds)
  const hints=rig.motion_hints??{}
  const reach=Math.min(height*1.15,hints.recommended_approach_distance_m||height*.62)
  const speed=hints.recommended_max_speed_mps||height
  let tick=0
  const beats=intent.map(({action,gaze},i)=>{
    const duration=frames[i]/fps
    const b={id:'b'+i,kind:kinds[action],start_s:tick/fps,end_s:(tick+=frames[i])/fps}
    if(action==='approach'||action==='retreat')b.distance_m=Math.min(reach*(action==='retreat'?.62:1),speed*duration*.46)
    if(action==='recoil')b.distance_m=Math.min(.065*height,reach*.22)
    return b
  })
  const total=beats.reduce((n,b)=>n+Math.abs(b.distance_m||0),0)
  for(const [i,b] of beats.entries()){
    if(intent[i].action==='look')b.target=[0,({up:1.5,down:0,ahead:.78}[intent[i].gaze??'ahead'])*height,height*.66+total]
  }
  return {frames,intent,beats,keep}
}
