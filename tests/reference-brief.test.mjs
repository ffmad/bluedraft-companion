import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

test("Clay review requires a real question and explicit camera. It cannot approve production", async () => {
  const { clayPlan } = await import("../server/clay-review.mjs");
  const clay = { question: "Do the edges meet?", model: "part.glb", reference: "refs/item.jpg", az: 42, el: 27 };
  assert.equal(clayPlan({ clay }).fill, 0.94);
  assert.throws(() => clayPlan({ clay: { ...clay, az: undefined } }));
  assert.throws(() => clayPlan({ clay: { ...clay, question: "" } }));
  const { validatePlan } = await import("../server/produce.mjs");
  assert.throws(() => validatePlan({ clay }));
});

test("Assigned references never borrow an unrelated angle or another subject's trace", async (t) => {
  const { buildTraceRegistrations, classifyRenders } = await import("../server/creation-v2.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-roles-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const save = (name, obj) => fs.writeFileSync(path.join(root, name), JSON.stringify(obj));
  const refs = ["ref_hero", "ref_2"].map((key) => ({ key, name: key + ".jpg", url: key }));
  const read = () => buildTraceRegistrations(root, fs.readdirSync(root), refs, [], "sample");
  save("reference-intent.json", {
    schema: "bluedraft.brief.v1",
    references: refs.map((r, i) => ({
      file: r.name,
      subject: i ? "chair" : "cup",
      view: "front",
    })),
  });
  const trace = { width: 200, height: 90, view: "front" };
  save("trace_front.json", trace);
  assert.equal(read().length, 0);
  save("trace_front.json", { ...trace, subject: "chair" });
  assert.equal(read()[0].refUrl, "ref_2");
  save("trace_front.json", { width: 200, height: 90, subject: "chair" });
  assert.equal(read().length, 0);
  assert.equal(classifyRenders([{ key: "clay-review" }])[0].kind, "debug");
});
