import { test } from "node:test";
import assert from "node:assert/strict";
import { photoPrint, appearsCopied } from "../packages/design-brain/photo-print.mjs";
import { observeOutline, learnContour, unsupportedProfile } from "../packages/design-brain/outline.mjs";
import { rankReferences, compareConstruction } from "../packages/design-brain/visual.mjs";

function subject({ mark = 0, hole = true, right = 80, shift = 0 } = {}) {
  const rgb = Buffer.alloc(96 * 96 * 3);
  for (let y = 0; y < 96; y++)
    for (let x = 0; x < 96; x++) {
      const filled = x >= 12 + shift && x < right + shift && y >= 10 && y < 85;
      const pass = hole && x > right - 16 + shift && x < right - 4 + shift && y >= 30 && y <= 58;
      const i = (y * 96 + x) * 3;
      for (let c = 0; c < 3; c++) rgb[i + c] = pass ? mark : filled ? 160 + c * 20 : 0;
    }
  return rgb;
}
const observe = (opts) => observeOutline(subject(opts), 96, 96);

test("a stable dark region and the visible backdrop are different observations", () => {
  const pass = observe({});
  const decal = observe({ mark: 10 });
  const closed = observe({ hole: false });
  assert.equal(pass.openings.backdropFraction, 1);
  assert.equal(decal.openings.backdropFraction, 0);
  assert.equal(closed.openings.count, 0);
  const examples = [
    { geometry: pass, role: "for" },
    { geometry: closed, role: "against" },
  ];
  const learner = learnContour(examples, "opening");
  assert.ok(learner.compare({ geometry: observe({ right: 81 }) }, examples[0]) > 0.9);
  assert.equal(learnContour(examples.slice(0, 1), "opening"), null);
});

test("a near-copy can withhold a vote but cannot inherit the saved answer", () => {
  const original = subject();
  const changed = Buffer.from(original);
  for (let i = 0; i < changed.length; i += 3) changed[i] += 1;
  const stamp = (rgb) => photoPrint(rgb, 96, 96);
  const forPhoto = {
    space: "demo",
    print: stamp(original),
    id: "prior",
    role: "for",
    vector: [1, 0],
    origin: "one",
    source: { title: "One" },
  };
  const against = {
    ...forPhoto,
    print: stamp(subject({ hole: false })),
    vector: [0, 1],
    id: "opponent",
    role: "against",
  };
  const similar = { ...forPhoto, print: stamp(changed), vector: [0.8, 0.6] };
  assert.ok(appearsCopied(similar.print, forPhoto.print));
  assert.equal(appearsCopied(similar.print, against.print), false);
  assert.equal(appearsCopied(similar.print, stamp(subject({ shift: 3 }))), false);
  assert.equal(photoPrint(Buffer.alloc(96 * 96 * 3), 96, 96), null);
  const result = rankReferences([similar, forPhoto], [forPhoto]);
  assert.equal(result.distinctViews, 1);
  assert.deepEqual(result.matches, []);
  assert.equal(result.possibleCopies[0].title, "One");
  const learned = compareConstruction([similar], { examples: [forPhoto, against] });
  assert.equal(learned.status, "verify");
  assert.equal(learned.reason, "possible_copy");
  assert.equal(learned.reviewed, undefined);
  assert.equal(learned.margin, null);
});
test("demanding a labelled second view can break a tie, never negate an objection", () => {
  const sample = (view, role, id) => ({ view, role, id, digest: id });
  const rule = {
    checkView: "side",
    examples: [
      sample("side", "for", "sp"),
      sample("side", "against", "sn"),
      sample("front", "for", "fp"),
      sample("front", "against", "fn"),
    ],
  };
  const front = { view: "front", fp: 0.94, fn: 0.93 },
    side = { view: "side", sp: 0.91, sn: 0.31 };
  const compare = (q, r) => q[r.id] ?? null;
  const decide = (views, p = rule) => compareConstruction(views, p, { compare });
  assert.equal(decide([front]).reason, "need_angle");
  assert.equal(decide([front, { ...front }]).status, "verify");
  assert.equal(decide([front, side]).status, "suggestion");
  assert.equal(decide([front, side]).opposingView, 1);
  assert.equal(decide([front, { ...side, digest: "sn" }]).reason, "reviewed_against");
  assert.equal(decide([{ ...front, fp: 0.59 }, side]).reason, "views_disagree");
  assert.equal(
    decide([front, side], { ...rule, examples: rule.examples.filter((e) => e.id !== "sn") }).reason,
    "missing_pair",
  );
  // An unlabelled negative is not a licence to ignore a close objection.
  const objection = sample("unknown", "against", "possible");
  assert.equal(
    decide([front, { ...side, possible: 0.9 }], { ...rule, examples: [...rule.examples, objection] }).reason,
    "close_examples",
  );
});

test("open space between two supports survives a shaded backdrop and fails closed at the image edge", () => {
  function base(solid, offset = 0) {
    const rgb = Buffer.alloc(96 * 96 * 3);
    for (let y = 0; y < 96; y++)
      for (let x = 0; x < 96; x++) {
        const t = y / 120 + 0.65;
        const body =
          x >= 14 && x <= 82 && y >= 22 && y < 84 + offset && (y < 55 || x < 25 || x > 70 || solid);
        rgb.set(
          body ? [195, 205, 219] : [Math.round(82 * t), Math.round(139 * t), Math.round(64 * t)],
          3 * (y * 96 + x),
        );
      }
    return observeOutline(rgb, 192, 144);
  }
  assert.ok(base(false).support.clearance > 0.42);
  assert.equal(base(true).support.box, null);
  assert.ok(!base(false, 12).support);
});

test("a named context view cannot hide an objection or block a complete side check", () => {
  const pair = [
    { view: "side", role: "for", id: "p" },
    { view: "side", role: "against", id: "n" },
  ];
  const side = { view: "side", p: 0.9, n: 0.2 },
    extra = { view: "front", f: 0.97 };
  const compare = (q, r) => q[r.id] ?? null;
  const decide = (examples) =>
    compareConstruction([extra, side], { checkView: "side", examples }, { compare });
  assert.equal(decide(pair).status, "suggestion");
  assert.equal(decide(pair).comparisons[0].ignored, "no_angle_examples");
  const negative = [...pair, { view: "front", role: "against", id: "f" }];
  assert.equal(decide(negative).reason, "missing_pair");
  assert.equal(decide(negative).status, "verify");
  assert.equal(decide([...negative, { view: "front", role: "for", id: "n" }]).status, "verify");
  assert.equal(decide([...pair, { view: "unknown", role: "against", id: "f" }]).status, "verify");
});

test("Visible width readouts span real edges including asymmetric margins", () => {
  const r = observeOutline(subject({ right: 64, shift: 3 }), 96, 96);
  assert.equal(r.usable, true);
  assert.equal(r.spans.length, 10);
  for (const [i, [x0, x1, y]] of r.spans.entries()) {
    assert.ok(Math.abs(x0 * 96 - 15) < 0.01 && Math.abs(x1 * 96 - 67) < 0.01);
    assert.ok(Math.abs((x1 - x0) / r.box[2] - r.rows[i]) < 0.001);
    assert.ok(Math.abs((y - r.box[1]) / r.box[3] - (i + 0.5) / 10) < 0.06);
  }
});

test("for and against feature explanations reconstruct the actual log similarity ratio", () => {
  const shapes = [
    observe({ hole: false }),
    observe({ right: 45, hole: false }),
    observe({ right: 70, hole: false }),
  ];
  for (const mode of ["opening", "outline", "span"]) {
    const gs = structuredClone(shapes);
    if (mode === "opening") {
      gs[0] = observe({});
      gs[2] = observe({ right: 78 });
    }
    if (mode === "span") {
      const foot = (span, h) => ({
        span,
        clearance: h,
        area: span * h,
        contact: 1 - span,
        baseWidth: 1,
        box: span ? [0.2, 0.6, span, h] : null,
      });
      gs[0].support = foot(0.5, 0.22);
      gs[1].support = foot(0, 0);
      gs[2].support = foot(0.39, 0.12);
    }
    const [a, b, q] = gs.map((geometry, i) => ({ id: String(i), role: i ? "against" : "for", geometry }));
    const learner = learnContour([a, b], mode);
    assert.ok(learner, mode);
    const explanation = learner.explain(q, a, b);
    const sign = Math.log(learner.compare(q, a) / learner.compare(q, b));
    assert.ok(Math.abs(explanation.reduce((s, x) => s + x.effect, 0) - sign) < 1e-10, mode);
    assert.equal(learner.explain(q, a, null), null);
    if (mode === "opening") {
      assert.equal(explanation.length, 1);
      assert.equal(explanation[0].negative.box, null);
      assert.ok(explanation[0].effect > 0);
    }
    for (const f of explanation)
      for (const v of [f.input, f.positive, f.negative]) {
        assert.ok(Number.isFinite(v.value));
        assert.ok(v.aspect > 0);
        assert.ok(!v.box || v.box.every((z) => z >= 0 && z <= 1));
      }
  }
});
test("an unsupported section is independent of which example won and respects labelled views", () => {
  const shape = (width, role = "for", view = "side") => {
    const geometry = observe({});
    geometry.rows[4] = width;
    return { role, geometry, view };
  };
  const peers = [shape(0.86), shape(0.94, "against"), shape(0.62, "against", "front")];
  assert.deepEqual(unsupportedProfile(shape(0.62), peers), {
    band: 4,
    value: 0.62,
    lo: 0.86,
    hi: 0.94,
    gap: 0.24,
  });
  assert.equal(unsupportedProfile(shape(0.8), peers), null);
  assert.equal(unsupportedProfile(shape(0.62), [...peers, shape(0.68)]), null);
  assert.equal(unsupportedProfile(shape(0.62), [peers[0], peers[2]]), null);
});

test("missing gap positions are never learned as centre or top coordinates", () => {
  const shape = (x, role) => {
    const geometry = observe({ hole: x != null });
    if (x != null) geometry.openings.fromCenter = x;
    return { geometry, role };
  };
  const a = shape(0.88, "for"),
    b = shape(null, "against"),
    p = shape(0.11);
  const machine = learnContour([a, b], "opening");
  assert.ok(machine.compare(p, a) > 0.95);
  assert.equal(
    machine.contrast.some((t) => [2, 3].includes(t.dimension)),
    false,
  );
  const centre = shape(0.08, "against");
  const learned = learnContour([a, centre, b], "opening");
  assert.ok(learned.compare(p, centre) > learned.compare(p, a));
  assert.ok(learned.compare(p, centre) > learned.compare(p, b));
});
test("testing with a match against alone still needs both sides to see the same angle", () => {
  const q = { view: "back", digest: "q", space: "test", vector: Float32Array.of(1, 0) };
  const p = {
    checkView: "back",
    examples: [
      { ...q, id: "yes", role: "for", view: "front", digest: "s" },
      { ...q, id: "no", role: "against", digest: "n" },
    ],
  };
  const result = compareConstruction([q], p, { testing: true });
  assert.ok(!result || result.status === "verify");
});

test("stability review keeps competing outlines visible and fills a single false cutout", async () => {
  const { observeSelection, traceChoices, tracePixels, selectionGaps } = await import(
    "../packages/design-brain/outline.mjs"
  );
  const pixels = new Uint8Array(96 * 96);
  for (let y = 9; y < 87; y++)
    for (let x = 18; x < 78; x++) {
      const bridge = y < 36 && x > 25 && x < 68;
      const mark = x > 31 && x < 58 && y > 56 && y < 70;
      pixels[96 * y + x] = mark ? 0 : bridge ? (y < 12 ? 45 : 0) : 255;
    }
  const before = pixels.slice();
  // Local support stays in view at both levels, but one trace breaks the rim.
  const variants = traceChoices(pixels);
  assert.deepEqual(variants.map((v) => v.boxes.length).sort(), [1, 2]);
  const fuller = tracePixels(pixels, variants.find((v) => v.boxes.length === 2).cut);
  const parts = selectionGaps(fuller);
  assert.equal(parts.length, 2);
  const fixed = parts[1].fill();
  assert.equal(observeSelection(fixed, 500, 800).openings.count, 1);
  assert.equal(fixed[62 * 96 + 45], 255);
  assert.equal(fixed[20 * 96 + 45], 0);
  assert.deepEqual(pixels, before);
  assert.equal(selectionGaps(fuller).length, 2);
  assert.equal(traceChoices(fixed).length, 1);
  assert.deepEqual(traceChoices(new Uint8Array(5)), []);
  assert.throws(() => tracePixels(pixels, Infinity));
});
