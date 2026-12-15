import test from "node:test";
import assert from "node:assert/strict";
import { rankConstructions, rankReferences, asUnit, similarity } from "../packages/design-brain/visual.mjs";

function photo(x, extra = {}) {
  return { vector: Float32Array.of(x, Math.sqrt(1 - x * x)), space: "test", ...extra };
}
const view = photo(1, { digest: "input" });
function pattern(id, yes, no) {
  return {
    id,
    examples: [
      photo(yes, { id: "a", role: "for" }),
      ...(no === null ? [] : [photo(no, { id: "b", role: "against" })]),
    ],
  };
}

test("A strong ambiguous hypothesis stays first across unrelated negatives and weaker easy matches", () => {
  for (const n of [0, 12, 100]) {
    const others = Array.from({ length: n }, (_, i) =>
      pattern("unrelated" + i, 0.2, 0.92 + (i % 12) * 0.003),
    );
    const [first] = rankConstructions(
      [view],
      [...others, pattern("weak", 0.45, 0), pattern("primary", 0.91, 0.9)],
    );
    assert.deepEqual(
      [first.id, first.status, first.margin, first.opposingExample],
      ["primary", "verify", 0.01, "b"],
    );
    const [clear] = rankConstructions([view], [...others, pattern("clear", 0.94, 0.15)]);
    assert.deepEqual([clear.status, clear.margin], ["suggestion", 0.79]);
  }
});
test("No counterexample, an invalid comparison or a duplicate never implies a clear route", () => {
  for (const change of [
    (p) => p.examples.pop(),
    (p) => p.examples[1].vector.fill(NaN),
    (p) => (p.examples[1].space = "other"),
    (p) => (p.examples[1].digest = "input"),
    (p) => (p.incomplete = true),
    (p) => (p.examples[1].view = "inside"),
  ]) {
    const p = pattern("p", 0.91, 0.2);
    change(p);
    const [r] = rankConstructions([{ ...view, view: "outside" }], [p]);
    assert.deepEqual([r.status, r.margin, r.opponent], ["verify", null, null]);
  }
  assert.equal(asUnit(Buffer.from(Float32Array.of(0, 0).buffer), 2), null);
  assert.equal(asUnit(Buffer.from(Float32Array.of(NaN, 1).buffer), 2), null);
  assert.equal(similarity([1, 2], [1]), null);
  assert.deepEqual(rankConstructions([view], [pattern("tiny", 0.2, 0.13)]), []);
});
test("A second view can oppose an initial suggestion. Repetition does not create evidence.", () => {
  const p = pattern("p", 0.96, 0);
  assert.equal(rankConstructions([view], [p])[0].status, "suggestion");
  const second = photo(0);
  const [r] = rankConstructions([view, view, second], [p]);
  assert.deepEqual(
    [r.status, r.reason, r.opposingView, r.comparisons.length],
    ["verify", "views_disagree", 2, 2],
  );
  assert.equal(rankConstructions([photo(0.1)], [p])[0].status, "counterexample");
});
test("Photo retrieval separates identical files, origin families and contradictory views", () => {
  const refs = [
    photo(0.95, { origin: "one", source: { id: "a" } }),
    photo(0.92, { origin: "one", source: { id: "a2" } }),
    photo(0.1, { origin: "two", source: { id: "b" } }),
    photo(1, { origin: "three", source: { id: "c" }, pixelKey: "same" }),
    photo(0.99, { origin: "four", source: { id: "d" }, space: "different" }),
    photo(0.98, { origin: "five", source: { id: "e" }, digest: "input" }),
  ];
  const q = { ...view, pixelKey: "same" };
  const a = rankReferences([q, q], refs);
  assert.deepEqual(
    a.copies.map((c) => c.id),
    ["c", "e"],
  );
  assert.equal(a.distinctViews, 1);
  assert.deepEqual(
    a.matches.map((m) => m.id),
    ["a"],
  );
  assert.equal(rankReferences([q, photo(0)], refs).status, "views_disagree");
  assert.equal(rankReferences([q], refs.slice(1, 2), { minScore: 0.98 }).status, "no_match");
});

test("A decision on a repeat blocks rediscovery against weaker counterexamples", () => {
  const p = pattern("p", 0.96, 0.12);
  assert.equal(rankConstructions([view], [p])[0].status, "suggestion");
  p.examples.push({ ...view, role: "against", id: "correction", pixelKey: "raw" });
  for (const q of [[view], [photo(0.99), { ...view, digest: "repacked", pixelKey: "raw" }]]) {
    const [r] = rankConstructions(q, [p]);
    assert.deepEqual(
      [r.status, r.reason, r.margin, r.reviewed[0].id],
      ["verify", "reviewed_against", null, "correction"],
    );
  }
  const [same] = rankConstructions([view], [{ ...p, examples: [{ ...view, role: "for", id: "first" }] }]);
  assert.deepEqual([same.reason, same.positive, same.margin], ["reviewed_for", null, null]);
});

test("Copied photos never compete as independent evidence or create a tie", () => {
  const refs = [
    photo(0.91, { origin: "abc", source: { id: 1 }, pixelKey: "jpeg" }),
    photo(0.91, { origin: "def", source: { id: 2 }, pixelKey: "jpeg" }),
    photo(0.55, { origin: "ghi", source: { id: 3 }, pixelKey: "other" }),
  ];
  const found = rankReferences([view], refs);
  assert.equal(found.status, "similar");
  assert.equal(found.duplicateMatches, 1);
  assert.deepEqual(
    found.matches.map((x) => x.id),
    [1, 3],
  );
  assert.equal(rankReferences([{ ...view, pixelKey: "jpeg" }], refs).copies.length, 1);
});

test("a weak look-alike remains visible without the strong-match label", () => {
  const refs = [photo(0.77, { origin: "reference", source: { id: 1 } })];
  const result = rankReferences([view], refs);
  assert.equal(result.status, "weak_match");
  assert.equal(result.matches.length, 1);
});

import { detailShortlist } from "../packages/design-brain/visual.mjs";
import { packRegions, unpackRegions } from "../packages/design-brain/detail-vectors.mjs";

test("A derived detail and a sibling crop cannot ratify a lesson or retrieve their parent", () => {
  const q = photo(1, { digest: "crop", parent: { pixelKey: "master" } });
  const source = (id, more) => photo(0.97, { source: { id }, origin: id, ...more });
  const parent = source("original", { pixelKey: "master" });
  const other = source("another", { parent: { pixelKey: "master" } });
  const independent = source("unrelated", {});
  assert.deepEqual(detailShortlist(q, [other, parent, independent]), [independent]);
  const ranked = rankReferences([q, parent], [parent, other, independent]);
  assert.deepEqual(
    ranked.matches.map((m) => m.id),
    ["unrelated"],
  );
  assert.equal(ranked.possibleCopies.length, 2);
  assert.equal(ranked.distinctViews, 1);
  const p = pattern("g", 0.97, 0.1);
  p.examples.push({ ...parent, id: "third", role: "for" });
  assert.equal(rankConstructions([q], [p])[0].status, "verify");
});

test("Local search is bounded, rejects spurious maxima, and reports the actual region", () => {
  const q = { ...view, view: "detail" };
  const gallery = Array.from({ length: 20 }, (_, n) =>
    photo(0.59 - n * 0.01, { origin: String(n), source: { id: n } }),
  );
  const many = [...gallery, ...gallery.map((r) => ({ ...r, vector: photo(0.1).vector }))];
  const pool = detailShortlist(q, many);
  assert.equal(pool.length, 16);
  assert.equal(new Set(pool.map((r) => r.origin)).size, 12);
  const box = [0.1, 0.2, 0.3, 0.25];
  const run = (leader, rest, refs = gallery) => {
    const details = new Map(
      refs.map((r, i) => [r, [{ box, vector: photo(i === 3 ? leader : rest).vector }]]),
    );
    return rankReferences([q], refs, { minScore: 0.62, details });
  };
  assert.equal(run(0.64, 0.61).status, "no_match");
  assert.equal(run(0.69, 0.1, gallery.slice(0, 4)).status, "no_match");
  const hit = run(0.83, 0.42);
  assert.equal(hit.status, "possible_detail");
  assert.deepEqual(
    hit.matches.map((m) => m.id),
    [3],
  );
  assert.deepEqual(hit.matches[0].region, { box, whole: 0.56 });
});

test("Area cache preserves unit length and rejects invalid positions and corrupt data", () => {
  const box = [0, 0.12, 0.645, 0.88],
    vector = photo(0.58).vector;
  const packed = packRegions([{ box, vector }], 2);
  const [r] = unpackRegions(packed, 2);
  assert.ok(r.box.every((v, i) => Math.abs(v - box[i]) < 0.00001));
  assert.ok(similarity(vector, r.vector) > 0.9999);
  assert.equal(unpackRegions(packed.slice(1), 2), null);
  assert.equal(unpackRegions(Buffer.alloc(packed.length), 2), null);
  assert.throws(() => packRegions([{ box: [0.9, 0.2, 0.2, 0.6], vector }], 2));
  assert.throws(() => packRegions(Array(6).fill({ box, vector }), 2));
});

test("An exact or inherited copy disqualifies all versions of its origin regardless of order or deduplication", () => {
  const q = { ...view, pixelKey: "source" };
  const catalog = ["f", "g", "h"].flatMap((origin, i) => [
    photo(0.99, { origin, source: { id: origin + "-2" }, digest: "new" + i }),
    photo(1, {
      origin,
      source: { id: origin },
      ...(i === 2 ? { parent: { pixelKey: "source" } } : { pixelKey: "source" }),
    }),
  ]);
  catalog.push(photo(0.81, { origin: "allowed", source: { id: "independent" } }));
  for (const ordered of [catalog, catalog.toReversed()]) {
    const result = rankReferences([q], ordered);
    assert.deepEqual(
      result.matches.map((m) => m.id),
      ["independent"],
    );
    assert.deepEqual(
      detailShortlist(q, ordered).map((m) => m.source.id),
      ["independent"],
    );
    assert.equal(result.excludedLineages, 3);
    assert.equal(result.copies.length, 1);
    assert.equal(result.possibleCopies.length, 1);
  }
});
