import { Worker } from "node:worker_threads";
import runner from "./project-runner.cjs";
import { probeBaker } from "./baker.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const TOOLS = [
  {
    id: "bluedraft",
    name: "BlueDraft CLI",
    tier: "core",
    role: "Blueprint solver, 2D/3D contour tracer, Red/Blue diff, geo/tex verifier, glTF animator",
    cmd: process.env.BLUEDRAFT_BIN || "bluedraft",
    args: ["--version"],
    installHint: "Build the bluedraft workspace with cargo build --release --locked and expose target/release on PATH",
  },
  {
    id: "bluedraft-mcp",
    name: "BlueDraft MCP Server",
    tier: "core",
    role: "Stateful AI query / try_patch / plan_missing / verify stdio JSON-RPC server",
    cmd: "bluedraft-mcp",
    args: null, // presence check only (stdio server)
    installHint: "Include bluedraft-mcp from the same build on PATH",
  },
  {
    id: "sculta",
    name: "Sculta (Hard-Surface CSG)",
    tier: "core",
    role: "Watertight B-Rep / CSG sculpting, bevels, smooth UVs, decal anchors, GLB/STEP export",
    cmd: "sculta",
    args: ["--version"],
    installHint: "Build pure-Rust sculta or run `npx -y sculta-3d`",
  },
  {
    id: "jolteon",
    name: "Jolteon (Apple Metal 3 Renderer)",
    tier: "recommended",
    role: "Sub-second studio PBR / path-traced 4-state QA renders on macOS Metal 3",
    cmd: "jolteon",
    args: ["--help"],
    installHint: "Install jolteon into ~/.local/bin/jolteon (optional on non-macOS; companion Three.js viewer always works)",
  },
  {
    id: "gltf_validator",
    name: "Khronos glTF-Validator",
    tier: "recommended",
    role: "Strict glTF 2.0 binary & animation compliance gate (0 errors required)",
    cmd: "gltf_validator",
    args: ["--version"],
    installHint: "Download Khronos gltf_validator binary to ~/.local/bin/gltf_validator",
  },
  {
    id: "tsci",
    name: "tscircuit CLI (Headless ECAD + Autorouter)",
    tier: "recommended",
    role: "Code-first TypeScript PCB schematics, deterministic autorouting, Gerbers, BOM, PnP & 3D GLB",
    cmd: "tsci",
    args: ["--version"],
    installHint: "npm install -g tscircuit && curl -fsSL https://bun.sh/install | bash",
  },
  {
    id: "bun",
    name: "Bun Runtime (tscircuit Engine)",
    tier: "recommended",
    role: "Fast JS/TS runtime required by tscircuit CLI (`tsci`)",
    cmd: "bun",
    args: ["--version"],
    installHint: "curl -fsSL https://bun.sh/install | bash && ln -sf ~/.bun/bin/bun ~/.local/bin/bun",
  },
  {
    id: "bluedraft-ecad",
    name: "BlueDraft ECAD Bridge",
    tier: "recommended",
    role: "Bidirectional MCAD<->ECAD runner normalizing routed PCBs into BlueDraft world coordinates",
    cmd: "bluedraft-ecad",
    args: ["--help"],
    installHint: "ln -sf $PWD/server/ecad-runner.mjs ~/.local/bin/bluedraft-ecad",
  },
  {
    id: "kicad-cli",
    name: "KiCad CLI (Factory ERC/DRC Oracle)",
    tier: "optional",
    role: "Industry-standard headless schematic ERC, PCB DRC, zone checks & STEP/Gerber sign-off",
    cmd: "kicad-cli",
    args: ["--version"],
    installHint: "Install KiCad 10 and link KiCad.app/Contents/MacOS/kicad-cli to ~/.local/bin/kicad-cli",
  },
  {
    id: "caulker",
    name: "Caulker (Sealed Architecture CSG)",
    tier: "optional",
    role: "Multi-room buildings, bunkers, arches, leak & navmesh verification",
    cmd: "caulker",
    args: ["--help"],
    installHint: "npm install -g caulker-3d",
  },
  {
    id: "hullyeah",
    name: "Hullyeah (Mesh Conditioning / LODs)",
    tier: "optional",
    role: "Scan/GenAI mesh repair, QEM decimation, LOD chains, convex collision hulls",
    cmd: "hullyeah",
    args: ["--help"],
    installHint: "npm install -g hullyeah-3d",
  },
  {
    id: "bonedry",
    name: "BoneDry (Rigging & Kinematics)",
    tier: "optional",
    role: "Organic skinning, articulated walkers/linkages, swept CCD motion previews",
    cmd: "bonedry",
    args: ["--version"],
    installHint: "Build bonedry binary into ~/.local/bin/bonedry",
  },
];

function which(bin) {
  if (path.isAbsolute(bin)) {
    try {
      fs.accessSync(bin, fs.constants.X_OK);
      return fs.statSync(bin).isFile() ? bin : null;
    } catch { return null; }
  }
  const pathEnv = process.env.PATH || "";
  const home = process.env.HOME || "";
  const extraDirs = [
    path.join(home, ".local/bin"),
    path.join(home, ".bun/bin"),
    path.join(home, "Applications/KiCad/KiCad.app/Contents/MacOS"),
    "/Applications/KiCad/KiCad.app/Contents/MacOS",
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const dirs = [...new Set([...pathEnv.split(path.delimiter), ...extraDirs])].filter(Boolean);
  for (const d of dirs) {
    const candidate = path.join(d, bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

function probeTool(spec) {
  const binPath = which(spec.cmd);
  if (!binPath) {
    return {
      ...spec,
      installed: false,
      path: null,
      version: null,
    };
  }
  if (spec.id === "bluedraft") {
    try {
      const version = runner.cliVersion(spec.cmd);
      return { ...spec, installed: true, compatible: true, path: binPath, version: "bluedraft " + version };
    } catch (error) {
      return { ...spec, installed: true, compatible: false, path: binPath,
        version: error.message, installHint: spec.installHint };
    }
  }
  let version = "installed";
  if (spec.args) {
    try {
      const out = execFileSync(binPath, spec.args, {
        encoding: "utf8",
        timeout: 2500,
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      const firstLine = out.split(/\r?\n/)[0] || "installed";
      version = firstLine.split(" — usage:")[0].slice(0, 76) || "installed";
    } catch (err) {
      const msg = (err.stdout || err.stderr || "").toString().trim();
      const firstLine = msg.split(/\r?\n/)[0] || "installed";
      version = firstLine.split(" — usage:")[0].slice(0, 76) || "installed";
    }
  }
  return {
    ...spec,
    installed: true,
    path: binPath,
    version,
  };
}

let cachedDoctor = null;
let cachedDoctorAt = 0;
const DOCTOR_TTL_MS = 5 * 60 * 1000;

export function runDoctor(force = false) {
  const now = Date.now();
  if (!force && cachedDoctor && now - cachedDoctorAt < DOCTOR_TTL_MS) {
    return cachedDoctor;
  }
  const items = [...TOOLS.map(probeTool), probeBaker()];
  const coreMissing = items.filter((t) => t.tier === "core" && (!t.installed || t.compatible === false)).map((t) => t.id);
  const recMissing = items.filter((t) => t.tier === "recommended" && (!t.installed || t.compatible === false)).map((t) => t.id);
  const installedCount = items.filter((t) => t.installed).length;

  cachedDoctor = {
    timestamp: new Date().toISOString(),
    repoRoot: REPO_ROOT,
    platform: `${process.platform}/${process.arch}`,
    nodeVersion: process.version,
    ready: coreMissing.length === 0,
    installedCount,
    totalCount: items.length,
    coreMissing,
    recommendedMissing: recMissing,
    tools: items,
  };
  cachedDoctorAt = now;
  return cachedDoctor;
}

// Keep the synchronous function for the CLI. The HTTP server must remain
// responsive during tool probes, including progress ticks from local builds.
let pendingDoctor = null;
export function runDoctorAsync(force = false) {
  if (pendingDoctor) return pendingDoctor;
  if (!force && cachedDoctor && Date.now() - cachedDoctorAt < DOCTOR_TTL_MS) {
    return Promise.resolve(cachedDoctor);
  }
  pendingDoctor = new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./doctor-worker.mjs", import.meta.url), { execArgv: [] });
    worker.once("message", (report) => {
      cachedDoctor = report;
      cachedDoctorAt = Date.now();
      resolve(report);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code) reject(new Error("Doctor worker stopped (" + code + ")"));
    });
  }).finally(() => { pendingDoctor = null; });
  return pendingDoctor;
}
