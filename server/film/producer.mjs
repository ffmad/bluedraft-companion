import {startPerformance,pacingAction} from './direct-motion.mjs'
import {motionChoice} from './motion-choice.mjs'
import {pipeline} from 'node:stream/promises'
import {directionChoice,startScreen} from './screening.mjs'
import {randomUUID} from 'node:crypto'
import {join,resolve} from 'node:path'
import {open,realpath,readFile} from 'node:fs/promises'
import {defaultEditorialRoot,resolveWorkspaceDir} from '../editorial-api.mjs'
import {pinActions,inputs,produceScene,interruptedFilm,finishSavedFilm} from './scene-production.mjs'

const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})}
const isText=(x,n)=>typeof x==='string' && x.trim() && x.length<=n
const validId=id=>typeof id==='string'&&/^film-[0-9a-f]{8}-[0-9a-f-]{27}$/.test(id)
export function validateRequest(b){
  if(b?.action!=='start'||b.consent!==true||!isText(b.prompt,2400)||![3,10].includes(b.seconds)||
     !isText(b.model,200)||!isText(b.provider,60)||(b.effort!==undefined&&!isText(b.effort,50))||
     !Array.isArray(b.notes)||b.notes.length>6||!b.notes.every(n=>isText(n,700)))fail('Choose a film length, local model and a text brief.')
  if(b.parent!==undefined&&!validId(b.parent))fail('Invalid source revision')
  return {...inputs(b),parent:b.parent,prompt:b.prompt.trim(),provider:b.provider,model:b.model,effort:b.effort,seconds:b.seconds,notes:b.notes,recall:b.recall===true,creative:b.creative===true,screen:b.screen===true}
}
async function media(req,res,root,state,which){
  let file
  if(which==='preview'&&['before','adjusted','viewport','balanced'].includes(state.preview))file=state.preview+'.png'
  if(state.status==='ready'&&which==='reveal')file='reveal.mp4'
  if(state.status==='ready'&&which==='film'&&/^rev-[a-z0-9-]+$/i.test(state.revision))file='revisions/'+state.revision+'/film.mp4'
  if(which==='preview'&&/^take[1-3]$/.test(state.preview))file='refs/'+state.preview+'.png'
  if((state.status==='ready'||state.director)&&/^take[1-3]$/.test(which)&&state.director?.order.includes(Number(which.slice(-1))))file='refs/'+which+'.png'
  if((state.status==='ready'||state.canFinish)&&which==='scene')file='scene.glb'
  if(state.status==='ready'&&which==='source')file='design.json'
  if(state.status==='ready'&&state.output==='screening'){
    if(which==='film')file='cut.mp4'
    if(which==='reference'&&state.screening?.referenceSha)file='reference.mp4'
  }
  if(!file)fail('This pass is not ready.',404)
  const dir=await resolveWorkspaceDir(root,state.id)
  const path=resolve(dir,file)
  if(await realpath(path)!==path)fail('Invalid result path',403)
  const handle=await open(path,'r')
  try{
    const stat=await handle.stat(),size=stat.size
    if(!stat.isFile()||!size)fail('Missing media',404)
    let start=0,end=size-1
    const range=req.headers.range
    if(range){
      const m=/^bytes=(\d*)-(\d*)$/.exec(range)
      if(!m||(!m[1]&&!m[2])){res.writeHead(416,{'Content-Range':'bytes */'+size});return res.end()}
      if(!m[1])start=Math.max(0,size-Number(m[2]))
      else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]))}
      if(start>end){res.writeHead(416,{'Content-Range':'bytes */'+size});return res.end()}
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size)
    }
    res.writeHead(range?206:200,{'Content-Type':file.endsWith('.png')?'image/png':which==='scene'?'model/gltf-binary':which==='source'?'application/json':'video/mp4',
      'Accept-Ranges':'bytes','Content-Length':end-start+1,'Cross-Origin-Resource-Policy':'same-origin'})
    if(req.method==='HEAD')return res.end()
    // Scrubbing aborts range requests. Close both ends on disconnect,
    // including a close that raced with opening or statting the movie.
    if(!res.destroyed)await pipeline(handle.createReadStream({start,end}),res)
  }finally{await handle.close()}
}
export function createPromptFilm(host){
  const {editorialDir}=host
  const root=defaultEditorialRoot(editorialDir)
  let current=null,receiving=false
  async function handle({req,res,onHost,url,readBody,sendJson}){
    const reply=(n,o)=>sendJson(req,res,n,o)
    res.setHeader('Cache-Control','private, no-store')
    const which=url.searchParams.get('media')
    if(!onHost||(!(which&&['GET','HEAD'].includes(req.method))&&req.headers['x-bluedraft-build']!=='1'))
      return reply(403,{error:'Use the app on this computer.'})
    try{
      if(req.method==='POST'){
        if(receiving)fail('Wait for the local clip to finish loading.',409)
        if(req.headers['content-type']==='application/octet-stream'){
          if(current?.state.status==='running')fail('A production is already running.',409)
          receiving=true
          try{
            current=await startScreen({...host,root},req,'film-'+randomUUID())
            return reply(202,current.state)
          }finally{receiving=false}
        }
        const body=JSON.parse(await readBody(req,64000000))
        if(receiving)fail('Wait for the local clip to finish loading.',409)
        if(['listMotion','saveMotion','forgetMotion'].includes(body?.action)){
          if(!validId(body.id))fail('Choose a finished scene.')
          return reply(200,await motionChoice({...host,root},body))
        }
        if(body?.action==='pinActions')return reply(200,await pinActions(host,body.pin))
        if(['rememberDirection','forgetDirection','listDirection'].includes(body?.action)){
          if(!validId(body.id))fail('Choose a finished film.')
          return reply(200,await directionChoice({...host,root},body))
        }
        if(body?.action==='cancel'){
          if(!current||current.state.id!==body.id||current.state.status!=='running')fail('Film is no longer running',409)
          current.abort.abort()
          return reply(202,current.state)
        }
        if(body?.action==='finish'){
          if(body.consent!==true||!validId(body.id))fail('Choose a saved take.',400)
          if(current?.state.status==='running')fail('A production is already running.',409)
          const saved=await interruptedFilm({...host,root},body.id)
          if(current?.state.status==='running')fail('A production is already running.',409)
          if(receiving)fail('Wait for the local clip to finish loading.',409)
          const state={...saved.data,status:'running',message:'Checking the previous production',finished:undefined}
          const abort=new AbortController()
          const finished=finishSavedFilm({...host,root},saved,state,abort.signal).catch(e=>{
            state.status=abort.signal.aborted?'cancelled':'failed'
            state.finished=Date.now()
            state.message=abort.signal.aborted?'Render cancelled':String(e.message||'Film failed').slice(0,300)
          })
          current={state,abort,finished}
          return reply(202,state)
        }
        if(['rememberPacing','forgetPacing'].includes(body?.action)){
          if(!validId(body.parent))fail('Select a finished direction.')
          return reply(200,await pacingAction({...host,root},body))
        }
        if(body?.action==='directMotion'){
          if(current?.state.status==='running')fail('Finish the current production first.',409)
          if(body.parent!=null&&!validId(body.parent))fail('Choose a saved performance.')
          current=startPerformance({...host,root},body,'film-'+randomUUID())
          return reply(202,current.state)
        }
        const request=validateRequest(body)
        if(current?.state.status==='running')fail('A film is already rendering on this host.',409)
        const abort=new AbortController()
        const state={id:'film-'+randomUUID(),started:Date.now(),status:'running',provider:request.provider,model:request.model,
          effort:request.effort,seconds:request.seconds,traced:0,realtime:0}
        const finished=produceScene({...host,root},request,state,abort.signal).catch(e=>{
          state.status=abort.signal.aborted?'cancelled':'failed'
          state.finished=Date.now()
          state.message=abort.signal.aborted?'Render cancelled':String(e.message||'Film failed').slice(0,300)
          if(!abort.signal.aborted)console.warn('Film stopped',state.id,e)
        })
        current={state,abort,finished}
        return reply(202,state)
      }
      if(!['GET','HEAD'].includes(req.method))fail('Unsupported method',405)
      const id=url.searchParams.get('id')
      if(!validId(id))fail('Unknown film',404)
      let state=current?.state.id===id?current.state:null
      if(!state){
        const dir=await resolveWorkspaceDir(root,id),file=join(dir,'.prompt-result.json')
        try{
          if(await realpath(file)!==file)fail('Invalid film result',404)
          state=JSON.parse(await readFile(file,'utf8'))
          if(state.id!==id||state.status!=='ready')fail('Invalid film result',404)
        }catch(e){
          if(e.code!=='ENOENT')throw e
          state=(await interruptedFilm({...host,root},id)).data
        }
      }
      if(which)return await media(req,res,root,state,which)
      return reply(200,state)
    }catch(e){
      if(res.destroyed||res.headersSent){if(!res.destroyed)res.destroy(e);return}
      return reply(e.status||400,{error:e.code==='ENOENT'?'No saved film was found.':String(e.message).slice(0,300)})}
  }
  return {handle,async close(){current?.abort.abort();await current?.finished}}
}
