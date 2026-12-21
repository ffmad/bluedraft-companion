export async function convert<T>(request:Record<string,unknown>,signal:AbortSignal):Promise<T>{
  const response=await fetch('/api/studio-exchange',{method:'POST',signal,
    headers:{'content-type':'application/json','x-bluedraft-build':'1'},body:JSON.stringify(request)})
  const payload=await response.json()
  if(!response.ok)throw Error(payload.error||'Could not open the file.')
  return payload
}
export function download(data:Blob,name:string){
  const a=document.createElement('a'),url=URL.createObjectURL(data)
  a.href=url;a.download=name;a.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
export const problem=(e:unknown)=>e instanceof Error?e.message:'Please try another file.'
export const encode=(file:File)=>new Promise<string>((resolve,reject)=>{
  const reader=new FileReader()
  reader.onerror=()=>reject(Error('Could not read this file.'))
  reader.onload=()=>resolve(String(reader.result).split(',')[1]!)
  reader.readAsDataURL(file)
})
export function glb(data:string,name:string){
  const str=atob(data),bytes=new Uint8Array(str.length)
  for(let i=0;i<str.length;i++)bytes[i]=str.charCodeAt(i)
  return new File([bytes],name.replace(/\.fbx$/i,'.glb'),{type:'model/gltf-binary'})
}
export type Intake={
  report:{
    source_sha256:string;output_glb_sha256:string;source_units:string;source_up_axis:string;unit_scale_to_m:number;fbx_version:number
    losses:{kind:string;severity:string;target:string;detail:string}[];lossless:boolean
    counts:{nodes:number;triangles:number;materials:number;skins:number;joints:number;embedded_textures:number;animation_clips:number}
  };validator:{warnings:number};solver_sha256:string
}
// Only explicit saves persist. Keep originals, never trust old conversions on reopen.
export type StoredSource={key:string;file:File;at:number}
export function sources(edit?:StoredSource|string):Promise<StoredSource[]>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('bluedraft.open-files',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('files',{keyPath:'key'})
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{
      const db=request.result
      try{
        const tx=db.transaction('files',edit?'readwrite':'readonly'),store=tx.objectStore('files')
        if(typeof edit==='string')store.delete(edit)
        else if(edit)store.put(edit)
        const list=store.getAll()
        tx.oncomplete=()=>resolve((list.result as StoredSource[]).sort((a,b)=>b.at-a.at))
        tx.onabort=()=>reject(tx.error)
      }catch(e){reject(e)}finally{db.close()}
    }
  })
}
