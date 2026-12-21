// Immutable staged candidate revision store with cross-process locking, single durable authority
// (`accepted.json`), automatic derived-pointer recovery (`current` + `timeline.json`),
// symlink-safe container verification, and crash-safe rollback.
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export const REVISION_SCHEMA = "bluedraft.revision.v1";
export const ACCEPTED_SCHEMA = "bluedraft.accepted.v1";

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertSafeId(id, label = "revisionId") {
  if (typeof id !== "string" || !SAFE_ID.test(id) || id === "." || id === "..") {
    throw Object.assign(Error(`Invalid ${label}: ${JSON.stringify(id)}`), { status: 400 });
  }
  return id;
}

export async function sha256File(filePath) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) h.update(chunk);
  return h.digest("hex");
}

export function sha256String(text) {
  return createHash("sha256").update(text).digest("hex");
}

async function fsyncDirBestEffort(dirPath) {
  let dh = null;
  try {
    dh = await fs.open(dirPath, "r");
    await dh.sync();
  } catch {
    // Some filesystems/OS modes disallow fsync on directory FDs.
  } finally {
    if (dh) await dh.close().catch(() => {});
  }
}

/**
 * Write UTF-8 text atomically via temp file + fsync + rename inside the same directory.
 */
export async function atomicWriteFile(destPath, content) {
  const dir = path.dirname(destPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(destPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  let fh = null;
  try {
    fh = await fs.open(tmpPath, "wx", 0o644);
    await fh.writeFile(content);
    await fh.sync();
    await fh.close();
    fh = null;
    await fs.rename(tmpPath, destPath);
    await fsyncDirBestEffort(dir);
  } catch (err) {
    if (fh) await fh.close().catch(() => {});
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export async function atomicWriteJson(destPath, value) {
  const text = JSON.stringify(value, null, 2) + "\n";
  await atomicWriteFile(destPath, text);
  return sha256String(text);
}

/**
 * Atomically replace a relative symlink (`<workspace>/current` -> `revisions/<rev-id>`).
 */
export async function atomicSwapSymlink(linkPath, target) {
  const dir = path.dirname(linkPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpLink = path.join(
    dir,
    `.${path.basename(linkPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await fs.symlink(target, tmpLink);
    await fs.rename(tmpLink, linkPath);
    await fsyncDirBestEffort(dir);
  } catch (err) {
    await fs.rm(tmpLink, { force: true }).catch(() => {});
    throw err;
  }
}

export function workspacePaths(workspaceDir) {
  const root = path.resolve(workspaceDir);
  return {
    root,
    revisionsDir: path.join(root, "revisions"),
    stagingDir: path.join(root, ".staging"),
    acceptedFile: path.join(root, "accepted.json"),
    currentLink: path.join(root, "current"),
    lockFile: path.join(root, ".editorial.lock"),
  };
}

/**
 * Verify (creating if missing) that every path segment in `relSegments` under `baseDir`
 * is a real non-symlink local directory strictly contained inside `realpath(baseDir)`.
 */
export async function ensureSafeSubdir(baseDir, relSegments) {
  const baseReal = await fs.realpath(path.resolve(baseDir));
  let cur = baseReal;
  for (const seg of relSegments) {
    if (!seg || seg === "." || seg === ".." || seg.includes("/") || seg.includes("\\") || seg.includes("\0")) {
      throw Object.assign(Error(`Unsafe subdirectory segment: ${seg}`), { status: 400 });
    }
    const next = path.join(cur, seg);
    let st = await fs.lstat(next).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
    if (!st) {
      try {
        await fs.mkdir(next);
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
      }
      st = await fs.lstat(next);
    }
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw Object.assign(Error(`${seg}/ must be a local non-symlink directory`), { status: 400 });
    }
    const nextReal = await fs.realpath(next);
    if (nextReal !== path.join(cur, seg)) {
      throw Object.assign(Error(`${seg}/ escapes container directory`), { status: 400 });
    }
    cur = nextReal;
  }
  return cur;
}

export async function ensureWorkspace(workspaceDir) {
  const paths = workspacePaths(workspaceDir);
  const rootStat = await fs.lstat(paths.root).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
  if (rootStat) {
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw Object.assign(Error(`Editorial workspace root must be a local non-symlink directory: ${paths.root}`), {
        status: 400,
      });
    }
  } else {
    await fs.mkdir(paths.root, { recursive: true });
  }
  await ensureSafeSubdir(paths.root, ["revisions"]);
  await ensureSafeSubdir(paths.root, [".staging"]);
  return paths;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

const inProcessLocks = new Map();

/**
 * Acquire an exclusive cross-process + in-process workspace lock using POSIX atomic hardlink
 * (`write+fsync(tmp)` -> `link(tmp, .editorial.lock)` -> `unlink(tmp)`).
 * - Claims `inProcessLocks` synchronously BEFORE the very first `await`.
 * - Serializes cross-process stale-lock reclamation behind an atomic O_EXCL `.editorial.lock.reclaim`
 *   guard and re-verifies lock inode/nonce before removing, making live-lock theft impossible.
 */
export async function withWorkspaceLock(workspaceDir, fn) {
  const resolvedRoot = path.resolve(workspaceDir);
  let lockKey = resolvedRoot;
  try {
    lockKey = realpathSync(resolvedRoot);
  } catch {
    // Directory may not exist yet; use resolved path before ensureWorkspace().
  }
  if (inProcessLocks.has(lockKey)) {
    throw Object.assign(Error(`Editorial workspace is locked by an active operation: ${path.basename(lockKey)}`), {
      status: 409,
    });
  }
  const nonce = randomBytes(8).toString("hex");
  inProcessLocks.set(lockKey, nonce);

  let acquired = false;
  let rootReal = lockKey;
  let lockPath = null;
  try {
    const paths = await ensureWorkspace(workspaceDir);
    rootReal = await fs.realpath(paths.root);
    if (rootReal !== lockKey) {
      if (inProcessLocks.has(rootReal)) {
        throw Object.assign(Error(`Editorial workspace is locked by an active operation: ${path.basename(rootReal)}`), {
          status: 409,
        });
      }
      inProcessLocks.set(rootReal, nonce);
    }
    lockPath = path.join(rootReal, ".editorial.lock");

    const payload = JSON.stringify({ pid: process.pid, nonce, acquiredAt: new Date().toISOString() }) + "\n";
    const tmpLock = path.join(rootReal, `.editorial.lock.${process.pid}.${nonce}.tmp`);

    const inspectExistingLock = async () => {
      const st = await fs.lstat(lockPath);
      const raw = await fs.readFile(lockPath, "utf8");
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const hasValidPid = Boolean(parsed && typeof parsed === "object" && Number.isInteger(parsed.pid) && parsed.pid > 0);
      const deadOwner = hasValidPid && parsed.pid !== process.pid && !isPidAlive(parsed.pid);
      const corruptAged = !hasValidPid && Date.now() - st.mtimeMs > 2000;
      return { ino: st.ino, nonce: parsed?.nonce ?? null, stale: deadOwner || corruptAged };
    };

    try {
      const fh = await fs.open(tmpLock, "wx", 0o600);
      try {
        await fh.writeFile(payload);
        await fh.sync();
      } finally {
        await fh.close();
      }

      try {
        await fs.link(tmpLock, lockPath);
        acquired = true;
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
        let initial = null;
        try {
          initial = await inspectExistingLock();
        } catch (readErr) {
          if (readErr?.code === "ENOENT") {
            try {
              await fs.link(tmpLock, lockPath);
              acquired = true;
            } catch {
              acquired = false;
            }
          }
        }
        if (!acquired && initial?.stale) {
          // Key the O_EXCL reclamation guard by the EXACT stale lock's `(ino, nonce)` so
          // multiple concurrent observers racing a dead owner serialize cleanly and a second
          // observer can NEVER delete or overwrite the first winner's fresh lock!
          const safeNonce = String(initial.nonce || "none").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "none";
          const reclaimPath = path.join(rootReal, `.editorial.reclaim.${initial.ino}.${safeNonce}`);
          const tmpReclaim = path.join(rootReal, `.editorial.reclaim.${process.pid}.${nonce}.tmp`);
          let reclaimWon = false;
          try {
            const rfh = await fs.open(tmpReclaim, "wx", 0o600);
            try {
              await rfh.writeFile(
                JSON.stringify({ pid: process.pid, nonce, targetIno: initial.ino, targetNonce: initial.nonce }) + "\n",
              );
              await rfh.sync();
            } finally {
              await rfh.close();
            }
            try {
              await fs.link(tmpReclaim, reclaimPath);
              reclaimWon = true;
            } catch (recErr) {
              if (recErr?.code === "EEXIST") {
                // Fail closed on ANY existing reclaim guard (active contender OR orphaned from a double crash!).
                // Never unlink another process's reclaim guard inside concurrent lock acquisition;
                // an orphaned guard requires explicit exclusive recovery via `clearOrphanedLock()`.
                reclaimWon = false;
                throw Object.assign(
                  Error(
                    `Editorial workspace lock reclamation is already in progress or orphaned (${path.basename(reclaimPath)}); run exclusive recovery if no writer is active`,
                  ),
                  { status: 409, code: "LOCK_RECLAIM_CONFLICT" },
                );
              }
              throw recErr;
            }
            if (reclaimWon) {
              try {
                const rechecked = await inspectExistingLock().catch(() => null);
                if (rechecked && rechecked.stale && rechecked.ino === initial.ino && rechecked.nonce === initial.nonce) {
                  await fs.rm(lockPath, { force: true });
                  await fs.link(tmpLock, lockPath);
                  acquired = true;
                }
              } finally {
                await fs.rm(reclaimPath, { force: true }).catch(() => {});
              }
            }
          } finally {
            await fs.rm(tmpReclaim, { force: true }).catch(() => {});
          }
        }
        if (!acquired) {
          throw Object.assign(Error(`Editorial workspace is locked by another process: ${path.basename(rootReal)}`), {
            status: 409,
          });
        }
      }
    } finally {
      await fs.rm(tmpLock, { force: true }).catch(() => {});
    }

    return await fn();
  } finally {
    if (inProcessLocks.get(lockKey) === nonce) inProcessLocks.delete(lockKey);
    if (inProcessLocks.get(rootReal) === nonce) inProcessLocks.delete(rootReal);
    if (acquired && lockPath) {
      try {
        const cur = JSON.parse(await fs.readFile(lockPath, "utf8"));
        if (cur?.nonce === nonce) await fs.rm(lockPath, { force: true });
      } catch {
        // Best-effort unlock.
      }
    }
  }
}

function assertLocalRelPath(relPath) {
  if (typeof relPath !== "string" || !relPath.trim()) {
    throw Error("Artifact relative path must be a non-empty string");
  }
  const norm = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (
    path.isAbsolute(norm) ||
    norm === "." ||
    norm === ".." ||
    norm.startsWith("../") ||
    norm.includes("\0")
  ) {
    throw Error(`Unsafe artifact relative path: ${relPath}`);
  }
  return norm;
}

/**
 * Compute regular-file size & SHA-256 inventory for all declared relative artifacts inside `baseDir`.
 */
export async function hashArtifactSet(baseDir, relPaths) {
  const rootReal = await fs.realpath(baseDir);
  const inventory = {};
  for (const rawRel of relPaths) {
    const rel = assertLocalRelPath(rawRel);
    const full = path.join(baseDir, rel);
    const lstat = await fs.lstat(full);
    if (!lstat.isFile() || lstat.isSymbolicLink()) {
      throw Error(`Artifact must be a local regular file (no symlinks): ${rel}`);
    }
    const real = await fs.realpath(full);
    if (!real.startsWith(rootReal + path.sep)) {
      throw Error(`Artifact resolves outside revision directory: ${rel}`);
    }
    inventory[rel] = {
      bytes: lstat.size,
      sha256: await sha256File(full),
    };
  }
  return inventory;
}

/**
 * Read single durable authority `accepted.json`. Returns `null` ONLY on ENOENT; throws on corrupt/invalid data.
 */
async function readAcceptedPointer(workspaceDir) {
  const { acceptedFile } = workspacePaths(workspaceDir);
  try {
    const st = await fs.lstat(acceptedFile);
    if (!st.isFile() || st.isSymbolicLink()) {
      throw Error("accepted.json must be a local regular file");
    }
    const raw = await fs.readFile(acceptedFile, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed?.schema !== ACCEPTED_SCHEMA) {
      throw Error(`Unsupported accepted schema: ${parsed?.schema}`);
    }
    assertSafeId(parsed.revisionId, "accepted.revisionId");
    return parsed;
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

async function nextRevisionSequence(workspaceDir, existingAccepted = null) {
  const { revisionsDir } = workspacePaths(workspaceDir);
  const entries = await fs.readdir(revisionsDir).catch(() => []);
  let maxSeq = 0;
  for (const name of [...entries, ...(existingAccepted?.history || [])]) {
    const m = /^rev-(\d+)/.exec(String(name));
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  return maxSeq + 1;
}

/**
 * Create an isolated staging candidate directory under `<workspace>/.staging/<candidate-id>/`.
 * Never modifies `accepted.json`, `current`, or any committed revision.
 */
export async function createCandidate(workspaceDir, { label = null } = {}) {
  const paths = await ensureWorkspace(workspaceDir);
  const parent = await readAcceptedPointer(workspaceDir);
  const seq = await nextRevisionSequence(workspaceDir, parent);
  const nonce = randomBytes(4).toString("hex");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const slug = label
    ? "-" + String(label).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24)
    : "";
  const revisionId = `rev-${String(seq).padStart(4, "0")}-${stamp}-${nonce}${slug}`;
  const candidateId = `cand-${revisionId}`;
  const stagingReal = await ensureSafeSubdir(paths.root, [".staging"]);
  const dir = path.join(stagingReal, candidateId);
  await fs.mkdir(dir, { recursive: false });
  const candidate = {
    workspaceDir: paths.root,
    candidateId,
    revisionId,
    parentRevisionId: parent?.revisionId ?? null,
    dir,
    createdAt: new Date().toISOString(),
  };
  await atomicWriteJson(path.join(dir, ".candidate.json"), {
    candidateId: candidate.candidateId,
    revisionId: candidate.revisionId,
    parentRevisionId: candidate.parentRevisionId,
    pid: process.pid,
    createdAt: candidate.createdAt,
    status: "staging",
  });
  return candidate;
}

/**
 * Record failure diagnostics inside the isolated staging directory without touching `accepted`.
 */
export async function markCandidateFailed(candidate, error) {
  if (!candidate?.dir) return;
  try {
    const st = await fs.lstat(candidate.dir).catch(() => null);
    if (!st || !st.isDirectory() || st.isSymbolicLink()) return;
    await atomicWriteJson(path.join(candidate.dir, ".candidate.json"), {
      candidateId: candidate.candidateId,
      revisionId: candidate.revisionId,
      parentRevisionId: candidate.parentRevisionId,
      pid: process.pid,
      createdAt: candidate.createdAt,
      failedAt: new Date().toISOString(),
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
  } catch {
    // Best-effort diagnostics only.
  }
}

async function verifyRevisionDirectory(
  revDir,
  expectedContainerReal,
  revisionId,
  { expectedManifestSha256 = null, requiredArtifacts = [] } = {},
) {
  const blockers = [];
  let revReal = null;
  try {
    const dirStat = await fs.lstat(revDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      blockers.push(`Revision path is not a local directory (symlinks forbidden): ${revisionId}`);
    } else {
      revReal = await fs.realpath(revDir);
      if (!revReal.startsWith(expectedContainerReal + path.sep)) {
        blockers.push(`Revision directory escapes container: ${revisionId}`);
      }
    }
  } catch (err) {
    blockers.push(`Missing revision directory ${revisionId}: ${err.message}`);
  }

  let manifestRaw = null;
  let manifest = null;
  if (blockers.length === 0) {
    const manifestPath = path.join(revDir, "manifest.json");
    try {
      const st = await fs.lstat(manifestPath);
      if (!st.isFile() || st.isSymbolicLink()) {
        blockers.push(`manifest.json is not a regular file in ${revisionId}`);
      } else {
        manifestRaw = await fs.readFile(manifestPath, "utf8");
        manifest = JSON.parse(manifestRaw);
      }
    } catch (err) {
      blockers.push(`Missing or unreadable manifest.json in ${revisionId}: ${err.message}`);
    }
  }

  const manifestSha256 = manifestRaw ? sha256String(manifestRaw) : null;
  if (expectedManifestSha256 && manifestSha256 && manifestSha256 !== expectedManifestSha256) {
    blockers.push(`manifest.json SHA-256 mismatch (${manifestSha256} !== ${expectedManifestSha256})`);
  }

  if (manifest && revReal) {
    if (manifest.schema !== REVISION_SCHEMA) {
      blockers.push(`Unsupported revision schema: ${manifest.schema}`);
    }
    if (manifest.revisionId !== revisionId) {
      blockers.push(`manifest.revisionId (${manifest.revisionId}) !== directory (${revisionId})`);
    }
    const artifactsObj =
      manifest.artifacts && typeof manifest.artifacts === "object" && !Array.isArray(manifest.artifacts)
        ? manifest.artifacts
        : {};
    const entries = Object.entries(artifactsObj);
    if (!entries.length) {
      blockers.push("Revision manifest declares zero artifacts");
    }
    for (const reqArt of requiredArtifacts) {
      if (!Object.prototype.hasOwnProperty.call(artifactsObj, reqArt)) {
        blockers.push(`Required artifact missing from manifest: ${reqArt}`);
      }
    }
    for (const [rel, expected] of entries) {
      try {
        const safeRel = assertLocalRelPath(rel);
        const full = path.join(revDir, safeRel);
        const st = await fs.lstat(full);
        if (!st.isFile() || st.isSymbolicLink()) {
          blockers.push(`Artifact ${safeRel} is not a regular file`);
          continue;
        }
        const real = await fs.realpath(full);
        if (!real.startsWith(revReal + path.sep)) {
          blockers.push(`Artifact ${safeRel} escapes revision directory`);
          continue;
        }
        if (st.size !== expected.bytes) {
          blockers.push(`Artifact ${safeRel} size mismatch (${st.size} !== ${expected.bytes})`);
          continue;
        }
        const actualSha = await sha256File(full);
        if (actualSha !== expected.sha256) {
          blockers.push(`Artifact ${safeRel} SHA-256 mismatch (${actualSha} !== ${expected.sha256})`);
        }
      } catch (err) {
        blockers.push(`Artifact ${rel} missing or unreadable: ${err.message}`);
      }
    }
  }

  return {
    ok: blockers.length === 0,
    revisionId,
    revisionDir: revDir,
    manifestSha256,
    manifest: manifest || null,
    blockers,
  };
}

/**
 * Verify a committed revision directory against its `manifest.json`.
 * Rejects symlinked `revisions/`, symlinked revision dirs, symlinked artifacts, and container escapes.
 */
export async function verifyRevision(
  workspaceDir,
  revisionId,
  { expectedManifestSha256 = null, requiredArtifacts = [] } = {},
) {
  assertSafeId(revisionId, "revisionId");
  const paths = workspacePaths(workspaceDir);
  let revisionsReal;
  try {
    const [rootReal, revContainerStat] = await Promise.all([
      fs.realpath(paths.root),
      fs.lstat(paths.revisionsDir),
    ]);
    if (!revContainerStat.isDirectory() || revContainerStat.isSymbolicLink()) {
      return {
        ok: false,
        revisionId,
        revisionDir: path.join(paths.revisionsDir, revisionId),
        manifestSha256: null,
        manifest: null,
        blockers: ["revisions/ must be a local non-symlink directory"],
      };
    }
    revisionsReal = await fs.realpath(paths.revisionsDir);
    if (revisionsReal !== path.join(rootReal, "revisions")) {
      return {
        ok: false,
        revisionId,
        revisionDir: path.join(paths.revisionsDir, revisionId),
        manifestSha256: null,
        manifest: null,
        blockers: ["revisions/ escapes workspace directory"],
      };
    }
  } catch (err) {
    return {
      ok: false,
      revisionId,
      revisionDir: path.join(paths.revisionsDir, revisionId),
      manifestSha256: null,
      manifest: null,
      blockers: [`Missing revisions directory: ${err.message}`],
    };
  }
  const revDir = path.join(paths.revisionsDir, revisionId);
  return verifyRevisionDirectory(revDir, revisionsReal, revisionId, {
    expectedManifestSha256,
    requiredArtifacts,
  });
}

/**
 * Explicit operator recovery for a double-crashed workspace where BOTH `.editorial.lock`
 * AND an `.editorial.reclaim.*` guard were left behind by dead PIDs.
 * - Requires exclusive in-process ownership (`inProcessLocks`).
 * - Propagates ALL filesystem I/O errors (`readdir`, `lstat`, `readFile`) — never treats read errors as empty!
 * - Refuses to remove any lock or reclaim file whose owner PID is still alive OR unreadable/unverified!
 */
export async function clearOrphanedLock(workspaceDir) {
  const paths = await ensureWorkspace(workspaceDir);
  const rootReal = await fs.realpath(paths.root);
  if (inProcessLocks.has(rootReal)) {
    throw Object.assign(Error(`Refusing to clear lock: active in-process operation holds ${path.basename(rootReal)}`), {
      status: 409,
    });
  }
  const nonce = randomBytes(8).toString("hex");
  inProcessLocks.set(rootReal, nonce);
  try {
    const entries = await fs.readdir(rootReal);
    const lockPath = path.join(rootReal, ".editorial.lock");

    const checkDeadOwner = async (filePath) => {
      const st = await fs.lstat(filePath).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
      if (!st) return { exists: false, dead: true };
      const raw = await fs.readFile(filePath, "utf8");
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      const pid = parsed?.pid;
      if (!Number.isInteger(pid) || pid <= 0) {
        throw Object.assign(
          Error(`Refusing to clear ${path.basename(filePath)}: owner PID is missing or corrupt`),
          { status: 409 },
        );
      }
      if (isPidAlive(pid)) {
        throw Object.assign(
          Error(`Refusing to clear lock ${path.basename(filePath)}: owner PID ${pid} is still alive`),
          { status: 409 },
        );
      }
      return { exists: true, dead: true };
    };

    const mainLock = await checkDeadOwner(lockPath);
    const reclaimFiles = entries.filter((name) => name.startsWith(".editorial.reclaim.") && !name.endsWith(".tmp"));
    for (const rf of reclaimFiles) {
      await checkDeadOwner(path.join(rootReal, rf));
    }
    const removed = [];
    for (const rf of reclaimFiles) {
      await fs.rm(path.join(rootReal, rf), { force: true });
      removed.push(rf);
    }
    if (mainLock.exists) {
      await fs.rm(lockPath, { force: true });
      removed.push(".editorial.lock");
    }
    return { cleared: removed.length > 0, removed };
  } finally {
    if (inProcessLocks.get(rootReal) === nonce) inProcessLocks.delete(rootReal);
  }
}

/**
 * Record an intended derived draft sync (`timeline.json`) before committing `accepted.json`.
 * If the process crashes BEFORE `accepted.json` commits, recovery discards this marker untouched.
 * If the process crashes AFTER `accepted.json` commits (before `timeline.json` sync completes),
 * `recoverWorkspace()` detects `marker.targetRevisionId === accepted.revisionId` and finishes syncing `timeline.json`!
 */
export async function writePendingDraftSync(workspaceDir, spec) {
  const paths = workspacePaths(workspaceDir);
  assertSafeId(spec?.targetRevisionId, "targetRevisionId");
  await atomicWriteJson(path.join(paths.root, ".sync-draft.json"), {
    targetRevisionId: spec.targetRevisionId,
    mode: spec.mode || "full",
    audioUpdates: spec.audioUpdates || null,
    ...(spec.finishUpdate !== undefined ? { finishUpdate: spec.finishUpdate } : {}),
    recordedAt: new Date().toISOString(),
  });
}

export async function clearPendingDraftSync(workspaceDir) {
  const paths = workspacePaths(workspaceDir);
  await fs.rm(path.join(paths.root, ".sync-draft.json"), { force: true }).catch(() => {});
}

/**
 * Unified draft synchronization helper shared by `adjustWorkspaceAudio` and `recoverWorkspace`.
 * - Mode `"full"` (rollback): writes the target revision's `timeline.resolved.json` to `timeline.json` (propagating I/O errors).
 * - Mode `"audio_gains"` (0-retrace audio adjustment):
 *   - Distinguishes ENOENT (creates clean timeline.json from resolved) from I/O errors (propagates & retains `.sync-draft.json`).
 *   - Preserves unrelated shot edits on valid drafts with an `audio` object (syncing ONLY `audioUpdates`).
 *   - Preserves valid silent drafts (`audio == null`) AND malformed drafts untouched, returning an explicit `draftConflict`
 *     instead of overwriting the user's draft with the accepted timeline!
 */
export async function syncWorkspaceDraftFromRevision(
  workspaceRoot,
  revisionDir,
  mode = "full",
  audioUpdates = null,
  finishUpdate = undefined,
) {
  const timelinePath = path.join(workspaceRoot, "timeline.json");
  const resolvedPath = path.join(revisionDir, "timeline.resolved.json");
  const rst = await fs.lstat(resolvedPath).catch((err) => (err?.code === "ENOENT" ? null : Promise.reject(err)));
  if (!rst) return { synced: false, draftConflict: "missing_resolved_timeline" };
  if (!rst.isFile() || rst.isSymbolicLink()) {
    throw Error("timeline.resolved.json must be a local regular file");
  }
  const resolved = JSON.parse(await fs.readFile(resolvedPath, "utf8"));
  const { source: _s, revisionId: _r, ...clean } = resolved;

  if (mode === "finish" && finishUpdate !== undefined) {
    let curSt = null;
    try {
      curSt = await fs.lstat(timelinePath);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    if (!curSt) {
      await atomicWriteJson(timelinePath, clean);
      return { synced: true, draftConflict: null };
    }
    if (!curSt.isFile() || curSt.isSymbolicLink()) {
      throw Object.assign(Error("timeline.json must be a local regular file"), { status: 400 });
    }
    const rawDraft = await fs.readFile(timelinePath, "utf8");
    let curDraft;
    try {
      curDraft = JSON.parse(rawDraft);
    } catch {
      return { synced: false, draftConflict: "malformed_draft" };
    }
    if (!curDraft || typeof curDraft !== "object" || Array.isArray(curDraft)) {
      return { synced: false, draftConflict: "malformed_draft" };
    }
    if (finishUpdate === null) delete curDraft.finish;
    else curDraft.finish = finishUpdate;
    await atomicWriteJson(timelinePath, curDraft);
    return { synced: true, draftConflict: null };
  }

  if (mode === "audio_gains" && audioUpdates && typeof audioUpdates === "object") {
    let curSt = null;
    try {
      curSt = await fs.lstat(timelinePath);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    if (!curSt) {
      await atomicWriteJson(timelinePath, clean);
      return { synced: true, draftConflict: null };
    }
    if (!curSt.isFile() || curSt.isSymbolicLink()) {
      throw Object.assign(Error("timeline.json must be a local regular file"), { status: 400 });
    }
    // Propagate I/O errors (EIO/EACCES) so caller retains pending `.sync-draft.json`!
    const rawDraft = await fs.readFile(timelinePath, "utf8");
    let curDraft;
    try {
      curDraft = JSON.parse(rawDraft);
    } catch {
      // Preserve malformed user draft untouched and surface explicit conflict.
      return { synced: false, draftConflict: "malformed_draft" };
    }
    if (!curDraft || typeof curDraft !== "object" || Array.isArray(curDraft)) {
      return { synced: false, draftConflict: "malformed_draft" };
    }
    if (!curDraft.audio || typeof curDraft.audio !== "object" || Array.isArray(curDraft.audio)) {
      // Preserve valid silent user draft (e.g. one-shot cut with audio: null) untouched!
      return { synced: false, draftConflict: "draft_has_no_audio" };
    }
    const nextAudio = { ...curDraft.audio };
    for (const [k, v] of Object.entries(audioUpdates)) {
      if (v === null) delete nextAudio[k];
      else nextAudio[k] = v;
    }
    curDraft.audio = nextAudio;
    await atomicWriteJson(timelinePath, curDraft);
    return { synced: true, draftConflict: null };
  }

  await atomicWriteJson(timelinePath, clean);
  return { synced: true, draftConflict: null };
}

/**
 * Reconcile derived workspace state (`current` symlink and any pending `timeline.json` draft sync)
 * from the single durable authority `accepted.json`.
 * Safe to invoke on startup or crash recovery after a parent death between `accepted.json`, `current`, and `timeline.json`.
 * Retains `.sync-draft.json` if syncing `timeline.json` fails due to an I/O error!
 */
export async function recoverWorkspace(
  workspaceDir,
  { syncTimeline = false, lockHeld = false, requiredArtifacts = [] } = {},
) {
  const execRecover = async () => {
    const paths = await ensureWorkspace(workspaceDir);
    const pendingPath = path.join(paths.root, ".sync-draft.json");
    let pending = null;
    try {
      const pst = await fs.lstat(pendingPath);
      if (pst.isFile() && !pst.isSymbolicLink()) {
        pending = JSON.parse(await fs.readFile(pendingPath, "utf8"));
      }
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
      pending = null;
    }

    const accepted = await readAcceptedPointer(workspaceDir);
    if (!accepted) {
      if (pending) await clearPendingDraftSync(workspaceDir);
      return { recovered: false, revisionId: null, repairedCurrent: false, syncedTimeline: false, draftConflict: null };
    }

    const check = await verifyRevision(workspaceDir, accepted.revisionId, {
      expectedManifestSha256: accepted.manifestSha256,
      requiredArtifacts,
    });
    if (!check.ok) {
      throw Error(
        `Cannot recover workspace: accepted revision ${accepted.revisionId} failed integrity verification: ${check.blockers.join("; ")}`,
      );
    }

    const expectedTarget = `revisions/${accepted.revisionId}`;
    let repairedCurrent = false;
    const curTarget = await fs.readlink(paths.currentLink).catch(() => null);
    if (curTarget !== expectedTarget) {
      await atomicSwapSymlink(paths.currentLink, expectedTarget);
      repairedCurrent = true;
    }

    let syncedTimeline = false;
    let draftConflict = null;
    const pendingMatchesAccepted = Boolean(pending && pending.targetRevisionId === accepted.revisionId);
    if (syncTimeline || pendingMatchesAccepted) {
      const mode = pendingMatchesAccepted ? pending.mode || "full" : "full";
      const audioUpdates = pendingMatchesAccepted ? pending.audioUpdates || null : null;
      const finishUpdate = pendingMatchesAccepted ? pending.finishUpdate : undefined;
      // If `syncWorkspaceDraftFromRevision` throws (e.g., EIO), `.sync-draft.json` is retained for retry!
      const syncRes = await syncWorkspaceDraftFromRevision(
        paths.root,
        check.revisionDir,
        mode,
        audioUpdates,
        finishUpdate,
      );
      syncedTimeline = syncRes.synced;
      draftConflict = syncRes.draftConflict;
    }
    if (pending) {
      await clearPendingDraftSync(workspaceDir);
    }

    return {
      recovered: repairedCurrent || syncedTimeline,
      revisionId: accepted.revisionId,
      repairedCurrent,
      syncedTimeline,
      draftConflict,
    };
  };

  return lockHeld ? execRecover() : withWorkspaceLock(workspaceDir, execRecover);
}

/**
 * Atomically promote a staged candidate into `revisions/<rev-id>` and commit `accepted.json`
 * (the single durable authority), then update derived `current` symlink.
 *
 * Crash-safety invariant:
 * - Before `accepted.json` commits: any error moves `destDir` back to staging so `revisions/` stays clean.
 * - After `accepted.json` commits: `destDir` is NEVER moved or deleted (it is durably referenced!).
 *   If updating derived `current` fails, `accepted.json` remains valid and `recoverWorkspace()` repairs `current`.
 */
export async function promoteCandidate(
  workspaceDir,
  candidate,
  {
    artifacts = [],
    metadata = {},
    verify = null,
    lockHeld = false,
    onBeforeAcceptedWrite = null,
    onAfterAcceptedWrite = null,
  } = {},
) {
  const execPromote = async () => {
    const paths = await ensureWorkspace(workspaceDir);
    if (!candidate?.dir || !candidate?.revisionId) {
      throw Error("Invalid candidate handle");
    }
    assertSafeId(candidate.revisionId, "revisionId");
    if (!Array.isArray(artifacts) || artifacts.length === 0) {
      throw Error("promoteCandidate requires at least one declared artifact");
    }

    // 1. Read existing accepted pointer strictly (fail closed on corrupt accepted.json).
    const prev = await readAcceptedPointer(workspaceDir);

    // 2. Inventory and hash every declared artifact inside the staging directory.
    const artifactMap = await hashArtifactSet(candidate.dir, artifacts);

    // 3. Run caller verification gate BEFORE moving out of staging (strict fail-closed).
    if (typeof verify === "function") {
      const verdict = await verify(candidate.dir, artifactMap);
      const passed = verdict === true || (Boolean(verdict) && verdict.ok === true);
      if (!passed) {
        const reason =
          Array.isArray(verdict?.blockers) && verdict.blockers.length
            ? verdict.blockers.join("; ")
            : verdict?.reason || "Candidate verification failed";
        throw Error(`Candidate verification rejected promotion: ${reason}`);
      }
    }

    // 4. Write immutable manifest.json and verify INSIDE staging BEFORE moving.
    await fs.rm(path.join(candidate.dir, ".candidate.json"), { force: true });
    const manifest = {
      schema: REVISION_SCHEMA,
      revisionId: candidate.revisionId,
      parentRevisionId: prev?.revisionId ?? candidate.parentRevisionId,
      createdAt: candidate.createdAt,
      promotedAt: new Date().toISOString(),
      artifacts: artifactMap,
      metadata,
    };
    const manifestSha256 = await atomicWriteJson(path.join(candidate.dir, "manifest.json"), manifest);
    const stagingReal = await fs.realpath(paths.stagingDir);
    const preMoveCheck = await verifyRevisionDirectory(candidate.dir, stagingReal, candidate.revisionId, {
      expectedManifestSha256: manifestSha256,
      requiredArtifacts: artifacts,
    });
    if (!preMoveCheck.ok) {
      throw Error(`Pre-move integrity check failed for ${candidate.revisionId}: ${preMoveCheck.blockers.join("; ")}`);
    }

    // 5. Re-verify non-symlink `revisions/` container and move verified candidate into `revisions/<rev-id>`.
    const revisionsReal = await ensureSafeSubdir(paths.root, ["revisions"]);
    const destDir = path.join(revisionsReal, candidate.revisionId);
    let moved = false;
    let acceptedCommitted = false;
    try {
      await fs.rename(candidate.dir, destDir);
      await fsyncDirBestEffort(revisionsReal);
      moved = true;

      if (typeof onBeforeAcceptedWrite === "function") {
        await onBeforeAcceptedWrite({ destDir, revisionId: candidate.revisionId });
      }

      // 6. Commit single durable authority `accepted.json`.
      const history = Array.isArray(prev?.history) ? [...prev.history] : [];
      history.push(candidate.revisionId);
      const accepted = {
        schema: ACCEPTED_SCHEMA,
        revisionId: candidate.revisionId,
        revisionDir: `revisions/${candidate.revisionId}`,
        manifestSha256,
        promotedAt: manifest.promotedAt,
        previousRevisionId: prev?.revisionId ?? null,
        history,
      };
      await atomicWriteJson(paths.acceptedFile, accepted);
      acceptedCommitted = true;

      if (typeof onAfterAcceptedWrite === "function") {
        await onAfterAcceptedWrite({ destDir, revisionId: candidate.revisionId, accepted });
      }

      // 7. Update derived `current` symlink.
      await atomicSwapSymlink(paths.currentLink, `revisions/${candidate.revisionId}`);

      return {
        revisionId: candidate.revisionId,
        revisionDir: destDir,
        manifestSha256,
        manifest,
        accepted,
        acceptedFile: paths.acceptedFile,
        currentLink: paths.currentLink,
      };
    } catch (err) {
      // ONLY move destDir back if `accepted.json` does NOT reference `candidate.revisionId`!
      // Once `accepted.json` commits, destDir is durably referenced and MUST NEVER be moved/deleted.
      if (moved && !acceptedCommitted) {
        const persisted = await readAcceptedPointer(workspaceDir).catch(() => null);
        if (persisted?.revisionId !== candidate.revisionId) {
          await fs.rename(destDir, candidate.dir).catch(() => {});
        }
      }
      throw err;
    }
  };

  return lockHeld ? execPromote() : withWorkspaceLock(workspaceDir, execPromote);
}

/**
 * Read and integrity-verify the currently accepted revision from single authority `accepted.json`.
 * Reports derived `currentSynced` separately; callers can invoke `recoverWorkspace()` to repair derived pointers.
 */
export async function readAccepted(workspaceDir, { verify = true, requiredArtifacts = [] } = {}) {
  let accepted;
  try {
    accepted = await readAcceptedPointer(workspaceDir);
  } catch (err) {
    if (!verify) throw err;
    return {
      accepted: null,
      revisionDir: null,
      manifest: null,
      verified: false,
      currentSynced: false,
      blockers: [`Corrupt accepted.json: ${err.message}`],
    };
  }
  if (!accepted) return null;
  const paths = workspacePaths(workspaceDir);
  const revDir = path.join(paths.revisionsDir, accepted.revisionId);
  if (!verify) {
    const manifest = JSON.parse(await fs.readFile(path.join(revDir, "manifest.json"), "utf8"));
    return { accepted, revisionDir: revDir, manifest, verified: null, currentSynced: null, blockers: [] };
  }
  const check = await verifyRevision(workspaceDir, accepted.revisionId, {
    expectedManifestSha256: accepted.manifestSha256,
    requiredArtifacts,
  });
  const blockers = [...check.blockers];
  let currentSynced = false;
  try {
    const linkTarget = await fs.readlink(paths.currentLink);
    currentSynced = linkTarget === `revisions/${accepted.revisionId}`;
  } catch {
    currentSynced = false;
  }
  return {
    accepted,
    revisionDir: revDir,
    manifest: check.manifest,
    verified: blockers.length === 0,
    currentSynced,
    blockers,
  };
}

/**
 * List all committed revisions under `<workspace>/revisions/` plus any leftover `.staging/` entries.
 */
export async function listRevisions(workspaceDir) {
  const paths = workspacePaths(workspaceDir);
  let accepted = null;
  let acceptedCorrupt = null;
  try {
    accepted = await readAcceptedPointer(workspaceDir);
  } catch (err) {
    acceptedCorrupt = err.message;
  }
  const revDirStat = await fs.lstat(paths.revisionsDir).catch(() => null);
  const revDirSafe = Boolean(revDirStat && revDirStat.isDirectory() && !revDirStat.isSymbolicLink());
  const revNames = revDirSafe ? (await fs.readdir(paths.revisionsDir).catch(() => [])).sort() : [];
  const revisions = [];
  for (const name of revNames) {
    try {
      assertSafeId(name, "revisionId");
      const revPath = path.join(paths.revisionsDir, name);
      const st = await fs.lstat(revPath);
      if (!st.isDirectory() || st.isSymbolicLink()) {
        revisions.push({ revisionId: name, accepted: false, corrupt: true });
        continue;
      }
      const mPath = path.join(revPath, "manifest.json");
      const mst = await fs.lstat(mPath);
      if (!mst.isFile() || mst.isSymbolicLink()) {
        revisions.push({ revisionId: name, accepted: false, corrupt: true });
        continue;
      }
      const raw = await fs.readFile(mPath, "utf8");
      const m = JSON.parse(raw);
      revisions.push({
        revisionId: name,
        accepted: accepted?.revisionId === name,
        parentRevisionId: m.parentRevisionId ?? null,
        createdAt: m.createdAt ?? null,
        promotedAt: m.promotedAt ?? null,
        manifestSha256: sha256String(raw),
        artifactCount: Object.keys(m.artifacts || {}).length,
      });
    } catch {
      revisions.push({
        revisionId: name,
        accepted: accepted?.revisionId === name,
        corrupt: true,
      });
    }
  }
  const stagingStat = await fs.lstat(paths.stagingDir).catch(() => null);
  const stagingSafe = Boolean(stagingStat && stagingStat.isDirectory() && !stagingStat.isSymbolicLink());
  const stagingNames = stagingSafe ? (await fs.readdir(paths.stagingDir).catch(() => [])).sort() : [];
  return {
    workspaceDir: paths.root,
    acceptedRevisionId: accepted?.revisionId ?? null,
    acceptedCorrupt,
    revisions,
    stagingEntries: stagingNames,
  };
}

/**
 * Atomically roll back `accepted.json` (single durable authority) and derived `current`
 * to a previously committed verified revision.
 */
export async function rollbackRevision(
  workspaceDir,
  targetRevisionId,
  {
    lockHeld = false,
    requiredArtifacts = [],
    onAfterAcceptedWrite = null,
  } = {},
) {
  assertSafeId(targetRevisionId, "targetRevisionId");
  const execRollback = async () => {
    const paths = await ensureWorkspace(workspaceDir);
    const check = await verifyRevision(workspaceDir, targetRevisionId, { requiredArtifacts });
    if (!check.ok) {
      throw Object.assign(
        Error(`Cannot rollback to unverified revision ${targetRevisionId}: ${check.blockers.join("; ")}`),
        { status: 400 },
      );
    }
    const prev = await readAcceptedPointer(workspaceDir);
    const history = Array.isArray(prev?.history) ? [...prev.history] : [];
    history.push(targetRevisionId);
    const accepted = {
      schema: ACCEPTED_SCHEMA,
      revisionId: targetRevisionId,
      revisionDir: `revisions/${targetRevisionId}`,
      manifestSha256: check.manifestSha256,
      promotedAt: new Date().toISOString(),
      previousRevisionId: prev?.revisionId ?? null,
      rolledBackFrom: prev?.revisionId ?? null,
      history,
    };
    await atomicWriteJson(paths.acceptedFile, accepted);
    if (typeof onAfterAcceptedWrite === "function") {
      await onAfterAcceptedWrite({ revisionId: targetRevisionId, accepted });
    }
    await atomicSwapSymlink(paths.currentLink, `revisions/${targetRevisionId}`);
    return {
      revisionId: targetRevisionId,
      revisionDir: check.revisionDir,
      manifestSha256: check.manifestSha256,
      manifest: check.manifest,
      accepted,
    };
  };

  return lockHeld ? execRollback() : withWorkspaceLock(workspaceDir, execRollback);
}

/**
 * Remove stale failed/abandoned staging directories under `<workspace>/.staging/`.
 * Skips active in-flight staging entries whose owner PID is still alive (unless `includeActive: true`).
 */
export async function sweepStaging(workspaceDir, { includeActive = false, staleAgeMs = 10 * 60 * 1000 } = {}) {
  const paths = await ensureWorkspace(workspaceDir);
  const entries = await fs.readdir(paths.stagingDir).catch(() => []);
  const removed = [];
  const skipped = [];
  const now = Date.now();
  for (const name of entries) {
    const entryDir = path.join(paths.stagingDir, name);
    let canRemove = includeActive;
    if (!canRemove) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(entryDir, ".candidate.json"), "utf8"));
        if (meta?.status === "failed") {
          canRemove = true;
        } else if (meta?.status === "staging") {
          if (Number.isInteger(meta.pid)) {
            canRemove = !isPidAlive(meta.pid);
          } else {
            const age = now - Date.parse(meta.createdAt || 0);
            canRemove = Number.isFinite(age) && age > staleAgeMs;
          }
        }
      } catch {
        const st = await fs.lstat(entryDir).catch(() => null);
        canRemove = Boolean(st && now - st.mtimeMs > staleAgeMs);
      }
    }
    if (canRemove) {
      await fs.rm(entryDir, { recursive: true, force: true });
      removed.push(name);
    } else {
      skipped.push(name);
    }
  }
  return { removed, skipped };
}
