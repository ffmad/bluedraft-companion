import { rankShapes } from "../packages/design-brain/shape-recall.mjs";
import { auditLesson, lessonModes, sameOrigin } from "../packages/design-brain/pattern-check.mjs";
import {
  assignmentFor,
  readAssignment,
  excludedOrigins,
  originHash as origin,
} from "./photo-assignments.mjs";
import { validParentPrint } from "../packages/design-brain/photo-print.mjs";
import { browsePhotos, libraryImages, selectedPhoto } from "./photo-library.mjs";
import { studyNote, geometryChecks } from "./photo-brief.mjs";
import { surfaceInspector } from "./visual-cues.mjs";
import { createPhotoCatalog, originOf, referenceBytes } from "./photo-catalog.mjs";
import { randomUUID } from "node:crypto";
import { hash } from "../packages/design-brain/embedding.mjs";
import { photoStore } from "../packages/design-brain/photo-store.mjs";
import {
  observeOutline,
  observeSelection,
  traceChoices,
  learnContour,
  contourVector,
  unsupportedProfile,
} from "../packages/design-brain/outline.mjs";
import {
  rankReferences,
  compareConstruction,
  detailShortlist,
  related,
} from "../packages/design-brain/visual.mjs";
import { createPhotoEncoder, dimension, fromUpload, RecognitionError } from "./visual-encoder.mjs";
import { filterPhotoProjects, identityTerms, scopedReferenceOptions } from "./reference-brief.mjs";

const validViews = new Set([
  "unknown",
  "front",
  "back",
  "side",
  "top",
  "bottom",
  "oblique",
  "detail",
  "context",
]);
const modes = new Set(lessonModes);
// Origins can rule out a comparison, never authorize files.
const text = (s, n) => {
  if (typeof s !== "string" || !s.trim() || s.length > n)
    throw new RecognitionError("Enter a description of at most " + n + " characters.");
  return s.trim().replace(/\s+/g, " ");
};
const need = (test, note, status = 400) => {
  if (!test) throw new RecognitionError(note, status);
};
const unsigned = (row) => ({
  id: row.id,
  revision: row.revision,
  title: row.title,
  advice: row.advice,
  check: row.check,
  checkView: row.checkView,
  mode: row.mode,
  incomplete: row.incomplete,
  updatedAt: row.updatedAt,
});
function displayExample(ex) {
  return {
    id: ex.id,
    role: ex.role,
    view: ex.view,
    selected: ex.geometry?.source === "reviewed",
    preview: "data:image/jpeg;base64," + Buffer.from(ex.preview).toString("base64"),
  };
}
function panel(row, preview = false) {
  return {
    ...unsigned(row),
    count: row.examples.length,
    support: row.examples.filter((e) => e.role === "for").length,
    ...(preview
      ? {
          examples: row.examples.map((e) => ({
            ...displayExample(e),
            ...(e.geometry?.study?.group ? { group: e.geometry.study.group } : {}),
            ...(e.geometry?.study?.origin ? { library: true } : {}),
          })),
        }
      : {}),
  };
}

function context(input, projectBrief, deletion = false) {
  const workspace = input.scope;
  need(
    typeof workspace === "string" && /^[a-z0-9][a-z0-9-]{0,95}$/.test(workspace) && workspace !== "all",
    "Select one workspace for photo recognition.",
  );
  const project = input.spaceProject ?? "";
  need(typeof project === "string" && project.length <= 256, "Unknown project.");
  // A deleted implicit space must not expose its old examples. Honor a
  // deletion only with the full original scope, opaque id and revision.
  if (!project || deletion) return { workspace, project, eligible: null };
  let group;
  try {
    group = projectBrief(project, workspace);
  } catch {}
  need(group && group.id === project, "Unknown project space.", 404);
  const eligible = new Set([...group.assets, ...group.dependencies].map((a) => a.id).filter(Boolean));
  const readable = new Set([...eligible, ...group.assets.flatMap((a) => a.versions || [])]);
  return { workspace, project, eligible, readable };
}

function view(value) {
  need(validViews.has(value ?? "unknown"), "Choose a valid view.");
  return value ?? "unknown";
}

function chooseProjects(getProjects, ctx, input) {
  const all = getProjects();
  const asset = input.assetId
    ? all.find(
        (p) =>
          p.id === input.assetId &&
          p.workspace === ctx.workspace &&
          !p.archived &&
          !p.iteration?.archived &&
          (!ctx.readable || ctx.readable.has(p.id)),
      )
    : null;
  if (input.assetId) need(asset, "Unknown or out-of-scope asset.", 404);
  const allowed = filterPhotoProjects(all, ctx.workspace, ctx.eligible, {
    objective: input.objective,
    requiredTerms: input.requiredTerms,
    query: input.query,
    exclude: asset?.id,
    excludeOrigin: asset && originOf(asset),
    excludePage: asset?.brainPageId,
  });
  return { allowed, asset };
}

function signature(projects, asset) {
  return JSON.stringify([
    asset?.id,
    asset?.dir,
    asset && originOf(asset),
    asset?.updatedAtMs,
    (asset?.refs || []).map((r) => [r.name, r.mtimeMs]),
    ...projects.map((p) => [
      p.id,
      originOf(p),
      p.dir,
      !!p.hasReferenceBrief,
      p.updatedAtMs,
      (p.refs || []).map((r) => [r.name, r.mtimeMs]),
    ]),
  ]);
}

function galleryAssignments(pool, catalog, { controls, excluded, exclusions, source, shapes }) {
  const relevant = new Map(pool.filter((p) => p.hasReferenceBrief).map((p) => [p.id, p]));
  if (!relevant.size) return { rows: catalog, skipped: 0 };
  const assignments = new Map(),
    suppressed = new Set(),
    rows = [];
  const read = (p) => scopedReferenceOptions({}, p, undefined, { directPhotoSearch: true }).intent;
  const originHashes = new Set(exclusions);
  if (source) originHashes.add(origin(originOf(source)));
  let skipped = 0;
  for (const r of catalog) {
    const p = relevant.get(r.source.build);
    if (!p) {
      rows.push(r);
      continue;
    }
    try {
      if (!assignments.has(p)) {
        assignments.set(p, false);
        const intent = read(p);
        const pinned = JSON.stringify(intent);
        controls.push(() => {
          let unchanged = false;
          try {
            unchanged = pinned === JSON.stringify(read(p));
          } catch {}
          need(unchanged, "A library assignment changed. Try again.", 409);
        });
        assignments.set(p, intent?.references ?? []);
      }
      const refs = assignments.get(p);
      if (!Array.isArray(refs)) throw Error("Invalid source list");
      const marked = refs.filter((a) => a?.file === r.fileName);
      if (marked.length > 1) throw Error("Repeated source");
      const ref = marked[0];
      if (!ref) {
        rows.push(r);
        continue;
      }
      const { parent, excludeOriginHash, selection } = readAssignment(ref, r.digest);
      if (excludeOriginHash && originHashes.has(excludeOriginHash)) {
        suppressed.add(r.origin);
        excluded.add(r.origin);
        continue;
      }
      if (parent) r.parent = { pixelKey: parent.pixelKey, print: Buffer.from(parent.print, "base64") };
      if (parent || ["context", "detail"].includes(ref.view)) r.loadSubject = undefined;
      if (shapes) {
        if (parent || ["context", "detail"].includes(ref.view)) r.shape = undefined;
        // A legacy vector without the projection remains usable for
        // appearance. Defer the reviewed outline until its first refresh.
        else if (selection && r.contour) {
          const { width, height } = r.contour;
          const projected = observeSelection(Buffer.from(selection.mask, "base64"), width, height);
          if (!projected.usable) throw Error("Invalid selection");
          if (selection.reviewedGaps !== undefined) {
            if (projected.openings?.count !== selection.reviewedGaps) throw Error("Invalid cutouts");
            projected.openings.confirmed = true;
          }
          r.shape = projected;
        }
      }
      rows.push(r);
    } catch {
      skipped++;
    }
  }
  return { rows: suppressed.size ? rows.filter((r) => !suppressed.has(r.origin)) : rows, skipped };
}

function presentQuery(query, includePrint = false) {
  return {
    width: query.width,
    height: query.height,
    view: query.view,
    bands: query.bands,
    curves: query.curves,
    selected: query.geometry.source === "reviewed",
    ...(query.trace ? { trace: query.trace } : {}),
    ...(query.projectionMask ? { projectionMask: query.projectionMask } : {}),
    ...(includePrint && query.print
      ? { provenance: { pixelKey: query.pixelKey, print: Buffer.from(query.print).toString("base64") } }
      : {}),
    outline: query.geometry.usable
      ? {
          usable: true,
          box: query.geometry.box,
          touchesEdge: query.geometry.touchesEdge,
          gap: query.geometry.openings,
          support: query.geometry.support,
          rows: query.geometry.rows,
          spans: query.geometry.spans,
        }
      : { usable: false, reason: query.geometry.reason },
  };
}

function comparePatterns(queries, patterns, testing = false, preview = false, describeWeak = false) {
  const results = [],
    skipped = [];
  for (const row of patterns) {
    const outline = row.mode !== "appearance";
    const unavailable = (q) =>
      row.mode === "span" && ["detail", "top", "bottom", "context"].includes(q.view)
        ? "base_angle"
        : outline && q.view === "detail" && row.checkView !== "detail"
          ? "whole_view"
          : outline && !contourVector(q.geometry, row.mode)
            ? "unclear_outline"
            : null;
    const learned = outline && !row.incomplete && learnContour(row.examples, row.mode);
    const requested = row.checkView !== "unknown";
    const relevant = requested ? queries.filter((q) => q.view === row.checkView) : queries;
    const invalid = relevant.map(unavailable).find(Boolean);
    if (outline && (!learned || invalid)) {
      skipped.push({
        ...unsigned(row),
        reason: row.incomplete
          ? "incomplete_examples"
          : !row.examples.some((e) => e.role === "against")
            ? "missing_pair"
            : !learned
              ? "examples_overlap"
              : invalid,
      });
      continue;
    }
    const result = compareConstruction(
      queries,
      row,
      outline
        ? { compare: learned.compare, minPositive: 0.5, minMargin: 0.2, unavailable, testing, describeWeak }
        : { minPositive: 0.48, minMargin: 0.1, testing, describeWeak },
    );
    if (result?.status === "suggestion" && queries.some((q) => row.examples.some((e) => sameOrigin(q, e)))) {
      result.status = "verify";
      result.reason = "same_lesson_source";
      result.margin = null;
    }
    if (!result) {
      if (row.checkView !== "unknown" && !queries.some((q) => q.view === row.checkView))
        skipped.push({ ...unsigned(row), reason: "need_angle" });
      continue;
    }
    if (
      !preview &&
      row.mode === "opening" &&
      result.status === "suggestion" &&
      result.comparisons.some((pair) => {
        if (pair.ignored) return false;
        const gap = queries[pair.input].geometry.openings;
        return gap?.count && !gap.confirmed && !(gap.backdropFraction >= 0.5);
      })
    ) {
      result.status = "verify";
      result.reason = "weak_background";
    }
    if (
      outline &&
      (queries.some((q) => q.geometry.source === "reviewed") ||
        row.examples.some((e) => e.geometry?.source === "reviewed"))
    ) {
      result.selected = true;
      // The user can confirm only the projected cutout count shown in
      // review. Legacy or merely proposed masks remain unverified. Never
      // invent backdrop agreement, thickness or a hole through the part.
      if (row.mode === "opening" && !result.reviewed?.length && result.status !== "verify") {
        const involved = new Set(result.comparisons.filter((c) => !c.ignored).map((c) => c.input));
        const needsReview = (g) => g.source === "reviewed" && !g.openings?.confirmed;
        if (
          queries.some((q, i) => involved.has(i) && needsReview(q.geometry)) ||
          row.examples.some((e) => needsReview(e.geometry))
        ) {
          result.status = "verify";
          result.reason = "verify_opening";
        }
      }
    }
    const examples = row.examples.filter(
      (e) =>
        e.id === result.supportingExample ||
        e.id === result.opposingExample ||
        result.reviewed?.some((r) => r.id === e.id),
    );
    if (row.mode === "outline" && result.status === "suggestion") {
      const exceptions = result.comparisons.flatMap((pair) => {
        const deviation = !pair.ignored && unsupportedProfile(queries[pair.input], row.examples);
        return deviation ? [{ input: pair.input, ...deviation }] : [];
      });
      if (exceptions.length) {
        result.reason = "unfamiliar_profile";
        result.status = "verify";
        result.outside = exceptions.sort((a, b) => b.gap - a.gap)[0];
      }
    }
    let explanation;
    if (learned && result.opposingView != null && result.opposingView === result.supportingView) {
      const terms = learned.explain(
        queries[result.supportingView],
        examples.find((e) => e.id === result.supportingExample),
        examples.find((e) => e.id === result.opposingExample),
      );
      if (terms?.length && Math.abs(terms[0].effect) >= 0.001) {
        // Show the strongest factor and the strongest material objection,
        // even when the latter is weaker than several supporting terms.
        const first = terms[0];
        const outside =
          result.outside?.input === result.supportingView
            ? terms.find((t) => t.kind === "width" && t.band === result.outside.band)
            : null;
        const second =
          (outside !== first && outside) ||
          terms
            .slice(1)
            .find((t) => Math.sign(t.effect) !== Math.sign(first.effect) && Math.abs(t.effect) > 0.005) ||
          terms[1];
        const factors = [first];
        if (second && (second === outside || Math.abs(second.effect) > 0.005)) factors.push(second);
        explanation = {
          input: result.supportingView,
          factors: factors.map(({ effect, ...f }) => ({
            ...f,
            toward:
              f.kind === "width" &&
              result.outside?.input === result.supportingView &&
              result.outside?.band === f.band
                ? "neither"
                : effect > 0
                  ? "for"
                  : "against",
          })),
        };
      }
    }
    results.push({
      ...(explanation ? { explanation } : {}),
      ...unsigned(row),
      ...result,
      contrast: learned?.contrast,
      examples,
    });
  }
  // Different metrics are not calibrated against each other. Show the best
  // result per metric first, keeping alternatives for explicit comparison.
  results.sort((a, b) => b.positive - a.positive || a.id.localeCompare(b.id));
  const first = new Set(),
    extra = [];
  const best = results.filter((r) => {
    if (first.has(r.mode)) {
      extra.push(r);
      return false;
    }
    first.add(r.mode);
    return true;
  });
  return {
    // Encode previews only for examples that reach the screen.
    patterns: [...best, ...extra].slice(0, 4).map(({ examples, ...result }) => ({
      ...result,
      examples: testing ? [] : examples.map(displayExample),
    })),
    skipped: skipped.slice(0, 4),
    reviewed: patterns.length,
  };
}

// Secondary projection only. Never substitute a Vision matte for an
// independently visible contour. Store no mask, do not change ranking,
// and show a visible disagreement rather than resolving it by score.
function project(hint, width, height) {
  if (hint?.status !== "isolated_single" || !hint?.mask)
    return { trace: { state: hint?.status || "unavailable" } };
  const mask = Buffer.from(hint.mask, "base64");
  const g = observeSelection(mask, width, height);
  if (!g.usable) return { trace: { state: g.reason } };
  const choices = traceChoices(mask);
  const counts = [
    ...new Set([...(g.openings ? [g.openings.count] : []), ...choices.map((c) => c.boxes.length)]),
  ].sort((a, b) => a - b);
  if (!g.openings || !choices.length || counts.length > 1)
    return { trace: { state: "variable_edges", counts, box: g.box } };
  const boxes = choices[0].boxes;
  const trace = { state: "proposed", box: g.box, boxes };
  return { trace, proposal: { ...g, source: "proposal" } };
}

// Only for a single, explicitly named lesson. No reference search, no
// construction advice and no access to the expected outcome. The callers
// keep this separate from the unassisted prediction and never train on it.
function previewOf(query, row) {
  if (!query.trace) return {};
  const trace = query.trace;
  if (!query.proposal || row.mode === "appearance") return { trace };
  const secondary = comparePatterns([{ ...query, geometry: query.proposal }], [row], true, true).patterns[0];
  if (!secondary || secondary.status === "verify") return { trace };
  return { trace: { ...trace, leans: secondary.status === "suggestion" ? "for" : "against" } };
}

function predict(row, query, inspect = false) {
  const comparison = comparePatterns([query], [row], true, false, inspect);
  const r = comparison.patterns[0];
  return {
    reason: r?.reason || comparison.skipped[0]?.reason || "no_signal",
    predicted: r?.status === "suggestion" ? "for" : r?.status === "counterexample" ? "against" : null,
    positive: r?.positive ?? null,
    opponent: r?.opponent ?? null,
    ...(inspect && r
      ? {
          supportingExample: r.supportingExample,
          opposingExample: r.opposingExample,
          ...(r.explanation ? { factors: r.explanation.factors } : {}),
        }
      : {}),
  };
}

// A trial is an isolated prediction for one object at a time. Never use
// the expected labels to fit, select a view or retrieve examples. Keep
// abstentions, repeated sources and wrong predictions separate.
function checkPattern(row, queries, expected) {
  const results = queries.map((query, i) => {
    const repeated = row.examples.some((e) => related(e, query))
      ? "possible_copy"
      : row.examples.some((e) => sameOrigin(e, query))
        ? "same_lesson_source"
        : queries.slice(0, i).some((q) => related(q, query) || sameOrigin(q, query))
          ? "repeated_test"
          : null;
    if (repeated)
      return { outcome: "repeat", reason: repeated, predicted: null, positive: null, opponent: null };
    const prediction = predict(row, query);
    const { predicted } = prediction;
    return {
      ...(predicted == null ? previewOf(query, row) : {}),
      outcome: predicted == null ? "unresolved" : predicted === expected[i] ? "consistent" : "contradiction",
      ...prediction,
    };
  });
  return { id: row.id, revision: row.revision, results };
}

export function createPhotoService(
  brain,
  getProjects,
  projectBrief,
  { encoder = createPhotoEncoder(), projectFor } = {},
) {
  let store;
  const memory = () =>
    (store ??= photoStore(brain.db, { space: encoder.space, dimensions: encoder.dimensions || dimension }));
  const gallery = createPhotoCatalog(encoder, memory);
  const libraryCache = libraryImages(encoder);
  const surface = surfaceInspector();

  // Opening a project must not initiate a library scan or an encoder job.
  // Resolve the allowed scope before rendering a file picker. No saved
  // project ID, instructions or filenames can be supplied by the client.
  function study(input) {
    const all = getProjects();
    const asset = all.find(
      (a) => a.id === input.assetId && a.workspace === input.scope && !a.archived && !a.iteration?.archived,
    );
    need(asset, "Unknown or out-of-scope asset.", 404);
    const { intent, spaceProject, objective, discover, requiredTerms } = scopedReferenceOptions(
      { images: [] },
      asset,
      projectFor,
    );
    const project = spaceProject || projectFor?.(asset.id);
    const ctx = context({ scope: asset.workspace, spaceProject: project }, projectBrief);
    if (project) need(ctx.readable.has(asset.id), "Unknown or out-of-scope asset.", 404);
    const query = objective === "exact_replica" ? asset.displayName || asset.name : "";
    const visible = chooseProjects(() => all, ctx, { assetId: asset.id, objective, query, requiredTerms });
    const count = (items) => new Set(items.filter((p) => p.refs?.length).map(originOf)).size;
    const allowed =
      project && !spaceProject
        ? chooseProjects(
            () => all,
            { workspace: asset.workspace, project: "", eligible: null },
            { assetId: asset.id, objective, query, requiredTerms },
          ).allowed
        : visible.allowed;
    const views = (Array.isArray(intent?.references) ? intent.references : [])
      .filter(
        (v) =>
          v &&
          typeof v.file === "string" &&
          validViews.has(v.view) &&
          asset.refs?.some((r) => r.name === v.file),
      )
      .slice(0, 4)
      .map((ref) => ({
        file: ref.file,
        view: ref.view,
        ...(typeof ref.subject === "string" &&
        ref.subject.trim() &&
        ref.subject.trim().toLowerCase() !== "unknown"
          ? { subject: ref.subject.trim().slice(0, 96) }
          : {}),
        ...(typeof ref.sha256 === "string" && /^[0-9a-f]{64}$/.test(ref.sha256)
          ? { sha256: ref.sha256 }
          : {}),
        ...(ref.review ? { assignment: readAssignment(ref, ref.sha256) } : {}),
      }));
    return {
      project,
      locked: !!spaceProject,
      discover,
      objective,
      query,
      views,
      available: count(visible.allowed),
      workspaceAvailable: count(allowed),
    };
  }

  async function isolate(input) {
    context(input, projectBrief);
    const bytes = fromUpload(input.image);
    const f = await encoder.encode(bytes, { raster: false, foreground: true });
    const hint = f.foreground;
    need(hint, "The local encoder does not support outline suggestions.", 503);
    // No automatic segmentation enters matching. The user can preview,
    // correct and accept one mask for this exact photo.
    return { ...hint, source: hash(bytes) };
  }
  async function analyze(
    bytes,
    angle,
    teaching = false,
    selection = null,
    parent = null,
    composition = false,
    suggestOutline = false,
    previewRegion = false,
    modelSupport = false,
  ) {
    // Keep the mesh mask outside ranking, references and accepted outlines.
    // One foreground observation can serve both resolutions on this request.
    const projectable = modelSupport && !selection && !parent && !["detail", "context"].includes(angle);
    const args = {
      raster: true,
      raster256: !teaching,
      preview: teaching,
      composition,
      foreground: projectable || !!(composition && suggestOutline && !selection),
      ...(projectable ? { modelMask: true } : {}),
    };
    let f;
    try {
      f = await encoder.encode(bytes, args);
    } catch (e) {
      // Older helpers may know embeddings but have no segmentation.
      if (!projectable || e?.status !== 503) throw e;
      f = await encoder.encode(bytes, { ...args, foreground: false, modelMask: false });
    }
    const signals = teaching ? undefined : await surface.inspect(f);
    const { curves = [], ...bands } = signals || {};
    const digest = hash(bytes);
    let geometry, projectionMask;
    if (selection != null) {
      need(
        selection?.source === digest &&
          typeof selection.mask === "string" &&
          selection.mask.length === 12288 &&
          /^[A-Za-z0-9+/]+$/.test(selection.mask),
        "This outline does not match the photo. Select the subject again.",
      );
      geometry = observeSelection(Buffer.from(selection.mask, "base64"), f.width, f.height);
      need(
        geometry.usable,
        {
          clipped: "The outline reaches the photo edge. Use a wider photo with the entire subject in view.",
          multiple_objects: "Keep only one connected subject in the outline.",
          too_small: "Select a larger subject or use a closer view.",
        }[geometry.reason] || "The outline is unclear. Try a closer view with the full subject visible.",
        422,
      );
      if (selection.reviewedGaps !== undefined) {
        need(
          Number.isSafeInteger(selection.reviewedGaps) && geometry.openings?.count === selection.reviewedGaps,
          "The outline has changed. Review the visible gaps again.",
          409,
        );
        geometry.openings.confirmed = true;
      }
    } else {
      geometry = observeOutline(
        f.rgb,
        f.width,
        f.height,
        previewRegion
          ? (mask) => {
              projectionMask = {
                method: "contrast",
                source: digest,
                mask: Buffer.from(mask.map((v) => (v ? 255 : 0))).toString("base64"),
              };
            }
          : undefined,
      );
    }
    let assisted;
    if (
      suggestOutline &&
      selection == null &&
      !parent &&
      angle !== "detail" &&
      (!geometry.usable || !geometry.openings)
    ) {
      let hint = f.foreground;
      if (!hint) {
        try {
          hint = (await encoder.encode(bytes, { raster: false, foreground: true })).foreground;
        } catch (e) {
          // An older helper cannot provide the optional preview. Keep a
          // working primary lookup available in that case.
          if (e?.status !== 503) throw e;
        }
      }
      assisted = project(hint, f.width, f.height);
      if (previewRegion && assisted.trace.box && hint?.mask)
        projectionMask = { method: "subject", source: digest, mask: hint.mask };
    }
    if (projectable && f.foreground?.status === "isolated_single" && f.foreground.mask) {
      const candidate = assisted || project(f.foreground, f.width, f.height);
      if (candidate.trace.box)
        projectionMask = {
          method: "subject",
          source: digest,
          mask: f.foreground.mask,
          ...(f.foreground.support384 ? { support384: f.foreground.support384 } : {}),
        };
    }
    // A parent print only suppresses self-retrieval. Never interpret a
    // caller-provided hash or sketch as independent supporting evidence.
    if (parent) {
      need(
        typeof parent.pixelKey === "string" &&
          /^[a-f0-9]{64}$/.test(parent.pixelKey) &&
          validParentPrint(parent.print),
        "Invalid source fingerprint.",
      );
      geometry.parent = { pixelKey: parent.pixelKey, print: parent.print };
    }
    return {
      ...(parent
        ? { parent: { pixelKey: parent.pixelKey, print: Buffer.from(parent.print, "base64") } }
        : {}),
      ...(composition ? { composition: f.composition } : {}),
      space: f.space,
      width: f.width,
      height: f.height,
      vector: f.features[0].vector,
      pixelKey: f.pixelKey,
      print: f.print,
      view: angle,
      bands: signals && bands,
      curves,
      digest,
      geometry,
      ...assisted,
      projectionMask,
      preview: f.preview,
    };
  }

  function permission(input) {
    const assets = getProjects();
    const source =
      input.assetId &&
      assets.find(
        (p) => p.id === input.assetId && p.workspace === input.scope && !p.archived && !p.iteration?.archived,
      );
    if (input.assetId) need(source, "Unknown or out-of-scope asset.", 404);
    const filing = source ? projectFor?.(source.id) : undefined;
    const { discover, objective, spaceProject, requiredTerms, intent } = scopedReferenceOptions(
      input,
      source,
      projectFor,
      { directPhotoSearch: true },
    );
    input = { ...input, spaceProject, requiredTerms };
    const ctx = context(input, projectBrief);
    if (source && ctx.readable) need(ctx.readable.has(source.id), "Unknown or out-of-scope asset.", 404);
    return { source, filing, objective, ctx, discover, assets, input, intent };
  }

  async function library(input, { signal } = {}) {
    let scope;
    return browsePhotos(
      () => {
        const permitted = permission({ ...input, images: [] });
        need(permitted.discover, "Enable reference lookup for this study.", 403);
        const identity = JSON.stringify([
          permitted.source?.dir,
          permitted.source && originOf(permitted.source),
          permitted.filing,
          permitted.objective,
          permitted.ctx.project,
        ]);
        scope ??= identity;
        need(scope === identity, "The study changed. Reopen the library.", 409);
        return chooseProjects(() => permitted.assets, permitted.ctx, {
          ...permitted.input,
          objective: permitted.objective,
        }).allowed;
      },
      encoder,
      input,
      signal,
      libraryCache,
    );
  }

  async function recognize(request, { signal, checkAgain, desk = false, onSubject } = {}) {
    const started = performance.now();
    const { source, filing, objective, ctx, discover, assets, input, intent } = permission(request);
    if (!discover)
      return {
        status: "off",
        advisoryOnly: true,
        matches: [],
        copies: [],
        patterns: [],
        skipped: [],
        queries: [],
        compared: 0,
      };
    const { allowed, asset } = chooseProjects(() => assets, ctx, { ...input, objective });
    const before = signature(allowed, asset);
    const images = input.images;
    need(
      Array.isArray(images) && images.length >= 1 && images.length <= 4,
      "Choose one to four photos of the same subject.",
    );
    const shapeCue = input.shapeCue,
      shapeInput = input.shapeInput ?? 0;
    if (shapeCue !== undefined || input.shapeInput !== undefined)
      need(
        ["outline", "opening"].includes(shapeCue) &&
          Number.isSafeInteger(shapeInput) &&
          shapeInput >= 0 &&
          shapeInput < images.length,
        "Choose a photo and compare the outline or an opening.",
      );
    if (shapeCue) need(images[shapeInput]?.view !== "context", "Use a subject view to compare shapes.");
    const guards = [];
    const pairedLook = input.compareSubjects === true;
    const secondLook = input.reduceBackground === true || pairedLook;
    if (secondLook)
      need(!images.some((i) => i?.view === "detail"), "Use whole views to reduce the background.");
    const queries = [];
    const exclusions = new Set();
    const reviewVersion = intent && hash(JSON.stringify(intent));
    let picked;
    for (const item of images) {
      if (signal?.aborted) throw new RecognitionError("Photo request cancelled.", 499);
      const assigned =
        item?.reference && asset && Array.isArray(intent?.references)
          ? intent.references.find((r) => r?.file === item.reference)
          : null;
      const angle = view(item?.view ?? assigned?.view);
      let selected;
      if (item?.libraryRef) {
        // Resolve only inside the permitted snapshot. Never fall back to
        // supplied bytes if a source changed, moved or became inaccessible.
        const ref = item.libraryRef;
        need(
          desk && !item.reference && !item.dataUrl && !item.parent && !item.libraryOrigin,
          "Choose one library source.",
        );
        const project = allowed.find((a) => a.id === ref.build);
        need(project, "Unknown or out-of-scope reference.", 404);
        if (ref.signature == null) need(!picked, "Choose one new reference at a time.");
        selected = await libraryCache.resolve(project, ref, guards, signal);
        if (ref.signature == null)
          picked = {
            ...selectedPhoto(ref, selected),
            libraryRef: {
              build: project.id,
              file: ref.file,
              token: ref.token,
              signature: selected.signature,
            },
          };
      }
      const bytes = selected
        ? selected.bytes
        : item?.reference && asset
          ? await referenceBytes(asset, item.reference, guards)
          : fromUpload(item);
      const digest = hash(bytes);
      if (item?.reference && item.sourceHash != null)
        need(item.sourceHash === digest, "This reference changed. Open it again.", 409);
      const libraryOrigin = origin(
        selected?.libraryOrigin ?? (item.reference && asset ? originOf(asset) : item.libraryOrigin),
      );
      // A re-opened front-end image may be an upload of the exact saved
      // bytes. Carry forward its ancestry even after the user edits the mask.
      const original =
        item.reference ||
        (asset &&
          Array.isArray(intent?.references) &&
          intent.references.find((r) => r?.sha256 === digest && r.review)?.file);
      const saved = original ? assignmentFor(intent, original, digest) : {};
      const origins = [libraryOrigin, saved.excludeOriginHash].filter(Boolean);
      for (const id of origins) exclusions.add(id);
      const query = await analyze(
        bytes,
        angle,
        false,
        item.selection ?? (item.reference ? saved.selection : undefined),
        selected?.parent || saved.parent || item.parent,
        secondLook,
        input.suggestOutline === true,
        input.compareOutlines === true &&
          (!item.reference || !!item.sourceHash) &&
          !selected &&
          !item.parent &&
          angle !== "detail",
        desk &&
          input.modelSupport === true &&
          input.compareOutlines === true &&
          !selected &&
          (!item.reference || !!item.sourceHash) &&
          input.images.length === 1,
      );
      if (selected) query.fullReference = true;
      query.origin = libraryOrigin;
      query.ancestors = origins;
      queries.push(query);
    }
    const queryEnd = performance.now();
    // Only direct uploads have independent, pre-catalogue evidence. Release
    // that subject to its owner without exposing anything from the library
    // until the ordinary ranking, exclusion and access rechecks complete.
    const first = images[0];
    if (onSubject && desk && !asset && input.modelSupport === true && images.length === 1 &&
        !secondLook && !shapeCue && first.dataUrl && !first.reference && !first.libraryRef &&
        !first.libraryOrigin && !first.parent && !first.selection && !signal?.aborted) {
      onSubject({ selected: false, projectionMask: queries[0].projectionMask });
    }
    // A library input can only narrow the candidate set. Never let another
    // angle or an iteration of its own project vouch for that source.
    const excluded = new Set();
    if (exclusions.size)
      for (const p of assets) {
        if (p.workspace === ctx.workspace && exclusions.has(origin(originOf(p)))) excluded.add(originOf(p));
      }
    const pool = excluded.size ? allowed.filter((a) => !excluded.has(originOf(a))) : allowed;
    const loaded = await gallery(pool, signal, !!shapeCue);
    const { stats } = loaded;
    // A content digest can occur in different projects with different
    // selections. Read authorship only after scoping, never from the vector
    // cache. Imported annotations can only remove options or provide a
    // labelled projection. They cannot broaden access or supply evidence.
    const overlay = galleryAssignments(pool, loaded.catalog, {
      controls: guards,
      excluded,
      exclusions,
      source: asset,
      shapes: !!shapeCue || input.shapePanels === true,
    });
    if (overlay.skipped) stats.staleAssignments = overlay.skipped;
    const catalog = overlay.rows;
    if (asset) exclusions.delete(origin(originOf(asset)));
    if (exclusions.size) stats.sourceProjects = exclusions.size;
    const required = [...new Set([...(input.requiredTerms || []), ...identityTerms(input.query, objective)])];
    if (required.length) stats.requiredTerms = required;
    let details;
    if (
      queries.length === 1 &&
      queries[0].view === "detail" &&
      Math.min(queries[0].width, queries[0].height) >= 32
    ) {
      details = new Map();
      const entries = [];
      const indexed = new Map();
      stats.detailCached = 0;
      stats.detailEncoded = 0;
      for (const ref of detailShortlist(queries[0], catalog)) {
        if (signal?.aborted) throw new RecognitionError("Photo request cancelled.", 499);
        let item = indexed.get(ref.digest);
        if (!item) {
          try {
            item = await ref.loadDetail();
          } catch (e) {
            if (e.status === 422) {
              stats.skipped++;
              continue;
            }
            throw e;
          }
          indexed.set(ref.digest, item);
          if (item.payload) {
            entries.push({ digest: ref.digest, payload: item.payload });
            stats.detailEncoded++;
          } else stats.detailCached++;
        }
        details.set(ref, item.regions);
      }
      memory().saveDetails(entries);
      stats.detailCompared = details.size;
    }
    // Keep the gallery itself scoped and verify all returned files, even
    // when a crop or multi-view match came from the warm cache.
    const leaders = pairedLook ? new Set() : undefined;
    const ranked = rankReferences(queries, catalog, { details, minScore: 0.62, excluded, leaders });
    // Alternate framing is advisory. It never votes on a construction,
    // changes duplicate detection or overwrites the ordinary brief.
    let focus;
    if (secondLook) {
      const inputs = queries.map(({ composition: c }) => {
        need(c, "Update the local Vision helper to reduce background distractions.", 503);
        return { state: c.state, reason: c.reason, ...(c.box ? { box: c.box } : {}) };
      });
      if (pairedLook) {
        const subjects = new Map(),
          checked = new Map();
        // Check only a small, already-authorized shortlist. Repeated
        // content consumes one slot even when present in many projects.
        for (const r of leaders) {
          if (!r.loadSubject || excluded.has(r.origin)) continue;
          if (signal?.aborted) throw new RecognitionError("Photo request cancelled.", 499);
          if (!checked.has(r.digest)) {
            if (checked.size >= 8) continue;
            const choice = await r.loadSubject();
            checked.set(r.digest, choice);
            guards.push(r.verify);
          }
        }
        // Make identical library photos compete on identical terms.
        for (const r of catalog)
          if (r.loadSubject && checked.has(r.digest)) subjects.set(r, checked.get(r.digest));
        const adjusted = [...checked.values()].filter((c) => c.state === "applied").length;
        const gallery = {
          checked: checked.size,
          adjusted,
          unavailable: [...checked.values()].filter((c) => c.state === "unavailable").length,
        };
        focus = { inputs, gallery };
        if (adjusted || inputs.some((i) => i.state === "applied")) {
          const alt = rankReferences(queries, catalog, { subjects, minScore: 0.62, excluded });
          const changed = alt.matches[0]?.build !== ranked.matches[0]?.build;
          const status =
            alt.status === "similar" && (changed || ranked.status !== "similar") ? "weak_match" : alt.status;
          focus = {
            inputs,
            gallery,
            status,
            changed,
            tentative: !!alt.tentative || !!ranked.tentative || changed,
            matches: alt.matches,
          };
        }
      } else if (inputs.some((i) => i.state === "applied")) {
        const alt = rankReferences(
          queries.map((q) => (q.composition.vector ? { ...q, vector: q.composition.vector } : q)),
          catalog,
          { minScore: 0.62 },
        );
        focus = { inputs, status: alt.status, tentative: !!alt.tentative, matches: alt.matches };
      } else focus = { inputs };
    }
    // Prepare the two geometric tabs for a small catalog when requested
    // by the desk. No additional decoding. A large or older library can
    // still request a single tab on demand. Every candidate returned by
    // this shortcut runs through the same access and file guards below.
    let shapePanels;
    if (input.shapePanels === true && !shapeCue && catalog.length <= 512 && catalog.every((r) => r.contour)) {
      shapePanels = queries.flatMap((v, i) =>
        (v.parent && !v.fullReference) || ["context", "detail"].includes(v.view)
          ? []
          : ["outline", "opening"].map((cue) => rankShapes(queries, catalog, { input: i, cue, excluded })),
      );
    }
    const shapeMatch = shapeCue
      ? rankShapes(queries, catalog, { cue: shapeCue, input: shapeInput, excluded })
      : undefined;
    const returned = new Set(
      [
        ...(shapeMatch?.matches || []),
        ...(shapePanels?.flatMap((s) => s.matches) || []),
        ...ranked.copies,
        ...ranked.possibleCopies,
        ...[...ranked.matches, ...(focus?.matches || [])].flatMap((m) => m.views.map((v) => v.source)),
      ].map((s) => s.url),
    );
    const thumbnails = {};
    if (desk && input.thumbnails === true) {
      // Ship small metadata-free cards in the existing response. Never
      // materialize the entire catalog or load every alternative view.
      const chosen = focus?.matches || ranked.matches;
      for (const m of chosen) {
        if (signal?.aborted) throw new RecognitionError("Photo request cancelled.", 499);
        const url = m.views.find((v) => v.input === 0)?.source.url || m.url;
        const item = catalog.find((r) => r.source.url === url);
        if (!item || !returned.has(url)) continue;
        const p = pool.find((p) => p.id === item.source.build);
        const bytes = await referenceBytes(p, item.fileName, guards);
        need(hash(bytes) === item.digest, "A matching photo changed. Compare again.", 409);
        const jpeg = await libraryCache.thumbnail(item.digest, bytes);
        thumbnails[url] = "data:image/jpeg;base64," + jpeg.toString("base64");
      }
    }
    const files = [...guards, ...catalog.filter((r) => returned.has(r.source.url)).map((r) => r.verify)];
    const checkAccess = () => {
      // Re-evaluate access after asynchronous decoding or an archive/refile.
      const latest = getProjects();
      if (source)
        need(projectFor?.(source.id) === filing, "Project changed during analysis. Try again.", 409);
      if (source) {
        const live = scopedReferenceOptions(
          input,
          latest.find((p) => p.id === source.id),
          projectFor,
          { directPhotoSearch: true },
        ).intent;
        need(
          reviewVersion === (live && hash(JSON.stringify(live))),
          "The brief changed during analysis. Try again.",
          409,
        );
      }
      const current = context(input, projectBrief);
      const now = chooseProjects(() => latest, current, { ...input, objective });
      need(before === signature(now.allowed, now.asset), "Library changed during analysis. Try again.", 409);
    };
    await Promise.all(files.map((check) => check()));
    checkAccess();
    const lessons = memory().list(ctx);
    if (checkAgain) {
      const revision = (rows) => JSON.stringify(rows.map((row) => [row.id, row.revision]));
      const seen = revision(lessons);
      // A brief can decode another group or run a blueprint check before
      // returning. Keep the checks request-local and out of the response.
      checkAgain.push({
        files,
        confirm() {
          checkAccess();
          need(
            revision(memory().list(ctx)) === seen,
            "The pattern list changed. Check the brief again.",
            409,
          );
        },
      });
    }
    const constructions = comparePatterns(queries, lessons);
    const constrained = input.requiredTerms?.length || identityTerms(input.query, objective).length;
    for (const p of constructions.patterns) {
      // A reusable pattern does not establish an identifier, even if the
      // gallery happened to contain a matching name.
      if (constrained && p.status === "suggestion") {
        p.status = "verify";
        p.reason = "unverified_identity";
      }
      if (p.status !== "suggestion") delete p.advice;
    }
    const response = {
      advisoryOnly: true,
      ...ranked,
      ...constructions,
      queries: queries.map((q, i) =>
        presentQuery(
          q,
          input.cropSource === true && (!images[i].reference || (desk && images[i].sourceHash)),
        ),
      ),
      scope: ctx.workspace,
      project: ctx.project,
      space: encoder.space,
      stats: {
        ...stats,
        queryMs: Math.round(queryEnd - started),
        totalMs: Math.round(performance.now() - started),
      },
    };
    Object.defineProperty(response, excludedOrigins, { value: excluded });
    for (const row of response.skipped) delete row.advice;
    response.checks = geometryChecks(response);
    if (input.includeNote === true) response.note = studyNote(response);
    if (focus) response.focus = focus;
    if (shapeMatch) response.shapeMatch = shapeMatch;
    if (shapePanels) response.shapePanels = shapePanels;
    if (picked) response.picked = picked;
    if (Object.keys(thumbnails).length) response.thumbnails = thumbnails;
    return response;
  }

  async function patterns(input) {
    const ctx = context(input, projectBrief, input.action === "forget");
    const store = memory();
    if (input.action === "list") return { patterns: store.list(ctx).map((p) => panel(p)) };
    const id = input.id;
    const previous = id && typeof id === "string" ? store.get(ctx, id) : null;
    if (id != null) need(previous, "Unknown pattern.", 404);
    if (input.action === "read") {
      need(previous, "Unknown pattern.", 404);
      return panel(previous, true);
    }
    if (previous) need(input.revision === previous.revision, "Pattern changed. Reload before editing.", 409);
    if (input.action === "test") {
      need(previous, "Unknown pattern.", 404);
      const trials = input.trials;
      need(Array.isArray(trials) && trials.length >= 1 && trials.length <= 4, "Choose 1 to 4 test photos.");
      const expected = trials.map((item) => {
        need(item && ["for", "against"].includes(item.expected), "Mark each test photo for or against.");
        return item.expected;
      });
      const queries = [];
      for (const item of trials) {
        queries.push(
          await analyze(
            fromUpload(item),
            view(item.view),
            true,
            item.selection,
            item.parent,
            false,
            input.suggestOutline === true && previous.mode !== "appearance",
          ),
        );
      }
      for (const [i, q] of queries.entries()) q.origin = origin(trials[i].libraryOrigin);
      const current = store.get(context(input, projectBrief), id);
      need(current && current.revision === previous.revision, "Pattern changed. Reload before testing.", 409);
      return checkPattern(current, queries, expected);
    }
    if (input.action === "forget") {
      need(previous, "Unknown pattern.", 404);
      store.remove(ctx, { id, revision: input.revision });
      return { forgotten: true };
    }
    const checking = input.action === "audit";
    if (checking && previous && !input.examples) return auditLesson(previous, predict);
    need(input.action === "save" || checking, "Unknown pattern action.");
    need(modes.has(input.mode), "Choose a comparison method.");
    const header = checking
      ? { checkView: view(input.checkView) }
      : {
          title: text(input.title, 100),
          advice: text(input.advice, 480),
          check: text(input.check, 320),
          checkView: view(input.checkView),
        };
    const stanceAngles = ["front", "side", "back", "oblique"];
    if (!checking && input.mode === "span")
      need(
        header.checkView === "unknown" || stanceAngles.includes(header.checkView),
        "Choose a front, side, back or three-quarter view of the base.",
      );
    need(
      Array.isArray(input.examples) && input.examples.length >= 1 && input.examples.length <= 16,
      "Choose 1 to 16 examples.",
    );
    const examples = [];
    for (const item of input.examples) {
      need(item && ["for", "against"].includes(item.role), "Mark each example for or against.");
      const angle = view(item.view);
      let example;
      if (item.id) {
        example = previous?.examples.find((e) => e.id === item.id);
        need(example, "Unknown example.", 404);
      } else {
        example = {
          ...(await analyze(
            fromUpload(item),
            angle,
            true,
            !checking && input.mode === "appearance" ? null : item.selection,
            item.parent,
          )),
          id: randomUUID(),
        };
      }
      const group = item.group == null ? example.geometry?.study?.group || "" : item.group;
      need(
        typeof group === "string" && group.length <= 48 && !/[\u0000-\u001f]/.test(group),
        "Use a short object label.",
      );
      const originId = item.id ? example.geometry?.study?.origin : origin(item.libraryOrigin);
      const { study: priorStudy, ...geometry } = example.geometry;
      if (group.trim() || originId)
        geometry.study = {
          ...(group.trim() ? { group: group.trim() } : {}),
          ...(originId ? { origin: originId } : {}),
        };
      example = { ...example, geometry, role: item.role, view: angle };
      if (checking) {
        examples.push(example);
        continue;
      }
      need(!examples.some((e) => related(e, example)), "Use different photos for each example.");
      need(
        input.mode === "appearance" || contourVector(example.geometry, input.mode)?.every(Number.isFinite),
        "No reliable outline in " +
          (item.role === "for" ? "supporting photo " : "counterexample ") +
          (examples.filter((e) => e.role === item.role).length + 1) +
          ". Review the outline or replace the photo with a clearer view.",
      );
      if (input.mode !== "appearance" && angle === "detail")
        need(
          header.checkView === "detail",
          "Choose Detail as the check view to teach an outline on a cropped area.",
        );
      if (input.mode === "span")
        need(angle === "unknown" || stanceAngles.includes(angle), "Use an upright view showing the base.");
      examples.push(example);
    }
    if (checking) {
      const latest = context(input, projectBrief);
      if (previous)
        need(
          store.get(latest, id)?.revision === previous.revision,
          "Pattern changed. Reload before checking.",
          409,
        );
      return auditLesson(
        {
          id: id || "draft",
          mode: input.mode,
          revision: previous?.revision,
          checkView: header.checkView,
          examples,
          incomplete: !!previous?.incomplete,
        },
        predict,
      );
    }
    need(
      examples.some((e) => e.role === "for"),
      "Choose at least one supporting example.",
    );
    if (examples.some((e) => e.role === "against") && header.checkView !== "unknown")
      need(
        ["for", "against"].every((role) =>
          examples.some((e) => e.role === role && e.view === header.checkView),
        ),
        "Label a supporting photo and a counterexample with the requested angle.",
      );
    if (input.mode !== "appearance" && examples.some((e) => e.role === "against")) {
      need(
        learnContour(examples, input.mode),
        input.mode === "cutout"
          ? "For Any gap, place all visible gaps on one side and all uninterrupted outlines on the other. Use Gaps to compare sizes."
          : "These examples do not separate clearly. Try more distinct views.",
      );
    }
    context(input, projectBrief);
    return panel(
      store.save(ctx, { ...header, mode: input.mode, id, revision: input.revision, examples }),
      true,
    );
  }

  return {
    recognize,
    library,
    patterns,
    isolate,
    study,
    close: () => {
      surface.close();
      encoder.close();
    },
  };
}
