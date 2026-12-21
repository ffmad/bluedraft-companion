// HTTP API and verdict normalization helpers for BlueDraft Companion Studio Editorial Workbench.
// Enforces host-only access, workspace slug confinement under `editorialRoot`, allowed asset roots,
// cross-process locking, Range streaming with safe error/FD teardown, and fail-closed integrity checks.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildEditorial,
  editorialStatus,
  rollbackEditorialWorkspace,
  validateTimeline,
  validateTimelinePathsConfined,
} from "./editorial.mjs";
import {
  validateDuckingSpec,
  validateMasteringSpec,
  validateScoreFitSpec,
} from "../tools/film-qa/src/stage/mastering.mjs";
import { validateFinishSpec } from "./editorial-finish.mjs";
import {
  compareEditorialRevisions,
  DELIVERY_PROFILES,
  renderRevisionFrameCompare,
} from "./editorial-delivery.mjs";
import {
  addEditorialNote,
  computeDraftModificationState,
  deleteEditorialNote,
  deriveEditorialVerdicts,
  exportEditorialDelivery,
  listEditorialCatalog,
  listEditorialExports,
  readEditorialNotes,
  updateEditorialNote,
  verifyEditorialExportDir,
} from "./editorial-notes.mjs";
import { deriveCanonicalVerdicts } from "./produce.mjs";
import {
  assertSafeId,
  atomicWriteJson,
  clearPendingDraftSync,
  ensureSafeSubdir,
  readAccepted,
  recoverWorkspace,
  sha256File,
  syncWorkspaceDraftFromRevision,
  verifyRevision,
  withWorkspaceLock,
} from "./revision-store.mjs";

const exec = promisify(execFile);

export function defaultEditorialRoot(explicitDir = null) {
  return path.resolve(
    explicitDir ||
      process.env.BLUEDRAFT_EDITORIAL_DIR ||
      path.join(os.homedir(), ".bluedraft", "editorial"),
  );
}

export function resolveAllowedAssetRoots(workspaceDir, explicitAssetRoots = null) {
  const roots = [path.resolve(workspaceDir)];
  const envRoots = (process.env.BLUEDRAFT_EDITORIAL_ASSET_ROOTS || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const r of [...(Array.isArray(explicitAssetRoots) ? explicitAssetRoots : []), ...envRoots]) {
    roots.push(path.resolve(r));
  }
  return [...new Set(roots)];
}

/**
 * Normalize a project's `checks/produce.json` payload through the single canonical fail-closed
 * `deriveCanonicalVerdicts` function shared with CLI exit codes and summary output.
 */
export function normalizeProduceVerdicts(produceReport, opts = {}) {
  return deriveCanonicalVerdicts(produceReport, opts);
}

/**
 * Safely resolve a workspace directory strictly inside `editorialRoot`.
 * Rejects invalid slugs, symlinks escaping `editorialRoot`, and non-directories.
 */
export async function resolveWorkspaceDir(editorialRoot, workspaceId) {
  assertSafeId(workspaceId, "workspaceId");
  const rootPath = path.resolve(editorialRoot);
  await fsp.mkdir(rootPath, { recursive: true });
  const rootReal = await fsp.realpath(rootPath);
  const candidate = path.join(rootReal, workspaceId);
  const st = await fsp.lstat(candidate).catch((err) => {
    if (err?.code === "ENOENT") return null;
    throw err;
  });
  if (!st) throw Object.assign(Error(`Editorial workspace not found: ${workspaceId}`), { status: 404 });
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw Object.assign(Error(`Editorial workspace must be a local directory: ${workspaceId}`), { status: 400 });
  }
  const real = await fsp.realpath(candidate);
  if (real !== candidate || !real.startsWith(rootReal + path.sep)) {
    throw Object.assign(Error(`Editorial workspace escapes configured root: ${workspaceId}`), { status: 403 });
  }
  return real;
}

async function readRegularJsonSafe(filePath) {
  try {
    const st = await fsp.lstat(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Load editable `timeline.json` for a workspace.
 * Falls back to `accepted`'s `timeline.resolved.json` ONLY when `timeline.json` is absent (ENOENT).
 * Throws HTTP 400 if an existing `timeline.json` is malformed so user edits are NEVER silently overwritten!
 */
export async function loadWorkspaceTimeline(workspaceDir) {
  const directPath = path.join(workspaceDir, "timeline.json");
  let directStat = null;
  try {
    directStat = await fsp.lstat(directPath);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  if (directStat) {
    if (!directStat.isFile() || directStat.isSymbolicLink()) {
      throw Object.assign(Error("timeline.json must be a local regular file"), { status: 400 });
    }
    let timelineSha256 = null;
    try {
      // Single-buffer read + hash eliminates TOCTOU between parsing timeline.json and computing timelineSha256!
      const buf = await fsp.readFile(directPath);
      timelineSha256 = createHash("sha256").update(buf).digest("hex");
      const parsed = JSON.parse(buf.toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw Object.assign(Error("Malformed timeline.json: expected a JSON object"), { status: 400, timelineSha256 });
      }
      return { path: directPath, timeline: parsed, timelineSha256, fromAcceptedFallback: false };
    } catch (err) {
      if (err?.status) {
        if (timelineSha256 && !err.timelineSha256) err.timelineSha256 = timelineSha256;
        throw err;
      }
      throw Object.assign(Error(`Malformed timeline.json: ${err.message}`), { status: 400, timelineSha256 });
    }
  }

  const accepted = await readAccepted(workspaceDir, { verify: true, requiredArtifacts: ["film.mp4"] }).catch(() => null);
  if (accepted?.verified && accepted.revisionDir) {
    const resolved = await readRegularJsonSafe(path.join(accepted.revisionDir, "timeline.resolved.json"));
    if (resolved) {
      const { source: _s, revisionId: _r, ...clean } = resolved;
      return { path: directPath, timeline: clean, timelineSha256: null, fromAcceptedFallback: true };
    }
  }
  return { path: directPath, timeline: null, timelineSha256: null, fromAcceptedFallback: false };
}

/**
 * List all editorial workspaces under `editorialRoot`.
 */
export async function listEditorialWorkspaces(editorialRoot) {
  const rootPath = path.resolve(editorialRoot);
  const entries = await fsp.readdir(rootPath, { withFileTypes: true }).catch(() => []);
  const workspaces = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".")) continue;
    try {
      assertSafeId(e.name, "workspaceId");
    } catch {
      continue;
    }
    const dir = path.join(rootPath, e.name);
    const hasEditorial =
      fs.existsSync(path.join(dir, "accepted.json")) ||
      fs.existsSync(path.join(dir, "timeline.json")) ||
      fs.existsSync(path.join(dir, "revisions"));
    if (!hasEditorial) continue;
    try {
      const [status, accepted, tl, notesRes] = await Promise.all([
        editorialStatus(dir),
        readAccepted(dir, { verify: true, requiredArtifacts: ["film.mp4"] }).catch(() => null),
        loadWorkspaceTimeline(dir).catch((err) => ({ timeline: null, error: err?.message || String(err) })),
        readEditorialNotes(dir).catch((err) => ({ error: err?.message || String(err), notes: [], openCount: 0, openBlockerCount: 0, resolvedCount: 0 })),
      ]);
      const draftState = await computeDraftModificationState(dir, tl.timeline, accepted);
      const verdicts = deriveEditorialVerdicts({
        accepted,
        notesSummary: notesRes.error ? null : notesRes,
        notesError: notesRes.error || null,
        draftModified: draftState.draftModified,
        timelineError: tl.error || null,
      });
      const acceptedRev = status.revisions.find((r) => r.accepted);
      workspaces.push({
        id: e.name,
        title: tl.timeline?.title || e.name,
        acceptedRevisionId: status.acceptedRevisionId,
        acceptedVerified: status.acceptedVerified,
        acceptedBlockers: status.acceptedBlockers,
        revisionCount: status.revisions.length,
        stagingCount: status.stagingEntries.length,
        summary: status.acceptedSummary,
        verdicts,
        openBlockerNotes: notesRes.openBlockerCount ?? 0,
        draftModified: draftState.draftModified,
        updatedAt: acceptedRev?.promotedAt || acceptedRev?.createdAt || null,
      });
    } catch (err) {
      workspaces.push({
        id: e.name,
        title: e.name,
        acceptedRevisionId: null,
        acceptedVerified: false,
        acceptedBlockers: [err?.message || "Workspace metadata unreadable"],
        revisionCount: 0,
        stagingCount: 0,
        summary: null,
        verdicts: deriveEditorialVerdicts({ accepted: null, timelineError: err?.message || "Workspace metadata unreadable" }),
        openBlockerNotes: 0,
        draftModified: false,
        updatedAt: null,
      });
    }
  }
  workspaces.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")) || a.id.localeCompare(b.id));
  return { editorialRoot: rootPath, workspaces };
}

/**
 * Assemble complete studio state payload for a single editorial workspace.
 */
export async function getEditorialWorkspaceDetail(editorialRoot, workspaceId) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  const [status, accepted] = await Promise.all([
    editorialStatus(dir),
    readAccepted(dir, { verify: true, requiredArtifacts: ["film.mp4"] }),
  ]);
  let timeline = null;
  let timelineError = null;
  let timelineSha256 = null;
  try {
    const loaded = await loadWorkspaceTimeline(dir);
    timeline = loaded.timeline;
    timelineSha256 = loaded.timelineSha256 ?? null;
  } catch (err) {
    timelineError = err?.message || String(err);
    if (typeof err?.timelineSha256 === "string") {
      timelineSha256 = err.timelineSha256;
    }
  }

  let notesSummary = {
    schema: "bluedraft.editorial.notes.v1",
    notes: [],
    totalCount: 0,
    openCount: 0,
    openBlockerCount: 0,
    resolvedCount: 0,
  };
  let notesError = null;
  try {
    notesSummary = await readEditorialNotes(dir);
  } catch (err) {
    notesError = err?.message || String(err);
  }

  const [draftState, exportsList] = await Promise.all([
    computeDraftModificationState(dir, timeline, accepted),
    listEditorialExports(dir, workspaceId),
  ]);
  const verdicts = deriveEditorialVerdicts({
    accepted,
    notesSummary: notesError ? null : notesSummary,
    notesError,
    draftModified: draftState.draftModified,
    timelineError,
  });

  const detailedRevisions = [];
  for (const rev of [...status.revisions].reverse()) {
    let manifest = null;
    if (!rev.corrupt) {
      try {
        assertSafeId(rev.revisionId, "revisionId");
        const revPath = path.join(dir, "revisions", rev.revisionId);
        const rst = await fsp.lstat(revPath);
        if (rst.isDirectory() && !rst.isSymbolicLink()) {
          manifest = await readRegularJsonSafe(path.join(revPath, "manifest.json"));
        }
      } catch {
        manifest = null;
      }
    }
    const meta = manifest?.metadata || {};
    detailedRevisions.push({
      ...rev,
      title: meta.title || null,
      fps: meta.fps ?? null,
      size: meta.size ?? null,
      summary: meta.summary ?? null,
      boundaries: meta.boundaries ?? [],
      shots: meta.shots ?? [],
      picturePts: Array.isArray(meta.picturePts) ? meta.picturePts : null,
      qa: meta.qa ?? null,
      filmUrl: `/api/editorial/workspaces/${encodeURIComponent(workspaceId)}/revisions/${encodeURIComponent(rev.revisionId)}/film.mp4`,
    });
  }

  const activeRev = detailedRevisions.find((r) => r.accepted) || null;
  const activeMeta = accepted?.manifest?.metadata || {};
  const [audioJson, resolvedTimelineJson] =
    accepted?.verified && accepted.revisionDir
      ? await Promise.all([
          readRegularJsonSafe(path.join(accepted.revisionDir, "audio.json")),
          readRegularJsonSafe(path.join(accepted.revisionDir, "timeline.resolved.json")),
        ])
      : [null, null];

  const qa = activeMeta.qa ?? null;
  const filmCraftQa = qa
    ? {
        motion: qa.motionQa
          ? {
              enabled: qa.motionQa.enabled !== false,
              ok: Boolean(qa.motionQa.ok),
              defectCount: Number(qa.motionQa.defectCount ?? qa.motionQa.defects?.length ?? 0),
              evaluatedShots: Array.isArray(qa.motionQa.shots)
                ? qa.motionQa.shots.filter((s) => s && s.source !== "pixel_filmqa_only").length
                : 0,
              defects: Array.isArray(qa.motionQa.defects) ? qa.motionQa.defects : [],
            }
          : null,
        continuity: qa.continuityQa
          ? {
              enabled: qa.continuityQa.enabled !== false,
              ok: Boolean(qa.continuityQa.ok),
              defectCount: Number(qa.continuityQa.defectCount ?? qa.continuityQa.defects?.length ?? 0),
              transitions: Number(qa.continuityQa.sameSetTransitions ?? 0),
              defects: Array.isArray(qa.continuityQa.defects) ? qa.continuityQa.defects : [],
            }
          : null,
        cinematography: qa.cinematographyQa
          ? {
              enabled: qa.cinematographyQa.enabled === true,
              ok: Boolean(qa.cinematographyQa.ok),
              defectCount: Number(qa.cinematographyQa.defectCount ?? qa.cinematographyQa.defects?.length ?? 0),
              advisoryCount: Number(qa.cinematographyQa.advisoryCount ?? qa.cinematographyQa.advisories?.length ?? 0),
              defects: Array.isArray(qa.cinematographyQa.defects) ? qa.cinematographyQa.defects : [],
            }
          : null,
        physics: qa.physicsQa
          ? {
              enabled: qa.physicsQa.enabled === true,
              ok: Boolean(qa.physicsQa.ok),
              defectCount: Number(qa.physicsQa.defectCount ?? qa.physicsQa.defects?.length ?? 0),
              hasFullStop: Boolean(qa.physicsQa.hasFullStop),
              contactSummary: qa.physicsQa.contactSummary ?? null,
              defects: Array.isArray(qa.physicsQa.defects) ? qa.physicsQa.defects : [],
            }
          : null,
        loudness: qa.audio?.loudness
          ? {
              standard: qa.audio.loudness.standard ?? "ITU-R BS.1770-4",
              integratedLufs: qa.audio.loudness.integratedLufs ?? null,
              lraLu: qa.audio.loudness.lraLu ?? null,
              truePeakDbfs: qa.audio.loudness.truePeakDbfs ?? null,
              clippedSamples: Number(qa.audio.loudness.clippedSamples ?? 0),
              mastered: Boolean(qa.audio.mastering?.enabled),
              targetLufs: qa.audio.mastering?.targetLufs ?? null,
              ducked: Boolean(qa.audio.ducking?.enabled),
              maxDuckingDb: qa.audio.ducking?.maxReductionDb ?? null,
              scoreFitMode: qa.audio.scoreFit?.mode ?? null,
              hasStems: Boolean(qa.audio.stems?.fx || qa.audio.stems?.score),
            }
          : null,
        finish: qa.finish
          ? {
              enabled: Boolean(qa.finish.enabled),
              preset: qa.finish.preset ?? "none",
              letterbox: qa.finish.letterbox ?? "none",
              fadeInS: Number(qa.finish.fadeInS ?? 0),
              fadeOutS: Number(qa.finish.fadeOutS ?? 0),
              titleCount: Number(qa.finish.titleCount ?? 0),
              opticalCount: Number(qa.finish.opticalCount ?? 0),
              captionsCount: Number(qa.finish.captionsCount ?? 0),
              softSubtitles: Boolean(qa.finish.softSubtitles),
              hasStoryboard: Boolean(qa.finish.storyboard?.file),
            }
          : null,
      }
    : null;

  const acceptedRevId = accepted?.accepted?.revisionId ?? null;
  const acceptedArtifacts = accepted?.manifest?.artifacts || {};
  const revAssetUrl = (file) =>
    accepted?.verified && acceptedRevId && acceptedArtifacts[file]
      ? `/api/editorial/workspaces/${encodeURIComponent(workspaceId)}/revisions/${encodeURIComponent(acceptedRevId)}/${file}`
      : null;

  return {
    id: workspaceId,
    title: timeline?.title || activeMeta.title || workspaceId,
    status,
    timeline,
    timelineSha256,
    timelineError,
    draftModified: draftState.draftModified,
    notes: notesSummary,
    notesError,
    verdicts,
    exports: exportsList,
    accepted: accepted
      ? {
          revisionId: acceptedRevId,
          verified: Boolean(accepted.verified),
          blockers: accepted.blockers || [],
          promotedAt: accepted.accepted?.promotedAt ?? null,
          previousRevisionId: accepted.accepted?.previousRevisionId ?? null,
          rolledBackFrom: accepted.accepted?.rolledBackFrom ?? null,
          manifestSha256: accepted.accepted?.manifestSha256 ?? null,
          summary: activeMeta.summary ?? null,
          shots: activeMeta.shots ?? [],
          boundaries: activeMeta.boundaries ?? [],
          picturePts: Array.isArray(activeMeta.picturePts) ? activeMeta.picturePts : null,
          qa,
          filmCraftQa,
          audio: audioJson,
          audioConfig: resolvedTimelineJson?.audio ?? null,
          finishConfig: resolvedTimelineJson?.finish ?? null,
          storyboardUrl: revAssetUrl("storyboard.png"),
          captionsVttUrl: revAssetUrl("captions.vtt"),
          captionsSrtUrl: revAssetUrl("captions.srt"),
          filmUrl: accepted.verified ? activeRev?.filmUrl || null : null,
        }
      : null,
    revisions: detailedRevisions,
    stagingEntries: status.stagingEntries,
  };
}

/**
 * Create a new local editorial workspace with a validated, path-confined `bluedraft.editorial.v1` timeline.
 */
export async function createEditorialWorkspace(
  editorialRoot,
  workspaceId,
  payload = {},
  { assetRoots = null } = {},
) {
  assertSafeId(workspaceId, "workspaceId");
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(Error("Workspace creation payload must be an object"), { status: 400 });
  }
  const allowed = new Set(["id", "workspace", "timeline", "build", "label"]);
  for (const k of Object.keys(payload)) {
    if (!allowed.has(k)) throw Object.assign(Error(`Unknown workspace creation key: ${k}`), { status: 400 });
  }
  if (!payload.timeline || typeof payload.timeline !== "object" || Array.isArray(payload.timeline)) {
    throw Object.assign(Error("Workspace creation requires a `timeline` object"), { status: 400 });
  }
  if (payload.build !== undefined && typeof payload.build !== "boolean") {
    throw Object.assign(Error("`build` must be a boolean"), { status: 400 });
  }
  if (payload.label !== undefined && payload.label !== null && (typeof payload.label !== "string" || payload.label.length > 64)) {
    throw Object.assign(Error("`label` must be a string up to 64 characters"), { status: 400 });
  }

  const rootPath = path.resolve(editorialRoot);
  await fsp.mkdir(rootPath, { recursive: true });
  const rootSt = await fsp.lstat(rootPath);
  if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) {
    throw Object.assign(Error("Editorial root must be a local non-symlink directory"), { status: 400 });
  }
  const rootReal = await fsp.realpath(rootPath);
  const wsDir = path.join(rootReal, workspaceId);

  // Validate schema, shot kinds, and path confinement BEFORE creating `wsDir` on disk
  // (eliminating unlocked-dir race and destructive cleanup on invalid payloads!).
  const allowedRoots = resolveAllowedAssetRoots(wsDir, assetRoots);
  const validated = await validateTimelinePathsConfined(payload.timeline, wsDir, allowedRoots);
  if (validated.shots.some((s) => s.kind === "custom")) {
    throw Object.assign(Error("Studio/MCP timelines only support environment_shot, reel, and clip shots"), {
      status: 400,
    });
  }

  try {
    await fsp.mkdir(wsDir);
  } catch (err) {
    if (err?.code === "EEXIST") {
      throw Object.assign(Error(`Editorial workspace already exists: ${workspaceId}`), { status: 409 });
    }
    throw err;
  }

  return withWorkspaceLock(wsDir, async () => {
    const timelinePath = path.join(wsDir, "timeline.json");
    const timelineSha256 = await atomicWriteJson(timelinePath, validated);
    let buildResult = null;
    if (payload.build === true) {
      try {
        buildResult = await buildEditorial(timelinePath, {
          workspace: wsDir,
          lockHeld: true,
          allowedRoots,
          label: payload.label?.trim() || "initial-cut",
        });
      } catch (err) {
        err.timelineSha256 = timelineSha256;
        err.savedDraft = true;
        err.createdWorkspaceId = workspaceId;
        throw err;
      }
    }
    return {
      workspaceId,
      workspaceDir: wsDir,
      timelineSha256,
      timeline: validated,
      built: Boolean(buildResult),
      result: buildResult,
    };
  });
}

/**
 * Update a workspace's editable `timeline.json` under cross-process lock with optimistic concurrency
 * (`expectedRevisionId`, `expectedTimelineSha256`), strict `allowedRoots` confinement, and optional immediate build.
 */
export async function updateWorkspaceTimeline(
  editorialRoot,
  workspaceId,
  payload = {},
  { assetRoots = null } = {},
) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(Error("Timeline update payload must be an object"), { status: 400 });
  }
  const allowed = new Set([
    "timeline",
    "expectedRevisionId",
    "expectedTimelineSha256",
    "expectedTimelineAbsent",
    "build",
    "label",
  ]);
  for (const k of Object.keys(payload)) {
    if (!allowed.has(k)) throw Object.assign(Error(`Unknown timeline update key: ${k}`), { status: 400 });
  }
  if (!payload.timeline || typeof payload.timeline !== "object" || Array.isArray(payload.timeline)) {
    throw Object.assign(Error("Timeline update requires a `timeline` object"), { status: 400 });
  }
  if (payload.build !== undefined && typeof payload.build !== "boolean") {
    throw Object.assign(Error("`build` must be a boolean"), { status: 400 });
  }
  if (payload.expectedTimelineAbsent !== undefined && typeof payload.expectedTimelineAbsent !== "boolean") {
    throw Object.assign(Error("`expectedTimelineAbsent` must be a boolean"), { status: 400 });
  }
  if (payload.label !== undefined && payload.label !== null && (typeof payload.label !== "string" || payload.label.length > 64)) {
    throw Object.assign(Error("`label` must be a string up to 64 characters"), { status: 400 });
  }
  let expectedRevisionId = null;
  if (payload.expectedRevisionId !== undefined && payload.expectedRevisionId !== null) {
    expectedRevisionId = assertSafeId(payload.expectedRevisionId, "expectedRevisionId");
  }
  let expectedTimelineSha256 = null;
  if (payload.expectedTimelineSha256 !== undefined && payload.expectedTimelineSha256 !== null) {
    if (typeof payload.expectedTimelineSha256 !== "string" || !/^[0-9a-f]{64}$/i.test(payload.expectedTimelineSha256)) {
      throw Object.assign(Error("`expectedTimelineSha256` must be a 64-char hex SHA-256"), { status: 400 });
    }
    expectedTimelineSha256 = payload.expectedTimelineSha256.toLowerCase();
  }
  const expectedTimelineAbsent = payload.expectedTimelineAbsent === true;
  if (expectedTimelineAbsent && expectedTimelineSha256) {
    throw Object.assign(
      Error("Cannot combine `expectedTimelineAbsent: true` with `expectedTimelineSha256`"),
      { status: 400 },
    );
  }

  const allowedRoots = resolveAllowedAssetRoots(dir, assetRoots);

  return withWorkspaceLock(dir, async () => {
    await recoverWorkspace(dir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });

    if (expectedRevisionId) {
      const accepted = await readAccepted(dir, { verify: false }).catch(() => null);
      const actualRev = accepted?.accepted?.revisionId ?? null;
      if (actualRev !== expectedRevisionId) {
        throw Object.assign(
          Error(`Accepted revision drifted: expected ${expectedRevisionId}, active is ${actualRev || "none"}`),
          { status: 409, conflictWorkspaceId: workspaceId },
        );
      }
    }

    const timelinePath = path.join(dir, "timeline.json");
    const existingSt = await fsp.lstat(timelinePath).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
    if (existingSt && (!existingSt.isFile() || existingSt.isSymbolicLink())) {
      throw Object.assign(Error("timeline.json must be a local regular file"), { status: 400 });
    }
    if (expectedTimelineAbsent && existingSt) {
      throw Object.assign(
        Error("Draft timeline.json already exists (created concurrently while editing accepted fallback)"),
        { status: 409, conflictWorkspaceId: workspaceId },
      );
    }
    let existingBuf = null;
    let actualSha = null;
    if (existingSt) {
      existingBuf = await fsp.readFile(timelinePath);
      actualSha = createHash("sha256").update(existingBuf).digest("hex");
    }
    if (expectedTimelineSha256) {
      if (actualSha !== expectedTimelineSha256) {
        throw Object.assign(
          Error(`Draft timeline.json drifted: expected ${expectedTimelineSha256}, found ${actualSha || "missing"}`),
          { status: 409, conflictWorkspaceId: workspaceId },
        );
      }
    } else if (existingBuf) {
      // Never allow an unguarded write to silently clobber a malformed draft timeline.json.
      let existingMalformed = false;
      try {
        const parsedExisting = JSON.parse(existingBuf.toString("utf8"));
        if (!parsedExisting || typeof parsedExisting !== "object" || Array.isArray(parsedExisting)) {
          existingMalformed = true;
        }
      } catch {
        existingMalformed = true;
      }
      if (existingMalformed) {
        throw Object.assign(
          Error("Existing timeline.json is malformed; supply expectedTimelineSha256 from workspace detail to repair it safely"),
          { status: 409, conflictWorkspaceId: workspaceId },
        );
      }
    }

    const validated = await validateTimelinePathsConfined(payload.timeline, dir, allowedRoots);
    if (validated.shots.some((s) => s.kind === "custom")) {
      throw Object.assign(Error("Studio/MCP timelines only support environment_shot, reel, and clip shots"), {
        status: 400,
      });
    }
    const timelineSha256 = await atomicWriteJson(timelinePath, validated);

    let buildResult = null;
    if (payload.build === true) {
      try {
        buildResult = await buildEditorial(timelinePath, {
          workspace: dir,
          lockHeld: true,
          allowedRoots,
          label: payload.label?.trim() || "timeline-edit",
        });
      } catch (err) {
        err.timelineSha256 = timelineSha256;
        err.savedDraft = true;
        err.updatedWorkspaceId = workspaceId;
        throw err;
      }
    }

    return {
      workspaceId,
      timelineSha256,
      timeline: validated,
      built: Boolean(buildResult),
      result: buildResult,
    };
  });
}

export async function getWorkspaceNotes(editorialRoot, workspaceId, { status = "all" } = {}) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  return readEditorialNotes(dir, { status });
}

export async function createWorkspaceNote(editorialRoot, workspaceId, payload = {}) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  return addEditorialNote(dir, payload);
}

export async function patchWorkspaceNote(editorialRoot, workspaceId, noteId, patch = {}) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  return updateEditorialNote(dir, noteId, patch);
}

export async function removeWorkspaceNote(editorialRoot, workspaceId, noteId) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  return deleteEditorialNote(dir, noteId);
}

export async function triggerWorkspaceExport(editorialRoot, workspaceId, opts = {}) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  if (!opts || typeof opts !== "object" || Array.isArray(opts)) {
    throw Object.assign(Error("Export options must be an object"), { status: 400 });
  }
  const allowed = new Set(["expectedRevisionId", "coverFrame", "allowUnready", "profiles", "socialFit", "includeExtras"]);
  for (const k of Object.keys(opts)) {
    if (!allowed.has(k)) throw Object.assign(Error(`Unknown export option: ${k}`), { status: 400 });
  }
  return exportEditorialDelivery(dir, workspaceId, opts);
}

/**
 * Compare two verified committed revisions in a workspace (structured telemetry/QA diff + optional exact frame PSNR/MAE).
 */
export async function compareWorkspaceRevisions(
  editorialRoot,
  workspaceId,
  { revA, revB, frame = null, mode = "diff" } = {},
) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  assertSafeId(revA, "revA");
  assertSafeId(revB, "revB");
  const [checkA, checkB] = await Promise.all([
    verifyRevisionCached(dir, revA),
    verifyRevisionCached(dir, revB),
  ]);
  if (!checkA.ok) {
    throw Object.assign(Error(`Revision A (${revA}) unverified or missing: ${checkA.blockers.join("; ")}`), { status: 404 });
  }
  if (!checkB.ok) {
    throw Object.assign(Error(`Revision B (${revB}) unverified or missing: ${checkB.blockers.join("; ")}`), { status: 404 });
  }
  const report = compareEditorialRevisions(checkA, checkB);
  if (frame !== null && frame !== undefined) {
    const fNum = Number(frame);
    if (!Number.isInteger(fNum) || fNum < 0 || fNum >= Math.max(1, report.diff.commonFrames)) {
      throw Object.assign(
        Error(`Compare frame ${frame} out of range [0..${Math.max(0, report.diff.commonFrames - 1)}]`),
        { status: 400 },
      );
    }
    const visual = await renderRevisionFrameCompare({
      filmPathA: path.join(checkA.revisionDir, "film.mp4"),
      filmPathB: path.join(checkB.revisionDir, "film.mp4"),
      labelA: revA.slice(0, 16),
      labelB: revB.slice(0, 16),
      frame: fNum,
      mode,
    });
    report.frameMetrics = { frame: fNum, mode, width: visual.width, height: visual.height, ...visual.metrics };
  }
  return report;
}

/**
 * Render (and cache under `.cache/editorial-compare/`) a verified comparison PNG (`diff`, `side_by_side`, or `wipe`)
 * between two verified revisions at frame `frame`.
 */
export async function getRevisionCompareFrameImage(
  editorialRoot,
  workspaceId,
  { revA, revB, frame, mode = "diff", split = 0.5 } = {},
) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  assertSafeId(revA, "revA");
  assertSafeId(revB, "revB");
  const fNum = Number(frame);
  if (!Number.isInteger(fNum) || fNum < 0 || fNum > 36000) {
    throw Object.assign(Error(`Invalid compare frame: ${frame}`), { status: 400 });
  }
  const [checkA, checkB] = await Promise.all([
    verifyRevisionCached(dir, revA),
    verifyRevisionCached(dir, revB),
  ]);
  if (!checkA.ok) {
    throw Object.assign(Error(`Revision A (${revA}) unverified or missing: ${checkA.blockers.join("; ")}`), { status: 404 });
  }
  if (!checkB.ok) {
    throw Object.assign(Error(`Revision B (${revB}) unverified or missing: ${checkB.blockers.join("; ")}`), { status: 404 });
  }
  const framesA = Number(checkA.manifest?.metadata?.qa?.video?.frames ?? checkA.manifest?.metadata?.summary?.framesTotal ?? 1);
  const framesB = Number(checkB.manifest?.metadata?.qa?.video?.frames ?? checkB.manifest?.metadata?.summary?.framesTotal ?? 1);
  const common = Math.min(framesA, framesB);
  if (fNum >= common) {
    throw Object.assign(Error(`Compare frame ${fNum} out of range [0..${Math.max(0, common - 1)}]`), { status: 400 });
  }

  const shaA = checkA.manifest?.artifacts?.["film.mp4"]?.sha256 || revA;
  const shaB = checkB.manifest?.artifacts?.["film.mp4"]?.sha256 || revB;
  const splitKey = mode === "wipe" ? Math.round(Number(split || 0.5) * 100) : 50;
  const cacheKey = createHash("sha256")
    .update(`cmp-v1:${shaA}:${shaB}:${fNum}:${mode}:${splitKey}`)
    .digest("hex")
    .slice(0, 32);
  const compareCacheDir = await ensureSafeSubdir(dir, [".cache", "editorial-compare"]);
  const pngPath = path.join(compareCacheDir, `${cacheKey}.png`);
  const metaPath = path.join(compareCacheDir, `${cacheKey}.json`);

  const [pngSt, metaRaw] = await Promise.all([
    fsp.lstat(pngPath).catch(() => null),
    fsp.readFile(metaPath, "utf8").catch(() => null),
  ]);
  if (pngSt?.isFile() && !pngSt.isSymbolicLink() && pngSt.size > 0 && metaRaw) {
    try {
      return { pngPath, metrics: JSON.parse(metaRaw), cacheHit: true };
    } catch {
      // Regenerate below if metadata JSON was corrupt.
    }
  }

  const rendered = await renderRevisionFrameCompare({
    filmPathA: path.join(checkA.revisionDir, "film.mp4"),
    filmPathB: path.join(checkB.revisionDir, "film.mp4"),
    labelA: revA.slice(0, 16),
    labelB: revB.slice(0, 16),
    frame: fNum,
    mode,
    split,
    outPngPath: pngPath,
  });
  await atomicWriteJson(metaPath, rendered.metrics);
  return { pngPath, metrics: rendered.metrics, cacheHit: false };
}

export async function getEditorialAssetCatalog(editorialRoot, { assetRoots = null, workspaceId = null } = {}) {
  const envRoots = (process.env.BLUEDRAFT_EDITORIAL_ASSET_ROOTS || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const roots = [
    ...(Array.isArray(assetRoots) ? assetRoots : []),
    ...envRoots,
  ];
  if (workspaceId) {
    const wsDir = await resolveWorkspaceDir(editorialRoot, workspaceId);
    roots.unshift(wsDir);
  }
  return listEditorialCatalog(roots);
}

/**
 * Adjust audio gains (`effects_db`, `score_db`, `master_gain_db`) on the CURRENTLY ACCEPTED revision
 * under cross-process lock:
 * - Pins `expectedRevisionId` (409 on drift so concurrent rollbacks/builds are never silently overwritten)
 * - Reuses the accepted revision's immutable `timeline.resolved.json` AND SHA-256-verified `picture.mp4`
 *   so unrelated draft shot edits sitting in `timeline.json` are NEVER promoted
 * - Never writes unaccepted gains to `timeline.json` before `accepted.json` commits; uses `.sync-draft.json`
 *   so a crash after commit recovers `timeline.json` on restart while a crash before commit leaves disk clean!
 */
export async function adjustWorkspaceAudio(editorialRoot, workspaceId, gains = {}, { assetRoots = null } = {}) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  if (!gains || typeof gains !== "object" || Array.isArray(gains)) {
    throw Object.assign(Error("Audio adjustment payload must be an object"), { status: 400 });
  }
  const allowed = new Set([
    "effects_db",
    "score_db",
    "master_gain_db",
    "mastering",
    "ducking",
    "score_fit",
    "export_stems",
    "label",
    "expectedRevisionId",
  ]);
  for (const k of Object.keys(gains)) {
    if (!allowed.has(k)) {
      throw Object.assign(Error(`Unknown audio adjustment key: ${k}`), { status: 400 });
    }
  }
  let expectedRevisionId = null;
  if (gains.expectedRevisionId !== undefined && gains.expectedRevisionId !== null) {
    expectedRevisionId = assertSafeId(gains.expectedRevisionId, "expectedRevisionId");
  }
  const updates = {};
  for (const key of ["effects_db", "score_db", "master_gain_db"]) {
    if (gains[key] !== undefined) {
      if (typeof gains[key] !== "number" || !Number.isFinite(gains[key]) || gains[key] < -60 || gains[key] > 18) {
        throw Object.assign(Error(`${key} must be a finite number in [-60, +18] dB`), { status: 400 });
      }
      updates[key] = Math.round(gains[key] * 100) / 100;
    }
  }
  if (gains.mastering !== undefined) {
    if (gains.mastering === null) {
      updates.mastering = null;
    } else {
      const normalized = validateMasteringSpec(gains.mastering);
      updates.mastering = normalized ? structuredClone(gains.mastering) : null;
    }
  }
  if (gains.ducking !== undefined) {
    if (gains.ducking === null) {
      updates.ducking = null;
    } else {
      const normalized = validateDuckingSpec(gains.ducking);
      updates.ducking = normalized ? structuredClone(gains.ducking) : null;
    }
  }
  if (gains.score_fit !== undefined) {
    if (gains.score_fit === null) {
      updates.score_fit = null;
    } else {
      validateScoreFitSpec(gains.score_fit);
      updates.score_fit = structuredClone(gains.score_fit);
    }
  }
  if (gains.export_stems !== undefined) {
    if (typeof gains.export_stems !== "boolean") {
      throw Object.assign(Error("export_stems must be a boolean"), { status: 400 });
    }
    updates.export_stems = gains.export_stems;
  }
  if (!Object.keys(updates).length) {
    throw Object.assign(
      Error("Provide at least one of effects_db, score_db, master_gain_db, mastering, ducking, score_fit, or export_stems"),
      { status: 400 },
    );
  }

  return withWorkspaceLock(dir, async () => {
    await recoverWorkspace(dir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });

    const accepted = await readAccepted(dir, {
      verify: true,
      requiredArtifacts: ["film.mp4", "picture.mp4", "timeline.resolved.json"],
    });
    if (!accepted) {
      throw Object.assign(Error(`Workspace ${workspaceId} has no accepted revision to remix`), { status: 409 });
    }
    if (!accepted.verified) {
      throw Object.assign(
        Error(`Accepted revision failed integrity verification: ${(accepted.blockers || []).join("; ")}`),
        { status: 409 },
      );
    }
    if (expectedRevisionId && accepted.accepted.revisionId !== expectedRevisionId) {
      throw Object.assign(
        Error(
          `Accepted revision drifted: expected ${expectedRevisionId}, active is ${accepted.accepted.revisionId}`,
        ),
        { status: 409 },
      );
    }

    const resolvedPath = path.join(accepted.revisionDir, "timeline.resolved.json");
    const resolved = JSON.parse(await fsp.readFile(resolvedPath, "utf8"));
    const { source: _s, revisionId: _r, ...acceptedTimeline } = resolved;
    if (!acceptedTimeline.audio) {
      throw Object.assign(Error(`Workspace ${workspaceId} accepted revision has no audio section`), { status: 400 });
    }

    const nextTimeline = structuredClone(acceptedTimeline);
    const nextAudio = { ...nextTimeline.audio };
    for (const [k, v] of Object.entries(updates)) {
      if (v === null) delete nextAudio[k];
      else nextAudio[k] = v;
    }
    nextTimeline.audio = nextAudio;
    // When mastering is explicitly disabled via /audio, clear mastering-derived verify_loudness lock
    // unless the user still has an active mastering target.
    if (updates.mastering === null && nextTimeline.qa && !nextTimeline.audio.mastering) {
      nextTimeline.qa = { ...nextTimeline.qa, verify_loudness: false };
    }
    // Validate strictly (including combined gain bounds!) before staging anything.
    validateTimeline(nextTimeline);

    const picArtifact = accepted.manifest?.artifacts?.["picture.mp4"];
    if (!picArtifact?.sha256) {
      throw Object.assign(Error("Accepted revision manifest is missing picture.mp4 digest"), { status: 409 });
    }

    const rawArtifact = accepted.manifest?.artifacts?.["picture_raw.mp4"] || null;
    const result = await buildEditorial(nextTimeline, {
      workspace: dir,
      timelineDir: dir,
      lockHeld: true,
      allowedRoots: resolveAllowedAssetRoots(dir, assetRoots),
      label: typeof gains.label === "string" && gains.label.trim() ? gains.label.trim() : "audio-mix",
      reuseVerifiedPicture: {
        revisionId: accepted.accepted.revisionId,
        picturePath: path.join(accepted.revisionDir, "picture.mp4"),
        expectedPictureSha256: picArtifact.sha256,
        ...(rawArtifact ? { rawPicturePath: path.join(accepted.revisionDir, "picture_raw.mp4") } : {}),
        manifest: accepted.manifest,
      },
      pendingDraftSync: {
        mode: "audio_gains",
        audioUpdates: updates,
      },
    });

    // ONLY after `accepted.json` has durably committed, sync audio gains onto `timeline.json`
    // via the exact same unified helper as `recoverWorkspace`:
    // - Preserves unbuilt shot edits, valid silent drafts (`audio == null`), and malformed drafts untouched!
    // - Propagates I/O failures (EIO/EACCES) WITHOUT clearing `.sync-draft.json` so recovery retries cleanly!
    const syncRes = await syncWorkspaceDraftFromRevision(dir, result.revisionDir, "audio_gains", updates);
    await clearPendingDraftSync(dir);

    return {
      ...result,
      draftSynced: syncRes.synced,
      draftConflict: syncRes.draftConflict,
    };
  });
}

/**
 * Adjust zero-retrace picture finishing (`preset`, `grade`, `lut`, `letterbox`, `fade_in_s`, `fade_out_s`,
 * `dip_cuts`, `titles`, `captions`, `storyboard`) on the CURRENTLY ACCEPTED revision under cross-process lock:
 * - Always grades from clean `picture_raw.mp4` (or ungraded `picture.mp4` on legacy revisions) — ZERO generational loss, 0 Metal 3 frames traced!
 * - Pins `expectedRevisionId` (409 on drift) and confines `.cube` LUT paths strictly within `allowedRoots`.
 * - Preserves unbuilt draft shot edits in `timeline.json` via crash-safe `.sync-draft.json` (`mode: "finish"`).
 */
export async function adjustWorkspaceFinish(editorialRoot, workspaceId, payload = {}, { assetRoots = null } = {}) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(Error("Finish adjustment payload must be an object"), { status: 400 });
  }
  const allowed = new Set(["finish", "label", "expectedRevisionId"]);
  for (const k of Object.keys(payload)) {
    if (!allowed.has(k)) {
      throw Object.assign(Error(`Unknown finish adjustment key: ${k}`), { status: 400 });
    }
  }
  if (!Object.prototype.hasOwnProperty.call(payload, "finish")) {
    throw Object.assign(Error("Provide `finish` (object or null to clear finishing)"), { status: 400 });
  }
  let expectedRevisionId = null;
  if (payload.expectedRevisionId !== undefined && payload.expectedRevisionId !== null) {
    expectedRevisionId = assertSafeId(payload.expectedRevisionId, "expectedRevisionId");
  }
  const normalizedFinish = payload.finish === null ? null : validateFinishSpec(payload.finish);
  const finishUpdate = normalizedFinish ? structuredClone(payload.finish) : null;

  return withWorkspaceLock(dir, async () => {
    await recoverWorkspace(dir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });

    const accepted = await readAccepted(dir, {
      verify: true,
      requiredArtifacts: ["film.mp4", "picture.mp4", "timeline.resolved.json"],
    });
    if (!accepted) {
      throw Object.assign(Error(`Workspace ${workspaceId} has no accepted revision to finish`), { status: 409 });
    }
    if (!accepted.verified) {
      throw Object.assign(
        Error(`Accepted revision failed integrity verification: ${(accepted.blockers || []).join("; ")}`),
        { status: 409 },
      );
    }
    if (expectedRevisionId && accepted.accepted.revisionId !== expectedRevisionId) {
      throw Object.assign(
        Error(
          `Accepted revision drifted: expected ${expectedRevisionId}, active is ${accepted.accepted.revisionId}`,
        ),
        { status: 409 },
      );
    }

    const resolvedPath = path.join(accepted.revisionDir, "timeline.resolved.json");
    const resolved = JSON.parse(await fsp.readFile(resolvedPath, "utf8"));
    const { source: _s, revisionId: _r, ...acceptedTimeline } = resolved;

    const nextTimeline = structuredClone(acceptedTimeline);
    if (finishUpdate === null) delete nextTimeline.finish;
    else nextTimeline.finish = finishUpdate;

    const allowedRoots = resolveAllowedAssetRoots(dir, assetRoots);
    await validateTimelinePathsConfined(nextTimeline, dir, allowedRoots);

    const hasRaw = Boolean(accepted.manifest?.artifacts?.["picture_raw.mp4"]?.sha256);
    const rawRel = hasRaw ? "picture_raw.mp4" : "picture.mp4";
    const rawArtifact = accepted.manifest?.artifacts?.[rawRel];
    if (!rawArtifact?.sha256) {
      throw Object.assign(Error(`Accepted revision manifest is missing ${rawRel} digest`), { status: 409 });
    }

    const result = await buildEditorial(nextTimeline, {
      workspace: dir,
      timelineDir: dir,
      lockHeld: true,
      allowedRoots,
      label: typeof payload.label === "string" && payload.label.trim() ? payload.label.trim() : "picture-finish",
      reuseRawPicture: {
        revisionId: accepted.accepted.revisionId,
        rawPicturePath: path.join(accepted.revisionDir, rawRel),
        expectedRawPictureSha256: rawArtifact.sha256,
        manifest: accepted.manifest,
      },
      pendingDraftSync: {
        mode: "finish",
        finishUpdate,
      },
    });

    const syncRes = await syncWorkspaceDraftFromRevision(dir, result.revisionDir, "finish", null, finishUpdate);
    await clearPendingDraftSync(dir);

    return {
      ...result,
      draftSynced: syncRes.synced,
      draftConflict: syncRes.draftConflict,
    };
  });
}

/**
 * Trigger an incremental editorial build for a workspace (or strictly read-only dry-run).
 */
export async function triggerWorkspaceBuild(
  editorialRoot,
  workspaceId,
  { dryRun = false, label = null } = {},
  { assetRoots = null } = {},
) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  const allowedRoots = resolveAllowedAssetRoots(dir, assetRoots);

  if (dryRun) {
    // Strictly read-only dry-run: never writes timeline.json or staging dirs.
    const loaded = await loadWorkspaceTimeline(dir);
    if (!loaded.timeline) {
      throw Object.assign(Error(`Workspace ${workspaceId} has no timeline.json`), { status: 400 });
    }
    const input = loaded.fromAcceptedFallback ? loaded.timeline : loaded.path;
    return buildEditorial(input, {
      workspace: dir,
      timelineDir: dir,
      dryRun: true,
      allowedRoots,
      label: label || null,
    });
  }

  return withWorkspaceLock(dir, async () => {
    // Reconcile any interrupted commit/rollback BEFORE loading `timeline.json` or creating a fallback draft!
    await recoverWorkspace(dir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });
    const loaded = await loadWorkspaceTimeline(dir);
    if (!loaded.timeline) {
      throw Object.assign(Error(`Workspace ${workspaceId} has no timeline.json`), { status: 400 });
    }
    if (loaded.fromAcceptedFallback) {
      await atomicWriteJson(loaded.path, loaded.timeline);
    }
    try {
      return await buildEditorial(loaded.path, {
        workspace: dir,
        lockHeld: true,
        allowedRoots,
        label: label || null,
      });
    } catch (err) {
      if (loaded.fromAcceptedFallback) {
        await fsp.rm(loaded.path, { force: true }).catch(() => {});
      }
      throw err;
    }
  });
}

/**
 * Atomically roll back a workspace to a verified committed revision (under cross-process lock)
 * and sync `timeline.json`.
 */
export async function triggerWorkspaceRollback(editorialRoot, workspaceId, revisionId) {
  const dir = await resolveWorkspaceDir(editorialRoot, workspaceId);
  assertSafeId(revisionId, "revisionId");
  return rollbackEditorialWorkspace(dir, revisionId);
}

// Bounded stat-keyed cache of SHA-256 verified immutable revisions so Range scrubbing stays instant
// while immediately invalidating if manifest.json or film.mp4 size/mtime/inode changes on disk.
const verifiedRevStatCache = new Map();
const MAX_REV_CACHE = 64;

async function verifyRevisionCached(workspaceDir, revisionId, { expectedManifestSha256 = null } = {}) {
  const revisionsDir = path.join(workspaceDir, "revisions");
  const revDir = path.join(revisionsDir, revisionId);
  const manifestPath = path.join(revDir, "manifest.json");
  const filmPath = path.join(revDir, "film.mp4");
  try {
    const [cst, dst, mst, fst] = await Promise.all([
      fsp.lstat(revisionsDir),
      fsp.lstat(revDir),
      fsp.lstat(manifestPath),
      fsp.lstat(filmPath),
    ]);
    if (
      !cst.isDirectory() || cst.isSymbolicLink() ||
      !dst.isDirectory() || dst.isSymbolicLink() ||
      !mst.isFile() || mst.isSymbolicLink() ||
      !fst.isFile() || fst.isSymbolicLink()
    ) {
      return verifyRevision(workspaceDir, revisionId, { expectedManifestSha256, requiredArtifacts: ["film.mp4"] });
    }
    const stamp = `${workspaceDir}|${revisionId}|${expectedManifestSha256 || ""}|${cst.ino}|${dst.ino}|${mst.ino}:${mst.size}:${mst.mtimeMs}|${fst.ino}:${fst.size}:${fst.mtimeMs}`;
    const hit = verifiedRevStatCache.get(stamp);
    if (hit) return hit;
    const checked = await verifyRevision(workspaceDir, revisionId, {
      expectedManifestSha256,
      requiredArtifacts: ["film.mp4"],
    });
    if (checked.ok) {
      if (verifiedRevStatCache.size >= MAX_REV_CACHE) {
        const oldest = verifiedRevStatCache.keys().next().value;
        if (oldest) verifiedRevStatCache.delete(oldest);
      }
      verifiedRevStatCache.set(stamp, checked);
    }
    return checked;
  } catch {
    return verifyRevision(workspaceDir, revisionId, { expectedManifestSha256, requiredArtifacts: ["film.mp4"] });
  }
}

// Bounded inode-keyed digest verification cache for open FileHandles during Range streaming.
const verifiedFdCache = new Set();
const MAX_FD_CACHE = 128;

async function hashOpenHandle(fh) {
  const h = createHash("sha256");
  const rs = fh.createReadStream({ start: 0, autoClose: false });
  for await (const chunk of rs) h.update(chunk);
  return h.digest("hex");
}

/**
 * Open, verify, and stream the EXACT SAME open FileHandle (`O_NOFOLLOW`) inside `expectedParentDir`
 * with full RFC 7233 HTTP 206 Range support, optional SHA-256/size verification on that exact FD,
 * and zero reopen TOCTOU or FD leaks on client abort.
 */
async function streamRangeFile(
  req,
  res,
  filePath,
  workspaceRootDir,
  { contentType, cacheControl, expectedArtifact = null, expectedRelDir = null },
) {
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fh = null;
  try {
    fh = await fsp.open(filePath, openFlags);
  } catch (err) {
    if (err?.code === "ELOOP") {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  let handedToStream = false;
  try {
    const [st, lstatCheck, realDir, realWorkspace] = await Promise.all([
      fh.stat(),
      fsp.lstat(filePath).catch(() => null),
      fsp.realpath(path.dirname(filePath)),
      fsp.realpath(workspaceRootDir),
    ]);
    if (!st.isFile() || !lstatCheck || lstatCheck.isSymbolicLink() || lstatCheck.dev !== st.dev || lstatCheck.ino !== st.ino) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const expectedDirAbs = expectedRelDir ? path.join(realWorkspace, expectedRelDir) : realWorkspace;
    if (
      expectedRelDir
        ? realDir !== expectedDirAbs
        : realDir !== realWorkspace && !realDir.startsWith(realWorkspace + path.sep)
    ) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (expectedArtifact) {
      if (Number.isInteger(expectedArtifact.bytes) && st.size !== expectedArtifact.bytes) {
        res.writeHead(409);
        res.end("Artifact size integrity mismatch");
        return;
      }
      if (expectedArtifact.sha256) {
        const fdKey = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${expectedArtifact.sha256}`;
        if (!verifiedFdCache.has(fdKey)) {
          const actualSha = await hashOpenHandle(fh);
          if (actualSha !== expectedArtifact.sha256) {
            res.writeHead(409);
            res.end("Artifact SHA-256 integrity mismatch");
            return;
          }
          if (verifiedFdCache.size >= MAX_FD_CACHE) {
            const oldest = verifiedFdCache.values().next().value;
            if (oldest) verifiedFdCache.delete(oldest);
          }
          verifiedFdCache.add(fdKey);
        }
      }
    }

    const total = st.size;
    const rangeHeader = req.headers.range;
    let start = 0;
    let end = total - 1;
    let status = 200;
    const headers = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl,
    };

    if (rangeHeader) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
      if (!m || (m[1] === "" && m[2] === "")) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      if (m[1] === "") {
        const suffix = Number(m[2]);
        if (!Number.isInteger(suffix) || suffix <= 0) {
          res.writeHead(416, { "Content-Range": `bytes */${total}` });
          res.end();
          return;
        }
        start = Math.max(0, total - suffix);
        end = total - 1;
      } else {
        start = Number(m[1]);
        end = m[2] === "" ? total - 1 : Math.min(total - 1, Number(m[2]));
      }
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start >= total) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${total}`;
      headers["Content-Length"] = String(end - start + 1);
    } else {
      headers["Content-Length"] = String(total);
    }

    res.writeHead(status, headers);
    if (req.method === "HEAD" || total === 0) {
      res.end();
      return;
    }

    // Stream directly from the ALREADY-OPEN & VERIFIED FileHandle (positional `start..end`, zero reopen TOCTOU!).
    const stream = fh.createReadStream({ start, end, autoClose: true });
    handedToStream = true;
    const cleanup = () => {
      if (!stream.destroyed) stream.destroy();
    };
    res.once("close", cleanup);
    stream.once("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("Stream error");
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
    stream.pipe(res);
  } finally {
    if (!handedToStream && fh) {
      await fh.close().catch(() => {});
    }
  }
}

/**
 * Extract & cache a 480px-wide JPEG thumbnail for exact decoded frame `frameNum`
 * inside verified non-symlink `<workspace>/.cache/editorial-thumbs/<revId>/` (never mutating `revisions/<revId>/`).
 */
async function getRevisionFrameThumb(workspaceDir, revisionId, frameNum) {
  assertSafeId(revisionId, "revisionId");
  if (!Number.isInteger(frameNum) || frameNum < 0 || frameNum > 36000) {
    throw Object.assign(Error(`Invalid frame number: ${frameNum}`), { status: 400 });
  }
  const check = await verifyRevisionCached(workspaceDir, revisionId);
  if (!check.ok) {
    throw Object.assign(Error(`Revision unverified or missing: ${check.blockers.join("; ")}`), { status: 404 });
  }
  const filmPath = path.join(check.revisionDir, "film.mp4");
  const totalFrames = Number(check.manifest?.metadata?.qa?.video?.frames ?? check.manifest?.metadata?.summary?.framesTotal ?? 0);
  if (totalFrames > 0 && frameNum >= totalFrames) {
    throw Object.assign(Error(`Frame ${frameNum} out of range (total ${totalFrames})`), { status: 400 });
  }

  // Verify every container segment (`.cache/`, `editorial-thumbs/`, `<revId>/`) is a real local non-symlink directory!
  const thumbDir = await ensureSafeSubdir(workspaceDir, [".cache", "editorial-thumbs", revisionId]);
  const thumbPath = path.join(thumbDir, `f${String(frameNum).padStart(5, "0")}.jpg`);
  const existing = await fsp.lstat(thumbPath).catch(() => null);
  if (existing) {
    if (!existing.isFile() || existing.isSymbolicLink()) {
      throw Object.assign(Error("Cached thumbnail must be a regular local file"), { status: 400 });
    }
    return { thumbPath, thumbDir };
  }

  const tmpPath = `${thumbPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp.jpg`;
  try {
    await exec(
      "ffmpeg",
      [
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        filmPath,
        "-vf",
        `select='eq(n\\,${frameNum})',scale='min(iw,480)':-2:flags=lanczos`,
        "-fps_mode",
        "passthrough",
        "-frames:v",
        "1",
        "-q:v",
        "3",
        "-y",
        tmpPath,
      ],
      { maxBuffer: 8 * 1024 * 1024, timeout: 30000, windowsHide: true },
    );
    const outSt = await fsp.lstat(tmpPath).catch(() => null);
    if (!outSt || !outSt.isFile() || outSt.size === 0) {
      throw Object.assign(Error(`Frame ${frameNum} out of range or unreadable`), { status: 404 });
    }
    await fsp.rename(tmpPath, thumbPath);
    return { thumbPath, thumbDir };
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

function safeDecodeParam(raw, label) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(Error(`Invalid URL encoding for ${label}`), { status: 400 });
  }
}

async function readJsonBodyStrict(req, readBody, limitBytes) {
  const ct = String(req.headers["content-type"] || "");
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?\s*$/i.test(ct)) {
    throw Object.assign(Error("Expected Content-Type: application/json"), { status: 415 });
  }
  const raw = await readBody(req, limitBytes);
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw Object.assign(Error("Expected a JSON object body"), { status: 400 });
    }
    return parsed;
  } catch (err) {
    if (err?.status) throw err;
    throw Object.assign(Error("Malformed JSON request body"), { status: 400 });
  }
}

/**
 * Route dispatcher for `/api/editorial/*` mounted inside `server/studio-server.mjs`.
 * Restricted strictly to host-local requests (`onHost === true`) — never exposed to LAN/Tailscale peers.
 */
export async function handleEditorialRequest({
  req,
  res,
  pathname,
  onHost = true,
  editorialRoot,
  assetRoots = null,
  readBody,
  sendJson,
  broadcast,
}) {
  if (pathname !== "/api/editorial" && !pathname.startsWith("/api/editorial/")) return false;
  if (!onHost) {
    sendJson(req, res, 403, { error: "Editorial routes require a local host Bluedraft session." });
    return true;
  }
  const root = defaultEditorialRoot(editorialRoot);

  try {
    // GET /api/editorial/catalog[?workspace=<id>]
    if (pathname === "/api/editorial/catalog" && req.method === "GET") {
      let workspaceParam = null;
      if (req.url && req.url.includes("?")) {
        const u = new URL(req.url, "http://localhost");
        const ws = u.searchParams.get("workspace");
        if (ws && ws.trim()) workspaceParam = ws.trim();
      }
      const catalog = await getEditorialAssetCatalog(root, { assetRoots, workspaceId: workspaceParam });
      sendJson(req, res, 200, catalog);
      return true;
    }

    // GET /api/editorial/workspaces
    if ((pathname === "/api/editorial" || pathname === "/api/editorial/workspaces") && req.method === "GET") {
      const data = await listEditorialWorkspaces(root);
      sendJson(req, res, 200, data);
      return true;
    }

    // POST /api/editorial/workspaces
    if (pathname === "/api/editorial/workspaces" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 512 * 1024);
      const id = typeof body.id === "string" ? body.id.trim() : typeof body.workspace === "string" ? body.workspace.trim() : "";
      if (!id) {
        sendJson(req, res, 400, { error: "Missing workspace id" });
        return true;
      }
      const created = await createEditorialWorkspace(root, id, body, { assetRoots });
      broadcast?.({
        type: "editorial_updated",
        workspaceId: id,
        revisionId: created.result?.revisionId || null,
        action: "create",
      });
      const detail = await getEditorialWorkspaceDetail(root, id);
      sendJson(req, res, 201, { ok: true, created, workspace: detail });
      return true;
    }

    // Match /api/editorial/workspaces/:id[/...]
    const m = /^\/api\/editorial\/workspaces\/([^/]+)(?:\/(.*))?$/.exec(pathname);
    if (!m) {
      sendJson(req, res, 404, { error: `Unknown editorial route: ${pathname}` });
      return true;
    }
    const workspaceId = safeDecodeParam(m[1], "workspaceId");
    const tail = m[2] || "";

    // GET /api/editorial/workspaces/:id
    if (!tail && req.method === "GET") {
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, detail);
      return true;
    }

    // PUT /api/editorial/workspaces/:id/timeline
    if (tail === "timeline" && req.method === "PUT") {
      const body = await readJsonBodyStrict(req, readBody, 512 * 1024);
      const updated = await updateWorkspaceTimeline(root, workspaceId, body, { assetRoots });
      broadcast?.({
        type: "editorial_updated",
        workspaceId,
        revisionId: updated.result?.revisionId || null,
        action: updated.built ? "timeline_build" : "timeline_save",
      });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, updated, workspace: detail });
      return true;
    }

    // GET /api/editorial/workspaces/:id/notes
    if (tail === "notes" && req.method === "GET") {
      const notes = await getWorkspaceNotes(root, workspaceId);
      sendJson(req, res, 200, notes);
      return true;
    }

    // POST /api/editorial/workspaces/:id/notes
    if (tail === "notes" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 64 * 1024);
      const created = await createWorkspaceNote(root, workspaceId, body);
      broadcast?.({ type: "editorial_updated", workspaceId, action: "note_add", noteId: created.note.id });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 201, { ok: true, note: created.note, notes: created.summary, workspace: detail });
      return true;
    }

    // PATCH / DELETE /api/editorial/workspaces/:id/notes/:noteId
    const noteMatch = /^notes\/([^/]+)$/.exec(tail);
    if (noteMatch && req.method === "PATCH") {
      const noteId = safeDecodeParam(noteMatch[1], "noteId");
      const body = await readJsonBodyStrict(req, readBody, 64 * 1024);
      const patched = await patchWorkspaceNote(root, workspaceId, noteId, body);
      broadcast?.({ type: "editorial_updated", workspaceId, action: "note_update", noteId });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, note: patched.note, notes: patched.summary, workspace: detail });
      return true;
    }
    if (noteMatch && req.method === "DELETE") {
      const noteId = safeDecodeParam(noteMatch[1], "noteId");
      const removed = await removeWorkspaceNote(root, workspaceId, noteId);
      broadcast?.({ type: "editorial_updated", workspaceId, action: "note_delete", noteId });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, deletedId: removed.deletedId, notes: removed.summary, workspace: detail });
      return true;
    }

    // POST /api/editorial/workspaces/:id/export
    if (tail === "export" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 64 * 1024);
      const exported = await triggerWorkspaceExport(root, workspaceId, body);
      broadcast?.({ type: "editorial_updated", workspaceId, revisionId: exported.revisionId, action: "export" });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, export: exported, workspace: detail });
      return true;
    }

    // GET /api/editorial/workspaces/:id/exports/:revId/:fileName (strictly allowlisted + SHA-256 verified!)
    const expMatch = /^exports\/([^/]+)\/([a-zA-Z0-9._-]+)$/.exec(tail);
    if (expMatch && (req.method === "GET" || req.method === "HEAD")) {
      const dir = await resolveWorkspaceDir(root, workspaceId);
      const revId = safeDecodeParam(expMatch[1], "revisionId");
      const fileName = expMatch[2];
      assertSafeId(revId, "revisionId");
      const ALLOWED_EXPORT_FILES = new Map([
        ["film.mp4", "video/mp4"],
        ["cover.png", "image/png"],
        ["delivery.json", "application/json; charset=utf-8"],
        ["qa.json", "application/json; charset=utf-8"],
        ["SHA256SUMS.txt", "text/plain; charset=utf-8"],
        ["storyboard.png", "image/png"],
        ["captions.vtt", "text/vtt; charset=utf-8"],
        ["captions.srt", "application/x-subrip; charset=utf-8"],
        ...Object.values(DELIVERY_PROFILES).map((p) => [p.fileName, p.contentType]),
      ]);
      const contentType = ALLOWED_EXPORT_FILES.get(fileName);
      if (!contentType) {
        sendJson(req, res, 404, { error: `Unsupported export file: ${fileName}` });
        return true;
      }
      const verified = await verifyEditorialExportDir(dir, revId);
      if (!verified.ok) {
        sendJson(req, res, 404, { error: `Export unverified or missing: ${verified.reason}` });
        return true;
      }
      if (fileName !== "SHA256SUMS.txt" && !verified.checksums[fileName]) {
        sendJson(req, res, 404, { error: `Export ${revId} does not include ${fileName}` });
        return true;
      }
      await streamRangeFile(req, res, path.join(verified.revDir, fileName), dir, {
        contentType,
        cacheControl: "no-store",
        expectedRelDir: verified.expectedRelDir,
        ...(fileName !== "SHA256SUMS.txt" ? { expectedArtifact: { sha256: verified.checksums[fileName] } } : {}),
      });
      return true;
    }

    // GET /api/editorial/workspaces/:id/compare?a=<revA>&b=<revB>[&frame=<n>&mode=<diff|side_by_side|wipe>]
    if (tail === "compare" && req.method === "GET") {
      const u = new URL(req.url || pathname, "http://localhost");
      const revA = u.searchParams.get("a");
      const revB = u.searchParams.get("b");
      if (!revA || !revB) {
        sendJson(req, res, 400, { error: "Missing required query parameters `a` and `b` revision IDs" });
        return true;
      }
      const rawFrame = u.searchParams.get("frame");
      const frame = rawFrame !== null && rawFrame !== "" ? Number(rawFrame) : null;
      const mode = u.searchParams.get("mode") || "diff";
      const report = await compareWorkspaceRevisions(root, workspaceId, { revA, revB, frame, mode });
      sendJson(req, res, 200, report);
      return true;
    }

    // GET /api/editorial/workspaces/:id/compare/frame.png?a=<revA>&b=<revB>&frame=<n>&mode=<diff|side_by_side|wipe>[&split=0.5]
    if (tail === "compare/frame.png" && (req.method === "GET" || req.method === "HEAD")) {
      const dir = await resolveWorkspaceDir(root, workspaceId);
      const u = new URL(req.url || pathname, "http://localhost");
      const revA = u.searchParams.get("a");
      const revB = u.searchParams.get("b");
      const rawFrame = u.searchParams.get("frame");
      const mode = u.searchParams.get("mode") || "diff";
      const split = u.searchParams.get("split") !== null ? Number(u.searchParams.get("split")) : 0.5;
      if (!revA || !revB || rawFrame === null || rawFrame === "") {
        sendJson(req, res, 400, { error: "Missing required query parameters `a`, `b`, and `frame`" });
        return true;
      }
      const { pngPath, metrics } = await getRevisionCompareFrameImage(root, workspaceId, {
        revA,
        revB,
        frame: Number(rawFrame),
        mode,
        split,
      });
      res.setHeader("X-Compare-PSNR", String(metrics.psnrDb ?? ""));
      res.setHeader("X-Compare-MAE", String(metrics.mae ?? ""));
      res.setHeader("X-Compare-Changed-Pct", String(metrics.changedPixelsPct ?? ""));
      await streamRangeFile(req, res, pngPath, dir, {
        contentType: "image/png",
        cacheControl: "public, max-age=31536000, immutable",
        expectedRelDir: path.join(".cache", "editorial-compare"),
      });
      return true;
    }

    // POST /api/editorial/workspaces/:id/audio
    if (tail === "audio" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 64 * 1024);
      const result = await adjustWorkspaceAudio(root, workspaceId, body, { assetRoots });
      broadcast?.({ type: "editorial_updated", workspaceId, revisionId: result.revisionId, action: "audio" });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, result, workspace: detail });
      return true;
    }

    // POST /api/editorial/workspaces/:id/finish
    if (tail === "finish" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 256 * 1024);
      const result = await adjustWorkspaceFinish(root, workspaceId, body, { assetRoots });
      broadcast?.({ type: "editorial_updated", workspaceId, revisionId: result.revisionId, action: "finish" });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, result, workspace: detail });
      return true;
    }

    // POST /api/editorial/workspaces/:id/build
    if (tail === "build" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 256 * 1024);
      if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
        throw Object.assign(Error("dryRun must be a boolean"), { status: 400 });
      }
      if (body.label !== undefined && body.label !== null && (typeof body.label !== "string" || body.label.length > 64)) {
        throw Object.assign(Error("label must be a string up to 64 characters"), { status: 400 });
      }
      const result = await triggerWorkspaceBuild(
        root,
        workspaceId,
        { dryRun: Boolean(body.dryRun), label: body.label || null },
        { assetRoots },
      );
      if (!result.dryRun) {
        broadcast?.({ type: "editorial_updated", workspaceId, revisionId: result.revisionId, action: "build" });
      }
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, result, workspace: detail });
      return true;
    }

    // POST /api/editorial/workspaces/:id/rollback
    if (tail === "rollback" && req.method === "POST") {
      const body = await readJsonBodyStrict(req, readBody, 64 * 1024);
      if (typeof body.revisionId !== "string" || !body.revisionId.trim()) {
        sendJson(req, res, 400, { error: "Missing revisionId" });
        return true;
      }
      const rolled = await triggerWorkspaceRollback(root, workspaceId, body.revisionId.trim());
      broadcast?.({ type: "editorial_updated", workspaceId, revisionId: rolled.revisionId, action: "rollback" });
      const detail = await getEditorialWorkspaceDetail(root, workspaceId);
      sendJson(req, res, 200, { ok: true, rollback: rolled, workspace: detail });
      return true;
    }

    // GET /api/editorial/workspaces/:id/current/film.mp4
    if (tail === "current/film.mp4" && (req.method === "GET" || req.method === "HEAD")) {
      const dir = await resolveWorkspaceDir(root, workspaceId);
      const accepted = await readAccepted(dir, { verify: true, requiredArtifacts: ["film.mp4"] });
      if (!accepted) {
        sendJson(req, res, 404, { error: "No accepted revision" });
        return true;
      }
      if (!accepted.verified) {
        sendJson(req, res, 409, { error: `Accepted revision failed integrity verification: ${(accepted.blockers || []).join("; ")}` });
        return true;
      }
      const filmPath = path.join(accepted.revisionDir, "film.mp4");
      await streamRangeFile(req, res, filmPath, dir, {
        contentType: "video/mp4",
        cacheControl: "no-store",
        expectedRelDir: path.join("revisions", accepted.accepted.revisionId),
        expectedArtifact: accepted.manifest?.artifacts?.["film.mp4"] || null,
      });
      return true;
    }

    // GET /api/editorial/workspaces/:id/revisions/:revId/film.mp4
    const revFilm = /^revisions\/([^/]+)\/film\.mp4$/.exec(tail);
    if (revFilm && (req.method === "GET" || req.method === "HEAD")) {
      const dir = await resolveWorkspaceDir(root, workspaceId);
      const revId = safeDecodeParam(revFilm[1], "revisionId");
      assertSafeId(revId, "revisionId");
      const check = await verifyRevisionCached(dir, revId);
      if (!check.ok) {
        sendJson(req, res, 404, { error: `Revision unverified or missing: ${check.blockers.join("; ")}` });
        return true;
      }
      const filmPath = path.join(check.revisionDir, "film.mp4");
      await streamRangeFile(req, res, filmPath, dir, {
        contentType: "video/mp4",
        cacheControl: "public, max-age=31536000, immutable",
        expectedRelDir: path.join("revisions", revId),
        expectedArtifact: check.manifest?.artifacts?.["film.mp4"] || null,
      });
      return true;
    }

    // GET /api/editorial/workspaces/:id/revisions/:revId/(storyboard.png|captions.vtt|captions.srt)
    const revAsset = /^revisions\/([^/]+)\/(storyboard\.png|captions\.vtt|captions\.srt)$/.exec(tail);
    if (revAsset && (req.method === "GET" || req.method === "HEAD")) {
      const dir = await resolveWorkspaceDir(root, workspaceId);
      const revId = safeDecodeParam(revAsset[1], "revisionId");
      const assetFile = revAsset[2];
      assertSafeId(revId, "revisionId");
      const check = await verifyRevisionCached(dir, revId);
      if (!check.ok) {
        sendJson(req, res, 404, { error: `Revision unverified or missing: ${check.blockers.join("; ")}` });
        return true;
      }
      const art = check.manifest?.artifacts?.[assetFile];
      if (!art) {
        sendJson(req, res, 404, { error: `Revision ${revId} does not contain ${assetFile}` });
        return true;
      }
      const ct =
        assetFile === "storyboard.png"
          ? "image/png"
          : assetFile === "captions.vtt"
            ? "text/vtt; charset=utf-8"
            : "application/x-subrip; charset=utf-8";
      await streamRangeFile(req, res, path.join(check.revisionDir, assetFile), dir, {
        contentType: ct,
        cacheControl: "public, max-age=31536000, immutable",
        expectedRelDir: path.join("revisions", revId),
        expectedArtifact: art,
      });
      return true;
    }

    // GET /api/editorial/workspaces/:id/revisions/:revId/frame/:n.jpg
    const revFrame = /^revisions\/([^/]+)\/frame\/(\d+)\.jpg$/.exec(tail);
    if (revFrame && (req.method === "GET" || req.method === "HEAD")) {
      const dir = await resolveWorkspaceDir(root, workspaceId);
      const revId = safeDecodeParam(revFrame[1], "revisionId");
      const frameNum = Number(revFrame[2]);
      const { thumbPath } = await getRevisionFrameThumb(dir, revId, frameNum);
      await streamRangeFile(req, res, thumbPath, dir, {
        contentType: "image/jpeg",
        cacheControl: "public, max-age=31536000, immutable",
        expectedRelDir: path.join(".cache", "editorial-thumbs", revId),
      });
      return true;
    }

    sendJson(req, res, 404, { error: `Unknown editorial route: ${pathname}` });
    return true;
  } catch (err) {
    const status = Number.isInteger(err?.status)
      ? err.status
      : /Cannot rollback|Invalid|Unknown|must be|Missing|out of range|Malformed/.test(err?.message || "")
        ? 400
        : 500;
    const savedWsId = err?.updatedWorkspaceId || err?.createdWorkspaceId || err?.conflictWorkspaceId || null;
    const workspace = savedWsId ? await getEditorialWorkspaceDetail(root, savedWsId).catch(() => null) : null;
    sendJson(req, res, status, {
      error: err?.message || String(err),
      ...(err?.verdicts ? { verdicts: err.verdicts } : {}),
      ...(err?.timelineSha256 ? { timelineSha256: err.timelineSha256, savedDraft: Boolean(err.savedDraft) } : {}),
      ...(workspace ? { workspace } : {}),
    });
    return true;
  }
}
