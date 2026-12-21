import test from "node:test";
import assert from "node:assert/strict";
import {worldLight,screenLight,dialLight,keyPosition,degrees} from "../packages/viewer/creationLights.ts";

test("Lighting dial is relative to the current eye and preserves an authored world key when orbiting",()=>{
  for(let yaw=-140;yaw<=140;yaw+=20)for(const az of [-157,-50,0,23,110])for(const elevation of [4,45,80]){
    const world=worldLight({az:az+yaw,elevation});
    assert.ok(Math.abs(Math.hypot(...world)-1)<1e-9);
    const screen=screenLight(...world,yaw/degrees);
    assert.equal(screen.az+0,az);assert.equal(screen.elevation,elevation);
    const p=keyPosition(screen),picked=dialLight(p.x,p.y,0);
    assert.equal(picked.az+0,az);assert.equal(picked.elevation,elevation);
  }
  assert.deepEqual(dialLight(0,0,50),{az:50,elevation:90});
  assert.equal(dialLight(10,6,0).elevation,4);
});
