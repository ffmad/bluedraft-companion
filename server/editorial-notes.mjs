// Frame-pinned director review notes, canonical 3-tier film verdicts (Technical / Visual / Release),
// verified delivery bundle export (`film.mp4` + `cover.png` + `qa.json` + `delivery.json` + `SHA256SUMS.txt`),
// and bounded local asset catalog discovery for BlueDraft Editorial Studio & MCP.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { resolveProjectGlb } from "./sequence-reel.mjs";
import { isValidCoherentFilmQa, stableStringify, validateTimeline } from "./editorial.mjs";
import { isValidCoherentMotionQa } from "./motion-qa.mjs";
import { isValidCoherentContinuityQa } from "./editorial-continuity.mjs";
import { isValidCoherentCinematographyQa } from "./cinematography.mjs";
import { transcodeDeliveryProfile, validateDeliveryProfiles } from "./editorial-delivery.mjs";
import {
  assertSafeId,
  atomicWriteJson,
  ensureSafeSubdir,
  readAccepted,
  recoverWorkspace,
  sha256File,
  withWorkspaceLock,
} from "./revision-store.mjs";

const exec = promisify(execFile);

export const EDITORIAL_NOTES_SCHEMA = "bluedraft.editorial.notes.v1";
export const EDITORIAL_VERDICTS_SCHEMA = "bluedraft.editorial.verdicts.v1";
export const EDITORIAL_DELIVERY_SCHEMA = "bluedraft.editorial.delivery.v1";
export const EDITORIAL_EXPORT_POINTER_SCHEMA = "bluedraft.editorial.export.pointer.v1";

const SAFE_NOTE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const FF_COMMON = ["-hide_banner", "-nostdin", "-xerror", "-v", "error", "-protocol_whitelist", "file,pipe"];
const EXEC_LIMITS = { maxBuffer: 16 * 1024 * 1024, timeout: 60000, windowsHide: true };

function round6(x) {
  return Math.round(x * 1e6) / 1e6;
}

async function atomicWriteText(targetPath, text) {
  const dir = path.dirname(targetPath);
  const tmp = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const fh = await fsp.open(tmp, "w", 0o644);
  try {
    await fh.writeFile(text, "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, targetPath);
}

/**
 * Parse and verify `<workspace>/exports/<revId>/current.json` pointer and its immutable target
 * `<workspace>/exports/<revId>/versions/<exportId>/SHA256SUMS.txt` against on-disk regular non-symlink files.
 */
export async function verifyEditorialExportDir(workspaceDir, revisionId) {
  assertSafeId(revisionId, "revisionId");
  const exportsRoot = path.join(workspaceDir, "exports");
  const revRoot = path.join(exportsRoot, revisionId);
  const pointerPath = path.join(revRoot, "current.json");
  const versionsRoot = path.join(revRoot, "versions");

  const [rootSt, revRootSt, ptrSt, verRootSt] = await Promise.all([
    fsp.lstat(exportsRoot).catch(() => null),
    fsp.lstat(revRoot).catch(() => null),
    fsp.lstat(pointerPath).catch(() => null),
    fsp.lstat(versionsRoot).catch(() => null),
  ]);
  if (
    !rootSt || !rootSt.isDirectory() || rootSt.isSymbolicLink() ||
    !revRootSt || !revRootSt.isDirectory() || revRootSt.isSymbolicLink() ||
    !ptrSt || !ptrSt.isFile() || ptrSt.isSymbolicLink() ||
    !verRootSt || !verRootSt.isDirectory() || verRootSt.isSymbolicLink()
  ) {
    return { ok: false, reason: "Export pointer or versions directory missing or symlinked", checksums: null };
  }

  let pointer;
  try {
    pointer = JSON.parse(await fsp.readFile(pointerPath, "utf8"));
  } catch {
    return { ok: false, reason: "Malformed export current.json pointer", checksums: null };
  }
  if (
    !pointer ||
    typeof pointer !== "object" ||
    Array.isArray(pointer) ||
    pointer.schema !== EDITORIAL_EXPORT_POINTER_SCHEMA ||
    pointer.revisionId !== revisionId ||
    typeof pointer.exportId !== "string" ||
    typeof pointer.deliverySha256 !== "string" ||
    !/^[0-9a-f]{64}$/i.test(pointer.deliverySha256)
  ) {
    return { ok: false, reason: "Invalid or incomplete export current.json pointer", checksums: null };
  }
  const expectedDeliverySha = pointer.deliverySha256.toLowerCase();
  try {
    assertSafeId(pointer.exportId, "exportId");
  } catch {
    return { ok: false, reason: "Invalid exportId in current.json pointer", checksums: null };
  }

  const versionDir = path.join(versionsRoot, pointer.exportId);
  const verSt = await fsp.lstat(versionDir).catch(() => null);
  if (!verSt || !verSt.isDirectory() || verSt.isSymbolicLink()) {
    return { ok: false, reason: "Referenced immutable export version directory missing or symlinked", checksums: null };
  }

  const sumsPath = path.join(versionDir, "SHA256SUMS.txt");
  const sumSt = await fsp.lstat(sumsPath).catch(() => null);
  if (!sumSt || !sumSt.isFile() || sumSt.isSymbolicLink()) {
    return { ok: false, reason: "SHA256SUMS.txt missing or symlinked", checksums: null };
  }
  const lines = (await fsp.readFile(sumsPath, "utf8")).split(/\r?\n/).filter((l) => l.trim());
  const checksums = {};
  for (const line of lines) {
    const m = /^([0-9a-f]{64})  ([a-zA-Z0-9._-]+)$/i.exec(line);
    if (!m) return { ok: false, reason: "Malformed SHA256SUMS.txt line", checksums: null };
    checksums[m[2]] = m[1].toLowerCase();
  }
  const required = ["film.mp4", "cover.png", "qa.json", "delivery.json"];
  const fileSizes = {};
  for (const name of required) {
    if (!checksums[name]) return { ok: false, reason: `Missing checksum for ${name}`, checksums: null };
    const fPath = path.join(versionDir, name);
    const fSt = await fsp.lstat(fPath).catch(() => null);
    if (!fSt || !fSt.isFile() || fSt.isSymbolicLink()) {
      return { ok: false, reason: `Export file ${name} missing or symlinked`, checksums: null };
    }
    const actual = await sha256File(fPath);
    if (actual !== checksums[name]) {
      return { ok: false, reason: `Export file ${name} SHA-256 mismatch`, checksums: null };
    }
    fileSizes[name] = fSt.size;
  }
  if (expectedDeliverySha !== checksums["delivery.json"]) {
    return { ok: false, reason: "Export pointer deliverySha256 disagrees with SHA256SUMS.txt", checksums: null };
  }

  // Cross-verify immutable delivery.json contents against pointer AND all 3 referenced artifacts!
  let delivery;
  try {
    delivery = JSON.parse(await fsp.readFile(path.join(versionDir, "delivery.json"), "utf8"));
  } catch {
    return { ok: false, reason: "Malformed delivery.json in export version", checksums: null };
  }
  if (
    !delivery ||
    typeof delivery !== "object" ||
    Array.isArray(delivery) ||
    delivery.schema !== EDITORIAL_DELIVERY_SCHEMA ||
    delivery.revisionId !== revisionId ||
    delivery.exportId !== pointer.exportId ||
    !delivery.artifacts ||
    typeof delivery.artifacts !== "object"
  ) {
    return { ok: false, reason: "delivery.json schema, revisionId, exportId, or artifacts mismatch", checksums: null };
  }
  for (const [name, rec] of Object.entries(delivery.artifacts)) {
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) {
      return { ok: false, reason: `Unsafe artifact filename in delivery.json: ${name}`, checksums: null };
    }
    if (!checksums[name]) {
      return { ok: false, reason: `delivery.json artifact ${name} missing from SHA256SUMS.txt`, checksums: null };
    }
    let diskBytes = fileSizes[name];
    if (diskBytes === undefined) {
      const fPath = path.join(versionDir, name);
      const fSt = await fsp.lstat(fPath).catch(() => null);
      if (!fSt || !fSt.isFile() || fSt.isSymbolicLink()) {
        return { ok: false, reason: `Export artifact ${name} missing or symlinked`, checksums: null };
      }
      const actual = await sha256File(fPath);
      if (actual !== checksums[name]) {
        return { ok: false, reason: `Export artifact ${name} SHA-256 mismatch`, checksums: null };
      }
      diskBytes = fSt.size;
      fileSizes[name] = diskBytes;
    }
    if (
      !rec ||
      typeof rec.sha256 !== "string" ||
      rec.sha256.toLowerCase() !== checksums[name] ||
      !Number.isInteger(rec.bytes) ||
      rec.bytes !== diskBytes
    ) {
      return { ok: false, reason: `delivery.json artifacts[${name}] disagrees with on-disk file or SHA256SUMS.txt`, checksums: null };
    }
  }
  for (const name of ["film.mp4", "cover.png", "qa.json"]) {
    if (!delivery.artifacts[name]) {
      return { ok: false, reason: `delivery.json missing required artifact ${name}`, checksums: null };
    }
  }
  if (
    typeof delivery.video?.sha256 !== "string" ||
    delivery.video.sha256.toLowerCase() !== checksums["film.mp4"] ||
    typeof delivery.cover?.sha256 !== "string" ||
    delivery.cover.sha256.toLowerCase() !== checksums["cover.png"]
  ) {
    return { ok: false, reason: "delivery.json video/cover digests disagree with verified artifacts", checksums: null };
  }
  return {
    ok: true,
    reason: null,
    exportId: pointer.exportId,
    checksums,
    pointer,
    delivery,
    revDir: versionDir,
    expectedRelDir: path.join("exports", revisionId, "versions", pointer.exportId),
  };
}

function stableTimelineHash(timeline) {
  if (!timeline || typeof timeline !== "object") return null;
  try {
    const clean = validateTimeline(timeline);
    return createHash("sha256").update(stableStringify(clean)).digest("hex");
  } catch {
    return createHash("sha256").update(stableStringify(timeline)).digest("hex");
  }
}

/**
 * Determine whether the editable draft `timeline.json` differs meaningfully from the accepted revision's
 * immutable `timeline.resolved.json`. Returns `{ draftModified, draftHash, acceptedHash }`.
 */
export async function computeDraftModificationState(workspaceDir, timeline, accepted) {
  if (!accepted?.verified || !accepted.revisionDir) {
    return { draftModified: false, draftHash: stableTimelineHash(timeline), acceptedHash: null };
  }
  if (!timeline) {
    return { draftModified: false, draftHash: null, acceptedHash: null };
  }
  const resolvedPath = path.join(accepted.revisionDir, "timeline.resolved.json");
  let acceptedTimeline = null;
  try {
    const st = await fsp.lstat(resolvedPath);
    if (st.isFile() && !st.isSymbolicLink()) {
      const raw = JSON.parse(await fsp.readFile(resolvedPath, "utf8"));
      const { source: _s, revisionId: _r, ...clean } = raw;
      acceptedTimeline = clean;
    }
  } catch {
    acceptedTimeline = null;
  }
  if (!acceptedTimeline) {
    return { draftModified: false, draftHash: stableTimelineHash(timeline), acceptedHash: null };
  }
  const draftHash = stableTimelineHash(timeline);
  const acceptedHash = stableTimelineHash(acceptedTimeline);
  return {
    draftModified: Boolean(draftHash && acceptedHash && draftHash !== acceptedHash),
    draftHash,
    acceptedHash,
  };
}

function inferShotIdForFrame(frame, shots = []) {
  if (!Array.isArray(shots) || !shots.length) return null;
  let cursor = 0;
  for (const s of shots) {
    const count = Number(s.framesTotal ?? 0);
    if (count > 0 && frame >= cursor && frame < cursor + count) return s.id || null;
    cursor += count;
  }
  return shots.at(-1)?.id || null;
}

function normalizeNoteRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.id !== "string" || !SAFE_NOTE_ID.test(raw.id)) return null;
  if (typeof raw.frame !== "number" || !Number.isInteger(raw.frame) || raw.frame < 0 || raw.frame > 36000) return null;
  const frame = raw.frame;
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (!text) return null;
  const severity = raw.severity === "note" ? "note" : "blocker";
  const status = raw.status === "resolved" ? "resolved" : "open";
  const timeS = Number.isFinite(Number(raw.timeS)) && Number(raw.timeS) >= 0 ? round6(Number(raw.timeS)) : 0;
  return {
    id: raw.id,
    frame,
    timeS,
    shotId: typeof raw.shotId === "string" && raw.shotId.trim() ? raw.shotId.trim() : null,
    revisionId: typeof raw.revisionId === "string" && raw.revisionId.trim() ? raw.revisionId.trim() : null,
    text: text.slice(0, 1000),
    severity,
    status,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    resolvedAt: status === "resolved" && typeof raw.resolvedAt === "string" ? raw.resolvedAt : null,
    resolvedByRevisionId:
      status === "resolved" && typeof raw.resolvedByRevisionId === "string" ? raw.resolvedByRevisionId : null,
    resolutionNote:
      typeof raw.resolutionNote === "string" && raw.resolutionNote.trim() ? raw.resolutionNote.trim().slice(0, 500) : null,
  };
}

function summarizeNotes(notes) {
  let openCount = 0;
  let openBlockerCount = 0;
  let resolvedCount = 0;
  for (const n of notes) {
    if (n.status === "resolved") resolvedCount++;
    else {
      openCount++;
      if (n.severity === "blocker") openBlockerCount++;
    }
  }
  return {
    schema: EDITORIAL_NOTES_SCHEMA,
    notes,
    totalCount: notes.length,
    openCount,
    openBlockerCount,
    resolvedCount,
  };
}

async function loadNotesRaw(workspaceDir) {
  const notesPath = path.join(workspaceDir, "review_notes.json");
  let st = null;
  try {
    st = await fsp.lstat(notesPath);
  } catch (err) {
    if (err?.code === "ENOENT") return { notesPath, notes: [] };
    throw err;
  }
  if (!st.isFile() || st.isSymbolicLink()) {
    throw Object.assign(Error("review_notes.json must be a local regular file"), { status: 400 });
  }
  let parsed;
  try {
    parsed = JSON.parse(await fsp.readFile(notesPath, "utf8"));
  } catch (err) {
    throw Object.assign(Error(`Malformed review_notes.json: ${err.message}`), { status: 400 });
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.schema !== EDITORIAL_NOTES_SCHEMA ||
    !Array.isArray(parsed.notes)
  ) {
    throw Object.assign(
      Error(`Malformed review_notes.json: expected schema ${EDITORIAL_NOTES_SCHEMA} with notes array`),
      { status: 400 },
    );
  }
  const notes = [];
  for (let i = 0; i < parsed.notes.length; i++) {
    const rec = normalizeNoteRecord(parsed.notes[i]);
    if (!rec) {
      throw Object.assign(Error(`Malformed review_notes.json: invalid note record at index ${i}`), { status: 400 });
    }
    notes.push(rec);
  }
  notes.sort((a, b) => a.frame - b.frame || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { notesPath, notes };
}

/**
 * Read all frame-pinned director review notes for a workspace.
 */
export async function readEditorialNotes(workspaceDir, { status = "all" } = {}) {
  const { notes } = await loadNotesRaw(workspaceDir);
  const full = summarizeNotes(notes);
  if (status === "open" || status === "resolved") {
    return {
      ...full,
      notes: notes.filter((n) => n.status === status),
    };
  }
  return full;
}

/**
 * Create a new frame-pinned director review note under cross-process workspace lock.
 * Binds optional `expectedRevisionId` to the verified accepted revision (409 on drift)
 * and derives canonical `timeS` & `shotId` strictly from verified accepted metadata.
 */
export async function addEditorialNote(workspaceDir, payload = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(Error("Review note payload must be an object"), { status: 400 });
  }
  const allowed = new Set(["frame", "timeS", "shotId", "text", "severity", "expectedRevisionId"]);
  for (const k of Object.keys(payload)) {
    if (!allowed.has(k)) throw Object.assign(Error(`Unknown review note field: ${k}`), { status: 400 });
  }
  if (typeof payload.frame !== "number" || !Number.isInteger(payload.frame) || payload.frame < 0 || payload.frame > 36000) {
    throw Object.assign(Error("Review note `frame` must be an integer in [0..36000]"), { status: 400 });
  }
  const frame = payload.frame;
  if (typeof payload.text !== "string" || !payload.text.trim()) {
    throw Object.assign(Error("Review note `text` must be a non-empty string"), { status: 400 });
  }
  const text = payload.text.trim();
  if (text.length > 1000) {
    throw Object.assign(Error("Review note `text` must be <= 1000 characters"), { status: 400 });
  }
  const severity = payload.severity === undefined ? "blocker" : payload.severity;
  if (severity !== "blocker" && severity !== "note") {
    throw Object.assign(Error("Review note `severity` must be 'blocker' or 'note'"), { status: 400 });
  }
  if (payload.timeS !== undefined && (typeof payload.timeS !== "number" || !Number.isFinite(payload.timeS) || payload.timeS < 0)) {
    throw Object.assign(Error("Review note `timeS` must be a finite number >= 0"), { status: 400 });
  }
  if (payload.shotId !== undefined && payload.shotId !== null && (typeof payload.shotId !== "string" || payload.shotId.length > 64)) {
    throw Object.assign(Error("Review note `shotId` must be a string up to 64 characters"), { status: 400 });
  }
  let expectedRevisionId = null;
  if (payload.expectedRevisionId !== undefined && payload.expectedRevisionId !== null) {
    expectedRevisionId = assertSafeId(payload.expectedRevisionId, "expectedRevisionId");
  }

  return withWorkspaceLock(workspaceDir, async () => {
    const [{ notesPath, notes }, accepted] = await Promise.all([
      loadNotesRaw(workspaceDir),
      readAccepted(workspaceDir, { verify: true, requiredArtifacts: ["film.mp4"] }).catch(() => null),
    ]);
    if (expectedRevisionId) {
      if (!accepted || !accepted.verified || accepted.accepted?.revisionId !== expectedRevisionId) {
        throw Object.assign(
          Error(
            `Accepted revision drifted while adding note: expected ${expectedRevisionId}, active is ${accepted?.verified ? accepted.accepted.revisionId : "unverified/none"}`,
          ),
          { status: 409 },
        );
      }
    }
    const verifiedMeta = accepted?.verified ? accepted.manifest?.metadata || {} : null;
    const totalFrames = Number(verifiedMeta?.qa?.video?.frames ?? verifiedMeta?.summary?.framesTotal ?? 0);
    if (verifiedMeta && totalFrames > 0 && frame >= totalFrames) {
      throw Object.assign(Error(`Review note frame ${frame} out of range (accepted film has ${totalFrames} frames)`), {
        status: 400,
      });
    }

    let derivedTimeS;
    let derivedShotId;
    if (verifiedMeta) {
      const fps = Number(verifiedMeta.fps ?? verifiedMeta.qa?.video?.fps ?? 24);
      const safeFps = Math.max(1, fps);
      const pts = Array.isArray(verifiedMeta.picturePts) ? verifiedMeta.picturePts : null;
      const frameStart = pts && Number.isFinite(pts[frame]) ? pts[frame] : frame / safeFps;
      const totalDur = Number(verifiedMeta.qa?.video?.duration ?? totalFrames / safeFps);
      const frameEnd =
        pts && Number.isFinite(pts[frame + 1])
          ? pts[frame + 1]
          : frame + 1 < totalFrames
            ? (frame + 1) / safeFps
            : Math.max(frameStart, totalDur);
      if (payload.timeS !== undefined) {
        // Strict non-overlapping half-open presentation interval [frameStart, frameEnd) so every timestamp
        // maps uniquely to ONE frame (with [frameStart, frameEnd] on the final frame).
        const t = payload.timeS;
        const inInterval =
          frame + 1 < totalFrames
            ? t >= frameStart && t < frameEnd
            : t >= frameStart && t <= frameEnd;
        if (!inInterval) {
          throw Object.assign(
            Error(
              `Review note timeS ${t}s does not fall in presented frame f${frame} interval [${round6(frameStart)}s, ${round6(frameEnd)}s${frame + 1 < totalFrames ? ")" : "]"}`,
            ),
            { status: 400 },
          );
        }
      }
      derivedTimeS = round6(frameStart);
      const canonicalShot = inferShotIdForFrame(frame, verifiedMeta.shots);
      if (typeof payload.shotId === "string" && payload.shotId.trim() && canonicalShot && payload.shotId.trim() !== canonicalShot) {
        throw Object.assign(
          Error(`Review note shotId ${payload.shotId.trim()} disagrees with verified shot ${canonicalShot} at f${frame}`),
          { status: 400 },
        );
      }
      derivedShotId = canonicalShot;
    } else {
      derivedTimeS = payload.timeS !== undefined ? round6(payload.timeS) : round6(frame / 24);
      derivedShotId = typeof payload.shotId === "string" && payload.shotId.trim() ? payload.shotId.trim() : null;
    }

    const nextNum = String(notes.length + 1).padStart(4, "0");
    const id = `note-${nextNum}-${randomBytes(4).toString("hex")}`;
    const note = {
      id,
      frame,
      timeS: derivedTimeS,
      shotId: derivedShotId,
      revisionId: accepted?.verified ? accepted.accepted.revisionId : null,
      text,
      severity,
      status: "open",
      createdAt: new Date().toISOString(),
      resolvedAt: null,
      resolvedByRevisionId: null,
      resolutionNote: null,
    };
    const nextNotes = [...notes, note].sort(
      (a, b) => a.frame - b.frame || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    await atomicWriteJson(notesPath, { schema: EDITORIAL_NOTES_SCHEMA, notes: nextNotes });
    return { note, summary: summarizeNotes(nextNotes) };
  });
}

/**
 * Resolve, reopen, or update an existing frame-pinned director review note under cross-process lock.
 * Binds optional `expectedRevisionId` to the verified accepted revision (409 on drift).
 */
export async function updateEditorialNote(workspaceDir, noteId, patch = {}) {
  if (typeof noteId !== "string" || !SAFE_NOTE_ID.test(noteId)) {
    throw Object.assign(Error(`Invalid review note id: ${noteId}`), { status: 400 });
  }
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw Object.assign(Error("Review note update payload must be an object"), { status: 400 });
  }
  const allowed = new Set(["status", "text", "severity", "resolutionNote", "expectedRevisionId"]);
  const keys = Object.keys(patch);
  const mutationKeys = keys.filter((k) => k !== "expectedRevisionId");
  if (!mutationKeys.length) {
    throw Object.assign(Error("Provide at least one of status, text, severity, or resolutionNote"), { status: 400 });
  }
  for (const k of keys) {
    if (!allowed.has(k)) throw Object.assign(Error(`Unknown review note update field: ${k}`), { status: 400 });
  }
  let expectedRevisionId = null;
  if (patch.expectedRevisionId !== undefined && patch.expectedRevisionId !== null) {
    expectedRevisionId = assertSafeId(patch.expectedRevisionId, "expectedRevisionId");
  }
  if (patch.status !== undefined && patch.status !== "open" && patch.status !== "resolved") {
    throw Object.assign(Error("Review note `status` must be 'open' or 'resolved'"), { status: 400 });
  }
  if (patch.severity !== undefined && patch.severity !== "blocker" && patch.severity !== "note") {
    throw Object.assign(Error("Review note `severity` must be 'blocker' or 'note'"), { status: 400 });
  }
  if (patch.text !== undefined) {
    if (typeof patch.text !== "string" || !patch.text.trim() || patch.text.trim().length > 1000) {
      throw Object.assign(Error("Review note `text` must be a non-empty string up to 1000 characters"), { status: 400 });
    }
  }
  if (patch.resolutionNote !== undefined && patch.resolutionNote !== null) {
    if (typeof patch.resolutionNote !== "string" || patch.resolutionNote.length > 500) {
      throw Object.assign(Error("Review note `resolutionNote` must be a string up to 500 characters"), { status: 400 });
    }
  }

  return withWorkspaceLock(workspaceDir, async () => {
    const [{ notesPath, notes }, accepted] = await Promise.all([
      loadNotesRaw(workspaceDir),
      readAccepted(workspaceDir, { verify: true, requiredArtifacts: ["film.mp4"] }).catch(() => null),
    ]);
    if (expectedRevisionId) {
      if (!accepted || !accepted.verified || accepted.accepted?.revisionId !== expectedRevisionId) {
        throw Object.assign(
          Error(
            `Accepted revision drifted while updating note: expected ${expectedRevisionId}, active is ${accepted?.verified ? accepted.accepted.revisionId : "unverified/none"}`,
          ),
          { status: 409 },
        );
      }
    }
    const idx = notes.findIndex((n) => n.id === noteId);
    if (idx < 0) {
      throw Object.assign(Error(`Review note not found: ${noteId}`), { status: 404 });
    }
    const cur = notes[idx];
    const nextStatus = patch.status ?? cur.status;
    const updated = {
      ...cur,
      ...(patch.text !== undefined ? { text: patch.text.trim() } : {}),
      ...(patch.severity !== undefined ? { severity: patch.severity } : {}),
      status: nextStatus,
      resolvedAt:
        nextStatus === "resolved"
          ? cur.status === "resolved" && cur.resolvedAt
            ? cur.resolvedAt
            : new Date().toISOString()
          : null,
      resolvedByRevisionId:
        nextStatus === "resolved"
          ? accepted?.verified
            ? accepted.accepted.revisionId
            : cur.resolvedByRevisionId ?? null
          : null,
      resolutionNote:
        patch.resolutionNote !== undefined
          ? patch.resolutionNote?.trim() || null
          : nextStatus === "open"
            ? null
            : cur.resolutionNote,
    };
    const nextNotes = [...notes];
    nextNotes[idx] = updated;
    await atomicWriteJson(notesPath, { schema: EDITORIAL_NOTES_SCHEMA, notes: nextNotes });
    return { note: updated, summary: summarizeNotes(nextNotes) };
  });
}

/**
 * Delete a frame-pinned director review note under cross-process lock.
 */
export async function deleteEditorialNote(workspaceDir, noteId) {
  if (typeof noteId !== "string" || !SAFE_NOTE_ID.test(noteId)) {
    throw Object.assign(Error(`Invalid review note id: ${noteId}`), { status: 400 });
  }
  return withWorkspaceLock(workspaceDir, async () => {
    const { notesPath, notes } = await loadNotesRaw(workspaceDir);
    const idx = notes.findIndex((n) => n.id === noteId);
    if (idx < 0) {
      throw Object.assign(Error(`Review note not found: ${noteId}`), { status: 404 });
    }
    const nextNotes = notes.filter((n) => n.id !== noteId);
    await atomicWriteJson(notesPath, { schema: EDITORIAL_NOTES_SCHEMA, notes: nextNotes });
    return { deletedId: noteId, summary: summarizeNotes(nextNotes) };
  });
}

/**
 * Single canonical fail-closed 3-tier film verdict derivation (`Technical / Visual / Release`)
 * matching `ProduceVerdicts` (`src/types.ts` & `VerdictBadges.vue`) shared across HTTP API,
 * Studio UI, Delivery Export, CLI, and MCP.
 */
export function deriveEditorialVerdicts({
  accepted,
  notesSummary = null,
  notesError = null,
  draftModified = false,
  timelineError = null,
} = {}) {
  const technicalBlockers = [];
  const visualBlockers = [];
  const visualUncertain = [];

  if (timelineError) {
    technicalBlockers.push(`Timeline error: ${timelineError}`);
  }
  if (notesError) {
    visualBlockers.push(`Review notes unreadable: ${notesError}`);
  }
  if (!accepted) {
    technicalBlockers.push("No accepted revision has been built yet.");
  } else {
    if (!accepted.verified) {
      const reasons = Array.isArray(accepted.blockers) && accepted.blockers.length
        ? accepted.blockers
        : ["Accepted revision failed SHA-256 integrity verification"];
      technicalBlockers.push(...reasons);
    }
    const qa = accepted.manifest?.metadata?.qa ?? accepted.qa ?? null;
    if (!qa || typeof qa !== "object" || Array.isArray(qa)) {
      technicalBlockers.push("Accepted revision is missing QA report");
    } else {
      // Fail closed on ANY explicit technical blockers even if `qa.ok === true`!
      if (Array.isArray(qa.blockers) && qa.blockers.length > 0) {
        technicalBlockers.push(...qa.blockers.map((b) => String(b)));
      }
      if (qa.ok !== true) {
        if (!Array.isArray(qa.blockers) || qa.blockers.length === 0) {
          technicalBlockers.push("Technical film QA did not pass");
        }
      }
      if (!qa.video || qa.video.videoStreamMatched !== true) {
        technicalBlockers.push("Video bitstream did not match lossless -c:v copy");
      }
    }
  }

  const technicalPassed = technicalBlockers.length === 0;

  const qa = accepted?.manifest?.metadata?.qa ?? accepted?.qa ?? null;
  const audioSyncSkipped = Boolean(qa?.audio && qa.audio.sync?.enabled !== true);
  const filmQa = qa?.filmQa ?? null;
  const motionQa = qa?.motionQa ?? null;
  const continuityQa = qa?.continuityQa ?? null;
  const cinematographyQa = qa?.cinematographyQa ?? null;
  const physicsQa = qa?.physicsQa ?? null;
  const expectedFrames = Number(
    qa?.video?.frames ?? accepted?.manifest?.metadata?.summary?.framesTotal ?? 0,
  );
  const openBlockers = (notesSummary?.notes || []).filter((n) => n.status !== "resolved" && n.severity === "blocker");

  for (const n of openBlockers) {
    visualBlockers.push(`Open director blocker [${n.id}] at f${n.frame} (${n.timeS}s): ${n.text}`);
  }

  let visualStatus = "pending";
  let skipReason = null;

  if (!accepted || !accepted.verified) {
    visualStatus = visualBlockers.length ? "failed" : "pending";
    if (!visualBlockers.length) skipReason = "No verified accepted film available for visual QA.";
  } else if (!filmQa) {
    visualStatus = visualBlockers.length ? "failed" : "skipped";
    skipReason = "Temporal film-QA was not recorded on this revision; rebuild to run film-QA.";
  } else if (filmQa.enabled === false) {
    visualStatus = visualBlockers.length ? "failed" : "skipped";
    skipReason = "Temporal visual film-QA is disabled in timeline.qa (verify_visual: false).";
  } else {
    const coherent = isValidCoherentFilmQa(filmQa, {
      expectedFrames: expectedFrames > 0 ? expectedFrames : undefined,
      expectedVerifyVisual: true,
    });
    if (!coherent) {
      visualBlockers.push("Temporal film-QA report failed coherence verification (count, flag, or frame coverage mismatch)");
    }
    for (const d of Array.isArray(filmQa.defects) ? filmQa.defects : []) {
      const span = d.lastFrame != null && d.lastFrame !== d.frame ? `f${d.frame}-f${d.lastFrame}` : `f${d.frame}`;
      const extra = d.detail ? ` (${d.detail})` : "";
      visualBlockers.push(`Film-QA ${d.type} defect at ${span} (${d.time}s)${extra}`);
    }
    for (const adv of Array.isArray(filmQa.advisories) ? filmQa.advisories : []) {
      if (adv.type === "splice" && adv.severity === "cut") {
        visualUncertain.push(`Undeclared mid-shot cut/splice detected at f${adv.frame} (${adv.time}s)`);
      }
    }
    const expectedShots = Array.isArray(accepted?.manifest?.metadata?.shots)
      ? accepted.manifest.metadata.shots.length
      : undefined;
    if (motionQa && motionQa.enabled !== false) {
      const motionCoherent = isValidCoherentMotionQa(motionQa, {
        expectedShots: expectedShots && expectedShots > 0 ? expectedShots : undefined,
      });
      if (!motionCoherent) {
        visualBlockers.push("Motion-aware QA report failed coherence verification");
      }
      for (const d of Array.isArray(motionQa.defects) ? motionQa.defects : []) {
        const span = d.lastFrame != null && d.lastFrame !== d.frame ? `f${d.frame}-f${d.lastFrame}` : `f${d.frame}`;
        visualBlockers.push(
          `Motion-QA ${d.type} defect in ${d.shotId || "shot"} at ${span} (${d.time}s-${d.end}s): ${d.detail || "unintended stall"}`,
        );
      }
      if (motionQa.ok === false && (!Array.isArray(motionQa.defects) || motionQa.defects.length === 0)) {
        visualBlockers.push("Motion-aware QA reported ok=false");
      }
    }
    if (continuityQa && continuityQa.enabled !== false) {
      const continuityCoherent = isValidCoherentContinuityQa(continuityQa);
      if (!continuityCoherent) {
        visualBlockers.push("Cross-shot continuity QA report failed coherence verification");
      }
      for (const d of Array.isArray(continuityQa.defects) ? continuityQa.defects : []) {
        visualBlockers.push(`Continuity ${d.type} defect (${d.fromShot} -> ${d.toShot}): ${d.detail || "discontinuity"}`);
      }
      if (continuityQa.ok === false && (!Array.isArray(continuityQa.defects) || continuityQa.defects.length === 0)) {
        visualBlockers.push("Cross-shot continuity QA reported ok=false");
      }
    }
    if (cinematographyQa && cinematographyQa.enabled === true) {
      if (!isValidCoherentCinematographyQa(cinematographyQa, { expectedVerifyCinematography: true })) {
        visualBlockers.push("Cinematography QA report failed coherence verification");
      }
      for (const d of Array.isArray(cinematographyQa.defects) ? cinematographyQa.defects : []) {
        visualBlockers.push(`Cinematography ${d.type} defect: ${d.detail || "framing/direction issue"}`);
      }
      if (cinematographyQa.ok === false && (!Array.isArray(cinematographyQa.defects) || cinematographyQa.defects.length === 0)) {
        visualBlockers.push("Cinematography QA reported ok=false");
      }
    }
    if (physicsQa && physicsQa.enabled === true) {
      for (const d of Array.isArray(physicsQa.defects) ? physicsQa.defects : []) {
        visualBlockers.push(`Physics ${d.type} defect in ${d.shotId || "shot"}: ${d.detail || "physics violation"}`);
      }
      if (physicsQa.ok === false && (!Array.isArray(physicsQa.defects) || physicsQa.defects.length === 0)) {
        visualBlockers.push("Physics QA reported ok=false");
      }
    }
    if (visualBlockers.length > 0) {
      visualStatus = "failed";
    } else if (visualUncertain.length > 0) {
      visualStatus = "uncertain";
    } else if (filmQa.ok === true && coherent) {
      visualStatus = "passed";
    } else {
      visualStatus = "failed";
      visualBlockers.push("Temporal visual film-QA reported ok=false");
    }
  }

  const visualPassed = technicalPassed && visualStatus === "passed" && visualBlockers.length === 0 && visualUncertain.length === 0;
  const stale = Boolean(draftModified);
  const staleReason = stale
    ? "Draft timeline.json contains unbuilt changes newer than the accepted revision."
    : null;

  const releaseReasons = [];
  if (!technicalPassed) releaseReasons.push(...technicalBlockers);
  if (visualBlockers.length) releaseReasons.push(...visualBlockers);
  if (visualUncertain.length) releaseReasons.push(...visualUncertain);
  if (skipReason && !visualPassed) releaseReasons.push(skipReason);
  if (audioSyncSkipped) releaseReasons.push("Audio sync verification is disabled (verify_sync: false).");
  if (staleReason) releaseReasons.push(staleReason);

  let releaseStatus;
  let releaseReady = false;
  if (!technicalPassed || visualStatus === "failed" || visualBlockers.length > 0) {
    releaseStatus = "blocked";
  } else if (stale || !visualPassed || audioSyncSkipped) {
    releaseStatus = "needs_visual_review";
  } else {
    releaseStatus = "ready";
    releaseReady = true;
  }

  return {
    schema: EDITORIAL_VERDICTS_SCHEMA,
    stale,
    staleReason,
    modelSha256: accepted?.manifest?.artifacts?.["film.mp4"]?.sha256 ?? null,
    currentModelSha256: accepted?.manifest?.artifacts?.["film.mp4"]?.sha256 ?? null,
    technical: {
      status: technicalPassed ? "passed" : "failed",
      passed: technicalPassed,
      blockers: technicalBlockers,
    },
    visual: {
      status: visualStatus,
      passed: visualPassed,
      state: visualStatus,
      review: "film-qa",
      skipReason,
      blockers: visualBlockers,
      uncertain: visualUncertain,
    },
    release: {
      status: releaseStatus,
      ready: releaseReady,
      reasons: releaseReasons,
    },
  };
}

/**
 * List existing verified delivery exports under `<workspace>/exports/`.
 */
export async function listEditorialExports(workspaceDir, workspaceId) {
  const exportsDir = path.join(workspaceDir, "exports");
  const st = await fsp.lstat(exportsDir).catch(() => null);
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return [];
  const entries = await fsp.readdir(exportsDir, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith(".")) continue;
    try {
      assertSafeId(e.name, "revisionId");
    } catch {
      continue;
    }
    const verified = await verifyEditorialExportDir(workspaceDir, e.name);
    if (!verified.ok) continue;
    const delivPath = path.join(verified.revDir, "delivery.json");
    try {
      const d = JSON.parse(await fsp.readFile(delivPath, "utf8"));
      if (d?.schema !== EDITORIAL_DELIVERY_SCHEMA) continue;
      const baseUrl = `/api/editorial/workspaces/${encodeURIComponent(workspaceId)}/exports/${encodeURIComponent(e.name)}`;
      out.push({
        revisionId: e.name,
        exportId: verified.exportId,
        exportedAt: d.exportedAt || null,
        releaseReady: Boolean(d.releaseReady),
        releaseGateBypassed: Boolean(d.releaseGateBypassed),
        coverFrame: d.cover?.frame ?? 0,
        filmSha256: d.artifacts?.["film.mp4"]?.sha256 ?? null,
        filmBytes: d.artifacts?.["film.mp4"]?.bytes ?? null,
        verified: true,
        filmUrl: `${baseUrl}/film.mp4`,
        coverUrl: `${baseUrl}/cover.png`,
        deliveryUrl: `${baseUrl}/delivery.json`,
        profiles: Array.isArray(d.profiles)
          ? d.profiles.map((p) => ({
              ...p,
              url: `${baseUrl}/${encodeURIComponent(p.file)}`,
            }))
          : [],
        extras: Array.isArray(d.extras)
          ? d.extras.map((x) => ({
              ...x,
              url: `${baseUrl}/${encodeURIComponent(x.file)}`,
            }))
          : [],
      });
    } catch {
      continue;
    }
  }
  out.sort((a, b) => String(b.exportedAt || "").localeCompare(String(a.exportedAt || "")));
  return out;
}

/**
 * Export an immutable verified delivery bundle (`film.mp4` + `cover.png` + `qa.json` + `delivery.json` + `SHA256SUMS.txt`)
 * into `<workspace>/exports/<revisionId>/versions/<exportId>/` and publish it via a single atomic pointer
 * `<workspace>/exports/<revisionId>/current.json`.
 * Prior immutable versions and sibling revisions are NEVER deleted or renamed in place, eliminating all
 * cross-revision and failed-restore delivery loss windows.
 */
export async function exportEditorialDelivery(
  workspaceDir,
  workspaceId,
  {
    expectedRevisionId = null,
    coverFrame = null,
    allowUnready = false,
    profiles = [],
    socialFit = "blur_pad",
    includeExtras = false,
    timeline = null,
    onBeforePointerWrite = null,
  } = {},
) {
  if (expectedRevisionId !== null && expectedRevisionId !== undefined) {
    assertSafeId(expectedRevisionId, "expectedRevisionId");
  }
  if (coverFrame !== null && coverFrame !== undefined) {
    if (!Number.isInteger(coverFrame) || coverFrame < 0 || coverFrame > 36000) {
      throw Object.assign(Error(`Invalid coverFrame: ${coverFrame}`), { status: 400 });
    }
  }
  if (typeof allowUnready !== "boolean") {
    throw Object.assign(Error("allowUnready must be a boolean"), { status: 400 });
  }
  if (typeof includeExtras !== "boolean") {
    throw Object.assign(Error("includeExtras must be a boolean"), { status: 400 });
  }
  const validatedProfiles = validateDeliveryProfiles(profiles, socialFit);

  return withWorkspaceLock(workspaceDir, async () => {
    await recoverWorkspace(workspaceDir, { lockHeld: true, requiredArtifacts: ["film.mp4"] });

    const accepted = await readAccepted(workspaceDir, {
      verify: true,
      requiredArtifacts: ["film.mp4", "picture.mp4", "qa.json", "timeline.resolved.json"],
    });
    if (!accepted) {
      throw Object.assign(Error(`Workspace ${workspaceId} has no accepted revision to export`), { status: 409 });
    }
    if (!accepted.verified) {
      throw Object.assign(
        Error(`Accepted revision failed integrity verification: ${(accepted.blockers || []).join("; ")}`),
        { status: 409 },
      );
    }
    const revId = accepted.accepted.revisionId;
    if (expectedRevisionId && revId !== expectedRevisionId) {
      throw Object.assign(
        Error(`Accepted revision drifted: expected ${expectedRevisionId}, active is ${revId}`),
        { status: 409 },
      );
    }

    // Load current timeline.json (if present) to detect stale unbuilt draft edits.
    let draftTimeline = timeline;
    let timelineError = null;
    if (draftTimeline === null) {
      const directPath = path.join(workspaceDir, "timeline.json");
      const dst = await fsp.lstat(directPath).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
      if (dst) {
        if (!dst.isFile() || dst.isSymbolicLink()) {
          timelineError = "timeline.json must be a local regular file";
        } else {
          try {
            const parsedTl = JSON.parse(await fsp.readFile(directPath, "utf8"));
            if (!parsedTl || typeof parsedTl !== "object" || Array.isArray(parsedTl)) {
              timelineError = "Malformed timeline.json: expected a JSON object";
            } else {
              draftTimeline = parsedTl;
            }
          } catch (err) {
            timelineError = `Malformed timeline.json: ${err.message}`;
          }
        }
      }
    }

    const [notesSummary, draftState] = await Promise.all([
      readEditorialNotes(workspaceDir),
      computeDraftModificationState(workspaceDir, draftTimeline, accepted),
    ]);

    const verdicts = deriveEditorialVerdicts({
      accepted,
      notesSummary,
      draftModified: draftState.draftModified,
      timelineError,
    });

    if (!verdicts.release.ready && !allowUnready) {
      throw Object.assign(
        Error(
          `Release gate blocked delivery export (${verdicts.release.status}): ${verdicts.release.reasons.join("; ")}`,
        ),
        { status: 409, verdicts },
      );
    }

    const meta = accepted.manifest?.metadata || {};
    const totalFrames = Number(meta.qa?.video?.frames ?? meta.summary?.framesTotal ?? 1);
    const chosenCoverFrame =
      coverFrame !== null && coverFrame !== undefined ? coverFrame : Math.floor(Math.max(0, totalFrames - 1) / 2);
    if (chosenCoverFrame < 0 || chosenCoverFrame >= totalFrames) {
      throw Object.assign(Error(`coverFrame ${chosenCoverFrame} out of range [0..${totalFrames - 1}]`), {
        status: 400,
      });
    }

    const revExportRoot = await ensureSafeSubdir(workspaceDir, ["exports", revId]);
    const versionsDir = await ensureSafeSubdir(workspaceDir, ["exports", revId, "versions"]);
    const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15) + "Z";
    const exportId = `exp-${stamp}-${randomBytes(4).toString("hex")}`;
    const tmpDir = path.join(revExportRoot, `.tmp-${exportId}-${process.pid}`);
    const versionDir = path.join(versionsDir, exportId);
    const pointerPath = path.join(revExportRoot, "current.json");
    await fsp.mkdir(tmpDir, { recursive: true });

    try {
      const srcFilm = path.join(accepted.revisionDir, "film.mp4");
      const srcQa = path.join(accepted.revisionDir, "qa.json");
      const dstFilm = path.join(tmpDir, "film.mp4");
      const dstQa = path.join(tmpDir, "qa.json");
      const dstCover = path.join(tmpDir, "cover.png");

      await Promise.all([fsp.copyFile(srcFilm, dstFilm), fsp.copyFile(srcQa, dstQa)]);

      const [copiedFilmSha, copiedQaSha, filmSt, qaSt] = await Promise.all([
        sha256File(dstFilm),
        sha256File(dstQa),
        fsp.stat(dstFilm),
        fsp.stat(dstQa),
      ]);
      if (copiedFilmSha !== accepted.manifest.artifacts["film.mp4"].sha256) {
        throw Error("Exported film.mp4 SHA-256 verification failed");
      }
      if (copiedQaSha !== accepted.manifest.artifacts["qa.json"].sha256) {
        throw Error("Exported qa.json SHA-256 verification failed");
      }

      await exec(
        "ffmpeg",
        [
          ...FF_COMMON,
          "-i",
          dstFilm,
          "-vf",
          `select='eq(n\\,${chosenCoverFrame})'`,
          "-fps_mode",
          "passthrough",
          "-frames:v",
          "1",
          "-y",
          dstCover,
        ],
        EXEC_LIMITS,
      );
      const coverSt = await fsp.lstat(dstCover).catch(() => null);
      if (!coverSt || !coverSt.isFile() || coverSt.size === 0) {
        throw Error(`Failed to extract cover.png at frame ${chosenCoverFrame}`);
      }
      const coverSha = await sha256File(dstCover);

      const extraArtifactsMap = {};
      const extraChecksumLines = [];
      const exportedProfiles = [];
      if (validatedProfiles.length > 0) {
        const hasAudio = Boolean(meta.qa?.audio);
        const masterWavRel = accepted.manifest?.artifacts?.["master.wav"] ? "master.wav" : null;
        const srcMasterWavPath = masterWavRel ? path.join(accepted.revisionDir, masterWavRel) : null;
        const revFps = Number(meta.qa?.video?.fps ?? meta.fps ?? 24);
        const revWidth = Number(meta.qa?.video?.width ?? meta.size?.[0] ?? 0) || null;
        const revHeight = Number(meta.qa?.video?.height ?? meta.size?.[1] ?? 0) || null;
        const revLetterbox = meta.qa?.finish?.letterbox ?? null;
        for (const profileId of validatedProfiles) {
          const prof = await transcodeDeliveryProfile({
            profileId,
            srcFilmPath: dstFilm,
            srcMasterWavPath,
            hasAudio,
            fps: revFps,
            expectedFrames: totalFrames,
            sourceWidth: revWidth,
            sourceHeight: revHeight,
            sourceLetterbox: revLetterbox,
            outDir: tmpDir,
            socialFit,
          });
          exportedProfiles.push(prof);
          extraArtifactsMap[prof.file] = { sha256: prof.sha256, bytes: prof.bytes };
          extraChecksumLines.push(`${prof.sha256}  ${prof.file}`);
        }
      }

      const exportedExtras = [];
      if (includeExtras) {
        for (const extraName of ["storyboard.png", "captions.vtt", "captions.srt"]) {
          const expectedArt = accepted.manifest?.artifacts?.[extraName];
          if (!expectedArt?.sha256) continue;
          const srcExtra = path.join(accepted.revisionDir, extraName);
          const dstExtra = path.join(tmpDir, extraName);
          await fsp.copyFile(srcExtra, dstExtra);
          const [extraSha, extraSt] = await Promise.all([sha256File(dstExtra), fsp.stat(dstExtra)]);
          if (extraSha !== expectedArt.sha256) {
            throw Error(`Exported ${extraName} SHA-256 verification failed`);
          }
          exportedExtras.push({ file: extraName, sha256: extraSha, bytes: extraSt.size });
          extraArtifactsMap[extraName] = { sha256: extraSha, bytes: extraSt.size };
          extraChecksumLines.push(`${extraSha}  ${extraName}`);
        }
      }

      const exportedAt = new Date().toISOString();
      const delivery = {
        schema: EDITORIAL_DELIVERY_SCHEMA,
        workspaceId,
        title: meta.title || workspaceId,
        revisionId: revId,
        exportId,
        manifestSha256: accepted.accepted.manifestSha256,
        exportedAt,
        releaseReady: verdicts.release.ready,
        releaseGateBypassed: Boolean(!verdicts.release.ready && allowUnready),
        verdicts,
        video: {
          codec: meta.qa?.video?.codec ?? "h264",
          width: meta.qa?.video?.width ?? meta.size?.[0] ?? null,
          height: meta.qa?.video?.height ?? meta.size?.[1] ?? null,
          fps: meta.qa?.video?.fps ?? meta.fps ?? null,
          frames: totalFrames,
          duration: meta.qa?.video?.duration ?? null,
          sha256: copiedFilmSha,
          bytes: filmSt.size,
        },
        audio: meta.qa?.audio
          ? {
              present: true,
              sampleRate: meta.qa.audio.sampleRate,
              channels: meta.qa.audio.channels,
              channelRmsDbfs: meta.qa.audio.channelRmsDbfs,
              maxAbsoluteLagMs: meta.qa.audio.sync?.maxAbsoluteLagMs ?? null,
              ...(meta.qa.audio.loudness ? { loudness: meta.qa.audio.loudness } : {}),
              ...(meta.qa.audio.mastering
                ? {
                    mastering: {
                      targetLufs: meta.qa.audio.mastering.targetLufs,
                      truePeakCeilingDb: meta.qa.audio.mastering.truePeakCeilingDb,
                      appliedGainDb: meta.qa.audio.mastering.appliedGainDb,
                    },
                  }
                : {}),
              ...(meta.qa.audio.ducking
                ? {
                    ducking: {
                      maxReductionDb: meta.qa.audio.ducking.maxReductionDb,
                      activeFraction: meta.qa.audio.ducking.activeFraction,
                    },
                  }
                : {}),
            }
          : { present: false },
        ...(meta.qa?.finish ? { finish: meta.qa.finish } : {}),
        shots: meta.shots || [],
        boundaries: meta.boundaries || [],
        notesSummary: {
          totalCount: notesSummary.totalCount,
          openCount: notesSummary.openCount,
          openBlockerCount: notesSummary.openBlockerCount,
          resolvedCount: notesSummary.resolvedCount,
        },
        cover: {
          file: "cover.png",
          frame: chosenCoverFrame,
          sha256: coverSha,
          bytes: coverSt.size,
        },
        artifacts: {
          "film.mp4": { sha256: copiedFilmSha, bytes: filmSt.size },
          "cover.png": { sha256: coverSha, bytes: coverSt.size },
          "qa.json": { sha256: copiedQaSha, bytes: qaSt.size },
          ...extraArtifactsMap,
        },
        ...(exportedProfiles.length ? { profiles: exportedProfiles } : {}),
        ...(exportedExtras.length ? { extras: exportedExtras } : {}),
      };

      const dstDelivery = path.join(tmpDir, "delivery.json");
      const deliverySha = await atomicWriteJson(dstDelivery, delivery);
      const checksumLines = [
        `${copiedFilmSha}  film.mp4`,
        `${coverSha}  cover.png`,
        `${copiedQaSha}  qa.json`,
        ...extraChecksumLines,
        `${deliverySha}  delivery.json`,
      ].join("\n") + "\n";
      const dstChecksums = path.join(tmpDir, "SHA256SUMS.txt");
      await atomicWriteText(dstChecksums, checksumLines);

      // Publish immutable version directory first (never touches prior versions or other revisions!).
      await fsp.rename(tmpDir, versionDir);

      if (typeof onBeforePointerWrite === "function") {
        await onBeforePointerWrite({ exportId, versionDir, pointerPath });
      }

      // Single atomic fsynced pointer commit (`exports/<revId>/current.json`).
      const pointer = {
        schema: EDITORIAL_EXPORT_POINTER_SCHEMA,
        revisionId: revId,
        exportId,
        exportedAt,
        releaseReady: verdicts.release.ready,
        releaseGateBypassed: Boolean(!verdicts.release.ready && allowUnready),
        coverFrame: chosenCoverFrame,
        deliverySha256: deliverySha,
      };
      await atomicWriteJson(pointerPath, pointer);

      return {
        schema: EDITORIAL_DELIVERY_SCHEMA,
        workspaceId,
        revisionId: revId,
        exportId,
        exportDir: versionDir,
        pointerPath,
        filmPath: path.join(versionDir, "film.mp4"),
        coverPath: path.join(versionDir, "cover.png"),
        deliveryPath: path.join(versionDir, "delivery.json"),
        checksumsPath: path.join(versionDir, "SHA256SUMS.txt"),
        deliverySha256: deliverySha,
        delivery,
        coverUrl: `/api/editorial/workspaces/${encodeURIComponent(workspaceId)}/exports/${encodeURIComponent(revId)}/cover.png`,
        deliveryUrl: `/api/editorial/workspaces/${encodeURIComponent(workspaceId)}/exports/${encodeURIComponent(revId)}/delivery.json`,
      };
    } catch (err) {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
  });
}

const CATALOG_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".cache",
  "revisions",
  "staging",
  "exports",
  "dist",
  "build",
  "target",
  "__pycache__",
]);
const CATALOG_SKIP_FILES = new Set(["picture.mp4", "motion.mp4", "reel_raw.mp4", "custom_raw.mp4", "master.wav"]);
const CATALOG_SKIP_JSON = new Set([
  "timeline.json",
  "timeline.resolved.json",
  "qa.json",
  "manifest.json",
  "accepted.json",
  "audio.json",
  "delivery.json",
  "review_notes.json",
  "placement.json",
  "environment.bdenv.json",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "shot.json",
  "meta.json",
]);

/**
 * Discover local environment sets, BlueDraft reel projects, video clips, and audio stems
 * strictly inside `assetRoots` (bounded depth <= 3, no symlink escape).
 */
export async function listEditorialCatalog(assetRoots = []) {
  const uniqueRoots = [];
  const seenRealRoots = new Set();
  for (const r of assetRoots || []) {
    if (!r || typeof r !== "string") continue;
    try {
      const real = await fsp.realpath(path.resolve(r));
      const st = await fsp.lstat(real);
      if (st.isDirectory() && !seenRealRoots.has(real)) {
        seenRealRoots.add(real);
        uniqueRoots.push(real);
      }
    } catch {
      continue;
    }
  }

  const environments = [];
  const reels = [];
  const clips = [];
  const audio = [];
  const seenPaths = new Set();
  const MAX_ITEMS = 120;

  async function scanDir(rootReal, curDir, depth) {
    if (depth > 3) return;
    if (environments.length + reels.length + clips.length + audio.length >= MAX_ITEMS * 4) return;
    let entries;
    try {
      entries = await fsp.readdir(curDir, { withFileTypes: true });
    } catch {
      return;
    }

    const fileNames = new Set(entries.filter((e) => e.isFile() && !e.isSymbolicLink()).map((e) => e.name));

    // Check if curDir is an Environment Set (`placement.json` + `environment.bdenv.json`).
    if (fileNames.has("placement.json") && fileNames.has("environment.bdenv.json")) {
      if (!seenPaths.has(curDir) && environments.length < MAX_ITEMS) {
        seenPaths.add(curDir);
        let layerCount = 0;
        let hasSky = false;
        try {
          const pl = JSON.parse(await fsp.readFile(path.join(curDir, "placement.json"), "utf8"));
          layerCount = Array.isArray(pl.layers) ? pl.layers.length : 0;
          hasSky = Boolean(pl.sky);
        } catch {
          // Ignore malformed preview metadata.
        }
        environments.push({
          kind: "environment_shot",
          label: path.basename(curDir),
          path: curDir,
          layerCount,
          hasSky,
        });
      }
      return; // Don't recurse inside environment set assets.
    }

    // Check if curDir is a BlueDraft Reel Project (contains a resolvable project GLB).
    if (!seenPaths.has(curDir) && reels.length < MAX_ITEMS) {
      const hasGlbCandidate = [...fileNames].some((f) => f.endsWith(".glb"));
      if (hasGlbCandidate) {
        const glb = await resolveProjectGlb(curDir, null).catch(() => null);
        if (glb) {
          const glbSt = await fsp.lstat(glb).catch(() => null);
          const glbReal = glbSt && glbSt.isFile() && !glbSt.isSymbolicLink()
            ? await fsp.realpath(glb).catch(() => null)
            : null;
          if (glbReal && (glbReal === curDir || glbReal.startsWith(curDir + path.sep))) {
            seenPaths.add(curDir);
            reels.push({
              kind: "reel",
              label: path.basename(curDir),
              path: curDir,
              modelName: path.basename(glbReal),
            });
          }
        }
      }
    }

    for (const e of entries) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const full = path.join(curDir, e.name);
      if (e.isDirectory()) {
        if (CATALOG_SKIP_DIRS.has(e.name)) continue;
        const realChild = await fsp.realpath(full).catch(() => null);
        if (!realChild || (realChild !== rootReal && !realChild.startsWith(rootReal + path.sep))) continue;
        await scanDir(rootReal, realChild, depth + 1);
      } else if (e.isFile()) {
        const lower = e.name.toLowerCase();
        if (lower.endsWith(".mp4") && !CATALOG_SKIP_FILES.has(lower) && clips.length < MAX_ITEMS && !seenPaths.has(full)) {
          seenPaths.add(full);
          clips.push({
            kind: "clip",
            label: e.name,
            path: full,
          });
        } else if (lower.endsWith(".wav") && !CATALOG_SKIP_FILES.has(lower) && audio.length < MAX_ITEMS && !seenPaths.has(full)) {
          seenPaths.add(full);
          audio.push({
            kind: "score",
            label: e.name,
            path: full,
          });
        } else if (lower.endsWith(".json") && !CATALOG_SKIP_JSON.has(lower) && audio.length < MAX_ITEMS && !seenPaths.has(full)) {
          try {
            const st = await fsp.stat(full);
            if (st.size <= 512 * 1024) {
              const raw = JSON.parse(await fsp.readFile(full, "utf8"));
              if (raw && Array.isArray(raw.events) && (raw.schema?.includes("soundstage") || raw.space || raw.listener)) {
                seenPaths.add(full);
                audio.push({
                  kind: "soundstage",
                  label: e.name,
                  path: full,
                });
              }
            }
          } catch {
            // Ignore unrelated JSON files.
          }
        }
      }
    }
  }

  for (const r of uniqueRoots) {
    await scanDir(r, r, 0);
  }

  // Ensure deterministic ordering.
  const byLabel = (a, b) => a.label.localeCompare(b.label) || a.path.localeCompare(b.path);
  environments.sort(byLabel);
  reels.sort(byLabel);
  clips.sort(byLabel);
  audio.sort(byLabel);

  return {
    roots: uniqueRoots,
    environments,
    reels,
    clips,
    audio,
  };
}
