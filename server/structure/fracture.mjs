import {BoxGeometry,Vector3} from 'three'
import {Document,NodeIO} from '@gltf-transform/core'
import {requireValue as check,sha256} from '../physics-geometry.mjs'
import {buildAssembly,fields,hashJSON,validId} from './assembly.mjs'
import {verifySplit,orthogonalCells} from './cut-proof.mjs'
import {readStock,writePieces} from './cut-model.mjs'

const V=p=>new Vector3(...p)
const cap=16*1024*1024
export async function splitModel(source,plan,solve){
  fields(plan,'root cuts interior')
  check(validId(plan.root)&&Array.isArray(plan.cuts)&&plan.cuts.length>=2&&plan.cuts.length<=7,'Author 2–7 cut planes')
  const stock=await readStock(source,plan)
  const report=await solve(stock.input)
  const proof=verifySplit(stock.input,report)
  const {data,names,mapping,images,maxError}=await writePieces(stock,report,plan.interior)
  const scale=stock.frame.scale[0]
  const provenance=JSON.stringify({schema:'bluedraft.split-provenance.v1',source_sha256:sha256(source),split_sha256:sha256(data),
    matrix:stock.matrix.toArray(),plan,report,mapping,images,proof})
  check(Buffer.byteLength(provenance)<=cap,'Cut provenance too large')
  const summary={faces:proof.originalFaces,exterior:proof.exterior,interior:proof.interior,images:images.length,
    maxError,volume_m3:proof.volume*scale**3,parts:report.pieces.length,interfaces:proof.links.map(c=>({id:c.id,area_m2:c.area_m2*scale**2,parts:c.parts}))}
  const solids=report.pieces.map((p,i)=>({
    id:p.id,volume:p.volume_m3*scale**3,
    boxes:orthogonalCells(p)?.map(({center,size},j)=>['Box_'+i+'_'+j,center,size])
  }))
  let reason=''
  if(solids.some(p=>!p.boxes))reason='These cut faces cannot be represented exactly by the supported box colliders.'
  else if(proof.links.some(i=>i.parts.length!==2))reason='A later cut split an earlier bond over several pieces.'
  const anchor=point=>V(point).applyMatrix4(stock.matrix).toArray()
  return {reason,summary,data,names,provenance,links:proof.links,solids,frame:stock.frame,anchor}
}

export async function prepareFracture(source,plan,setup,solve){
  const f=await splitModel(source,plan,solve)
  if(f.reason||!setup)return {staticOnly:true,reason:f.reason||'Choose support, material density and connection limits to test motion.',
    cut:f.summary,model:f.data.toString('base64'),provenance:Buffer.from(f.provenance).toString('base64')}
  fields(setup,'fixed density_kg_m3 limits load duration_s floor_y_m')
  const {fixed,density_kg_m3:density,limits,load,duration_s,floor_y_m}=setup
  check(Number.isFinite(density)&&density>0&&density<=50000&&f.solids.some(s=>s.id===fixed),'Choose a support and density in kg/m³')
  check(Array.isArray(limits)&&limits.length===f.links.length,'Set a force and torque limit on each cut')
  const connected=new Set([fixed]),bonds=[]
  while(connected.size<f.solids.length){
    const c=f.links.find(c=>c.parts.filter(id=>connected.has(id)).length===1)
    check(c,'Cuts do not form a connected tree')
    const [a,b]=connected.has(c.parts[0])?c.parts:[...c.parts].reverse()
    const rating=limits.find(l=>l.id===c.id)
    check(rating,'Missing cut rating '+c.id)
    fields(rating,'id force_n torque_nm')
    bonds.push([c.id,a,b,c.anchor_m,rating.force_n,rating.torque_nm]);connected.add(b)
  }
  const pieces=f.solids.map(t=>({id:t.id,kg:t.volume*density,held:t.id===fixed,boxes:t.boxes}))
  const assembly=await buildAssembly({pieces,bonds,frame:f.frame,load,duration_s,floor_y_m})
  return {...f,source:assembly.source,recipe:assembly.recipe}
}

export function matchFracture(f,recipe,bindings){
  const identity=r=>[r.bodies.map(({id,held,nodes})=>[id,held,nodes]),r.bonds.map(({id,a,b,at_m})=>[id,a,b,at_m])]
  check(!f.staticOnly&&hashJSON(identity(f.recipe))===hashJSON(identity(recipe)),'Recut the original to change the joint layout.')
  for(const entry of bindings){
    const links=f.links.filter(l=>l.parts.includes(entry.part_id)).map(l=>l.id).sort()
    check(links.length,'Unbound fracture piece')
    entry.cut_surface_id=links.length===1?links[0]:'set-'+hashJSON(links)
  }
}

// Textured stock. Sample and custom assemblies go through the identical cutter.
export async function sampleStock(breakPoint=.35){
  check(Number.isFinite(breakPoint)&&breakPoint>=.23&&breakPoint<=.52,'Choose a split from 23% to 52%')
  const d=new Document(),buf=d.createBuffer(),scene=d.createScene()
  d.getRoot().setDefaultScene(scene)
  const g=new BoxGeometry(1.8,.16,.2),mesh=d.createMesh('Rail')
  const width=512,height=128,pixels=Buffer.alloc(width*height*3)
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const stripe=(x+Math.floor(y*.52))%56<16
    const paint=(y<8||y>119)?[23,45,76]:(stripe?[225,236,255]:[31,95,196])
    pixels.set(paint,(y*width+x)*3)
  }
  const {default:sharp}=await import('sharp')
  const png=await sharp(pixels,{raw:{width,height,channels:3}}).png().toBuffer()
  const tex=d.createTexture('Striped enamel').setImage(png).setMimeType('image/png')
  const mat=d.createMaterial('Enamel').setBaseColorTexture(tex).setRoughnessFactor(.46).setMetallicFactor(.12)
  const acc=(type,a)=>d.createAccessor().setType(type).setArray(a).setBuffer(buf)
  mesh.addPrimitive(d.createPrimitive().setMaterial(mat).setIndices(acc('SCALAR',g.index.array))
    .setAttribute('POSITION',acc('VEC3',g.attributes.position.array)).setAttribute('NORMAL',acc('VEC3',g.attributes.normal.array))
    .setAttribute('TEXCOORD_0',acc('VEC2',g.attributes.uv.array)))
  scene.addChild(d.createNode('Rail').setMesh(mesh).setTranslation([0,1.16,0]))
  return {source:Buffer.from(await new NodeIO().writeBinary(d)),title:'Enamel rail',
    plan:{root:'rail',cuts:[
      {id:'shoulder',part:'rail',negative:'support',positive:'free',point:[(breakPoint-.5)*1.8,0,0],normal:[1,0,0]},
      {id:'endJoint',part:'free',negative:'center',positive:'tip',point:[.48,0,0],normal:[1,0,0]}]},
    setup:{fixed:'support',density_kg_m3:58,limits:[{id:'shoulder',force_n:300,torque_nm:42},{id:'endJoint',force_n:850,torque_nm:400}],
      load:{body:'tip',point:[.82,.07,.02],direction:[0,-1,0],rated:7,overload:150,start:.35,duration:.045},duration_s:2.3}}
}
