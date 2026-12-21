import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {motionRepair} from '../server/film/scene-repair.mjs'
import {patchScene} from '../server/film/scene-director.mjs'
import {compileScene} from '../server/film/scene-compile.mjs'
import {diagnoseFit} from '../server/diagnosis.mjs'
import {adoptTrial} from '../server/studio-corrections.mjs'
import {repairWindow} from '../server/repair-scope.mjs'
import {retrievalPolicy,searchOptions} from '../server/brain-retrieval.mjs'
import {formStudy} from '../server/build-input.mjs'
import {createStudioServer} from '../server/studio-server.mjs'

function temp(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'wave2-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('bad anchor vetoes a fit even when the curve improves, reports secondary failure too',()=>{
  const result={sourceHash:'2'.repeat(64),ok:true,rig:{steps:270,validRest:true,maxPinDriftM:.01,maxFibreStrain:.20}}
  const stamp={identity:{assetId:'sling'},revision:'v1'}
  const run=()=>diagnoseFit('strap',stamp,result).summary
  assert.equal(run().primary_stage,'attachments_and_contact')
  assert.equal(run().learning_allowed,false)
  assert.equal(run().blocking_findings.length,2)
  result.rig.maxPinDriftM=0
  assert.equal(run().primary_stage,'solver_convergence')
  result.rig.maxFibreStrain=.01
  assert.equal(run().learning_allowed,true)
  delete result.rig
  assert.equal(run().learning_allowed,false)
})

test('expiry, cancellation and interrupted rename retain original files',t=>{
  const dir=temp(t)
  const [active,trial,saved]=['active','trial','saved'].map(n=>join(dir,n))
  for(const p of [active,trial]){fs.mkdirSync(p);fs.writeFileSync(join(p,'asset'),p)}
  const budget=repairWindow(25001,()=>5001)
  assert.throws(()=>budget('prepare'),/verify/)
  assert.equal(budget('verify'),15000)
  for(const reason of ['expired','cancelled','rename']){
    const check=()=>{if(reason!=='rename')throw Error(reason)}
    const move=(from,to)=>{if(from===trial)throw Error(reason);fs.renameSync(from,to)}
    assert.throws(()=>adoptTrial(active,trial,saved,check,move),new RegExp(reason))
    assert.equal(fs.readFileSync(join(active,'asset'),'utf8'),active)
    assert.equal(fs.existsSync(saved),false)
  }
})

test('host controls graph mode and resolves restrictions before the HTTP search',async t=>{
  assert.equal(retrievalPolicy({}).retrievalMode,'baseline')
  assert.throws(()=>retrievalPolicy({BLUEDRAFT_RETRIEVAL_MODE:'oops'}))
  assert.throws(()=>searchOptions({project:{branch:'main'},deniedPages:[]},{branch:'other'}))
  const dir=temp(t),root=join(dir,'assets')
  fs.mkdirSync(root)
  const app=createStudioServer({roots:[{dir:root,workspace:'private'}],watch:false,brainDir:join(dir,'brain'),
    includeRegisteredWorkspaces:false,projectsDir:join(dir,'versions'),liveDir:root,allowAutoUpdate:false})
  t.after(async()=>{if(app.server.listening)await new Promise(r=>app.server.close(r))})
  const search=app.brain.search.bind(app.brain),calls=[]
  app.brain.search=params=>{calls.push(params);return search(params)}
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
  const url='http://127.0.0.1:'+app.server.address().port
  const response=await fetch(url+'/api/brain/search?scope=private&q=fixture&discover=false&retrievalMode=unsafe&excluded=secret&edition=original&branch=stable')
  assert.equal(response.status,200)
  const params=calls.at(-1)
  assert.equal(params.retrievalMode,retrievalPolicy().retrievalMode)
  assert.equal(params.scope,'private')
  assert.equal(params.discover,false)
  assert.equal(params.branch,'stable')
  assert.equal(params.edition,'original')
  assert.ok(params.excluded.includes('secret'))
  const rows=await response.json()
  assert.ok(!JSON.stringify(rows).includes('secret'))
  const old=calls.length
  app.brain.upsertPage({id:'private/preferences/verified',scope:'private',type:'preference',
    title:'Fixture glazing pattern',compiledTruth:'Fixture glazing pattern',confidence:'verified'})
  const brief=await fetch(url+'/api/brain/brief',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({scope:'private',query:'fixture',discover:false,retrievalMode:'unsafe'})})
  assert.equal(brief.status,200)
  const plan=await brief.json()
  assert.ok(!plan.assumedDefaults.some(p=>p.id==='private/preferences/verified'))
  assert.ok(calls.length>old)
  // Defaults use only direct matches, even if the host enables graph advice.
  const reads=calls.slice(old)
  assert.ok(reads.some(p=>!p.types||p.types.length>1))
  assert.ok(reads.some(p=>p.types?.length===1&&p.types[0]==='preference'))
  for(const p of reads){
    assert.equal(p.scope,'private')
    assert.equal(p.discover,false)
    const preferences=p.types?.length===1&&p.types[0]==='preference'
    assert.equal(p.retrievalMode,preferences?'baseline':retrievalPolicy().retrievalMode)
    if(preferences)assert.equal(p.semantic,false)
  }
})

test('a distance repair preserves cuts, score, shared geometry, child clocks and a third receiver',async t=>{
  const dir=temp(t),options={seconds:2,signal:AbortSignal.timeout(90000),assets:new Map()}
  const raw={title:'Twin stops',intention:'Two separated blocks and a witness',materials:{mat:['4872ff',.3]},
    actors:[{id:'first',parts:[['box','mat',[15,15,15,2]]]},{id:'last',use:'first',pos:[38,0,0]},
      {id:'witness',use:'first',pos:[120,0,0]}],
    shots:[{subject:'first',eye:[0,-230,50],target:[30,0,0]}],sounds:[[.1,.15,330,450,.1]],
    checks:[{actor:'first',other:'last',kind:'distance',min:40,max:40,from:.002,to:1.013}]}
  const compile=(r,n)=>compileScene(join(dir,String(n)),r,{...options,revision:n})
  const failed=await compile(raw,1)
  const pending=motionRepair(raw,failed,1)
  assert.ok(pending)
  const patch={actors:[{id:'first',pos:[-1,0,0]},{id:'last',pos:[39,0,0]}]}
  const action=()=>({tool:'revise',repair:pending.prompt().repair,patch})
  assert.throws(()=>pending.begin({tool:'revise',patch},raw))
  assert.throws(()=>pending.begin(action(),{...raw,title:'other'}))
  for(const extra of [{shots:[]},{sounds:[]},{actors:[{id:'witness',pos:[1,2,3]}]},
    {actors:[{id:'last',pos:[[0,[0,0,0]],[1,[40,0,0]]]}]},{materials:{mat:['fff000',.1]}}])
    assert.throws(()=>pending.begin({...action(),patch:extra},raw))
  const next=patchScene(raw,patch),good=await compile(next,2)
  const changed=structuredClone(good)
  changed.shots[0].plan.camera.fov=77
  assert.throws(()=>pending.begin(action(),raw).verify(next,changed))
  const key=action(),lease=pending.begin(key,raw)
  assert.throws(()=>pending.begin(key,raw))
  assert.equal(lease.verify(next,good).closed,true)
  assert.throws(()=>lease.verify(next,good))
})

test('Film remeasures a coupled repair and reviews real images before closing it',
  {skip:process.env.BD_TEST_NATIVE_SCENE!=='1'},async t=>{
  const {directScene}=await import('../server/film/scene-director.mjs')
  const dir=temp(t)
  fs.mkdirSync(join(dir,'refs'))
  const request={prompt:'Demonstrate a fifty millimetre separation.',seconds:3,output:'scene',photos:[],labels:[],notes:[]}
  const treatment={practices:['performance','explanation'],intent:'Clearly separate two shapes.',
    techniques:['Blocking'],mustSee:['Two shapes'],accents:[.75]}
  const report={calls:[],tokens:[],takes:[],pins:[]}
  const framing={subject:'second',eye:[0,-146,43],target:[0,0,25],fov:39}
  const scene={title:'Stops',intention:'Show the two travel stops.',materials:{mat:['478dea',.35]},
    actors:[{id:'first',parts:[['box','mat',[30,20,25,2]]]},{id:'second',use:'first',pos:[0,0,46]}],
    shots:[framing],checks:[{kind:'distance',actor:'first',other:'second',min:50,max:50}]}
  let issued=0
  const model={images:true,async send(prompt,photos){
    if(report.calls.length===1)return JSON.stringify({tool:'stage',treatment,scene})
    if(!photos.length){
      const token=prompt.match(/"measuredRepair":\{"repair":"([^"]+)"/)?.[1]
      assert.ok(token,report.calls.at(-2).issue)
      const patch={actors:[{id:'first',pos:[0,0,-2]},{id:'second',pos:[0,0,48]}]}
      return JSON.stringify({tool:'revise',repair:issued++?token:undefined,patch})
    }
    for(const photo of photos)assert.ok(fs.statSync(join(dir,photo)).size>1024)
    if(photos.length===1)return JSON.stringify({tool:'revise',critique:'Reveal the side of each stop.',
      patch:{shots:[{...framing,eye:[64,-135,48]}]}})
    return JSON.stringify({tool:'choose',choice:'A',decision:'Both stops visible.',
      a:'Frame A',b:'Frame B',limitations:'Edges',evidence:[{a:[1,true,'Both stops'],b:[1,true,'Both stops']}]})
  }}
  await directScene({dir,model,request,state:{},report,signal:AbortSignal.timeout(90000),phase(){},stage(){},
    assets:new Map(),bin:'bluedraft'})
  assert.match(report.calls[0].issue,/Motion constraint/)
  assert.match(report.calls[1].issue,/repair token/)
  assert.equal(report.calls.filter(c=>c.repair?.closed).length,1)
  assert.deepEqual(report.calls[2].repair.receivers,['first','second'])
  assert.equal(report.takes.length,2)
})

test('reference catalog keeps editions and branches separate on warm requests',async t=>{
  const dir=temp(t),root=join(dir,'catalog')
  const entries=[['amber','original','main'],['flint','remake','main'],['jade','original','other'],['branch-a','original','art/one'],['branch-b','original','art-one']]
  for(const [name,edition,branch] of entries){
    const dest=join(root,name)
    fs.mkdirSync(dest,{recursive:true})
    const files=formStudy({shape:'block',width:65,height:35,depth:18,color:'#4872ff'})
    for(const [file,bytes] of Object.entries(files))fs.writeFileSync(join(dest,file),bytes)
    const scope=name==='jade'?{tags:['edition:'+edition,'branch:'+branch]}:{edition,branch}
    fs.writeFileSync(join(dest,'bluedraft.meta.json'),JSON.stringify({displayName:'Iris coupling '+name,...scope}))
  }
  const app=createStudioServer({roots:[{dir:root,workspace:'private'}],watch:false,brainDir:join(dir,'db'),
    includeRegisteredWorkspaces:false,projectsDir:join(dir,'versions'),liveDir:root,allowAutoUpdate:false})
  t.after(async()=>{if(app.server.listening)await new Promise(r=>app.server.close(r))})
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
  const url='http://127.0.0.1:'+app.server.address().port+'/api/brain/brief'
  const request=fields=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({scope:'private',query:'Iris coupling',discover:true,...fields})})
  for(const [name,edition,branch] of [...entries,entries[0]]){
    const response=await request({edition,branch})
    assert.equal(response.status,200)
    const result=await response.json()
    assert.equal(result.retrieval.compared,1)
    assert.deepEqual(result.relatedProjects.map(p=>p.title),['Iris coupling '+name])
  }
  const asset=app.getProjects().find(p=>p.displayName==='Iris coupling amber')
  assert.equal(asset.edition,'original')
  const excluded=await request({edition:'original',branch:'main',excluded:[asset.brainPageId]})
  assert.equal(excluded.status,200)
  const denied=await excluded.json()
  assert.deepEqual(denied.relatedProjects,[])
  assert.equal(denied.retrieval.compared,0)
  const conflict=await request({assetId:asset.id,edition:'remake'})
  assert.equal(conflict.status,403)
  const own=await request({assetId:asset.id})
  assert.equal(own.status,200)
  assert.equal((await own.json()).retrieval.compared,0)
})

test('a decision in the local brief needs its own evidence for a saved default',async t=>{
  const dir=temp(t),root=join(dir,'catalog'),scope='optical'
  fs.mkdirSync(root)
  const app=createStudioServer({roots:[{dir:root,workspace:scope}],watch:false,brainDir:join(dir,'brain'),
    includeRegisteredWorkspaces:false,projectsDir:join(dir,'versions'),liveDir:root,allowAutoUpdate:false})
  t.after(async()=>{if(app.server.listening)await new Promise(r=>app.server.close(r))})
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r))
  const url='http://127.0.0.1:'+app.server.address().port+'/api/brain/brief'
  for(const [name,title,tag,compiledTruth] of [
    ['sensor','Cryo sensor TC-904','cryo','Use the TC-904 on a spring clip.'],
    ['finish','Wetted port edge break','chamfer','Chamfer wetted port edges by 0.4mm.']
  ])app.brain.upsertPage({id:scope+'/preferences/'+name,scope,type:'preference',title,compiledTruth,
    confidence:'confirmed_by_user',tags:[tag,'edition:remake','branch:optics/v2']})
  for(const discover of [true,false]){
    const directions=[
      {axis:'Vacuum fitting',trigger_evidence:'Intake port'},
      {axis:'Wetted port edge break',trigger_evidence:'Chamfer'},
      {axis:'tc-904',trigger_evidence:'Cryo sensor'}
    ]
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({query:'Cryo collimator',scope,edition:'remake',branch:'optics/v2',discover,
        planMissing:{decision_directions:directions}})})
    assert.equal(response.status,200)
    const brief=await response.json()
    assert.deepEqual(brief.assumedDefaults,[])
    const [fitting,finish,sensor]=brief.upgradedDirections
    assert.notEqual(fitting.recommended_action,'confirm_default')
    assert.equal(finish.recommended_action,'confirm_default')
    assert.match(finish.brain_prior,/0\.4mm/)
    assert.equal(sensor.recommended_action,'confirm_default')
    assert.match(sensor.brain_prior,/TC-904/)
  }
})
