import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {Vector3,Matrix4,Quaternion} from 'three'
import {requireValue as check,sha256} from '../physics-geometry.mjs'

const io=()=>new NodeIO().registerExtensions(ALL_EXTENSIONS)
const V=p=>new Vector3(...p)
const vec=(p,n)=>Array.isArray(p)&&p.length===n&&p.every(Number.isFinite)
const permitted=/^(POSITION|NORMAL|TANGENT|TEXCOORD_[01]|COLOR_0)$/
const imageHashes=root=>root.listTextures().map(t=>sha256(t.getImage()))

// Retain the actual source primitive and corner index at each UV seam. The
// geometry solver can weld positions without welding attributes across a seam.
export async function readStock(data,plan){
  const reader=io(),raw=await reader.binaryToJSON(data)
  const g=raw.json
  check(![...g.images??[],...g.buffers??[]].some(x=>x.uri)&&!g.skins?.length&&!g.animations?.length&&
    !g.cameras?.length&&g.meshes?.length===1&&g.scenes?.length===1&&
    (g.extensionsUsed??[]).every(k=>k.startsWith('KHR_materials_')&&ALL_EXTENSIONS.some(e=>e.EXTENSION_NAME===k)),
    'Choose one solid with embedded geometry, textures and supported PBR materials.')
  const doc=await reader.readJSON(raw),root=doc.getRoot(),scene=root.listScenes()[0],hosts=[]
  scene.traverse(n=>{if(n.getMesh())hosts.push(n)})
  check(hosts.length===1,'Split a single solid at a time')
  const node=hosts[0],matrix=new Matrix4().fromArray(node.getWorldMatrix())
  const t=new Vector3(),q=new Quaternion(),s=new Vector3()
  matrix.decompose(t,q,s)
  check(Math.min(...s.toArray())>0&&Math.max(...s.toArray())-Math.min(...s.toArray())<s.x*1e-7&&
    new Matrix4().compose(t,q,s).elements.every((v,k)=>Math.abs(matrix.elements[k]-v)<1e-8),
    'Apply mirrored, sheared or nonuniform transforms before cutting.')
  const positions=[],indices=[],corners=[],weld=new Map()
  const prims=node.getMesh().listPrimitives()
  for(const [pi,p] of prims.entries()){
    const pos=p.getAttribute('POSITION'),index=p.getIndices(),count=index?.getCount()??pos?.getCount()
    check(pos&&count>0&&count%3===0&&indices.length+count/3<=2048&&p.getMode()===4&&!p.listTargets().length&&
      p.listSemantics().every(k=>permitted.test(k)&&p.getAttribute(k).getCount()===pos.getCount()),
      'Use at most 2,048 plain triangles with standard normals, tangents, UVs or colors.')
    for(let j=0;j<count;j+=3){
      const tri=[j,j+1,j+2].map(i=>index?index.getScalar(i):i)
      corners.push({pi,tri})
      indices.push(tri.map(i=>{
        check(Number.isInteger(i)&&i>=0&&i<pos.getCount(),'Invalid source corner')
        const point=pos.getElement(i,[])
        check(vec(point,3),'Invalid vertex position')
        const key=point.join()
        if(!weld.has(key))weld.set(key,positions.push(point)-1)
        return weld.get(key)
      }))
    }
  }
  return {doc,prims,corners,node,scene,matrix,frame:{translation:t.toArray(),rotation:q.toArray(),scale:s.toArray()},
    input:{op:'precut_chain',root:plan.root,cuts:plan.cuts,positions,indices}}
}

function interpolate(p,tri,k,w){
  const attr=p.getAttribute(k)
  const a=tri.map(i=>attr.getElement(i,[]))
  let row=a[0].map((_,j)=>w.reduce((s,v,i)=>s+a[i][j]*v,0))
  check(row.every(Number.isFinite),'Nonfinite surface data')
  if(k==='NORMAL'||k==='TANGENT'){
    const d=V(row.slice(0,3))
    check(d.lengthSq()>1e-10,'Ambiguous surface normal')
    row=d.normalize().toArray()
    if(k==='TANGENT'){
      check(a.every(r=>Math.abs(r[3])===1&&r[3]===a[0][3]),'Split the tangent seam before cutting.')
      row.push(a[0][3])
    }
  }
  return row
}

export async function writePieces(stock,report,finish=[.72,.23,.052]){
  check(vec(finish,3)&&finish.every(c=>c>=0&&c<=1),'Choose a linear RGB interior.')
  const {doc,prims,corners,matrix,scene}=stock
  const root=doc.getRoot(),buffer=root.listBuffers()[0]
  const original={meshes:root.listMeshes(),nodes:root.listNodes(),accessors:root.listAccessors()}
  const images=imageHashes(root)
  const cap=doc.createMaterial('Exposed interior').setBaseColorFactor([...finish,1]).setMetallicFactor(0).setRoughnessFactor(.86)
  const names=new Map(),mapping=[],expected=[]
  for(const piece of report.pieces){
    const groups=new Map()
    for(const [j,face] of piece.indices.entries()){
      const o=piece.origins[j],corner=corners[o.triangle],p=corner?prims[corner.pi]:null
      const id=p?'outer_'+corner.pi:'inner_'+o.cut_surface_id
      if(!groups.has(id))groups.set(id,{p,cut:o.cut_surface_id,triangles:[],attrs:{POSITION:[]}})
      const {attrs,triangles}=groups.get(id)
      const tri=face.map(i=>piece.positions[i])
      triangles.push(j)
      const [a,b,c]=tri.map(V),normal=b.sub(a).cross(c.sub(a)).normalize().toArray()
      for(const [i,v] of tri.entries()){
        attrs.POSITION.push(...v)
        if(p){
          for(const k of p.listSemantics())if(k!=='POSITION')
            (attrs[k]??=[]).push(...interpolate(p,corner.tri,k,o.barycentric[i]))
        }else (attrs.TEXCOORD_0??=[]).push(...o.uv_m[i])
        if(!p?.getAttribute('NORMAL'))(attrs.NORMAL??=[]).push(...normal)
      }
    }
    const partNodes=[]
    for(const [slot,{attrs,p,cut,triangles}] of groups){
      const id='Face_'+mapping.length
      const material=p?p.getMaterial():cap
      const primitive=doc.createPrimitive().setMaterial(material).setExtras({...p?.getExtras(),part_id:piece.id,cut_surface_id:cut??null})
      for(const [k,values] of Object.entries(attrs)){
        const arity=values.length/(3*triangles.length)
        check([2,3,4].includes(arity),'Unsupported channel width')
        const a=doc.createAccessor().setType('VEC'+arity).setArray(new Float32Array(values)).setBuffer(buffer)
        primitive.setAttribute(k,a)
      }
      scene.addChild(doc.createNode(id).setMatrix(matrix.toArray()).setMesh(doc.createMesh(id).addPrimitive(primitive)))
      partNodes.push(id)
      mapping.push({id,slot,part_id:piece.id,cut_surface_id:cut??null,triangles})
      expected.push({attrs,material:material?root.listMaterials().indexOf(material):-1})
    }
    names.set(piece.id,partNodes)
  }
  for(const list of Object.values(original))for(const item of list)item.dispose()
  const data=Buffer.from(await io().writeBinary(doc))
  check(data.length<=16*1024*1024,'Split model is larger than 16 MiB.')
  const after=(await io().readBinary(data)).getRoot()
  check(JSON.stringify(imageHashes(after))===JSON.stringify(images),'A source image changed')
  const nodes=new Map(after.listNodes().map(n=>[n.getName(),n]))
  let maxError=0
  for(const [i,{id}] of mapping.entries()){
    const p=nodes.get(id).getMesh().listPrimitives()[0]
    check(after.listMaterials().indexOf(p.getMaterial())===expected[i].material,'Changed surface assignment')
    for(const [k,values] of Object.entries(expected[i].attrs)){
      const a=p.getAttribute(k).getArray()
      check(values.length===a.length,'Lost channel')
      for(const [j,v] of values.entries()){
        check(a[j]===Math.fround(v),'Lost cut attribute')
        maxError=Math.max(maxError,Math.abs(v-a[j]))
      }
    }
  }
  return {data,names,mapping,images,maxError}
}
