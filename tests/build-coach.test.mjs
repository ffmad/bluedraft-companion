import assert from "node:assert/strict";
import test from "node:test";
import {firstTurnGuidance,correctionAdvice} from "../server/build-coach.mjs";
import {calibration} from "../server/agent-survey.mjs";

test("Preflight is bounded and conditional on task scope",()=>{
  const prompt=firstTurnGuidance({pins:[{}]});
  assert.ok(prompt.length<1400);
  assert.match(prompt,/2048/);assert.match(prompt,/Preserve unaffected/);
  assert.doesNotMatch(firstTurnGuidance({scope:{motion:"fixed",detail:"blockout"}}),/travel|calibration/);
});

test("Targeted diagnostics stay bounded, use existing knowledge and do not repeat private source",()=>{
  const problem="ERR: line 2: blade(): total macro calls exceed limit (2048) /Users/private/path";
  const sources={"root.sculta":"# private info\nrange(2000)\n# never copy"};
  const hint=correctionAdvice({problem,sources,previous:[problem]});
  assert.match(hint,/Repeated failure/);
  assert.match(hint,/near line 2 for range/);
  assert.doesNotMatch(hint,/private|never copy/);
  assert.doesNotMatch(correctionAdvice({problem,sources:{...sources,"other.sculta":""}}),/near line/);
  assert.equal(correctionAdvice({problem:"Connection closed"}),"");
  assert.equal(correctionAdvice({problem,phase:"finish"}),"");
  const pbr=correctionAdvice({problem:"pbr_roughness_calibration (seal (DarkRubber))",phase:"finish",calibration});
  assert.ok(pbr.includes(JSON.stringify(calibration.dark_rubber)));
  assert.doesNotMatch(pbr,/Sculta|profile/);
});

test("Corrections distinguish sweep, folds, occlusion, optics and texture budget",()=>{
  for(const [problem,rule] of [
    ["mast collides near (4, 1, 5)",/Swept fit/],["self-intersecting surface on result",/Folded surface/],
    ["label: OCCLUDED (vis=0% behind=lid)",/Sight line/],["opaque_glass_optic",/Optical finish/],
    ["texel_density",/Texture allocation/],["oversized bevel",/Edge fit/]
  ])assert.match(correctionAdvice({problem}),rule);
});
