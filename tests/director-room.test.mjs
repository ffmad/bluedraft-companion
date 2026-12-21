import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {Readable} from 'node:stream'
import {mkdtemp,writeFile,readFile,realpath,rm,copyFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {creativePreferences,recallDirection,craftNotebook,lenses} from '@bluedraft/brain/cinema-direction.mjs'
import {measureAudio,filmEvidence} from '../server/film/playback.mjs'
import {receiveCut,validateReview,directionChoice,remembered,scopedAdvice,startScreen} from '../server/film/screening.mjs'
import {randomUUID} from 'node:crypto'

const temp=async t=>{
  const path=await mkdtemp(join(await realpath(tmpdir()),'director-test-'))
  t.after(()=>rm(path,{recursive:true,force:true}))
  return path
}
const pick={practice:'performance',topic:'acting',instruction:'Hold the reaction for the next cut',scope:'project',policy:'keep',at:.2}
test('taste stays human, scoped, partitioned, optional and revocable',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const book=creativePreferences(db)
  const identity={project:'p',partition:'default',hash:'abc',origin:'one',seconds:2}
  book.remember(identity,pick)
  book.remember({...identity,project:'q',origin:'two'},{...pick,policy:'avoid',scope:'personal'})
  assert.deepEqual(book.list({...identity,partition:'remake'},true),[])
  assert.deepEqual(remembered({db},{id:'p'},false),[])
  assert.equal(remembered({db},{id:'p'},true)[0].policy,'keep')
  assert.equal(remembered({db},{id:'q'},true)[0].policy,'avoid')
  assert.deepEqual(scopedAdvice(remembered({db},{id:'p'},true),['material']),[])
  assert.deepEqual(recallDirection(book.list(identity,true),['advertising']),[])
  assert.throws(()=>book.remember(identity,{...pick,at:2}))
  assert.throws(()=>book.remember(identity,{...pick,scope:'public'}))
  const row=book.list(identity,false)[0]
  assert.throws(()=>book.forget(identity,{...row,hash:'changed'}))
  book.forget(identity,row)
  assert.deepEqual(book.list(identity,false),[])
  assert.equal(Object.keys(lenses).length,12)
  assert.ok(JSON.stringify(craftNotebook(['performance','advertising'])).length>500)
})
test('audio timeline retains opposing stereo channels and distinguishes silence',()=>{
  const buf=Buffer.alloc(24000*4)
  for(let i=4800;i<20000;i++){
    const v=Math.round(29000*Math.sin(i/20))
    buf.writeInt16LE(v,4*i);buf.writeInt16LE(-v,4*i+2)
  }
  const a=measureAudio(buf)
  assert.equal(a.samples,24000)
  assert.equal(a.windows.length,50)
  assert.equal(a.windows[14].phase,-1)
  assert.equal(a.accents[0],.2)
  assert.equal(a.quiet,false)
  assert.equal(measureAudio(Buffer.alloc(480*4)).quiet,true)
})
const note={at:.22,until:.6,priority:'fix',practice:'sound',seen:'Tone masks contact',change:'Pull the tone back at contact'}
const review={practices:['editing','sound'],notes:[note],verdict:'keep',limits:'Small tiles',sound:'Loud tone',protect:'Silhouette',judgment:'Almost there'}
test('ground timing in decoded frames, require listening and elevate a blocking note',()=>{
  const report={cut:{seconds:1,frames:[{at:0},{at:.2}],audio:{present:true,quiet:false}}}
  const result=validateReview(review,report)
  assert.equal(result.notes[0].frame,1)
  assert.equal(result.verdict,'revise')
  for(const patch of [{at:-1},{at:1},{until:.1},{until:1.5},{practice:'editing'},{practice:'invented'},{seen:''}]){
    assert.throws(()=>validateReview({...review,notes:[{...note,...patch}]},report))
  }
})
function upload(header,content){
  const buf=Buffer.alloc(65536,32)
  buf.write(JSON.stringify({action:'screen',provider:'local',model:'observer',prompt:'Read this',sizes:[content.length],consent:true,...header}))
  const req=Readable.from([buf.subarray(0,6),buf.subarray(6),content])
  req.headers={'content-length':String(content.length+65536)}
  return req
}
test('no arbitrary filenames, consent required, declared lengths checked',async t=>{
  const dir=await temp(t)
  await assert.rejects(receiveCut(upload({consent:false},Buffer.from('x')),dir))
  await assert.rejects(receiveCut(upload({sizes:[2]},Buffer.from('x')),dir))
  await receiveCut(upload({sizes:[1,2],file:'../wrong'},Buffer.from('xyz')),dir)
  assert.equal(await readFile(join(dir,'reference.mp4'),'utf8'),'yz')
})
test('offline screening decodes a real edit, anchors advice to both clips, cancels and rejects a changed movie',{skip:process.env.BD_TEST_NATIVE_SCENE!=='1'},async t=>{
  const root=await temp(t),id='film-'+randomUUID()
  const file=join(root,'example.mp4')
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=256x144:r=24:d=1','-f','lavfi','-i','sine=frequency=340:duration=1','-c:v','libx264','-c:a','aac',file])
  const bytes=await readFile(file)
  let calls=0
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  const host={root,brain:{db},models:{prepare:async()=>({images:true,async send(prompt,imgs,work){
    calls++
    assert.match(prompt,/halfSeconds/)
    assert.ok(imgs.length>=2)
    for(const name of imgs)assert.ok((await readFile(join(work,name))).length>500)
    return JSON.stringify(calls===1?{...review,notes:[]}:review)
  }})}}
  const job=await startScreen(host,upload({sizes:[bytes.length,bytes.length]},Buffer.concat([bytes,bytes])),id)
  await job.finished
  assert.equal(job.state.status,'ready',job.state.message)
  assert.equal(calls,2)
  assert.equal(job.state.screening.frames,24)
  assert.equal(job.state.screening.audio.samples,24000)
  const body={action:'rememberDirection',id,consent:true,hash:job.state.screening.sha,...pick}
  await assert.rejects(directionChoice(host,{...body,consent:false}))
  assert.equal((await directionChoice(host,body)).choices.length,1)
  for(const name of ['reference','cut']){
    const path=join(root,id,name+'.mp4')
    await writeFile(path,'stale')
    await assert.rejects(directionChoice(host,body))
    await copyFile(file,path)
  }
  const stopped=await startScreen(host,upload({},bytes),'film-'+randomUUID())
  stopped.abort.abort();await stopped.finished
  assert.equal(stopped.state.status,'cancelled')
  assert.equal(calls,2)
  const silent=join(root,'silent.mp4')
  execFileSync('ffmpeg',['-v','error','-i',file,'-an','-c:v','copy',silent])
  await mkdir(join(root,'refs'))
  const data=await filmEvidence(root,silent,null,AbortSignal.timeout(15000))
  assert.equal(data.report.cut.audio.present,false)
  assert.equal(data.report.cut.count,24)
})
test('studio screens the exported film after full rehearsals and carries scoped taste through final review',{skip:process.env.BD_TEST_NATIVE_SCENE!=='1'},async t=>{
  const {produceScene}=await import('../server/film/scene-production.mjs')
  const {validateRequest}=await import('../server/film/producer.mjs')
  const root=await temp(t),db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  creativePreferences(db).remember({origin:'prior',project:'old',partition:'default',hash:'original',seconds:2},{...pick,scope:'personal'})
  const request=validateRequest({action:'start',consent:true,provider:'fixture',model:'local',prompt:'Pose a pair of actors',seconds:3,output:'film',screen:true,creative:true,notes:[]})
  const state={id:'film-'+randomUUID(),started:Date.now(),seconds:3,status:'running'}
  const dir=join(root,state.id)
  const scene={title:'Poses',intention:'A question answered',materials:{surface:['478dea',.35]},actors:[
    {id:'root',parts:[['box','surface',[30,20,25,2]]]},{id:'child',use:'root',parent:'root',pos:[0,0,50]}],
    sounds:[[1.45,.3,880,700,.075,.12,0]],shots:[{subject:'child',eye:[0,-146,43],target:[0,0,25],fov:39}]}
  const treatment={practices:['performance'],intent:'Clear answer',techniques:['Reaction'],mustSee:['Two poses'],accents:[.75]}
  const prompts=[]
  const model={images:true,async send(prompt,photos){
    prompts.push({prompt,photos})
    if(photos[0]?.startsWith('refs/screen'))return JSON.stringify(review)
    if(!photos.length)return JSON.stringify({tool:'stage',treatment,scene})
    const boards=photos.filter(p=>p.includes('/take'))
    if(boards.length===1)return JSON.stringify({tool:'revise',critique:'Separate the reaction',patch:{actors:[{id:'child',pos:[20,0,48]}]}})
    return JSON.stringify({tool:'choose',choice:'A',decision:'Separation',a:'Frame A',b:'Frame B',limitations:'Edges',
      evidence:[{a:[1,true,'First composition'],b:[1,true,'Second composition']}]})
  }}
  await produceScene({root,brain:{db},models:{prepare:async()=>model}},request,state,AbortSignal.timeout(150000))
  const report=JSON.parse(await readFile(join(dir,'creation.json')))
  const delivered=JSON.parse(await readFile(join(dir,'.prompt-result.json')))
  assert.equal(delivered.status,'ready')
  assert.equal(delivered.screening?.verdict,'revise',delivered.screeningError)
  assert.equal(delivered.screening.frames,72)
  assert.equal(delivered.screening.audio.samples,72000)
  assert.equal(delivered.screening.memories[0].instruction,pick.instruction)
  const {createHash}=await import('node:crypto')
  const film=await readFile(join(dir,'revisions',delivered.revision,'film.mp4'))
  assert.equal(delivered.screening.sha,createHash('sha256').update(film).digest('hex'))
  assert.equal(report.calls.at(-1).role,'screening')
  assert.equal(report.takes.length,2,report.calls.map(c=>c.issue).join(' '))
  assert.equal(report.director.monitor,true)
  assert.ok(prompts.every(p=>p.prompt.includes(pick.instruction)))
  assert.ok(prompts.at(-1).prompt.includes('halfSeconds'))
  assert.equal(prompts.at(-2).photos.filter(p=>p.includes('motion')).length,2)
  for(const step of report.takes){
    const r=JSON.parse(await readFile(join(dir,'rehearsal'+step.trial+'.json')))
    assert.equal(r.frames.length,72)
    assert.equal(r.audio.samples,72000)
  }
})
test('texture tracks match signed movement and abstain on blank frames',async()=>{
  const {motionTracks}=await import('../server/film/film-tracks.mjs')
  const tracks=dx=>{
    const frames=Array.from({length:13},(_,i)=>{
      const buf=Buffer.alloc(480*270*3)
      if(dx!==null)for(let y=68;y<188;y++)for(let x=92;x<246;x++){
        const a=(y*480+x+i*dx)*3
        buf.fill(((x*72941)^(y*7963))&255,a,a+3)
      }
      return buf
    })
    return motionTracks({times:frames.map((_,i)=>i/12),pixels:i=>frames[i]},new AbortController().signal)[0]
  }
  for(const d of [2,-2]){
    const paths=tracks(d)
    assert.ok(paths.motion.filter(r=>r[2]===12*d&&r[3]===0).length>=2)
  }
  assert.equal(tracks(null).tracks,0)
})
test('spectral evidence resolves a decaying stereo tone without inventing a cue in silence',async()=>{
  const {acousticCues}=await import('../server/film/ear.mjs')
  const pcm=Buffer.alloc(4*24000)
  assert.equal(acousticCues(pcm,measureAudio(pcm)).length,0)
  for(let k=0;k<18000;k++){
    const sample=Math.round(20000*Math.sin(2*Math.PI*523.25*k/24000)*Math.exp(-k/2500))
    pcm.writeInt16LE(sample,4*(k+2400))
    pcm.writeInt16LE(-sample,4*(k+2400)+2)
  }
  const [cue]=acousticCues(pcm,measureAudio(pcm))
  assert.equal(cue.at,.1)
  assert.ok(Math.abs(cue.samples[0][2][0][0]-523)<2)
  assert.ok(cue.drop20Ms>=220&&cue.drop20Ms<=280)
})
test('unknown is neither a demonstrated miss nor an approval, and cannot beat a complete take',async()=>{
  const {judgeEvidence}=await import('../server/film/scene-craft.mjs')
  const treatment={mustSee:['Audible landing']},boards=[[1],[1]]
  const choice={choice:'A',evidence:[{a:[1,null,'Indeterminate'],b:[1,false,'Missing sound']}]}
  const review=judgeEvidence(treatment,boards,choice)
  assert.deepEqual(review.uncertain,treatment.mustSee)
  assert.deepEqual(review.missed,[])
  choice.evidence[0].b[1]=true
  assert.throws(()=>judgeEvidence(treatment,boards,choice))
})

test('detailed observations survive intact and malformed feedback names the exact field',()=>{
  const report={cut:{seconds:1,frames:[{at:0},{at:.2}],audio:{present:true,quiet:false}}}
  const seen='Compare the silhouette with the stationary edge. '.repeat(24)
  assert.equal(validateReview({...review,notes:[{...note,seen}]},report).notes[0].seen,seen.trim())
  assert.throws(()=>validateReview({...review,limits:'x'.repeat(2500)},report),/limits exceeds 2400/)
  assert.throws(()=>validateReview({...review,notes:[{...note,change:' '}]},report),/Missing change/)
})

test('a pitched tone among sparse hits retains every audible grid check, including delayed hits',async()=>{
  const {compareEditorialAudio}=await import('../server/editorial.mjs')
  const rate=48000,count=rate*3
  const mix=(shift=0)=>{
    const pcm=new Float32Array(count*2)
    for(let i=0;i<count;i++){
      const t=i/rate-shift, j=(t-.203)*rate
      const a=t>1&&t<2?.12*Math.sin(2*Math.PI*t*400):j>=0&&j<3300?.08*Math.sin(j*.09+j*j*.000042)*Math.sin(Math.PI*j/3300):0
      pcm[i*2]=pcm[i*2+1]=a
    }
    return {channels:2,rate,pcm,segments:[{t:0,index:0,count}],samples:count}
  }
  const master=mix(),sync=compareEditorialAudio(master,master,3)
  assert.deepEqual(sync.quietGrid.map(w=>w.state),['weak','ambiguous','weak'])
  assert.deepEqual(sync.windows.map(w=>w.state),['matched','ambiguous'])
  assert.equal(sync.windows[1].source,1.5)
  assert.equal(sync.maxAbsoluteLagMs,0)
  assert.ok(compareEditorialAudio(mix(.04),master,3).maxAbsoluteLagMs>35)
})

test('video seek, aborted playback and a subsequent suffix read close each request once',async t=>{
  const {Writable}=await import('node:stream')
  const {createPromptFilm}=await import('../server/film/producer.mjs')
  const root=await temp(t),id='film-'+randomUUID()
  const host=createPromptFilm({editorialDir:root})
  t.after(()=>host.close())
  await mkdir(join(root,id))
  const bytes=Buffer.alloc(1024*1024,0x24)
  bytes.write('END',bytes.length-3)
  await writeFile(join(root,id,'cut.mp4'),bytes)
  await writeFile(join(root,id,'.prompt-result.json'),JSON.stringify({id,status:'ready',output:'screening'}))
  async function get(range,interrupt){
    let status,headers
    const parts=[]
    const res=new Writable({write(chunk,_,next){
      parts.push(chunk)
      if(interrupt)this.destroy()
      next()
    }})
    res.setHeader=()=>{}
    res.writeHead=(code,h)=>{status=code;headers=h;res.headersSent=true}
    await host.handle({req:{method:'GET',headers:{range}},res,url:new URL('http://localhost/api/prompt-film?id='+id+'&media=film'),
      onHost:true,sendJson(){assert.fail('must not write a second response')}})
    return {status,headers,data:Buffer.concat(parts)}
  }
  const first=await get('bytes=0-',true)
  assert.ok(first.data.length>0&&first.data.length<bytes.length)
  assert.equal((await get('bytes=5000000-')).status,416)
  const last=await get('bytes=-3')
  assert.equal(last.status,206)
  assert.equal(last.headers['Content-Length'],3)
  assert.equal(last.data.toString(),'END')
})

test('subsonic drift is separated from content, without erasing audible bass or concealing a shifted signal',async()=>{
  const {listeningEvidence,sameTimeAudio}=await import('../server/film/playback.mjs')
  const track=(drift,extra=0,delay=0)=>{
    const raw=Buffer.alloc(24000*4*3)
    for(let i=0;i<72000;i++){
      const t=2*Math.PI*(i-delay)/24000
      const value=drift*Math.sin(3*t)+.11*Math.sin(330*t)+extra*Math.sin(74*t)
      raw.writeInt16LE(Math.round(30000*value),4*i)
      raw.writeInt16LE(Math.round(-30000*value),4*i+2)
    }
    return listeningEvidence(raw)
  }
  const a=track(0),b=track(.62),bass=track(0,.32),offset=track(0,0,35)
  assert.ok(b.metrics.rawRms>a.metrics.rawRms+10)
  assert.ok(b.metrics.possibleDrift&&!a.metrics.possibleDrift)
  assert.ok(Math.abs(a.metrics.rms-b.metrics.rms)<.3)
  assert.ok(bass.metrics.rms>a.metrics.rms+8)
  assert.ok(sameTimeAudio(a.band.pcm,b.band.pcm)>.98)
  assert.ok(sameTimeAudio(a.band.pcm,offset.band.pcm)<0)
  assert.equal(sameTimeAudio(a.band.pcm,new Float32Array(18)),null)
})
