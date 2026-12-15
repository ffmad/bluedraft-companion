import test from "node:test";
import assert from "node:assert/strict";
import { sourceGroups, auditLesson } from "../packages/design-brain/pattern-check.mjs";
import { observeSelection, learnContour } from "../packages/design-brain/outline.mjs";

function ex(n, role, group, origin) {
  return {
    id: "v" + n,
    pixelKey: "p" + n,
    digest: "d" + n,
    role,
    view: "side",
    geometry: { study: { group, origin } },
  };
}

test("source exclusions form connected groups across labels, derivatives and library revisions", () => {
  const examples = [
    ex(1, "for", "Front", "a"),
    ex(2, "for", "B", "a"),
    ex(3, "for", " b ", "c"),
    ex(4, "against"),
    ex(5, "against"),
    ex(6, "for"),
    ex(7, "for"),
  ];
  examples[5].parent = { pixelKey: "p3" };
  assert.deepEqual(sourceGroups(examples), [[0, 1, 2, 5], [3], [4], [6]]);
  let seen = 0;
  const report = auditLesson({ examples, id: "L", checkView: "side", mode: "appearance" }, (row, q) => {
    assert.equal("role" in q, false);
    if (q.id === "v6")
      assert.deepEqual(
        row.examples.map((v) => v.id),
        ["v4", "v5", "v7"],
      );
    seen++;
    return { predicted: q.id === "v4" || q.id === "v5" ? "against" : "for" };
  });
  assert.equal(seen, examples.length);
  assert.equal(report.unassigned, 4);
  assert.equal(report.results[0].consistent, 4);
  assert.equal(report.results[1].unresolved, 4);
  assert.equal(JSON.stringify(report).includes("Front"), false);
});

test("missing positive or objection on a held-out angle cannot be rescued by another angle", () => {
  const examples = [ex(1, "for", "A"), ex(2, "for", "B"), ex(3, "against", "C"), ex(4, "against", "D")];
  examples[2].view = "back";
  const res = auditLesson({ examples, mode: "appearance", checkView: "side" }, (row, q) => {
    assert.ok(["v1", "v2"].includes(q.id));
    return { predicted: "for" };
  });
  assert.equal(res.results[0].consistent, 2);
  assert.deepEqual(
    res.results[0].views.slice(2).map((v) => v.reason),
    ["need_angle", "needs_independent_pair"],
  );
});

test("a presence-only rule must be unanimous and must use verified or visible background", () => {
  function shape(role, x, size) {
    const pixels = new Uint8Array(96 * 96);
    for (let y = 8; y < 88; y++) pixels.fill(255, y * 96 + 8, y * 96 + 88);
    for (let y = 16; y < 16 + size; y++) pixels.fill(0, y * 96 + x, y * 96 + x + size);
    const geometry = observeSelection(pixels, 96, 96);
    geometry.openings.confirmed = true;
    return { role, geometry };
  }
  const items = [shape("for", 15, 8), shape("for", 35, 49), shape("against", 20, 0)];
  const metric = learnContour(items, "cutout");
  assert.equal(metric.compare(items[0], items[1]), 1);
  assert.ok(metric.compare(items[0], items[2]) < 0.01);
  assert.equal(metric.explain(...items)[0].kind, "visible_gap");
  assert.equal(learnContour(items.concat(shape("against", 17, 18)), "cutout"), null);
  delete items[0].geometry.openings.confirmed;
  assert.equal(learnContour(items, "cutout"), null);
  items[0].geometry.source = "automatic";
  items[0].geometry.openings.backdropFraction = 0.15;
  assert.equal(learnContour(items, "cutout"), null);
});

import { compareConstruction } from "../packages/design-brain/visual.mjs";
test("explaining a weak result can never make a low score conclusive", () => {
  const pattern = { checkView: "unknown", examples: [ex(1, "for"), ex(2, "against")] };
  const held = [ex(3)];
  const opts = { testing: true, compare: (q, p) => (p.role === "for" ? 0.32 : 0.02) };
  assert.equal(compareConstruction(held, pattern, opts), null);
  const shown = compareConstruction(held, pattern, { ...opts, describeWeak: true });
  assert.equal(shown.status, "verify");
  assert.equal(shown.reason, "no_signal");
  assert.equal(shown.supportingExample, "v1");
  assert.equal(shown.opposingExample, "v2");
  assert.equal(compareConstruction(held, pattern, { ...opts, testing: false, describeWeak: true }), null);
});
