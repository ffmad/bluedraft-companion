import {buildComponentRelationshipPlan,createConsumerReceipt,verifyComponentPlanBinding} from '@bluedraft/brain/component-plan.mjs'
import {digest} from './compile.mjs'

// Only numeric, in-scope finish recommendations may cross into the compiler.
// A new film is a new private origin. No model-provided workspace or branch.
export function planAssembly(brain,id,b,sourceDigest,allowRecall){
  const identity={workspace:id,projectId:id,assetId:id+'-shell',edition:'default',branch:'main'}
  const material=({porcelain:'ceramic',alloy:'metal',enamel:'polymer'})[b.body]
  const matches=allowRecall&&material?brain.physical.recall({identity,requireDiagnosis:true,domain:'surface',features:{material}}).matched:[]
  const prior=matches.find(m=>m.scope==='personal'&&m.status==='active'&&m.confidence>=.65&&Number.isFinite(m.params?.roughness))
  const roughness=prior?.params.roughness??({porcelain:.26,alloy:.29,enamel:.21,rubber:.72})[b.body]
  const z=b.motion==='roll'?41:b.motion==='walk'?55:68
  const count=b.motion==='hover'?4:b.count
  const parts=[
    {id:'ground',pos_mm:[0,2,0],size_mm:[2500,4,1100],grounded:true,construction:{method:'heightfield'}},
    {id:'drive',pos_mm:[0,z,0],size_mm:[85,37,85],construction:{method:b.motion,secondary_details:[count]}},
    {id:'shell',pos_mm:[0,z+15+b.shellHeight/2,0],size_mm:[b.shellWidth,b.shellHeight,b.shellWidth],
      shape:'cylinder',on:'drive',surfaces:{finish_class:material||'rubber',roughness,finish_hex:'#'+b.paint},construction:{method:'turned_or_extruded'}}
  ]
  const component=buildComponentRelationshipPlan({modality:'design',producer:'prompt_film',sourceDigest,
    spanMm:b.span*2,sourceHashKind:'sha256',coreParts:parts.map(p=>({...p,inferred:true})),
    sceneInstances:[{id:'lead',asset_id:id}],revision:1})
  if(!verifyComponentPlanBinding(component,{expectedSourceDigest:sourceDigest}).valid)throw Error('Film component plan changed')
  const shell=component.entities.find(x=>x.id==='part_shell')
  const drive=component.entities.find(x=>x.id==='part_drive')
  const floor=component.entities.find(x=>x.id==='part_ground')
  if(!shell||!floor||drive?.construction.method!==b.motion||floor.construction.method!=='heightfield')throw Error('Unresolved film components')
  const [shellWidth,shellHeight]=shell.geometry_hint.size_mm
  const design={...b,shellWidth,shellHeight,roughness:shell.surfaces.roughness,motion:drive.construction.method}
  const memory={requested:allowRecall,domain:material?'surface':null,material,applied:prior?digest(prior.id):null,roughness:design.roughness}
  return {design,memory,component}
}

export function consumedPlan(component,sourceDigest,motion){
  const receipt=createConsumerReceipt({consumer:'prompt_film',plan:component,expectedSourceDigest:sourceDigest,
    expectedRevision:component.revision,appliedIds:['part_shell','part_drive','part_ground'],actualChecks:[motion]})
  if(!receipt.binding_valid||receipt.unmatched_ids.length)throw Error('Film components have changed')
  return receipt
}
