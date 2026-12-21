import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {compileScene,assembleGlb,readScene} from '../server/film/scene-compile.mjs'
import {rig,measureMotion} from '../server/film/scene-motion.mjs'
import {patchScene} from '../server/film/scene-director.mjs'
import {inputs} from '../server/film/scene-production.mjs'
import {inspectGlbMetadata} from '../server/sequence-reel.mjs'

const part=['box','surface',[30,20,25,2]]
const scene={title:'Test',intention:'Two solids',materials:{surface:['478dea',.35]},actors:[
 {id:'root',parts:[part]},{id:'child',use:'root',parent:'root',pos:[0,0,50]}],
 shots:[{subject:'child',eye:[0,-220,50],target:[0,0,50]}]}
test('empty pins, explicit asset consent, bounded reference frames and immutable source patches',()=>{
  assert.equal(inputs({}).output,'film')
  assert.throws(()=>inputs({references:[{dataUrl:'file:///tmp/1.jpg'}]}))
  assert.throws(()=>inputs({pins:[{id:'other'}]}))
  assert.throws(()=>readScene({...scene,execute:true}))
  assert.throws(()=>readScene({...scene,actors:[{id:'../bad',parts:[part]}]}))
  assert.throws(()=>readScene({...scene,actors:[{id:'constructor',parts:[part]}]}))
  const v=patchScene(scene,{actors:[{id:'root',rot:[90,0,0]}]})
  assert.equal(scene.actors[0].rot,undefined)
  assert.deepEqual(v.actors[0].parts,[part])
  assert.equal(v.actors[1].id,'child')
})
test('nested transforms keep pivot distances under rotation and reject broken edges',()=>{
  const actors=patchScene(scene,{actors:[{id:'root',rot:[[0,[0,0,0]],[3,[180,0,0]]]}]}).actors
  const at=rig(actors,3)
  const samples=Array.from({length:145},(_,i)=>at(i/48))
  const result=measureMotion(actors,samples,[{kind:'distance',actor:'child',other:'root',min:50,max:50},
    {kind:'travel',actor:'child',min:100},{kind:'height',actor:'child',min:0}])
  assert.equal(result.failed.length,1)
  assert.equal(result.failed[0].check.kind,'height')
  assert.throws(()=>rig([{id:'x',parent:'x'}],3),/cycle/)
  assert.throws(()=>rig([{id:'x',parent:'other'}],3))
})
test('arbitrary stationary multi-actor scene, motion export, timed edits, and contact checks',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bd-scene-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const opts={seconds:3,revision:1,signal:new AbortController().signal,assets:new Map()}
  const still=await compileScene(dir,scene,opts)
  assert.equal(still.assembly.receipt.binding_valid,true)
  assert.deepEqual(still.shots[0].plan.camera.pos,[0,-.22,.05])
  assert.ok(still.assembly.motion.measurements.every(r=>!r.maxDisplacementMm))
  const revised=patchScene(scene,{actors:[{id:'child',motion:[{kind:'pendulum',axis:[1,0,0],length:123,amplitude:12}]}],
    shots:[{...scene.shots[0],until:1},{...scene.shots[0],eye:[0,220,50],until:3}]})
  const moving=await compileScene(dir,revised,opts)
  assert.deepEqual(moving.shots.map(s=>s.plan.frames),[24,48])
  const out=await assembleGlb(dir,moving,opts.signal)
  assert.equal(out.animated,true)
  assert.equal(out.validation.errors,0)
  assert.equal((await inspectGlbMetadata(join(dir,'scene.glb'))).clips[0].duration_s,3)
  await assert.rejects(compileScene(dir,{...scene,actors:[{id:'m',parts:[[...part,[0,0,0],[0,0,0],{count:1e9}]]}]},opts),/repeat/)
})

test('director moves respect authored cut times between frames and still reject invalid keys',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bd-unquantized-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const opts={seconds:3,revision:1,signal:new AbortController().signal,assets:new Map()}
  const first=scene.shots[0]
  const second={...first,until:3,eye:[[0,[0,220,0]],[2.31,[0,120,10]]]}
  const spec={...scene,shots:[{...first,until:.69},second]}
  const ready=await compileScene(dir,spec,opts)
  assert.deepEqual(ready.shots.map(s=>s.plan.frames),[17,55])
  assert.deepEqual(ready.shots[1].plan.camera.pos.at(-1)[1],[0,.12,.01])
  second.eye[1][0]=2.44
  await assert.rejects(compileScene(dir,spec,opts),/time/)
})

test('native tool runs measured sources through solve, clay, bake, survey and validation',{skip:process.env.BD_TEST_NATIVE_SCENE!=='1'},async t=>{
  const {buildAsset}=await import('../server/film/scene-director.mjs')
  const work=await mkdtemp(join(tmpdir(),'bd-native-in-scene-'))
  t.after(()=>rm(work,{recursive:true,force:true}))
  const request={idea:'A simple fixture',brief:'A turned fixture',photos:[],scope:{purpose:'film'}}
  const host={signal:AbortSignal.timeout(90000),bin:'bluedraft',job:{work,audit:[],model:{images:true},request,root:'root.bp.toml',turn:1},phase(){},assets:new Map()}
  const result=await buildAsset(host,{tool:'build',id:'die',model:{sculta:['units("mm")','stamp = cyl(26,21,segs=64) | move(0,0,10.5) | smooth(36) | unwrap(angle=5,margin=0.01) | mat("stamp",color=(0.47,0.39,0.3),roughness=0.55)']}})
  assert.equal(result.validation.errors,0)
  assert.equal(result.validation.model,host.assets.get('die').sha)
  const ran=host.job.audit.map(x=>x.tool)
  for(const stage of ['sculta.measure','mcp.load_solve','bluedraft.clay','jolteon.clay','bluedraft.bake','jolteon.finish'])assert.ok(ran.includes(stage))
  await assert.rejects(buildAsset(host,{tool:'build',id:'die'}),/fresh/)
})

test('a flexible surface follows its parent across a cut and exports variable segment lengths',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bd-surface-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const opts={seconds:3,revision:1,signal:new AbortController().signal,assets:new Map()}
  const band={id:'membrane',across:[0,1,0],sections:6,width:10,thickness:2,material:'surface',
    path:[[0,0,15],[[0,[30,0,15]],[1.5,[30,0,35]],[3,[30,0,15]]],[60,0,15]]}
  const raw=patchScene(scene,{actors:[{id:'root',pos:[[0,[0,0,0]],[3,[10,0,0]]],bands:[band]}],
    shots:[{...scene.shots[0],subject:'root',until:1.5},{...scene.shots[0],until:3}]})
  const out=await compileScene(dir,raw,opts)
  const span=plan=>plan.actors.find(a=>a.id==='membrane_0')
  const [a,b]=out.shots.map(s=>span(s.plan))
  assert.ok(a.scale[0][1][2]<a.scale.at(-1)[1][2])
  assert.deepEqual(a.scale.at(-1)[1],b.scale[0][1])
  assert.deepEqual(a.pos.at(-1)[1],b.pos[0][1])
  assert.ok(out.shots[0].plan.cinema.intent.maskActors.includes('membrane_5'))
  assert.equal(out.assembly.bindings.length,8)
  assert.ok((await assembleGlb(dir,out,opts.signal)).animated)
  raw.actors[0].bands[0].across=[1,0,0]
  await assert.rejects(compileScene(dir,raw,opts),/parallel/)
})

test('exact local remux proof binds every input and refuses a shifted track',{skip:process.env.BD_TEST_NATIVE_SCENE!=='1'},async t=>{
  const {proveExactRemux}=await import('../server/editorial.mjs')
  const {execFileSync}=await import('node:child_process')
  const {createHash}=await import('node:crypto')
  const sha=async file=>createHash('sha256').update(await readFile(file)).digest('hex')
  const dir=await mkdtemp(join(tmpdir(),'bd-remux-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const picturePath=join(dir,'video.mp4'), masterPath=join(dir,'audio.wav'), filmPath=join(dir,'film.mp4')
  const ff=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-y',...args])
  ff('-f','lavfi','-i','color=c=blue:s=128x72:r=24:d=1','-c:v','libx264',picturePath)
  ff('-f','lavfi','-i','sine=frequency=440:duration=1:sample_rate=48000','-ac','2',masterPath)
  const mux=(...args)=>ff('-i',picturePath,...args,'-i',masterPath,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','224k','-ar','48000','-ac','2','-movflags','+faststart',filmPath)
  mux()
  const spec={picturePath,masterPath,filmPath,pictureHash:await sha(picturePath),masterHash:await sha(masterPath),filmHash:await sha(filmPath)}
  assert.equal((await proveExactRemux(spec))?.method,'byte-identical-remux')
  assert.equal(await proveExactRemux({...spec,masterHash:'0'.repeat(64)}),null)
  mux('-itsoffset','0.050')
  assert.equal(await proveExactRemux({...spec,filmHash:await sha(filmPath)}),null)
})

test('strict noise retries re-expose the whole shutter with bounded samples and never mask other failures',async()=>{
  const {convergeExposure}=await import('../server/cine-session.mjs')
  const poses=[0,1,2].map(seed=>({frame:3,seed,spp:32,engine:'pt',strict:true}))
  const noise='strict shutter sample check failed: FAIL\nstrict_failures:\n  - NOISE_OK: unconverged frame (noise_p95=0.130 > 0.100)\n'
  const log=[]
  const res=await convergeExposure(async p=>{
    log.push([p.frame,p.shutter_index,p.spp])
    if(p.spp===32&&p.shutter_index===1)throw Error(noise)
    return {ok:true,frame:3,spp:p.spp,strict_pass:true,accumulating:p.shutter_index<2}
  },poses,{})
  assert.equal(res.actualSpp,64)
  assert.deepEqual(log,[[3,0,32],[3,1,32],[3,0,64],[3,1,64],[3,2,64]])
  for(const [error,expected] of [[noise,3],[noise+'  - EXP_OK: underexposed',1],['Missing image',1]]){
    let count=0
    await assert.rejects(convergeExposure(async()=>{count++;throw Error(error)},poses,{}))
    assert.equal(count,expected)
  }
})

test('direction mixes practices without subject routing, samples beats at the right cut and binds the choice to visible evidence',async()=>{
  const {readTreatment,selectFrames,judgeEvidence}=await import('../server/film/scene-craft.mjs')
  const t=readTreatment({practices:['advertising','performance'],intent:'Make the stress visible',techniques:['Offset the settle'],mustSee:['Return to rest'],accents:[1.25]},3)
  const before=selectFrames(t,{start:0,plan:{frames:24}},false)
  const after=selectFrames(t,{start:24,plan:{frames:48}},false)
  assert.deepEqual(before,[0,12,23])
  assert.deepEqual(after,[0,4,6,8,24,47])
  const x={choice:'B',evidence:[{a:[1,false,'Absent'],b:[2,true,'Visible release']}]}
  const boards=[[0,1],[0,.5,1]]
  const result=judgeEvidence(t,boards,x)
  assert.equal(result.checks[0].b.seconds,.5)
  assert.deepEqual(result.missed,[])
  assert.throws(()=>judgeEvidence(t,boards,{...x,choice:'A'}))
  assert.throws(()=>judgeEvidence(t,boards,{...x,evidence:[]}))
  assert.throws(()=>judgeEvidence(t,[boards[0],[0]],x))
  assert.throws(()=>readTreatment({...t,practices:['constructor']},3))
  assert.throws(()=>readTreatment({...t,accents:[4]},3))
  x.evidence[0].b[1]=false
  assert.deepEqual(judgeEvidence(t,boards,x).missed,['Return to rest'])
})
test('direction can strengthen checks and change timing but cannot quietly erase a verified requirement',async()=>{
  const {protectMotion}=await import('../server/film/scene-director.mjs')
  const checks=[{kind:'travel',actor:'root',min:30}]
  assert.deepEqual(protectMotion({checks},{checks:[]}).checks,checks)
  assert.deepEqual(protectMotion({checks},{checks:[{actor:'root',min:30,kind:'travel'}]}).checks,checks)
  const kept=protectMotion({checks},{checks:[{kind:'travel',actor:'root',min:1}]})
  assert.equal(kept.checks[0].min,30)
  for(const [e,x] of [['accelerate',10],['decelerate',30]]){
    const at=rig([{id:'root',pos:[[0,[0,0,0],e],[1,[40,0,0]]]}],1)
    assert.equal(at(.5).get('root').p.x,x)
  }
})

test('mounted renderer photographs the requested beats and a missed requirement redirects the real study loop',{skip:process.env.BD_TEST_NATIVE_SCENE!=='1'},async t=>{
  // Deterministic model double for control flow only. Study images, checks,
  // blind ordering, motion, compiled source and export validation are real.
  const {directScene}=await import('../server/film/scene-director.mjs')
  const {mkdir}=await import('node:fs/promises')
  const dir=await mkdtemp(join(tmpdir(),'bd-study-loop-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(join(dir,'refs'))
  const request={prompt:'Demonstrate the position of two solids.',seconds:3,output:'scene',photos:[],labels:[],notes:[]}
  const treatment={practices:['performance','explanation'],intent:'Clearly separate two shapes.',techniques:['Blocking'],mustSee:['Two shapes'],accents:[.75]}
  const state={},report={calls:[],tokens:[],takes:[],pins:[]}
  const board=(where)=>Number(where.match(/take([1-3])/)[1])
  const model={images:true,async send(prompt,photos){
    if(!photos.length)return JSON.stringify({tool:'stage',treatment,scene:{...scene,shots:[{...scene.shots[0],eye:[0,-146,43],target:[0,0,25],fov:39}]}})
    for(const p of photos)assert.ok((await readFile(join(dir,p))).length>1024)
    if(photos.length===1){
      const x=board(photos[0])===1?20:-21
      return JSON.stringify({tool:'revise',critique:'Separate in depth',patch:{actors:[{id:'child',pos:[x,0,48]}]}})
    }
    const good=photos.findIndex(p=>board(p)===3)
    const evidence=[{a:[1,good===0,'Study opening'],b:[1,good===1,'Study opening']}]
    return JSON.stringify({tool:'choose',choice:good===1?'B':'A',decision:'Separation',a:'Frame A',b:'Frame B',limitations:'Edges',evidence})
  }}
  const result=await directScene({dir,model,request,state,report,signal:AbortSignal.timeout(90000),phase(){},stage(){},assets:new Map(),bin:'bluedraft'})
  assert.equal(report.takes.length,3,report.calls.map(c=>c.issue).join(' '))
  assert.equal(report.calls.length,5)
  assert.equal(report.director.choice,3)
  assert.match(report.redirect,/Two shapes/)
  assert.deepEqual(report.director.missed,[])
  assert.ok(report.takes.every(take=>take.review.summary[0].sampleSeconds.includes(.75)))
  assert.equal(result.scene.actors[1].pos[0],-21)
  assert.equal(report.merged.validation.errors,0)
})

test('quiet sync probes are re-centred on master events only and still reveal a delayed soundtrack', async () => {
  const {compareEditorialAudio} = await import('../server/editorial.mjs')
  const rate=48000,count=rate*3
  const audio=(events,shift=0)=>{
    const pcm=new Float32Array(count*2)
    for (const t of events) {
      const offset=Math.round(rate*(t+shift))
      for(let i=0;i<3300;i++) {
        const s=.08*Math.sin(i*.09+i*i*.000042)*Math.sin(Math.PI*i/3300)
        pcm[(offset+i)*2]=pcm[(offset+i)*2+1]=s
      }
    }
    return {channels:2,rate,pcm,segments:[{t:0,index:0,count}],samples:count}
  }
  const pulses=[.183,1.23,2.726], master=audio(pulses)
  const ok=compareEditorialAudio(master,master,3)
  assert.equal(ok.quietGrid.length,3)
  assert.equal(ok.matched,3)
  assert.equal(ok.maxAbsoluteLagMs,0)
  const shifted=compareEditorialAudio(audio(pulses,.04),master,3)
  assert.deepEqual(shifted.windows.map(w=>w.source),ok.windows.map(w=>w.source))
  assert.ok(shifted.maxAbsoluteLagMs>35)
  assert.equal(compareEditorialAudio(audio([]),master,3).matched,0)
  assert.equal(compareEditorialAudio(audio([]),audio([.5,1.5,2.5]),3).quietGrid,undefined)
})

test('motion checks evaluate exact off-grid contacts and both ends of a narrow interval',()=>{
  const actors=[{id:'parent',pos:[[0,[0,0,0],'linear'],[1,[0,0,1000]]]},{id:'child',parent:'parent',pos:[0,0,7]}]
  const at=rig(actors,1)
  const grid=Array.from({length:49},(_,i)=>at(i/48))
  const size=grid.length
  const checks=[
    {kind:'height',actor:'child',from:.009,to:.009,min:16,max:16},
    {kind:'travel',actor:'child',from:.009,to:.011,min:2,max:2},
    {kind:'height',actor:'child',from:.009,to:.039,max:45}
  ]
  const result=measureMotion(actors,grid,checks,at)
  assert.deepEqual(result.findings.map(f=>[f.low,f.high,f.passed]),[[16,16,true],[2,2,true],[16,46,false]])
  assert.equal(grid.length,size)
  assert.throws(()=>measureMotion(actors,grid,[{...checks[0],to:1.01}],at))
})

test('a generated studio set restores its opening lens, while ordinary or invalid assets retain their model view',async t=>{
  const {studioOpeningShot}=await import('../server/film/scene-entry.mjs')
  const {writeFile,symlink,unlink}=await import('node:fs/promises')
  const dir=await mkdtemp(join(tmpdir(),'bd-opening-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file=join(dir,'design.json')
  const shot={eye:[[0,[125,-440,80],'smooth'],[2,[0,0,0]]],target:[12,-10,70],fov:21,private:'unused'}
  const put=s=>writeFile(file,JSON.stringify({shots:[s]}))
  await put(shot)
  const read=()=>studioOpeningShot(dir,'scene.glb')
  assert.equal(read(),undefined)
  await writeFile(join(dir,'components.json'),JSON.stringify({producer:'studio_scene',units:'mm',modality:'design'}))
  assert.equal(studioOpeningShot(dir,'other.glb'),undefined)
  assert.deepEqual(read(),{eye:[.125,.08,.44],target:[.012,.07,.01],fov:21})
  for(const bad of [{eye:shot.target},{target:[1,2]},{fov:170},{target:['0',2,3]}]){
    await put({...shot,...bad})
    assert.equal(read(),undefined)
  }
  await unlink(file)
  await writeFile(join(dir,'other.json'),JSON.stringify({shots:[shot]}))
  await symlink(join(dir,'other.json'),file)
  assert.equal(read(),undefined)
})
