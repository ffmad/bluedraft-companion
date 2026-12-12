import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { probeBaker } from "./baker.mjs";
import runner from "./project-runner.cjs";
import { requireTool } from "../packages/project-runtime/compatibility.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANION_ROOT = path.resolve(__dirname, "..");

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const REMOTE_TIMEOUT_MS = 4500;
const COMMIT_INFO_TIMEOUT_MS = 2500;
const REBUILD_GRACE_SEC = 120;

const REPO_SPECS = {
  companion: {
    id: "companion",
    name: "BlueDraft Companion",
    role: "Local 3D workbench, Design Brain & Studio publishing server",
    owner: "ffmad",
    repo: "bluedraft-companion",
    branch: "main",
    repoUrl: "https://github.com/ffmad/bluedraft-companion",
    manifestFile: "package.json",
    buildPaths: ["src", "packages"],
  },
  bluedraft: {
    id: "bluedraft",
    name: "BlueDraft Core",
    role: "Rust parametric blueprint solver, verifier & MCP server",
    owner: "ffmad",
    repo: "bluedraft",
    branch: "main",
    repoUrl: "https://github.com/ffmad/bluedraft",
    manifestFile: "Cargo.toml",
    buildPaths: ["crates", "src", "Cargo.toml"],
  },
  "bluedraft-baker": {
    id: "bluedraft-baker",
    name: "BlueDraft Baker",
    role: "Standalone Rust PBR texture atlas baker",
    owner: "ffmad",
    repo: "bluedraft-baker",
    branch: "main",
    repoUrl: "https://github.com/ffmad/bluedraft-baker",
    manifestFile: "Cargo.toml",
    buildPaths: ["src", "Cargo.toml"],
  },
};

export function parseSemver(value) {
  if (typeof value !== "string") return null;
  const m = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a, b) {
  const pa = Array.isArray(a) ? a : parseSemver(a);
  const pb = Array.isArray(b) ? b : parseSemver(b);
  if (!pa || !pb) return 0;
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
}

function defaultCachePath() {
  const home = process.env.BLUEDRAFT_HOME || path.join(os.homedir(), ".bluedraft");
  return path.join(home, "update-check.json");
}

function whichBinary(bin) {
  if (!bin) return null;
  if (path.isAbsolute(bin)) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return fs.statSync(bin).isFile() ? bin : null;
    } catch {
      return null;
    }
  }
  const pathEnv = process.env.PATH || "";
  const home = os.homedir();
  const extraDirs = [
    path.join(home, ".local/bin"),
    path.join(home, ".cargo/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const dirs = [...new Set([...pathEnv.split(path.delimiter), ...extraDirs])].filter(Boolean);
  for (const d of dirs) {
    const candidate = path.join(d, bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function findEnclosingGitRepo(startPath) {
  if (!startPath) return null;
  let cur;
  try {
    const real = fs.realpathSync(startPath);
    cur = fs.statSync(real).isDirectory() ? real : path.dirname(real);
  } catch {
    return null;
  }
  for (let depth = 0; depth < 8; depth++) {
    if (fs.existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function gitSync(repoDir, args) {
  try {
    return execFileSync("git", ["-C", repoDir, ...args], {
      encoding: "utf8",
      timeout: 2000,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).trim();
  } catch {
    return null;
  }
}

function isGitAncestor(repoDir, ancestorSha, descendantRef = "HEAD") {
  if (!repoDir || !ancestorSha) return false;
  try {
    execFileSync("git", ["-C", repoDir, "merge-base", "--is-ancestor", ancestorSha, descendantRef], {
      timeout: 1500,
      stdio: ["ignore", "ignore", "ignore"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return true;
  } catch {
    return false;
  }
}

function maxSourceMtimeMs(dir, depth = 0) {
  if (depth > 6) return 0;
  let latest = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === "target" || ent.name === "dist" || ent.name === ".git") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const sub = maxSourceMtimeMs(full, depth + 1);
      if (sub > latest) latest = sub;
    } else if (ent.isFile()) {
      try {
        const m = fs.statSync(full).mtimeMs;
        if (m > latest) latest = m;
      } catch {
        // ignore
      }
    }
  }
  return latest;
}

function checkRebuildNeeded(repoDir, artifactPath, buildPaths) {
  if (!repoDir || !artifactPath) return false;
  let artifactMtimeMs;
  try {
    artifactMtimeMs = fs.statSync(artifactPath).mtimeMs;
  } catch {
    return false;
  }
  let newestSrcMs = 0;
  for (const rel of buildPaths || []) {
    const full = path.join(repoDir, rel);
    try {
      const st = fs.statSync(full);
      const m = st.isDirectory() ? maxSourceMtimeMs(full) : st.mtimeMs;
      if (m > newestSrcMs) newestSrcMs = m;
    } catch {
      // ignore
    }
  }
  if (!newestSrcMs) return false;
  // Require source files on disk to be genuinely newer than built artifact (catches `git pull` without rebuild,
  // while never false-alarming when someone builds and commits afterwards)
  return newestSrcMs - artifactMtimeMs > REBUILD_GRACE_SEC * 1000;
}

function detectLocalCompanion() {
  let version = null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(COMPANION_ROOT, "package.json"), "utf8"));
    version = typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    // ignore
  }
  const repoDir = findEnclosingGitRepo(COMPANION_ROOT);
  const sha = repoDir ? gitSync(repoDir, ["rev-parse", "HEAD"]) : null;
  const branch = repoDir ? gitSync(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]) : null;
  const distIndex = path.join(COMPANION_ROOT, "dist", "index.html");
  const rebuildNeeded = repoDir ? checkRebuildNeeded(repoDir, distIndex, REPO_SPECS.companion.buildPaths) : false;

  return {
    installed: true,
    compatible: true,
    version,
    sha,
    shortSha: sha ? sha.slice(0, 7) : null,
    branch,
    repoDir: repoDir || COMPANION_ROOT,
    binaryPath: path.join(COMPANION_ROOT, "bin", "bluedraft-companion.mjs"),
    rebuildNeeded,
  };
}

function detectLocalBluedraft() {
  const cmd = process.env.BLUEDRAFT_BIN || "bluedraft";
  const binPath = whichBinary(cmd);
  if (!binPath) {
    return {
      installed: false,
      compatible: false,
      version: null,
      sha: null,
      shortSha: null,
      branch: null,
      repoDir: null,
      binaryPath: null,
      rebuildNeeded: false,
    };
  }
  let version = null;
  let compatible = true;
  let compatMessage = null;
  try {
    version = runner.cliVersion(cmd);
    requireTool("bluedraft", version);
  } catch (err) {
    // Extract raw semver if incompatible so UI can still display installed -> latest
    try {
      const raw = execFileSync(binPath, ["--version"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      const m = raw.match(/(\d+\.\d+\.\d+)/);
      if (m) version = m[1];
    } catch {
      // ignore
    }
    compatible = false;
    compatMessage = err?.message || "Incompatible BlueDraft CLI version";
  }

  let realBin = binPath;
  try {
    realBin = fs.realpathSync(binPath);
  } catch {
    // ignore
  }
  const repoDir = findEnclosingGitRepo(realBin);
  const sha = repoDir ? gitSync(repoDir, ["rev-parse", "HEAD"]) : null;
  const branch = repoDir ? gitSync(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]) : null;
  const rebuildNeeded = repoDir ? checkRebuildNeeded(repoDir, realBin, REPO_SPECS.bluedraft.buildPaths) : false;

  return {
    installed: true,
    compatible,
    compatMessage,
    version,
    sha,
    shortSha: sha ? sha.slice(0, 7) : null,
    branch,
    repoDir,
    binaryPath: binPath,
    rebuildNeeded,
  };
}

function detectLocalBaker() {
  const probed = probeBaker();
  if (!probed?.installed || !probed.path) {
    return {
      installed: false,
      compatible: true,
      version: null,
      sha: null,
      shortSha: null,
      branch: null,
      repoDir: null,
      binaryPath: null,
      rebuildNeeded: false,
    };
  }
  const m = String(probed.version || "").match(/(\d+\.\d+\.\d+)/);
  const version = m ? m[1] : null;
  let realBin = probed.path;
  try {
    realBin = fs.realpathSync(probed.path);
  } catch {
    // ignore
  }
  const repoDir = findEnclosingGitRepo(realBin);
  const sha = repoDir ? gitSync(repoDir, ["rev-parse", "HEAD"]) : null;
  const branch = repoDir ? gitSync(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]) : null;
  const rebuildNeeded = repoDir ? checkRebuildNeeded(repoDir, realBin, REPO_SPECS["bluedraft-baker"].buildPaths) : false;

  return {
    installed: true,
    compatible: probed.compatible !== false,
    version,
    sha,
    shortSha: sha ? sha.slice(0, 7) : null,
    branch,
    repoDir,
    binaryPath: probed.path,
    rebuildNeeded,
  };
}

export function parseLsRemoteOutput(stdout, branch = "main") {
  let remoteSha = null;
  let latestTag = null;
  let latestTagParsed = null;

  for (const line of String(stdout || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/);
    if (!sha || !ref || !/^[0-9a-f]{40}$/i.test(sha)) continue;
    if (ref === `refs/heads/${branch}`) {
      remoteSha = sha;
    } else if (ref.startsWith("refs/tags/")) {
      const tag = ref.slice("refs/tags/".length).replace(/\^\{\}$/, "");
      const parsed = parseSemver(tag);
      if (parsed && (!latestTagParsed || compareSemver(parsed, latestTagParsed) > 0)) {
        latestTagParsed = parsed;
        latestTag = parsed.join(".");
      }
    }
  }
  return { remoteSha, latestTag };
}

async function fetchManifestVersion(spec) {
  const url = `https://raw.githubusercontent.com/${spec.owner}/${spec.repo}/${spec.branch}/${spec.manifestFile}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COMMIT_INFO_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const text = await res.text();
    if (spec.manifestFile === "package.json") {
      const pkg = JSON.parse(text);
      return parseSemver(pkg.version) ? pkg.version : null;
    }
    const m = text.match(/^\s*version\s*=\s*"(\d+\.\d+\.\d+)"/m);
    return m ? m[1] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCommitSummary(spec, sha) {
  if (!sha) return null;
  const url = `https://api.github.com/repos/${spec.owner}/${spec.repo}/commits/${sha}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), COMMIT_INFO_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "bluedraft-companion-update-check",
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const message = String(data?.commit?.message || "").split(/\r?\n/)[0].trim();
    const date = data?.commit?.committer?.date || data?.commit?.author?.date || null;
    return {
      title: message ? message.slice(0, 120) : null,
      date,
      url: data?.html_url || null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function defaultProbeRemote(spec) {
  const gitUrl = `${spec.repoUrl}.git`;
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-remote", "--refs", gitUrl, `refs/heads/${spec.branch}`, "refs/tags/v*"],
      {
        timeout: REMOTE_TIMEOUT_MS,
        encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      }
    );
    const { remoteSha, latestTag } = parseLsRemoteOutput(stdout, spec.branch);
    if (!remoteSha && !latestTag) {
      return { ok: false, error: "Empty remote ref response" };
    }
    return {
      ok: true,
      remoteSha,
      latestTag,
    };
  } catch (err) {
    // Fallback to raw manifest if git is missing or blocked
    const manifestVersion = await fetchManifestVersion(spec);
    if (manifestVersion) {
      return { ok: true, remoteSha: null, latestTag: manifestVersion };
    }
    return { ok: false, error: err?.message || "Could not reach GitHub" };
  }
}

export function evaluateComponentUpdate(spec, local, remote, opts = {}) {
  const isAncestorFn = opts.isAncestor || isGitAncestor;
  const base = {
    id: spec.id,
    name: spec.name,
    role: spec.role,
    repoUrl: spec.repoUrl,
    installed: Boolean(local.installed),
    compatible: local.compatible !== false,
    compatMessage: local.compatMessage || null,
    installedVersion: local.version || null,
    installedSha: local.sha || null,
    installedShortSha: local.shortSha || (local.sha ? local.sha.slice(0, 7) : null),
    branch: local.branch || null,
    repoDir: local.repoDir || null,
    binaryPath: local.binaryPath || null,
    latestVersion: remote?.latestVersion || remote?.latestTag || null,
    latestSha: remote?.remoteSha || null,
    latestShortSha: remote?.remoteSha ? remote.remoteSha.slice(0, 7) : null,
    latestCommitTitle: remote?.commitTitle || null,
    latestCommitDate: remote?.commitDate || null,
    compareUrl: null,
    localAhead: false,
    rebuildNeeded: Boolean(local.rebuildNeeded),
    status: "up-to-date",
    reason: null,
    error: null,
  };

  if (!local.installed) {
    base.status = "not-installed";
    base.reason = `${spec.name} is not installed on PATH`;
    return base;
  }

  if (!remote || !remote.ok) {
    if (local.compatible === false) {
      base.status = "update-available";
      base.reason = local.compatMessage || "Installed version is incompatible with Companion";
      return base;
    }
    if (local.rebuildNeeded) {
      base.status = "rebuild-needed";
      base.reason = "Local source checkout is newer than the compiled build";
      return base;
    }
    base.status = "offline";
    base.error = remote?.error || "Could not reach GitHub";
    return base;
  }

  const remoteVersion = remote.latestVersion || remote.latestTag || null;
  const tagNewer =
    Boolean(remoteVersion && local.version) && compareSemver(remoteVersion, local.version) > 0;

  let commitsBehind = false;
  if (local.sha && remote.remoteSha) {
    if (local.sha !== remote.remoteSha) {
      if (local.repoDir && isAncestorFn(local.repoDir, remote.remoteSha, "HEAD")) {
        base.localAhead = true;
      } else {
        commitsBehind = true;
      }
    }
  }

  if (local.sha && remote.remoteSha && commitsBehind) {
    base.compareUrl = `${spec.repoUrl}/compare/${local.sha.slice(0, 7)}...${remote.remoteSha.slice(0, 7)}`;
  } else if (remote.remoteSha) {
    base.compareUrl = `${spec.repoUrl}/commits/${spec.branch}`;
  }

  if (local.compatible === false) {
    base.status = "update-available";
    base.reason = local.compatMessage || "Installed version is incompatible with Companion";
  } else if (tagNewer) {
    base.status = "update-available";
    base.reason = `New release v${remoteVersion} available (installed v${local.version})`;
  } else if (commitsBehind) {
    base.status = "update-available";
    base.reason = `New commits on ${spec.branch} (${local.sha.slice(0, 7)} → ${remote.remoteSha.slice(0, 7)})`;
  } else if (local.rebuildNeeded) {
    base.status = "rebuild-needed";
    base.reason = "Local checkout was pulled but needs a rebuild";
  } else {
    base.status = "up-to-date";
    base.reason = base.localAhead ? "Up to date (local commits ahead of main)" : "Up to date";
  }

  return base;
}

export function buildUpdateGuidance(components) {
  const actionable = components.filter(
    (c) => c.status === "update-available" || c.status === "rebuild-needed" || (c.id === "bluedraft" && c.status === "not-installed")
  );
  if (actionable.length === 0) {
    return {
      aiPrompt:
        "Please check if my local BlueDraft Core and BlueDraft Companion repositories are up to date on main, rebuild if needed, and verify with `bluedraft --version` and `bluedraft-companion doctor`.",
      shellCommands: "",
    };
  }

  const promptLines = ["Please update my local BlueDraft setup:"];
  const shellLines = [];

  for (const c of actionable) {
    const fromTag = c.installedVersion
      ? `v${c.installedVersion}${c.installedShortSha ? ` @ ${c.installedShortSha}` : ""}`
      : c.installedShortSha || "not installed";
    const toTag = c.latestVersion
      ? `v${c.latestVersion}${c.latestShortSha ? ` @ ${c.latestShortSha}` : ""}`
      : c.latestShortSha || "latest main";

    if (c.id === "bluedraft") {
      const dir = c.repoDir || "~/.local/share/bluedraft";
      if (c.status === "rebuild-needed") {
        promptLines.push(
          `- BlueDraft Core (${fromTag}, local checkout in ${dir}): rebuild with \`cargo build --release --locked\` and verify \`bluedraft --version\`.`
        );
        shellLines.push(`cd "${dir}" && cargo build --release --locked && bluedraft --version`);
      } else if (c.status === "not-installed") {
        promptLines.push(
          `- BlueDraft Core (missing): clone ${c.repoUrl} into ${dir}, run \`cargo build --release --locked\`, symlink \`bluedraft\` and \`bluedraft-mcp\` into ~/.local/bin, and verify \`bluedraft --version\`.`
        );
        shellLines.push(
          `git clone ${c.repoUrl}.git "${dir}" && cd "${dir}" && cargo build --release --locked`
        );
      } else {
        promptLines.push(
          `- BlueDraft Core (${fromTag} → ${toTag}) in ${dir}: pull latest \`main\`, run \`cargo build --release --locked\`, and verify \`bluedraft --version\`.`
        );
        shellLines.push(`cd "${dir}" && git pull --ff-only origin main && cargo build --release --locked && bluedraft --version`);
      }
    } else if (c.id === "companion") {
      const dir = c.repoDir || COMPANION_ROOT;
      if (c.status === "rebuild-needed") {
        promptLines.push(
          `- BlueDraft Companion (${fromTag}) in ${dir}: run \`npm run build\`, then restart \`bluedraft-companion serve\`.`
        );
        shellLines.push(`cd "${dir}" && npm run build`);
      } else {
        promptLines.push(
          `- BlueDraft Companion (${fromTag} → ${toTag}) in ${dir}: pull latest \`main\`, install dependencies if lockfile changed, run \`npm run build\`, and restart \`bluedraft-companion serve\`.`
        );
        shellLines.push(`cd "${dir}" && git pull --ff-only origin main && pnpm install && npm run build`);
      }
    } else if (c.id === "bluedraft-baker") {
      const dir = c.repoDir || "~/Development/bluedraft-baker";
      if (c.status === "rebuild-needed") {
        promptLines.push(`- BlueDraft Baker (${fromTag}) in ${dir}: rebuild with \`cargo build --release --locked\`.`);
        shellLines.push(`cd "${dir}" && cargo build --release --locked`);
      } else {
        promptLines.push(
          `- BlueDraft Baker (${fromTag} → ${toTag}) in ${dir}: pull latest \`main\` and run \`cargo build --release --locked\`.`
        );
        shellLines.push(`cd "${dir}" && git pull --ff-only origin main && cargo build --release --locked`);
      }
    }
  }

  promptLines.push("After updating, run `bluedraft-companion doctor` to confirm every tool is compatible and ready.");

  return {
    aiPrompt: promptLines.join("\n"),
    shellCommands: shellLines.join("\n"),
  };
}

function localFingerprint(locals) {
  return locals
    .map((l) => `${l.id}:${l.installed ? 1 : 0}:${l.version || ""}:${l.sha || ""}:${l.rebuildNeeded ? 1 : 0}:${l.compatible ? 1 : 0}`)
    .join("|");
}

function readDiskCache(cachePath) {
  try {
    if (!fs.existsSync(cachePath)) return null;
    return JSON.parse(fs.readFileSync(cachePath, "utf8"));
  } catch {
    return null;
  }
}

function writeDiskCache(cachePath, payload) {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  } catch {
    // Non-fatal: cache write errors must never fail update checks
  }
}

let memoryCache = null;
let inflightPromise = null;

export function clearUpdateCache() {
  memoryCache = null;
  inflightPromise = null;
}

export async function checkForUpdates(opts = {}) {
  const force = Boolean(opts.force);
  const now = opts.now ?? Date.now();
  const ttlMs = opts.ttlMs ?? CACHE_TTL_MS;
  const cachePath = opts.cachePath === undefined ? defaultCachePath() : opts.cachePath;
  const useSharedCache = opts.probeRemote === undefined && opts.detectLocals === undefined && opts.cachePath === undefined;

  const detectLocals =
    opts.detectLocals ||
    (() => {
      const comp = { id: "companion", ...detectLocalCompanion() };
      const core = { id: "bluedraft", ...detectLocalBluedraft() };
      const baker = { id: "bluedraft-baker", ...detectLocalBaker() };
      const list = [comp, core];
      if (baker.installed) list.push(baker);
      return list;
    });

  const locals = detectLocals();
  const fp = localFingerprint(locals);

  if (!force) {
    const cached =
      (useSharedCache && memoryCache) || (cachePath ? readDiskCache(cachePath) : null);
    if (
      cached &&
      cached.fingerprint === fp &&
      typeof cached.checkedAtMs === "number" &&
      now - cached.checkedAtMs < ttlMs
    ) {
      return { ...cached.report, cached: true };
    }
  }

  if (useSharedCache && inflightPromise && !force) {
    return inflightPromise;
  }

  const run = async () => {
    const probeRemote = opts.probeRemote || defaultProbeRemote;
    const fetchSummary = opts.fetchCommitSummary || (opts.probeRemote ? async () => null : fetchCommitSummary);
    const fetchManifest = opts.fetchManifestVersion || (opts.probeRemote ? async () => null : fetchManifestVersion);

    const components = await Promise.all(
      locals.map(async (local) => {
        const spec = REPO_SPECS[local.id];
        if (!spec) return null;
        const remote = await probeRemote(spec, local);

        // If local has no git SHA (e.g. standalone binary / tarball) and remote succeeded, also check manifest version
        let enrichedRemote = remote ? { ...remote } : null;
        if (enrichedRemote?.ok && !local.sha) {
          const manifestVer = await fetchManifest(spec);
          if (manifestVer && (!enrichedRemote.latestTag || compareSemver(manifestVer, enrichedRemote.latestTag) > 0)) {
            enrichedRemote.latestVersion = manifestVer;
          }
        }

        let evaluated = evaluateComponentUpdate(spec, local, enrichedRemote, {
          isAncestor: opts.isAncestor,
        });

        // Only hit GitHub commit REST endpoint when an update is actually detected (keeps REST calls near zero)
        if (evaluated.status === "update-available" && evaluated.latestSha) {
          const summary = await fetchSummary(spec, evaluated.latestSha);
          if (summary) {
            evaluated = {
              ...evaluated,
              latestCommitTitle: summary.title || evaluated.latestCommitTitle,
              latestCommitDate: summary.date || evaluated.latestCommitDate,
            };
          }
        }
        return evaluated;
      })
    );

    const validComponents = components.filter(Boolean);
    const updates = validComponents.filter((c) => c.status === "update-available" || c.status === "rebuild-needed");
    const offline = validComponents.length > 0 && validComponents.every((c) => c.status === "offline");
    const guidance = buildUpdateGuidance(validComponents);

    const report = {
      checkedAt: new Date(now).toISOString(),
      cached: false,
      offline,
      hasUpdate: updates.length > 0,
      updateCount: updates.length,
      components: validComponents,
      aiPrompt: guidance.aiPrompt,
      shellCommands: guidance.shellCommands,
    };

    const envelope = { fingerprint: fp, checkedAtMs: now, report };
    if (useSharedCache) memoryCache = envelope;
    if (cachePath && !offline) writeDiskCache(cachePath, envelope);
    return report;
  };

  if (useSharedCache) {
    inflightPromise = run().finally(() => {
      inflightPromise = null;
    });
    return inflightPromise;
  }
  return run();
}
