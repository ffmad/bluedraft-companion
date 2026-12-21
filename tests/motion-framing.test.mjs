import {test} from "node:test";
import assert from "node:assert/strict";
import {BoxGeometry,Mesh,Group,PerspectiveCamera,Vector3} from "three";
import {motionFraming} from "../packages/viewer/motionFraming.ts";

test("Play leaves room for travel between identical end poses and restores the sampled transforms",()=>{
  const camera=new PerspectiveCamera(45,.6,.01,50);
  camera.position.set(0,0,4);
  const pivotGroup=new Group(),mesh=new Mesh(new BoxGeometry(.4,.3,.2));
  pivotGroup.add(mesh);
  pivotGroup.position.x=.04;
  pivotGroup.updateMatrixWorld();
  const rest=mesh.matrixWorld.clone();
  const joint={id:"slide",kind:"slide",range:[0,2]};
  const binding={def:joint,pivotGroup,basePos:new Vector3(),baseQuat:pivotGroup.quaternion.clone(),axis:new Vector3(1,0,0)};
  const seq={duration_s:3,steps:[{joint:"slide",start_s:1,duration_s:.13,from:0,to:2},{joint:"slide",start_s:1.13,duration_s:.05,from:2,to:0}]};
  const values={slide:.04};
  const evaluate=()=>motionFraming(camera,{safeH:.9,safeV:.82,ndcCenterShiftUp:.04},seq,[{mesh}],[binding],[joint],values,1);
  const delta=evaluate();
  assert(delta.x>0 && delta.dolly>0);
  assert.deepEqual(values,{slide:.04});
  assert.deepEqual(mesh.matrixWorld,rest);
  camera.position.add(new Vector3(delta.x,delta.y,delta.dolly));
  assert.equal(evaluate(),undefined);
  camera.position.set(0,0,5);camera.aspect=1.5;camera.updateProjectionMatrix();
  assert.equal(evaluate(),undefined);
});
