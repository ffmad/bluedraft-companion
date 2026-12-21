import {readFile,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {resolveWorkspaceDir} from '../editorial-api.mjs'
import {resolvePartMemoryScope} from '../brain-studio-plan.mjs'
import {digest} from './compile.mjs'
import {ok} from './scene-shapes.mjs'

// Style parameters describe the two local takes. Never write a mechanical
// lesson, body measurements, names, reference media, or raw motion here.
const styles=new Map([
  ['take_measured',{recoil_scale:.75,gaze_lead_s:.08}],
  ['take_alert',{recoil_scale:1.25,gaze_lead_s:.18}]])
const domain='hesitation_feel'
function context(brain,state){
  const {workspace='live',edition='default',branch='main'}=state.domain??{}
  const identity={workspace,edition,branch,projectId:state.id,assetId:state.id}
  const enabled=()=>brain.partMemory?.isEnabled(resolvePartMemoryScope({scope:workspace,edition,branch}))===true
  return {identity,enabled}
}
export function preferredMotion(brain,state,creative){
  if(!creative||!brain?.motionRig||!state.id)return null
  const {identity,enabled}=context(brain,state)
  if(!enabled())return null
  const {items}=brain.motionRig.recallPreferences({identity,domain,allowCrossProject:true})
  for(const item of items){
    if(item.consent_scope!=='workspace')continue
    for(const [name,p] of styles)if(p.gaze_lead_s===item.params.gaze_lead_s&&p.recoil_scale===item.params.recoil_scale)
      return name
  }
  return null
}
export async function motionChoice(host,body){
  const dir=await resolveWorkspaceDir(host.root,body.id)
  const load=async name=>{
    const path=join(dir,name)
    ok(await realpath(path)===path,'Invalid local film source')
    return readFile(path)
  }
  const state=JSON.parse(await load('.prompt-result.json'))
  ok(state.status==='ready'&&state.id===body.id&&state.performanceHash,'Choose an exported performance')
  const {identity,enabled}=context(host.brain,state)
  const book=host.brain.motionRig
  const list=()=>book.recallPreferences({identity,domain,allowCrossProject:false}).items
    .filter(x=>x.same_project&&x.consent_scope==='workspace')
  const own=list()
  if(body.action==='forgetMotion'){
    ok(body.consent===true&&own.some(a=>a.id===body.choice),'Choose a saved performance preference from this project')
    book.forgetPreferences({identity,id:body.choice})
  }else if(body.action==='saveMotion'){
    ok(body.consent===true&&enabled(),'Choose to remember motion and make sure learning is enabled')
    ok(body.hash===state.performanceHash&&state.performanceHash===digest(await load('scene.glb')),'The exported scene changed. Review it again.')
    const actor=state.actions?.find(x=>x.actor===body.actor)
    ok(actor?.options?.some(o=>o.id===body.take)&&styles.has(body.take),'Review this take before remembering it')
    ok(!own.length,'Forget the earlier preference before choosing another')
    book.savePreference({identity,domain,params:styles.get(body.take),consent:{granted:true,scope:'workspace'}})
  }else ok(body.action==='listMotion','Invalid motion preference action')
  return {choices:list().map(item=>({id:item.id,take:[...styles].find(([,p])=>
    p.recoil_scale===item.params.recoil_scale&&p.gaze_lead_s===item.params.gaze_lead_s)?.[0]}))}
}
