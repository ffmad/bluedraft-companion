// Untrusted source bytes enter through a bounded pipe. The converter never
// gets a user-selected path, remote URL, Brain handle or project directory.
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {executable,digestFile} from './structure/native.mjs'
import {validateFinalModel} from './finish-validation.mjs'
import {sha256,requireValue as check} from './physics-geometry.mjs'

const MiB=1024*1024,limit=20*MiB
async function convert(bin,dir,args,input,signal){
  const text=await new Promise((resolve,reject)=>{
    const child=execFile(bin,args,{cwd:dir,timeout:30000,killSignal:'SIGKILL',maxBuffer:8*MiB,signal,
      env:{LANG:'C',HOME:dir,TMPDIR:dir}},(err,out,stderr)=>{
      if(err)reject(Error(err.killed?'The local conversion exceeded its resource limit.':
        String(stderr||'Update the local Bluedraft runtime to convert this file.').replaceAll(dir,'…').replace(/^Error:\s*/,'').slice(0,640)))
      else resolve(out)
    })
    child.stdin.on('error',err=>{if(err.code!=='EPIPE')reject(err)})
    child.stdin.end(input)
  })
  return JSON.parse(text)
}
function binary(text){
  check(typeof text==='string'&&text.length>0&&text.length<=Math.ceil(limit/3)*4,'Choose a binary FBX up to 20 MB.')
  const data=Buffer.from(text,'base64')
  check(data.length<=limit&&data.toString('base64')===text,'Invalid binary input.')
  return data
}
async function intake(bin,dir,body,signal){
  const data=binary(body.fbx),file=join(dir,'preview.glb')
  const report=await convert(bin,dir,['import-fbx','--out','preview.glb'],data,signal)
  check(report.schema==='bluedraft.intake-report.v1'&&report.source_sha256===sha256(data)&&
    Array.isArray(report.losses)&&report.losses.every(l=>['warning','info'].includes(l.severity)),'Could not verify the intake report.')
  check(fs.statSync(file).size<=limit,'Converted GLB exceeds 20 MB. Try importing one object at a time.')
  const glb=fs.readFileSync(file)
  check(report.output_glb_sha256===sha256(glb)&&glb.subarray(0,4).toString()==='glTF'&&glb.readUInt32LE(8)===glb.length,
    'The converted preview does not match this file.')
  const doc=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString())
  check(![...doc.buffers,...(doc.images??[])].some(r=>r.uri!=null),'External resources are disabled. Embed textures in the file.')
  check(doc.nodes.length<=4096&&report.counts.triangles>0&&report.counts.triangles<=800000,'Choose a smaller mesh for interactive preview.')
  const validator=await validateFinalModel(file,signal,report.output_glb_sha256)
  check(validator.status==='checked'&&validator.errors===0,'The glTF validator could not verify this file.')
  return {report,validator,glb:glb.toString('base64')}
}
async function solve(bin,dir,body,signal){
  const source=body.source
  check(typeof source==='string'&&source.trim()&&Buffer.byteLength(source)<=MiB,'Choose a blueprint up to 1 MB.')
  const args=['sketch']
  if(body.export===true){
    check(typeof body.id==='string'&&/^[A-Za-z0-9_.-]{1,80}$/.test(body.id),'Select a named sketch first.')
    args.push('--with-step','--id='+body.id)
  }
  const report=await convert(bin,dir,args,source,signal)
  check(report.schema==='bluedraft.sketch-report.v1'&&report.source_sha256===sha256(source)&&
    report.sketches.length>0,'The solve no longer matches this sketch.')
  if(body.export===true)check(report.export?.audit?.passed&&report.export.id===body.id&&
    report.mates.every(m=>m.passed)&&report.export.sha256===sha256(report.step),'The exported solid did not pass its checks.')
  return {report}
}
export async function exchangeFile(binaryPath,body,signal=new AbortController().signal){
  const operation=body?.action==='intake'?intake:body?.action==='sketch'?solve:null
  check(operation,'Unknown conversion.')
  const bin=executable(binaryPath),solver=await digestFile(bin)
  const dir=fs.mkdtempSync(join(tmpdir(),'bd-intake-'))
  try{
    const output=await operation(bin,dir,body,signal)
    check(solver===await digestFile(bin),'The runtime changed. Open the file again.')
    return {...output,solver_sha256:solver}
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
// Save only a freshly revalidated conversion of the exact preview.
export async function addConversion(bin,body,catalog,signal){
  check(catalog&&catalog.enabled()&&body.consent===true,'Confirm adding this model to the local project library.')
  const {report,glb,solver_sha256,validator}=await exchangeFile(bin,{action:'intake',fbx:body.fbx},signal)
  check(body.source===report.source_sha256&&body.preview===report.output_glb_sha256&&body.solver===solver_sha256,
    'The converted model changed. Review the current preview before saving.')
  check(report.lossless||body.acceptLoss===true,'Review all conversion notes before adding this model.')
  const displayName=String(body.title??'').normalize('NFC').replace(/[\p{C}\\/]/gu,' ').replace(/\s+/g,' ').trim().slice(0,80)||'Imported model'
  const base=catalog.root
  fs.mkdirSync(base,{recursive:true,mode:0o700})
  check(!fs.lstatSync(base).isSymbolicLink(),'Choose a local projects directory.')
  const final=join(base,'intake-'+randomUUID()),temp=fs.mkdtempSync(join(base,'preview-intake-'))
  const write=(file,data)=>fs.writeFileSync(join(temp,file),data,{flag:'wx',mode:0o600})
  try{
    write('model.glb',Buffer.from(glb,'base64'))
    // Keep user paths and the original FBX out of the library.
    write('intake.json',JSON.stringify({schema:'bluedraft.intake-binding.v1',source_sha256:report.source_sha256,
      model_sha256:report.output_glb_sha256,solver_sha256,counts:report.counts,validator,
      accepted_losses:report.losses.map(l=>l.kind)},null,2))
    write('bluedraft.meta.json',JSON.stringify({displayName,workspace:'live',taxonomy:['Imports'],order:1,
      tags:['fbx'],pinned:false,notes:'Imported model · '+report.counts.triangles+' triangles'}))
    signal.throwIfAborted()
    check(catalog.enabled()&&!fs.existsSync(final),'Project location changed. Open the preview again.')
    fs.renameSync(temp,final)
  }finally{
    if(fs.existsSync(temp))fs.rmSync(temp,{recursive:true,force:true})
  }
  const id=catalog.register(final)
  return id?{id}:{saved:true,warning:'Saved. Refresh Projects to see the new model.'}
}
export function fileExchangeHandler(bin,catalog){
  let inUse=0
  return async({req,res,onHost,readBody,sendJson})=>{
    const reply=(n,obj)=>sendJson(req,res,n,obj)
    if(!onHost||req.headers['x-bluedraft-build']!=='1')return reply(403,{error:'Open local files on the host computer.'})
    if(req.method!=='POST')return reply(405,{error:'POST required.'})
    if(inUse>=2)return reply(429,{error:'Two conversions are running. Please try again in a moment.'})
    const controller=new AbortController()
    res.once('close',()=>controller.abort())
    inUse++
    try{
      const body=JSON.parse(await readBody(req,28*MiB))
      const result=body?.action==='add'?await addConversion(bin,body,catalog,controller.signal):
        await exchangeFile(bin,body,controller.signal)
      if(!res.destroyed)return reply(200,result)
    }catch(e){if(!res.destroyed)return reply(422,{error:e.message})}
    finally{inUse--}
  }
}

