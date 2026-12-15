import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("offline preview ABI handles alpha, invalid sizes, bounds and buffer reuse", async () => {
  const wasm = await readFile(new URL("../src/capture/preview.wasm",import.meta.url));
  const { instance: { exports: api } } = await WebAssembly.instantiate(wasm);
  assert.equal(api.reserve_rgba(100000, 80), 0);
  for(const [w,h] of [[99,127],[118,81],[99,127]]){
    const src = api.reserve_rgba(w,h);
    assert.ok(src);
    const rgba = new Uint8Array(api.memory.buffer,src,w*h*4);
    rgba.fill(0);
    for(let y=9;y<h-9;y++) for(let x=12;x<w-12;x++) {
      rgba.set([28,62,100,255],4*(y*w+x));
    }
    const ptr=api.solve(w,h,NaN,NaN);
    assert.ok(ptr);
    const buf=api.memory.buffer;
    const [nv,ni,width,height]=new Uint32Array(buf,ptr,4);
    assert.ok(nv>100 && ni>100 && ni%3===0);
    assert.ok(new Float32Array(buf,ptr+16,nv*8).every(Number.isFinite));
    assert.ok(new Uint32Array(buf,ptr+16+nv*32,ni).every(index=>index<nv));
    assert.ok(width>0 && height>0 && ptr+16+nv*32+ni*4+width*height*3<=buf.byteLength);
  }
});
