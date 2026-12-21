import {test} from "node:test";
import assert from "node:assert/strict";
import {validateFinalModel} from "../server/finish-validation.mjs";

test("Installed validator must be available and return affirmative evidence even on cached builds", async()=>{
  const call=(run,validator="/app/bin/validator")=>validateFinalModel("/tmp/model.glb",new AbortController().signal,"hash",{validator,run});
  const missing=async()=>{throw Error("Could not start gltf_validator (ENOENT)")};
  await assert.rejects(call(missing),/could not confirm/);
  assert.equal((await call(missing,"")).status,"unavailable");
  for(const r of ["garbage","{}",'{"issues":{"numErrors":3,"numWarnings":0}}','{"issues":{"numErrors":0}}'])
    await assert.rejects(call(async()=>r),/validation report/);
  const proof=await call(async (exe,args)=>{
    assert.equal(exe,"/app/bin/validator");
    assert.deepEqual(args,["-o","-m","/tmp/model.glb"]);
    return JSON.stringify({issues:{numErrors:0,numWarnings:2}});
  });
  assert.deepEqual(proof,{status:"checked",errors:0,warnings:2,model:"hash"});
});
