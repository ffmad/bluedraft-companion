// Private source -> bounded native experiment -> editable GLB + local game data.
// Only a direct tensile load on one rigid convex solid is modelled.
import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {Matrix3,Matrix4,Vector3} from 'three'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {requireValue as check,worldPrimitives,sha256} from './physics-geometry.mjs'
import {runTool} from './build-input.mjs'
import {validateFinalModel} from './finish-validation.mjs'

function remesh(doc,src,world,indices,piece,sign,cap,buffer){
  const inv=world.clone().invert()
  const normal=new Vector3(0,-sign,0).applyMatrix3(new Matrix3().setFromMatrix4(world).transpose()).normalize().toArray()
  const mesh=doc.createMesh()
  const attr=(type,a)=>doc.createAccessor().setType(type).setArray(new Float32Array(a)).setBuffer(buffer)
  // Original triangle-specific corners survive texture, normal and tangent
  // seams. Never interpolate a tangent's discrete handedness across a split.
  for(const internal of [false,true]){
    const prim=doc.createPrimitive().setMaterial(internal?cap:src.getMaterial())
    const fields=internal?['NORMAL','TEXCOORD_0']:src.listSemantics().filter(s=>s!=='POSITION')
    const values=Object.fromEntries(['POSITION',...fields].map(k=>[k,[]]))
    for(const [f,origin] of piece.origins.entries()){
      if(internal!==Object.hasOwn(origin,'interface_triangle'))continue
      for(let i=0;i<3;i++){
        const p=piece.positions[piece.indices[f][i]]
        values.POSITION.push(...new Vector3(...p).applyMatrix4(inv).toArray())
        if(internal){
          values.NORMAL.push(...normal)
          values.TEXCOORD_0.push(...origin.uv_m[i])
          continue
        }
        for(const k of fields){
          check(/^(NORMAL|TANGENT|TEXCOORD_[0-9]+|COLOR_[0-9]+)$/.test(k),'Unsupported vertex attribute '+k)
          const srcAttr=src.getAttribute(k)
          const vs=indices[origin.triangle].map(index=>srcAttr.getElement(index,[]))
          const bary=origin.barycentric[i]
          const out=vs[0].map((_,c)=>vs.reduce((s,v,j)=>s+bary[j]*v[c],0))
          if(k==='NORMAL'||k==='TANGENT'){
            const v=new Vector3(...out)
            check(v.length()>1e-7,'Degenerate interpolated frame')
            out.splice(0,3,...v.normalize().toArray())
            if(k==='TANGENT'){
              check(vs.every(v=>v[3]===vs[0][3]),'Split the UV tangent seam first')
              out[3]=vs[0][3]
            }
          }
          values[k].push(...out)
        }
      }
    }
    for(const [k,arr] of Object.entries(values)){
      const type=internal?(k==='TEXCOORD_0'?'VEC2':'VEC3'):src.getAttribute(k).getType()
      prim.setAttribute(k,attr(type,arr))
    }
    mesh.addPrimitive(prim)
  }
  return mesh
}

export async function releaseModel(bytes,request,workDir,signal){
  const {node:name,experiment}=request
  check(typeof name==='string'&&name.length&&Object.keys(request).every(k=>['node','experiment'].includes(k)),'Name one load-bearing node')
  const parts=await worldPrimitives(bytes)
  const matches=parts.filter(p=>p.id===name)
  check(matches.length===1,'A unique node with one convex primitive is required')
  const part=matches[0]
  const swept=part.bounds.clone()
  swept.min.y=0;swept.max.y=experiment.plane_y_m
  check(parts.every(p=>p===part||!swept.intersectsBox(p.bounds)),'Additional contact in the swept volume is not supported')
  const io=new NodeIO().registerExtensions(ALL_EXTENSIONS)
  const raw=(await io.binaryToJSON(bytes)).json
  check((raw.extensionsUsed??[]).every(k=>k.startsWith('KHR_materials_')||k==='KHR_texture_transform'),
    'Use an uncompressed, static source with standard surface materials')
  const doc=await io.readBinary(bytes),root=doc.getRoot(),buffer=root.listBuffers()[0]
  const nodes=root.listNodes().filter(n=>n.getName()===name)
  const node=nodes[0],free=name+'_release'
  check(nodes.length===1&&node.getMesh()&&!root.listNodes().some(n=>n.getName()===free),'Missing or ambiguous source node')
  const src=node.getMesh().listPrimitives()[0]
  const world=new Matrix4().fromArray(node.getWorldMatrix())
  check(world.determinant()>1e-12,'Bake reflected or collapsed transforms first')
  const pos=src.getAttribute('POSITION'),index=src.getIndices()
  const positions=Array.from({length:pos.getCount()},(_,i)=>new Vector3(...pos.getElement(i,[])).applyMatrix4(world).toArray())
  const indices=Array.from({length:(index?.getCount()??pos.getCount())/3},(_,i)=>
    [0,1,2].map(j=>index?index.getScalar(i*3+j):i*3+j))
  check(indices.length<=2048&&positions.length<=6144,'Use a smaller closed convex mesh')
  const report=JSON.parse(await runTool(process.env.BLUEDRAFT_BIN||'bluedraft',['motion'],workDir,signal,
    JSON.stringify({op:'axial_release',positions,indices,experiment})))
  check(report.schema==='bluedraft.axial-release.v1'&&report.overload.first_failed_bond==='plane','Missing native release measurement')
  const cap=doc.createMaterial('Fracture interior').setRoughnessFactor(.89).setMetallicFactor(0).setBaseColorFactor([.43,.31,.205,1])
  const [top,loose]=report.shape.pieces.map((p,i)=>remesh(doc,src,world,indices,p,i?-1:1,cap,buffer))
  const original=node.getMesh()
  node.setMesh(top)
  if(!root.listNodes().some(n=>n.getMesh()===original))original.dispose()
  const moving=doc.createNode(free).setMesh(loose)
  node.addChild(moving)
  const local=new Matrix3().setFromMatrix4(world.clone().invert())
  const times=Float32Array.from(report.time_s)
  const values=Float32Array.from(report.offset_y_m.flatMap(y=>new Vector3(0,y,0).applyMatrix3(local).toArray()))
  const acc=(type,a)=>doc.createAccessor().setBuffer(buffer).setType(type).setArray(a)
  const sampler=doc.createAnimationSampler().setInput(acc('SCALAR',times)).setOutput(acc('VEC3',values))
  doc.createAnimation('Release').addSampler(sampler).addChannel(doc.createAnimationChannel()
    .setTargetNode(moving).setTargetPath('translation').setSampler(sampler))
  const glb=await io.writeBinary(doc)
  // Texture rows have explicit seconds (impact need not land on a frame).
  // Two RGBA32F texels per rigid piece: translation/time then quaternion.
  const texture=Buffer.alloc(times.length*64)
  for(let i=0;i<times.length;i++){
    const row=[0,0,0,times[i],0,0,0,1,...values.slice(i*3,i*3+3),times[i],0,0,0,1]
    row.forEach((v,k)=>texture.writeFloatLE(v,i*64+k*4))
  }
  const layout={schema:'bluedraft.rigid-texture.v1',width:4,height:times.length,format:'rgba32f-le',space:'delta_in_source_local',
    nodes:[name,free],times:'w_even_texels',sampling:'linear_seconds_clamp',release_s:report.release_time_s,
    impact_s:report.impact_time_s,glb_sha256:sha256(glb),texture_sha256:sha256(texture)}
  return {glb,texture,layout,report:{...report,source_sha256:sha256(bytes),experiment,layout}}
}

export async function exportRelease(input,spec,out,signal=new AbortController().signal){
  const bytes=await readFile(input),request=JSON.parse(await readFile(spec,'utf8'))
  const result=await releaseModel(bytes,request,dirname(input),signal)
  await mkdir(out)
  const save=(name,data)=>writeFile(join(out,name),data,{flag:'wx'})
  const model=join(out,'release.glb')
  await save('release.glb',result.glb)
  const validation=await validateFinalModel(model,signal,result.layout.glb_sha256)
  check(validation.status==='checked','Native validation is required to accept this release')
  await save('poses.rgba32f',result.texture)
  await save('poses.json',JSON.stringify(result.layout,null,2))
  await save('experiment.json',JSON.stringify({...result.report,validation},null,2))
  return {model,validation,release_s:result.layout.release_s,impact_s:result.layout.impact_s}
}
