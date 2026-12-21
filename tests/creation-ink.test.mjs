import {test} from "node:test";
import assert from "node:assert/strict";
import {inkPlane} from "../src/utils/photoInk.ts";

test("Photo study derives linework from the picture, ignores hidden colours, and bounds canvas memory",()=>{
  const pixels=new Uint8ClampedArray(18*18*4);
  for(let y=0;y<18;y++)for(let x=0;x<18;x++){
    const i=4*(y*18+x);
    pixels.fill(x<9?255:0,i,i+3);
  }
  const hidden=inkPlane(pixels.slice(),18,18);
  assert.ok(hidden&&hidden.every((v,i)=>i%4===3||v<75));
  for(let i=3;i<pixels.length;i+=4)pixels[i]=255;
  const ghost=inkPlane(pixels.slice(),18,18,true);
  const alpha=x=>ghost[4*(7*18+x)+3];
  assert.equal(alpha(1),0);
  assert.equal(alpha(17),0);
  assert.ok(Math.max(alpha(8),alpha(9))>200);
  const result=inkPlane(pixels,18,18);
  const at=x=>result[4*(7*18+x)+1];
  assert.ok(at(2)<80&&at(16)<40);
  assert.ok(Math.max(at(8),at(9))>200);
  assert.equal(inkPlane(pixels,48,48),undefined);
  assert.equal(inkPlane(new Uint8ClampedArray(4*3*641),641,3),undefined);
});
