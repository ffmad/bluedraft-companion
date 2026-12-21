import {NodeIO} from '@gltf-transform/core'
import {Matrix4,Quaternion,Vector3} from 'three'
import {motion,executable} from './native.mjs'
import {requireValue as check,sha256} from '../physics-geometry.mjs'

// Inspect the saved clip at the requested time, including painted face morphs.
// No imported measurements. This is per-surface and per-frame evidence only.
export async function inspectSkin(data,clip,time,bin){
  check(data.length<=64*1024*1024&&Number.isInteger(clip)&&clip>=0&&Number.isFinite(time)&&time>=0,'Invalid clip or sample time')
  const io=new NodeIO(),raw=await io.binaryToJSON(data)
  check(![...raw.json.buffers??[],...raw.json.images??[]].some(item=>item.uri),'Use embedded geometry only')
  const root=(await io.readJSON(raw)).getRoot(),anim=root.listAnimations()[clip]
  check(anim,'Unknown take')
  const morph=new Map(),rest=new Map()
  for(const node of root.listNodes())if(node.getSkin())rest.set(node,new Matrix4().fromArray(node.getWorldMatrix()))
  let duration=0
  for(const c of anim.listChannels()){
    const n=c.getTargetNode(),s=c.getSampler(),path=c.getTargetPath()
    const key=s.getInput(),out=s.getOutput(),last=key.getCount()-1
    check(last>=0&&['LINEAR','STEP'].includes(s.getInterpolation()),'Unsupported interpolation')
    duration=Math.max(duration,key.getScalar(last))
    let a=0,b=last
    while(b>a+1){const k=(a+b)>>1;if(key.getScalar(k)<=time)a=k;else b=k}
    if(time>=key.getScalar(last))a=b
    const u=a===b||s.getInterpolation()==='STEP'?0:Math.max(0,(time-key.getScalar(a))/(key.getScalar(b)-key.getScalar(a)))
    if(path==='weights'){
      const count=out.getCount()/(last+1)
      morph.set(n,Array.from({length:count},(_,k)=>out.getScalar(a*count+k)*(1-u)+out.getScalar(b*count+k)*u))
    }else{
      const x=out.getElement(a,[]),y=out.getElement(b,[])
      if(path==='rotation')n.setRotation(new Quaternion(...x).slerp(new Quaternion(...y),u).toArray())
      else if(path==='translation'||path==='scale')n[path==='translation'?'setTranslation':'setScale'](x.map((p,i)=>p+(y[i]-p)*u))
      else throw Error('Unsupported track')
    }
  }
  check(time<=duration+.00001,'Time outside clip')
  const results=[]
  let budget=0
  for(const [node,base] of rest){
    const skin=node.getSkin(),ibm=skin.getInverseBindMatrices()
    const bone=skin.listJoints().map((joint,k)=>{
      const m=new Matrix4().fromArray(joint.getWorldMatrix())
      return ibm?m.multiply(new Matrix4().fromArray(ibm.getElement(k,[]))):m
    })
    for(const p of node.getMesh().listPrimitives()){
      const pos=p.getAttribute('POSITION'),joints=p.getAttribute('JOINTS_0'),weights=p.getAttribute('WEIGHTS_0')
      const idx=p.getIndices(),size=idx?.getCount()??pos.getCount()
      check(joints&&weights&&!p.getAttribute('JOINTS_1')&&p.getMode()===4&&size%3===0&&
        pos.getCount()<=65000&&size<=390000&&(budget+=size)<=1200000&&results.length<64,'Unsupported skin or geometry budget')
      const targets=p.listTargets().map(t=>t.getAttribute('POSITION'))
      const w=morph.get(node)??(node.getWeights().length?node.getWeights():node.getMesh().getWeights())
      const positions=[],posed=[],triangles=[]
      for(let i=0;i<pos.getCount();i++){
        const v=new Vector3(...pos.getElement(i,[]))
        positions.push(v.clone().applyMatrix4(base).toArray())
        targets.forEach((t,j)=>{if(w[j]&&t)v.addScaledVector(new Vector3(...t.getElement(i,[])),w[j])})
        const a=joints.getElement(i,[]),f=weights.getElement(i,[]),point=new Vector3()
        for(let j=0;j<4;j++)if(f[j])point.addScaledVector(v.clone().applyMatrix4(bone[a[j]]),f[j])
        posed.push(point.toArray())
      }
      for(let i=0;i<size;i+=3)triangles.push(idx?[idx.getScalar(i),idx.getScalar(i+1),idx.getScalar(i+2)]:[i,i+1,i+2])
      const {report}=await motion(executable(bin),{op:'audit_skin_fold',positions,posed,triangles})
      check(report.schema==='bluedraft.skin-fold.v1','Install a matching local surface auditor')
      results.push({mesh:node.getName(),triangles:size/3,...report})
    }
  }
  check(results.length,'No animated skin in this take')
  const total=k=>results.reduce((s,p)=>s+p[k],0)
  return {source:sha256(data),clip,time,scope:'selected_frame_per_primitive',foldovers:total('foldovers'),pinches:total('pinches'),
    contacts:total('self_contacts'),status:results.some(r=>r.status==='failed')?'failed':results.every(r=>r.status==='verified')?'verified':'unknown',results}
}
