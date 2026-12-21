// Lightweight, zero-dependency, offline-first Gemini Decision 2 client.
// Targets official v1beta `POST /v1beta/decisions` (`CreateDecisionRequest`),
// returning calibrated probabilities for `noul`, `choice`, and `score` questions
// in one shared-prefill pass (0 output tokens).
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function readDecisionEnvKey() {
  const envFile = process.env.BLUEDRAFT_DECISION_ENV_FILE ?? path.join(os.homedir(), ".bluedraft", "decision.env");
  if (!envFile) return "";
  try {
    const raw = fsSync.readFileSync(envFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?(?:BLUEDRAFT_DECISION_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY)\s*=\s*(.+?)\s*$/);
      if (m) return m[1].trim().replace(/^['"]|['"]$/g, "");
    }
  } catch {
    // Missing or unreadable env file keeps offline-first default
  }
  return "";
}

export const DEFAULT_DECISION_MODEL = "gemini-decision-2";
export const DEFAULT_DECISION_BASE_URL = "https://generativelanguage.googleapis.com";
export const DEFAULT_PASS_THRESHOLD = 0.85;
export const DEFAULT_FAIL_THRESHOLD = 0.15;

const MIME_BY_EXT = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

export function resolveDecisionConfig(opts = {}) {
  const apiKey =
    opts.apiKey ??
    process.env.BLUEDRAFT_DECISION_API_KEY ??
    process.env.GEMINI_API_KEY ??
    process.env.GOOGLE_API_KEY ??
    readDecisionEnvKey();
  const model =
    opts.model ??
    process.env.BLUEDRAFT_DECISION_MODEL ??
    DEFAULT_DECISION_MODEL;
  const baseUrl = (
    opts.baseUrl ??
    process.env.BLUEDRAFT_DECISION_BASE_URL ??
    DEFAULT_DECISION_BASE_URL
  ).replace(/\/+$/, "");
  const disabled =
    opts.disabled === true ||
    process.env.BLUEDRAFT_DISABLE_DECISION === "1" ||
    process.env.BLUEDRAFT_OFFLINE === "1";
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 15000;
  return {
    enabled: !disabled && Boolean(String(apiKey).trim()),
    apiKey: String(apiKey).trim(),
    model,
    baseUrl,
    timeoutMs,
  };
}

export function isDecisionEnabled(opts = {}) {
  return resolveDecisionConfig(opts).enabled;
}

/**
 * Load a local media file ONCE into an immutable Buffer, compute its exact original `sourceSha256`,
 * optionally downscale large images strictly from that SAME immutable buffer (never reopening `filePath`!),
 * and return `{ items, sourceSha256, payloadSha256, resized, mimeType, bytes }`.
 */
export async function loadDecisionMedia(filePath, { maxBytes = 18 * 1024 * 1024, maxEdge = 896, label } = {}) {
  const abs = path.resolve(filePath);
  const ext = path.extname(abs).toLowerCase();
  let mimeType = MIME_BY_EXT[ext];
  if (!mimeType) throw Error(`Unsupported media type for Decision API: ${ext || abs}`);

  const sourceBuf = await fs.readFile(abs);
  const sourceSha256 = createHash("sha256").update(sourceBuf).digest("hex");
  let payloadBuf = sourceBuf;
  let resized = false;

  // Downscale oversized studio PNGs (>350 KB) to compact JPEG strictly from our immutable `sourceBuf`
  // via private temp files so `sips` NEVER reopens `abs` from disk (eliminating hash-vs-attach TOCTOU!).
  if (mimeType.startsWith("image/") && sourceBuf.length > 350 * 1024 && process.platform === "darwin" && maxEdge > 0) {
    const tag = `${process.pid}-${randomBytes(6).toString("hex")}`;
    const tmpIn = path.join(os.tmpdir(), `bd-dec-in-${tag}${ext}`);
    const tmpOut = path.join(os.tmpdir(), `bd-dec-out-${tag}.jpg`);
    try {
      await fs.writeFile(tmpIn, sourceBuf, { mode: 0o600 });
      await execFileAsync(
        "sips",
        ["-s", "format", "jpeg", "-s", "formatOptions", "82", "-Z", String(maxEdge), tmpIn, "--out", tmpOut],
        { timeout: 6000 },
      );
      const shrunk = await fs.readFile(tmpOut);
      if (shrunk.length > 0 && shrunk.length < sourceBuf.length) {
        payloadBuf = shrunk;
        mimeType = "image/jpeg";
        resized = true;
      }
    } catch {
      // Fall back to original immutable `sourceBuf` if sips is unavailable
    } finally {
      await fs.rm(tmpIn, { force: true }).catch(() => {});
      await fs.rm(tmpOut, { force: true }).catch(() => {});
    }
  }
  if (payloadBuf.length > maxBytes) {
    throw Error(`Input ${path.basename(abs)} (${payloadBuf.length} bytes) exceeds inline limit ${maxBytes}`);
  }
  const payloadSha256 = resized ? createHash("sha256").update(payloadBuf).digest("hex") : sourceSha256;
  const type = mimeType.startsWith("image/")
    ? "image"
    : mimeType.startsWith("video/")
      ? "video"
      : "document";
  const items = [];
  if (label) items.push({ type: "text", text: label });
  items.push({
    type,
    data: payloadBuf.toString("base64"),
    mime_type: mimeType,
  });
  return { items, sourceSha256, payloadSha256, resized, mimeType, bytes: payloadBuf.length };
}

export async function fileToDecisionInput(filePath, opts = {}) {
  return (await loadDecisionMedia(filePath, opts)).items;
}

/**
 * Map a calibrated `noul` probability `[0, 1]` to a conservative tri-state answer.
 */
export function toTriState(prob, { hi = DEFAULT_PASS_THRESHOLD, lo = DEFAULT_FAIL_THRESHOLD } = {}) {
  if (!Number.isFinite(prob)) return "unknown";
  if (prob >= hi) return "yes";
  if (prob <= lo) return "no";
  return "unknown";
}

/**
 * Evaluate a batch of structured decision questions (`noul` / `choice` / `score`)
 * against a shared multimodal input prefix.
 */
export async function createDecision({ input, questions, ...opts }) {
  const cfg = resolveDecisionConfig(opts);
  if (!cfg.enabled) {
    return {
      status: "skipped",
      model: cfg.model,
      reason: "GEMINI_API_KEY not set (offline-first default)",
      elapsedMs: 0,
      answers: {},
    };
  }
  if (!questions || typeof questions !== "object" || !Object.keys(questions).length) {
    throw Error("createDecision requires at least one question");
  }
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  const url = `${cfg.baseUrl}/v1beta/decisions`;
  const fetchFn = opts.fetchImpl || globalThis.fetch;

  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": cfg.apiKey,
      },
      body: JSON.stringify({
        model: cfg.model,
        input,
        questions,
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    const elapsedMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return {
        status: "error",
        model: cfg.model,
        httpStatus: res.status,
        reason: `Decision API HTTP ${res.status}: ${text.slice(0, 320)}`,
        elapsedMs,
        answers: {},
      };
    }
    const parsed = JSON.parse(text);
    return {
      status: "ok",
      model: parsed.model || cfg.model,
      elapsedMs,
      answers: parsed.answers || {},
      usage: parsed.usage || null,
    };
  } catch (err) {
    return {
      status: "error",
      model: cfg.model,
      reason: err?.name === "AbortError" ? `Decision API timed out after ${cfg.timeoutMs}ms` : String(err?.message || err),
      elapsedMs: Math.round(performance.now() - started),
      answers: {},
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Evaluate a `noul` checklist with calibrated tri-state bands.
 * Each rubric entry specifies `{ expect: true | false, hi?: 0.85, lo?: 0.15, summary: string }`.
 */
export function evaluateNoulChecklist(answers, rubric, defaults = {}) {
  const hiDef = defaults.hi ?? DEFAULT_PASS_THRESHOLD;
  const loDef = defaults.lo ?? DEFAULT_FAIL_THRESHOLD;
  const blockers = [];
  const uncertain = [];
  const passedIds = [];
  const probabilities = {};

  for (const [id, rule] of Object.entries(rubric)) {
    const ans = answers?.[id];
    const p = typeof ans?.noul === "number" ? ans.noul : null;
    probabilities[id] = p;
    const hi = rule.hi ?? hiDef;
    const lo = rule.lo ?? loDef;
    if (p === null || !Number.isFinite(p)) {
      uncertain.push({ id, p: null, summary: rule.summary, detail: "missing probability" });
      continue;
    }
    if (rule.expect) {
      if (p >= hi) passedIds.push(id);
      else if (p <= lo) blockers.push({ id, p: Number(p.toFixed(3)), summary: rule.summary });
      else uncertain.push({ id, p: Number(p.toFixed(3)), summary: rule.summary });
    } else {
      if (p <= lo) passedIds.push(id);
      else if (p >= hi) blockers.push({ id, p: Number(p.toFixed(3)), summary: rule.summary });
      else uncertain.push({ id, p: Number(p.toFixed(3)), summary: rule.summary });
    }
  }

  const status = blockers.length
    ? "failed"
    : uncertain.length
      ? "escalate"
      : "passed";
  return {
    status,
    passed: status === "passed",
    passedCount: passedIds.length,
    totalCount: Object.keys(rubric).length,
    blockers,
    uncertain,
    probabilities,
  };
}
