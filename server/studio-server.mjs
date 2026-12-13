import assistant from "./project-assist.cjs";
import projectRunner from "./project-runner.cjs";
import { checkedEdit, createIteration, packSource, withHistory } from "./iterations.mjs";
import { inferIteration, parseIteration, projectSeries, libraryProjects, libraryTree } from "../src/utils/iterations.ts";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { runDoctor } from "./doctor.mjs";
import { checkForUpdates } from "./updates.mjs";
import { DesignBrain, DEFAULT_BRAIN_DIR, slugify } from "./brain.mjs";
import { handleStudioBridgeRequest } from "./studio-bridge.mjs";
import {
  CHECKPOINT_DIR,
  parseProgressValue,
  recordImmutableCheckpoint,
  hydrateCheckpoints,
  buildTraceRegistrations,
  classifyRenders,
  buildScopedChecks,
  enrichSubParts,
  computeIterationDiff,
} from "./creation-v2.mjs";

const blueDraftBin = process.env.BLUEDRAFT_BIN || "bluedraft";
const execFileAsync = promisify(execFile);
const gzipAsync = promisify(zlib.gzip);
const brotliAsync = promisify(zlib.brotliCompress);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.resolve(process.env.BD_COMPANION_DIST || path.join(REPO_ROOT, "dist"));
const WEB_OPTIMIZER_PY = path.join(__dirname, "web-optimizer.py");
const WEB_CACHE_DIR = path.join(os.tmpdir(), "bluedraft-companion-web-cache");
export const LIVE_DIR = path.join(REPO_ROOT, "live");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".toml": "text/plain; charset=utf-8",
  ".sculta": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".csv": "text/csv; charset=utf-8",
  ".step": "application/step",
  ".stp": "application/step",
  ".tsx": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".kicad_pcb": "text/plain; charset=utf-8",
  ".kicad_sch": "text/plain; charset=utf-8",
};

const IMAGE_RE = /\.(png|jpg|jpeg|webp)$/i;
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "target",
  "__pycache__",
  "refs",
  "decals",
  "renders",
  "preview",
  "preview_v3",
  ".venv",
  "ecad",
  ".tscircuit",
  CHECKPOINT_DIR,
]);

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function hasImagesInDir(dir) {
  if (!fs.existsSync(dir)) return false;
  try {
    return fs.readdirSync(dir).some((f) => IMAGE_RE.test(f));
  } catch {
    return false;
  }
}

/**
 * Recursively discover all BlueDraft project directories under the given roots.
 * Supports Stage-0 live builds: qualifies as soon as a folder holds `live_stage.json`,
 * `blueprint.json`, `*.bp.toml`, `plan_*.json`, `trace_*.json`, `*.glb`, or `refs/<images>`.
 */
export function discoverProjects(roots, brain = null, liveDir = LIVE_DIR) {
  const found = [];
  const seenDirs = new Set();

  function walk(dir, depth, rootAbs, rootWorkspace) {
    if (depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const files = entries.filter((e) => e.isFile()).map((e) => e.name);
    const hasBlueprintJson = files.includes("blueprint.json");
    const tomlCandidates = files
      .filter((f) => f.endsWith(".bp.toml"))
      .sort((a, b) => {
        const score = (f) => (/^starter_/i.test(f) ? 2 : 0);
        return score(a) - score(b) || a.localeCompare(b);
      });
    const tomlFile = tomlCandidates[0] || null;
    const hasLiveStage = files.includes("live_stage.json");
    const hasEarlyStageArtifacts =
      hasLiveStage ||
      files.some((f) => /^(plan_|trace_).*\.json$/i.test(f)) ||
      files.some((f) => f.endsWith(".glb")) ||
      hasImagesInDir(path.join(dir, "refs"));

    // Don't treat a container root (`samples/` or `live/`) itself as a leaf project unless it directly has a blueprint
    const isRootContainer = depth === 0 && (path.basename(dir) === "samples" || path.basename(dir) === "live");
    const isProjectDir =
      !isRootContainer && (hasBlueprintJson || Boolean(tomlFile) || hasEarlyStageArtifacts);

    if (isProjectDir) {
      const abs = path.resolve(dir);
      if (!seenDirs.has(abs)) {
        seenDirs.add(abs);
        found.push({ dir: abs, tomlFile, hasBlueprintJson, rootAbs, rootWorkspace });
      }
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (SKIP_DIRS.has(e.name) || e.name.startsWith("preview")) continue;
      if (isProjectDir && ["sub", "children", "rooms", "parts"].includes(e.name)) {
        continue;
      }
      walk(path.join(dir, e.name), depth + 1, rootAbs, rootWorkspace);
    }
  }

  for (const r of roots) {
    const rawDir = typeof r === "string" ? r : r.dir;
    const ws = typeof r === "string" ? slugify(path.basename(path.resolve(rawDir))) : slugify(r.workspace);
    const abs = path.resolve(rawDir);
    if (fs.existsSync(abs)) {
      walk(abs, 0, abs, ws);
    }
  }

  const usedIds = new Set();
  let localSolverReady;
  const manifests = found.map((item) => {
    const bpJsonPath = path.join(item.dir, "blueprint.json");
    let bp = item.hasBlueprintJson ? readJsonSafe(bpJsonPath) : null;
    if (!bp && item.tomlFile && localSolverReady !== false) {
      try {
        if (localSolverReady === undefined) {
          localSolverReady = false;
          projectRunner.cliVersion(blueDraftBin);
          localSolverReady = true;
        }
        const out = execFileSync(blueDraftBin, ["solve", path.join(item.dir, item.tomlFile)], {
          encoding: "utf8",
          timeout: 4000,
          stdio: ["ignore", "pipe", "ignore"],
        });
        bp = JSON.parse(out);
      } catch {
        bp = null;
      }
    }

    if (bp && !Array.isArray(bp.parts)) {
      bp = Array.isArray(bp.root?.parts) ? bp.root : null;
    }
    const liveStageRaw = readJsonSafe(path.join(item.dir, "live_stage.json"));
    const baseName = bp?.name || liveStageRaw?.name || path.basename(item.dir);
    // Keep ID stable across Stage 0 -> Stage 7 for live builds (anchored to directory slug)
    const idSeed = item.rootWorkspace === "live" ? path.basename(item.dir) : baseName;
    let id = slugify(idSeed);
    let n = 2;
    while (usedIds.has(id)) {
      id = `${slugify(idSeed)}-${n++}`;
    }
    usedIds.add(id);

    const localMeta = readJsonSafe(path.join(item.dir, "bluedraft.meta.json"));
    const recorded = readJsonSafe(path.join(item.dir, "iteration.json"));
    const brainMeta = brain ? brain.getClassification(item.dir) || brain.getClassification(id) : null;

    const relFromRoot = path.relative(item.rootAbs, item.dir).replace(/\\/g, "/");
    const relSegs = relFromRoot
      .split("/")
      .filter((s) => s && s !== ".")
      .slice(0, -1);

    const workspace = slugify(
      brainMeta?.workspace || localMeta?.workspace || recorded?.workspace || item.rootWorkspace || "samples"
    );
    const taxonomy =
      brainMeta?.taxonomy && brainMeta.taxonomy.length > 0
        ? brainMeta.taxonomy
        : localMeta?.taxonomy && localMeta.taxonomy.length > 0
          ? localMeta.taxonomy
          : Array.isArray(recorded?.taxonomy) ? recorded.taxonomy : relSegs.length > 0
            ? relSegs
            : [bp?.category || "live"];
    const order =
      typeof brainMeta?.order === "number"
        ? brainMeta.order
        : typeof localMeta?.order === "number"
          ? localMeta.order
          : workspace === "live"
            ? 1
            : 100;
    const tags = [
      ...new Set([...(localMeta?.tags || []), ...(brainMeta?.tags || [])].map(String).filter(Boolean)),
    ];
    const displayName = brainMeta?.displayName || localMeta?.displayName || null;
    const pinned = Boolean(brainMeta?.pinned ?? localMeta?.pinned ?? false);
    const archived = Boolean(brainMeta?.archived ?? localMeta?.archived ?? false);
    const notes = brainMeta?.notes ?? localMeta?.notes ?? "";

    return buildProjectManifest(id, item.dir, bp, item.tomlFile, liveStageRaw, {
      workspace,
      taxonomy,
      order,
      tags,
      displayName,
      pinned,
      archived,
      notes,
      iteration: parseIteration(recorded ?? localMeta?.iteration ?? liveStageRaw?.iteration) ??
        inferIteration({ dir: item.dir, canDelete: item.rootWorkspace === "live" || item.dir.startsWith(path.resolve(liveDir) + path.sep), displayName: localMeta?.displayName || displayName }),
      liveDir,
    });
  });

  manifests.sort(
    (a, b) =>
      (a.pipeline?.active ? 0 : 1) - (b.pipeline?.active ? 0 : 1) ||
      (a.pinned ? 0 : 1) - (b.pinned ? 0 : 1) ||
      a.workspace.localeCompare(b.workspace) ||
      a.taxonomy.join("/").localeCompare(b.taxonomy.join("/")) ||
      a.order - b.order ||
      a.name.localeCompare(b.name)
  );
  return manifests;
}

export function buildCatalogTree(projects, workspaces = []) {
  const wsMap = new Map();

  const ensureWorkspaceNode = (wsSlug, wsInfo = null) => {
    if (!wsMap.has(wsSlug)) {
      wsMap.set(wsSlug, {
        kind: "workspace",
        key: `ws:${wsSlug}`,
        name: wsInfo?.name || wsSlug,
        slug: wsSlug,
        rootDir: wsInfo?.rootDir || null,
        status: wsInfo?.status || "ready",
        folders: new Map(),
        projects: [],
      });
    }
    return wsMap.get(wsSlug);
  };

  for (const w of workspaces) {
    ensureWorkspaceNode(w.slug, w);
  }

  for (const p of projects) {
    const wsNode = ensureWorkspaceNode(p.workspace);
    let cursor = wsNode;
    const tax = p.taxonomy || [];
    for (let i = 0; i < tax.length; i++) {
      const seg = tax[i];
      if (!cursor.folders.has(seg)) {
        cursor.folders.set(seg, {
          kind: "folder",
          key: `${cursor.key}/${seg}`,
          name: seg,
          path: tax.slice(0, i + 1),
          folders: new Map(),
          projects: [],
        });
      }
      cursor = cursor.folders.get(seg);
    }
    cursor.projects.push({
      id: p.id,
      name: p.name,
      dir: p.dir,
      workspace: p.workspace,
      taxonomy: p.taxonomy,
      order: p.order,
      tags: p.tags,
      category: p.category,
      thumbnailUrl: p.thumbnailUrl || null,
      summary: p.summary,
      liveActive: Boolean(p.pipeline?.active),
      currentStage: p.pipeline?.currentStage || 0,
    });
  }

  const serializeNode = (node) => {
    const childFolders = Array.from(node.folders.values())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(serializeNode);
    const sortedProjects = [...node.projects].sort(
      (a, b) => (a.liveActive ? 0 : 1) - (b.liveActive ? 0 : 1) || a.order - b.order || a.name.localeCompare(b.name)
    );
    const totalCount =
      sortedProjects.length + childFolders.reduce((acc, f) => acc + f.totalCount, 0);
    return {
      kind: node.kind,
      key: node.key,
      name: node.name,
      slug: node.slug,
      rootDir: node.rootDir,
      status: node.status,
      path: node.path || [],
      totalCount,
      folders: childFolders,
      projects: sortedProjects,
    };
  };

  return Array.from(wsMap.values())
    .sort((a, b) => (a.slug === "live" ? -1 : b.slug === "live" ? 1 : a.name.localeCompare(b.name)))
    .map(serializeNode);
}

function glbTierRank(name) {
  const l = name.toLowerCase();
  if (l.includes("_png.") || l.includes("_qa.")) return 5;
  if (l.includes("baked")) return 0;
  if (l.includes("animated")) return 1;
  if (l.includes("section")) return 2;
  if (l.includes("raw")) return 5;
  if (l.includes("assembled")) return 3;
  if (l.startsWith("sub/")) return 6;
  if (l === "layout.glb") return 7;
  return 3;
}

function isDebugGlbName(name) {
  return /(?:^|[._-])(?:png|qa)(?=\.glb$)/i.test(String(name || ""));
}

const IDLE_GAP_CAP_MS = 15 * 60 * 1000;

function normalizeStageId(rawStage, phase, isLegacy7 = false) {
  const ph = String(phase || "").toLowerCase();
  if (ph.includes("concept") || ph.includes("trace") || ph.includes("plan") || ph.includes("ref") || ph === "design") return 1;
  if (ph.includes("blueprint") || ph.includes("solve") || ph === "layout") return 2;
  if (
    ph.includes("sculpt") ||
    ph.includes("assembl") ||
    ph.includes("geom") ||
    ph.includes("diff") ||
    ph.includes("geo") ||
    ph.includes("dfm") ||
    ph.includes("ecad") ||
    ph.includes("pcb")
  )
    return 3;
  if (
    ph.includes("look") ||
    ph.includes("motion") ||
    ph.includes("bake") ||
    ph.includes("pbr") ||
    ph.includes("decal") ||
    ph.includes("mat") ||
    ph.includes("light") ||
    ph.includes("anim") ||
    ph.includes("sim") ||
    ph.includes("firmware") ||
    ph.includes("rig")
  )
    return 4;
  if (ph.includes("verify") || ph.includes("qa") || ph.includes("final") || ph.includes("render") || ph.includes("publish"))
    return 5;
  const n = Number(rawStage) || 1;
  if (isLegacy7) {
    if (n <= 1) return 1;
    if (n === 2) return 2;
    if (n === 3 || n === 4) return 3;
    if (n === 5 || n === 6) return 4;
    return 5;
  }
  return Math.max(1, Math.min(5, n));
}

function buildPipelineStatus({
  projectId = "",
  projectDir,
  liveStageRaw,
  refs,
  traces,
  planReport,
  blueprint,
  glbs,
  diffs,
  geoReport,
  dfmReport = null,
  texReport,
  renders = [],
  ecad = null,
}) {
  const nonSubGlbs = glbs.filter((g) => !g.name.startsWith("sub/") && g.name !== "layout.glb");
  const cleanGlbs = nonSubGlbs.filter((g) => !isDebugGlbName(g.name));
  const displayGlbs = cleanGlbs.length ? cleanGlbs : nonSubGlbs;

  const hasRefs = refs.length > 0;
  const hasTraceOrPlan = traces.length > 0 || Boolean(planReport);
  const hasBlueprint = Boolean(blueprint && Array.isArray(blueprint.parts));
  const hasAnyGlb = glbs.some((g) => g.name !== "layout.glb");
  const hasRawGlb = displayGlbs.some((g) => /(?:^|[._-])(?:raw|assembled|root)(?=[._-])/i.test(g.name));
  const hasBaked = displayGlbs.some((g) => /(?:^|[._-])baked?(?=[._-])/i.test(g.name));
  const hasAnimated = displayGlbs.some((g) => /(?:^|[._-])animated?(?=[._-])/i.test(g.name));
  const hasDiffOrGeo = diffs.length > 0 || Boolean(geoReport);
  const hasTex = Boolean(texReport);
  const hasEcad = Boolean(ecad?.report || ecad?.constraints);
  const hasLiveSim = Boolean(blueprint?.sim?.displays?.length || blueprint?.sim?.variables?.length);
  const jointCount = blueprint?.joints?.length || 0;
  const seqCount = blueprint?.sequences?.length || 0;
  const curatedRenders = renders.filter((r) => r.kind !== "debug");
  const renderCount = curatedRenders.length || renders.length;
  const dfmP1 = dfmReport
    ? Number(
        dfmReport.p1_count ??
          (Array.isArray(dfmReport.parts)
            ? dfmReport.parts.filter(
                (p) => Number.isFinite(p.min_wall_mm) && p.min_wall_mm < Number(dfmReport.thresholds?.min_wall_mm ?? 1.2),
              ).length
            : 0),
      )
    : 0;

  const geomDetailParts = [];
  if (hasEcad) geomDetailParts.push("PCB");
  if (diffs.length) geomDetailParts.push(`${diffs.length} diff(s)`);
  if (geoReport) geomDetailParts.push(geoReport.passed ? "GEO PASS" : `${geoReport.p0_count} P0`);
  if (dfmP1 > 0) geomDetailParts.push(`${dfmP1} DFM P1`);
  if (!geomDetailParts.length && hasAnyGlb) geomDetailParts.push(`${displayGlbs.length || glbs.length} GLB(s)`);

  const lookDetailParts = [];
  if (hasBaked) lookDetailParts.push("PBR baked");
  if (jointCount > 0) lookDetailParts.push(`${jointCount} joints`);
  if (seqCount > 0) lookDetailParts.push(`${seqCount} seq`);
  if (hasLiveSim) lookDetailParts.push("Live OS");

  const verifyDetailParts = [];
  if (hasTex) verifyDetailParts.push(texReport.passed ? "TEX PASS" : `${texReport.p0_count} P0`);
  if (dfmP1 > 0) verifyDetailParts.push(`${dfmP1} DFM P1`);
  if (renderCount > 0) verifyDetailParts.push(`${renderCount} render(s)`);

  const verifyPassed = hasTex ? Boolean(texReport.passed) : renderCount > 0 && (hasBaked || hasAnimated || Boolean(geoReport?.passed));
  const verifyError = hasTex && !texReport.passed;
  const checkpoints = projectDir ? hydrateCheckpoints(projectId, projectDir, liveStageRaw?.checkpoints) : [];

  const stageDefs = [
    {
      id: 1,
      key: "concept",
      label: "Concept & Trace",
      done: hasRefs || hasTraceOrPlan,
      detail:
        hasRefs || traces.length
          ? [refs.length ? `${refs.length} ref(s)` : "", traces.length ? `${traces.length} trace(s)` : ""]
              .filter(Boolean)
              .join(" · ")
          : planReport
            ? "plan ready"
            : "pending",
    },
    {
      id: 2,
      key: "blueprint",
      label: "Blueprint",
      done: hasBlueprint,
      detail: hasBlueprint ? `${blueprint.parts.length} parts · ${blueprint.passed ? "PASS" : "FAIL"}` : "pending",
    },
    {
      id: 3,
      key: "geometry",
      label: "Geometry",
      done: hasAnyGlb || hasDiffOrGeo,
      error: Boolean(geoReport && !geoReport.passed && !hasBaked && !hasAnimated),
      detail: geomDetailParts.length ? geomDetailParts.join(" · ") : "pending",
    },
    {
      id: 4,
      key: "look_motion",
      label: "Look & Motion",
      done: hasBaked || hasAnimated,
      detail: lookDetailParts.length ? lookDetailParts.join(" · ") : "pending",
    },
    {
      id: 5,
      key: "verify",
      label: "Verify & Renders",
      done: verifyPassed,
      error: verifyError,
      detail: verifyDetailParts.length ? verifyDetailParts.join(" · ") : "pending",
    },
  ];

  const rawEvents = Array.isArray(liveStageRaw?.events) ? liveStageRaw.events : [];
  const isLegacy7 =
    Number(liveStageRaw?.stage ?? liveStageRaw?.current_stage ?? 0) > 5 ||
    rawEvents.some((e) => Number(e?.stage ?? 0) > 5);

  const events = rawEvents
    .filter((e) => e && typeof e === "object")
    .map((e) => ({
      ...e,
      time: typeof e.time === "string" ? e.time : "",
      stage: normalizeStageId(e.stage, e.phase, isLegacy7),
    }))
    .sort((a, b) => (Date.parse(a.time) || 0) - (Date.parse(b.time) || 0));

  const hasReportedStage = liveStageRaw?.stage != null || liveStageRaw?.current_stage != null || Boolean(liveStageRaw?.phase);
  const reportedStage = hasReportedStage
    ? normalizeStageId(liveStageRaw?.stage ?? liveStageRaw?.current_stage, liveStageRaw?.phase, isLegacy7)
    : 0;
  const reportedStatus = String(liveStageRaw?.status || "");
  const isRunning = reportedStatus === "running";
  const isError = reportedStatus === "error";

  // Continuous phase-transition clock:
  // - Starting a new milestone auto-closes any previously open milestone (no lost S1-S3 runs).
  // - Short authoring gaps (<= 15m) between one milestone's finish and the next milestone's event
  //   are credited to the upcoming milestone so stage bars honestly sum to total build time.
  // - Silence >= 15m starts a new session and is excluded from active build time.
  const stageTiming = new Map();
  const ensureRec = (sid, ts) => {
    let rec = stageTiming.get(sid);
    if (!rec) {
      rec = { startMs: ts, elapsedMs: 0, openMs: null, measured: false, finished: null, sawEvent: true };
      stageTiming.set(sid, rec);
    } else {
      rec.sawEvent = true;
    }
    return rec;
  };

  let openStage = null;
  let openMs = null;
  let lastTs = null;
  let sessions = 1;

  for (const ev of events) {
    const ts = Date.parse(ev.time);
    if (!Number.isFinite(ts)) continue;
    const rec = ensureRec(ev.stage, ts);
    const gap = lastTs != null ? Math.max(0, ts - lastTs) : 0;

    if (openStage != null && openMs != null) {
      const openRec = stageTiming.get(openStage);
      if (gap >= IDLE_GAP_CAP_MS) {
        if (openRec && lastTs != null) {
          openRec.elapsedMs += Math.max(0, lastTs - openMs);
          openRec.measured = true;
          openRec.openMs = null;
        }
        openStage = null;
        openMs = null;
        sessions += 1;
      } else if (ev.stage === openStage) {
        if (ev.status === "done" || ev.status === "error") {
          openRec.elapsedMs += Math.max(0, ts - openMs);
          openRec.measured = true;
          openRec.openMs = null;
          openRec.finished = ev.status;
          openStage = null;
          openMs = null;
        }
        lastTs = ts;
        continue;
      } else {
        if (openRec) {
          openRec.elapsedMs += Math.max(0, ts - openMs);
          openRec.measured = true;
          openRec.openMs = null;
          if (!openRec.finished) openRec.finished = "done";
        }
        openStage = null;
        openMs = null;
      }
    } else if (lastTs != null) {
      if (gap >= IDLE_GAP_CAP_MS) {
        sessions += 1;
      } else if (gap > 0 && ev.status !== "running") {
        // Credit a short inter-stage delta ONLY for single-shot done/error markers that lacked
        // an explicit "running" start. Never bill pre-start idle gaps into an explicitly timed run.
        rec.elapsedMs += gap;
        rec.measured = true;
      }
    }

    if (ev.status === "running") {
      openStage = ev.stage;
      openMs = ts;
      rec.openMs = ts;
    } else if (ev.status === "done" || ev.status === "error") {
      rec.finished = ev.status;
    }
    lastTs = ts;
  }

  // If the overall build is no longer running but an open stage never got a final "done", close it cleanly at lastTs.
  if (!isRunning && openStage != null && openMs != null && lastTs != null) {
    const openRec = stageTiming.get(openStage);
    if (openRec) {
      openRec.elapsedMs += Math.max(0, lastTs - openMs);
      openRec.measured = true;
      openRec.openMs = null;
    }
    openStage = null;
    openMs = null;
  }

  // Automatic on-disk birthtime fallback ONLY when live_stage.json has no events,
  // strictly for milestones that actually completed (`done === true`), capped per-step by IDLE_GAP_CAP_MS.
  let fallbackStartMs = NaN;
  let fallbackEndMs = NaN;
  if (events.length === 0 && projectDir && fs.existsSync(projectDir)) {
    const statBirth = (p) => {
      try {
        const st = fs.statSync(p);
        const bt = st.birthtimeMs && st.birthtimeMs > 1_500_000_000_000 ? st.birthtimeMs : st.mtimeMs;
        return Number.isFinite(bt) ? bt : NaN;
      } catch {
        return NaN;
      }
    };
    const stageMaxBirth = new Map();
    const recordBirth = (sid, ts) => {
      if (Number.isNaN(ts)) return;
      if (Number.isNaN(fallbackStartMs) || ts < fallbackStartMs) fallbackStartMs = ts;
      const cur = stageMaxBirth.get(sid);
      if (cur == null || ts > cur) stageMaxBirth.set(sid, ts);
    };
    try {
      const rootFiles = fs.readdirSync(projectDir);
      for (const f of rootFiles) {
        const full = path.join(projectDir, f);
        const ts = statBirth(full);
        if (Number.isNaN(ts)) continue;
        const fl = f.toLowerCase();
        if (fl === "bluedraft.meta.json") {
          if (Number.isNaN(fallbackStartMs) || ts < fallbackStartMs) fallbackStartMs = ts;
        } else if (/^(trace_|plan_).*\.(json|png)$/i.test(fl)) {
          recordBirth(1, ts);
        } else if (fl.endsWith(".bp.toml") || fl === "blueprint.json" || fl === "blueprint_2d.svg" || fl.includes("recursive")) {
          recordBirth(2, ts);
        } else if (
          fl.endsWith(".sculta") ||
          fl.endsWith("_raw.glb") ||
          fl.endsWith("_root.glb") ||
          fl.endsWith("_assembled.glb") ||
          /^diff_.*\.(json|png)$/i.test(fl) ||
          fl === "verify_geo.json" ||
          fl === "geo_verify.json" ||
          fl === "dfm_report.json" ||
          fl === "pcb_constraints.json"
        ) {
          recordBirth(3, ts);
        } else if (fl === "bake_config.json" || fl.endsWith("_baked.glb") || fl.endsWith("_animated.glb")) {
          recordBirth(4, ts);
        } else if (fl === "verify_tex.json" || fl === "tex_verify.json" || fl === "ecad_report.json") {
          recordBirth(5, ts);
        }
      }
      for (const [subName, sid] of [["refs", 1], ["sub", 3], ["decals", 4], ["firmware", 4], ["renders", 5]]) {
        const subPath = path.join(projectDir, subName);
        if (!fs.existsSync(subPath)) continue;
        try {
          for (const f of fs.readdirSync(subPath)) {
            recordBirth(sid, statBirth(path.join(subPath, f)));
          }
        } catch {}
      }
    } catch {}

    if (!Number.isNaN(fallbackStartMs)) {
      let cursorMs = fallbackStartMs;
      const doneById = new Map(stageDefs.map((s) => [s.id, Boolean(s.done)]));
      for (let sid = 1; sid <= 5; sid++) {
        if (!doneById.get(sid)) continue;
        const rawEnd = stageMaxBirth.get(sid);
        if (rawEnd != null && rawEnd > cursorMs) {
          const delta = rawEnd - cursorMs;
          if (delta <= IDLE_GAP_CAP_MS) {
            stageTiming.set(sid, { startMs: cursorMs, doneMs: rawEnd, elapsedMs: delta, measured: false, estimated: true });
            fallbackEndMs = rawEnd;
          }
          cursorMs = rawEnd;
        }
      }
    }
  }

  const allBuiltStages = stageDefs.map((s) => {
    const tInfo = stageTiming.get(s.id);
    let state = s.error ? "error" : s.done ? "done" : "pending";
    if (isRunning && reportedStage === s.id) state = "running";
    else if (isError && reportedStage === s.id) state = "error";
    else if (isRunning && reportedStage > s.id && (s.done || tInfo?.sawEvent)) state = "done";
    if (state === "pending" && tInfo?.finished) state = tInfo.finished;
    if (state === "pending" && tInfo?.sawEvent && !isRunning) state = "done";

    let estimated = false;
    let durationSec = null;
    if (tInfo?.measured) {
      durationSec = Math.round(tInfo.elapsedMs / 1000);
    }
    if (state === "running" && tInfo?.openMs != null) {
      durationSec = Math.max(0, Math.floor((Date.now() - tInfo.openMs + (tInfo.elapsedMs || 0)) / 1000));
    } else if (tInfo?.estimated && state === "done" && tInfo.elapsedMs >= 1000) {
      estimated = true;
      durationSec = Math.round(tInfo.elapsedMs / 1000);
    }
    const stageCheckpoints = checkpoints.filter((c) => c.stage === s.id);
    const stageEvents = events.filter((e) => e.stage === s.id);
    const latestStageEv = stageEvents.at(-1) || null;
    const hasDistinctGlb =
      s.id === 3
        ? hasRawGlb || stageCheckpoints.some((c) => c.relPath.endsWith(".glb"))
        : s.id === 4
          ? hasBaked || hasAnimated || stageCheckpoints.some((c) => c.relPath.endsWith(".glb"))
          : false;
    const provenance = stageCheckpoints.length
      ? "recorded"
      : tInfo?.sawEvent
        ? "recorded"
        : s.done
          ? "saved"
          : "pending";
    return {
      id: s.id,
      key: s.key,
      label: s.label,
      state,
      detail: s.detail !== "pending" ? s.detail : state === "running" ? "In progress…" : state === "done" ? "completed" : state,
      startedAt: tInfo ? new Date(state === "running" ? (tInfo.openMs ?? tInfo.startMs) : tInfo.startMs).toISOString() : null,
      previousSec: state === "running" ? Math.round((tInfo?.elapsedMs || 0) / 1000) : 0,
      estimated,
      durationSec,
      provenance,
      hasDistinctGlb,
      checkpointCount: stageCheckpoints.length,
      progress: parseProgressValue(latestStageEv?.progress) || (state === "running" ? parseProgressValue(liveStageRaw?.progress) : null),
      activePartIds: Array.isArray(latestStageEv?.activePartIds)
        ? latestStageEv.activePartIds
        : state === "running" && Array.isArray(liveStageRaw?.activePartIds)
          ? liveStageRaw.activePartIds
          : [],
      task: latestStageEv?.task || (state === "running" ? liveStageRaw?.task || null : null),
      errorDetail:
        state === "error"
          ? latestStageEv?.errorDetail || liveStageRaw?.errorDetail || (latestStageEv?.message ? { message: latestStageEv.message } : null)
          : null,
      _sawEvent: Boolean(tInfo?.sawEvent),
    };
  });

  // Settled builds show only milestones that actually ran or produced real artifacts (zero empty pending rows!).
  // Live builds and brand-new drafts keep the full 5-milestone roadmap visible.
  const isSettled = !isRunning && (reportedStatus === "done" || hasAnyGlb || hasBlueprint);
  const filteredStages = isSettled
    ? allBuiltStages.filter((s) => s.state !== "pending" || s._sawEvent)
    : allBuiltStages;
  const stages = (filteredStages.length ? filteredStages : allBuiltStages).map(({ _sawEvent, ...rest }) => rest);

  let inferredStage = 0;
  for (const s of stages) {
    if (s.state === "done" || s.state === "error") inferredStage = s.id;
  }
  const currentStage = isRunning || isError
    ? reportedStage || stages[0]?.id || 1
    : stages.some((s) => s.id === reportedStage)
      ? Math.max(inferredStage, reportedStage)
      : inferredStage || stages.at(-1)?.id || 1;

  const firstDated = events.find((e) => Number.isFinite(Date.parse(e.time)));
  const firstEventMs = firstDated ? Date.parse(firstDated.time) : fallbackStartMs;
  const lastEventMs = events.length ? Date.parse(events[events.length - 1].time) : fallbackEndMs;
  const rawUpdatedStr = liveStageRaw?.updatedAt || liveStageRaw?.updated_at || null;
  const updatedMs = rawUpdatedStr ? Math.max(Date.parse(rawUpdatedStr), lastEventMs || 0) : lastEventMs;
  const startedAt = !Number.isNaN(firstEventMs) ? new Date(firstEventMs).toISOString() : null;
  const allDone = stages.length > 0 && stages.every((s) => s.state === "done");
  const completedAt =
    !isRunning && (reportedStatus === "done" || allDone) && !Number.isNaN(lastEventMs)
      ? new Date(events.length && !Number.isNaN(updatedMs) ? updatedMs : lastEventMs).toISOString()
      : null;

  const wallDurationSec =
    !Number.isNaN(firstEventMs) && !Number.isNaN(lastEventMs)
      ? Math.max(0, Math.round(((completedAt ? Date.parse(completedAt) : lastEventMs) - firstEventMs) / 1000))
      : null;

  // Active build time = sum of measured stage durations (excludes multi-hour sleep/idle breaks).
  let activeBaseMs = 0;
  let hasMeasuredAny = false;
  for (const s of stages) {
    const tInfo = stageTiming.get(s.id);
    if (tInfo?.measured) {
      activeBaseMs += tInfo.elapsedMs || 0;
      hasMeasuredAny = true;
    } else if (tInfo?.estimated && s.state === "done" && tInfo.elapsedMs >= 1000) {
      activeBaseMs += tInfo.elapsedMs;
      hasMeasuredAny = true;
    }
  }
  const activeBaseSec = hasMeasuredAny ? Math.round(activeBaseMs / 1000) : isRunning && openMs != null ? 0 : null;
  const totalDurationSec = isRunning && openMs != null
    ? (activeBaseSec ?? 0) + Math.max(0, Math.floor((Date.now() - openMs) / 1000))
    : activeBaseSec ?? (wallDurationSec != null && wallDurationSec > 0 && wallDurationSec <= IDLE_GAP_CAP_MS / 1000 ? wallDurationSec : null);

  const curTiming = stageTiming.get(currentStage);
  const currentStageStartedAt =
    isRunning && openMs != null
      ? new Date(openMs).toISOString()
      : curTiming
        ? new Date(curTiming.openMs ?? curTiming.startMs).toISOString()
        : null;

  const STALE_HEARTBEAT_MS = 3 * 60 * 1000;
  const staleHeartbeat = Boolean(isRunning && Number.isFinite(updatedMs) && Date.now() - updatedMs > STALE_HEARTBEAT_MS);
  const lastGoodCp = [...checkpoints].reverse().find((c) => c.relPath.endsWith(".glb")) || null;
  const lastGoodGlbUrl = lastGoodCp?.url || displayGlbs[0]?.url || null;

  return {
    schemaVersion: liveStageRaw?.schemaVersion || (events.length ? "bluedraft.creation.v1" : "bluedraft.creation.inferred"),
    runId: liveStageRaw?.runId || null,
    active: isRunning,
    staleHeartbeat,
    currentStage,
    status: reportedStatus || (allDone ? "done" : inferredStage > 0 ? "idle" : "idle"),
    phase: liveStageRaw?.phase || stages.find((s) => s.id === currentStage)?.key || "init",
    task: liveStageRaw?.task || null,
    partPath: liveStageRaw?.partPath || null,
    activePartIds: Array.isArray(liveStageRaw?.activePartIds) ? liveStageRaw.activePartIds : [],
    progress: parseProgressValue(liveStageRaw?.progress),
    attempt: Number.isFinite(Number(liveStageRaw?.attempt)) ? Number(liveStageRaw.attempt) : 1,
    producer: liveStageRaw?.producer || null,
    message: liveStageRaw?.message || "",
    errorDetail: isError ? liveStageRaw?.errorDetail || (liveStageRaw?.message ? { message: liveStageRaw.message } : null) : null,
    lastGoodGlbUrl,
    startedAt,
    completedAt,
    currentStageStartedAt,
    activeBaseSec,
    totalDurationSec,
    wallDurationSec,
    sessions: events.length ? sessions : 1,
    updatedAt: rawUpdatedStr,
    estimated: !events.length,
    hasRecordedHistory: events.length > 1 || checkpoints.length > 0,
    hasCheckpoints: checkpoints.length > 0,
    checkpoints,
    events,
    stages,
  };
}

function buildProjectManifest(id, dir, blueprint, tomlFile, liveStageRaw, classification) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);

  // Collect root GLBs + Russian-doll `sub/*.glb` previews
  const rootGlbs = files.filter((f) => f.endsWith(".glb")).map((f) => ({
    name: f,
    rel: f,
    label: f.replace(/\.glb$/, ""),
    full: path.join(dir, f),
  }));

  const subDir = path.join(dir, "sub");
  const subGlbs = [];
  if (fs.existsSync(subDir) && fs.statSync(subDir).isDirectory()) {
    for (const sf of fs.readdirSync(subDir).sort()) {
      if (sf.endsWith(".glb")) {
        subGlbs.push({
          name: `sub/${sf}`,
          rel: `sub/${sf}`,
          label: `sub/${sf.replace(/\.glb$/, "")}`,
          full: path.join(subDir, sf),
        });
      }
    }
  }

  const glbs = [...rootGlbs, ...subGlbs]
    .sort((a, b) => glbTierRank(a.name) - glbTierRank(b.name) || a.name.localeCompare(b.name))
    .map((g) => {
      const st = fs.statSync(g.full);
      return {
        name: g.name,
        label: g.label,
        tier: glbTierRank(g.name),
        mtimeMs: Math.round(st.mtimeMs),
        sizeKb: Math.round((st.size / 1024) * 10) / 10,
        url: `/api/file/${encodeURIComponent(id)}/${g.rel.split("/").map(encodeURIComponent).join("/")}`,
      };
    });

  // Collect reference images in refs/
  const refsDir = path.join(dir, "refs");
  const refs = [];
  if (fs.existsSync(refsDir)) {
    for (const rf of fs.readdirSync(refsDir).sort()) {
      if (IMAGE_RE.test(rf)) {
        const st = fs.statSync(path.join(refsDir, rf));
        refs.push({
          name: rf,
          key: rf.replace(/\.[^.]+$/, "").toLowerCase(),
          mtimeMs: Math.round(st.mtimeMs),
          url: `/api/file/${encodeURIComponent(id)}/refs/${encodeURIComponent(rf)}`,
        });
      }
    }
  }

  // Collect trace overlays (`trace_*_overlay.png` or `trace_*.png`) + lookdev renders (`hero_*.png`, `pt*.png`)
  const traces = files
    .filter((f) => /^trace_.*\.(png|jpg|jpeg|webp)$/i.test(f))
    .sort()
    .map((f) => {
      const key = f.replace(/^trace_/i, "").replace(/_overlay(?=\.[^.]+$)/i, "").replace(/\.[^.]+$/i, "").toLowerCase();
      return {
        name: f,
        key,
        url: `/api/file/${encodeURIComponent(id)}/${encodeURIComponent(f)}`,
      };
    });

  const renders = files
    .filter((f) => /^(hero_|pt_|pt128_|lookdev_|render_).*\.(png|jpg|jpeg|webp)$/i.test(f))
    .sort()
    .map((f) => ({
      name: f,
      key: f.replace(/\.[^.]+$/, "").toLowerCase(),
      url: `/api/file/${encodeURIComponent(id)}/${encodeURIComponent(f)}`,
    }));

  // Also collect Jolteon / lookdev renders inside `renders/` directory
  const rendersDir = path.join(dir, "renders");
  if (fs.existsSync(rendersDir) && fs.statSync(rendersDir).isDirectory()) {
    for (const rf of fs.readdirSync(rendersDir).sort()) {
      if (IMAGE_RE.test(rf)) {
        renders.push({
          name: `renders/${rf}`,
          key: rf.replace(/\.[^.]+$/, "").toLowerCase(),
          url: `/api/file/${encodeURIComponent(id)}/renders/${encodeURIComponent(rf)}`,
        });
      }
    }
  }

  // Collect 2D vector decal sheets (`decals/*.png`)
  const decalsDir = path.join(dir, "decals");
  const decals = [];
  if (fs.existsSync(decalsDir) && fs.statSync(decalsDir).isDirectory()) {
    for (const df of fs.readdirSync(decalsDir).sort()) {
      if (IMAGE_RE.test(df)) {
        decals.push({
          name: df,
          key: df.replace(/\.[^.]+$/, "").toLowerCase(),
          url: `/api/file/${encodeURIComponent(id)}/decals/${encodeURIComponent(df)}`,
        });
      }
    }
  }

  // Recursive Russian-doll solve summary (if emitted by `bluedraft solve --recursive`)
  const recursiveReport = readJsonSafe(path.join(dir, "recursive_solve_report.json"));

  // Latest missing-pieces plan (`plan_*.json`)
  const planFile = files.filter((f) => /^plan_.*\.json$/i.test(f)).sort().pop();
  const planReport = planFile ? readJsonSafe(path.join(dir, planFile)) : null;

  // WrongNebula Red/Blue edge diff reports + PNG overlays (supports PNG-only diffs too)
  const diffMap = new Map();
  for (const f of files.filter((x) => /^diff_.*\.(json|png)$/i.test(x)).sort()) {
    const stem = f.replace(/\.(json|png)$/i, "");
    const viewKey = stem.replace(/^diff_/i, "").toLowerCase();
    if (!diffMap.has(viewKey)) {
      const matchedRef = refs.find(
        (r) => r.key === `ref_${viewKey}` || r.key === viewKey || r.key.includes(viewKey)
      );
      diffMap.set(viewKey, {
        id: viewKey,
        label: viewKey.toUpperCase(),
        report: null,
        overlayUrl: null,
        referenceUrl: matchedRef ? matchedRef.url : null,
      });
    }
    const entry = diffMap.get(viewKey);
    if (f.toLowerCase().endsWith(".json")) {
      entry.report = readJsonSafe(path.join(dir, f));
    } else if (f.toLowerCase().endsWith(".png")) {
      entry.overlayUrl = `/api/file/${encodeURIComponent(id)}/${encodeURIComponent(f)}`;
    }
  }
  const diffs = Array.from(diffMap.values()).filter((d) => d.report || d.overlayUrl);

  const rankReport = (f) => {
    const l = f.toLowerCase();
    if (l.includes("final")) return 0;
    if (l.includes("pass")) return 1;
    if (l.includes("baked")) return 2;
    if (l.includes("raw")) return 4;
    return 3;
  };
  const geoFile = files
    .filter((f) => /^(geo_|verify_geo).*\.json$/i.test(f))
    .sort((a, b) => rankReport(a) - rankReport(b) || a.localeCompare(b))[0];
  const texFile = files
    .filter((f) => /^(tex_|verify_tex).*\.json$/i.test(f))
    .sort((a, b) => rankReport(a) - rankReport(b) || a.localeCompare(b))[0];
  const dfmFile = files
    .filter((f) => /^(dfm_|dfm_report).*\.json$/i.test(f))
    .sort((a, b) => rankReport(a) - rankReport(b) || a.localeCompare(b))[0];
  const geoReport = geoFile ? readJsonSafe(path.join(dir, geoFile)) : null;
  const texReport = texFile ? readJsonSafe(path.join(dir, texFile)) : null;
  const dfmReport = dfmFile ? readJsonSafe(path.join(dir, dfmFile)) : null;
  const traceData = buildTraceRegistrations(dir, files, refs, traces, id);
  const classifiedRenders = classifyRenders(renders, classification.iteration);

  // Headless ECAD contract (`pcb_constraints.json`) + routed PCB report (`ecad_report.json`)
  const ecadConstraintsPath = path.join(dir, "pcb_constraints.json");
  const ecadReportPath = path.join(dir, "ecad_report.json");
  const ecadConstraints = fs.existsSync(ecadConstraintsPath) ? readJsonSafe(ecadConstraintsPath) : null;
  const ecadReportRaw = fs.existsSync(ecadReportPath) ? readJsonSafe(ecadReportPath) : null;
  let ecad = null;
  if (ecadConstraints || ecadReportRaw) {
    const fileUrl = (relPath) => {
      if (!relPath) return null;
      const full = path.join(dir, relPath);
      if (!fs.existsSync(full)) return null;
      const mt = Math.round(fs.statSync(full).mtimeMs);
      return `/api/file/${encodeURIComponent(id)}/${relPath.split("/").map(encodeURIComponent).join("/")}?t=${mt}`;
    };
    const reportWithUrls = ecadReportRaw
      ? {
          ...ecadReportRaw,
          boards: (ecadReportRaw.boards || []).map((b) => {
            const art = b.artifacts || {};
            const artifactUrls = {};
            for (const [k, v] of Object.entries(art)) {
              artifactUrls[k] = fileUrl(v);
            }
            return { ...b, artifactUrls };
          }),
        }
      : null;
    ecad = {
      constraintsUrl: ecadConstraints ? fileUrl("pcb_constraints.json") : null,
      constraints: ecadConstraints,
      report: reportWithUrls,
    };
  }

  const svgFile = files.find((f) => f.endsWith(".svg"));
  const scultaFile = files.find((f) => f.endsWith(".sculta"));
  const reviewsPath = path.join(dir, "review_notes.json");
  const reviews = readJsonSafe(reviewsPath) || [];

  const children = [];
  const subPartsMap = new Map();
  const hasAssembled = glbs.some((g) => !g.name.startsWith("sub/"));
  for (const subName of ["sub", "children", "rooms", "parts"]) {
    const subPath = path.join(dir, subName);
    if (fs.existsSync(subPath) && fs.statSync(subPath).isDirectory()) {
      for (const ch of fs.readdirSync(subPath).sort()) {
        const chFull = path.join(subPath, ch);
        if (ch.endsWith(".bp.toml") || fs.statSync(chFull).isDirectory()) {
          children.push({ name: ch, relPath: `${subName}/${ch}` });
        }
        if (subName === "sub" && fs.statSync(chFull).isFile()) {
          const stemMatch = ch.match(/^(.+?)(?:_blueprint\.svg|\.bp\.toml|\.brief\.md|\.glb|\.svg)$/i);
          if (!stemMatch) continue;
          const sid = stemMatch[1].replace(/^solved_/, "");
          if (!subPartsMap.has(sid)) {
            subPartsMap.set(sid, {
              id: sid,
              hasBlueprint: false,
              hasBrief: false,
              hasGlb: false,
              glbUrl: null,
              svgUrl: null,
              state: "planned",
            });
          }
          const rec = subPartsMap.get(sid);
          if (ch.endsWith(".bp.toml")) rec.hasBlueprint = true;
          else if (ch.endsWith(".brief.md")) rec.hasBrief = true;
          else if (ch.endsWith(".glb")) {
            rec.hasGlb = true;
            rec.glbUrl = `/api/file/${encodeURIComponent(id)}/sub/${encodeURIComponent(ch)}`;
          } else if (ch.endsWith(".svg")) {
            rec.svgUrl = `/api/file/${encodeURIComponent(id)}/sub/${encodeURIComponent(ch)}`;
          }
        }
      }
    }
  }
  const rawSubParts = Array.from(subPartsMap.values())
    .map((sp) => ({
      ...sp,
      state: sp.hasGlb && hasAssembled ? "assembled" : sp.hasGlb ? "sculpted" : sp.hasBrief ? "briefed" : "planned",
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const subParts = enrichSubParts(dir, rawSubParts, blueprint, glbs);

  const { checks, checkScopes } = buildScopedChecks({
    blueprint,
    geoReport,
    dfmReport,
    texReport,
    ecad,
    diffs,
  });

  const pipeline = buildPipelineStatus({
    projectId: id,
    projectDir: dir,
    liveStageRaw,
    refs,
    traces,
    planReport,
    blueprint,
    glbs,
    diffs,
    geoReport,
    dfmReport,
    texReport,
    renders: classifiedRenders,
    ecad,
  });

  const heroRef =
    refs.find((r) => r.key.includes("hero")) ||
    renders.find((r) => r.key.includes("front") || r.key.includes("hero")) ||
    refs.find((r) => r.key.includes("front")) ||
    refs[0] ||
    renders[0] ||
    null;
  const isExcludedHeroRender = (k) => /sheet|contact|macro|back|exploded|section|open|4view|quad|raw|chassis|head_/i.test(k);
  const heroCardSource =
    renders.find((r) => /^pt\d+.*(hero|beauty|3quarter)/i.test(r.key) && !isExcludedHeroRender(r.key)) ||
    renders.find((r) => /^pt\d+.*(front_full|front)$/i.test(r.key) && !isExcludedHeroRender(r.key)) ||
    renders.find((r) => /^pt\d+.*front/i.test(r.key) && !isExcludedHeroRender(r.key)) ||
    renders.find((r) => /hero|beauty|3quarter/i.test(r.key) && !isExcludedHeroRender(r.key)) ||
    heroRef;
  let thumbnailUrl = null;
  let heroCardUrl = null;
  if (heroRef) {
    const thumbPath = heroRef.url.replace(/^\/api\/file\//, "/api/thumb/");
    const mt = heroRef.mtimeMs ? `&t=${heroRef.mtimeMs}` : "";
    thumbnailUrl = `${thumbPath}?w=240${mt}`;
  } else if (svgFile) {
    thumbnailUrl = `/api/file/${encodeURIComponent(id)}/${encodeURIComponent(svgFile)}`;
  }
  if (heroCardSource) {
    const cardPath = heroCardSource.url.replace(/^\/api\/file\//, "/api/thumb/");
    const mt = heroCardSource.mtimeMs ? `&t=${heroCardSource.mtimeMs}` : "";
    heroCardUrl = `${cardPath}?w=560${mt}`;
  } else {
    heroCardUrl = thumbnailUrl;
  }

  // Include blueprint, review and verification edits even if no GLB was re-exported.
  // A copied folder can be newer than its recorded build, so prefer authored dates.
  let birth = 0, modified = 0;
  try {
    const stat = fs.statSync(dir);
    birth=stat.birthtimeMs;
    modified=stat.mtimeMs;
  } catch { /* A watched folder may disappear between scans. */ }
  const started = Date.parse(liveStageRaw?.createdAt || liveStageRaw?.created_at || pipeline.startedAt);
  const createdAtMs=Math.round(Number.isFinite(started) ? started : (birth > 0 ? birth : 0));
  let updatedAtMs=Math.max(createdAtMs,Date.parse(pipeline.updatedAt)||0,Date.parse(pipeline.completedAt)||0);
  for(const entry of [...glbs,...refs,...renders,...decals,...traces]) updatedAtMs=Math.max(updatedAtMs,entry.mtimeMs||0);
  for(const name of files) {
    if (!/\.(?:toml|sculta|json|svg)$/i.test(name)) continue;
    try { updatedAtMs=Math.max(updatedAtMs,Math.round(fs.statSync(path.join(dir,name)).mtimeMs)); } catch {}
  }
  updatedAtMs ||= Math.round(modified);
  const hasSim = Boolean(
    blueprint?.sim &&
      ((blueprint.sim.displays?.length || 0) > 0 ||
        (blueprint.sim.rules?.length || 0) > 0 ||
        (blueprint.sim.indicators?.length || 0) > 0)
  );
  const displayCount = blueprint?.sim?.displays?.length || 0;
  const published = fs.existsSync(path.join(dir, "dist", "publish_manifest.json"));
  const primaryGlb = glbs[0] || null;
  const canDelete = path.resolve(dir).startsWith(path.resolve(classification.liveDir || LIVE_DIR) + path.sep);

  return {
    id,
    dir,
    name: blueprint?.name || liveStageRaw?.name || path.basename(dir),
    iteration: classification.iteration,
    displayName: classification.displayName || null,
    pinned: Boolean(classification.pinned),
    archived: Boolean(classification.archived),
    notes: classification.notes || "",
    canDelete,
    updatedAtMs,
    createdAtMs,
    category: blueprint?.category || liveStageRaw?.category || "product",
    units: blueprint?.units || "mm",
    description: blueprint?.description || liveStageRaw?.description || "",
    workspace: classification.workspace,
    taxonomy: classification.taxonomy,
    order: classification.order,
    tags: classification.tags,
    thumbnailUrl,
    heroCardUrl,
    primaryGlbUrl: primaryGlb ? primaryGlb.url : null,
    primaryGlbMtimeMs: primaryGlb?.mtimeMs || 0,
    primaryGlbSizeKb: primaryGlb?.sizeKb || 0,
    hasSim,
    displayCount,
    published,
    tomlFile: tomlFile || null,
    scultaFile: scultaFile || null,
    svgUrl: svgFile ? `/api/file/${encodeURIComponent(id)}/${encodeURIComponent(svgFile)}` : null,
    blueprint,
    glbs,
    refs,
    traces,
    traceData,
    decals,
    renders: classifiedRenders,
    planReport,
    recursiveReport,
    subParts,
    diffs,
    geoReport,
    dfmReport,
    texReport,
    checks,
    checkScopes,
    ecad,
    reviews,
    children,
    pipeline,
    summary: {
      parts: blueprint?.parts?.length || 0,
      joints: blueprint?.joints?.length || 0,
      constraintsPassed: blueprint ? blueprint.passed : null,
      geoPassed: geoReport ? geoReport.passed : null,
      geoP0: geoReport ? geoReport.p0_count : null,
      dfmPassed: dfmReport ? checkScopes.dfm.status === "pass" : null,
      dfmP0: dfmReport ? checkScopes.dfm.p0 : null,
      dfmP1: dfmReport ? checkScopes.dfm.p1 : null,
      texPassed: texReport ? texReport.passed : null,
      texP0: texReport ? texReport.p0_count : null,
      tris: texReport?.total_tris ?? geoReport?.total_tris ?? null,
      massG: blueprint?.mass_balance?.total_mass_g ?? null,
      diffCount: diffs.length,
      belowTarget: diffs.filter(d => d.report?.silhouette_iou != null && d.report.silhouette_iou < 0.85).length,
      hasEcad: Boolean(ecad?.report?.boards?.length),
      ecadPassed: ecad?.report ? Boolean(ecad.report.passed) : null,
      ecadDrcErrors: ecad?.report
        ? (ecad.report.boards || []).reduce((s, b) => s + (b.drc_errors || 0), 0)
        : null,
      ecadComponents: ecad?.report
        ? (ecad.report.boards || []).reduce((s, b) => s + (b.component_count || 0), 0)
        : null,
    },
  };
}

const COMPRESSIBLE_EXT = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".glb",
  ".gltf",
  ".toml",
  ".sculta",
]);

// Bounded in-memory compressed buffer cache (avoids re-compressing dist assets & hot GLBs)
const compressedFileCache = new Map();
const MAX_CACHE_ENTRIES = 36;
const pendingOptimizations = new Map();
let webOptimizerAvailable = fs.existsSync(WEB_OPTIMIZER_PY);

async function getOptimizedFile(mode, fullPath, paramA, paramB) {
  if (!webOptimizerAvailable) return fullPath;
  let st;
  try {
    st = fs.statSync(fullPath);
  } catch {
    return fullPath;
  }
  const keyHash = crypto
    .createHash("sha1")
    .update(`v3_webp|${mode}|${fullPath}|${st.size}|${Math.round(st.mtimeMs)}|${paramA}|${paramB}`)
    .digest("hex")
    .slice(0, 18);
  const ext = mode === "glb" ? ".glb" : ".jpg";
  const outPath = path.join(WEB_CACHE_DIR, `${mode}_${keyHash}${ext}`);
  if (fs.existsSync(outPath)) return outPath;

  const inflight = pendingOptimizations.get(outPath);
  if (inflight) return inflight;

  const job = (async () => {
    try {
      fs.mkdirSync(WEB_CACHE_DIR, { recursive: true });
      await execFileAsync(
        "python3",
        [WEB_OPTIMIZER_PY, mode, fullPath, outPath, String(paramA), String(paramB)],
        { timeout: 30000 }
      );
      if (fs.existsSync(outPath)) return outPath;
    } catch (err) {
      if (String(err?.code) === "ENOENT") webOptimizerAvailable = false;
    } finally {
      pendingOptimizations.delete(outPath);
    }
    return fullPath;
  })();
  pendingOptimizations.set(outPath, job);
  return job;
}

function pickEncoding(req) {
  const ae = String(req.headers["accept-encoding"] || "");
  if (ae.includes("br")) return "br";
  if (ae.includes("gzip")) return "gzip";
  return null;
}

function sendJson(req, res, status, data) {
  const raw = Buffer.from(JSON.stringify(data), "utf8");
  const enc = raw.length >= 1024 ? pickEncoding(req) : null;
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",

    Vary: "Accept-Encoding",
  };
  if (enc === "br") {
    const body = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
    headers["Content-Encoding"] = "br";
    headers["Content-Length"] = String(body.length);
    res.writeHead(status, headers);
    res.end(body);
  } else if (enc === "gzip") {
    const body = zlib.gzipSync(raw, { level: 5 });
    headers["Content-Encoding"] = "gzip";
    headers["Content-Length"] = String(body.length);
    res.writeHead(status, headers);
    res.end(body);
  } else {
    headers["Content-Length"] = String(raw.length);
    res.writeHead(status, headers);
    res.end(raw);
  }
}

async function serveStaticFile(req, res, fullPath, { immutable = false } = {}) {
  let st;
  try {
    st = fs.statSync(fullPath);
  } catch {
    res.writeHead(404);
    res.end("File not found");
    return;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const etag = `W/"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
  const cacheControl = immutable
    ? "public, max-age=31536000, immutable"
    : "public, max-age=0, must-revalidate";

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": cacheControl,

    });
    res.end();
    return;
  }

  const contentType = MIME[ext] || "application/octet-stream";
  const wantsEnc = COMPRESSIBLE_EXT.has(ext) && st.size >= 1024 ? pickEncoding(req) : null;

  if (!wantsEnc) {
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(st.size),
      ETag: etag,
      "Cache-Control": cacheControl,

      Vary: "Accept-Encoding",
    });
    fs.createReadStream(fullPath).pipe(res);
    return;
  }

  // Use Brotli when client supports it (15-20% smaller on quantized vertex buffers!), cached asynchronously in RAM
  const enc = wantsEnc;
  const cacheKey = `${fullPath}|${etag}|${enc}`;
  let payload = compressedFileCache.get(cacheKey);
  if (!payload) {
    const raw = await fs.promises.readFile(fullPath);
    payload =
      enc === "br"
        ? await brotliAsync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: ext === ".glb" ? 5 : 4 } })
        : await gzipAsync(raw, { level: ext === ".glb" ? 5 : 6 });
    if (compressedFileCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = compressedFileCache.keys().next().value;
      if (oldestKey) compressedFileCache.delete(oldestKey);
    }
    compressedFileCache.set(cacheKey, payload);
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Encoding": enc,
    "Content-Length": String(payload.length),
    ETag: etag,
    "Cache-Control": cacheControl,

    Vary: "Accept-Encoding",
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size=0;
    req.on("data", c=>{
      size+=c.length;
      if(size>50*1024*1024){reject(new Error("Request exceeds 50 MiB"));return}
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function computeTreeSignature(roots) {
  const parts = [];
  const scan = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      try {
        const st = fs.statSync(full);
        if (e.isDirectory()) {
          parts.push(`D:${full}:${Math.round(st.mtimeMs)}`);
          scan(full, depth + 1);
        } else if (e.isFile()) {
          parts.push(`F:${full}:${st.size}:${Math.round(st.mtimeMs)}`);
        }
      } catch {
        // ignore transient files
      }
    }
  };
  for (const r of roots) {
    scan(typeof r === "string" ? r : r.dir, 0);
  }
  return parts.join("|");
}

export function writeLiveStageFile(projectDir, payload) {
  const absDir = path.resolve(projectDir);
  fs.mkdirSync(absDir, { recursive: true });
  const stageFile = path.join(absDir, "live_stage.json");
  const prev = readJsonSafe(stageFile) || { events: [] };
  const now = new Date().toISOString();
  const stageNum = Number(payload.stage ?? prev.stage ?? 1);
  const phase = String(payload.phase || prev.phase || "concept");
  const status = String(payload.status || "running");
  const message = String(payload.message || "");
  const runId = String(payload.runId || prev.runId || `run_${Date.now().toString(36)}`);
  const task = payload.task != null ? String(payload.task) : status === "running" ? prev.task || null : null;
  const partPath = payload.partPath != null ? String(payload.partPath) : status === "running" ? prev.partPath || null : null;
  const activePartIds = Array.isArray(payload.activePartIds)
    ? payload.activePartIds.map(String).filter(Boolean)
    : typeof payload.parts === "string" && payload.parts.trim()
      ? payload.parts.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
  const progress = parseProgressValue(payload.progress, payload.unit || "");
  const attempt = Number.isFinite(Number(payload.attempt)) ? Number(payload.attempt) : Number(prev.attempt || 1);
  const producer = payload.producer ? String(payload.producer) : prev.producer || null;
  const errorDetail =
    status === "error"
      ? payload.errorDetail ||
        (payload.errorPart || payload.suggestion || message
          ? {
              part: payload.errorPart || activePartIds[0] || partPath || null,
              message: message || "Stage failed",
              suggestion: payload.suggestion || null,
            }
          : null)
      : null;

  const events = Array.isArray(prev.events) ? [...prev.events] : [];
  const nextSeq = (events.reduce((m, e) => Math.max(m, Number(e?.seq || 0)), events.length) || 0) + 1;

  let checkpoints = Array.isArray(prev.checkpoints) ? [...prev.checkpoints] : [];
  let checkpointRec = null;
  if (payload.checkpointFile) {
    const res = recordImmutableCheckpoint(
      absDir,
      payload.checkpointFile,
      {
        stage: stageNum,
        role: payload.checkpointRole || phase,
        runId,
        seq: nextSeq,
        label: payload.checkpointLabel || path.basename(String(payload.checkpointFile)),
        createdAt: now,
        registration: payload.registration || null,
      },
      checkpoints,
    );
    checkpointRec = res.checkpoint;
    checkpoints = res.checkpoints;
  }

  // A status transition without a message still starts or ends a measured stage.
  if (
    message ||
    prev.status !== status ||
    prev.stage !== stageNum ||
    prev.phase !== phase ||
    progress ||
    checkpointRec ||
    task
  ) {
    const ev = { time: now, seq: nextSeq, runId, stage: stageNum, phase, status, message };
    if (task) ev.task = task;
    if (partPath) ev.partPath = partPath;
    if (activePartIds.length) ev.activePartIds = activePartIds;
    if (progress) ev.progress = progress;
    if (producer) ev.producer = producer;
    if (attempt > 1) ev.attempt = attempt;
    if (checkpointRec) ev.artifact = { role: checkpointRec.role, hash: checkpointRec.hash, relPath: checkpointRec.relPath, registration: checkpointRec.registration };
    if (errorDetail) ev.errorDetail = errorDetail;
    events.push(ev);
  }
  const next = {
    schemaVersion: "bluedraft.creation.v2",
    runId,
    iteration: parseIteration(payload.iteration ?? prev.iteration),
    name: payload.name || prev.name || path.basename(absDir),
    category: payload.category || prev.category || "product",
    description: payload.description || prev.description || "",
    stage: stageNum,
    phase,
    status,
    task,
    partPath,
    activePartIds,
    progress,
    attempt,
    producer,
    message,
    errorDetail,
    updatedAt: now,
    createdAt: prev.createdAt || prev.created_at || events[0]?.time || now,
    checkpoints,
    // Only the library summary is abbreviated. Preserve the project history on disk.
    events,
  };
  const tmpFile = `${stageFile}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2));
  fs.renameSync(tmpFile, stageFile);
  return next;
}

export function createStudioServer(options = {}) {
  const isRegistryScene = pkg =>
    pkg.root === "scene.bp.toml" && pkg.files.some(f => f.path === "registry/scene.lock.json");
  const scenesDir = path.resolve(options.scenesDir || process.env.BLUEDRAFT_SCENES_DIR || path.join(os.homedir(), ".bluedraft", "scenes"));
  const effectiveLiveDir = path.resolve(options.liveDir || LIVE_DIR);
  const useDefaultRoots = !options.roots || options.roots.length === 0;
  if (useDefaultRoots) {
    fs.mkdirSync(effectiveLiveDir, { recursive: true });
  }
  const baseRoots = useDefaultRoots
    ? [
        { dir: effectiveLiveDir, workspace: "live" },
        { dir: path.join(REPO_ROOT, "samples"), workspace: "samples" },
      ]
    : options.roots;
  const watchEnabled = options.watch !== false;
  const includeRegisteredWorkspaces = options.includeRegisteredWorkspaces !== false;
  const brain = options.brain || new DesignBrain(options.brainDir || DEFAULT_BRAIN_DIR);

  const getEffectiveRoots = () => {
    const list = baseRoots.map((r) =>
      typeof r === "string"
        ? { dir: path.resolve(r), workspace: slugify(path.basename(path.resolve(r))) }
        : { dir: path.resolve(r.dir), workspace: slugify(r.workspace) }
    );
    if (includeRegisteredWorkspaces) {
      for (const ws of brain.listWorkspaces()) {
        if (ws.rootDir && fs.existsSync(ws.rootDir)) {
          list.push({ dir: path.resolve(ws.rootDir), workspace: ws.slug });
        }
      }
    }
    return list;
  };

  const store = path.resolve(options.projectsDir || path.join(os.homedir(), ".bluedraft", "projects"));
  function loadProjects(roots = getEffectiveRoots()) {
    const found = discoverProjects(roots, brain, effectiveLiveDir);
    const builds = withHistory(found, store, buildProjectManifest, readJsonSafe, brain);
    const members = new Map(projectSeries(builds).flatMap(g => g.iterations.map(i => [i.id, g])));
    for (const p of builds) {
      const group = members.get(p.id);
      p.projectId = group?.projectId || p.iteration?.projectId || p.id;
      p.hasIterations = !!group;
      p.brainPageId = brain.projectPageId(p);
    }
    return builds;
  }
  let projects = loadProjects();
  function getLibrary() {
    return libraryProjects(projects.map(projectSummaryPayload), projectSeries(projects));
  }
  // Pre-warm doctor cache off the critical boot path so the first UI request hits memory (<0.5ms)
  if (watchEnabled) {
    setTimeout(() => {
      try {
        runDoctor(false);
      } catch {
        // ignore
      }
    }, 80).unref();
  }
  if (options.seedBrain !== false) {
    const sampleProj = projects.find((p) => p.name === "bd01_earbuds_case_v2") || projects[0] || null;
    brain.seedStarterIfEmpty(sampleProj);
  }

  const sseClients = new Set(); // Set<{ res, projectId: string | null, runId: string | null }>
  const sseHistory = []; // Ring buffer of { id, eventObj } for Last-Event-ID resume
  let sseSeq = 0;
  const MAX_SSE_HISTORY = 200;
  const watchers = new Map();
  let debounceTimer = null;
  let lastSig = watchEnabled ? computeTreeSignature(getEffectiveRoots()) : "";
  let pollInterval = null;
  const projectStamp = (p) =>
    `${p.updatedAtMs || 0}:${p.pipeline?.runId || ""}:${p.pipeline?.status || ""}:${p.pipeline?.events?.length || 0}:${p.pipeline?.currentStage || 0}:${p.pipeline?.message || ""}`;
  let prevProjectStamps = new Map(projects.map((p) => [p.id, projectStamp(p)]));

  function formatSseFrame(id, eventObj) {
    return `id: ${id}\ndata: ${JSON.stringify({ ...eventObj, eventId: id })}\n\n`;
  }

  function matchesClientScope(client, eventObj) {
    if (!client.projectId || eventObj.type !== "reload") return { allow: true, otherActive: [] };
    const changedIds = Array.isArray(eventObj.changedProjectIds) ? eventObj.changedProjectIds : [];
    const activeRuns = Array.isArray(eventObj.activeRuns) ? eventObj.activeRuns : [];
    if (changedIds.length > 0 && !changedIds.includes(client.projectId)) {
      return {
        allow: false,
        otherActive: activeRuns.filter((r) => r.projectId !== client.projectId),
      };
    }
    // Enforce same-project run isolation when client subscribed with ?run=<runId>
    if (client.runId && eventObj.projectRuns && Object.prototype.hasOwnProperty.call(eventObj.projectRuns, client.projectId)) {
      const incomingRunId = eventObj.projectRuns[client.projectId];
      if (incomingRunId && incomingRunId !== client.runId) {
        return {
          allow: false,
          otherActive: activeRuns.filter((r) => r.projectId !== client.projectId || r.runId !== client.runId),
        };
      }
    }
    return { allow: true, otherActive: [] };
  }

  function broadcast(eventObj) {
    const id = ++sseSeq;
    sseHistory.push({ id, eventObj });
    if (sseHistory.length > MAX_SSE_HISTORY) sseHistory.shift();
    const frame = formatSseFrame(id, eventObj);
    for (const client of sseClients) {
      try {
        const verdict = matchesClientScope(client, eventObj);
        if (!verdict.allow) {
          if (verdict.otherActive.length) {
            client.res.write(
              formatSseFrame(id, {
                type: "other_runs",
                timestamp: eventObj.timestamp,
                activeRuns: verdict.otherActive,
              }),
            );
          }
          continue;
        }
        client.res.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function ensureWatched(dir) {
    if (!watchEnabled || !dir || watchers.has(dir) || !fs.existsSync(dir)) return;
    const onChange = (_evt, filename) => {
      if (filename && String(filename).endsWith(".tmp")) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => refreshProjects(filename ? String(filename) : "change"), 180);
    };
    try {
      const w = fs.watch(dir, { persistent: false, recursive: true }, onChange);
      watchers.set(dir, w);
    } catch {
      try {
        const w = fs.watch(dir, { persistent: false }, onChange);
        watchers.set(dir, w);
      } catch {
        // ignore unwatched dirs
      }
    }
  }

  function refreshProjects(reasonFile = null) {
    try {
      const roots = getEffectiveRoots();
      projects = loadProjects(roots);
      lastSig = computeTreeSignature(roots);
      const changedProjectIds = [];
      const projectRuns = {};
      const nextStamps = new Map();
      for (const p of projects) {
        ensureWatched(p.dir);
        const stamp = projectStamp(p);
        nextStamps.set(p.id, stamp);
        if (prevProjectStamps.get(p.id) !== stamp) {
          changedProjectIds.push(p.id);
          projectRuns[p.id] = p.pipeline?.runId || null;
        }
      }
      prevProjectStamps = nextStamps;
      const activeRuns = projects
        .filter((p) => p.pipeline?.active)
        .map((p) => ({
          projectId: p.id,
          name: p.displayName || p.name,
          runId: p.pipeline.runId || null,
          stage: p.pipeline.currentStage,
          status: p.pipeline.status,
          message: p.pipeline.message || "",
          updatedAt: p.pipeline.updatedAt || null,
          staleHeartbeat: Boolean(p.pipeline.staleHeartbeat),
        }));
      const liveProj = projects.find((p) => p.pipeline?.active);
      broadcast({
        type: "reload",
        timestamp: Date.now(),
        file: reasonFile,
        changedProjectIds,
        projectRuns,
        activeRuns,
        liveProjectId: liveProj?.id || null,
        liveStage: liveProj?.pipeline?.currentStage || null,
        liveMessage: liveProj?.pipeline?.message || null,
      });
    } catch (err) {
      console.error("[bluedraft-companion] refreshProjects skipped transient error:", err?.message || err);
    }
  }

  // Non-blocking background warm-up of web-optimized GLBs (1024px mobile & 2048px desktop) + thumbnails
  let warmCancelled = false;
  function warmWebCaches(projectList) {
    if (!watchEnabled || !webOptimizerAvailable) return;
    setTimeout(async () => {
      for (const p of projectList) {
        if (warmCancelled) return;
        try {
          const topGlb = p.glbs?.[0];
          if (topGlb) {
            const rel = topGlb.name;
            const fullGlb = path.resolve(p.dir, rel);
            if (fs.existsSync(fullGlb)) {
              const optMobile = await getOptimizedFile("glb", fullGlb, 1024, 82);
              // Pre-warm BOTH Brotli & gzip buffers in RAM for <1ms delivery
              const stM = fs.statSync(optMobile);
              const etagM = `W/"${stM.size.toString(16)}-${Math.round(stM.mtimeMs).toString(16)}"`;
              const rawM = await fs.promises.readFile(optMobile);
              const ckBr = `${optMobile}|${etagM}|br`;
              if (!compressedFileCache.has(ckBr)) {
                compressedFileCache.set(ckBr, await brotliAsync(rawM, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }));
              }
              const ckGz = `${optMobile}|${etagM}|gzip`;
              if (!compressedFileCache.has(ckGz)) {
                compressedFileCache.set(ckGz, await gzipAsync(rawM, { level: 5 }));
              }
              if (warmCancelled) return;
              const optDesk = await getOptimizedFile("glb", fullGlb, 2048, 85);
              const stD = fs.statSync(optDesk);
              const etagD = `W/"${stD.size.toString(16)}-${Math.round(stD.mtimeMs).toString(16)}"`;
              const ckDBr = `${optDesk}|${etagD}|br`;
              if (!compressedFileCache.has(ckDBr)) {
                const rawD = await fs.promises.readFile(optDesk);
                compressedFileCache.set(ckDBr, await brotliAsync(rawD, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }));
              }
            }
          }
          if (p.thumbnailUrl && p.thumbnailUrl.startsWith("/api/thumb/")) {
            const m = p.thumbnailUrl.split("?")[0].match(/^\/api\/thumb\/([^/]+)\/(.+)$/);
            if (m) {
              const fullImg = path.resolve(p.dir, decodeURIComponent(m[2]));
              if (fs.existsSync(fullImg)) {
                await getOptimizedFile("thumb", fullImg, 240, 82);
              }
            }
          }
          if (p.heroCardUrl && p.heroCardUrl.startsWith("/api/thumb/")) {
            const m = p.heroCardUrl.split("?")[0].match(/^\/api\/thumb\/([^/]+)\/(.+)$/);
            if (m) {
              const fullImg = path.resolve(p.dir, decodeURIComponent(m[2]));
              if (fs.existsSync(fullImg)) {
                await getOptimizedFile("thumb", fullImg, 560, 82);
              }
            }
          }
        } catch {
          // ignore background warm errors
        }
      }
    }, 250).unref?.();
  }

  if (watchEnabled) {
    for (const r of getEffectiveRoots()) ensureWatched(r.dir);
    for (const p of projects) ensureWatched(p.dir);
    warmWebCaches(projects);
    // Reliable 1.5s fallback poll to catch brand-new subdirectories or atomic renames on all platforms
    pollInterval = setInterval(() => {
      if (sseClients.size === 0) return;
      const roots = getEffectiveRoots();
      const sig = computeTreeSignature(roots);
      if (sig !== lastSig) {
        lastSig = sig;
        refreshProjects("poll_change");
      }
    }, 1500);
    pollInterval.unref();
  }

  function projectSummaryPayload(p) {
    return {
      id: p.id,
      name: p.name,
      iteration: p.iteration, historyRoot: p.historyRoot, projectId: p.projectId,
      displayName: p.displayName || null,
      pinned: Boolean(p.pinned),
      archived: Boolean(p.archived),
      notes: p.notes || "",
      canDelete: Boolean(p.canDelete),
      updatedAtMs: p.updatedAtMs || 0,
      createdAtMs: p.createdAtMs || 0,
      category: p.category,
      units: p.units,
      description: p.description,
      dir: p.dir,
      workspace: p.workspace,
      taxonomy: p.taxonomy,
      order: p.order,
      tags: p.tags,
      thumbnailUrl: p.thumbnailUrl || null,
      heroCardUrl: p.heroCardUrl || p.thumbnailUrl || null,
      primaryGlbUrl: p.primaryGlbUrl || null,
      primaryGlbMtimeMs: p.primaryGlbMtimeMs || 0,
      primaryGlbSizeKb: p.primaryGlbSizeKb || 0,
      hasSim: Boolean(p.hasSim),
      displayCount: p.displayCount || 0,
      published: Boolean(p.published),
      summary: p.summary,
      children: p.children,
      pipeline: p.pipeline && { ...p.pipeline, events:p.pipeline.events.slice(-24) },
    };
  }

  function catalogPayload(workspaces) {
    const series = projectSeries(projects);
    const builds = projects.map(projectSummaryPayload);
    return {
      workspaces, liveDir: effectiveLiveDir, series,
      tree: libraryTree(buildCatalogTree(projects, workspaces), series),
      canIterate: true,
      projects: libraryProjects(builds, series),
      // Only repeat entries with a history. The file and review APIs address a build ID.
      iterations: builds.filter(p => series.some(g => g.iterations.some(i => i.id === p.id))),
    };
  }

  function commitIteration(source, opts) {
    const dir = createIteration({ projects, source, store, ...opts });
    refreshProjects("iteration.json");
    const created = projects.find(p => p.dir === dir);
    if (!created) throw Error("Iteration saved but not indexed. Refresh the catalog.");
    try {
      brain.ingestProject(created);
      broadcast({ type: "brain_updated", id: created.brainPageId });
    } catch (error) {
      // The checkpoint is authoritative. Never ask a client to retry a successful save.
      console.warn("Saved iteration, Brain indexing failed:", error.message);
      return { id: created.id, dir, iteration: created.iteration, warning: "Re-index this iteration in Design Brain." };
    }
    return { id: created.id, dir, iteration: created.iteration };
  }

  const bindHost = String(options.host || "").trim().toLowerCase();
  const isLoopbackHost = (raw) => /^(?:127\.0\.0\.1|localhost|\[::1\]|::1)(?::\d{1,5})?$/i.test(raw);
  const isTailscaleHost = (raw) => {
    const h = String(raw || "").trim().toLowerCase();
    if (!h) return false;
    const bare = h.startsWith("[")
      ? h.replace(/^\[([^\]]+)\](?::\d{1,5})?$/, "$1")
      : h.replace(/:\d{1,5}$/, "");
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$/.test(bare)) return true;
    if (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(bare)) return true;
    if (/^fd7a:115c:a1e0:[0-9a-f:]+$/.test(bare)) return true;
    return false;
  };
  const isPrivateLanHost = (raw) => {
    const h = String(raw || "").trim().toLowerCase();
    if (!h) return false;
    const bare = h.startsWith("[")
      ? h.replace(/^\[([^\]]+)\](?::\d{1,5})?$/, "$1")
      : h.replace(/:\d{1,5}$/, "");
    if (/^10\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(bare)) return true;
    if (/^192\.168\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(bare)) return true;
    if (/^172\.(?:1[6-9]|2\d|3[01])\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(bare)) return true;
    if (/^[a-z0-9-]+\.local$/.test(bare)) return true;
    return false;
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", "http://localhost");
    const pathname = urlObj.pathname;

    const host = (req.headers.host || "").trim();
    const addr = server.address();
    const listenAddr = typeof addr === "object" && addr ? String(addr.address || "").toLowerCase() : bindHost;
    const allowLan = Boolean(
      (bindHost && !isLoopbackHost(bindHost)) ||
      (listenAddr && !isLoopbackHost(listenAddr))
    );
    const allowedHost =
      isLoopbackHost(host) ||
      isTailscaleHost(host) ||
      (allowLan && isPrivateLanHost(host));
    const fwdHost = typeof req.headers["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"].split(",")[0].trim()
      : "";
    const remoteIp = req.socket?.remoteAddress || "";
    const fromLoopbackProxy = remoteIp === "127.0.0.1" || remoteIp === "::1" || remoteIp === "::ffff:127.0.0.1";
    const allowedFwdHost = fromLoopbackProxy && Boolean(fwdHost) && isTailscaleHost(fwdHost);
    const origin = req.headers.origin || "";
    const sameOrigin =
      !origin ||
      origin === `http://${host}` ||
      origin === `https://${host}` ||
      (allowedFwdHost && (origin === `https://${fwdHost}` || origin === `http://${fwdHost}`));
    if (!allowedHost || !sameOrigin || (req.headers["sec-fetch-site"] === "cross-site" && pathname !== "/api/studio/callback")) {
      res.writeHead(403);
      res.end("Companion requires a same-origin local, LAN, or Tailscale request");
      return;
    }
    if(pathname==="/api/portable" || pathname.startsWith("/api/portable/")){
      try {
        const dir=store;
        if(req.method==="GET" && pathname==="/api/portable"){
          const files=fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&/^[a-f0-9]{64}\.bdproject$/.test(f.name))
            .map(f=>{const st=fs.lstatSync(path.join(dir,f.name)); return {revision:f.name.slice(0,64),date:st.mtimeMs,created:st.birthtimeMs||st.mtimeMs};}).sort((a,b)=>b.date-a.date).slice(0,30):[];
          const history=files.map(f=>{
            f.scene=fs.existsSync(path.join(dir, f.revision+".scene"));
            const label=path.join(dir,f.revision+".name");
            try{ if(fs.lstatSync(label).isFile()) return {...f,name:fs.readFileSync(label,"utf8").slice(0,120)} }catch{}
            return f;
          });
          const scenes = fs.existsSync(scenesDir) ? fs.readdirSync(scenesDir,{withFileTypes:true})
            .filter(f=>f.isFile() && /^[a-z][a-z0-9_-]{0,62}\.bdproject$/.test(f.name))
            .map(f=>{const st=fs.lstatSync(path.join(scenesDir,f.name)); return {id:f.name.slice(0,-10),date:st.mtimeMs,created:st.birthtimeMs||st.mtimeMs};}) : [];
          // The library and browser editing still work without a local solver.
          let engine = null;
          try { engine = projectRunner.cliVersion(); } catch { /* Doctor reports the reason. */ }
          return sendJson(req,res,200,{history,scenes,engine,canDetail:Boolean(process.env.BD_WORKER_IMAGE),assistant:assistant.provider()});
        }
        if(req.method==="GET"){
          const key=decodeURIComponent(pathname.slice("/api/portable/".length));
          const scene = /^scene:([a-z][a-z0-9_-]{0,62})(\/preview)?$/.exec(key);
          const saved = /^saved-([a-f0-9]{64})(\/preview)?$/.exec(key);
          if (scene || saved) {
            const [,id,preview] = scene || saved;
            const file = path.join(scene ? scenesDir : dir, id + ".bdproject");
            const stat = await fs.promises.lstat(file);
            if (!stat.isFile() || stat.size > 48 * 1024 * 1024) throw Error("Invalid archive");
            const pkg = projectRunner.validate(JSON.parse(await fs.promises.readFile(file, "utf8")));
            if (scene && !isRegistryScene(pkg)) throw Error("Invalid scene");
            if (saved && saved[1] !== pkg.revision) throw Error("Revision mismatch");
            if (!preview) return sendJson(req, res, 200, pkg);
            // A preview only represents the exact source revision that created it.
            const sha = pkg.files.find(f => f.path === pkg.root)?.sha256;
            const model = pkg.files.find(f => f.path === "registry/preview-" + sha + ".glb")?.data;
            return sendJson(req, res, 200, { model: model || null });
          }
          const pr=projects.find(p=>p.id===key);
          if(!pr?.tomlFile)return sendJson(req,res,404,{error:"No source blueprint in this project"});
          return sendJson(req,res,200,await packSource(pr));
        }
        if(req.method!=="POST") return sendJson(req,res,405,{error:"Expected a POST"});
        const body=JSON.parse(await readBody(req));
        if(pathname==="/api/portable/suggest")return sendJson(req,res,200,await assistant.propose("local",body));
        if(pathname!=="/api/portable")return sendJson(req,res,404,{error:"Unknown project action"});
        const engine = projectRunner.cliVersion();
        let pkg = projectRunner.applyChanges(body.package, body.edits, engine);
        let base, source;
        if (body.save && body.iterationOf) {
          source = projects.find(p => p.id === body.iterationOf);
          if (!source?.tomlFile || source.archived) throw Error("Unknown or archived source");
          base = await packSource(source);
          pkg = checkedEdit(base, body.baseRevision, pkg, engine);
        }
        const result=await projectRunner.render(pkg,body.detail===true?
          {cloud:true, detail:true, image:process.env.BD_WORKER_IMAGE}:{});
        if (source) {
          if (base.revision === pkg.revision && !body.detail)
            return sendJson(req, res, 200, { package: pkg, result, unchanged: true });
          const current = projects.find(p => p.id === source.id && p.dir === source.dir);
          if (!current || (await packSource(current)).revision !== base.revision)
            throw Error("Source changed during build. Reopen it to continue.");
          const prior = projects.find(p => p.iteration?.parentId === current.id &&
            p.iteration?.parentRevision === base.revision && p.iteration?.sourceRevision === pkg.revision &&
            p.iteration?.layoutOnly && !p.archived);
          if (prior && !body.detail && (await packSource(prior)).revision === pkg.revision)
            return sendJson(req, res, 200, { package: pkg, result, saved: {
              id: prior.id, dir: prior.dir, iteration: prior.iteration,
            } });
          const saved = commitIteration(current, { base, pkg, result, label: body.label });
          return sendJson(req, res, 200, { package: pkg, result, saved });
        }
        if (body.save === true && body.newProject === true && !isRegistryScene(pkg)) {
          const displayName = String(body.name || result.blueprint.name || "Blueprint").trim().slice(0, 100);
          const id = slugify(displayName).slice(0, 50) + "-" + crypto.randomBytes(6).toString("hex");
          const anchor = {
            id, dir: path.join(store, "library", id, "v1"), managed: true, displayName,
            workspace: "local", taxonomy: [result.blueprint.category || "product"],
          };
          const saved = commitIteration(anchor, { pkg, result, initial: true });
          return sendJson(req, res, 201, { package: pkg, result, saved });
        }
        if(body.save===true){
          fs.mkdirSync(dir,{mode:0o700,recursive:true});
          const target=path.join(dir,pkg.revision+".bdproject");
          if(!fs.existsSync(target))fs.writeFileSync(target,JSON.stringify(pkg),{flag:"wx",mode:0o600});
          if(isRegistryScene(pkg)){
            const marker=path.join(dir,pkg.revision+".scene");
            if(!fs.existsSync(marker))fs.writeFileSync(marker,"",{flag:"wx",mode:0o600});
          }
          const label=path.join(dir,pkg.revision+".name");
          if(body.name && !fs.existsSync(label))fs.writeFileSync(label,String(body.name).slice(0,120),{flag:"wx",mode:0o600});
        }
        return sendJson(req,res,200,{package:pkg,result});
      }catch(e){return sendJson(req,res,400,{error:String(e.message).slice(0,1000)})}
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {

        "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      });
      res.end();
      return;
    }

    // SSE Live Hot-Reload Stream (supports optional ?project=<id>&run=<runId> + Last-Event-ID resume)
    if (pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const scopedProjectId = urlObj.searchParams.get("project")?.trim() || null;
      const scopedRunId = urlObj.searchParams.get("run")?.trim() || null;
      const lastEventIdRaw = req.headers["last-event-id"] || urlObj.searchParams.get("after") || "";
      const lastEventId = Number(lastEventIdRaw);
      const activeRuns = projects
        .filter((p) => p.pipeline?.active)
        .map((p) => ({
          projectId: p.id,
          name: p.displayName || p.name,
          runId: p.pipeline.runId || null,
          stage: p.pipeline.currentStage,
          status: p.pipeline.status,
          message: p.pipeline.message || "",
          updatedAt: p.pipeline.updatedAt || null,
          staleHeartbeat: Boolean(p.pipeline.staleHeartbeat),
        }));
      const liveProj = scopedProjectId
        ? projects.find((p) => p.id === scopedProjectId && p.pipeline?.active)
        : projects.find((p) => p.pipeline?.active);
      res.write(
        formatSseFrame(sseSeq, {
          type: "connected",
          count: getLibrary().filter((p) => !p.archived).length,
          scopedProjectId,
          scopedRunId,
          activeRuns,
          liveProjectId: liveProj?.id || null,
        }),
      );
      const client = { res, projectId: scopedProjectId, runId: scopedRunId };
      // Replay missed SSE events or trigger snapshot reconciliation if gap exceeded ring buffer.
      if (Number.isFinite(lastEventId) && lastEventId > 0 && lastEventId < sseSeq) {
        const oldest = sseHistory[0]?.id ?? sseSeq + 1;
        if (lastEventId + 1 < oldest) {
          res.write(formatSseFrame(sseSeq, { type: "resync", reason: "history_gap", projectId: scopedProjectId }));
        } else {
          for (const item of sseHistory) {
            if (item.id <= lastEventId) continue;
            const verdict = matchesClientScope(client, item.eventObj);
            if (!verdict.allow) continue;
            res.write(formatSseFrame(item.id, item.eventObj));
          }
        }
      }
      sseClients.add(client);
      req.on("close", () => sseClients.delete(client));
      return;
    }

    // Live Stage Heartbeat API (for instant <20ms updates from CLI or agents)
    if (pathname === "/api/live/ping" && req.method === "POST") {
      refreshProjects("live_stage.json");
      sendJson(req, res, 200, { ok: true, count: getLibrary().filter(p => !p.archived).length });
      return;
    }

    if (pathname === "/api/live/stage" && req.method === "POST") {
      try {
        const body = JSON.parse(await readBody(req));
        const targetDir = body.dir
          ? path.resolve(body.dir)
          : path.join(LIVE_DIR, slugify(body.name || "live-project"));
        const state = writeLiveStageFile(targetDir, body);
        ensureWatched(targetDir);
        refreshProjects("live_stage.json");
        sendJson(req, res, 200, { ok: true, dir: targetDir, state });
      } catch (err) {
        sendJson(req, res, 400, { error: String(err) });
      }
      return;
    }

    if (pathname === "/api/doctor") {
      const force = urlObj.searchParams.get("refresh") === "1";
      sendJson(req, res, 200, runDoctor(force));
      return;
    }

    if (pathname === "/api/updates") {
      const force = urlObj.searchParams.get("refresh") === "1";
      try {
        const report = await checkForUpdates({ force });
        sendJson(req, res, 200, report);
      } catch (err) {
        sendJson(req, res, 500, { error: String(err) });
      }
      return;
    }

    if (pathname === "/api/catalog") {
      if (urlObj.searchParams.get("refresh") === "1") {
        projects = loadProjects();
      }
      const workspaces = brain.listWorkspaces();
      sendJson(req, res, 200, catalogPayload(workspaces));
      return;
    }

    // Stage-0 Guided New Asset Brief scaffold (creates live/<slug>/refs + live_stage.json + agent prompt!)
    if (pathname === "/api/projects/create" && req.method === "POST") {
      try {
        const body = JSON.parse(await readBody(req));
        const rawName = String(body.name || "").trim();
        if (!rawName) {
          sendJson(req, res, 400, { error: "Asset name is required" });
          return;
        }
        let slug = slugify(rawName);
        if (!slug) slug = `asset-${Date.now().toString(36)}`;
        let targetDir = path.join(effectiveLiveDir, slug);
        let n = 2;
        while (fs.existsSync(targetDir)) {
          targetDir = path.join(effectiveLiveDir, `${slug}-${n++}`);
        }
        fs.mkdirSync(targetDir, { recursive: true });
        const workspace = slugify(body.workspace || "live");
        const taxonomy = (
          Array.isArray(body.taxonomy)
            ? body.taxonomy
            : String(body.taxonomy || body.category || "products").split("/")
        )
          .map((s) => s.trim())
          .filter(Boolean);
        const tags = (Array.isArray(body.tags) ? body.tags : String(body.tags || "").split(","))
          .map((s) => s.trim())
          .filter(Boolean);
        const brief = String(body.description || "").trim();

        const savedRefs = [];
        if (Array.isArray(body.refs) && body.refs.length > 0) {
          const refsDir = path.join(targetDir, "refs");
          fs.mkdirSync(refsDir, { recursive: true });
          const viewKeys = ["ref_hero", "ref_front", "ref_side", "ref_back"];
          for (let i = 0; i < Math.min(4, body.refs.length); i++) {
            const item = body.refs[i];
            const dataUrl = String(item?.dataUrl || "");
            const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
            if (!m) continue;
            const ext = m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase();
            const safeName = `${viewKeys[i] || `ref_${i + 1}`}.${ext}`;
            fs.writeFileSync(path.join(refsDir, safeName), Buffer.from(m[2], "base64"));
            savedRefs.push(path.join(refsDir, safeName));
          }
        }

        const meta = {
          displayName: rawName,
          workspace,
          taxonomy: taxonomy.length ? taxonomy : ["products"],
          order: 1,
          tags,
          pinned: Boolean(body.pinned),
          notes: brief,
        };
        fs.writeFileSync(path.join(targetDir, "bluedraft.meta.json"), JSON.stringify(meta, null, 2));

        writeLiveStageFile(targetDir, {
          name: rawName,
          category: taxonomy[taxonomy.length - 1] || "product",
          description: brief,
          stage: 1,
          phase: "concept",
          status: "running",
          message:
            savedRefs.length > 0
              ? `Brief ready with ${savedRefs.length} reference image(s) — awaiting AI agent to trace & blueprint`
              : "Stage-0 brief created in Studio — awaiting AI agent to generate concept & blueprint",
        });

        brain.setClassification(targetDir, {
          workspace,
          taxonomy: meta.taxonomy,
          order: 1,
          tags,
          displayName: rawName,
          pinned: meta.pinned,
          archived: false,
          notes: brief,
        });
        ensureWatched(targetDir);
        refreshProjects("live_stage.json");

        const created = projects.find((p) => path.resolve(p.dir) === path.resolve(targetDir)) || null;
        const agentPrompt = [
          `Build "${rawName}" live in BlueDraft Companion inside:`,
          `  ${targetDir}`,
          brief ? `\nDesign Brief:\n  ${brief}` : "",
          savedRefs.length
            ? `\nUploaded reference image(s):\n${savedRefs.map((r) => `  - ${r}`).join("\n")}`
            : "",
          "\nReuse supplied geometry and existing project files first. Keep dimensions, placements, constraints and joints in the blueprint. Bind editable Sculta geometry to blueprint parameters. Use [build].geometry_libraries for reusable Sculta def functions. In a trusted workspace, run bluedraft build root.bp.toml --preflight --native-only --strict --json with the actual root file. Resolve errors, then repeat without --preflight. Keep --native-only for the real build. Do not write custom scripts to generate geometry, assemble meshes or replace native build steps. Report any unsupported operation. Verify that the model opens in this Companion project and return its local link.",
          `\nFollow the BlueDraft-first 5-milestone pipeline (emit live_stage.json "running" before authoring work begins at each milestone: 1 concept -> 2 blueprint -> 3 geometry (sculpt + diff/geo + PCB) -> 4 look_motion (PBR bake + decals + joints/sim) -> 5 verify (strict QA + renders)).`,
        ]
          .filter(Boolean)
          .join("\n");

        const workspaces = brain.listWorkspaces();
        sendJson(req, res, 200, {
          project: created ? projectSummaryPayload(created) : null,
          dir: targetDir,
          agentPrompt,
          catalog: catalogPayload(workspaces),
        });
      } catch (err) {
        sendJson(req, res, 400, { error: String(err?.message || err) });
      }
      return;
    }

    // A new working iteration extends the selected design. The raw folder ID
    // resolves older deep links, too, so a past version can be used as the base.
    const iterationMatch = pathname.match(/^\/api\/projects\/([^/]+)\/iterations$/);
    if (iterationMatch && req.method === "POST") {
      try {
        const body = JSON.parse(await readBody(req));
        const id = decodeURIComponent(iterationMatch[1]);
        const source = projects.find(p => p.id === id);
        if (!source || source.archived) return sendJson(req, res, 404, { error: "Unknown or archived project" });
        const base = source.tomlFile ? await packSource(source) : undefined;
        sendJson(req, res, 201, commitIteration(source, { base, label: body.label }));
      } catch (err) {
        sendJson(req, res, 400, { error: String(err.message || err) });
      }
      return;
    }

    // Unified Project Metadata PATCH (rename, pin, archive, tags, notes, workspace/taxonomy move)
    const patchProjMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (patchProjMatch && req.method === "PATCH") {
      const pid = decodeURIComponent(patchProjMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      try {
        const body = JSON.parse(await readBody(req));
        const updated = brain.setClassification(proj.historyRoot || proj.dir, body);
        refreshProjects("catalog.json");
        const workspaces = brain.listWorkspaces();
        const refreshed = projects.find((p) => p.id === pid) || null;
        sendJson(req, res, 200, {
          classification: updated,
          project: refreshed ? projectSummaryPayload(refreshed) : null,
          catalog: catalogPayload(workspaces),
        });
      } catch (err) {
        sendJson(req, res, 400, { error: String(err?.message || err) });
      }
      return;
    }

    // Archive (default) or safely delete live-dir project (?hard=1)
    if (patchProjMatch && req.method === "DELETE") {
      const pid = decodeURIComponent(patchProjMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      try {
        const hard = urlObj.searchParams.get("hard") === "1";
        if (hard) {
          if (proj.hasIterations || proj.historyRoot) {
            sendJson(req, res, 409, { error: "Archive a versioned project to preserve its history." });
            return;
          }
          const resolvedDir = path.resolve(proj.dir);
          const resolvedLive = path.resolve(effectiveLiveDir);
          if (!resolvedDir.startsWith(resolvedLive + path.sep)) {
            sendJson(req, res, 403, { error: "Only projects under live/ can be permanently deleted; archive external workspace assets instead." });
            return;
          }
          fs.rmSync(resolvedDir, { recursive: true, force: true });
        } else {
          brain.setClassification(proj.historyRoot || proj.dir, { archived: true, pinned: false });
        }
        refreshProjects("project_removed");
        const workspaces = brain.listWorkspaces();
        sendJson(req, res, 200, {
          ok: true,
          hard,
          catalog: catalogPayload(workspaces),
        });
      } catch (err) {
        sendJson(req, res, 400, { error: String(err?.message || err) });
      }
      return;
    }

    const delWsMatch = pathname.match(/^\/api\/workspaces\/([^/]+)$/);
    if (delWsMatch && req.method === "DELETE") {
      const slug = decodeURIComponent(delWsMatch[1]);
      const removed = brain.removeWorkspace(slug);
      refreshProjects("workspace_removed");
      const workspaces = brain.listWorkspaces();
      sendJson(req, res, 200, {
        ok: removed,
        catalog: catalogPayload(workspaces),
      });
      return;
    }

    const classifyMatch = pathname.match(/^\/api\/projects\/([^/]+)\/classify$/);
    if (classifyMatch && req.method === "POST") {
      const pid = decodeURIComponent(classifyMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      try {
        const body = JSON.parse(await readBody(req));
        const updated = brain.setClassification(proj.historyRoot || proj.dir, body);
        refreshProjects("catalog.json");
        const workspaces = brain.listWorkspaces();
        sendJson(req, res, 200, {
          classification: updated,
          ...catalogPayload(workspaces),
        });
      } catch (err) {
        sendJson(req, res, 400, { error: String(err) });
      }
      return;
    }

    if (pathname === "/api/workspaces/setup" && req.method === "POST") {
      try {
        const body = JSON.parse(await readBody(req));
        if (!body.rootDir) {
          sendJson(req, res, 400, { error: "rootDir is required" });
          return;
        }
        const setup = brain.setupProjectWorkspace({
          workspace: body.workspace,
          name: body.name,
          rootDir: body.rootDir,
          description: body.description || "",
          taxonomyHints: body.taxonomyHints || [],
        });
        ensureWatched(setup.workspace.rootDir);
        refreshProjects("workspace_setup");
        const workspaces = brain.listWorkspaces();
        sendJson(req, res, 200, {
          ...setup,
          catalog: catalogPayload(workspaces),
        });
      } catch (err) {
        sendJson(req, res, 400, { error: String(err?.message || err) });
      }
      return;
    }

    if (pathname === "/api/projects") {
      if (urlObj.searchParams.get("refresh") === "1") {
        projects = loadProjects();
      }
      sendJson(req, res, 200, getLibrary());
      return;
    }

    const projDiffMatch = pathname.match(/^\/api\/project\/([^/]+)\/diff$/);
    if (projDiffMatch && req.method === "GET") {
      const pid = decodeURIComponent(projDiffMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      const againstId = urlObj.searchParams.get("against")?.trim() || null;
      let prevProj = againstId ? projects.find((p) => p.id === againstId) || null : null;
      if (!prevProj && proj.iteration && typeof proj.iteration === "object") {
        if (proj.iteration.parentId) {
          prevProj = projects.find((p) => p.id === proj.iteration.parentId) || null;
        }
        if (!prevProj) {
          const allSeries = projectSeries(projects);
          const group = allSeries.find((g) => g.iterations.some((i) => i.id === proj.id));
          if (group) {
            const idx = group.iterations.findIndex((i) => i.id === proj.id);
            const older = idx >= 0 ? group.iterations[idx + 1] : null;
            if (older) prevProj = projects.find((p) => p.id === older.id) || null;
          }
        }
      }
      if (!prevProj) {
        sendJson(req, res, 200, { diff: null });
        return;
      }
      sendJson(req, res, 200, { diff: computeIterationDiff(proj, prevProj) });
      return;
    }

    const projMatch = pathname.match(/^\/api\/project\/([^/]+)$/);
    if (projMatch) {
      const pid = decodeURIComponent(projMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      sendJson(req, res, 200, proj);
      return;
    }

    // --- DESIGN BRAIN API ---
    if (pathname === "/api/brain/pages" && req.method === "GET") {
      const scope = urlObj.searchParams.get("scope") || "all";
      const type = urlObj.searchParams.get("type") || "all";
      sendJson(req, res, 200, {
        brainDir: brain.brainDir,
        workspaces: brain.listWorkspaces(),
        pages: brain.listPages({ scope, type }),
      });
      return;
    }

    if (pathname === "/api/brain/search" && req.method === "GET") {
      const q = urlObj.searchParams.get("q") || "";
      const scope = urlObj.searchParams.get("scope") || null;
      const typesParam = urlObj.searchParams.get("types");
      const types = typesParam ? typesParam.split(",").filter(Boolean) : null;
      sendJson(req, res, 200, brain.search({ query: q, scope, types, limit: 20 }));
      return;
    }

    if (pathname === "/api/brain/graph" && req.method === "GET") {
      const scope = urlObj.searchParams.get("scope") || "all";
      sendJson(req, res, 200, brain.getGraph({ scope }));
      return;
    }

    if (pathname === "/api/brain/page") {
      if (req.method === "POST") {
        try {
          const body = JSON.parse(await readBody(req));
          const page = brain.upsertPage({
            id: body.id,
            scope: body.scope || "global",
            type: body.type || "preference",
            title: body.title,
            taxonomy: body.taxonomy || [],
            tags: body.tags || [],
            confidence: body.confidence || "confirmed_by_user",
            compiledTruth: body.compiledTruth ?? body.compiled_truth ?? "",
            edges: body.edges || [],
            appendTimeline: body.appendTimeline ?? body.append_timeline ?? "EDIT | Updated via Companion UI",
          });
          broadcast({ type: "brain_updated", id: page.id });
          sendJson(req, res, 200, page);
        } catch (err) {
          sendJson(req, res, 400, { error: String(err) });
        }
        return;
      }
      if (req.method === "DELETE") {
        const id = urlObj.searchParams.get("id");
        if (!id) {
          sendJson(req, res, 400, { error: "id query parameter required" });
          return;
        }
        const ok = brain.deletePage(id);
        broadcast({ type: "brain_updated", id });
        sendJson(req, res, 200, { deleted: ok, id });
        return;
      }
    }

    const ingestMatch = pathname.match(/^\/api\/brain\/ingest\/([^/]+)$/);
    if (ingestMatch && req.method === "POST") {
      const pid = decodeURIComponent(ingestMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      const resIngest = brain.ingestProject(proj, { scope: proj.workspace });
      broadcast({ type: "brain_updated", id: resIngest.projectPage.id });
      sendJson(req, res, 200, resIngest);
      return;
    }

    if (pathname === "/api/brain/brief" && req.method === "POST") {
      try {
        const body = JSON.parse(await readBody(req));
        const brief = brain.briefForPlan({
          scope: body.scope || "global",
          query: body.query || "",
          category: body.category || "",
          taxonomy: body.taxonomy || [],
          planMissing: body.planMissing || body.plan_missing || null,
        });
        sendJson(req, res, 200, brief);
      } catch (err) {
        sendJson(req, res, 400, { error: String(err) });
      }
      return;
    }

    if (pathname === "/api/brain/dream" && req.method === "POST") {
      try {
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        const report = brain.dream({ scope: body.scope || "all" });
        broadcast({ type: "brain_updated", dream: true });
        sendJson(req, res, 200, report);
      } catch (err) {
        sendJson(req, res, 400, { error: String(err) });
      }
      return;
    }

    // Persistent 3D Review Notes API
    const revMatch = pathname.match(/^\/api\/reviews\/([^/]+)$/);
    if (revMatch) {
      const pid = decodeURIComponent(revMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: `Unknown project ${pid}` });
        return;
      }
      const reviewsPath = path.join(proj.dir, "review_notes.json");
      const load = () => readJsonSafe(reviewsPath) || [];

      if (req.method === "GET") {
        sendJson(req, res, 200, load());
        return;
      }
      if (req.method === "POST") {
        try {
          const body = JSON.parse(await readBody(req));
          const list = load();
          let newPin = null;
          if (body.action === "toggle" && body.id) {
            const item = list.find((x) => x.id === body.id);
            if (item) item.resolved = !item.resolved;
          } else if (body.action === "delete" && body.id) {
            const idx = list.findIndex((x) => x.id === body.id);
            if (idx >= 0) list.splice(idx, 1);
          } else {
            newPin = {
              id: `pin_${Date.now().toString(36)}`,
              createdAt: new Date().toISOString(),
              part: String(body.part || "unknown"),
              point: Array.isArray(body.point)
                ? body.point.map((n) => Math.round(Number(n) * 100) / 100)
                : [0, 0, 0],
              normal: Array.isArray(body.normal)
                ? body.normal.map((n) => Math.round(Number(n) * 1000) / 1000)
                : [0, 1, 0],
              units: proj.units,
              note: String(body.note || "").trim(),
              severity: body.severity === "P0" ? "P0" : "P1",
              resolved: false,
            };
            list.push(newPin);
          }
          fs.writeFileSync(reviewsPath, JSON.stringify(list, null, 2));
          proj.reviews = list;
          if (newPin && newPin.note) {
            brain.ingestProject(proj, { scope: proj.workspace });
          }
          sendJson(req, res, 200, list);
        } catch (err) {
          sendJson(req, res, 400, { error: String(err) });
        }
        return;
      }
      if (req.method === "DELETE") {
        fs.writeFileSync(reviewsPath, "[]");
        proj.reviews = [];
        sendJson(req, res, 200, []);
        return;
      }
    }

    // One-command BlueDraft v0.9 ECAD Re-route & DRC API (POST /api/ecad/rebuild/:id)
    const ecadMatch = pathname.match(/^\/api\/ecad\/rebuild\/([^/]+)$/);
    if (ecadMatch && req.method === "POST") {
      const pid = decodeURIComponent(ecadMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: "Project not found" });
        return;
      }
      if (!proj.tomlFile) {
        sendJson(req, res, 400, { error: "Project requires a .bp.toml specification to rebuild ECAD" });
        return;
      }
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        const specPath = path.join(proj.dir, proj.tomlFile);
        const cliArgs = ["build", specPath];
        if (body.force) cliArgs.push("--force");
        projectRunner.cliVersion(blueDraftBin);
        const { stdout } = await execFileAsync(blueDraftBin, cliArgs, {
          cwd: proj.dir,
          timeout: 180_000,
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            PATH: [
              path.join(os.homedir(), ".local/bin"),
              path.join(os.homedir(), ".bun/bin"),
              "/opt/homebrew/bin",
              "/usr/local/bin",
              process.env.PATH || "",
            ].join(path.delimiter),
          },
        });
        refreshProjects("ecad_rebuild");
        const updated = projects.find((p) => p.id === pid);
        sendJson(req, res, 200, {
          ok: true,
          ecad: updated?.ecad || null,
          buildOutput: stdout.slice(0, 4000),
        });
      } catch (err) {
        sendJson(req, res, 500, { error: String(err?.stderr || err?.message || err) });
      }
      return;
    }

    // One-command BlueDraft v0.6 Publish API (POST /api/publish/:id)
    const pubMatch = pathname.match(/^\/api\/publish\/([^/]+)$/);
    if (pubMatch && req.method === "POST") {
      const pid = decodeURIComponent(pubMatch[1]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        sendJson(req, res, 404, { error: "Project not found" });
        return;
      }
      if (!proj.tomlFile || !proj.glbs?.length) {
        sendJson(req, res, 400, { error: "Project requires both a solved .bp.toml and a compiled .glb to publish" });
        return;
      }
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        const target = ["game", "threejs", "godot", "unreal", "print", "all"].includes(body.target)
          ? body.target
          : "game";
        const specPath = path.join(proj.dir, proj.tomlFile);
        const glbRel = proj.glbs[0].file || path.basename(proj.glbs[0].url.split("?")[0]);
        const glbPath = path.join(proj.dir, glbRel);
        const outDir = path.join(proj.dir, "dist", target);
        const cliArgs = ["publish", specPath, glbPath, "--target", target, "--out-dir", outDir];
        if (body.ktx2) cliArgs.push("--ktx2");
        if (body.meshopt === false) cliArgs.push("--no-meshopt");
        if (body.strict) cliArgs.push("--strict");
        projectRunner.cliVersion(blueDraftBin);
        const { stdout } = await execFileAsync(blueDraftBin, cliArgs, {
          cwd: proj.dir,
          maxBuffer: 16 * 1024 * 1024,
        });
        const report = JSON.parse(stdout);
        sendJson(req, res, 200, report);
      } catch (err) {
        sendJson(req, res, 500, { error: err?.stderr || err?.message || String(err) });
      }
      return;
    }

    // Safe path-jailed resized JPEG thumbnails (/api/thumb/:id/...?w=240&t=<mtime>)
    const thumbMatch = pathname.match(/^\/api\/thumb\/([^/]+)\/(.+)$/);
    if (thumbMatch) {
      const pid = decodeURIComponent(thumbMatch[1]);
      const rel = decodeURIComponent(thumbMatch[2]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const fullPath = path.resolve(proj.dir, rel);
      if (!fullPath.startsWith(proj.dir + path.sep) && fullPath !== proj.dir) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.writeHead(404);
        res.end("File not found");
        return;
      }
      const maxW = Math.max(64, Math.min(1024, Number(urlObj.searchParams.get("w")) || 240));
      const targetPath = IMAGE_RE.test(fullPath)
        ? await getOptimizedFile("thumb", fullPath, maxW, 82)
        : fullPath;
      await serveStaticFile(req, res, targetPath, { immutable: urlObj.searchParams.has("t") });
      return;
    }

    // Safe path-jailed file serving for project assets (/api/file/:id/...)
    const fileMatch = pathname.match(/^\/api\/file\/([^/]+)\/(.+)$/);
    if (fileMatch) {
      const pid = decodeURIComponent(fileMatch[1]);
      const rel = decodeURIComponent(fileMatch[2]);
      const proj = projects.find((p) => p.id === pid);
      if (!proj) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const fullPath = path.resolve(proj.dir, rel);
      if (!fullPath.startsWith(proj.dir + path.sep) && fullPath !== proj.dir) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.writeHead(404);
        res.end("File not found");
        return;
      }
      let targetPath = fullPath;
      const isGlb = path.extname(fullPath).toLowerCase() === ".glb";
      if (isGlb && urlObj.searchParams.get("web") === "1") {
        const maxTex = Math.max(512, Math.min(4096, Number(urlObj.searchParams.get("maxTex")) || 2048));
        const quality = maxTex <= 2048 ? 92 : 94;
        targetPath = await getOptimizedFile("glb", fullPath, maxTex, quality);
      }
      await serveStaticFile(req, res, targetPath, { immutable: urlObj.searchParams.has("t") });
      return;
    }

    if (pathname.startsWith("/api/studio/")) {
      const handled = await handleStudioBridgeRequest({
        req,
        res,
        pathname,
        urlObj,
        projects,
        liveDir: effectiveLiveDir,
        scenesDir,
        reloadProjects: () => {
          projects = loadProjects();
          return projects;
        },
        readBody,
        sendJson,
        broadcast,
        getOptimizedFile,
      });
      if (handled) return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(req, res, 404, { error: `Unknown API route: ${pathname}` });
      return;
    }

    // Serve built SPA from dist/ (with inlined bootstrap payload + GLB preload on index.html to eliminate serial RTTs!)
    if (fs.existsSync(DIST_DIR)) {
      let target = path.join(DIST_DIR, pathname === "/" ? "index.html" : pathname);
      if (!target.startsWith(DIST_DIR+path.sep) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        target = path.join(DIST_DIR, "index.html");
      }
      if (fs.existsSync(target)) {
        if (path.basename(target) === "index.html") {
          try {
            let html = await fs.promises.readFile(target, "utf8");
            const workspaces = brain.listWorkspaces();
            const pathProjMatch = pathname.match(/^\/project\/([^/]+)(\/latest)?$/);
            const qProjRaw = (
              (pathProjMatch ? decodeURIComponent(pathProjMatch[1]) : "") ||
              urlObj.searchParams.get("project") ||
              ""
            ).trim();
            const qSlug = qProjRaw.includes("/") ? qProjRaw.split("/").pop() || qProjRaw : qProjRaw;
            const catalog = catalogPayload(workspaces);
            const latest = pathProjMatch?.[2] && catalog.series.find(s => !s.archived && s.projectId === qSlug);
            const lookup = (latest ? latest.iterations[0].id : qSlug).toLowerCase();
            const matchedProj = lookup ? projects.find(p => p.id.toLowerCase() === lookup) ??
              projects.find(p => p.name.toLowerCase() === lookup) : null;
            // Only preload a heavy 3D GLB when navigating directly to a project (/project/:id or /?project=:id);
            // homepage `/` stays ultra-fast (<100ms) with zero WebGL preload!
            const initProj = matchedProj || null;
            const isMobileUa = /Mobile|Android|iPhone|iPad|iPod/i.test(String(req.headers["user-agent"] || ""));
            const preloadMaxTex = isMobileUa ? 2048 : 4096;
            const initGlb = initProj?.glbs?.[0] || null;
            const preloadGlbUrl = initGlb
              ? `${initGlb.url}?web=1&maxTex=${preloadMaxTex}&t=${initGlb.mtimeMs || Date.now()}`
              : null;

            const bootObj = {
              catalog,
              initialProject: initProj,
              preloadGlbUrl,
            };
            const bootJson = JSON.stringify(bootObj).replace(/</g, "\\u003c");
            const preloadTag = preloadGlbUrl
              ? `<link rel="preload" as="fetch" crossorigin href="${preloadGlbUrl}">`
              : "";
            const inject = `${preloadTag}<script>window.__BD_BOOT__=${bootJson};</script>`;
            html = html.replace("</head>", `${inject}</head>`);
            const rawHtml = Buffer.from(html, "utf8");
            const enc = pickEncoding(req);
            const hdrs = {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              Vary: "Accept-Encoding",
            };
            if (enc === "br") {
              const out = await brotliAsync(rawHtml, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } });
              hdrs["Content-Encoding"] = "br";
              hdrs["Content-Length"] = String(out.length);
              res.writeHead(200, hdrs);
              res.end(out);
            } else if (enc === "gzip") {
              const out = await gzipAsync(rawHtml, { level: 5 });
              hdrs["Content-Encoding"] = "gzip";
              hdrs["Content-Length"] = String(out.length);
              res.writeHead(200, hdrs);
              res.end(out);
            } else {
              hdrs["Content-Length"] = String(rawHtml.length);
              res.writeHead(200, hdrs);
              res.end(rawHtml);
            }
            return;
          } catch {
            // Fall back to static index.html on error
          }
        }
        const isHashedAsset = pathname.startsWith("/assets/");
        await serveStaticFile(req, res, target, { immutable: isHashedAsset });
        return;
      }
    }

    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("BlueDraft Companion API running. Run `pnpm build` to build the UI bundle.\n");
  });

  server.on("close", () => {
    warmCancelled = true;
    if (pollInterval) clearInterval(pollInterval);
    for (const w of watchers.values()) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    watchers.clear();
    for (const c of sseClients) {
      try {
        (c.res || c).end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    if (!options.brain) {
      brain.close();
    }
  });

  return { server, brain, getProjects: () => projects, getLibrary, refreshProjects };
}
