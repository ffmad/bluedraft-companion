import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const CHECKPOINT_DIR = ".bluedraft-checkpoints";
export const MAX_CHECKPOINTS_PER_PROJECT = 24;

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function parseProgressValue(raw, unit = "") {
  if (!raw) return null;
  if (typeof raw === "object" && raw !== null) {
    const done = Number(raw.done);
    const total = Number(raw.total);
    if (Number.isFinite(done) && Number.isFinite(total) && total > 0 && done >= 0) {
      return {
        done: Math.min(Math.round(done), Math.round(total)),
        total: Math.round(total),
        unit: String(raw.unit || unit || "").trim() || undefined,
      };
    }
    return null;
  }
  const m = String(raw).trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!m) return null;
  const done = Number(m[1]);
  const total = Number(m[2]);
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return null;
  return {
    done: Math.min(done, total),
    total,
    unit: String(unit || "").trim() || undefined,
  };
}

/**
 * Persist an immutable, content-addressed milestone checkpoint inside
 * `<projectDir>/.bluedraft-checkpoints/` independent of user iterations.
 * Deduplicates by SHA-256 and retains the latest MAX_CHECKPOINTS_PER_PROJECT entries.
 */
// Keep the checks with the chronological entry. A filename may be reused
// many times and even the same GLB can be checked with different settings.
function savedProof(dir, hash) {
  const exact = (name) => {
    const report = readJsonSafe(path.join(dir, name));
    return report?.glb_sha256 === hash ? report : null;
  };
  const geoReport = exact("verify_geo.json");
  const texReport = exact("verify_tex.json");
  const dfmReport = exact("dfm_report.json");
  if (!geoReport && !texReport && !dfmReport) return null;
  const { checks, checkScopes } = buildScopedChecks({ geoReport, texReport, dfmReport });
  return { hash, checkScopes, checks };
}

export function recordImmutableCheckpoint(projectDir, sourceFile, meta = {}, existingList = []) {
  if (!sourceFile) return { checkpoint: null, checkpoints: Array.isArray(existingList) ? existingList : [] };
  const absDir = path.resolve(projectDir);
  const absSrc = path.isAbsolute(sourceFile) ? path.resolve(sourceFile) : path.resolve(absDir, sourceFile);
  if (!fs.existsSync(absSrc) || !fs.statSync(absSrc).isFile()) {
    return { checkpoint: null, checkpoints: Array.isArray(existingList) ? existingList : [] };
  }

  const buf = fs.readFileSync(absSrc);
  const hash = crypto.createHash("sha256").update(buf).digest("hex");
  const shortHash = hash.slice(0, 16);
  const ext = path.extname(absSrc).toLowerCase() || ".bin";
  const cpDir = path.join(absDir, CHECKPOINT_DIR);
  fs.mkdirSync(cpDir, { recursive: true });
  const fileName = `${shortHash}${ext}`;
  const destPath = path.join(cpDir, fileName);
  if (!fs.existsSync(destPath)) {
    const tmp = `${destPath}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, destPath);
  }

  const relPath = `${CHECKPOINT_DIR}/${fileName}`;
  const createdAt = meta.createdAt || new Date().toISOString();
  const stage = Number(meta.stage || 3);
  const role = String(meta.role || (ext === ".glb" ? (stage <= 3 ? "geometry" : "look_motion") : "artifact"));
  const seqVal = Number.isFinite(Number(meta.seq)) ? Number(meta.seq) : null;
  const runIdVal = meta.runId || null;

  const list = Array.isArray(existingList) ? existingList.filter((c) => c && c.relPath) : [];
  const prev = list.at(-1) || null;
  // Deduplicate blob storage on disk by SHA-256 above, while preserving ordered chronological
  // checkpoint history (including A -> B -> A reverts!). Only collapse an immediate identical repeat.
  const proof = ext === ".glb" ? savedProof(absDir, hash) : null;
  const isImmediateDuplicate =
    prev &&
    prev.hash === hash &&
    prev.stage === stage &&
    prev.role === role &&
    JSON.stringify(prev.proof ?? null) === JSON.stringify(proof) &&
    (prev.runId || null) === runIdVal;

  const record = {
    id: `cp_${shortHash}_${stage}_${seqVal ?? list.length + 1}`,
    stage,
    role,
    relPath,
    sourceName: path.basename(absSrc),
    proof,
    hash,
    sizeKb: Math.round((buf.length / 1024) * 10) / 10,
    createdAt,
    runId: runIdVal,
    seq: seqVal,
    label: String(meta.label || path.basename(absSrc)),
    registration: meta.registration || null,
  };

  if (isImmediateDuplicate) {
    list[list.length - 1] = { ...prev, ...record, id: prev.id };
  } else {
    list.push(record);
  }

  // Retain most recent MAX_CHECKPOINTS_PER_PROJECT checkpoints and prune unreferenced blobs.
  const retained = list.slice(-MAX_CHECKPOINTS_PER_PROJECT);
  const keepNames = new Set(retained.map((c) => path.basename(c.relPath)));
  try {
    for (const f of fs.readdirSync(cpDir)) {
      if (!keepNames.has(f) && !f.endsWith(".tmp")) {
        try {
          fs.unlinkSync(path.join(cpDir, f));
        } catch {
          // ignore best-effort GC
        }
      }
    }
  } catch {
    // ignore
  }

  return { checkpoint: record, checkpoints: retained };
}

export function hydrateCheckpoints(projectId, projectDir, rawList = []) {
  if (!Array.isArray(rawList) || !rawList.length) return [];
  const absDir = path.resolve(projectDir);
  const out = [];
  for (const cp of rawList) {
    if (!cp || typeof cp !== "object" || !cp.relPath) continue;
    const full = path.resolve(absDir, cp.relPath);
    if (!full.startsWith(absDir + path.sep) || !fs.existsSync(full)) continue;
    const url = `/api/file/${encodeURIComponent(projectId)}/${String(cp.relPath)
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
    out.push({ ...cp, url });
  }
  return out;
}

/**
 * Parse trace_*.json registration records so Stage 1 only overlays contours
 * when calibrated orthographic dimensions & view metadata actually exist.
 */
export function buildTraceRegistrations(projectDir, files, refs, traces, projectId) {
  const out = [];
  const assigned = files.includes("reference-intent.json");
  const brief = assigned && readJsonSafe(path.join(projectDir,"reference-intent.json"));
  const traceJsonFiles = files.filter((f) => /^trace_.*\.json$/i.test(f)).sort();
  for (const jf of traceJsonFiles) {
    const data = readJsonSafe(path.join(projectDir, jf));
    if (!data || typeof data !== "object") continue;
    // A label alone is not a calibration. Ambiguous or missing subject matches
    // must not overlay a different object, even if it has the same camera angle.
    if (assigned && !["front","side","back","top","bottom"].includes(data.view)) continue;
    const view = String(data.view || jf.replace(/^trace_/i, "").replace(/\.json$/i, "")).toLowerCase();
    const width = Number(data.width);
    const height = Number(data.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;

    const roles = Array.isArray(brief?.references) ? brief.references.filter(r =>
      r?.view === view && r.subject && r.subject !== "unknown" && (!data.subject || data.subject === r.subject)) : [];
    const matchedRef = assigned ? (roles.length === 1 && refs.find(r => r.name === roles[0].file)) :
      refs.find((r) => r.key === `ref_${view}` || r.key === view || r.key.includes(view)) || null;
    if (assigned && !matchedRef) continue;
    const matchedOverlay =
      traces.find((t) => t.key === view || t.key.includes(view)) || null;

    out.push({
      id: jf.replace(/\.json$/i, ""),
      view,
      units: String(data.units || "mm"),
      width,
      height,
      depth: Number.isFinite(Number(data.depth)) ? Number(data.depth) : null,
      aspect: Number.isFinite(Number(data.aspect_w_over_h)) ? Number(data.aspect_w_over_h) : width / height,
      partingSeamY: Number.isFinite(Number(data.parting_seam_y)) ? Number(data.parting_seam_y) : null,
      cornerRadius: Number.isFinite(Number(data.estimated_corner_radius))
        ? Number(data.estimated_corner_radius)
        : null,
      features: Array.isArray(data.features) ? data.features : [],
      contourPts: Array.isArray(data.contour_pts) ? data.contour_pts : [],
      refUrl: matchedRef?.url || null,
      overlayUrl: matchedOverlay?.url || null,
      jsonUrl: `/api/file/${encodeURIComponent(projectId)}/${encodeURIComponent(jf)}`,
      registered: true,
    });
  }
  return out;
}

const DEBUG_RENDER_RE = /(?:^|[_-])(?:qa|proof|clay-review|clay-residuals|webgpu|webgl2|4state|debug|contact|strip)(?:[_-]|$)/i;
const SHEET_RENDER_RE = /(?:4view|sheet|grid|quad|showcase|compare)/i;

/**
 * Curate Stage 5 renders cleanly: tag debug QA captures separately from hero renders,
 * and flag stale cross-iteration render filenames (e.g. `_v2_` render sitting in V3).
 */
export function classifyRenders(renders, iteration) {
  const iterNum = iteration && typeof iteration === "object" ? Number(iteration.number) : null;
  return renders.map((r) => {
    const key = String(r.key || "").toLowerCase();
    const isDebug = DEBUG_RENDER_RE.test(key);
    const isSheet = !isDebug && SHEET_RENDER_RE.test(key);
    const kind = isDebug ? "debug" : isSheet ? "sheet" : "hero";
    let lineageWarning = null;
    if (iterNum && iterNum > 1) {
      const vm = key.match(/(?:^|[_-])v(\d+)(?:[_-]|$)/i);
      if (vm && Number(vm[1]) !== iterNum) {
        lineageWarning = `Named v${vm[1]} inside V${iterNum}`;
      }
    }
    return { ...r, kind, lineageWarning };
  });
}

function roundNum(v, digits = 2) {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/**
 * Aggregate all verification scopes cleanly so a Texture STRICT PASS
 * never hides DFM P1 advisories, Geometry P0 blockers, or ECAD DRC issues.
 */
export function buildScopedChecks({ blueprint, geoReport, dfmReport, texReport, ecad, diffs }) {
  const checks = [];
  const scopes = {
    blueprint: { scope: "blueprint", label: "Blueprint", status: "none", p0: 0, p1: 0, total: 0, headline: "No blueprint" },
    geo: { scope: "geo", label: "Geometry", status: "none", p0: 0, p1: 0, total: 0, headline: "Not run" },
    dfm: { scope: "dfm", label: "DFM", status: "none", p0: 0, p1: 0, total: 0, headline: "Not run" },
    tex: { scope: "tex", label: "Texture", status: "none", p0: 0, p1: 0, total: 0, headline: "Not run" },
    ecad: { scope: "ecad", label: "ECAD", status: "none", p0: 0, p1: 0, total: 0, headline: "None" },
  };

  // 1. Blueprint constraints (distinguish unchecked 0-constraint blueprints from verified constraints!)
  if (blueprint) {
    const cons = Array.isArray(blueprint.constraints) ? blueprint.constraints : [];
    const failed = cons.filter((c) => !c.passed);
    scopes.blueprint.total = cons.length;
    scopes.blueprint.p0 = failed.length;
    scopes.blueprint.status = failed.length > 0 ? "fail" : cons.length > 0 ? "pass" : "info";
    scopes.blueprint.headline =
      cons.length > 0
        ? failed.length > 0
          ? `${failed.length}/${cons.length} failed`
          : `${cons.length}/${cons.length} passed`
        : `${blueprint.parts?.length || 0} parts · 0 constraints`;

    for (const c of cons) {
      checks.push({
        id: `bp_c_${c.index}`,
        scope: "blueprint",
        severity: c.passed ? "pass" : "fail",
        code: c.kind || "constraint",
        title: c.summary || c.kind || "Constraint",
        partId: null,
        location: null,
        measured: c.margin != null ? `${roundNum(c.margin, 2)} ${blueprint.units || "mm"}` : null,
        threshold: "≥ 0",
        unit: blueprint.units || "mm",
        detail: c.detail || c.summary || "",
        suggestion: c.suggestion || null,
      });
    }
    if (blueprint.mass_balance) {
      const mb = blueprint.mass_balance;
      checks.push({
        id: "bp_mass_balance",
        scope: "blueprint",
        severity: mb.stable ? "pass" : "advisory",
        code: "mass_balance",
        title: "Center of mass stability",
        partId: null,
        location: Array.isArray(mb.com_closed) ? mb.com_closed : null,
        measured: `${roundNum(mb.closed_margin, 2)} ${blueprint.units || "mm"}`,
        threshold: "> 0",
        unit: blueprint.units || "mm",
        detail: `Total mass ${roundNum(mb.total_mass_g, 1)} g · closed margin ${roundNum(mb.closed_margin, 2)} ${blueprint.units || "mm"}`,
        suggestion: null,
      });
    }
  }

  // 2. Geometry verification (`verify_geo.json`) + Edge Diffs
  if (geoReport) {
    const p0 = Number(geoReport.p0_count || 0);
    const p1 = Number(geoReport.p1_count || 0);
    scopes.geo.p0 = p0;
    scopes.geo.p1 = p1;
    scopes.geo.total = (geoReport.defects?.length || 0) + (geoReport.sweep_checks?.length || 0) + 1;
    scopes.geo.status = !geoReport.passed || p0 > 0 ? "fail" : p1 > 0 ? "advisory" : "pass";
    scopes.geo.headline =
      p0 > 0
        ? `${p0} P0 blocker${p0 === 1 ? "" : "s"}`
        : p1 > 0
          ? `PASS · ${p1} P1`
          : `${geoReport.watertight_meshes}/${geoReport.mesh_count} watertight`;

    checks.push({
      id: "geo_watertight",
      scope: "geo",
      severity: geoReport.watertight_meshes === geoReport.mesh_count ? "pass" : "fail",
      code: "watertight",
      title: "Watertight manifold meshes",
      partId: geoReport.non_watertight_meshes?.[0] || null,
      location: null,
      measured: `${geoReport.watertight_meshes}/${geoReport.mesh_count}`,
      threshold: `${geoReport.mesh_count}/${geoReport.mesh_count}`,
      unit: "meshes",
      detail: `${geoReport.total_tris?.toLocaleString?.() || geoReport.total_tris || 0} tris across ${geoReport.mesh_count} meshes`,
      suggestion: geoReport.non_watertight_meshes?.length
        ? `Seal open edges on ${geoReport.non_watertight_meshes.slice(0, 3).join(", ")}`
        : null,
    });

    for (const sw of geoReport.sweep_checks || []) {
      checks.push({
        id: `geo_sweep_${sw.joint_id}`,
        scope: "geo",
        severity: sw.passed ? "pass" : "fail",
        code: "sweep_clearance",
        title: `Joint sweep · ${sw.joint_id}`,
        partId: sw.first_collision_pair?.[0] || null,
        location: sw.first_collision_point || null,
        measured: sw.passed ? `${sw.steps} steps clear` : `Collision @ ${sw.first_collision_state}`,
        threshold: "0 collisions",
        unit: "steps",
        detail: sw.passed
          ? `Swept ${sw.moving_meshes} moving vs ${sw.obstacle_meshes} obstacle meshes cleanly`
          : `Interference between ${(sw.first_collision_pair || []).join(" and ")}`,
        suggestion: null,
      });
    }

    for (let i = 0; i < (geoReport.defects || []).length; i++) {
      const d = geoReport.defects[i];
      checks.push({
        id: `geo_def_${i}`,
        scope: "geo",
        severity: String(d.severity).toUpperCase() === "P0" ? "fail" : "advisory",
        code: d.category || "geo_defect",
        title: d.part ? `${d.part} · ${d.category || "Geometry"}` : d.category || "Geometry defect",
        partId: d.part || null,
        location: Array.isArray(d.location) ? d.location : null,
        measured: d.severity || "P1",
        threshold: "0 P0",
        unit: geoReport.units || "mm",
        detail: d.message || "",
        suggestion: d.suggestion || null,
      });
    }
  }

  for (const diff of diffs || []) {
    if (!diff.report) continue;
    const iou = Number(diff.report.silhouette_iou);
    const passed = Boolean(diff.report.passed ?? (Number.isFinite(iou) && iou >= 0.85));
    checks.push({
      id: `diff_${diff.id}`,
      scope: "geo",
      severity: passed ? "pass" : "advisory",
      code: "silhouette_diff",
      title: `Silhouette diff · ${diff.label}`,
      partId: null,
      location: null,
      measured: Number.isFinite(iou) ? `IoU ${roundNum(iou, 3)}` : null,
      threshold: "≥ 0.850",
      unit: "IoU",
      detail: `Edge F1 (2px) ${roundNum(diff.report.edge_f1_2px, 3) ?? "—"} · Chamfer ${roundNum(diff.report.chamfer_px, 2) ?? "—"} px`,
      suggestion: passed ? null : `Inspect ${diff.label} Red/Blue edge overlay for silhouette drift`,
    });
  }

  // 3. DFM manufacturability (`dfm_report.json`) — strictly distinct from Texture STRICT PASS!
  if (dfmReport && Array.isArray(dfmReport.parts)) {
    const minWallThresh = Number(dfmReport.thresholds?.min_wall_mm ?? 1.2);
    const dfmDefects = Array.isArray(dfmReport.defects) ? dfmReport.defects : [];
    let p0 = Number(dfmReport.p0_count ?? 0);
    let p1 = Number(dfmReport.p1_count ?? 0);

    // Legacy reports can supply metrics only. Never override an explicit solver verdict.
    const recordedParts = new Set();
    const splitPartIds = (raw) =>
      String(raw || "")
        .split(/\s*(?:<->|↔|->|,|;|\+|\|)\s*/g)
        .map((s) => s.trim())
        .filter(Boolean);
    for (let i = 0; i < dfmDefects.length; i++) {
      const d = dfmDefects[i];
      const sev = String(d.severity || "P1").toUpperCase();
      const pid = d.part || d.mesh_name || null;
      const partIds = splitPartIds(pid);
      for (const tok of partIds) recordedParts.add(tok.toLowerCase());
      const partRec =
        partIds.length === 1
          ? dfmReport.parts.find(
              (p) =>
                p.blueprint_part?.toLowerCase() === partIds[0].toLowerCase() ||
                p.mesh_name?.toLowerCase() === partIds[0].toLowerCase(),
            )
          : null;
      const loc = Array.isArray(d.location)
        ? d.location
        : Array.isArray(d.location_mm)
          ? d.location_mm
          : Array.isArray(partRec?.thinnest_point_mm)
            ? partRec.thinnest_point_mm
            : null;
      const fmtMm = (val) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return String(val);
        return Math.abs(n - Number(n.toFixed(2))) > 1e-4 ? `${n.toFixed(3)} mm` : `${n.toFixed(2)} mm`;
      };
      const measuredVal =
        typeof d.measured === "number" && Number.isFinite(d.measured)
          ? fmtMm(d.measured)
          : d.measured != null && String(d.measured).trim() !== ""
            ? String(d.measured)
            : partRec?.min_wall_mm != null
              ? fmtMm(partRec.min_wall_mm)
              : sev;
      const thresholdVal =
        d.expected != null && String(d.expected).trim() !== ""
          ? String(d.expected).replace(/<=/g, "≤").replace(/>=/g, "≥")
          : `≥ ${minWallThresh} mm`;
      checks.push({
        id: `dfm_def_${i}`,
        scope: "dfm",
        severity: sev === "P0" ? "fail" : "advisory",
        code: d.category || "dfm",
        title: pid ? `${pid} · ${d.category || "DFM"}` : d.category || "DFM advisory",
        partId: pid,
        partIds,
        location: loc,
        measured: measuredVal,
        threshold: thresholdVal,
        unit: "mm",
        detail: d.message || "",
        suggestion: d.suggestion || null,
      });
    }

    const estimate = !Array.isArray(dfmReport.defects) && dfmReport.passed == null &&
      dfmReport.p0_count == null && dfmReport.p1_count == null;
    if (estimate) {
      let thinCount = 0;
      for (const p of dfmReport.parts) {
        const pid = p.blueprint_part || p.mesh_name;
        if (!pid || recordedParts.has(pid.toLowerCase())) continue;
        if (Number.isFinite(p.min_wall_mm) && p.min_wall_mm < minWallThresh) {
          thinCount++;
          checks.push({
            id: `dfm_wall_${pid}`,
            scope: "dfm",
            severity: "advisory",
            code: "thin_wall",
            title: `${pid} · Wall thickness (viewer estimate)`,
            partId: pid,
            location: Array.isArray(p.thinnest_point_mm) ? p.thinnest_point_mm : null,
            measured: `${roundNum(p.min_wall_mm, 2)} mm`,
            threshold: `≥ ${minWallThresh} mm (${dfmReport.process || "fdm"})`,
            unit: "mm",
            detail: `Min wall ${roundNum(p.min_wall_mm, 2)} mm (median ${roundNum(p.median_wall_mm, 2)} mm, ${roundNum(p.thin_wall_area_pct, 1)}% thin area, overhang ${roundNum(p.standing_overhang_pct, 1)}%)`,
            suggestion: `Increase minimum wall above ${minWallThresh} mm or mark as injection/CNC hardware`,
          });
        }
      }
      if (p1 === 0 && thinCount > 0) p1 = thinCount;
    }

    const parts = Array.isArray(blueprint?.parts) ? blueprint.parts : [];
    const excluded = new Set(dfmReport.excluded_parts || []);
    for (const p of parts) {
      if (p.role === "non_manufactured" && p.detail_level !== "expanded") excluded.add(p.id);
    }
    const eligible = new Set(parts.filter(p => p.detail_level !== "expanded" && !excluded.has(p.id)).map(p => p.id));
    const inspected = new Set(dfmReport.parts.map(p => p.blueprint_part || p.mesh_name).filter(Boolean));
    const uncheckedParts = [...eligible].filter(id => !inspected.has(id)).length;
    const procLabel = (dfmReport.process || "dfm") + (estimate ? ", viewer estimate" : "");
    scopes.dfm.p0 = p0;
    scopes.dfm.p1 = p1;
    scopes.dfm.total = inspected.size;
    scopes.dfm.unchecked = uncheckedParts;
    scopes.dfm.excluded = excluded.size;
    scopes.dfm.status = p0 > 0 || dfmReport.passed === false ? "fail" : p1 > 0 ? "advisory" :
      inspected.size && !uncheckedParts && !estimate ? "pass" : "info";
    const uncheckedSuffix = (uncheckedParts ? ` · ${uncheckedParts} unchecked` : "") +
      (excluded.size ? ` · ${excluded.size} excluded` : "");
    scopes.dfm.headline =
      dfmReport.passed === false && !p0 ? "Manufacturing check failed" + uncheckedSuffix :
      p0 > 0
        ? `${p0} P0 · ${p1} P1 (${procLabel})${uncheckedSuffix}`
        : p1 > 0
          ? `${p1} P1 advisor${p1 === 1 ? "y" : "ies"} (${procLabel})${uncheckedSuffix}`
          : `${inspected.size} checked (${procLabel})${uncheckedSuffix}`;
  }

  // 4. Texture & Material verification (`verify_tex.json`)
  if (texReport) {
    const p0 = Number(texReport.p0_count || 0);
    const p1 = Number(texReport.p1_count || 0);
    scopes.tex.p0 = p0;
    scopes.tex.p1 = p1;
    scopes.tex.total = (texReport.defects?.length || 0) + 1;
    scopes.tex.status = !texReport.passed || p0 > 0 ? "fail" : p1 > 0 ? "advisory" : "pass";
    scopes.tex.headline =
      p0 > 0
        ? `${p0} P0 tex blocker${p0 === 1 ? "" : "s"}`
        : p1 > 0
          ? `TEX PASS · ${p1} P1`
          : `TEX PASS · ${texReport.draw_calls} draws`;

    checks.push({
      id: "tex_budget",
      scope: "tex",
      severity: texReport.passed ? "pass" : "fail",
      code: "tex_budget",
      title: "PBR textures & texel density",
      partId: null,
      location: null,
      measured: `${roundNum(texReport.texel_density_ratio, 2)}× ratio · ${roundNum(texReport.estimated_vram_mb, 1)} MB`,
      threshold: "Normal maps valid · 0 P0",
      unit: "ratio",
      detail: `${texReport.draw_calls} draw calls · ${texReport.texture_count} textures · density ${roundNum(texReport.texel_density_min, 1)}–${roundNum(texReport.texel_density_max, 1)} px/${texReport.units || "mm"}`,
      suggestion: null,
    });

    for (let i = 0; i < (texReport.defects || []).length; i++) {
      const d = texReport.defects[i];
      checks.push({
        id: `tex_def_${i}`,
        scope: "tex",
        severity: String(d.severity).toUpperCase() === "P0" ? "fail" : "advisory",
        code: d.category || "tex_defect",
        title: d.part ? `${d.part} · ${d.category || "Texture"}` : d.category || "Texture finding",
        partId: d.part || null,
        location: Array.isArray(d.location) ? d.location : null,
        measured: d.severity || "P1",
        threshold: "0 P0",
        unit: texReport.units || "mm",
        detail: d.message || "",
        suggestion: d.suggestion || null,
      });
    }
  }

  // 5. ECAD verification (`ecad_report.json` / `pcb_constraints.json`)
  if (ecad?.report?.boards?.length) {
    const boards = ecad.report.boards;
    const drc = boards.reduce((s, b) => s + (b.drc_errors || 0) + (b.shorts_count || 0) + (b.unconnected_items || 0), 0);
    const warns = boards.reduce((s, b) => s + (b.drc_warnings || 0) + (b.erc_warnings || 0), 0);
    const anyBoardFailed = boards.some((b) => b.passed === false);
    scopes.ecad.p0 = drc;
    scopes.ecad.p1 = warns;
    scopes.ecad.total = boards.length;
    scopes.ecad.status = drc > 0 || !ecad.report.passed || anyBoardFailed ? "fail" : warns > 0 ? "advisory" : "pass";
    scopes.ecad.headline =
      drc > 0
        ? `${drc} DRC/net error${drc === 1 ? "" : "s"}`
        : anyBoardFailed || !ecad.report.passed
          ? `DRC failed (${boards.filter((b) => b.passed === false).length || 1} board)`
          : `${boards.length} board${boards.length === 1 ? "" : "s"} · 0 DRC`;

    for (const b of boards) {
      const boardErrors = (b.drc_errors || 0) + (b.shorts_count || 0) + (b.unconnected_items || 0);
      const boardWarns = (b.drc_warnings || 0) + (b.erc_warnings || 0);
      const boardSeverity = !b.passed || boardErrors > 0 ? "fail" : boardWarns > 0 ? "advisory" : "pass";
      checks.push({
        id: `ecad_${b.board_id}`,
        scope: "ecad",
        severity: boardSeverity,
        code: "ecad_drc",
        title: `${b.label || b.board_id} · KiCad DRC`,
        partId: b.board_id,
        location: null,
        measured: `${b.drc_errors || 0} DRC · ${b.shorts_count || 0} shorts · ${b.unconnected_items || 0} unconn`,
        threshold: "0 DRC / 0 shorts",
        unit: "errors",
        detail: `${b.component_count || 0} components · ${b.track_count || 0} tracks · ${b.via_count || 0} vias`,
        suggestion: null,
      });
    }
  } else if (ecad?.constraints?.boards?.length) {
    // PCB contract without a KiCad DRC report is informational — NEVER mark as verified pass!
    scopes.ecad.status = "info";
    scopes.ecad.total = ecad.constraints.boards.length;
    scopes.ecad.headline = `${ecad.constraints.boards.length} PCB contract${ecad.constraints.boards.length === 1 ? "" : "s"} · DRC not run`;
  }

  return { checks, checkScopes: scopes };
}

/**
 * Enrich Russian-doll subassemblies (`sub/*`) with blueprint metadata and parent part linkages.
 * Also fixes false "assembled" states: a child GLB only counts as assembled when the root
 * blueprint references it or a non-debug assembled/baked root GLB exists alongside matching parts.
 */
export function enrichSubParts(projectDir, subParts, blueprint, glbs) {
  const rootGlbs = glbs.filter((g) => !g.name.startsWith("sub/") && g.name !== "layout.glb");
  const hasRealRootAssembly = rootGlbs.some((g) =>
    /(?:^|[._-])(?:assembled|baked|animated|raw)(?=[._-])/i.test(g.name),
  );
  const bpParts = Array.isArray(blueprint?.parts) ? blueprint.parts : [];

  return subParts.map((sp) => {
    const idLow = sp.id.toLowerCase();
    let label = sp.id
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    let childPartCount = null;
    let hasSculta = false;
    let sizeKb = null;

    const tomlPath = path.join(projectDir, "sub", `${sp.id}.bp.toml`);
    if (fs.existsSync(tomlPath)) {
      try {
        const txt = fs.readFileSync(tomlPath, "utf8");
        const nm = txt.match(/^\s*name\s*=\s*"([^"]+)"/m);
        if (nm?.[1]) {
          label = nm[1]
            .replace(/[_-]+/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase());
        }
        const matches = txt.match(/^\s*\[\[parts\]\]/gm);
        if (matches) childPartCount = matches.length;
      } catch {
        // ignore
      }
    }
    if (fs.existsSync(path.join(projectDir, "sub", `${sp.id}.sculta`))) {
      hasSculta = true;
    }
    const glbRec = glbs.find((g) => g.name.toLowerCase() === `sub/${idLow}.glb`);
    if (glbRec) sizeKb = glbRec.sizeKb;

    const matchedParts = bpParts.filter((p) => {
      const cb = String(p.child_blueprint || "").toLowerCase();
      const pid = String(p.id || "").toLowerCase();
      const layer = String(p.layer || "").toLowerCase();
      const inst = String(p.instance_path || "").toLowerCase();
      return (
        cb.includes(idLow) ||
        pid === idLow ||
        pid.startsWith(`${idLow}_`) ||
        layer === idLow ||
        inst.includes(idLow)
      );
    });
    const partIds = matchedParts.map((p) => p.id);
    const hasAssembledInRoot = Boolean(sp.hasGlb && hasRealRootAssembly && (partIds.length > 0 || !blueprint));
    const state = hasAssembledInRoot
      ? "assembled"
      : sp.hasGlb
        ? "sculpted"
        : sp.hasBrief
          ? "briefed"
          : "planned";

    return {
      ...sp,
      label,
      partIds,
      partCount: childPartCount ?? (partIds.length || null),
      hasSculta,
      sizeKb,
      hasAssembledInRoot,
      state,
    };
  });
}

/**
 * Compute an honest structured diff between two iterations ("What changed since V<prev>").
 */
export function computeIterationDiff(current, previous) {
  if (!current || !previous) return null;
  const curParts = new Map((current.blueprint?.parts || []).map((p) => [p.id, p]));
  const prevParts = new Map((previous.blueprint?.parts || []).map((p) => [p.id, p]));

  const partsAdded = [];
  const partsRemoved = [];
  const partsChanged = [];

  for (const [id, p] of curParts) {
    const old = prevParts.get(id);
    if (!old) {
      partsAdded.push({ id, label: p.label || id, layer: p.layer, role: p.role, size: p.size });
      continue;
    }
    const sizeDelta = [0, 1, 2].map((i) => roundNum((p.size?.[i] ?? 0) - (old.size?.[i] ?? 0), 2) || 0);
    const posDelta = [0, 1, 2].map((i) => roundNum((p.pos?.[i] ?? 0) - (old.pos?.[i] ?? 0), 2) || 0);
    const maxSizeDiff = Math.max(...sizeDelta.map(Math.abs));
    const maxPosDiff = Math.max(...posDelta.map(Math.abs));
    const materialChanged = (p.material_class || "") !== (old.material_class || "") || (p.color || "") !== (old.color || "");
    const layerChanged = (p.layer || "") !== (old.layer || "");
    if (maxSizeDiff >= 0.05 || maxPosDiff >= 0.05 || materialChanged || layerChanged) {
      partsChanged.push({
        id,
        label: p.label || id,
        sizeDelta,
        posDelta,
        materialChanged,
        layerChanged,
        fromSize: old.size,
        toSize: p.size,
      });
    }
  }
  for (const [id, old] of prevParts) {
    if (!curParts.has(id)) {
      partsRemoved.push({ id, label: old.label || id, layer: old.layer, role: old.role });
    }
  }

  const curJoints = new Map((current.blueprint?.joints || []).map((j) => [j.id, j]));
  const prevJoints = new Map((previous.blueprint?.joints || []).map((j) => [j.id, j]));
  const jointsAdded = [];
  const jointsRemoved = [];
  const jointsChanged = [];
  for (const [id, j] of curJoints) {
    const old = prevJoints.get(id);
    if (!old) {
      jointsAdded.push({ id, label: j.label || id, kind: j.kind });
    } else {
      const curLo = j.range?.[0] ?? j.min;
      const curHi = j.range?.[1] ?? j.max;
      const oldLo = old.range?.[0] ?? old.min;
      const oldHi = old.range?.[1] ?? old.max;
      if (curLo !== oldLo || curHi !== oldHi || j.rest !== old.rest || j.kind !== old.kind) {
        jointsChanged.push({ id, label: j.label || id, from: [oldLo, oldHi], to: [curLo, curHi] });
      }
    }
  }
  for (const [id, old] of prevJoints) {
    if (!curJoints.has(id)) jointsRemoved.push({ id, label: old.label || id });
  }

  const varsChanged = [];
  const curVars = current.blueprint?.vars || {};
  const prevVars = previous.blueprint?.vars || {};
  for (const key of new Set([...Object.keys(curVars), ...Object.keys(prevVars)])) {
    const a = prevVars[key];
    const b = curVars[key];
    if (a !== b) {
      varsChanged.push({ key, from: a ?? null, to: b ?? null });
    }
  }

  const curScopes = current.checkScopes || {};
  const prevScopes = previous.checkScopes || {};
  const scopeDeltas = [];
  for (const key of ["blueprint", "geo", "dfm", "tex", "ecad"]) {
    const a = prevScopes[key];
    const b = curScopes[key];
    if (!a && !b) continue;
    if (a?.status === "none" && b?.status === "none") continue;
    if (a?.status !== b?.status || a?.p0 !== b?.p0 || a?.p1 !== b?.p1 || a?.headline !== b?.headline) {
      scopeDeltas.push({
        scope: key,
        label: b?.label || a?.label || key,
        fromStatus: a?.status || "none",
        toStatus: b?.status || "none",
        fromHeadline: a?.headline || "—",
        toHeadline: b?.headline || "—",
      });
    }
  }

  const curTris = current.summary?.tris ?? null;
  const prevTris = previous.summary?.tris ?? null;
  const curMass = current.summary?.massG ?? null;
  const prevMass = previous.summary?.massG ?? null;

  const metrics = {
    partsDelta: (current.summary?.parts || 0) - (previous.summary?.parts || 0),
    jointsDelta: (current.summary?.joints || 0) - (previous.summary?.joints || 0),
    trisDelta: curTris != null && prevTris != null ? curTris - prevTris : null,
    massDeltaG: curMass != null && prevMass != null ? roundNum(curMass - prevMass, 1) : null,
    displaysDelta: (current.displayCount || 0) - (previous.displayCount || 0),
    rendersDelta: (current.renders?.length || 0) - (previous.renders?.length || 0),
  };

  const summaryLines = [];
  if (current.iteration && typeof current.iteration === "object" && current.iteration.label) {
    summaryLines.push(current.iteration.label);
  }
  if (partsAdded.length || partsRemoved.length || partsChanged.length) {
    const bits = [];
    if (partsAdded.length) bits.push(`+${partsAdded.length} added`);
    if (partsRemoved.length) bits.push(`-${partsRemoved.length} removed`);
    if (partsChanged.length) bits.push(`${partsChanged.length} modified`);
    summaryLines.push(`Parts: ${bits.join(", ")}`);
  }
  if (jointsAdded.length || jointsRemoved.length || jointsChanged.length) {
    const bits = [];
    if (jointsAdded.length) bits.push(`+${jointsAdded.length} added`);
    if (jointsRemoved.length) bits.push(`-${jointsRemoved.length} removed`);
    if (jointsChanged.length) bits.push(`${jointsChanged.length} tuned`);
    summaryLines.push(`Joints: ${bits.join(", ")}`);
  }
  if (varsChanged.length) {
    summaryLines.push(`${varsChanged.length} parameter${varsChanged.length === 1 ? "" : "s"} updated`);
  }
  if (!summaryLines.length) {
    summaryLines.push("Updated textures, firmware, or renders with the same blueprint structure");
  }

  return {
    fromId: previous.id,
    fromNumber: previous.iteration && typeof previous.iteration === "object" ? previous.iteration.number : 1,
    fromLabel: (previous.iteration && typeof previous.iteration === "object" && previous.iteration.label) || "",
    fromGlbUrl: previous.primaryGlbUrl || previous.glbs?.[0]?.url || null,
    toId: current.id,
    toNumber: current.iteration && typeof current.iteration === "object" ? current.iteration.number : 1,
    toLabel: (current.iteration && typeof current.iteration === "object" && current.iteration.label) || "",
    partsAdded,
    partsRemoved,
    partsChanged,
    jointsAdded,
    jointsRemoved,
    jointsChanged,
    varsChanged: varsChanged.slice(0, 24),
    scopeDeltas,
    metrics,
    summaryLines,
  };
}
