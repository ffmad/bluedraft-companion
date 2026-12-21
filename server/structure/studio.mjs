// Each committed revision is an immutable source + recipe + observed take.
// A mutable browser may supply design intent, never measurements or owner fields.
import fs from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {inspectSkin} from './skin-audit.mjs'
import {defaultEditorialRoot,resolveWorkspaceDir} from '../editorial-api.mjs'
import {projectSnapshot} from '../brain-authority.mjs'
import {requireValue as check,sha256} from '../physics-geometry.mjs'
import {verifyPhysics} from '../gravity-verify.mjs'
import {example,buildAssembly,hashJSON,fields} from './assembly.mjs'
import {prepareFracture,sampleStock} from './fracture.mjs'
import {capabilities,digestFile,executable,runStructure,motion} from './native.mjs'

const sceneID=/^s-[0-9a-f-]{36}$/
const files=new Set(['split.glb','cuts.json','provenance.json','source.glb','take.glb','poses.bin','layout.json','recipe.json','request.json','result.json','binding.json'])
function read(dir,name){
  const location=join(dir,name)
  check(fs.realpathSync(location)===location&&fs.lstatSync(location).isFile()&&fs.statSync(location).size<=32*1024*1024,'Unavailable scene data')
  return fs.readFileSync(location)
}
function titleOf(s){return typeof s==='string'&&s.trim()?s.trim().slice(0,80):'Untitled structure'}
function parse(data){return JSON.parse(data.toString('utf8'))}

export function createStructureStudio({brain,bin,editorialDir,ownerFor,find}){
  let busy=false
  function root(){
    const base=join(defaultEditorialRoot(editorialDir),'.structures')
    fs.mkdirSync(base,{recursive:true,mode:0o700})
    check(!fs.lstatSync(base).isSymbolicLink(),'Expected a private structures directory.')
    return fs.realpathSync(base)
  }
  function folder(id){
    check(sceneID.test(id),'Invalid scene ID')
    const path=join(root(),id)
    check(fs.realpathSync(path)===path&&fs.lstatSync(path).isDirectory(),'Invalid scene folder')
    return path
  }
  function current(id){
    const dir=folder(id)
    const versions=fs.readdirSync(dir).filter(n=>/^v[1-9]\d{0,6}\.json$/.test(n)).map(n=>Number(n.slice(1,-5)))
    const version=Math.max(...versions)
    check(Number.isSafeInteger(version),'Scene was not saved')
    const commit=parse(read(dir,'v'+version+'.json'))
    check(/^[0-9a-f]{64}$/.test(commit.take),'Invalid take ID')
    const path=join(dir,commit.take)
    const meta=read(path,'scene.json')
    check(sha256(meta)===commit.take,'Changed scene identity')
    const item=parse(meta)
    check(item.id===id&&item.version===version,'Scene revision mismatch')
    return {dir,path,item,key:commit.take}
  }
  function bytes(state,name){
    check(files.has(name),'Invalid download')
    const data=read(state.path,name)
    check(sha256(data)===state.item.hashes[name],'Stored file changed. Rehearse again.')
    return data
  }
  function context(item){
    const owner=item.project?ownerFor(item.project):{scope:'local-studio',spaceProject:item.asset,assetId:item.asset,edition:'default',branch:'main'}
    check(owner?.scope&&owner.assetId&&owner.spaceProject,'This project is no longer available.')
    const identity={workspace:owner.scope,projectId:owner.spaceProject,assetId:owner.assetId,edition:owner.edition||'default',branch:owner.branch||'main'}
    if(item.project){
      check(hashJSON(identity)===item.scopeHash,'This project changed scope.')
      check(projectSnapshot(find(item.project)).revision===item.sourceRevision,'The project changed. Import the current revision.')
    }
    return {identity,enabled:brain?.partMemory?.isEnabled(owner)===true}
  }
  function list(){
    const rows=[]
    for(const id of fs.readdirSync(root()).filter(n=>sceneID.test(n))){
      try{
        const {item}=current(id)
        context(item)
        const {title,asset,version,created}=item
        rows.push({id,title,asset,version,created})
      }catch{/* Ignore partial or no longer authorized projects. */}
    }
    return rows.sort((a,b)=>b.created-a.created).slice(0,100)
  }
  async function open(state,action='open'){
    const {item,key}=state
    const {identity,enabled}=context(item)
    const binding=parse(bytes(state,'binding.json'))
    const recipe=parse(bytes(state,'recipe.json'))
    const report=parse(bytes(state,'result.json'))
    const layout=parse(bytes(state,'layout.json'))
    const solver=await digestFile(executable(bin))
    check(binding.instance_id===item.id&&binding.project_rev===item.revision&&binding.asset_rev===item.hashes['source.glb']&&
      binding.recipe_sha256===hashJSON(recipe)&&binding.source_sha256===item.hashes['source.glb']&&binding.result_sha256===item.hashes['result.json']&&
      layout.glb_sha256===item.hashes['take.glb']&&layout.texture_sha256===item.hashes['poses.bin'],'This evidence does not match the source.')
    for(const file of ['source.glb','poses.bin','take.glb','request.json'])bytes(state,file)
    if(item.cut){
      for(const key of ['cuts.json','provenance.json','split.glb'])bytes(state,key)
      check(hashJSON([item.sourceRevision,item.hashes['source.glb'],recipe,parse(bytes(state,'cuts.json')),item.hashes['provenance.json']])===item.revision,'Changed cut revision')
    }
    const stale=solver!==binding.solver_sha256
    const evidence={identity,binding}
    const memory=brain?.physical
    if(action==='remember'||action==='forget'){
      check(current(item.id).key===key,'Open the current scene first.')
      if(action==='forget')memory.forgetStructural(evidence)
      else{
        check(!stale&&enabled&&report.status==='verified'&&context(item).enabled,'Only current verified observations can be saved while learning is enabled.')
        memory.recordStructural({...evidence,report,state:report.status})
      }
    }
    const remembered=!!(enabled&&!stale&&memory?.recallStructural(evidence)?.state==='verified')
    if(action==='remember')check(remembered,'Unable to recall this observation.')
    return {...item,key,recipe,layout,enabled,remembered,stale,status:stale?'unknown':report.status,
      diagnostics:report.diagnostics,scenes:list()}
  }
  async function act(b){
    check(b&&typeof b.action==='string','Choose a local operation.')
    const action=b.action
    if(action==='list')return {scenes:list(),capabilities:await capabilities(bin)}
    if(action==='surface'){
      fields(b,'action id time clip')
      check(/^film-[0-9a-f-]{36}$/.test(b.id),'Select a saved performance')
      const dir=await resolveWorkspaceDir(defaultEditorialRoot(editorialDir),b.id)
      const file=join(dir,'scene.glb')
      check(fs.realpathSync(file)===file&&fs.statSync(file).size<=64*1024*1024,'Unsupported performance file')
      return inspectSkin(fs.readFileSync(file),b.clip,b.time,bin)
    }
    if(action==='gravity'){
      fields(b,'action project scenario remember')
      const owner=ownerFor(b.project)
      check(owner?.assetId&&owner?.spaceProject,'Choose a current model')
      const snap=projectSnapshot(find(b.project))
      const identity={workspace:owner.scope,projectId:owner.spaceProject,assetId:owner.assetId,edition:owner.edition||'default',branch:owner.branch||'main'}
      const result=await verifyPhysics({glb:snap.glb,scenario:b.scenario})
      if(b.remember===true){
        const now=ownerFor(b.project)
        check(result.validation.certified&&now&&brain.partMemory.isEnabled(now)&&hashJSON(now)===hashJSON(owner)&&
          snap.revision===projectSnapshot(find(b.project)).revision,'Only an unchanged, enabled project can retain a certified gravity measurement.')
        result.stored=brain.physical.recordReceipt({identity,receipt:result.receipt,expectedPlanDigest:result.plan.plan_digest,
          expectedSourceHash:result.receipt.inputs.source_hash})
      }
      return result
    }
    if(['open','remember','forget'].includes(action)){
      fields(b,'action id key')
      const state=current(b.id)
      check(action==='open'||b.key===state.key,'Another window changed this scene.')
      return open(state,action)
    }
    let id='s-'+randomUUID(),asset='a-'+randomUUID(),version=1
    let source,recipe,title,plan,setup,split,project=null,sourceRevision=null,scopeHash=null,previous=null
    if(['edit','undo','reuse'].includes(action)){
      fields(b,action==='edit'?'action id key recipe':action==='reuse'?'action id key title':'action id key')
      const state=current(b.id)
      check(state.key===b.key,'Open the newest scene before editing.')
      context(state.item)
      ;({title,project,asset,sourceRevision,scopeHash}=state.item)
      source=bytes(state,'source.glb')
      if(state.item.cut)({plan,setup}=parse(bytes(state,'cuts.json')))
      const old=parse(bytes(state,'recipe.json'))
      if(action==='reuse'){
        title=titleOf(b.title||title+' · Scene 2')
        recipe=old
      }else{
        id=b.id;version=state.item.version+1
        previous=old
        recipe=action==='undo'?state.item.previous:b.recipe
        check(recipe,'No prior revision')
      }
    }else if(action==='cut-sample'){
      fields(b,'action position')
      ;({source,title,plan,setup}=await sampleStock(b.position))
    }else if(action==='cut'){
      fields(b,'action title glb plan setup project')
      check(b.plan&&typeof b.plan==='object','Choose a cut plan')
      ;({plan,setup}=b)
      if(b.project){
        const p=find(b.project),owner=ownerFor(b.project)
        check(p&&owner?.assetId&&owner.spaceProject&&!b.glb,'Open a local project')
        const snap=projectSnapshot(p)
        project=b.project;asset=owner.assetId;source=snap.glb;sourceRevision=snap.revision
        scopeHash=hashJSON({workspace:owner.scope,projectId:owner.spaceProject,assetId:owner.assetId,edition:owner.edition||'default',branch:owner.branch||'main'})
        title=titleOf(p.name||p.id)
      }else{
        check(typeof b.glb==='string'&&b.glb.length<=23*1024*1024,'Choose an embedded GLB under 16 MB')
        source=Buffer.from(b.glb,'base64');title=titleOf(b.title)
      }
    }else if(action==='example'){
      fields(b,'action')
      ;({source,recipe}=await example());title='Light mast'
    }else if(action==='assembly'){
      fields(b,'action design')
      ;({source,recipe}=await buildAssembly(b.design));title=titleOf(b.design.title)
    }else if(action==='project'){
      fields(b,'action project recipe')
      const p=find(b.project),owner=ownerFor(b.project)
      check(p&&owner?.assetId&&owner.spaceProject,'Open a local project')
      const snap=projectSnapshot(p)
      project=b.project;asset=owner.assetId;source=snap.glb;sourceRevision=snap.revision
      scopeHash=hashJSON({workspace:owner.scope,projectId:owner.spaceProject,assetId:owner.assetId,edition:owner.edition||'default',branch:owner.branch||'main'})
      recipe=b.recipe;title=titleOf(p.name||p.id)
    }else if(action==='import'){
      fields(b,'action glb recipe title')
      check(typeof b.glb==='string'&&b.glb.length<=23*1024*1024,'Choose an embedded GLB under 16 MB')
      source=Buffer.from(b.glb,'base64');recipe=b.recipe;title=titleOf(b.title)
    }else throw Error('Unsupported structure operation')
    check(source.length<=16*1024*1024,'Choose a smaller rigid assembly')
    if(plan){
      const exe=executable(bin),solver=await digestFile(exe)
      split=await prepareFracture(source,plan,setup,async input=>(await motion(exe,input)).report)
      if(split.staticOnly){
        check(action==='cut','Cannot replay this split with the current runtime')
        if(project)context({project,asset,scopeHash,sourceRevision})
        return split
      }
      split.solver=solver
      split.spec={plan,setup}
      recipe??=split.recipe
    }
    const revision=hashJSON([sourceRevision,sha256(source),recipe,...(split?[split.spec,sha256(split.provenance)]:[])])
    const dir=join(root(),id)
    if(version===1)fs.mkdirSync(dir,{mode:0o700})
    const path=fs.mkdtempSync(join(folder(id),'.pending-'))
    let unpublished=true
    try{
      const result=await runStructure({bin,source,recipe,dir:path,instance:id,revision,split})
      const item={id,asset,version,previous,title,project,sourceRevision,scopeHash,revision,created:Date.now(),...result,
        ...(split?{cut:split.summary}:{})}
      context(item)
      const data=JSON.stringify(item),take=sha256(data)
      fs.writeFileSync(join(path,'scene.json'),data,{flag:'wx',mode:0o600})
      fs.writeFileSync(join(path,'commit.json'),JSON.stringify({take}),{flag:'wx',mode:0o600})
      if(version>1)check(current(id).key===b.key,'Another editor saved changes. Reopen this scene.')
      fs.renameSync(path,join(dir,take))
      unpublished=false
      fs.linkSync(join(dir,take,'commit.json'),join(dir,'v'+version+'.json'))
      return open(current(id))
    }finally{
      if(unpublished)fs.rmSync(path,{recursive:true,force:true})
    }
  }
  return async({req,res,url,onHost,readBody,sendJson})=>{
    const reply=(n,obj)=>sendJson(req,res,n,obj)
    const media=url.searchParams.get('file')
    if(!onHost||(!media&&req.headers['x-bluedraft-build']!=='1'))return reply(403,{error:'Use the app on this computer.'})
    if(media&&req.method==='GET'){
      try{
        const state=current(url.searchParams.get('id'))
        check(state.key===url.searchParams.get('key'),'Revision changed')
        context(state.item)
        const data=bytes(state,media)
        res.writeHead(200,{'Content-Type':media.endsWith('.glb')?'model/gltf-binary':media.endsWith('.json')?'application/json':'application/octet-stream',
          'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin','Content-Length':data.length})
        res.end(data)
      }catch{return reply(404,{error:'Reopen this scene.'})}
      return
    }
    if(media||req.method!=='POST'||req.headers['x-bluedraft-build']!=='1')return reply(405,{error:'Use the structure editor.'})
    if(busy)return reply(409,{error:'A local rehearsal is in progress.'})
    busy=true
    try{return reply(200,await act(JSON.parse(await readBody(req,25*1024*1024))))}
    catch(e){return reply(409,{error:e.code?'Unable to open this local revision.':String(e.message).slice(0,510)})}
    finally{busy=false}
  }
}
