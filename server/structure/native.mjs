import {execFile} from 'node:child_process'
import fs from 'node:fs'
import {join,delimiter,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {compileAssembly,hashJSON} from './assembly.mjs'
import {requireValue as check,sha256} from '../physics-geometry.mjs'
import {matchFracture} from './fracture.mjs'
import {auditTake,bakeTake} from './playback.mjs'
import {validateFinalModel} from '../finish-validation.mjs'

const cap=16*1024*1024
export function executable(bin=process.env.BLUEDRAFT_BIN||'bluedraft'){
  const candidates=bin.includes('/')?[resolve(bin)]:(process.env.PATH??'').split(delimiter).filter(Boolean).map(dir=>join(dir,bin))
  for(const file of candidates)try{
    fs.accessSync(file,fs.constants.X_OK)
    if(fs.statSync(file).isFile())return fs.realpathSync(file)
  }catch{}
  throw Error('Install the matching local Bluedraft runtime to use structure rehearsal.')
}
export async function digestFile(file){
  const hash=createHash('sha256')
  for await(const chunk of fs.createReadStream(file))hash.update(chunk)
  return hash.digest('hex')
}
export async function motion(bin,input){
  const payload=Buffer.from(JSON.stringify(input))
  check(payload.length<=cap,'Geometry exceeds the native request limit')
  const raw=await new Promise((resolve,reject)=>{
    const child=execFile(bin,['motion'],{timeout:120000,killSignal:'SIGKILL',maxBuffer:cap,encoding:'buffer'},(err,out,stderr)=>{
      if(err)reject(Error('Motion unavailable. '+String(stderr||err.message).slice(-420)))
      else resolve(out)
    })
    child.stdin.on('error',err=>{if(err.code!=='EPIPE')reject(err)})
    child.stdin.end(payload)
  })
  check(raw.length<=cap,'Motion report is too large')
  return {raw,report:JSON.parse(raw)}
}
export async function capabilities(bin){
  const path=executable(bin)
  const {report}=await motion(path,{op:'capabilities'})
  check(report.schema==='bluedraft.motion-capabilities.v1'&&report.breakable_prop==='bluedraft.breakable-prop-result.v1'&&
    report.precut_chain==='bluedraft.precut-chain.v1'&&report.audit_skin_fold==='bluedraft.skin-fold.v1','Update the bundled Bluedraft runtime before rehearsing.')
  const vertices=[[0,0,0],[.1,0,0],[0,.1,0],[.1,.1,0]]
  const audit=await motion(path,{op:'audit_skin_fold',positions:vertices,posed:vertices,triangles:[[0,1,2],[1,3,2]]})
  check(audit.report.schema==='bluedraft.skin-fold.v1'&&!audit.report.foldovers&&!audit.report.pinches&&!audit.report.self_contacts,
    'The installed surface auditor could not check a flat reference.')
  return report
}
export async function runStructure({bin,source,recipe,dir,instance,revision,split}){
  const path=executable(bin)
  const solver=await digestFile(path)
  const {request,bindings,moments}=await compileAssembly(split?.source??source,recipe)
  const visual=split?.names,model=split?.data??source
  if(split){
    check(split.solver===solver,'The geometry solver changed. Recut the part.')
    matchFracture(split,recipe,bindings)
  }
  const {report,raw}=await motion(path,request)
  check(await digestFile(path)===solver,'Solver changed. Run again.')
  const take=await bakeTake(model,request,report,visual)
  const audit=await auditTake({source:model,request,report,...take,visual})
  const binding={project_rev:revision,asset_rev:sha256(source),instance_id:instance,parts:bindings,
    source_to_runtime:{units:'m',up:'Y',matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},
    source_sha256:sha256(source),recipe_sha256:hashJSON(recipe),solver_sha256:solver,result_sha256:sha256(raw)}
  const files={...(split?{'cuts.json':JSON.stringify(split.spec),'split.glb':split.data,'provenance.json':split.provenance}:{}),
    'source.glb':source,'recipe.json':JSON.stringify(recipe,null,2),'request.json':JSON.stringify(request),
    'result.json':raw,'take.glb':take.glb,'poses.bin':take.texture,'layout.json':JSON.stringify(take.layout),
    'binding.json':JSON.stringify(binding)}
  for(const [name,data] of Object.entries(files))fs.writeFileSync(join(dir,name),data,{flag:'wx',mode:0o600})
  const validator=await validateFinalModel(join(dir,'take.glb'),new AbortController().signal,take.layout.glb_sha256)
  check(validator.status==='checked'&&validator.errors===0,'The glTF validator is unavailable. Rehearsal was not saved.')
  return {status:report.status,checks:report.checks,events:report.events,audit,validator,moments,
    hashes:Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha256(v)]))}
}
