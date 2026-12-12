import { requireTool } from "../packages/project-runtime/compatibility.mjs";
// Companion is a client of the standalone baker. Resolve the same tool for
// diagnostics and actual bakes. A configured path takes precedence over PATH.
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const program = process.platform === "win32" ? "bluedraft-baker.exe" : "bluedraft-baker";
const siblings = ["release", "debug"].map(profile =>
  fileURLToPath(new URL(`../../bluedraft-baker/target/${profile}/${program}`, import.meta.url)));
const hint = "Build bluedraft-baker with cargo build --release --locked in the sibling checkout, put it on PATH or set BLUEDRAFT_BAKER.";

function available(file, mode) {
  try {
    accessSync(file, mode);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export function resolveBaker(env = process.env, checkout = siblings) {
  const explicit = env.BLUEDRAFT_BAKER_SCRIPT || env.BLUEDRAFT_BAKER;
  const paths = (env.PATH || "").split(path.delimiter).filter(Boolean)
    .map(dir => path.resolve(dir, program));
  for (const file of explicit ? [path.resolve(explicit)] : paths.concat(checkout)) {
    if (!file) continue;
    const python = !!explicit && path.extname(file) === ".py";
    if (!available(file, python ? constants.R_OK : constants.X_OK)) continue;
    return { file, command: python ? "python3" : file, prefix: python ? [file] : [], legacy: python };
  }
  return null;
}

export function bake(args) {
  const tool = resolveBaker();
  if (!tool) {
    console.error(hint);
    return 1;
  }
  if (!tool.legacy) {
    const info = probeBaker(tool);
    if (!info.installed || info.compatible === false) {
      console.error(info.version + ". " + info.installHint);
      return 1;
    }
  }
  const result = spawnSync(tool.command, [...tool.prefix, ...(tool.legacy ? [] : ["bake"]), ...args], { stdio: "inherit" });
  if (result.error) console.error(result.error.message);
  return result.status ?? 1;
}

export function probeBaker(tool = resolveBaker()) {
  const info = { id: "pbr-baker", name: "BlueDraft Baker", tier: "recommended",
    role: "PBR atlases, triplanar materials and decal projection", installed: false,
    path: tool?.file || null, version: null, installHint: hint };
  if (!tool) return info;
  const result = spawnSync(tool.command, [...tool.prefix, ...(tool.legacy ? ["--help"] : ["doctor", "--json"])],
    { encoding: "utf8", timeout: 10000 });
  try {
    if (result.status === 0) {
      if (tool.legacy) return { ...info, installed: true, version: "Legacy Python override" };
      const status = JSON.parse(result.stdout);
      if (status.ready) {
        try { requireTool("bluedraft-baker", status.version); }
        catch (error) { return { ...info, installed: true, compatible: false, version: error.message }; }
        const engine = status.kernel === "rust" ? "Rust" : status.kernel;
        const codec = status.webp && (status.webp_quality === false ? "WebP lossless" : "WebP");
        return { ...info, installed: true, version: [status.version, engine, codec].filter(Boolean).join(" · ") };
      }
    }
  } catch { /* Report an incompatible executable as unavailable. */ }
  return { ...info, version: "Baker check failed", installHint: "Run bluedraft-baker doctor --json and check BLUEDRAFT_BAKER." };
}
