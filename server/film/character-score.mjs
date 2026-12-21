import {execFile} from 'node:child_process'
import {sendTurn} from '../agent-loop.mjs'
import {ok} from './scene-shapes.mjs'

// Browser preview images are never used for measurement. Restrict demuxing to
// a single movie stream on stdin, with external data references disabled.
export async function videoFrames(data,seconds,signal){
  ok(typeof data==='string'&&data.length<16*1024*1024,'Use a short MP4 up to 12 MB.')
  const movie=Buffer.from(data,'base64')
  ok(movie.toString('base64')===data&&movie.toString('ascii',4,8)==='ftyp','Choose a standard MP4.')
  const count=Math.max(12,Math.min(144,4*Math.round(seconds*6)))
  const image=await new Promise((resolve,reject)=>{
    const proc=execFile(process.env.FFMPEG_BIN||'ffmpeg',['-v','error','-nostdin','-max_pixels','16777216','-threads','2','-protocol_whitelist','pipe','-f','mov','-i','pipe:0','-an','-sn','-dn','-map','0:v:0',
      '-vf','fps='+count+'/'+seconds+',scale=320:320:force_original_aspect_ratio=decrease','-frames:v',String(count+2),'-c:v','mjpeg','-q:v','2','-f','image2pipe','pipe:1'],
      {signal,encoding:'buffer',maxBuffer:12*1024*1024,timeout:20000},(err,b)=>err?reject(Error('Could not decode this clip on the host. Use a short fast-start MP4 with FFmpeg installed.')):resolve(b))
    proc.stdin.on('error',()=>{});proc.stdin.end(movie)
  })
  const frames=[]
  for(let start=0;start<image.length;){
    const end=image.indexOf(Buffer.from([255,217]),start)
    ok(end>start&&image.readUInt16BE(start)===0xffd8,'Incomplete movie frame.')
    frames.push(image.subarray(start,end+2).toString('base64'));start=end+2
  }
  ok(Math.abs(frames.length-count)<=1,'Check duration and frame rate.')
  frames.length=Math.min(count,frames.length)
  while(frames.length<=count)frames.push(frames.at(-1))
  return frames
}

const actions={
  approach:'approach|advance|walk|run|come closer|move forward',look:'look|glance|peek|notice|watch|inspect|stare|gaze',
  hesitate:'hesitate|pause|hold|wait|play it cool|freeze',recoil:'recoil|startle|flinch|jerk back',retreat:'retreat|back away|reverse',
  settle:'settle|stop|rest|land|relax',jump:'leap|hop|jump|spring',glide:'glide|soar|fly|swim',wave:'wave|flap',
  crouch:'crouch|duck|curl|squat',turn:'turn|twist',tap:'tap|touch|poke|press|nudge|flick',reach:'reach|extend'
}
const attitudes={curious:/curio|inquisitive|alert|quizzical/,cautious:/careful|cautio|nerv|timid|wary|afraid/,
  overconfident:/cocky|brav|proud|confident|smug|cool|planned|was the plan/,embarrassed:/embarrass|sheepish|shy|awkward|bashful/}
const faceWords=['blink','wink','squint','widen','smile','frown','gasp']
function expressionWords(sentence){
  const words=[],r={}
  const pattern=/\b(blink|wink|squint|widen|smil(?:e|ing)|grin|frown|gasp|wide[ -]eyed)(?:s|ed|ing|ning)?\b/g
  for(const hit of sentence.matchAll(pattern)){
    const word=hit[1].replace(/^(smiling|grin)$/,'smile').replace(/^wide[ -]eyed$/,'widen')
    const part=faceWords.indexOf(word)<4?'still_eyes':'still_mouth'
    const before=sentence.slice(0,hit.index).split(/[,;.!?]|\b(?:then|but)\b/).at(-1)
    if(/\b(?:do not|don't|never|without|avoid|no|mustn't|not|skip)\b/.test(before)){r[part]=true;continue}
    if(word==='wink')r.wink_side=/\bright\b/.test(sentence)?1:-1
    if(!words.includes(word))words.push(word)
  }
  if(words.length)r.expression=words
  return r
}
const anchors=['marker','platform','camera','away']
function clauses(text){
  const raw=text.toLowerCase().replaceAll('’',"'")
  const hits=[]
  for(const [kind,verbs] of Object.entries(actions))
    for(const m of raw.matchAll(new RegExp('\\b('+verbs+')(?:s|es|ing|ed)?\\b','g')))hits.push({kind,pos:m.index,end:m.index+m[0].length})
  const excluded=new Set(),beats=[],positions=[]
  hits.sort((a,b)=>a.pos-b.pos)
  for(const [i,{kind,pos,end}] of hits.entries()){
    const left=raw.slice(i?hits[i-1].end:0,pos).split(/[,;.!?]|\b(?:then|and|but|instead)\b/).at(-1)
    if(/\b(?:do not|don't|no|never|without|avoid|mustn't|not|skip)\b/.test(left)){excluded.add(kind);continue}
    if(/\b(?:keep|protect|preserve|unchanged|leave)\b/.test(left))continue
    // An independent subject can move before the actor reacts.
    if(/\b(?:ball|drop|marker|prop|dot|platform)\s*$/.test(left)&&!/\b(?:at|the character)\s*$/.test(left))continue
    const right=raw.slice(end,hits[i+1]?.pos).split(/[,;!?]|\.(?!\d)|\b(?:then|and|but)\b/)[0]
    const s=left+' '+right
    const attitude=Object.keys(attitudes).find(k=>attitudes[k].test(s))
    const number=/\b(\d+(?:\.\d+)?|half|one|two|three|four|five|six|seven|eight|nine|ten)\s*(ms|seconds?|secs?|s)\b/.exec(s)
    const seconds=number?(Number(number[1])||({half:.5,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10})[number[1]]||0)/(number[2]==='ms'?1000:1):undefined
    const pace=/slow|linger|drawn.out|patient|deliberate|careful/.test(s)?1.65:/swift|quick|brief|sudden|fast|snapp|instantly/.test(s)?.58:1
    const intensity=/gentl|soft|subtle|little|lightly|low\b|tiny/.test(s)?.65:/hard|bold|high\b|big|sharp|wild|strong/.test(s)?1.32:undefined
    const focus=/camera|at us|viewer|audience|at me/.test(right)?'camera':/away/.test(right)?'away':/platform|shelf|step/.test(right)?'platform':/ball|dot|drop|target|marker|prop/.test(right)?'marker':undefined
    // Time on screen reflects effort and legibility. Contrast a quick
    // recoil with a longer suspended look. Explicit seconds still win.
    const emphasis={recoil:.4,crouch:.64,look:1.22,hesitate:.79,settle:.77,jump:1.34,reach:1.15,tap:1.13}
    positions.push(pos)
    beats.push({kind,pace:pace*(emphasis[kind]??1),attitude:attitude??(kind==='hesitate'&&/cool/.test(raw.slice(pos,end))?'overconfident':undefined),seconds,intensity,focus,side:/\bleft\b/.test(s)?-1:/\bright\b/.test(s)?1:undefined})
  }
  // "Wink and smile" is simultaneous. "Blink, then grin" has two
  // beats. Facial accents next to an action do not consume a new beat.
  let start=0
  const annotated=[]
  for(const chunk of raw.split(/([,;!?]|\.(?!\d)|\bthen\b)/)){
    const end=start+chunk.length
    const group=beats.filter((_,i)=>positions[i]>=start&&positions[i]<end)
    const face=expressionWords(chunk)
    if(group.length){
      Object.assign(group.at(-1),face)
      annotated.push(...group)
    }else if(face.expression){
      annotated.push({kind:'hesitate',face_only:true,...face})
    }else if(annotated.length)Object.assign(annotated.at(-1),face)
    start=end
  }
  return {beats:annotated,excluded}
}
export function cues(text){return clauses(text).beats.map(b=>b.kind)}

function allocate(beats,budget){
  const fixed=beats.map(b=>b.seconds==null?0:Math.round(b.seconds*48))
  const flexible=beats.filter(b=>b.seconds==null)
  const extra=budget-fixed.reduce((a,b)=>a+b,0)-flexible.length*8
  ok(fixed.every((n,i)=>beats[i].seconds==null||n>=8)&&extra>=0,'Give each action at least eight frames. Increase the duration or shorten the holds.')
  const sum=flexible.reduce((s,b)=>s+(b.pace??1),0)
  let w=0
  const out=beats.map(({seconds,pace,...b},i)=>{
    let frames=fixed[i]
    if(!frames){
      frames=8-Math.round(extra*w/sum)
      w+=pace??1
      frames+=Math.round(extra*w/sum)
    }
    if(pace&&pace!==1)b.anticipation??=Math.min(.43,Math.max(.08,.23*pace))
    return {...b,frames}
  })
  if(!flexible.length&&extra>0){
    if(extra<8||beats.length===10)out.at(-1).frames+=extra
    else out.push({kind:'hesitate',frames:extra})
  }
  return out
}
export async function scoreCharacter({host,dir,signal,body,parent,keep=0,report}){
  const budget=48*body.seconds-(parent?.frames.slice(0,keep).reduce((a,b)=>a+b,0)??0)
  const note=body.prompt?.trim()
  ok(note&&note.length<=700,'Describe an action.')
  const local=clauses(note)
  let beats=local.beats
  // A note about an existing landing edits that action in place. Do not
  // discard the jump that made it possible, or manufacture a second jump.
  const previous=parent?.score?.slice(keep)
  if(previous?.some(b=>b.kind==='jump')&&/\bland(?:s|ing)?\b/i.test(note)&&!beats.some(b=>b.kind==='jump')&&!body.model){
    const next=previous.map(b=>({...b}))
    const landing=next.findIndex(b=>b.kind==='jump')
    const attitude=Object.keys(attitudes).find(k=>attitudes[k].test(note.toLowerCase()))
    if(attitude){
      for(let i=landing;i<next.length;i++){
        if(i>landing+1&&/\bonly\b/i.test(note))break
        next[i].attitude=attitude
        if(next[i].kind==='jump')next[i].recovery=attitude==='embarrassed'?.37:.2
        if(next[i].kind==='look'&&/away/i.test(note))next[i].focus='away'
      }
      return next
    }
  }
  if(!body.model&&previous?.length&&/\b(?:only|just|add|replace|give)\b/i.test(note)&&beats.some(b=>b.expression)){
    const face=expressionWords(note.toLowerCase())
    const target=beats.filter(b=>!b.face_only).at(-1)?.kind
    const i=target?previous.findLastIndex(b=>b.kind===target):previous.length-1
    ok(i>=0,'That action is protected or missing. Select a later action to revise.')
    return previous.map((b,j)=>{
      if(j!==i)return b
      const merged={...b,...face}
      for(const [mask,eye] of [['still_eyes',true],['still_mouth',false]]){
        const applies=k=>(faceWords.indexOf(k)<4)===eye
        if(face.expression?.some(applies))delete merged[mask]
        else if(!face[mask])merged.expression=[...(merged.expression??[]),...(b.expression??[]).filter(applies)]
      }
      return merged
    })
  }
  if(body.model){
    const model=await host.models.prepare(body.model,body.provider,body.effort)
    const set=body.stage??parent?.stage?.settings
    const limits=set?.enabled?' The actor already stands within reach of the prop. Use hold/hesitate, look or crouch to anticipate a touch. Do not add approach, glide, turn or retreat unless explicitly requested. The platform accepts one jump. A target already moves in response to a tap. For an address to the audience use a final look with focus camera.':''
    const instruction='Direct a readable performance in '+budget/48+' seconds. Return JSON {"beats":[{"kind":"look","attitude":"curious","focus":"marker","pace":1.25,"intensity":0.85}]} only. 1–10 actor actions. Honor negation, explicit seconds and protected actions. Props are separate actors. Kinds '+Object.keys(actions).join(', ')+'. Optional attitude '+Object.keys(attitudes).join(', ')+'. Optional focus '+anchors.join(', ')+'. Optional expression array with one eye cue (blink, wink, squint, widen) and/or one mouth cue (smile, frown, gasp) on that beat only when explicitly requested. Optional seconds for explicit timings only. Pace is relative duration .4–2, intensity .45–1.5, anticipation/recovery .08–.4. Vary timing, attention, holds and reaction so the audience understands why. Do not repeat protected '+JSON.stringify(parent?.actions.slice(0,keep)??[])+'.'+limits+' Prior score '+JSON.stringify(previous?.map(({kind,frames,attitude,focus})=>({kind,frames,attitude,focus}))??[])+'. User direction '+JSON.stringify(note)
    const plan=JSON.parse(await sendTurn({work:dir,model,provider:body.provider},instruction,[],signal,report))
    const proposed=plan.beats??plan.actions?.map(kind=>({kind}))
    ok(Array.isArray(proposed)&&proposed.length<=10,'The director did not return a short performance.')
    const explicit=beats.filter(b=>b.seconds!=null)
    beats=proposed.map(b=>{
      ok(b&&Object.hasOwn(actions,b.kind)&&!local.excluded.has(b.kind),'The proposed performance conflicts with your direction.')
      const row={kind:b.kind}
      for(const [k,min,max] of [['pace',.4,2],['intensity',.45,1.5],['anticipation',.08,.4],['recovery',.08,.4],['seconds',1/6,10]]){
        if(b[k]!=null){ok(Number.isFinite(b[k])&&b[k]>=min&&b[k]<=max,'Invalid direction timing.');row[k]=b[k]}
      }
      if(Object.hasOwn(attitudes,b.attitude))row.attitude=b.attitude
      if(anchors.includes(b.focus))row.focus=b.focus
      if(b.expression!=null){
        ok(Array.isArray(b.expression)&&b.expression.length<=2&&b.expression.every(e=>faceWords.includes(e)),'Invalid expression cue.')
        row.expression=b.expression
      }
      const index=explicit.findIndex(e=>e.kind===b.kind)
      if(index>=0)row.seconds=explicit.splice(index,1)[0].seconds
      return row
    })
    ok(!explicit.length,'A timed action was omitted. Try the local score.')
  }
  ok(beats.length>0&&beats.length<=10&&budget>=beats.length*8,'Use up to ten actions. Try look, crouch, leap, settle.')
  return allocate(beats,budget)
}

// Only server-minted organic animations with one tightly packed float clock.
function readClip(bytes,name){
  const end=20+bytes.readUInt32LE(12),doc=JSON.parse(bytes.toString('utf8',20,end))
  const anim=doc.animations.find(x=>x.name===name),bin=Buffer.from(bytes.subarray(end+8))
  ok(anim?.extras?.bluedraft?.source==='organic','Expected a character take.')
  function array(idx,n){
    const a=doc.accessors[idx],v=doc.bufferViews[a.bufferView]
    ok(!v.byteStride&&a.componentType===5126&&v.byteLength===a.count*n*4&&!a.sparse,'Unsupported capture channel.')
    return new Float32Array(bin.buffer,bin.byteOffset+(v.byteOffset||0)+(a.byteOffset||0),a.count*n)
  }
  const input=anim.samplers[0].input,clock=array(input,1)
  ok(anim.samplers.every(s=>s.input===input&&s.interpolation==='LINEAR'),'Inconsistent clock.')
  return {doc,bin,anim,clock,input,array}
}
export function lockedPrefix(bytes,name,until){
  const {doc,anim,clock,array}=readClip(bytes,name)
  const count=clock.indexOf(Math.fround(until))+1
  ok(count,'Missing protected boundary.')
  const face=[],local=[],shapes=[]
  let root
  for(const c of anim.channels){
    const {node,path}=c.target,id=anim.samplers[c.sampler].output
    if(path==='weights'){
      const width=doc.meshes[doc.nodes[node].mesh].weights?.length
      const values=array(id,1)
      ok(width>0&&width<=12&&values.length===width*clock.length,'Incomplete corrective track.')
      shapes.push({node,width,keys:Array.from(values.subarray(0,width*count))})
      continue
    }
    const n=path==='rotation'?4:3
    const values=array(id,n)
    ok(values.length===n*clock.length,'Incomplete character track.')
    if(doc.nodes[node]?.extras?.bluedraftFace){
      ok(path==='translation','Unexpected facial track.')
      face.push({node,keys:Array.from({length:count},(_,i)=>Array.from(values.subarray(i*3,i*3+3)))})
    }else if(path==='rotation')local.push(values)
    else {ok(!root&&path==='translation','Unexpected body track.');root=values}
  }
  ok(root&&local.length,'Missing character motion.')
  return {times:Array.from(clock.subarray(0,count)),face,shapes,poses:Array.from({length:count},(_,i)=>({
    root:Array.from(root.subarray(i*3,i*3+3)),local:local.map(q=>Array.from(q.subarray(i*4,i*4+4))) }))}
}
// Restore exact f32 components at the boundary after quaternion normalization.
export function restorePrefix(bytes,lock){
  const {doc}=readClip(bytes,'Performance')
  const raw=Buffer.from(bytes)
  const start=28+raw.readUInt32LE(12)
  for(const anim of doc.animations){
    let rotation=0
    for(const {target,sampler} of anim.channels){
      const s=anim.samplers[sampler],a=doc.accessors[s.output],v=doc.bufferViews[a.bufferView]
      let at=start+(v.byteOffset||0)+(a.byteOffset||0)
      if(target.path==='weights'){
        const shape=lock.shapes?.find(row=>row.node===target.node)
        ok(shape && a.type==='SCALAR' && shape.keys.length===lock.times.length*shape.width &&
          a.count===doc.accessors[s.input].count*shape.width,'The corrective skin changed during this edit.')
        for(const x of shape.keys){raw.writeFloatLE(x,at);at+=4}
        continue
      }
      const face=doc.nodes[target.node].extras?.bluedraftFace
      const j=target.path==='rotation'?rotation++:-1
      const keys=face?lock.face.find(f=>f.node===target.node)?.keys:lock.poses.map(p=>j<0?p.root:p.local[j])
      ok(keys?.length===lock.times.length&&keys.length<=a.count&&keys.every(k=>k?.length===(a.type==='VEC4'?4:3)),'The facial or body rig changed during this edit.')
      for(const p of keys)for(const x of p){raw.writeFloatLE(x,at);at+=4}
    }
  }
  return raw
}
export function retimeCharacter(bytes,name,before,after){
  const {doc,anim,clock,input,bin}=readClip(bytes,name)
  const at=doc.animations.indexOf(anim)
  if(at){doc.animations[0].name=name;anim.name='Performance';doc.animations.splice(at,1);doc.animations.unshift(anim)}
  const processed=new Set()
  for(const a of doc.animations){
    const src=a.samplers[0].input
    if(processed.has(src))continue
    processed.add(src)
    const acc=doc.accessors[src],v=doc.bufferViews[acc.bufferView]
    const times=new Float32Array(bin.buffer,bin.byteOffset+(v.byteOffset||0),acc.count)
    let b=0,x=0,y=0
    for(let i=0;i<times.length;i++){
      const t=times[i]
      while(b+1<before.length&&t>Math.fround((x+before[b])/48)){x+=before[b];y+=after[b++]}
      if(x===y&&before[b]===after[b])continue
      times[i]=t===Math.fround((x+before[b])/48)?(y+after[b])/48:(y+(t*48-x)*after[b]/before[b])/48
    }
    ok(times.length===clock.length&&times.every((v,i)=>i===0||v>times[i-1]),'Clock became ambiguous.')
  }
  const json=Buffer.from(JSON.stringify(doc)),len=(json.length+3)&~3
  const hdr=Buffer.alloc(20+len+8,32);bytes.copy(hdr,0,0,20)
  hdr.writeUInt32LE(hdr.length+bin.length,8);hdr.writeUInt32LE(len,12);json.copy(hdr,20)
  hdr.writeUInt32LE(bin.length,20+len);hdr.write('BIN\0',24+len)
  return Buffer.concat([hdr,bin])
}
