import * as T from "three";

export interface TakeSummary {
  label: string; seconds: number; sequence: boolean; clip?:string;
  cues?: {start:number; end:number; title:string}[];
}
export interface TakeCursor {follow?:boolean;index:number; seconds:number; mix:number}

// Only show animation tracks actually present in this checkpoint. A motion
// in a different model or blueprint revision must never leak into the replay.
export function availableTakes(root:T.Group,clips:T.AnimationClip[]){
  const valid = clips.filter(clip=>{
    if(!clip.tracks.length || !(clip.duration>0 && clip.duration<3600) || clip.tracks.length>2048)return false;
    return clip.tracks.every(track=>{
      if(!track.times.length || !track.values.length)return false;
      try{
        const {nodeName,propertyName,objectName}=T.PropertyBinding.parseTrackName(track.name);
        if(objectName||!["position","quaternion","scale","morphTargetInfluences"].includes(propertyName))return false;
        const node=T.PropertyBinding.findNode(root,nodeName) as T.Object3D|null;
        return node && propertyName in node && Number.isFinite(track.times[track.times.length-1]);
      }catch{return false}
    });
  });
  // The engine writes open_sequence for assemblies with two or more
  // joints and no explicit sequence. A joint track alone remains opt-in.
  const priority=(clip:T.AnimationClip)=>/^seq_/i.test(clip.name)?0:
    clip.name==="open_sequence"?1:/^joint_/i.test(clip.name)?3:2;
  valid.sort((a,b)=>priority(a)-priority(b));
  const takes=valid.map((clip,i)=>{
    const name=clip.name.replace(/^(?:seq|joint)_/i,"").replace(/[_-]+/g," ").trim().replace(/^./,s=>s.toUpperCase());
    return {clip:clip.name,label:clip.name==="open_sequence"?"All movements":name||"Motion "+(i+1),seconds:clip.duration,sequence:priority(clip)<=1};
  });
  return {valid,takes};
}

// Use only a solution recorded with the clip. Never attach current-project
// timing to an old take, or create a playable track from a plan alone.
type Plan = {id:string; label:string; duration_s:number; steps:{joint:string;start_s:number;duration_s:number}[]}
export function namedTakes(takes:TakeSummary[],plans?:Plan[]):TakeSummary[] {
  if (!Array.isArray(plans)) return takes;
  return takes.map(take=>{
    if(!take.sequence)return take;
    const matched=plans.filter(p=>p && typeof p.id==="string" && take.clip==="seq_"+p.id);
    if(matched.length!==1)return take;
    const s=matched[0];
    if(!Number.isFinite(s.duration_s)||Math.abs(s.duration_s-take.seconds)>0.001||
        !Array.isArray(s.steps)||!s.steps.length||s.steps.length>192)return take;
    const cues=[];
    for(const step of s.steps){
      if(!step||typeof step.joint!=="string"||!step.joint.trim()||
         !Number.isFinite(step.start_s)||step.start_s<0||!Number.isFinite(step.duration_s)||
         step.duration_s<=0||step.start_s+step.duration_s>take.seconds+.001)return take;
      const title=step.joint.slice(0,80).replace(/[_-]+/g," ").replace(/^./,l=>l.toUpperCase());
      cues.push({start:step.start_s, end:step.start_s+step.duration_s, title});
    }
    const label=(typeof s.label==="string" && s.label.trim().slice(0,80))||take.label;
    return {...take,label,cues:cues.sort((a,b)=>a.start-b.start)};
  });
}

// Temporal envelope for the first recorded sequence. During its declared
// time interval the mixer samples the true, unscaled source clock. Ease
// in and out *outside* that interval if the pose differs from rest.
export function takeLength(take?:TakeSummary){
  return take?.sequence && take.seconds<=10?Math.round(1800+take.seconds*1000):0;
}
export function takeFrame(take:TakeSummary|undefined,u:number):TakeCursor|undefined{
  const duration=takeLength(take);
  if(!duration||!take)return;
  const time=duration*u/1000;
  const local=time-.84;
  const f=Math.min(1,1+local/.34,1+(take.seconds-local)/.42);
  if(f<=0)return;
  return {index:0,seconds:Math.min(take.seconds,Math.max(0,local)),mix:f*f*(3-2*f)};
}

export function takePlayer(root:T.Group,clips:T.AnimationClip[]){
  const {valid,takes}=availableTakes(root,clips);
  const mixer=new T.AnimationMixer(root);
  let playing:T.AnimationAction|undefined;
  let last:TakeCursor|undefined;
  const rest=new Map<T.Object3D,T.Matrix4>();
  function clear(){
    if(!playing)return;
    playing.stop();
    playing=undefined;
    last=undefined;
    root.updateMatrixWorld(true);
    rest.clear();
  }
  function seek(cursor?:TakeCursor){
    if(!cursor || !valid[cursor.index] || cursor.mix<=0){
      if(!playing)return false;
      clear();
      return true;
    }
    if(last&&cursor.index===last.index&&cursor.seconds===last.seconds&&cursor.mix===last.mix)return false;
    if(!playing||cursor.index!==last?.index){
      clear();
      root.updateMatrixWorld(true);
      root.traverse(o=>{if((o as T.Mesh).isMesh)rest.set(o,o.matrixWorld.clone())});
      playing=mixer.clipAction(valid[cursor.index]);
      playing.setLoop(T.LoopOnce,1);
      playing.clampWhenFinished=true;
      playing.play();
    }
    // Paused actions honour the exact timestamp even at the last key.
    playing.paused=true;
    playing.time=Math.max(0,Math.min(playing.getClip().duration,cursor.seconds));
    playing.setEffectiveWeight(Math.max(0,Math.min(cursor.mix,1)));
    mixer.update(0);
    root.updateMatrixWorld(true);
    last=cursor;
    return true;
  }
  const undo=(o:T.Object3D)=>{
    const start=rest.get(o);
    if(!start||Math.abs(o.matrixWorld.determinant())<1e-24)return;
    return start.clone().multiply(o.matrixWorld.clone().invert());
  };
  // Compute the moving set from actual non-constant rigid tracks. A parent
  // track carries all its rigid descendants. Morph/skin movement needs a
  // different anchor and must not use the rest box as a proxy.
  function bodies(index:number){
    const owners=new Map<T.Object3D,T.Object3D>();
    const clip=valid[index];
    if(!clip)return owners;
    const nodes=new Set<T.Object3D>();
    for(const track of clip.tracks){
      const {nodeName,propertyName}=T.PropertyBinding.parseTrackName(track.name);
      if(propertyName==="morphTargetInfluences")continue;
      const stride=track.getValueSize();
      if(!track.values.some((n,i)=>i>=stride&&Math.abs(n-track.values[i%stride])>1e-8))continue;
      const node=T.PropertyBinding.findNode(root,nodeName);
      if(node instanceof T.Object3D)nodes.add(node);
    }
    // Bind each moving mesh to its closest animated ancestor, independent
    // of track order. A child hinge must keep its own contact footprint.
    root.traverse(child=>{
      if(!(child instanceof T.Mesh)||(child as T.SkinnedMesh).isSkinnedMesh||child.morphTargetInfluences?.length)return;
      for(let owner:T.Object3D|null=child;owner;owner=owner.parent){
        if(nodes.has(owner)){owners.set(child,owner);break}
        if(owner===root)break;
      }
    });
    return owners;
  }
  function movers(index:number){
    return new Set(bodies(index).keys());
  }
  return {seek,clear,takes,undo,movers,bodies,get active(){return !!playing},
    dispose(){clear();mixer.uncacheRoot(root)}};
}
