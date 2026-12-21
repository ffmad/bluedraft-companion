import type {Material,Mesh,Object3D} from "three";
import {projectLook,shaderCatalog,shaderGain,type Settings} from "@bluedraft/brain/shaders.mjs";
import {surfaceResolver} from "./finish";
import {StageFinishes} from "./stageFinishes";
import type {Asset} from "../../src/utils/creationTrack";

type Item={mesh:Mesh;original:Material|Material[]};

// Historical playback owns its uniforms. Never resolve a past model from
// mutable project settings, even if the model happens to share a file name.
export function boundFinish(asset:Asset){
  const f=asset.finish;
  if(!f||!asset.hash||asset.hash!==f.model||!/^[0-9a-f]{64}$/.test(f.model))return;
  const look=f.look===undefined?undefined:projectLook(f.look);
  if(f.look!==undefined&&!look||look?.enabled===false)return;
  const hints=f.hints;
  if(!hints||typeof hints!=="object"||Array.isArray(hints)||Object.keys(hints).length>512)return;
  return {look,hints};
}

export class CreationFinishes {
  private stage?:StageFinishes;
  private gains:Settings["gains"]={};
  private last=-1;
  private key="";
  readonly map=new Map<Mesh,Material|Material[]>();
  mount(asset:Asset,root:Object3D,items:Item[]){
    const snapshot=boundFinish(asset);
    const key=snapshot?JSON.stringify(snapshot):"";
    if(key===this.key)return;
    this.dispose();
    if(!snapshot)return;
    this.key=key;
    const stage=this.stage=new StageFinishes();
    // Prewarming may occur while clay or the brush is on screen. Only
    // inspect the unmodified GLB materials. Restore prior bindings now.
    const saved=items.map(i=>i.mesh.material);
    try{
      for(const i of items)i.mesh.material=i.original;
      stage.mount(root,surfaceResolver(snapshot.hints));
      for(const i of items)if(i.mesh.material!==i.original)this.map.set(i.mesh,i.mesh.material);
      for(const {id} of shaderCatalog)this.gains[id]=shaderGain(snapshot.look,id);
    }finally{
      for(const [ix,i] of items.entries())i.mesh.material=saved[ix];
    }
  }
  light(t:number){
    if(!this.stage||this.last===t)return;
    const gains:Settings["gains"]={};
    for(const {id} of shaderCatalog)gains[id]=(this.gains[id]??0)*t;
    this.stage.apply({enabled:t>0,gains});
    this.last=t;
  }
  dispose(){
    this.stage?.dispose();this.stage=undefined;
    this.map.clear();this.last=-1;this.key="";
  }
}
