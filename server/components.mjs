import { compareOutlines, checkedGrid } from "./component-consensus.mjs";
import { estimate } from "./structure-field.mjs";
import { focusOutline } from "./component-focus.mjs";
import { cropPrint } from "@bluedraft/brain/component-crop.mjs";
import { contourOf, intersection } from "./component-contour.mjs";
import { cell } from "@bluedraft/brain/component-fit.mjs";
// Trusted local owner workflow. Ordinary uploads and remote briefs have no
// authority to train a component book or access its private role vocabulary.
import path from "node:path";
import fs from "node:fs/promises";
import { photoPrint } from "@bluedraft/brain/photo-print.mjs";
import { runCapture } from "./reconstruct.mjs";
import { sharp, structureSession } from "./structure.mjs";
import { openDescriptorAdapter, digest } from "./component-depth.mjs";

// A profile fitted on a flat surround should not overrule a well
// isolated subject when the entire border carries strong texture.
function clutter(rgb) {
  let textured = 0,
    n = 0;
  for (let i = 0; i < 96 * 96; i++) {
    const x = i % 96,
      y = (i / 96) | 0;
    if (x === 95 || y === 95 || (x > 2 && x < 92 && y > 2 && y < 92)) continue;
    const j = i * 3;
    let diff = 0;
    for (let c = j; c < j + 3; c++) diff += Math.abs(rgb[c] - rgb[c + 3]) + Math.abs(rgb[c] - rgb[c + 288]);
    if (diff > 60) textured++;
    n++;
  }
  return textured / n;
}
async function photo(file) {
  const bytes = await fs.readFile(file);
  const img = sharp(bytes, { failOn: "warning", limitInputPixels: 24e6 });
  const { width, height, orientation, hasAlpha, pages } = await img.metadata();
  if (!width || !height || hasAlpha || orientation > 1 || pages > 1 || Math.max(width, height) > 4096) return;
  const small = await img.clone().resize(96, 96, { fit: "fill" }).toColourspace("srgb").raw().toBuffer();
  const print = photoPrint(small, width, height);
  if (!print) return;
  return { img, width, height, source: digest(bytes), print, pixelKey: digest(small), small };
}
function validatePoint(p, point) {
  if (
    !p ||
    !Array.isArray(point) ||
    point.length !== 2 ||
    !point.every((v, i) => Number.isSafeInteger(v) && v >= 0 && v < (i === 0 ? p.width : p.height))
  )
    throw Error("Choose a pixel within the original image");
}
function view(p, grid) {
  if (!p || p.source !== grid.digest) throw Error("Photo differs from component evidence");
  return {
    ...grid,
    pixelKey: p.pixelKey,
    print: p.print,
    crop: cropPrint(p.small),
    raster: { width: p.width, height: p.height },
  };
}
// Local labels are bound to the exact unrotated photograph and encoder.
// Unreviewed cells remain 255. Predicted labels are never copied as truth.
export function readLabels(record, p, field, solver) {
  const expected = field.width * field.height;
  if (
    !record ||
    record.format !== "bluedraft.part-labels.v1" ||
    record.source !== p.source ||
    record.solver !== solver ||
    record.width !== field.width ||
    record.height !== field.height ||
    !Array.isArray(record.labels) ||
    record.labels.length !== expected ||
    !record.labels.every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 255)
  )
    throw Error("Labels belong to another input or feature grid");
  return { labels: Buffer.from(record.labels), roles: record.roles };
}

async function labels(mask, p, grid) {
  const f = sharp(await fs.readFile(mask), { failOn: "warning", limitInputPixels: 24e6 });
  const m = await f.metadata();
  if (
    m.format !== "png" ||
    m.width !== p.width ||
    m.height !== p.height ||
    m.channels !== 1 ||
    m.depth !== "uchar" ||
    m.pages > 1 ||
    m.orientation > 1
  )
    throw Error("Use an aligned 8-bit single-channel PNG");
  const pixels = await f.greyscale().raw().toBuffer();
  if (pixels.length !== p.width * p.height) throw Error("Malformed label image");
  const compact = Buffer.alloc(grid.width * grid.height);
  for (let y = 0; y < grid.height; y++) {
    const v = Math.floor(((y + 0.5) * p.height) / grid.height);
    for (let x = 0; x < grid.width; x++) {
      const u = Math.floor(((x + 0.5) * p.width) / grid.width);
      compact[y * grid.width + x] = pixels[v * p.width + u];
    }
  }
  return compact;
}

import { splitSurface, regions } from "./component-groups.mjs";
import { boundary } from "./component-boundary.mjs";

function cpuEncoder(cpuFeatures) {
  return {
    solver: digest("opponent-barrier-gradient-1"),
    cpu: true,
    async infer(_file, _depth, p) {
      const rgb = await p.img.clone().toColourspace("srgb").raw().toBuffer();
      return { ...cpuFeatures(rgb, p.width, p.height), digest: p.source };
    },
    close() {},
  };
}
export function allowsProfile(prior) {
  return (
    !prior.cut &&
    !prior.gap &&
    ["retain", "sections"].includes(prior.operation) &&
    prior.reason !== "review_veto" &&
    !prior.withheld?.length
  );
}
export async function componentSession(brain, project, { encoder = "metal" } = {}) {
  if (!["cpu", "metal"].includes(encoder)) throw Error("Expected --encoder metal or cpu");
  const memory = brain.components;
  const adapter =
    encoder === "cpu"
      ? cpuEncoder((await import("./component-cpu.mjs")).cpuFeatures)
      : await openDescriptorAdapter();
  let ordinary, spatial;
  const scope = adapter ? { ...project, solver: adapter.solver } : null;
  const status = () =>
    scope
      ? { ...memory.summary(scope), profiles: memory.shapeStatus(scope) }
      : { available: false, reason: "encoder_unavailable" };
  async function evidence(primary) {
    if (!adapter) throw Error("A patch-capable local encoder is required");
    const p = await photo(primary);
    if (!p) throw Error("Provide an upright RGB photograph");
    const field = await adapter.infer(primary, undefined, p);
    return { p, field, evidence: view(p, field) };
  }
  async function learn({ primary, mask, roles, lineage, record, expectedRevision, preview = false, test }) {
    const { p, field, evidence: v } = await evidence(primary);
    if (record?.point !== undefined) validatePoint(p, record.point);
    const target = record
      ? readLabels(record, p, field, scope.solver)
      : { roles, labels: await labels(mask, p, field) };
    if (record?.namespace !== undefined && record.namespace !== memory.markScope(scope))
      throw Error("Stale component labels or wrong project");
    if (record && (!record.book || record.book !== memory.summary(scope).revision))
      throw Error("Stale component labels or wrong project. Open a new annotation.");
    if (record && expectedRevision !== record.revision)
      throw Error("Select the revision shown by the annotation tool");
    let holdout;
    if (test) {
      if (!preview || !record || test.record?.point || test.record?.namespace !== memory.markScope(scope))
        throw Error("Wrong project or assisted test");
      const sample = await evidence(test.primary);
      const truth = readLabels(test.record, sample.p, sample.field, scope.solver);
      holdout = {
        inspect: true,
        ...truth,
        view: sample.evidence,
        lineage: test.lineage,
        namespace: test.record.namespace,
      };
    }
    return memory.learn(scope, {
      test: holdout,
      restoreExact: record?.customSource === true && lineage === "photo-" + p.source,
      view: v,
      lineage,
      ...target,
      rememberMarks: Boolean(record),
      expectedRevision,
      expectedBook: record?.book,
      point: record?.point,
      preview,
    });
  }
  // Paired teaching is an explicit local action. A source used as a
  // reference in either position is excluded from first-attempt scoring.
  async function pair({ primary, side, lineage }) {
    if (adapter?.cpu) throw Error("Paired profiles require the spatial encoder");
    const p = await photo(primary),
      q = await photo(side);
    if (!p || !q) return { stored: false, reason: "protected_input" };
    const [outline, lateral] = await Promise.all([contourOf(p), contourOf(q)]);
    if (!outline || !lateral) return { stored: false, reason: "unstable_contour" };
    if (!adapter) throw Error("Paired profiles require the spatial encoder");
    const front = view(p, await adapter.infer(primary, undefined, p));
    const other = view(q, await adapter.infer(side, undefined, q));
    // The two reduced planes are transient, for rejecting a crop that
    // looks like an alternate view. They are not stored with the lesson.
    front.alignment = p.small;
    other.alignment = q.small;
    return memory.pair(scope, { lineage, front, side: other, outline, lateral });
  }
  async function annotate(dir, primary, { point, lineage } = {}) {
    const { editor } = await import("./component-editor.mjs");
    const { p, field, evidence: v } = await evidence(primary);
    if (point !== undefined) validatePoint(p, point);
    const book = memory.summary(scope);
    const prior = memory.plan(scope, v, lineage, { advisory: true, point });
    if (memory.summary(scope).revision !== book.revision) throw Error("Reopen after the last update");
    const data = await annotation(p, field, prior, point, book, lineage);
    await fs.mkdir(dir, { mode: 0o700 });
    const file = path.join(dir, "index.html");
    await fs.writeFile(file, editor(data), { flag: "wx", mode: 0o600 });
    return { file, revision: data.template.revision };
  }
  async function annotation(p, field, prior, point, book, lineage) {
    const ref = await p.img
      .clone()
      .resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer();
    const template = {
      book: book.revision,
      namespace: memory.markScope(scope),
      point,
      format: "bluedraft.part-labels.v1",
      source: p.source,
      solver: scope.solver,
      width: field.width,
      height: field.height,
    };
    const old = [];
    if (prior.available) {
      template.revision = prior.revision;
      for (let i = 0; i < field.width * field.height; i++) old.push(cell(prior, i));
    }
    const restored =
      !prior.available && prior.reason === "self_evidence"
        ? memory.marks(scope, {
            lineage: lineage ?? "photo-" + p.source,
            exact: lineage === undefined,
            source: p.source,
            width: field.width,
            height: field.height,
            book: book.revision,
          })
        : undefined;
    if (restored?.customSource) template.customSource = true;
    return {
      template,
      restored: restored?.labels,
      examples: book.examples,
      size: { width: p.width, height: p.height },
      photo: ref.toString("base64"),
      old,
      advisory: prior.advisory,
      names: [
        ...new Set([
          ...(restored?.roles || prior.roles || ["background"]),
          ...Object.keys(book.roles).slice(0, 12),
        ]),
      ],
      known: Object.keys(book.roles),
    };
  }
  async function capture(
    dir,
    primary,
    { lineage, profiles = false, point, inspect = false, isolate = false, guarded = false } = {},
  ) {
    if (point !== undefined) {
      const p = await photo(primary);
      validatePoint(p, point);
    }
    if (guarded && (isolate || profiles || !adapter || adapter.cpu || process.env.BLUEDRAFT_SHAPE_HELPER))
      throw Error("Use the local spatial encoder with the comparison option alone");
    if (isolate && (profiles || adapter?.cpu || !adapter || process.env.BLUEDRAFT_SHAPE_HELPER))
      throw Error("Isolation requires the local patch encoder without paired profiles or a shape helper");
    if (profiles && (!adapter || adapter.cpu))
      throw Error("Paired profiles require a compatible spatial encoder");
    const useProfile = profiles && status().profiles.pairs >= 12;
    if (
      !adapter ||
      (!isolate && !guarded && !inspect && !useProfile && status().examples < 2) ||
      process.env.BLUEDRAFT_SHAPE_HELPER
    ) {
      ordinary ??= await structureSession(brain, project);
      const r = await ordinary.capture(dir, primary, { requireProvenance: true });
      r.components = {
        applied: false,
        reason: process.env.BLUEDRAFT_SHAPE_HELPER
          ? "shape_helper_override"
          : adapter
            ? "insufficient_sources"
            : "encoder_unavailable",
      };
      return r;
    }
    // A separate Parts helper must not retrieve or register evidence
    // under the ordinary depth solver's identifier.
    spatial ??= await structureSession(brain, project, { depthHelper: adapter.helper });
    const hook = spatial.hook({
      requireProvenance: true,
      ...(isolate ? { learned: false, feedback: false } : {}),
    });
    await fs.mkdir(dir, { mode: 0o700 });
    let output, study, book;

    try {
      const structure = async (file) => {
        const [p, fallback] = await Promise.all([photo(file), hook(file)]);
        const initial = (book = status());
        const expected = initial.revision;
        return async (result, field) => {
          if (adapter.cpu && p) field = await adapter.infer(file, undefined, p);
          const input = p && field && view(p, field);
          const prediction = input && !isolate && memory.plan(scope, input, lineage, { point });
          // The first observation should already be teachable. A saved mark
          // is owner evidence. An optional one-example preview is not.
          if (inspect && input) {
            const tentative = isolate
              ? { available: false }
              : initial.examples === 1
                ? memory.plan(scope, input, lineage, { point, advisory: true })
                : prediction;
            study = await annotation(p, input, tentative, point, initial, lineage);
          }
          if (prediction?.available && prediction.revision !== expected)
            throw Error("Component history changed during capture");
          const keep = (reason) => {
            output = { applied: false, reason };
            if (reason === "select_subject") {
              output.next = point
                ? "Try a tighter view of one subject."
                : "Select an interior point with --point x,y on the original image.";
            }
            return fallback(result);
          };
          let depth;
          const depthFile = () => (depth ??= fs.readFile(path.join(dir, "object.dpt")));
          const control = guarded && input ? focusOutline(input, point) : undefined;
          const compared = guarded && input ? compareOutlines(prediction, control, input, point) : undefined;
          const check = compared
            ? {
                method: compared.mode,
                agreement: compared.agreement,
                reason: compared.reason,
              }
            : undefined;
          if ((isolate || compared?.mode === "photo") && input) {
            const grid = control || focusOutline(input, point);
            if (!grid) return keep("uncertain_extent");
            const { mask, ratio } = boundary(grid, p, await depthFile(), point);
            if (ratio < 0.015 || ratio > 0.95 || (point && !mask[point[0] + p.width * point[1]]))
              return keep("uncertain_extent");
            const preferred = await fallback(result);
            if (preferred.receipt.cut) return keep("existing_cut");
            output = {
              applied: true,
              photo: p.source,
              revision: expected,
              pointApplied: !!point,
              reason: isolate ? "current_view" : compared.reason,
              comparison: check,
              outline: "isolated",
              provenance: "inferred",
              ratio,
            };
            const raw = { width: p.width, height: p.height, channels: 1 };
            const cutout = await p.img
              .clone()
              .toColourspace("srgb")
              .joinChannel(Buffer.from(mask), { raw })
              .png({ compressionLevel: 1 })
              .toBuffer();
            return {
              scale: 1,
              cutout,
              receipt: {
                schema: 1,
                operation: "retain",
                scale: 1,
                cut: true,
                provenance: "inferred",
                singleImage: true,
              },
            };
          }
          const useParts = prediction?.available;
          // The two predictors abstain independently. The presence of unrelated
          // labels cannot erase an otherwise usable owner-requested profile.
          if (
            !useParts &&
            (!input || !useProfile || !["insufficient_sources", "unfamiliar"].includes(prediction?.reason))
          )
            return keep(prediction?.reason || "protected_input");
          const appliedGrid = useParts && guarded ? checkedGrid(prediction, compared) : prediction;
          const { mask, patches, ratio } = useParts
            ? boundary(appliedGrid, p, adapter.cpu ? undefined : await depthFile(), point)
            : {};
          if (point && mask && !ratio) return keep("select_subject");
          const unreliable = ratio < 0.015 || ratio > 0.95;
          if (unreliable && !useProfile) return keep("uncertain_extent");
          const preferred = await fallback(result);
          const border = clutter(p.small);
          const reason = prediction?.reason || "protected_input";
          const choose = async (mask) => {
            const raw = { width: p.width, height: p.height, channels: 1 };
            return p.img
              .clone()
              .toColourspace("srgb")
              .joinChannel(Buffer.from(mask), { raw })
              .png({ compressionLevel: 1 })
              .toBuffer();
          };
          const prior = preferred.receipt;
          let outcome = profiles
            ? { reason: !useProfile ? "insufficient_pairs" : "protected_prior" }
            : undefined;
          let axial;
          // A solid profile cannot represent an existing aperture or split
          // section. Never replace either with a filled contour.
          if (useProfile && allowsProfile(prior)) {
            const shape = await contourOf(p);
            const agreement = shape && mask ? intersection(shape.mask, mask) : undefined;
            if (!shape) outcome = { reason: "unstable_contour" };
            else if (agreement !== undefined && agreement < 0.7 && shape.stable < 0.9)
              outcome = { reason: "outline_disagreement", agreement };
            else if (!mask && shape.stable < 0.95) outcome = { reason: "weak_contour" };
            else {
              const guess = memory.shapePlan(scope, input, shape, lineage);
              if (!guess.available) outcome = { reason: guess.reason };
              else {
                if (guess.revision !== initial.profiles.revision)
                  throw Error("Pair history changed during capture");
                const cutout = await choose(shape.mask);
                const compact =
                  spatial.compact &&
                  Buffer.concat([
                    Buffer.from("BDP1"),
                    Buffer.from(digest(cutout), "hex"),
                    Buffer.from(JSON.stringify(guess.profile)),
                  ]);
                outcome = {
                  provenance: "inferred",
                  representation: compact ? "BDP1" : "BDV1",
                  agreement,
                  stability: shape.stable,
                  distance: guess.distance,
                  pairs: guess.pairs,
                  revision: guess.revision,
                };
                axial = {
                  scale: 1,
                  cutout,
                  ...(compact ? { compact } : { estimate: (raw) => estimate(raw, guess.profile) }),
                  receipt: {
                    schema: 1,
                    operation: "sections",
                    cut: true,
                    scale: 1,
                    provenance: "inferred",
                    evidence: "paired_profiles",
                    support: guess.pairs,
                  },
                };
              }
            }
          }
          if (!useParts || unreliable) {
            output = {
              applied: !!axial,
              photo: p.source,
              reason: unreliable ? "uncertain_extent" : reason,
              profile: outcome,
            };
            return axial || preferred;
          }
          const keepShape =
            preferred.receipt.cut ||
            preferred.receipt.reason === "review_veto" ||
            (!point &&
              border < 0.25 &&
              (preferred.receipt.operation !== "retain" || preferred.receipt.reason === "small_change"));
          const cutout = axial?.cutout ?? (keepShape ? undefined : await choose(mask));
          output = {
            format: "bluedraft.regions.v1",
            encoder,
            solver: scope.solver,
            photo: p.source,
            applied: !!cutout,
            profile: outcome,
            outline: axial ? "paired" : keepShape ? "existing" : "learned",
            provenance: "inferred",
            outlineChanged: !!cutout,
            suggestedRegions: true,
            point,
            pointApplied: !!(point && cutout && !axial),
            context: prediction.match,
            similarityCoverage: prediction.similarityCoverage,
            border,
            roles: prediction.roles,
            support: prediction.support,
            ratio,
            examples: prediction.examples,
            roleEvidence: appliedGrid.roleEvidence,
            comparison: check,
            revision: prediction.revision,
            patches,
            width: p.width,
            height: p.height,
          };
          if (axial) return axial;
          return keepShape
            ? preferred
            : {
                scale: 1,
                cutout,
                receipt: {
                  schema: 1,
                  operation: "retain",
                  scale: 1,
                  cut: true,
                  provenance: "inferred",
                  componentBoundary: true,
                },
              };
        };
      };
      const r = await runCapture({
        dir,
        primary,
        options: { kind: "object" },
        structure,
        componentDepth: adapter.cpu ? undefined : adapter.infer,
      });
      if (output?.profile?.revision) output.profile.applied = r.structure.applied;
      if (study && output && !output.patches) {
        const { width, height } = study.size;
        // The export is still the ordinary GLB. Only the private viewer
        // gets an explicitly unresolved copy of the mesh for picking.
        Object.assign(output, {
          format: "bluedraft.regions.v1",
          encoder,
          solver: scope.solver,
          photo: study.template.source,
          suggestedRegions: false,
          point,
          pointApplied: !!output.pointApplied,
          outline: output.outline ?? (output.profile?.applied ? "paired" : "existing"),
          roles: ["background"],
          support: [0],
          roleEvidence: [],
          examples: study.examples,
          revision: study.template.book,
          width,
          height,
          patches: Buffer.alloc(width * height),
        });
      }
      if (output?.patches) {
        const { patches, width, height } = output;
        if (memory.summary(scope).revision !== output.revision)
          throw Error("Component history changed during capture");
        const source = await fs.readFile(path.join(dir, "object.glb"));
        const assignment = output.suggestedRegions
          ? regions(patches, width, height)
          : { ids: patches, groups: [], touch: [] };
        const { raw, groups, touch, unresolved } = splitSurface(
          source,
          r.photo.object.bounds_px,
          assignment,
          width,
          height,
        );
        await fs.writeFile(path.join(dir, "regions.glb"), raw, { flag: "wx", mode: 0o600 });
        Object.assign(output, { source: digest(source), regions: digest(raw), groups, touch, unresolved });
        const bytes = await sharp(patches, { raw: { width, height, channels: 1 } })
          .toColourspace("b-w")
          .png({ compressionLevel: 1 })
          .toBuffer();
        output.map = digest(bytes);
        await fs.writeFile(path.join(dir, "component-map.png"), bytes, { flag: "wx", mode: 0o600 });
        delete output.patches;
        await fs.writeFile(path.join(dir, "components.json"), JSON.stringify(output), {
          flag: "wx",
          mode: 0o600,
        });
        if (study) {
          const { writeStudy } = await import("./component-study.mjs");
          r.study = await writeStudy(dir, output, study, raw);
        }
      }
      if (
        output?.revision &&
        (memory.summary(scope).revision !== output.revision ||
          digest(await fs.readFile(primary)) !== output.photo)
      )
        throw Error("Component evidence changed during export");
      if (
        output?.profile?.revision &&
        (memory.shapeStatus(scope).revision !== output.profile.revision ||
          digest(await fs.readFile(primary)) !== output.photo)
      )
        throw Error("Paired evidence changed during export");
      if (book && !memory.active(scope, book.revision, book.profiles.revision, book.structureRevision))
        throw Error("Project changed during capture. Reopen the photo.");
      r.components = output;
      return r;
    } catch (err) {
      // This is our own freshly-created output folder. Never clean a
      // pre-existing path on EEXIST.
      // Only remove known regular products. A concurrent writer can
      // have left an unrelated file or directory in the new folder.
      await Promise.all(
        [
          "object.glb",
          "regions.glb",
          "component-map.png",
          "components.json",
          "object.dpt",
          "photo.json",
          "scene.json",
          "review.html",
          "mark.html",
          "library.html",
        ].map((file) => fs.unlink(path.join(dir, file)).catch(() => {})),
      );
      await fs.rmdir(dir).catch(() => {});
      throw err;
    }
  }
  return {
    learn,
    pair,
    annotate,
    feedback: () => (scope ? memory.feedback(scope) : []),
    reviews: () => (scope ? memory.reviews(scope) : []),
    status,
    prepare: () => (scope ? memory.prepare(scope) : { prepared: false, reason: "encoder_unavailable" }),
    capture,
    close: () => adapter?.close(),
  };
}
