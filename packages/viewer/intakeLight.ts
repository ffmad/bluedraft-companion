// Limit the neutral studio to imports with no authored finish. Scene lighting
// instructions, vertex colours and materials keep their existing appearance.
interface Document {
  asset?:{extras?:{bluedraft_intake_source_format?:string}}
  meshes?:{primitives:{material?:number;attributes:Record<string,number>}[]}[]
  extras?:{bluedraftFilm?:Record<string,unknown>}
}
export function unpaintedImport(doc:Document){
  if(doc.asset?.extras?.bluedraft_intake_source_format!=='fbx_binary'||!doc.meshes?.length)return false
  const stage=doc.extras?.bluedraftFilm
  if(stage&&(typeof stage!=='object'||['key','rim','fill','environment','background','sky','readings'].some(k=>k in stage)))return false
  return doc.meshes.every(m=>m.primitives.every(p=>p.material===undefined&&p.attributes.COLOR_0===undefined))
}
