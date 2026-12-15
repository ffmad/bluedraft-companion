import projectRunner from "./project-runner.cjs";
import { registry as createRegistry } from "./registry/projects.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const CRED_DIR = path.join(os.homedir(), ".bluedraft");
const CRED_PATH = path.join(CRED_DIR, "credentials.json");
const DEFAULT_STUDIO_URL = (process.env.BLUEDRAFT_STUDIO_URL || "https://bluedraft.studio").replace(/\/+$/, "");

const pendingStates = new Map(); // state -> { studioUrl, createdAt }

export function readStudioCredentials() {
  try {
    if (!fs.existsSync(CRED_PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(CRED_PATH, "utf8"));
    if (!raw?.token || !raw?.studioUrl) return null;
    return {
      studioUrl: String(raw.studioUrl).replace(/\/+$/, ""),
      token: String(raw.token),
      handle: String(raw.handle || ""),
      displayName: String(raw.displayName || raw.handle || ""),
      avatarUrl: raw.avatarUrl ? String(raw.avatarUrl) : null,
      connectedAt: raw.connectedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function writeStudioCredentials(creds) {
  fs.mkdirSync(CRED_DIR, { recursive: true, mode: 0o700 });
  const payload = {
    studioUrl: String(creds.studioUrl || DEFAULT_STUDIO_URL).replace(/\/+$/, ""),
    token: String(creds.token),
    handle: String(creds.handle || ""),
    displayName: String(creds.displayName || creds.handle || ""),
    avatarUrl: creds.avatarUrl ? String(creds.avatarUrl) : null,
    connectedAt: new Date().toISOString(),
  };
  fs.writeFileSync(CRED_PATH, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(CRED_PATH, 0o600);
  } catch {}
  return payload;
}

export function clearStudioCredentials() {
  try {
    if (fs.existsSync(CRED_PATH)) fs.unlinkSync(CRED_PATH);
  } catch {}
}

function normalizeStudioUrl(raw) {
  const s = String(raw || DEFAULT_STUDIO_URL).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(s)) throw new Error("Studio URL must start with http:// or https://");
  const u=new URL(s);
  if (u.origin!==s || (u.protocol!=="https:" && !["127.0.0.1","localhost"].includes(u.hostname)))
    throw Error("Use an HTTPS Studio origin or local loopback");
  return u.origin;
}

function sanitizeSlug(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || `build-${Date.now().toString(36)}`;
}

async function verifyTokenRemote(studioUrl, token) {
  const res = await fetch(`${studioUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Studio rejected token (${res.status}): ${txt.slice(0, 140)}`);
  }
  const data = await res.json();
  return data.user;
}

const MAX_FIRMWARE_BYTES = 512 * 1024;
const MAX_FIRMWARE_FILES = 4;

function normalizeFirmwareRelPath(raw) {
  const rel = String(raw || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!/^firmware\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\.(?:mjs|js)$/.test(rel)) return null;
  if (rel.includes("..")) return null;
  return rel;
}

function collectLocalFirmwareFiles(proj) {
  if (!proj?.dir) return [];
  let bp = proj.blueprint || null;
  if (!bp) {
    const bpPath = path.join(proj.dir, "blueprint.json");
    if (fs.existsSync(bpPath)) {
      try {
        bp = JSON.parse(fs.readFileSync(bpPath, "utf8"));
      } catch {}
    }
  }
  const displays = Array.isArray(bp?.sim?.displays) ? bp.sim.displays : [];
  if (!displays.length) return [];
  const rootDir = path.resolve(proj.dir);
  const seen = new Set();
  const out = [];
  for (const d of displays) {
    if (out.length >= MAX_FIRMWARE_FILES) break;
    const rel = normalizeFirmwareRelPath(d?.firmware);
    if (!rel || seen.has(rel)) continue;
    const full = path.resolve(rootDir, rel);
    if (!full.startsWith(rootDir + path.sep)) continue;
    try {
      const st = fs.statSync(full);
      if (!st.isFile() || st.size <= 0 || st.size > MAX_FIRMWARE_BYTES) continue;
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) continue;
      seen.add(rel);
      out.push({ rel, full, buf, mtimeMs: st.mtimeMs });
    } catch {}
  }
  return out;
}

function mimeForExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".glb": "model/gltf-binary",
    ".json": "application/json",
    ".toml": "text/plain",
    ".mjs": "text/plain; charset=utf-8",
    ".js": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
  };
  return map[ext] || "application/octet-stream";
}

function fileBlob(filePath) {
  const buf = fs.readFileSync(filePath);
  return new Blob([buf], { type: mimeForExt(filePath) });
}

function normalizeLoopbackHost(rawHost) {
  const host = String(rawHost || "127.0.0.1:4310").trim();
  const m6 = host.match(/^\[::1\]:(\d+)$/);
  if (m6) return `127.0.0.1:${m6[1]}`;
  const m0 = host.match(/^0\.0\.0\.0:(\d+)$/);
  if (m0) return `127.0.0.1:${m0[1]}`;
  return host;
}

function detectImageExt(buf, fallbackExt) {
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return ".webp";
  }
  if (buf.length >= 8 && buf.toString("hex", 0, 8) === "89504e470d0a1a0a") {
    return ".png";
  }
  if (buf.length >= 3 && buf.toString("hex", 0, 3) === "ffd8ff") {
    return ".jpg";
  }
  return fallbackExt || ".png";
}

function imageBlobAndName(filePath, baseName) {
  const buf = fs.readFileSync(filePath);
  const ext = detectImageExt(buf, path.extname(filePath).toLowerCase());
  const stem = path.basename(baseName || filePath, path.extname(baseName || filePath)) || "image";
  const filename = `${stem}${ext}`;
  return { blob: new Blob([buf], { type: mimeForExt(filename) }), filename };
}

export function resolveProjectRelFile(proj, relOrUrl) {
  if (!relOrUrl) return null;
  const cleanUrl = String(relOrUrl).split("?")[0];
  const apiPrefix = `/api/file/${encodeURIComponent(proj.id)}/`;
  const rawPrefix = `/api/file/${proj.id}/`;
  let rel = cleanUrl;
  if (cleanUrl.startsWith(apiPrefix)) rel = decodeURIComponent(cleanUrl.slice(apiPrefix.length));
  else if (cleanUrl.startsWith(rawPrefix)) rel = decodeURIComponent(cleanUrl.slice(rawPrefix.length));
  const candidates = [path.join(proj.dir, rel), path.join(proj.dir, path.basename(rel))];
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

function coverCandidateScore(filePath) {
  const base = path.basename(filePath).toLowerCase();
  let score = 0;
  if (/^cover\./.test(base)) score += 120;
  if (/(^|[_-])hero([_.-]|$)/.test(base)) score += 100;
  if (/(^|[_-])(beauty|studio|showcase|front|34|render)([_.-]|$)/.test(base)) score += 50;
  if (/jolteon/.test(base)) score += 25;
  if (/(4view|4state|sheet|grid|proof|contact|diff|trace|exploded|webgpu|webgl|screenshot|raw[_-])/.test(base)) score -= 90;
  return score;
}

function pickLocalCoverFile(proj) {
  const dir = proj.dir;
  const seen = new Set();
  const candidates = [];
  const push = (p) => {
    const resolved = path.resolve(p);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      candidates.push(resolved);
    }
  };
  for (const name of ["cover.webp", "cover.png", "cover.jpg", "hero.webp", "hero.png", "hero.jpg"]) {
    push(path.join(dir, name));
  }
  if (Array.isArray(proj.renders)) {
    for (const r of proj.renders) {
      if (r.name) {
        push(path.join(dir, "renders", r.name));
        push(path.join(dir, r.name));
      }
    }
  }
  const rendersDir = path.join(dir, "renders");
  if (fs.existsSync(rendersDir)) {
    try {
      for (const f of fs.readdirSync(rendersDir).sort()) {
        if (/\.(webp|png|jpe?g)$/i.test(f)) push(path.join(rendersDir, f));
      }
    } catch {}
  }
  if (candidates.length) {
    candidates.sort((a, b) => coverCandidateScore(b) - coverCandidateScore(a));
    return candidates[0];
  }
  if (Array.isArray(proj.refs)) {
    for (const r of proj.refs) {
      if (r.name) {
        push(path.join(dir, "refs", r.name));
        push(path.join(dir, r.name));
      }
    }
  }
  for (const name of ["preview.png", "preview_4view.png"]) {
    push(path.join(dir, name));
  }
  return candidates[0] || null;
}

function pickLocalConceptFile(proj) {
  const dir = proj.dir;
  if (!Array.isArray(proj.refs)) return null;
  for (const r of proj.refs) {
    if (!r?.name) continue;
    for (const p of [path.join(dir, "refs", r.name), path.join(dir, r.name)]) {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
  }
  return null;
}

function computeEnvelopeMm(bp) {
  const env = bp?.envelope || bp?.bounds || null;
  if (!env) return "Parametric";
  const w = env.width ?? env.w ?? env.size?.[0];
  const h = env.height ?? env.h ?? env.size?.[1];
  const d = env.depth ?? env.d ?? env.size?.[2];
  if (w && h && d) return `${Number(w).toFixed(1)} × ${Number(h).toFixed(1)} × ${Number(d).toFixed(1)} mm`;
  return "Parametric";
}

function summarizeLocalBundle(proj) {
  if (!proj) return null;
  const g0 = proj.glbs?.[0] || null;
  const rawGlb = g0 ? resolveProjectRelFile(proj, g0.file || g0.url || g0.name) : null;
  const bpPath = path.join(proj.dir, "blueprint.json");
  const hasBlueprint = fs.existsSync(bpPath);
  const tomlPath = proj.tomlFile ? path.join(proj.dir, proj.tomlFile) : null;
  const hasToml = Boolean(tomlPath && fs.existsSync(tomlPath));
  const svgPath = [
    path.join(proj.dir, "blueprint_2d.svg"),
    path.join(proj.dir, `${proj.id}_blueprint.svg`),
  ].find((p) => fs.existsSync(p));
  const coverPath = pickLocalCoverFile(proj);
  const conceptPath = pickLocalConceptFile(proj);
  const firmwareFiles = collectLocalFirmwareFiles(proj);
  const mtimes = [rawGlb, hasBlueprint ? bpPath : null, hasToml ? tomlPath : null, coverPath, ...firmwareFiles.map((f) => f.full)]
    .filter(Boolean)
    .map((p) => {
      try {
        return fs.statSync(p).mtimeMs;
      } catch {
        return 0;
      }
    });
  const localUpdatedMs = mtimes.length ? Math.max(...mtimes) : proj.updatedAtMs || 0;
  let glbSizeKb = g0?.sizeKb ? Math.round(Number(g0.sizeKb)) : null;
  if (rawGlb) {
    try {
      glbSizeKb = Math.max(1, Math.round(fs.statSync(rawGlb).size / 1024));
    } catch {}
  }
  return {
    glbFile: rawGlb ? path.basename(rawGlb) : null,
    glbSizeKb,
    hasBlueprint,
    hasToml,
    hasSvg: Boolean(svgPath),
    coverFile: coverPath ? path.basename(coverPath) : null,
    conceptFile: conceptPath && conceptPath !== coverPath ? path.basename(conceptPath) : null,
    diffsCount: Array.isArray(proj.diffs) ? proj.diffs.length : 0,
    firmwareFiles: firmwareFiles.map((f) => f.rel),
    localUpdatedMs,
    localUpdatedAt: localUpdatedMs ? new Date(localUpdatedMs).toISOString() : null,
  };
}

function isLoopbackHost(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

function resolveAllowedStudioUrl(raw, creds) {
  const fallback = creds?.studioUrl || DEFAULT_STUDIO_URL;
  const normalized = normalizeStudioUrl(raw || fallback);
  const u = new URL(normalized);
  const allowedOrigins = new Set([normalizeStudioUrl(DEFAULT_STUDIO_URL)]);
  if (creds?.studioUrl) {
    try {
      allowedOrigins.add(normalizeStudioUrl(creds.studioUrl));
    } catch {}
  }
  if (allowedOrigins.has(u.origin) || isLoopbackHost(u.hostname)) {
    return u.origin;
  }
  throw new Error(`Studio origin ${u.origin} is not allowlisted. Connect it in Companion first or use bluedraft.studio.`);
}

const VALID_STUDIO_SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;

function resolveSafeRelativeAssetUrl(studioUrl, relOrPath) {
  if (typeof relOrPath !== "string" || !relOrPath.trim()) return null;
  const trimmed = relOrPath.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  const u = new URL(trimmed, studioUrl);
  if (u.origin !== new URL(studioUrl).origin) return null;
  return u.toString();
}

async function downloadBoundedBytes(url, maxBytes, headers = {}) {
  const res = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    headers,
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${new URL(url).pathname}`);
  const cl = Number(res.headers.get("content-length") || 0);
  if (cl > maxBytes) throw new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MB limit`);
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MB limit`);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`File exceeds ${Math.round(maxBytes / 1048576)} MB limit`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function listLocalSceneIds(scenesDir) {
  if (!scenesDir || !fs.existsSync(scenesDir)) return [];
  try {
    return fs
      .readdirSync(scenesDir, { withFileTypes: true })
      .filter((f) => f.isFile() && /^[a-z][a-z0-9_-]{0,62}\.bdproject$/.test(f.name))
      .map((f) => f.name.slice(0, -10))
      .sort();
  } catch {
    return [];
  }
}

function suggestAvailableFolder(liveDir, slug) {
  const base = sanitizeSlug(slug);
  if (!liveDir || !fs.existsSync(path.join(liveDir, base))) return base;
  for (let n = 2; n < 99; n++) {
    const cand = `${base}-${n}`;
    if (!fs.existsSync(path.join(liveDir, cand))) return cand;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function buildImportAiPrompt(studioUrl, proj) {
  const canonical = `${studioUrl}/@${proj.handle}/${proj.slug}`;
  return [
    `Use "${proj.name}" (@${proj.handle}/${proj.slug}, ${canonical}) in my BlueDraft project.`,
    `Inspect it with studio_inspect (slug: "${proj.slug}") and import it with studio_import, then place it cleanly with zero overlaps and verify the result.`,
  ].join("\n");
}

// Build Studio's multipart request for either an explicit publish or a model-only automatic release.
export async function uploadStudioBundle({ proj, body, creds, getOptimizedFile, modelOnly = false, beforeSend }) {
  const name = String(body.name || proj.displayName || proj.name || proj.id).trim();
  const slug = sanitizeSlug(body.slug || proj.id || name);
  const tagline = String(body.tagline || proj.notes || `Published from BlueDraft Companion`).trim();
  const domain = ["architecture", "furniture", "products", "vehicles", "nature", "props"].includes(
    String(body.domain || "").toLowerCase()
  )
    ? String(body.domain).toLowerCase()
    : "products";
  const category = String(body.category || "Products").trim();
  const useCases = Array.isArray(body.useCases) && body.useCases.length ? body.useCases : ["3d-print", "game", "video"];
  const visibility = body.visibility;
  if (!["public","unlisted","private"].includes(visibility)) {
    throw Object.assign(new Error("Choose an explicit Studio audience."), {status:400});
  }
  const allowDownload = body.allowDownload !== false;
  const allowFork = allowDownload && body.allowFork !== false;

  const fd = new FormData();
  fd.set("name", name);
  fd.set("slug", slug);
  fd.set("tagline", tagline);
  fd.set("domain", domain);
  fd.set("category", category);
  fd.set("useCases", JSON.stringify(useCases));
  fd.set("visibility", visibility);
  fd.set("allowDownload", String(allowDownload));
  if (typeof body.versionSummary === "string" && body.versionSummary.trim()) {
    fd.set("versionSummary", body.versionSummary.trim().slice(0, 140));
  }
  const withSources = !modelOnly && body.includeSource === true && allowDownload && Boolean(proj.tomlFile);
  fd.set("allowFork",String(allowFork));
  if(withSources) {
    const pkg=await projectRunner.pack(path.join(proj.dir,proj.tomlFile));
    fd.append("package",new Blob([JSON.stringify(pkg)],{type:"application/json"}),"source.bdproject");
  }
  if (Array.isArray(body.tags) && body.tags.length) {
    fd.set("tags", JSON.stringify(body.tags));
  } else if (!modelOnly && proj.tags?.length) {
    fd.set("tags", JSON.stringify(proj.tags));
  }

  // Attach optimized GLB (auto Meshopt + WebP via Companion's web-optimizer.py!)
  let glbPath = null;
  if (proj.glbs?.length) {
    const g0 = proj.glbs[0];
    const rawGlb = resolveProjectRelFile(proj, g0.file || g0.url || g0.name);
    if (rawGlb) {
      glbPath = getOptimizedFile ? await getOptimizedFile("glb", rawGlb, 2048, 92).catch(() => rawGlb) : rawGlb;
      fd.append("model", fileBlob(glbPath), `${slug}.glb`);
    }
  }

  // Automatic releases never attach references, source, notes, firmware or reports.
  if (!modelOnly) {
    // Attach blueprint.json
    const bpPath = path.join(proj.dir, "blueprint.json");
    if (fs.existsSync(bpPath)) {
      fd.append("blueprint", fileBlob(bpPath), "blueprint.json");
    }

    // Source files are opt-in.
    if (withSources) {
      const tomlPath = path.join(proj.dir, proj.tomlFile);
      if (fs.existsSync(tomlPath)) {
        fd.append("toml", fileBlob(tomlPath), proj.tomlFile);
        fd.set("inlineToml", fs.readFileSync(tomlPath, "utf8"));
      }
    }

    // Attach 2D blueprint SVG
    const svgCandidates = [
      path.join(proj.dir, "blueprint_2d.svg"),
      path.join(proj.dir, `${proj.id}_blueprint.svg`),
    ];
    for (const sp of svgCandidates) {
      if (fs.existsSync(sp)) {
        fd.append("svg", fileBlob(sp), "blueprint_2d.svg");
        break;
      }
    }

    // Attach cover image (normalize filename extension to match actual binary magic bytes)
    const coverPath = pickLocalCoverFile(proj);
    if (coverPath) {
      const { blob, filename } = imageBlobAndName(coverPath, path.basename(coverPath));
      fd.append("cover", blob, filename);
    }

    // Attach concept reference image if distinct from cover (enables concept comparison on Studio)
    const conceptPath = pickLocalConceptFile(proj);
    if (conceptPath && conceptPath !== coverPath) {
      const { blob, filename } = imageBlobAndName(conceptPath, path.basename(conceptPath));
      fd.append("concept", blob, filename);
    }

    // Attach geo_report / tex_report
    for (const [kind, fname] of [["geo", "geo_report.json"], ["tex", "tex_report.json"]]) {
      const verified=path.join(proj.dir,"verify_"+kind+".json");
      const p = fs.existsSync(verified)?verified:path.join(proj.dir, fname);
      if (fs.existsSync(p)) fd.append(kind, fileBlob(p), fname);
    }

    // Attach edge diffs if present
    const diffsMeta = [];
    for (const d of proj.diffs || []) {
      const fullOverlay = resolveProjectRelFile(proj, d.overlayUrl);
      if (fullOverlay) {
        const { blob, filename } = imageBlobAndName(fullOverlay, path.basename(fullOverlay));
        fd.append(`diff_${d.id}`, blob, filename);
        diffsMeta.push({
          id: d.id,
          label: d.label || d.id,
          iou: d.report?.iou ?? null,
          chamferPx: d.report?.chamfer_px ?? null,
          passed: d.report?.passed ?? null,
          report: d.report || null,
        });
      }
    }
    if (diffsMeta.length) fd.set("diffsMeta", JSON.stringify(diffsMeta));

    // Attach declared display firmware modules (executed only inside Studio's opaque-origin sandbox)
    const localFirmware = collectLocalFirmwareFiles(proj);
    const firmwareMeta = [];
    for (let i = 0; i < localFirmware.length; i++) {
      const fw = localFirmware[i];
      const field = `fw_${i}`;
      fd.append(field, new Blob([fw.buf], { type: "text/plain; charset=utf-8" }), path.basename(fw.rel));
      firmwareMeta.push({ field, path: fw.rel });
    }
    if (firmwareMeta.length) fd.set("firmwareMeta", JSON.stringify(firmwareMeta));

    const bp = proj.blueprint || null;
    const displays = bp?.sim?.displays || [];
    const hasFirmware = displays.some((x) => Boolean(x.firmware)) || firmwareMeta.length > 0;
    const frontDiff = diffsMeta.find((x) => /front/i.test(x.id)) || diffsMeta[0];
    const stats = {
      ...(proj.look ? {look:proj.look} : {}),
      parts: bp?.parts?.length ?? 0,
      joints: bp?.joints?.length ?? 0,
      displays: displays.length,
      hasSim: displays.length > 0,
      hasFirmware,
      sequencesCount: bp?.sequences?.length ?? 0,
      envelopeMm: computeEnvelopeMm(bp),
      massG: Math.round(Number(bp?.total_mass_g || 0)),
      tris: proj.geoReport?.stats?.total_tris ?? proj.geoReport?.total_triangles ?? null,
      frontIou: frontDiff?.iou ?? null,
      gltfErrors: null,
      geoPassed: proj.geoReport?.passed ?? null,
      texPassed: proj.texReport?.passed ?? null,
    };
    fd.set("stats", JSON.stringify(stats));
  }

  if (!fd.has("model")) throw new Error("No completed model to publish.");
  beforeSend?.(fd);
  const upRes = await fetch(`${creds.studioUrl}/api/cli/publish/bundle`, {
    method: "POST", redirect: "error",
    headers: { Authorization: `Bearer ${creds.token}` },
    body: fd,
    signal: AbortSignal.timeout(90_000),
  });
  const upData = await upRes.json().catch(() => ({}));
  if (!upRes.ok) {
    throw Object.assign(new Error(upData.message || `Publish failed (${upRes.status})`), {status:upRes.status});
  }

  return {
    ok: true,
    project: upData.project,
    versionNum: upData.project?.versions?.[0]?.version_num ?? null,
    shortUrl: `${creds.studioUrl}${upData.shortUrl}`,
    vanityUrl: `${creds.studioUrl}${upData.vanityUrl}`,
    embedUrl: `${creds.studioUrl}${upData.embedUrl}`,
  };
}

/** Returns true if a Companion Studio route handled the request. */
export async function handleStudioBridgeRequest({
  req,
  res,
  pathname,
  urlObj,
  projects,
  liveDir,
  scenesDir,
  reloadProjects,
  readBody,
  sendJson,
  broadcast,
  getOptimizedFile,
  sharing,
  credentials = readStudioCredentials,
}) {
  if (!pathname.startsWith("/api/studio/")) return false;

  // 1. GET /api/studio/status
  if (pathname === "/api/studio/status" && req.method === "GET") {
    const creds = credentials();
    if (!creds) {
      sendJson(req, res, 200, {
        connected: false,
        defaultStudioUrl: DEFAULT_STUDIO_URL,
      });
      return true;
    }
    let currentCreds = creds;
    if (urlObj.searchParams.get("verify") === "1") {
      try {
        const user = await verifyTokenRemote(creds.studioUrl, creds.token);
        const nextHandle = user?.handle || creds.handle;
        const nextName = user?.displayName || nextHandle;
        const nextAvatar = user?.avatarUrl || null;
        if (nextHandle !== creds.handle || nextName !== creds.displayName || nextAvatar !== creds.avatarUrl) {
          currentCreds = writeStudioCredentials({
            ...creds,
            handle: nextHandle,
            displayName: nextName,
            avatarUrl: nextAvatar,
          });
        }
      } catch (err) {
        sendJson(req, res, 200, {
          connected: false,
          expired: true,
          error: String(err?.message || err),
          studioUrl: creds.studioUrl,
          defaultStudioUrl: DEFAULT_STUDIO_URL,
        });
        return true;
      }
    }
    sendJson(req, res, 200, {
      connected: true,
      studioUrl: currentCreds.studioUrl,
      handle: currentCreds.handle,
      displayName: currentCreds.displayName,
      avatarUrl: currentCreds.avatarUrl || null,
      tokenPrefix: currentCreds.token.slice(0, 15),
      connectedAt: currentCreds.connectedAt,
      defaultStudioUrl: DEFAULT_STUDIO_URL,
    });
    return true;
  }

  // 2. POST /api/studio/connect-start -> returns 1-click browser authorization URL with local loopback callback
  if (pathname === "/api/studio/connect-start" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const studioUrl = normalizeStudioUrl(body.studioUrl || DEFAULT_STUDIO_URL);
      const state = crypto.randomBytes(16).toString("hex");
      const now = Date.now();
      for (const [k, v] of pendingStates.entries()) {
        if (now - v.createdAt > 15 * 60 * 1000) pendingStates.delete(k);
      }
      const verifier=crypto.randomBytes(32).toString("base64url");
      const challenge=crypto.createHash("sha256").update(verifier).digest("base64url");

      const localHost = normalizeLoopbackHost(req.headers.host || "127.0.0.1:4310");
      const callbackUrl = `http://${localHost}/api/studio/callback`;
      pendingStates.set(state, {studioUrl,verifier,callbackUrl,createdAt:now});
      const device = `${os.hostname().replace(/\.local$/i, "")} · Companion`;
      const authUrl =
        `${studioUrl}/connect?callback=${encodeURIComponent(callbackUrl)}` +
        `&challenge=${challenge}&state=${encodeURIComponent(state)}` +
        `&device=${encodeURIComponent(device)}`;
      sendJson(req, res, 200, { authUrl, state, studioUrl });
    } catch (err) {
      sendJson(req, res, 400, { error: String(err?.message || err) });
    }
    return true;
  }

  // Only the one-use code crosses the browser. The token goes to Companion directly.
  if (pathname === "/api/studio/callback" && req.method === "GET") {
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("Cache-Control","no-store");
    const state=urlObj.searchParams.get("state"), code=urlObj.searchParams.get("code");
    const pending=pendingStates.get(state);
    pendingStates.delete(state);
    if(!pending || Date.now()-pending.createdAt>15*60000 || !/^[A-Za-z0-9_-]{43}$/.test(code)){
      res.writeHead(400);res.end("Expired authorization. Reconnect in Companion.");return true;
    }
    const {studioUrl,verifier,callbackUrl}=pending;
    let handle, displayName;
    try {
      const response=await fetch(studioUrl+"/api/auth/exchange",{method:"POST",redirect:"error",
        headers:{"content-type":"application/json"},body:JSON.stringify({code,verifier,callback:callbackUrl})});
      if(!response.ok) throw Error("Invalid code");
      const {token}=await response.json();
      const user=await verifyTokenRemote(studioUrl,token);
      handle = String(user.handle);
      displayName = String(user.displayName || handle);
      writeStudioCredentials({ studioUrl, token, handle, displayName, avatarUrl: user.avatarUrl || null });
    } catch {
      res.writeHead(401);res.end("Connection failed. Authorize again in Companion.");return true;
    }
    broadcast({ type: "studio_connected", handle, displayName, studioUrl });

    const safeHandle = handle.replace(/[<>&"]/g, "");
    const safeStudio = studioUrl.replace(/[<>&"]/g, "");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html><head><meta charset="utf-8"><title>Connected — BlueDraft Companion</title>
<style>
  body { background:#070b12; color:#f8fafc; font-family:-apple-system,Inter,sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; }
  .card { background:#0c1322; border:1px solid rgba(56,189,248,.4); border-radius:18px; padding:32px; max-width:440px; text-align:center; box-shadow:0 24px 64px rgba(0,0,0,.6); }
  .badge { display:inline-block; background:rgba(52,211,153,.16); color:#34d399; border:1px solid rgba(52,211,153,.4); padding:5px 12px; border-radius:999px; font-size:12px; font-weight:700; margin-bottom:14px; }
  h1 { margin:0 0 8px; font-size:22px; }
  p { color:#94a3b8; font-size:14px; line-height:1.55; margin:0 0 20px; }
  a { display:inline-block; background:linear-gradient(135deg,#38bdf8,#2563eb); color:#030712; text-decoration:none; font-weight:700; padding:11px 20px; border-radius:10px; font-size:14px; }
</style></head>
<body><div class="card">
  <div class="badge">✓ COMPANION CONNECTED</div>
  <h1>Connected as @${safeHandle}</h1>
  <p>Your local BlueDraft Companion is now linked to <strong>${safeStudio}</strong>. You can close this tab or jump straight back into Companion to publish any build.</p>
  <a href="/">Return to BlueDraft Companion →</a>
</div>
<script>setTimeout(() => { try { window.close(); } catch {} }, 1800);</script>
</body></html>`);
    return true;
  }

  // 4. POST /api/studio/connect-manual -> fallback manual token paste
  if (pathname === "/api/studio/connect-manual" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const studioUrl = normalizeStudioUrl(body.studioUrl || DEFAULT_STUDIO_URL);
      const token = String(body.token || "").trim();
      if (!token) throw new Error("Token is required.");
      const user = await verifyTokenRemote(studioUrl, token);
      const saved = writeStudioCredentials({
        studioUrl,
        token,
        handle: user.handle,
        displayName: user.displayName || user.handle,
        avatarUrl: user.avatarUrl || null,
      });
      broadcast({ type: "studio_connected", handle: saved.handle, displayName: saved.displayName, studioUrl });
      sendJson(req, res, 200, {
        connected: true,
        studioUrl: saved.studioUrl,
        handle: saved.handle,
        displayName: saved.displayName,
        avatarUrl: saved.avatarUrl || null,
        tokenPrefix: saved.token.slice(0, 15),
      });
    } catch (err) {
      sendJson(req, res, 400, { error: String(err?.message || err) });
    }
    return true;
  }

  // 5. POST /api/studio/disconnect
  if (pathname === "/api/studio/disconnect" && req.method === "POST") {
    clearStudioCredentials();
    broadcast({ type: "studio_disconnected" });
    sendJson(req, res, 200, { connected: false });
    return true;
  }

  if (pathname === "/api/studio/draft" && req.method === "POST") {
    try {
      const creds=credentials();
      const body=JSON.parse(await readBody(req));
      if(!creds || creds.studioUrl!==body.studioUrl || creds.handle!==body.handle) throw Error("Check the Studio connection and retry");
      const pkg=projectRunner.validate(body.package);
      const response=await fetch(creds.studioUrl+"/api/cli/publish/draft",{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(45000),
        headers:{"Content-Type":"application/json", Authorization:"Bearer "+creds.token},
        body:JSON.stringify({name:body.name,package:pkg})
      });
      const result=await response.json();
      if(!response.ok || result.revision!==pkg.revision || !/^project-[a-f0-9-]+$/.test(result.slug))
        throw Error(result.message || "Studio did not confirm this revision");
      sendJson(req,res,200,{url:creds.studioUrl+"/app/p/"+result.slug+"?build=1"});
    }catch(e){ sendJson(req,res,400,{error:String(e.message).slice(0,500)}); }
    return true;
  }

  // 5b. GET /api/studio/remote-status?slug=...&projectId=... -> live version & sync check against Studio
  if (pathname === "/api/studio/remote-status" && req.method === "GET") {
    const pid = urlObj.searchParams.get("projectId") || "";
    const proj = pid ? projects.find((p) => p.id === pid) : null;
    if (pid && sharing && !sharing.allowed(pid)) {
      sendJson(req,res,200,{localOnly:true,remote:null,localAhead:false});
      return true;
    }
    const rawSlug = urlObj.searchParams.get("slug") || proj?.id || "";
    const slug = sanitizeSlug(rawSlug);
    const local = summarizeLocalBundle(proj);
    const creds = credentials();
    if (!creds) {
      sendJson(req, res, 200, { connected: false, slug, local, remote: null, localAhead: false });
      return true;
    }
    try {
      let remote = null;
      const r = await fetch(`${creds.studioUrl}/api/cli/status/${encodeURIComponent(slug)}`, {
        headers: { Authorization: `Bearer ${creds.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) {
        remote = await r.json();
      } else if (r.status === 401) {
        sendJson(req, res, 200, {
          connected: false,
          expired: true,
          slug,
          studioUrl: creds.studioUrl,
          local,
          remote: null,
          localAhead: false,
        });
        return true;
      } else if (r.status === 404) {
        // Fallback for older Studio instances without /api/cli/status/:slug
        const pub = await fetch(`${creds.studioUrl}/api/projects/${encodeURIComponent(slug)}`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (pub.ok) {
          const p = await pub.json();
          const latest = Array.isArray(p.versions) && p.versions.length ? p.versions[0] : null;
          remote = {
            exists: true,
            isOwner: p.handle?.toLowerCase() === creds.handle?.toLowerCase(),
            slug: p.slug,
            ownerHandle: p.handle,
            name: p.name,
            visibility: p.visibility,
            glbSizeKb: p.glbSizeKb ?? null,
            versionNum: latest ? Number(latest.version_num) : 1,
            versionSummary: latest?.summary || null,
            updatedAt: p.updatedAt,
            shortUrl: `/p/${p.slug}`,
            vanityUrl: `/@${p.handle}/${p.slug}`,
          };
        } else {
          remote = { exists: false, isOwner: false, slug };
        }
      } else {
        throw new Error(`Studio status check failed (${r.status})`);
      }

      const remoteMs = remote?.updatedAt ? Date.parse(remote.updatedAt) : 0;
      const localMs = local?.localUpdatedMs || 0;
      const localAhead = Boolean(remote?.exists && remote?.isOwner && localMs && remoteMs && localMs > remoteMs + 5000);
      sendJson(req, res, 200, {
        connected: true,
        studioUrl: creds.studioUrl,
        handle: creds.handle,
        slug,
        local,
        remote,
        localAhead,
      });
    } catch (err) {
      sendJson(req, res, 200, {
        connected: true,
        studioUrl: creds.studioUrl,
        handle: creds.handle,
        slug,
        local,
        remote: null,
        localAhead: false,
        error: String(err?.message || err),
      });
    }
    return true;
  }

  // 6. POST /api/studio/publish/:id -> optimize GLB + upload full bundle to bluedraft.studio!
  const pubMatch = pathname.match(/^\/api\/studio\/publish\/([^/]+)$/);
  if (pubMatch && req.method === "POST") {
    if (sharing && !sharing.allowed(decodeURIComponent(pubMatch[1]))) {
      sendJson(req,res,403,{error:"Local only. Change Studio sharing before publishing."});
      return true;
    }
    const creds = credentials();
    if (!creds) {
      sendJson(req, res, 401, { error: "Not connected to BlueDraft Studio. Connect your account first." });
      return true;
    }
    const pid = decodeURIComponent(pubMatch[1]);
    const proj = projects.find((p) => p.id === pid);
    if (!proj) {
      sendJson(req, res, 404, { error: `Project "${pid}" not found locally.` });
      return true;
    }

    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const payload = {proj,body,creds,getOptimizedFile};
      const result = sharing ? await sharing.manual(payload) : await uploadStudioBundle(payload);
      sendJson(req,res,200,result);
    } catch (err) {
      sendJson(req, res, err.status || 500, { error: String(err?.message || err) });
    }
    return true;
  }

  // 7. GET /api/studio/inspect?slug=<slug>&studio=<origin> — read-only preview for "Open in Companion" deep links
  if (pathname === "/api/studio/inspect" && req.method === "GET") {
    try {
      const rawSlug = String(urlObj.searchParams.get("slug") || "").trim().toLowerCase();
      if (!VALID_STUDIO_SLUG.test(rawSlug)) {
        sendJson(req, res, 400, { error: "Invalid Studio project slug" });
        return true;
      }
      const creds = credentials();
      const studioUrl = resolveAllowedStudioUrl(urlObj.searchParams.get("studio"), creds);
      const headers = {};
      if (creds && creds.studioUrl === studioUrl && creds.token) {
        headers.Authorization = `Bearer ${creds.token}`;
      }
      const r = await fetch(`${studioUrl}/api/projects/${encodeURIComponent(rawSlug)}`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (r.status === 404) {
        sendJson(req, res, 404, { error: `Project "${rawSlug}" not found on ${studioUrl}` });
        return true;
      }
      if (!r.ok) {
        sendJson(req, res, r.status, { error: `Studio returned HTTP ${r.status}` });
        return true;
      }
      const proj = await r.json();
      const kind = proj.stats?.kind === "scene" ? "scene" : "model";
      const isOwner = Boolean(proj.isOwner);
      const reusable = Boolean(
        proj.glbUrl &&
          ((proj.visibility === "public" && proj.published && proj.allowDownload && proj.allowFork) || isOwner)
      );
      const coverUrl = resolveSafeRelativeAssetUrl(studioUrl, proj.coverUrl || proj.ogImageUrl);
      const localExists = Boolean(liveDir && fs.existsSync(path.join(liveDir, sanitizeSlug(proj.slug))));
      sendJson(req, res, 200, {
        studioUrl,
        canonicalUrl: `${studioUrl}/@${proj.handle}/${proj.slug}`,
        slug: proj.slug,
        handle: proj.handle,
        authorName: proj.authorName || proj.handle,
        name: proj.name || proj.slug,
        tagline: proj.tagline || "",
        category: proj.category || "",
        domain: proj.domain || "",
        kind,
        visibility: proj.visibility || "public",
        published: Boolean(proj.published),
        allowDownload: Boolean(proj.allowDownload),
        allowFork: Boolean(proj.allowFork),
        isOwner,
        reusable,
        hasGlb: Boolean(proj.glbUrl),
        hasToml: Boolean(proj.tomlUrl || proj.inlineToml),
        hasBlueprint: Boolean(proj.blueprintUrl),
        glbSizeKb: proj.glbSizeKb ?? null,
        coverUrl,
        stats: proj.stats || {},
        localExists,
        suggestedFolder: suggestAvailableFolder(liveDir, proj.slug),
        localScenes: listLocalSceneIds(scenesDir),
        aiPrompt: buildImportAiPrompt(studioUrl, proj),
      });
    } catch (err) {
      sendJson(req, res, 400, { error: String(err?.message || err) });
    }
    return true;
  }

  // 8. POST /api/studio/import — explicit user-confirmed import from Studio into local workspace or .bdproject scene
  if (pathname === "/api/studio/import" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const rawSlug = String(body.slug || "").trim().toLowerCase();
      if (!VALID_STUDIO_SLUG.test(rawSlug)) {
        sendJson(req, res, 400, { error: "Invalid Studio project slug" });
        return true;
      }
      const mode = body.mode === "scene" ? "scene" : "workspace";
      const creds = credentials();
      const studioUrl = resolveAllowedStudioUrl(body.studioUrl, creds);
      const headers = {};
      if (creds && creds.studioUrl === studioUrl && creds.token) {
        headers.Authorization = `Bearer ${creds.token}`;
      }

      const metaRes = await fetch(`${studioUrl}/api/projects/${encodeURIComponent(rawSlug)}`, {
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!metaRes.ok) {
        sendJson(req, res, metaRes.status, { error: `Could not load "${rawSlug}" from Studio (${metaRes.status})` });
        return true;
      }
      const proj = await metaRes.json();
      const isOwner = Boolean(proj.isOwner);
      const canImport = Boolean(
        proj.glbUrl &&
          ((proj.visibility === "public" && proj.published && proj.allowDownload && proj.allowFork) || isOwner)
      );
      if (!canImport) {
        sendJson(req, res, 403, { error: "This Studio project does not allow importing or remixing." });
        return true;
      }

      if (mode === "scene") {
        if (!scenesDir) {
          sendJson(req, res, 500, { error: "Local scenes directory is not configured." });
          return true;
        }
        const rawSceneId = String(body.sceneId || `${rawSlug}-scene`).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
        const sceneId = /^[a-z]/.test(rawSceneId) ? rawSceneId.slice(0, 62) : `scene-${rawSceneId || rawSlug}`.slice(0, 62);
        const call = createRegistry({ studio: studioUrl, dir: scenesDir });
        const inspected = await call("studio_inspect", { slug: rawSlug });
        const alias = rawSlug.replace(/-/g, "_");
        const imported = await call("studio_import", {
          project: sceneId,
          slug: rawSlug,
          alias,
          sha256: inspected.sha256,
          revision: inspected.revision,
        });
        const instanceId = `${alias}_1`;
        try {
          await call("project_place", {
            project: sceneId,
            expectedRevision: imported.revision,
            items: [{ id: instanceId, asset: alias, support: "ground", positionMm: [0, 0], rotationDeg: 0 }],
          });
        } catch {
          // If already placed or occupied in an existing scene, keep the pinned asset ready for placement
        }
        if (broadcast) broadcast("catalog_updated", { reason: "studio_import_scene", sceneId });
        sendJson(req, res, 200, {
          ok: true,
          mode: "scene",
          sceneId,
          alias,
          sha256: inspected.sha256,
        });
        return true;
      }

      // mode === "workspace": import editable local project copy into live/<folder>
      if (!liveDir) {
        sendJson(req, res, 500, { error: "Local live directory is not configured." });
        return true;
      }
      const requestedFolder = body.folderName ? sanitizeSlug(body.folderName) : suggestAvailableFolder(liveDir, proj.slug);
      const resolvedLive = path.resolve(liveDir);
      let targetDir = path.resolve(resolvedLive, requestedFolder);
      if (!targetDir.startsWith(resolvedLive + path.sep)) {
        sendJson(req, res, 400, { error: "Invalid destination folder name." });
        return true;
      }
      if (fs.existsSync(targetDir)) {
        targetDir = path.resolve(resolvedLive, suggestAvailableFolder(resolvedLive, requestedFolder));
      }

      const glbFullUrl = resolveSafeRelativeAssetUrl(studioUrl, proj.glbUrl);
      if (!glbFullUrl) {
        sendJson(req, res, 400, { error: "Studio project has no safe downloadable GLB." });
        return true;
      }

      const glbBytes = await downloadBoundedBytes(glbFullUrl, 48 * 1024 * 1024, headers);
      const glbSha256 = crypto.createHash("sha256").update(glbBytes).digest("hex");

      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, "baked.glb"), glbBytes);

      const bpUrl = resolveSafeRelativeAssetUrl(studioUrl, proj.blueprintUrl);
      if (bpUrl) {
        try {
          const bpBytes = await downloadBoundedBytes(bpUrl, 8 * 1024 * 1024, headers);
          fs.writeFileSync(path.join(targetDir, "blueprint.json"), bpBytes);
        } catch {}
      }

      const tomlName = `${path.basename(targetDir).replace(/-/g, "_")}.bp.toml`;
      if (typeof proj.inlineToml === "string" && proj.inlineToml.trim()) {
        fs.writeFileSync(path.join(targetDir, tomlName), proj.inlineToml, "utf8");
      } else {
        const tomlUrl = resolveSafeRelativeAssetUrl(studioUrl, proj.tomlUrl);
        if (tomlUrl) {
          try {
            const tomlBytes = await downloadBoundedBytes(tomlUrl, 4 * 1024 * 1024, headers);
            fs.writeFileSync(path.join(targetDir, tomlName), tomlBytes);
          } catch {}
        }
      }

      const svgUrl = resolveSafeRelativeAssetUrl(studioUrl, proj.svgUrl);
      if (svgUrl) {
        try {
          const svgBytes = await downloadBoundedBytes(svgUrl, 8 * 1024 * 1024, headers);
          fs.writeFileSync(path.join(targetDir, "blueprint_2d.svg"), svgBytes);
        } catch {}
      }

      const coverUrl = resolveSafeRelativeAssetUrl(studioUrl, proj.coverUrl);
      if (coverUrl) {
        try {
          const coverBytes = await downloadBoundedBytes(coverUrl, 12 * 1024 * 1024, headers);
          const ext = detectImageExt(coverBytes, ".png") || ".png";
          fs.writeFileSync(path.join(targetDir, `hero_front${ext}`), coverBytes);
        } catch {}
      }

      if (Array.isArray(proj.firmwareFiles) && proj.firmwareFiles.length > 0) {
        for (const entry of proj.firmwareFiles.slice(0, MAX_FIRMWARE_FILES)) {
          const rel = normalizeFirmwareRelPath(entry?.path);
          const fwUrl = resolveSafeRelativeAssetUrl(studioUrl, entry?.url);
          if (!rel || !fwUrl) continue;
          const dest = path.resolve(targetDir, rel);
          if (!dest.startsWith(targetDir + path.sep)) continue;
          try {
            const fwBytes = await downloadBoundedBytes(fwUrl, MAX_FIRMWARE_BYTES, headers);
            if (fwBytes.includes(0)) continue;
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.writeFileSync(dest, fwBytes);
          } catch {}
        }
      }

      const meta = {
        studioUrl,
        canonicalUrl: `${studioUrl}/@${proj.handle}/${proj.slug}`,
        slug: proj.slug,
        handle: proj.handle,
        name: proj.name,
        importedAt: new Date().toISOString(),
        glbSha256,
      };
      fs.writeFileSync(path.join(targetDir, "source_origin.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");

      const refreshed = reloadProjects ? reloadProjects() : [];
      const folderSlug = path.basename(targetDir);
      const matched = refreshed.find((p) => path.resolve(p.dir) === targetDir || p.name === folderSlug);
      if (broadcast) broadcast("catalog_updated", { reason: "studio_import_workspace", projectId: matched?.id || folderSlug });

      sendJson(req, res, 200, {
        ok: true,
        mode: "workspace",
        folder: folderSlug,
        projectId: matched?.id || folderSlug,
        dir: targetDir,
        glbSha256,
      });
    } catch (err) {
      sendJson(req, res, 500, { error: String(err?.message || err) });
    }
    return true;
  }

  return false;
}
