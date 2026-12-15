// Remember device failures across helper, CLI and Companion restarts. The
// transient hint contains only a working backend and its expiry. A successful
// preferred call must not renew it forever. No images, signatures or queries.
import {
  constants,
  openSync,
  closeSync,
  readSync,
  writeFileSync,
  fstatSync,
  statSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

const ttl = 10 * 60_000;
const setupTtl = 7 * 86_400_000;
const choices = ["metal_fallback", "cpu_fallback", "mask"];

function version(binary) {
  const s = statSync(binary, { bigint: true });
  const rev = [process.getuid?.(), os.release(), s.dev, s.ino, s.mtimeNs, s.size].join("/");
  return createHash("sha256").update(rev).digest("hex").slice(0, 24);
}
function load(file) {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 255 || stat.uid !== process.getuid?.() || stat.mode & 0o077) return;
      const bytes = Buffer.alloc(256);
      const n = readSync(fd, bytes);
      if (n === stat.size) return JSON.parse(bytes.toString("utf8", 0, n));
    } finally {
      closeSync(fd);
    }
  } catch {
    /* A missing or untrusted hint uses the system default. */
  }
}
function save(file, data) {
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {}
    return false;
  }
}
const hintPath = (dir, id) => path.join(dir, "bd-device-" + id + ".json");
const valid = (value, now, life) => Number.isInteger(value) && value > now && value <= now + life;

// Called only by explicit setup after the synthetic probe. The helper may
// be run by launchd or the CLI with completely different temporary folders.
// Neither a user request nor a restart can extend this fixed expiry.
export function rememberSetup(binary, { dir = os.tmpdir(), clock = Date.now } = {}) {
  try {
    const id = version(binary);
    const raw = load(hintPath(dir, id)),
      now = clock();
    const preferred = choices.filter((key) => valid(raw?.[key], now, ttl));
    if (!preferred.length) return false;
    return save(binary + ".route.json", { id, until: now + setupTtl, preferred });
  } catch {
    return false;
  }
}

export function visionRoute(binary, { dir = os.tmpdir(), clock = Date.now } = {}) {
  let file,
    record = {},
    calibrated = [];
  const now = clock();
  try {
    const id = version(binary);
    file = hintPath(dir, id);
    const raw = load(file);
    for (const key of [...choices, "system", "defaultMask"]) {
      if (valid(raw?.[key], now, ttl)) record[key] = raw[key];
    }
    const setup = load(binary + ".route.json");
    if (setup?.id === id && valid(setup.until, now, setupTtl) && Array.isArray(setup.preferred))
      calibrated = choices.filter((key) => setup.preferred.includes(key));
  } catch {
    /* The helper may be missing. */
  }
  const fallback = calibrated.find((k) => k !== "mask");
  const feature = record.metal_fallback
    ? "metal_fallback"
    : record.cpu_fallback
      ? "cpu_fallback"
      : !record.system && fallback;
  const env = {
    ...(feature && { BD_FEATURE_BACKEND: feature }),
    ...((record.mask || (!record.defaultMask && calibrated.includes("mask"))) && { BD_MASK_METAL: "1" }),
  };
  return {
    env,
    observe(reply) {
      if (!file) return;
      const before = JSON.stringify(record);
      const route = reply.featureBackend;
      const expiry = clock() + ttl;
      if (route === "system" || route === "cpu_fallback") delete record.metal_fallback;
      if (route === "system" || route === "metal_fallback") delete record.cpu_fallback;
      if ((route === "metal_fallback" || route === "cpu_fallback") && route !== fallback) record[route] ??= expiry;
      if (route === "system" && fallback) record.system ??= expiry;
      const fg = reply.foreground?.backend;
      if (fg === "ane_default" && calibrated.includes("mask")) record.defaultMask ??= expiry;
      if (fg === "metal_gpu_fallback" && !calibrated.includes("mask")) record.mask ??= expiry;
      if (fg === "ane_default" || fg === "failed") delete record.mask;
      const after = JSON.stringify(record);
      if (before === after) return;
      save(file, record);
    },
  };
}
