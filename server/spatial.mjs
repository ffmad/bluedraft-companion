// Spatial review is local to one registered project. Clients cannot supply
// arbitrary paths, decoder options, executables, decisions files or endpoints.
import { validMark } from "../src/utils/spatialMarks.ts";
import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  evaluateSupportMotifs,
  evaluateOpeningMotifs,
  evaluateCompetingInstances,
  evaluatePreGeometryGraph,
  synthesizeLayoutProposal,
  buildComponentRelationshipPlan,
} from "@bluedraft/brain";

const run = promisify(execFile);

/**
 * Brain-First spatial component & relationship understanding BEFORE `emit-layout` / `instant_twin`.
 * Reads `spatial/observations.json` + `spatial/interpretation.json`, maps detected 3D proxies,
 * support planes, and openings into an agnostic scene graph, runs `@bluedraft/brain` (`brain.understandComponents`
 * when a live Brain instance is injected, or stateless compiled Open Library motifs + `first-draft` synthesizer),
 * and persists `spatial/brain_understanding.json` cleanly.
 */
export function buildSpatialBrainUnderstanding(root, { brain = null, writeArtifact = true } = {}) {
  try {
    const obsPath = path.join(root, "observations.json");
    if (!fs.lstatSync(obsPath, { throwIfNoEntry: false })?.isFile()) return null;
    const obsRaw = fs.readFileSync(obsPath, "utf8");
    const obsDigest = createHash("sha256").update(obsRaw).digest("hex");
    const obs = JSON.parse(obsRaw);

    const interpPath = path.join(root, "interpretation.json");
    let interp = null;
    let interpDigest = null;
    if (fs.lstatSync(interpPath, { throwIfNoEntry: false })?.isFile()) {
      const interpRaw = fs.readFileSync(interpPath, "utf8");
      interpDigest = createHash("sha256").update(interpRaw).digest("hex");
      try {
        interp = JSON.parse(interpRaw);
      } catch {
        interp = null;
      }
    }
    const spatialRevision = typeof interp?.revision === "string" && interp.revision.trim() ? interp.revision.trim() : null;

    const objs = Array.isArray(obs?.depth?.objects) ? obs.depth.objects : [];
    const patches = Array.isArray(obs?.depth?.patches) ? obs.depth.patches : [];
    const openings = Array.isArray(obs?.depth?.openings) ? obs.depth.openings : [];

    // Preserve ALL measured spatial proxies / patches (no 24-patch truncation, no synthetic depth fabrication!)
    const coreParts = [];
    const sourceItems = objs.length ? objs : patches.slice(0, 512);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const rawBoxes = sourceItems.map((item, idx) => {
      let x0, y0, z0, w, h, d;
      if (Array.isArray(item.min_m) && Array.isArray(item.max_m)) {
        x0 = item.min_m[0]; y0 = item.min_m[1]; z0 = item.min_m[2];
        w = Math.max(0.01, item.max_m[0] - item.min_m[0]);
        h = Math.max(0.01, item.max_m[1] - item.min_m[1]);
        d = Math.max(0.01, item.max_m[2] - item.min_m[2]);
      } else {
        const c = Array.isArray(item.center_m) ? item.center_m : [0, 0, 0];
        const s = Array.isArray(item.size_m) ? item.size_m : [0.2, 0.2, 0.2];
        w = Math.max(0.01, s[0]); h = Math.max(0.01, s[1]); d = Math.max(0.01, s[2] ?? 0.2);
        x0 = c[0] - 0.5 * w; y0 = c[1] - 0.5 * h; z0 = c[2] - 0.5 * d;
      }
      if (x0 < minX) minX = x0; if (y0 < minY) minY = y0;
      if (x0 + w > maxX) maxX = x0 + w; if (y0 + h > maxY) maxY = y0 + h;
      return { id: idx + 1, x0, y0, z0, w, h, d, cx: x0 + 0.5 * w, cy: y0 + 0.5 * h, cz: z0 + 0.5 * d, cylindrical: Number(item.cylindrical_score || 0) >= 0.7 };
    });
    const usedStillBounds = !rawBoxes.length && Array.isArray(obs?.frames?.[0]?.structural?.bounds_px);
    if (usedStillBounds) {
      const [x0, y0, x1, y1] = obs.frames[0].structural.bounds_px;
      const bw = Math.max(1, x1 - x0);
      const bh = Math.max(1, y1 - y0);
      const widthM = Number.isFinite(obs.width_mm) && obs.width_mm > 0 ? obs.width_mm * 0.001 : 0.12;
      const heightM = widthM * (bh / bw);
      minX = -0.5 * widthM; maxX = 0.5 * widthM;
      minY = 0; maxY = heightM;
      rawBoxes.push({ id: 1, x0: minX, y0: 0, z0: -0.25 * widthM, w: widthM, h: heightM, d: 0.5 * widthM, cx: 0, cy: 0.5 * heightM, cz: 0, cylindrical: false });
    }
    const spanX = Math.max(0.05, maxX - minX);
    const spanY = Math.max(0.05, maxY - minY);
    for (const b of rawBoxes) {
      const nx = (b.x0 - minX) / spanX;
      const ny = 1 - (b.y0 + b.h - minY) / spanY;
      const nw = Math.max(0.02, b.w / spanX);
      const nh = Math.max(0.02, b.h / spanY);
      coreParts.push({
        id: b.id,
        bbox_norm: [Number(nx.toFixed(4)), Number(Math.max(0, ny).toFixed(4)), Number(nw.toFixed(4)), Number(nh.toFixed(4))],
        // Use REAL measured 3D millimeter extents & positions directly (no fabricated depth_mean/depth_range!)
        size_mm: [Number((b.w * 1000).toFixed(2)), Number((b.h * 1000).toFixed(2)), Number((b.d * 1000).toFixed(2))],
        pos_mm: [Number((b.cx * 1000).toFixed(2)), Number((b.cy * 1000).toFixed(2)), Number((b.cz * 1000).toFixed(2))],
        shape: b.cylindrical ? "cylinder" : "box",
        area_px: Math.max(10, Math.round(nw * nh * 10000)),
        depth_mean: null,
        depth_range: null,
        meanFgProb: usedStillBounds ? 0.65 : 0.9,
        isPrimaryAnchor: b.id === 1,
        touchesExterior: true,
      });
    }

    const observedRelations = [];
    for (let i = 0; i < coreParts.length; i++) {
      for (let j = i + 1; j < coreParts.length; j++) {
        const a = coreParts[i], b = coreParts[j];
        const xOv = Math.max(0, Math.min(a.bbox_norm[0] + a.bbox_norm[2], b.bbox_norm[0] + b.bbox_norm[2]) - Math.max(a.bbox_norm[0], b.bbox_norm[0]));
        const yOv = Math.max(0, Math.min(a.bbox_norm[1] + a.bbox_norm[3], b.bbox_norm[1] + b.bbox_norm[3]) - Math.max(a.bbox_norm[1], b.bbox_norm[1]));
        const nearX = Math.abs((a.bbox_norm[0] + 0.5 * a.bbox_norm[2]) - (b.bbox_norm[0] + 0.5 * b.bbox_norm[2])) <= 0.55 * (a.bbox_norm[2] + b.bbox_norm[2]);
        const nearY = Math.abs((a.bbox_norm[1] + 0.5 * a.bbox_norm[3]) - (b.bbox_norm[1] + 0.5 * b.bbox_norm[3])) <= 0.55 * (a.bbox_norm[3] + b.bbox_norm[3]);
        if (nearX && nearY) {
          observedRelations.push({
            a: a.id,
            b: b.id,
            seam_px: Math.max(4, Math.round((xOv + yOv) * 100)),
            seam_depth_jump: Number((Math.abs((a.pos_mm?.[2] ?? 0) - (b.pos_mm?.[2] ?? 0)) * 0.001).toFixed(4)),
            coaxial: xOv > 0.35 * Math.min(a.bbox_norm[2], b.bbox_norm[2]),
          });
        }
      }
    }

    // Strict `unknown != verified`: only evaluate openings that carry real measured pixel/depth metrics.
    // Never fabricate passing opening metrics for raw 3D bounding-box openings from observations.json.
    const openingCandidates = [];
    for (let idx = 0; idx < Math.min(openings.length, 16); idx++) {
      const op = openings[idx];
      if (
        Number.isFinite(op?.area_px) &&
        Number.isFinite(op?.bg_match_frac) &&
        Number.isFinite(op?.depth_behind_rim) &&
        Number.isFinite(op?.mean_fg_prob)
      ) {
        openingCandidates.push({
          id: idx + 1,
          area_px: op.area_px,
          area_frac: Number.isFinite(op.area_frac) ? op.area_frac : 0,
          bg_match_frac: op.bg_match_frac,
          bg_dist: Number.isFinite(op.bg_dist) ? op.bg_dist : 0,
          mean_fg_prob: op.mean_fg_prob,
          interior_luma_std: Number.isFinite(op.interior_luma_std) ? op.interior_luma_std : 0,
          highlight_frac: Number.isFinite(op.highlight_frac) ? op.highlight_frac : 0,
          depth_behind_rim: op.depth_behind_rim,
          enclosed_by_foreground: op.enclosed_by_foreground === true,
        });
      }
    }
    const observedOpeningsUnverified = openings.length - openingCandidates.length;

    const spanMm = Math.max(100, Math.min(20000, Math.round(Math.max(spanX, spanY) * 1000)));
    const isSurveyBundle = interp?.source === "bundle" || patches.length > 0 || openings.length > 0;
    const planMode = isSurveyBundle ? "delta_overlays" : "layout_fallback";
    const req = {
      modality: "spatial",
      useLibrary: true,
      sourceDigest: obsDigest,
      sourceHashKind: "observations_json",
      spatialRevision,
      interpretationDigest: interpDigest,
      planMode,
      producer: "spatial-brain-v2",
      emitEligible: coreParts.length > 0,
      openingCandidates: openingCandidates.length ? openingCandidates : null,
      sceneGraph: { coreParts, exteriorCandidates: [], observedRelations },
      proposeLayout: coreParts.length > 0,
      spanMm,
    };

    const result =
      brain && typeof brain.understandComponents === "function"
        ? brain.understandComponents(req)
        : (() => {
            const opening_decisions = openingCandidates.length
              ? evaluateOpeningMotifs({ openingCandidates, useLibrary: true })
              : null;
            const competing_decisions = coreParts.length
              ? evaluateCompetingInstances({ coreParts, observedRelations, useLibrary: true })
              : null;
            const enrichedGraph = {
              coreParts,
              exteriorCandidates: [],
              observedRelations,
              acceptedOpenings: opening_decisions?.accepted || [],
              competingInstances: competing_decisions?.competing_instances || [],
              subjectIntentNeeded: Boolean(competing_decisions?.subject_intent_needed),
            };
            const graph_decisions = evaluatePreGeometryGraph({ sceneGraph: enrichedGraph, modality: "spatial", useLibrary: true });
            const layout_proposal = coreParts.length
              ? synthesizeLayoutProposal({ sceneGraph: enrichedGraph, decisions: graph_decisions, spanMm })
              : null;
            const prelimAbstain =
              coreParts.length === 0 ||
              layout_proposal?.status === "abstain" ||
              Boolean(competing_decisions?.subject_intent_needed);
            const component_plan = buildComponentRelationshipPlan({
              modality: "spatial",
              sourceDigest: obsDigest,
              sourceHashKind: "observations_json",
              spatialRevision,
              interpretationDigest: interpDigest,
              planMode,
              producer: "spatial-brain-v2",
              emitEligible: !prelimAbstain,
              spanMm,
              coreParts,
              observedRelations,
              openingDecisions: opening_decisions,
              competingDecisions: competing_decisions,
              graphDecisions: graph_decisions,
              layoutProposal: layout_proposal,
            });
            return {
              advisory_only: true,
              modality: "spatial",
              support_decisions: evaluateSupportMotifs({ supportSurfaces: [], useLibrary: true }),
              opening_decisions,
              competing_decisions,
              graph_decisions,
              layout_proposal,
              component_plan,
            };
          })();

    const abstained =
      coreParts.length === 0 ||
      result.layout_proposal?.status === "abstain" ||
      Boolean(result.component_plan?.subject_intent?.needed) ||
      result.component_plan?.emit_eligible === false;

    if (writeArtifact) {
      const outPath = path.join(root, "brain_understanding.json");
      fs.writeFileSync(outPath, JSON.stringify(result, null, 2), { mode: 0o600 });
    }
    return {
      advisory_only: true,
      modality: "spatial",
      plan_mode: planMode,
      spatial_revision: spatialRevision,
      interpretation_digest: interpDigest,
      emit_eligible: !abstained,
      components_analyzed: coreParts.length,
      relations_analyzed: observedRelations.length,
      openings_verified: result.opening_decisions?.accepted?.length || 0,
      observed_openings_unverified: observedOpeningsUnverified,
      subject_intent_needed: Boolean(result.component_plan?.subject_intent?.needed),
      layout_status: result.layout_proposal?.status || "abstain",
      layout_parts: result.layout_proposal?.parts?.length || 0,
      library_digest: result.graph_decisions?.library_digest || null,
      plan_id: result.component_plan?.plan_id || null,
      plan_digest: result.component_plan?.plan_digest || null,
      source_digest: obsDigest,
      component_plan: result.component_plan || null,
      artifact: writeArtifact ? "spatial/brain_understanding.json" : null,
    };
  } catch {
    return null;
  }
}
const media = /\.(png|webp|jpe?g|mp4|mov|m4v|mkv|webm|ply|obj|glb)$/i;
const plainDir = (dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();

export function spatialSources(dir) {
  const root = path.join(dir, "refs");
  return plainDir(root) ? fs.readdirSync(root, { withFileTypes: true })
    .filter(e => e.isFile() && media.test(e.name)).map(e => e.name).sort() : [];
}

export function hasSpatialReview(dir) {
  const location = path.join(dir, "spatial");
  return !!(plainDir(location) && fs.lstatSync(path.join(location,"interpretation.json"),{throwIfNoEntry:false})?.isFile());
}

function localImage(dir, source) {
  if (typeof source !== "string" || !/\.(png|webp|jpe?g)$/i.test(source) || !spatialSources(dir).includes(source))
    throw Error("Select a still image from the project references");
  return path.join(dir, "refs", source);
}

async function attachEvidence(root, review) {
  if (!review || (!review.survey && !review.image_size)) return review;
  const file = path.join(root, "observations.json");
  const meta = fs.lstatSync(file);
  if (!meta.isFile() || meta.size > 16 * 1024 * 1024) throw Error("Invalid observations");
  const bytes = await fs.promises.readFile(file);
  if (createHash("sha256").update(bytes).digest("hex") !== review.evidence_id)
    throw Error("Review changed. Reload the spatial evidence.");
  const { depth, frames } = JSON.parse(bytes);
  if (!review.survey) {
    const lines = frames?.[0]?.structural?.lines || [];
    review.suggestions = lines.slice(0, 64)
      .map(({ start_px, end_px }) => [start_px, end_px])
      .filter(points_px => validMark({ kind: "edge", points_px }, review.image_size));
    return review;
  }
  review.surfaces = [];
  for (const [key, kind] of [["patches", "surface"], ["openings", "opening"], ["unknown", "unknown"]]) {
    const items = depth?.[key] || [];
    if (items.length !== review.survey[key] || items.length > 1024) throw Error("Invalid surface count");
    for (const { center_m, u, v, size_m, views } of items) review.surfaces.push({ kind, center_m, u, v, size_m, views });
  }
  const objs = depth?.objects || [];
  if (objs.length !== (review.survey.objects || 0) || objs.length > 128) throw Error("Invalid object proxy count");
  if (objs.length) {
    review.objects = objs.map(({ min_m, max_m, cylindrical_score, views }) => ({
      center_m: [0, 1, 2].map(i => 0.5 * (min_m[i] + max_m[i])),
      size_m: [0, 1, 2].map(i => Math.max(0.01, max_m[i] - min_m[i])),
      cylindrical_score,
      views,
    }));
  }
  return review;
}

const busy = new Set();
export async function spatialRequest(bin,dir,body,verifySource = null, options = {}) {
  const root=path.join(dir,"spatial");
  const report=path.join(root,"interpretation.json");
  if (fs.lstatSync(root,{throwIfNoEntry:false}) && !plainDir(root)) throw Error("Invalid spatial directory");
  if (busy.has(dir)) throw Error("Capture analysis already in progress");
  let args;
  if (!body) {
    if (!hasSpatialReview(dir)) return null;
    args=["spatial","inspect",report];
    if (verifySource !== null) args.push("--image", localImage(dir, verifySource));
  } else if (body.action==="analyze") {
    if (!spatialSources(dir).includes(body.source)) throw Error("Select a project reference");
    const subject = path.basename(dir).replace(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 64) || "subject";
    args=["interpret",path.join(dir,"refs",body.source),"--out",root,"--subject",subject];
  } else if (body.action==="propose" || body.action==="choose") {
    if (!hasSpatialReview(dir)) throw Error("Missing review");
    const allowed=body.action==="propose"
      ? ["action","source","side","side_facing","top"]
      : ["action","source","side","side_facing","top","proposal","answers"];
    if (Object.keys(body).some(key=>!allowed.includes(key))) throw Error("Unexpected proposal input");
    args=["spatial",body.action,report,"--image",localImage(dir,body.source)];
    if (body.side !== undefined && body.side !== null && body.side !== "") {
      args.push("--side", localImage(dir, body.side));
      const facing = body.side_facing ?? "left";
      if (facing !== "left" && facing !== "right") throw Error("Invalid side_facing");
      args.push("--side-facing", facing);
    }
    if (body.top !== undefined && body.top !== null && body.top !== "") {
      args.push("--top", localImage(dir, body.top));
    }
    if (body.action==="choose") {
      const {proposal,answers}=body;
      if (typeof proposal!=="string" || !/^[0-9a-f]{64}$/.test(proposal) ||
        !answers || typeof answers!=="object" || Array.isArray(answers) || Object.keys(answers).length>5 ||
        Object.entries(answers).some(([id,v])=>!/^[a-z_]{1,32}$/.test(id) || !["yes","no","unknown"].includes(v)))
        throw Error("Invalid decision set");
      args.push("--proposal",proposal,"--answers",JSON.stringify(answers));
    }
  } else if (body.action === "instant_twin") {
    if (!hasSpatialReview(dir)) throw Error("Missing review");
    const allowed = ["action", "source", "side", "side_facing", "top", "project_photos", "openable_doors"];
    if (Object.keys(body).some(key => !allowed.includes(key))) throw Error("Unexpected instant_twin input");
    const frontImg = body.source ? localImage(dir, body.source) : null;
    const sideImg = body.side ? localImage(dir, body.side) : null;
    const topImg = body.top ? localImage(dir, body.top) : null;
    const facing = body.side_facing ?? "left";
    if (facing !== "left" && facing !== "right") throw Error("Invalid side_facing");
    const projectPhotos = body.project_photos !== false && Boolean(frontImg);
    const openableDoors = body.openable_doors === true;
    busy.add(dir);
    const t0 = Date.now();
    try {
      // Brain-First pre-geometry understanding BEFORE `emit-layout` builds the parametric twin!
      const brainUnderstanding = buildSpatialBrainUnderstanding(root, { brain: options?.brain || null, writeArtifact: true });
      const bpPath = path.join(dir, "spatial_twin.bp.toml");
      if (fs.lstatSync(bpPath, { throwIfNoEntry: false })?.isFile()) {
        fs.unlinkSync(bpPath);
      }
      const brainPlanPath = path.join(root, "brain_understanding.json");
      const emitArgs = ["spatial", "emit-layout", report, "--out", bpPath];
      if (openableDoors) emitArgs.push("--openable-doors");
      let emitOut = "";
      // Never send abstained or subject-intent-blocked Brain plans to Rust `emit-layout` (Finding 5)!
      if (
        brainUnderstanding?.emit_eligible === true &&
        !brainUnderstanding.subject_intent_needed &&
        fs.lstatSync(brainPlanPath, { throwIfNoEntry: false })?.isFile()
      ) {
        try {
          const rEmit = await run(bin, [...emitArgs, "--brain-plan", brainPlanPath], { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
          emitOut = rEmit.stdout || "";
        } catch (err) {
          if (/unexpected argument.*--brain-plan|unknown.*brain-plan/i.test(err?.stderr || err?.message || "")) {
            const rEmit = await run(bin, emitArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
            emitOut = rEmit.stdout || "";
          } else {
            throw err;
          }
        }
      } else {
        const rEmit = await run(bin, emitArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
        emitOut = rEmit.stdout || "";
      }
      let emitBrainReceipt = null;
      try { emitBrainReceipt = JSON.parse(emitOut)?.brain_receipt || null; } catch {}

      const tb0 = Date.now();
      const { stdout: buildOut } = await run(
        bin,
        ["build", bpPath, "--native-only", "--strict", "--skip-dfm", "--json"],
        { cwd: dir, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }
      );
      const buildMs = Date.now() - tb0;
      const buildRep = JSON.parse(buildOut);
      const relGlb = buildRep.final_glb || "spatial_twin_baked.glb";
      const glbPath = path.isAbsolute(relGlb) ? relGlb : path.join(dir, relGlb);

      let projected = false;
      let projectMs = 0;
      if (projectPhotos && frontImg && fs.existsSync(glbPath)) {
        const tp0 = Date.now();
        const tmpProj = path.join(dir, "spatial_twin_projected.glb");
        const pArgs = [
          "spatial", "project-pbr", glbPath, "--out", tmpProj,
          "--front", frontImg, "--size", "1024",
        ];
        if (sideImg) pArgs.push("--side", sideImg, "--side-facing", facing);
        if (topImg) pArgs.push("--top", topImg);
        await run(bin, pArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
        fs.copyFileSync(tmpProj, glbPath);
        const bakedTwin = path.join(dir, "spatial_twin_baked.glb");
        if (path.resolve(bakedTwin) !== path.resolve(glbPath) && fs.existsSync(bakedTwin)) {
          fs.copyFileSync(tmpProj, bakedTwin);
        }
        try { fs.unlinkSync(tmpProj); } catch {}
        projectMs = Date.now() - tp0;
        projected = true;
      }

      const mechPath = path.join(dir, "verify_mech.json");
      let mech = null;
      if (fs.existsSync(mechPath)) {
        try {
          const m = JSON.parse(fs.readFileSync(mechPath, "utf8"));
          mech = {
            total_mass_g: m.total_mass_g,
            min_tip_margin_mm: m.min_tip_margin_mm,
            worst_pose: m.worst_pose,
            passed: m.passed,
          };
        } catch {}
      }
      const { stdout: inspectOut } = await run(bin, ["spatial", "inspect", report], {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      const review = await attachEvidence(root, JSON.parse(inspectOut));
      if (brainUnderstanding) review.brain_understanding = brainUnderstanding;
      if (emitBrainReceipt) review.brain_receipt = emitBrainReceipt;
      review.twin = {
        blueprint: path.basename(bpPath),
        glb: path.basename(glbPath),
        projected,
        build_ms: buildMs,
        project_ms: projectMs,
        elapsed_ms: Date.now() - t0,
        mech,
      };
      return review;
    } catch (e) {
      throw Error(e.stderr?.trim()?.slice(0, 350) || e.message || "Unable to build instant 3D twin");
    } finally {
      busy.delete(dir);
    }
  } else if (body.action === "match_proxies") {
    if (!hasSpatialReview(dir)) throw Error("Run spatial analysis before matching objects");
    const catalogs = (Array.isArray(options?.catalogDirs) ? options.catalogDirs : [])
      .filter(d => typeof d === "string" && d.length > 0 && plainDir(d));
    if (!catalogs.length) throw Error("No local catalog directories available to match against");
    const topN = Number.isInteger(body.top) && body.top >= 1 && body.top <= 5 ? body.top : 3;
    busy.add(dir);
    try {
      const mArgs = ["spatial", "match-proxies", report, "--top-k", String(topN)];
      for (const c of catalogs.slice(0, 12)) mArgs.push("--catalog", c);
      const { stdout: matchOut } = await run(bin, mArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
      const raw = JSON.parse(matchOut);
      const { stdout: inspectOut } = await run(bin, ["spatial", "inspect", report], {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      const review = await attachEvidence(root, JSON.parse(inspectOut));
      review.proxy_matches = {
        catalog_blueprints_indexed: raw.catalog_blueprints_indexed ?? 0,
        proxies_evaluated: raw.proxies_evaluated ?? 0,
        results: (raw.results || []).map(row => ({
          proxy_id: row.proxy_id,
          proxy_size_m: row.proxy_size_m,
          cylindrical_score: row.cylindrical_score,
          matches: (row.matches || []).map(m => ({
            name: m.name,
            score: m.score,
            uniform_scale: m.uniform_scale,
            yaw_deg: m.yaw_deg,
            catalog_size_m: m.catalog_size_m,
          })),
        })),
      };
      return review;
    } catch (e) {
      throw Error(e.stderr?.trim()?.slice(0, 350) || e.message || "Unable to match scanned objects");
    } finally {
      busy.delete(dir);
    }
  } else if (body.action === "mark") {
    const { revision, source, marks } = body;
    const image = localImage(dir, source);
    if (!hasSpatialReview(dir) || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))
      throw Error("Invalid spatial review revision");
    if (!Array.isArray(marks) || marks.length > 64 || !marks.every(mark => validMark(mark)))
      throw Error("Invalid spatial marks");
    const encoded = JSON.stringify(marks);
    if (Buffer.byteLength(encoded) > 120 * 1024) throw Error("Spatial marks exceed the local command size limit");
    args = ["spatial", "mark", report, "--revision", revision, "--image", image, "--marks-json", encoded];
  } else if (body.action==="decide") {
    const {revision,claim,choice,width_mm}=body;
    if (!hasSpatialReview(dir) || !/^[a-f0-9]{64}$/.test(revision) ||
        ![revision,claim,choice].every(s => typeof s==="string" && /^[a-zA-Z0-9_.]{1,128}$/.test(s)))
      throw Error("Invalid review decision");
    args=["spatial","decide",report,"--revision",revision,"--claim",claim,"--choice",choice];
    if (choice==="set_width") {
      if (!Number.isFinite(width_mm) || width_mm<=0) throw Error("Enter a positive width in millimetres");
      args.push("--width-mm",String(width_mm));
    }
  } else throw Error("Unknown review action");
  busy.add(dir);
  try {
    const {stdout}=await run(bin,args,{timeout:60000,maxBuffer:1024*1024});
    const review = await attachEvidence(root, JSON.parse(stdout));
    if (body?.action === "analyze") {
      const bu = buildSpatialBrainUnderstanding(root, { brain: options?.brain || null, writeArtifact: false });
      if (bu) review.brain_understanding = bu;
    }
    return review;
  } catch(e) {
    throw Error(e.stderr?.trim()?.slice(0,350) || "Unable to run the local BlueDraft spatial command");
  } finally {
    busy.delete(dir);
  }
}
