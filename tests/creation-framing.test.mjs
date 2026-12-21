import assert from "node:assert/strict";
import { test } from "node:test";
import { Box3, Vector3 } from "three";
import { creationMove, insertFrame, lensDistance, surveyArc } from "../packages/viewer/creationFraming.ts";

test("camera arcs return to the shared frame when the available chapter changes", () => {
  for (const ch of [2,3,4,5,6]) {
    for (const t of [1,1.02,...(ch>2 ? [0,-.2] : [])]) {
      const p=creationMove(ch,t);
      assert.equal(p.detail+p.motion+p.draft+Math.abs(p.yaw)+Math.abs(p.elevation),0);
    }
    assert.deepEqual(creationMove(ch,.35),creationMove(ch,.35));
  }
  assert.ok(creationMove(2,0).draft===1);
  assert.equal(creationMove(3,.5,true).yaw,0);
  assert.ok(creationMove(4,.6).detail===1);
  assert.ok(creationMove(6,.45).motion===1);
});

test("inserts leave the detail visible throughout the dolly and stay inside the full shot at either end", () => {
  for(const aspect of [390/844,16/9,1,844/390])for(const action of [true,false]){
    for(let i=0;i<16;i++){
      const axis=new Vector3(Math.sin(i),.4,Math.cos(i)).normalize();
      const right=new Vector3().crossVectors(new Vector3(0,1,0),axis).normalize();
      const up=new Vector3().crossVectors(axis,right);
      const center=new Vector3(1,-.1,4),aperture=.27;
      const full=new Box3().setFromCenterAndSize(center,new Vector3(4,2,3));
      const part=new Box3().setFromCenterAndSize(new Vector3(2.86,.81,5.25),new Vector3(.26,.16,.2));
      const wide=lensDistance(center,axis,right,up,aperture,aspect,.91,.88)(full);
      let last=wide;
      for(let j=0;j<=50;j++){
        const aim=center.clone();
        const dist=insertFrame(axis,aim,wide,part,aperture,aspect,j/50,action);
        assert.ok(dist>0&&dist<=last);
        if(!j){assert.ok(aim.equals(center));assert.equal(dist,wide)}
        if(j===50)assert.ok(aim.distanceTo(part.getCenter(new Vector3()))<1e-9);
        assert.ok(dist>=lensDistance(aim,axis,right,up,aperture,aspect,.96,.96)(part)-1e-9);
        last=dist;
      }
    }
  }
});

test("live camera returns to the inspection angle in one continuous pass",()=>{
  for(const t of [-1,0,24,25,60,NaN,Infinity])assert.deepEqual(surveyArc(t),{yaw:0,rise:0});
  let prev=surveyArc(0);
  for(let i=1;i<=720;i++){
    const p=surveyArc(i/30);
    assert.ok(Math.hypot(p.yaw-prev.yaw,p.rise-prev.rise)<.009);
    prev=p;
  }
  assert.ok(surveyArc(8).yaw>.6&&surveyArc(18).yaw<-.4);
});
