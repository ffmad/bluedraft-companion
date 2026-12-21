// Host-only detached editable copy creation for imported managed `.bdproject` archives.
//
// Security boundary:
// - `inspectEditableCopy()` is strictly synchronous pure-JS validation: zero native binaries,
//   zero child processes, zero filesystem writes, and zero trust in archive metadata or paths.
// - `createEditableCopy()` requires explicit `consent === true` plus a matching `expectedRevision`,
//   keeps the original managed `v1` directory and `<rev>.bdproject` archive completely immutable,
//   writes into an isolated staging directory before atomic rename into `liveDir/<fresh-id>`,
//   never runs an AI agent or publishes, and regenerates each supported derived
//   artifact (`root.bp.toml`, vector `decals/*.png`, procedural `materials/*`, photo decals, and
//   metadata-stripped `refs/*`) from vetted declarative Studio inputs while failing closed on
//   unsupported, unbacked, or tampered archives.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { lookFile, projectLook } from "@bluedraft/brain/shaders.mjs";
import runner from "./project-runner.cjs";
import { checkSource, localFile, measuredSolids, writeMeasuredScene, put, renderArt } from "./agent-source.mjs";
import { validateSequenceSpecs } from "./agent-sequence.mjs";
import { maps, photoDecal, presets as MATERIAL_PRESETS } from "./agent-materials.mjs";
import { validateJointSpecs } from "./agent-motion.mjs";
import { runTool } from "./build-input.mjs";
import { embeddedFinish } from "./portable-finish.mjs";
import { readLook } from "./project-look.mjs";
import { slugify } from "./brain.mjs";

const ARCHIVE_LIMIT = 48 * 1024 * 1024;
const SCULTA_MAX_CHARS = 240_000;
const SCULTA_MAX_LINES = 4000;
const SCULTA_MAX_RANGE = 1024;
const SCULTA_MAX_NESTED_RANGE_PRODUCT = 4096;
const SCULTA_MAX_SEGS = 256;
const SCULTA_MAX_ARRAY = 256;
const SCULTA_MAX_SUBSURF = 3;
const SCULTA_MAX_DEFS = 128;
const SCULTA_MAX_DEPTH = 48;
const MODEL_MAX_BYTES = 256 * 1024;
const ART_MAX_BYTES = 512 * 1024;
const SURFACES_MAX_BYTES = 128 * 1024;
const BAKE_MAX_BYTES = 256 * 1024;
const EXTRA_TOML_MAX_BYTES = 64 * 1024;
const KNOWLEDGE_MAX_BYTES = 64 * 1024;
const INTENT_MAX_BYTES = 64 * 1024;
const REF_MAX_BYTES = 12 * 1024 * 1024;
const MAX_REFS = 16;
const MAX_KNOWLEDGE = 32;
const MAX_PARTS = 256;
const MAX_DECALS = 32;
const MAX_INPUT_PIXELS = 24_000_000;
const SCALE_END_MARKER = "\n# Companion measured scale\n";

const IDENT_RE = /^[a-zA-Z][a-zA-Z_0-9]{0,90}$/;
const SAFE_KNOWLEDGE_RE = /^knowledge\/[a-zA-Z0-9_-]{1,96}\.md$/;
const SAFE_REF_RE = /^refs\/[A-Za-z0-9][A-Za-z0-9 ._-]{0,140}\.(?:webp|png|jpe?g)$/i;
const SAFE_DECAL_RE = /^decals\/[a-zA-Z0-9_-]{1,64}\.png$/;
const SAFE_MATERIAL_DIR_RE = /^materials\/[a-zA-Z0-9_-]{1,64}$/;
const SAFE_MATERIAL_FILE_RE = /^materials\/[a-zA-Z0-9_-]{1,64}\/(?:albedo|normal|orm)\.png$/;
const BUILTIN_PLATE_RE = /^builtin:[a-z0-9_-]{1,64}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX_COLOR_RE = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;
const SVG_PATH_RE = /^[MmLlHhVvQqTtCcSsAaZz0-9\s,.-]+$/;

const PLATE_MAP_NAMES = Object.freeze(["albedo.png", "normal.png", "orm.png"]);

const VALID_PART_ROLES = new Set([
  "shell_outer",
  "shell",
  "outer_shell",
  "shell_lid",
  "lid",
  "internal",
  "removable",
  "non_manufactured",
  "fastener",
  "port_hardware",
  "hardware",
  "port",
  "control",
  "actuator",
  "mechanism",
  "optics",
  "display",
  "screen",
  "structure",
  "frame",
  "structural",
]);

const VALID_PART_SHAPES = new Set(["box", "rounded_box", "cylinder", "capsule", "sphere"]);

const VALID_MATERIAL_CLASSES = new Set([
  "matte_polymer",
  "matte_plastic",
  "plastic",
  "wood",
  "enamel",
  "glossy_polymer",
  "glossy_plastic",
  "anodized_metal",
  "anodized_aluminum",
  "aluminum",
  "brushed_steel",
  "brushed_metal",
  "stainless",
  "steel",
  "chrome",
  "dark_rubber",
  "rubber",
  "silicone",
  "pcb_fr4",
  "pcb",
  "fr4",
  "battery_cell",
  "battery",
  "copper_gold",
  "brass",
  "copper",
  "gold",
  "glass_optic",
  "glass",
  "clear_plastic",
  "emissive_led",
  "emissive",
  "led",
  "team_paint",
  "concrete_stone",
  "concrete",
  "stone",
]);

const FORBIDDEN_SCULTA_IDENTS = new Set([
  "load",
  "load_scene",
  "load_solid",
  "import",
  "include",
  "export",
  "write",
  "read",
  "save",
  "open",
  "exec",
  "eval",
  "system",
  "shell",
  "spawn",
  "process",
  "env",
  "os",
  "fs",
  "file",
  "fetch",
  "http",
  "socket",
  "require",
]);

// Pure-geometry Sculta-Pipe built-in functions (zero filesystem/network/import ops).
const ALLOWED_SCULTA_OPS = new Set([
  // Units & scene annotations (non-I/O)
  "units",
  "del",
  "clearance",
  "section",
  "features",
  "pivot",
  "decal_anchor",
  // Primitives & curves
  "box",
  "cyl",
  "cone",
  "sphere",
  "torus",
  "pipe",
  "revolve",
  "extrude2d",
  "loft",
  "sheet",
  "gear",
  "arc_tube",
  "tube",
  "thread",
  "text3d",
  "bezier",
  "nurbs",
  "sweep",
  "capsule",
  "prism",
  "wedge",
  "rounded_box",
  "rbox",
  "poly",
  "polygon",
  "star",
  "helix",
  // Booleans, transforms, mesh ops, shading & UV
  "add",
  "cut",
  "union",
  "intersect",
  "diff",
  "mirror",
  "array",
  "radial",
  "shell",
  "solidify",
  "subsurf",
  "bevel",
  "between",
  "extrude",
  "inset",
  "move",
  "translate",
  "rot",
  "rotate",
  "scale",
  "align",
  "on",
  "align_z0",
  "deform",
  "remesh",
  "bisect",
  "mat",
  "color",
  "smooth",
  "flat",
  "unwrap",
  "tangents",
  "vcolor",
  "decimate",
  "fillet",
  "chamfer",
  // Math & comprehension helpers
  "range",
  "len",
  "min",
  "max",
  "abs",
  "sqrt",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "floor",
  "ceil",
  "round",
  "pow",
  "exp",
  "log",
  "clamp",
  "lerp",
  "mix",
  "sign",
  "mod",
  "int",
  "float",
  "str",
  "sum",
  "deg",
  "rad",
]);

const EXTRA_TOML_TABLE_KEYS = Object.freeze({
  joints: new Set([
    "id",
    "kind",
    "parts",
    "part_ids",
    "axis",
    "pivot",
    "range",
    "motion_profile",
    "parent_joint",
    "lift",
    "pitch_per_rev",
    "freq_hz",
    "step_deg",
    "initial",
    "duration_s",
    "obstacles",
    "driven_by",
  ]),
  sequences: new Set(["id", "label", "camera", "duration_s", "loop"]),
  "sequences.steps": new Set(["joint", "start_s", "end_s", "duration_s", "from", "to", "easing"]),
  constraints: new Set([
    "kind",
    "part",
    "a",
    "b",
    "container",
    "min_gap",
    "min_embed",
    "max_embed",
    "base_part",
    "min_margin",
    "max_offset",
  ]),
});

const ALLOWED_DRIVEN_KEYS = new Set(["driver", "ratio", "mode", "gate_joint", "gate_min"]);

const ALLOWED_BAKE_TOP_KEYS = new Set([
  "preset",
  "resolution",
  "size",
  "res",
  "group_mode",
  "split_patterns",
  "atlas_groups",
  "layers",
  "ao_scope",
  "ao_dirs",
  "ao_samples",
  "ao_sm_res",
  "ao_strength",
  "ao_bias",
  "ao_distance",
  "env_calibration",
  "macro_mottle",
  "dust",
  "wear",
  "grime",
  "interior_layers",
  "isolated_ao_layers",
  "exclude_from_atlas",
  "part_styles",
  "styles",
  "decals",
  "max_density_ratio",
  "auto_balance_texels",
  "decal_uv_boost",
  "decal_face_boost",
  "decal_padding",
  "decal_aa",
  "planar_decal_uv",
  "uv_margin",
  "padding",
  "webp",
  "no_webp",
  "threads",
  "seed",
  "emissive_boost",
  "cache",
  "note",
  "comment",
]);

const FORBIDDEN_BAKE_KEY_RE = /(?:script|hook|runner|exec|command|cmd|shell|binary|bin_path|__proto__|prototype|constructor)/i;
const RAW_TEXTURE_KEY_RE = /^(?:albedo|normal|orm|roughness_map|metallic_map|emissive_map|map|texture|file|path|uri|src|source|image)$/i;

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const decimal = (n) => Number(n.toFixed(6));

function makeError(code, message, status = 422, details = undefined) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  if (details !== undefined) err.details = details;
  return err;
}

function isPlainObject(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function assertNoDangerousKeys(obj, depth = 0) {
  if (depth > 24) throw makeError("invalid_json", "JSON nesting too deep.");
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoDangerousKeys(item, depth + 1);
    return;
  }
  if (obj && typeof obj === "object") {
    for (const key of Object.keys(obj)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        throw makeError("invalid_json", `Forbidden object key "${key}".`);
      }
      assertNoDangerousKeys(obj[key], depth + 1);
    }
  }
}

function decodeUtf8Strict(bytes, maxBytes, label) {
  if (bytes.length > maxBytes) {
    throw makeError("file_too_large", `${label} exceeds the ${maxBytes}-byte limit.`);
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw makeError("invalid_encoding", `${label} must be valid UTF-8.`);
  }
  if (text.includes("\0")) {
    throw makeError("invalid_encoding", `${label} contains a NUL byte.`);
  }
  return text;
}

function parseJsonObjectStrict(bytes, maxBytes, label) {
  const text = decodeUtf8Strict(bytes, maxBytes, label);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw makeError("invalid_json", `${label} is not valid JSON.`);
  }
  if (!isPlainObject(parsed)) {
    throw makeError("invalid_json", `${label} must be a JSON object.`);
  }
  assertNoDangerousKeys(parsed);
  return { text, obj: parsed };
}

function hasValidImageMagic(rel, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return false;
  const ext = path.extname(rel).toLowerCase();
  if (ext === ".png") {
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (ext === ".jpg" || ext === ".jpeg") {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (ext === ".webp") {
    return (
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  return false;
}

function sanitizeLabel(raw, fallback = "Design Copy") {
  const cleaned = String(raw || "")
    .replace(/[^\p{L}\p{N} ._-]/gu, " ")
    .replace(/\.{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return cleaned || fallback;
}

function editableOverlayPath(name) {
  return name === lookFile || name.endsWith(".bp.toml") || SAFE_KNOWLEDGE_RE.test(name);
}

// Synchronously load and validate a managed project's sealed `<rev>.bdproject`
// plus its regular local overlays (`root.bp.toml`, `knowledge/*.md`, `look.bdlook.json`).
// Zero native tools and zero disk writes.
function loadManagedArchiveSync(project, { store } = {}) {
  if (!project || typeof project !== "object") {
    throw makeError("invalid_project", "Select a managed project first.", 400);
  }
  if (!project.managed) {
    throw makeError("not_managed", "Only imported managed projects require creating an editable copy.", 400);
  }
  if (project.archived) {
    throw makeError("archived_project", "Archived projects cannot be reopened as editable copies.", 409);
  }
  if (typeof project.dir !== "string" || !path.isAbsolute(project.dir)) {
    throw makeError("invalid_project_dir", "Invalid managed project directory.", 400);
  }
  const dirStat = fs.lstatSync(project.dir, { throwIfNoEntry: false });
  if (!dirStat?.isDirectory() || dirStat.isSymbolicLink()) {
    throw makeError("invalid_project_dir", "Managed project directory is missing or not a directory.", 404);
  }
  const realDir = fs.realpathSync(project.dir);
  const realParent = fs.realpathSync(path.dirname(realDir));
  if (store) {
    const libraryRoot = path.join(path.resolve(store), "library");
    const libStat = fs.lstatSync(libraryRoot, { throwIfNoEntry: false });
    if (!libStat?.isDirectory()) {
      throw makeError("invalid_store", "Managed library root does not exist.", 404);
    }
    const realLibrary = fs.realpathSync(libraryRoot);
    if (!realDir.startsWith(realLibrary + path.sep) || !realParent.startsWith(realLibrary + path.sep)) {
      throw makeError("outside_managed_library", "Managed project resides outside the Bluedraft library.", 403);
    }
  }

  const digest = project.iteration?.sourceRevision;
  if (typeof digest !== "string" || !HEX64_RE.test(digest)) {
    throw makeError("missing_source_revision", "Missing or invalid managed source revision.", 422);
  }

  const archivePath = path.join(realParent, digest + ".bdproject");
  const arcStat = fs.lstatSync(archivePath, { throwIfNoEntry: false });
  if (!arcStat?.isFile() || arcStat.isSymbolicLink() || arcStat.nlink !== 1 || arcStat.size > ARCHIVE_LIMIT) {
    throw makeError("invalid_source_archive", "Missing or invalid managed source archive.", 404);
  }
  if (fs.realpathSync(archivePath) !== archivePath) {
    throw makeError("invalid_source_archive", "Managed source archive resolved unexpectedly.", 403);
  }

  let basePkg;
  try {
    basePkg = runner.validate(JSON.parse(fs.readFileSync(archivePath, "utf8")));
  } catch (err) {
    throw makeError("invalid_source_archive", `Invalid source archive: ${err.message}`, 422);
  }
  if (basePkg.revision !== digest) {
    throw makeError("archive_revision_mismatch", "Managed archive digest does not match sourceRevision.", 409);
  }

  // Collect managed overlays in project.dir (matching iterations.mjs:packSource without running tools)
  const edits = Object.create(null);
  const overlayNames = new Set(basePkg.files.map((f) => f.path).filter(editableOverlayPath));
  const knowledgeDir = path.join(realDir, "knowledge");
  const kStat = fs.lstatSync(knowledgeDir, { throwIfNoEntry: false });
  if (kStat?.isDirectory() && !kStat.isSymbolicLink()) {
    for (const entry of fs.readdirSync(knowledgeDir, { withFileTypes: true })) {
      if (entry.isFile() && /^[a-zA-Z0-9_-]{1,96}\.md$/.test(entry.name)) {
        overlayNames.add("knowledge/" + entry.name);
      }
    }
  }

  for (const rel of overlayNames) {
    const file = path.join(realDir, rel);
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!st) {
      if (rel.endsWith(".bp.toml")) {
        throw makeError(
          "missing_overlay_blueprint",
          "An imported blueprint overlay is missing. Restore the original managed project first.",
          409
        );
      }
      continue;
    }
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || !fs.realpathSync(file).startsWith(realDir + path.sep)) {
      throw makeError("unsafe_overlay_file", `Unexpected external or non-regular overlay file: ${rel}`, 403);
    }
    const text = fs.readFileSync(file, "utf8");
    const existing = basePkg.files.find((f) => f.path === rel);
    if (!existing || existing.sha256 !== sha256(Buffer.from(text, "utf8"))) {
      edits[rel] = text;
    }
  }

  // Resolve Look overlay via project-look.mjs when store is available, or manifest.look if provided
  let effectiveLook = null;
  if (store) {
    const lookState = readLook(project, store);
    if (lookState.lookError) {
      throw makeError("invalid_look_overlay", lookState.lookError, 422);
    }
    if (lookState.look) effectiveLook = lookState.look;
  } else if (project.look) {
    const checked = projectLook(project.look);
    if (!checked) throw makeError("invalid_look_overlay", "Invalid project look.", 422);
    effectiveLook = checked;
  }
  if (effectiveLook) {
    const present = basePkg.files.find((f) => f.path === lookFile);
    const unchanged =
      present &&
      JSON.stringify(JSON.parse(Buffer.from(present.data, "base64").toString("utf8"))) ===
        JSON.stringify(effectiveLook);
    if (!unchanged) {
      edits[lookFile] = JSON.stringify(effectiveLook, null, 2) + "\n";
    }
  }

  let effectivePkg = basePkg;
  if (Object.keys(edits).length > 0) {
    try {
      effectivePkg = runner.applyChanges(basePkg, edits);
    } catch (err) {
      throw makeError("invalid_overlay", `Managed overlay failed validation: ${err.message}`, 422);
    }
  }
  return { basePkg, effectivePkg, archivePath, realDir };
}

// Strict tokenizer & static pure-geometry gate for Sculta-Pipe source.
// Eliminates filesystem/import calls, path literals, recursive defs, and DoS complexity bombs
// before `sculta eval --no-fs` is ever invoked.
export function vetScultaSource(rawWithFooter) {
  if (typeof rawWithFooter !== "string" || !rawWithFooter.trim()) {
    throw makeError("invalid_sculta", "root.sculta is empty or missing.");
  }
  if (rawWithFooter.includes("\0") || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(rawWithFooter)) {
    throw makeError("invalid_sculta", "root.sculta contains disallowed control characters.");
  }

  const markerIdx = rawWithFooter.indexOf(SCALE_END_MARKER);
  const body = (markerIdx >= 0 ? rawWithFooter.slice(0, markerIdx) : rawWithFooter).trim();
  const footer = markerIdx >= 0 ? rawWithFooter.slice(markerIdx + SCALE_END_MARKER.length) : "";

  if (footer) {
    for (const rawLine of footer.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const isScaleLine = /^_bd_scale\s*=\s*[0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?\s*#\s*@bluedraft\s+S$/i.test(line);
      const isPartScale =
        /^([a-zA-Z][a-zA-Z_0-9]{0,90})\s*=\s*\1\s*\|\s*scale\(\s*_bd_scale\s*,\s*_bd_scale\s*,\s*_bd_scale\s*\)$/.test(
          line
        );
      if (!isScaleLine && !isPartScale) {
        throw makeError("tampered_sculta_footer", "Unexpected statement after Companion measured scale marker.");
      }
    }
  }

  if (!body || body.length > SCULTA_MAX_CHARS) {
    throw makeError("sculta_too_large", `root.sculta exceeds the ${SCULTA_MAX_CHARS}-character limit.`);
  }
  const lines = body.split(/\r?\n/);
  if (lines.length > SCULTA_MAX_LINES) {
    throw makeError("sculta_too_large", `root.sculta exceeds the ${SCULTA_MAX_LINES}-line limit.`);
  }
  if (!/^units\(\s*["']mm["']\s*\)/.test(body)) {
    throw makeError("invalid_sculta_units", 'Measured root.sculta must begin with units("mm").');
  }
  try {
    checkSource("root.sculta", body);
  } catch (err) {
    throw makeError("unsafe_sculta", err.message);
  }

  // Tokenize Sculta-Pipe line by line (strips `#` comments outside string literals)
  const tokens = [];
  const lineTokens = [];
  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const line = lines[lineNo];
    const row = [];
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "\t") {
        i++;
        continue;
      }
      if (ch === "#") break; // comment to end of line
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = i + 1;
        let val = "";
        let closed = false;
        while (j < line.length) {
          const c = line[j];
          if (c === "\\") {
            throw makeError("unsafe_sculta_string", `Backslash escape is not permitted in root.sculta:${lineNo + 1}.`);
          }
          if (c === quote) {
            closed = true;
            j++;
            break;
          }
          val += c;
          j++;
        }
        if (!closed) {
          throw makeError("invalid_sculta", `Unterminated string literal at root.sculta:${lineNo + 1}.`);
        }
        if (val.length > 128 || /[\/\\~]|\.\.|:\/\//.test(val)) {
          throw makeError(
            "unsafe_sculta_string",
            `Disallowed path or oversized string literal in root.sculta:${lineNo + 1}.`
          );
        }
        const tok = { type: "string", value: val, line: lineNo + 1 };
        tokens.push(tok);
        row.push(tok);
        i = j;
        continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        let j = i + 1;
        while (j < line.length && /[a-zA-Z0-9_]/.test(line[j])) j++;
        const ident = line.slice(i, j);
        const tok = { type: "ident", value: ident, line: lineNo + 1 };
        tokens.push(tok);
        row.push(tok);
        i = j;
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === "." && i + 1 < line.length && /[0-9]/.test(line[i + 1]))) {
        let j = i + 1;
        while (j < line.length && /[0-9._eE]/.test(line[j])) {
          if ((line[j] === "e" || line[j] === "E") && (line[j + 1] === "+" || line[j + 1] === "-")) {
            j += 2;
            continue;
          }
          j++;
        }
        const rawNum = line.slice(i, j);
        const num = Number(rawNum);
        if (!Number.isFinite(num)) {
          throw makeError("invalid_sculta", `Invalid number "${rawNum}" at root.sculta:${lineNo + 1}.`);
        }
        const tok = { type: "number", value: num, raw: rawNum, line: lineNo + 1 };
        tokens.push(tok);
        row.push(tok);
        i = j;
        continue;
      }
      const tok = { type: "punct", value: ch, line: lineNo + 1 };
      tokens.push(tok);
      row.push(tok);
      i++;
    }
    if (row.length) lineTokens.push(row);
  }

  // Pass 1: Collect top-level scalar literals & local `def` declarations, check nesting depth
  const localDefs = new Set();
  const defBodies = new Map();
  const scalarInts = new Map();
  let depth = 0;
  const delimiters = [];
  for (const tok of tokens) {
    if (tok.type === "punct" && (tok.value === "(" || tok.value === "[")) {
      delimiters.push(tok.value);
      depth++;
      if (depth > SCULTA_MAX_DEPTH) {
        throw makeError("sculta_complexity", `Expression nesting exceeds ${SCULTA_MAX_DEPTH} at root.sculta:${tok.line}.`);
      }
    } else if (tok.type === "punct" && (tok.value === ")" || tok.value === "]")) {
      depth--;
      if (delimiters.pop() !== (tok.value === ")" ? "(" : "[")) {
        throw makeError("invalid_sculta", `Unmatched closing "${tok.value}" at root.sculta:${tok.line}.`);
      }
    }
    if (tok.type === "ident" && FORBIDDEN_SCULTA_IDENTS.has(tok.value.toLowerCase())) {
      throw makeError(
        "unsafe_sculta_op",
        `Forbidden identifier "${tok.value}" in root.sculta:${tok.line}. Only pure inline geometry is allowed.`
      );
    }
  }
  if (depth !== 0) {
    throw makeError("invalid_sculta", "Unbalanced brackets or parentheses in root.sculta.");
  }

  let activeDef = null;
  for (const row of lineTokens) {
    if (row[0]?.type === "ident" && row[0].value === "def") {
      const fnTok = row[1];
      if (!fnTok || fnTok.type !== "ident" || row[2]?.value !== "(") {
        throw makeError("invalid_sculta", `Malformed def statement at root.sculta:${row[0].line}.`);
      }
      if (FORBIDDEN_SCULTA_IDENTS.has(fnTok.value.toLowerCase()) || ALLOWED_SCULTA_OPS.has(fnTok.value)) {
        throw makeError("unsafe_sculta_op", `Cannot redefine reserved operation "${fnTok.value}".`);
      }
      localDefs.add(fnTok.value);
      activeDef = fnTok.value;
      if (localDefs.size > SCULTA_MAX_DEFS) {
        throw makeError("sculta_complexity", `root.sculta exceeds ${SCULTA_MAX_DEFS} def declarations.`);
      }
      const eqIdx = row.findIndex((t) => t.type === "punct" && t.value === "=");
      if (eqIdx > 2) {
        const calls = defBodies.get(fnTok.value) || new Set();
        for (let k = eqIdx + 1; k < row.length - 1; k++) {
          if (row[k].type === "ident" && row[k + 1]?.type === "punct" && row[k + 1].value === "(") {
            calls.add(row[k].value);
          }
        }
        defBodies.set(fnTok.value, calls);
      }
    } else if (activeDef && row[0]?.type === "punct" && row[0].value === "|") {
      const calls = defBodies.get(activeDef) || new Set();
      for (let k = 1; k < row.length - 1; k++) {
        if (row[k].type === "ident" && row[k + 1]?.type === "punct" && row[k + 1].value === "(") {
          calls.add(row[k].value);
        }
      }
      defBodies.set(activeDef, calls);
    } else {
      activeDef = null;
      if (
        row.length === 3 &&
        row[0].type === "ident" &&
        row[1].type === "punct" &&
        row[1].value === "=" &&
        row[2].type === "number" &&
        Number.isInteger(row[2].value)
      ) {
        scalarInts.set(row[0].value, row[2].value);
      }
    }
  }

  // Reject direct or mutual recursion among `def` functions (prevents CPU/stack bombs)
  const visitState = new Map(); // 0/undef = unvisited, 1 = visiting, 2 = done
  const checkCycles = (fn) => {
    const st = visitState.get(fn) || 0;
    if (st === 1) {
      throw makeError("sculta_complexity", `Recursive def "${fn}" is not permitted in reopened Studio geometry.`);
    }
    if (st === 2) return;
    visitState.set(fn, 1);
    for (const callee of defBodies.get(fn) || []) {
      if (localDefs.has(callee)) checkCycles(callee);
    }
    visitState.set(fn, 2);
  };
  for (const fn of localDefs) checkCycles(fn);

  // Helper: read simple numeric argument starting at index `start` (handles optional unary minus)
  const readSimpleNumber = (arr, start) => {
    let idx = start;
    let sign = 1;
    if (arr[idx]?.type === "punct" && arr[idx].value === "-") {
      sign = -1;
      idx++;
    }
    const tok = arr[idx];
    if (!tok) return null;
    const next = arr[idx + 1];
    const endsArg = !next || (next.type === "punct" && (next.value === "," || next.value === ")"));
    if (!endsArg) return null;
    if (tok.type === "number" && Number.isFinite(tok.value)) {
      return { value: sign * tok.value, end: idx + 1 };
    }
    if (tok.type === "ident" && scalarInts.has(tok.value)) {
      return { value: sign * scalarInts.get(tok.value), end: idx + 1 };
    }
    return null;
  };

  // Pass 2: Allowlist every function call + enforce anti-DoS complexity limits
  // Only enclosing comprehensions multiply siblings' costs. Keep scope
  // across lines, including postfix loops on previously parsed lists.
  const lists = [];
  let totalIterations = 0;
  for (const row of lineTokens) {
    const isDef = row[0]?.type === "ident" && row[0].value === "def";

    for (let k = 0; k < row.length; k++) {
      const tok = row[k];
      const next = row[k + 1];
      if (tok.type === "punct" && tok.value === "[") {
        lists.push({ factor: 1, loops: 0, childLoops: 0, childCost: 0 });
      } else if (tok.type === "punct" && tok.value === "]") {
        const scope = lists.pop();
        const loops = scope.loops + scope.childLoops;
        const cost = scope.factor * Math.max(scope.loops ? 1 : 0, scope.childCost);
        const parent = lists.at(-1);
        if (parent) {
          parent.childLoops = Math.max(parent.childLoops, loops);
          parent.childCost += cost;
        } else {
          totalIterations += cost;
        }
        if (loops > 2 || (scope.loops && cost > SCULTA_MAX_NESTED_RANGE_PRODUCT) || totalIterations > 131072) {
          throw makeError("sculta_complexity", "Excessive range() expansion at root.sculta:" + tok.line);
        }
      }
      if (tok.type === "ident" && next?.type === "punct" && next.value === "(") {
        if (isDef && k === 1) continue; // declaration name
        const fn = tok.value;
        if (!ALLOWED_SCULTA_OPS.has(fn) && !localDefs.has(fn)) {
          throw makeError(
            "unsafe_sculta_op",
            `Unknown or disallowed Sculta function "${fn}()" at root.sculta:${tok.line}.`
          );
        }

        // Complexity caps on high-multiplier primitives/loops
        if (fn === "range") {
          const scope = lists.at(-1);
          if (!scope || ++scope.loops > 2) {
            throw makeError("sculta_complexity", `Excessive nested range() comprehensions at root.sculta:${tok.line}.`);
          }
          const first = readSimpleNumber(row, k + 2);
          let span = null;
          if (first && row[first.end]?.value === ")") {
            span = first.value;
          } else if (first && row[first.end]?.value === ",") {
            const second = readSimpleNumber(row, first.end + 1);
            if (second && Number.isSafeInteger(first.value) && Number.isSafeInteger(second.value)) {
              const step = row[second.end]?.value === ")" ? { value: 1, end: second.end }
                : row[second.end]?.value === "," ? readSimpleNumber(row, second.end + 1) : null;
              if (step && row[step.end]?.value === ")" && Number.isSafeInteger(step.value) && step.value !== 0) {
                span = Math.max(0, Math.ceil((second.value - first.value) / step.value));
              }
            }
          }
          if (span === null || !Number.isInteger(span) || span < 0 || span > SCULTA_MAX_RANGE) {
            throw makeError(
              "sculta_complexity",
              `range() bound at root.sculta:${tok.line} must be a static integer in [0, ${SCULTA_MAX_RANGE}].`
            );
          }
          scope.factor *= Math.max(1, span);
          if (scope.factor > SCULTA_MAX_NESTED_RANGE_PRODUCT) {
            throw makeError(
              "sculta_complexity",
              `Combined range() iterations (${scope.factor}) exceed ${SCULTA_MAX_NESTED_RANGE_PRODUCT} at root.sculta:${tok.line}.`
            );
          }
        } else if (fn === "array" || fn === "radial") {
          const parsed = readSimpleNumber(row, k + 2);
          if (!parsed || !Number.isInteger(parsed.value) || parsed.value < 1 || parsed.value > SCULTA_MAX_ARRAY) {
            throw makeError(
              "sculta_complexity",
              `${fn}() count at root.sculta:${tok.line} must be a static integer in [1, ${SCULTA_MAX_ARRAY}].`
            );
          }
        } else if (fn === "subsurf") {
          const firstArg = row[k + 2];
          if (firstArg && firstArg.value !== ")" && !(firstArg.type === "ident" && row[k + 3]?.value === "=")) {
            const parsed = readSimpleNumber(row, k + 2);
            if (!parsed || !Number.isInteger(parsed.value) || parsed.value < 0 || parsed.value > SCULTA_MAX_SUBSURF) {
              throw makeError(
                "sculta_complexity",
                `subsurf() levels must be a static integer in [0, ${SCULTA_MAX_SUBSURF}] at root.sculta:${tok.line}.`
              );
            }
          }
        }
      }

      // Check keyword arguments: segs=, rings=, levels=, voxel_size= (require static bounded literals)
      if (tok.type === "ident" && next?.type === "punct" && next.value === "=") {
        const key = tok.value;
        if (key === "segs" || key === "rings") {
          const parsed = readSimpleNumber(row, k + 2);
          if (!parsed || !Number.isInteger(parsed.value) || parsed.value < 1 || parsed.value > SCULTA_MAX_SEGS) {
            throw makeError(
              "sculta_complexity",
              `${key} must be a static integer in [1, ${SCULTA_MAX_SEGS}] at root.sculta:${tok.line}.`
            );
          }
        } else if (key === "levels") {
          const parsed = readSimpleNumber(row, k + 2);
          if (!parsed || !Number.isInteger(parsed.value) || parsed.value < 0 || parsed.value > SCULTA_MAX_SUBSURF) {
            throw makeError(
              "sculta_complexity",
              `levels must be a static integer in [0, ${SCULTA_MAX_SUBSURF}] at root.sculta:${tok.line}.`
            );
          }
        } else if (key === "voxel_size") {
          const parsed = readSimpleNumber(row, k + 2);
          if (!parsed || parsed.value < 0 || (parsed.value > 0 && parsed.value < 0.05)) {
            throw makeError(
              "sculta_complexity",
              `remesh voxel_size must be 0 (auto) or >= 0.05 mm at root.sculta:${tok.line}.`
            );
          }
        }
      }
    }
  }

  return { body, lineCount: lines.length, defCount: localDefs.size };
}

// Parse a restricted TOML literal value (no multiline strings, no path strings, no arbitrary tables).
function parseRestrictedTomlValue(raw, allowInlineTable = false) {
  const s = raw.trim();
  if (!s) throw makeError("invalid_extra_toml", "Empty TOML value in extraToml.");
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) throw makeError("invalid_extra_toml", "Non-finite number in extraToml.");
    return n;
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    let val;
    try {
      val = JSON.parse(s);
    } catch {
      throw makeError("invalid_extra_toml", "Invalid quoted string in extraToml.");
    }
    if (typeof val !== "string" || val.length > 200 || /[\/\\~]|\.\.|:\/\/|[\x00-\x1f\x7f]/.test(val)) {
      throw makeError("unsafe_extra_toml", "Disallowed string value in extraToml.");
    }
    return val;
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let cur = "";
    let inStr = false;
    let esc = false;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (inStr) {
        cur += c;
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
        cur += c;
      } else if (c === ",") {
        if (cur.trim()) items.push(parseRestrictedTomlValue(cur, false));
        cur = "";
      } else {
        cur += c;
      }
    }
    if (inStr) throw makeError("invalid_extra_toml", "Unterminated array string in extraToml.");
    if (cur.trim()) items.push(parseRestrictedTomlValue(cur, false));
    if (items.length > 64) throw makeError("invalid_extra_toml", "Array too large in extraToml.");
    return items;
  }
  if (allowInlineTable && s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    const out = Object.create(null);
    if (!inner) return out;
    const parts = [];
    let cur = "";
    let inStr = false;
    let esc = false;
    for (let i = 0; i < inner.length; i++) {
      const c = inner[i];
      if (inStr) {
        cur += c;
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
        cur += c;
      } else if (c === ",") {
        if (cur.trim()) parts.push(cur.trim());
        cur = "";
      } else {
        cur += c;
      }
    }
    if (inStr) throw makeError("invalid_extra_toml", "Unterminated inline table in extraToml.");
    if (cur.trim()) parts.push(cur.trim());
    for (const pair of parts) {
      const eq = pair.indexOf("=");
      if (eq <= 0) throw makeError("invalid_extra_toml", "Invalid inline table entry in extraToml.");
      const k = pair.slice(0, eq).trim();
      if (!ALLOWED_DRIVEN_KEYS.has(k)) {
        throw makeError("unsafe_extra_toml", `Unsupported inline table key "${k}" in extraToml.`);
      }
      out[k] = parseRestrictedTomlValue(pair.slice(eq + 1), false);
    }
    return out;
  }
  throw makeError("unsafe_extra_toml", `Unsupported TOML value syntax in extraToml: ${s.slice(0, 40)}`);
}

function stripTomlComment(line) {
  let inStr = false;
  let esc = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
    } else if (c === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

// Strict structural validator for `studio.model.json.extraToml`.
// Only permits `[[joints]]`, `[[sequences]]`, `[[sequences.steps]]`, and `[[constraints]]`
// with exact per-table key allowlists — never `[meta]`, `[build]`, `[[parts]]`, `[sim]`, or paths.
export function vetExtraToml(extraToml, { hasStructuredJoints = false } = {}) {
  if (extraToml == null) return { text: null, joints: [], sequences: 0, constraints: 0 };
  if (typeof extraToml !== "string") {
    throw makeError("invalid_extra_toml", "studio.model.json extraToml must be a string.");
  }
  if (!extraToml.trim()) return { text: null, joints: [], sequences: 0, constraints: 0 };
  if (extraToml.length > EXTRA_TOML_MAX_BYTES) {
    throw makeError("invalid_extra_toml", "studio.model.json extraToml exceeds 64 KiB.");
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(extraToml) || /"""|'''/.test(extraToml)) {
    throw makeError("unsafe_extra_toml", "Disallowed control characters or multiline strings in extraToml.");
  }

  let currentTable = null;
  let currentEntry = null;
  const parsedJoints = [];
  let sequenceCount = 0;
  let stepCount = 0;
  let constraintCount = 0;

  for (const rawLine of extraToml.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (line.startsWith("[")) {
      const m = /^\[\[\s*([a-zA-Z0-9_.]+)\s*\]\]$/.exec(line);
      if (!m || !Object.hasOwn(EXTRA_TOML_TABLE_KEYS, m[1])) {
        throw makeError(
          "forbidden_extra_toml_table",
          `Disallowed table "${line}" in studio.model.json extraToml. Only [[joints]], [[sequences]], [[sequences.steps]], and [[constraints]] are permitted.`
        );
      }
      currentTable = m[1];
      if (currentTable === "joints") {
        if (hasStructuredJoints) {
          throw makeError("duplicate_joint_source", "studio.model.json cannot define both joints and extraToml [[joints]].");
        }
        if (parsedJoints.length >= 16) throw makeError("invalid_extra_toml", "Too many [[joints]] in extraToml.");
        currentEntry = Object.create(null);
        parsedJoints.push(currentEntry);
      } else if (currentTable === "sequences") {
        if (++sequenceCount > 16) throw makeError("invalid_extra_toml", "Too many [[sequences]] in extraToml.");
        currentEntry = Object.create(null);
      } else if (currentTable === "sequences.steps") {
        if (sequenceCount === 0) throw makeError("invalid_extra_toml", "[[sequences.steps]] requires a parent [[sequences]].");
        if (++stepCount > 128) throw makeError("invalid_extra_toml", "Too many [[sequences.steps]] in extraToml.");
        currentEntry = Object.create(null);
      } else if (currentTable === "constraints") {
        if (++constraintCount > 64) throw makeError("invalid_extra_toml", "Too many [[constraints]] in extraToml.");
        currentEntry = Object.create(null);
      }
      continue;
    }

    if (!currentTable) {
      throw makeError("forbidden_extra_toml_table", "Key-value pairs in extraToml must belong to an allowed [[table]].");
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      throw makeError("invalid_extra_toml", `Malformed TOML line in extraToml: ${line.slice(0, 60)}`);
    }
    const key = line.slice(0, eq).trim();
    const allowedKeys = EXTRA_TOML_TABLE_KEYS[currentTable];
    if (!allowedKeys.has(key)) {
      throw makeError("unsafe_extra_toml", `Disallowed key "${key}" in extraToml [[${currentTable}]].`);
    }
    if (Object.hasOwn(currentEntry, key)) {
      throw makeError("invalid_extra_toml", `Duplicate key "${key}" in extraToml [[${currentTable}]].`);
    }
    const val = parseRestrictedTomlValue(line.slice(eq + 1), currentTable === "joints" && key === "driven_by");
    currentEntry[key] = val;
  }

  try {
    checkSource("extra.bp.toml", extraToml);
  } catch (err) {
    throw makeError("unsafe_extra_toml", err.message);
  }

  return {
    text: extraToml.trim(),
    joints: parsedJoints,
    sequences: sequenceCount,
    constraints: constraintCount,
  };
}

// Validate `studio.model.json` strictly (measured mode only; fail closed on `manual: true`).
import {validateBodies} from "./body-motion.mjs";
export function vetStudioModel(bytes) {
  const { obj } = parseJsonObjectStrict(bytes, MODEL_MAX_BYTES, "studio.model.json");
  if (obj.manual === true) {
    throw makeError(
      "manual_studio_unsupported",
      "This design uses manual hand-authored blueprints (studio.model.json manual=true) and cannot be safely regenerated into an editable local copy."
    );
  }
  const allowedTop = new Set(["parts", "joints", "sequences", "bodies", "extraToml"]);
  for (const key of Object.keys(obj)) {
    if (!allowedTop.has(key)) {
      throw makeError("invalid_studio_model", `Unsupported key "${key}" in studio.model.json.`);
    }
  }
  const cleanParts = Object.create(null);
  if (obj.parts !== undefined) {
    if (!isPlainObject(obj.parts)) {
      throw makeError("invalid_studio_model", "studio.model.json parts must be an object.");
    }
    const entries = Object.entries(obj.parts);
    if (entries.length > MAX_PARTS) {
      throw makeError("invalid_studio_model", `studio.model.json exceeds ${MAX_PARTS} parts.`);
    }
    const allowedPartKeys = new Set(["label", "layer", "role", "shape", "material_class"]);
    for (const [id, spec] of entries) {
      if (!IDENT_RE.test(id) || !isPlainObject(spec)) {
        throw makeError("invalid_studio_model", `Invalid part specification "${id}" in studio.model.json.`);
      }
      const clean = Object.create(null);
      for (const [k, v] of Object.entries(spec)) {
        if (!allowedPartKeys.has(k) || typeof v !== "string") {
          throw makeError("invalid_studio_model", `Unsupported part field "${k}" on "${id}".`);
        }
        if (k === "role" && !VALID_PART_ROLES.has(v)) {
          throw makeError("invalid_studio_model", `Invalid part role "${v}" on "${id}".`);
        }
        if (k === "shape" && !VALID_PART_SHAPES.has(v)) {
          throw makeError("invalid_studio_model", `Invalid part shape "${v}" on "${id}".`);
        }
        if (k === "material_class" && !VALID_MATERIAL_CLASSES.has(v)) {
          throw makeError("invalid_studio_model", `Invalid material_class "${v}" on "${id}".`);
        }
        if ((k === "label" || k === "layer") && (v.length > 96 || /[\/\\~]|[\x00-\x1f\x7f]/.test(v))) {
          throw makeError("invalid_studio_model", `Invalid ${k} value on "${id}".`);
        }
        clean[k] = v;
      }
      cleanParts[id] = clean;
    }
  }

  let structuredJoints = null;
  if (obj.joints !== undefined) {
    if (!Array.isArray(obj.joints)) {
      throw makeError("invalid_studio_model", "studio.model.json joints must be an array.");
    }
    if (obj.joints.length > MAX_PARTS) {
      throw makeError("invalid_studio_model", "Too many joint definitions for a local copy.");
    }
    structuredJoints = obj.joints;
  }

  const extra = vetExtraToml(obj.extraToml, {
    hasStructuredJoints: Boolean(structuredJoints && structuredJoints.length),
  });

  // Pre-validate structured joints if parts map is populated (re-validated against actual Sculta solids later!)
  if (structuredJoints?.length && Object.keys(cleanParts).length) {
    try {
      validateJointSpecs(structuredJoints, new Set(Object.keys(cleanParts)), { maxJoints: MAX_PARTS });
    } catch (err) {
      throw makeError("invalid_studio_joints", err.message);
    }
  }

  if(obj.sequences!==undefined) {
    if(extra.sequences || !Array.isArray(obj.sequences))
      throw makeError("invalid_studio_sequences","Choose one format for motion sequences.");
    try{
      const labels=new Set([...Object.keys(cleanParts),...(structuredJoints||[]).flatMap(j=>j?.part_ids||[])]);
      const joints=validateJointSpecs(structuredJoints||[],labels.size?labels:null,{maxJoints:MAX_PARTS});
      validateSequenceSpecs(obj.sequences,joints);
    }catch(err){ throw makeError("invalid_studio_sequences",err.message); }
  }

  try{validateBodies(obj.bodies,null,structuredJoints||[])}catch(err){throw makeError("invalid_studio_bodies",err.message)}
  return {
    ...(obj.bodies ? {bodies:obj.bodies} : {}),
    sequences:obj.sequences,
    parts: cleanParts,
    joints: structuredJoints,
    extraToml: extra.text,
    extraJoints: extra.joints,
    sequenceCount: extra.sequences+(obj.sequences?.length||0),
    constraintCount: extra.constraints,
  };
}

// Validate `studio.art.json` strictly (same vector path grammar as agent-source.mjs:renderArt).
export function vetStudioArt(bytes) {
  const { obj } = parseJsonObjectStrict(bytes, ART_MAX_BYTES, "studio.art.json");
  const entries = Object.entries(obj);
  if (entries.length > 16) {
    throw makeError("invalid_studio_art", "studio.art.json supports at most 16 artwork maps.");
  }
  const clean = Object.create(null);
  for (const [rel, shapes] of entries) {
    if (!SAFE_DECAL_RE.test(rel) && !SAFE_MATERIAL_FILE_RE.test(rel)) {
      throw makeError("invalid_studio_art", `Unsupported artwork path "${rel}" in studio.art.json.`);
    }
    if (!Array.isArray(shapes) || shapes.length > 500) {
      throw makeError("invalid_studio_art", `Artwork "${rel}" must be an array of at most 500 paths.`);
    }
    const outShapes = [];
    for (const tuple of shapes) {
      if (!Array.isArray(tuple) || tuple.length < 2 || tuple.length > 3) {
        throw makeError("invalid_studio_art", `Invalid shape tuple in "${rel}".`);
      }
      const [colour, d, rawWidth] = tuple;
      const width =
        typeof rawWidth === "string" && /^\d{1,4}(?:\.\d+)?$/.test(rawWidth) ? Number(rawWidth) : rawWidth;
      if (
        typeof colour !== "string" ||
        !HEX_COLOR_RE.test(colour) ||
        typeof d !== "string" ||
        !d.length ||
        d.length > 18000 ||
        !SVG_PATH_RE.test(d) ||
        (width != null && (typeof width !== "number" || !Number.isFinite(width) || width < 0 || width > 1000))
      ) {
        throw makeError("invalid_studio_art", `Invalid vector path entry in "${rel}".`);
      }
      outShapes.push(width == null ? [colour, d] : [colour, d, width]);
    }
    clean[rel] = outShapes;
  }
  return clean;
}

// Validate `studio.surfaces.json` strictly (only bundled procedural presets or hash-verified ref crops).
export function vetStudioSurfaces(bytes, orderedRefs, refBytesByPath, files=new Map()) {
  const { obj } = parseJsonObjectStrict(bytes, SURFACES_MAX_BYTES, "studio.surfaces.json");
  const entries = Object.entries(obj);
  if (entries.length > 12) {
    throw makeError("invalid_studio_surfaces", "studio.surfaces.json supports at most 12 surfaces.");
  }
  const procedural = [];
  const photoDecals = [];
  const missingPhotoRefs = [];
  const backedPaths = new Set();

  for (const [target, spec] of entries) {
    if (!isPlainObject(spec)) {
      throw makeError("invalid_studio_surfaces", `Surface "${target}" must be an object.`);
    }
    if (SAFE_MATERIAL_DIR_RE.test(target)) {
      const { preset, seed = 11 } = spec;
      if (
        typeof preset !== "string" ||
        !MATERIAL_PRESETS.includes(preset) ||
        !Number.isInteger(seed) ||
        seed < 0 ||
        seed > 2147483647
      ) {
        throw makeError("invalid_studio_surfaces", `Surface "${target}" uses an unknown preset or invalid seed.`);
      }
      procedural.push({ target, preset, seed });
      for (const map of PLATE_MAP_NAMES) backedPaths.add(`${target}/${map}`);
      continue;
    }
    if (SAFE_DECAL_RE.test(target)) {
      const { photo, crop, shape = "rect", sourceHash } = spec;
      // A photo is optional when the sender included the actual rendered
      // print. A hash binds these bytes to a recipe, not to a trusted author.
      const preservePrint=(source={})=>{
        const tile=files.get(target);
        if(!tile || tile.length<33 || tile.length>4*1024*1024 ||
           spec.hashes?.[0]!==sha256(tile) || !hasValidImageMagic(target,tile) ||
           tile.readUInt32BE(16)!==768 || tile.readUInt32BE(20)!==768 ||
           tile[24]!==8 || tile[25]!==6)return false;
        photoDecals.push({target,stamp:tile,...source});
        backedPaths.add(target);
        return true;
      };
      if(spec.stamp===true){
        if(!preservePrint())throw makeError("invalid_print","The original painted print is missing or changed.");
        continue;
      }
      if (
        !Number.isInteger(photo) ||
        photo < 1 ||
        photo > MAX_REFS ||
        !["rect", "circle"].includes(shape) ||
        !Array.isArray(crop) ||
        crop.length !== 4 ||
        !crop.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1) ||
        crop[0] >= crop[2] ||
        crop[1] >= crop[3]
      ) {
        throw makeError("invalid_studio_surfaces", `Photo decal "${target}" has invalid photo index, crop, or shape.`);
      }
      if (typeof sourceHash !== "string" || !HEX64_RE.test(sourceHash)) {
        throw makeError(
          "missing_photo_hash",
          `Photo decal "${target}" is missing a verifiable SHA-256 sourceHash.`
        );
      }
      const refPath = orderedRefs[photo - 1];
      if (!refPath || !refBytesByPath.has(refPath)) {
        if(!orderedRefs.length && preservePrint())continue;
        missingPhotoRefs.push({target,photo});
      } else {
        const actualHash = sha256(refBytesByPath.get(refPath));
        if (actualHash !== sourceHash) {
          throw makeError(
            "archive_ref_hash_mismatch",
            `Reference photo for "${target}" (${refPath}) does not match its recorded sourceHash.`
          );
        }
      }
      // Keep the rendered print stable over successive transfers. Resampling
      // the sanitized JPEG on every handoff would compound compression loss.
      if(refPath && preservePrint({photo,refPath,crop,shape,sourceHash}))continue;
      photoDecals.push({ target, photo, refPath: refPath || null, crop, shape, sourceHash });
      backedPaths.add(target);
      continue;
    }
    throw makeError("invalid_studio_surfaces", `Unsupported surface target "${target}".`);
  }

  return { procedural, photoDecals, missingPhotoRefs, backedPaths };
}

// Validate `bake_config.json` strictly and verify complete asset-reference closure
// against the declaratively regenerated plates & decals.
export function vetBakeConfig(bytes, { declaredPlates, declaredDecals }) {
  const { text, obj } = parseJsonObjectStrict(bytes, BAKE_MAX_BYTES, "bake_config.json");
  try {
    checkSource("bake_config.json", text);
  } catch (err) {
    throw makeError("unsafe_bake_config", err.message);
  }

  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_BAKE_KEY_RE.test(key) || !ALLOWED_BAKE_TOP_KEYS.has(key)) {
      throw makeError("unsafe_bake_config", `Disallowed top-level key "${key}" in bake_config.json.`);
    }
  }

  for (const dimKey of ["resolution", "size", "res"]) {
    if (obj[dimKey] !== undefined) {
      if (!Number.isInteger(obj[dimKey]) || obj[dimKey] < 64 || obj[dimKey] > 4096) {
        throw makeError("invalid_bake_config", `bake_config.json ${dimKey} must be an integer in [64, 4096].`);
      }
    }
  }
  if (obj.ao_samples !== undefined && (!Number.isInteger(obj.ao_samples) || obj.ao_samples < 1 || obj.ao_samples > 64)) {
    throw makeError("invalid_bake_config", "bake_config.json ao_samples must be in [1, 64].");
  }
  if (obj.ao_dirs !== undefined && (!Number.isInteger(obj.ao_dirs) || obj.ao_dirs < 1 || obj.ao_dirs > 64)) {
    throw makeError("invalid_bake_config", "bake_config.json ao_dirs must be in [1, 64].");
  }
  if (obj.ao_sm_res !== undefined && (!Number.isInteger(obj.ao_sm_res) || obj.ao_sm_res < 64 || obj.ao_sm_res > 2048)) {
    throw makeError("invalid_bake_config", "bake_config.json ao_sm_res must be in [64, 2048].");
  }

  // Deep-scan for forbidden keys or unvetted path strings anywhere in bake_config.json
  const scanNode = (node, contextPath, depth = 0) => {
    if (depth > 20) throw makeError("invalid_bake_config", "bake_config.json nesting too deep.");
    if (Array.isArray(node)) {
      node.forEach((item, idx) => scanNode(item, `${contextPath}[${idx}]`, depth + 1));
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      // part_styles maps part identifiers (including e.g. chair_shell)
      // to named styles. These keys aren't operations or texture slots.
      if (contextPath === "part_styles" && /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(k)
          && typeof v === "string" && Object.hasOwn(obj.styles ?? {}, v)
          && !["__proto__", "prototype", "constructor"].includes(k)) continue;
      if (FORBIDDEN_BAKE_KEY_RE.test(k)) {
        throw makeError("unsafe_bake_config", `Forbidden key "${k}" at ${contextPath} in bake_config.json.`);
      }
      const nextCtx = contextPath ? `${contextPath}.${k}` : k;
      if (k === "plate") {
        if (!isPlainObject(v) || typeof v.dir !== "string" || (!BUILTIN_PLATE_RE.test(v.dir) && !declaredPlates.has(v.dir))) {
          throw makeError(
            "undeclared_bake_plate",
            `bake_config.json ${nextCtx}.dir ("${String(v?.dir ?? v)}") must reference a builtin:* plate or a procedural plate in studio.surfaces.json.`
          );
        }
        // Scan plate siblings while permitting verified `dir`
        for (const [pk, pv] of Object.entries(v)) {
          if (pk === "dir") continue;
          if (FORBIDDEN_BAKE_KEY_RE.test(pk) || RAW_TEXTURE_KEY_RE.test(pk)) {
            throw makeError("unsafe_bake_config", `Disallowed plate key "${pk}" at ${nextCtx}.`);
          }
          scanNode(pv, `${nextCtx}.${pk}`, depth + 1);
        }
        continue;
      }
      if (RAW_TEXTURE_KEY_RE.test(k)) {
        // Decal projection frames carry numeric normal=[nx,ny,nz] vectors (not texture paths).
        const isDecalNormalVec =
          /^decals\[\d+\]$/.test(contextPath) &&
          k === "normal" &&
          Array.isArray(v) &&
          v.length === 3 &&
          v.every((n) => typeof n === "number" && Number.isFinite(n));
        if (isDecalNormalVec) continue;
        // Only decals[i].map is allowed as an image path, and only when backed by studio.art/surfaces.json
        const isDecalMap = /^decals\[\d+\]$/.test(contextPath) && k === "map";
        if (!isDecalMap || typeof v !== "string" || !declaredDecals.has(v)) {
          throw makeError(
            "undeclared_bake_decal",
            `bake_config.json ${nextCtx} ("${String(v)}") must reference an asset generated by studio.art.json or studio.surfaces.json.`
          );
        }
        continue;
      }
      scanNode(v, nextCtx, depth + 1);
    }
  };
  scanNode(obj, "");

  if (obj.decals !== undefined) {
    if (!Array.isArray(obj.decals) || obj.decals.length > MAX_DECALS) {
      throw makeError("invalid_bake_config", `bake_config.json supports at most ${MAX_DECALS} decals.`);
    }
    for (let i = 0; i < obj.decals.length; i++) {
      const d = obj.decals[i];
      if (!isPlainObject(d) || typeof d.map !== "string" || !declaredDecals.has(d.map)) {
        throw makeError(
          "undeclared_bake_decal",
          `bake_config.json decals[${i}].map must reference a decal declared in studio.art.json or studio.surfaces.json.`
        );
      }
    }
  }

  return obj;
}

// Inspect imported `root.bp.toml` ONLY to fail closed on hostile directives/native extensions
// and safely read a user-edited positive `[vars] S` scale factor + `[meta] name`.
// Imported `root.bp.toml` is NEVER copied to the detached project.
function inspectImportedRootToml(bytes) {
  const text = decodeUtf8Strict(bytes, 2 * 1024 * 1024, "root.bp.toml");
  const forbiddenPatterns = [
    [/^\s*(?:decal_script|post_bake_script|baker_script|ecad_runner)\s*=/im, "External build script hooks in root.bp.toml are not supported for standalone reopen."],
    [/^\s*emit_ecad\s*=\s*true\b/im, "ECAD build targets cannot be reopened via Studio measured copy."],
    [/^\s*geometry_libraries\s*=/im, "External geometry_libraries are not supported for standalone Studio reopen."],
    [/^\s*(?:sub_blueprint|sub_glb|ecad_source|firmware)\s*=/im, "Sub-blueprints, external GLBs, ECAD sources, and firmware bindings are not supported for standalone reopen."],
    [/^\s*evidence\s*=/im, "Evidence-bound exact replicas cannot be detached into an uncertified editable copy."],
  ];
  for (const [re, message] of forbiddenPatterns) {
    if (re.test(text)) {
      throw makeError("unsupported_blueprint_directive", message);
    }
  }

  let scale = 1;
  let metaName = null;
  let section = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const header = /^\[{1,2}\s*([a-zA-Z0-9_.-]+)\s*\]{1,2}$/.exec(line);
    if (header) {
      section = header[1];
      continue;
    }
    if (section === "vars") {
      const m = /^S\s*=\s*([0-9]+(?:\.[0-9]+)?(?:e[+-]?[0-9]+)?)$/i.exec(line);
      if (m) {
        const val = Number(m[1]);
        if (Number.isFinite(val) && val >= 0.05 && val <= 20) scale = val;
      }
    } else if (section === "meta") {
      const m = /^name\s*=\s*("(?:[^"\\]|\\.)*")$/.exec(line);
      if (m) {
        try {
          metaName = sanitizeLabel(JSON.parse(m[1]), "");
        } catch {
          metaName = null;
        }
      }
    }
  }
  return { scale, metaName };
}

function sanitizeReferenceIntent(bytes, validRefFiles) {
  const { obj } = parseJsonObjectStrict(bytes, INTENT_MAX_BYTES, "reference-intent.json");
  if (obj.objective === "exact_replica") {
    throw makeError(
      "exact_replica_unsupported",
      "Exact-replica projects require certified evidence bindings and cannot be reopened as detached Studio copies."
    );
  }
  const cleanObjective = ["original_design", "family_relative"].includes(obj.objective)
    ? obj.objective
    : "original_design";
  const allowedPurposes = new Set(["visualization", "print", "game", "mechanical", "general", ""]);
  let cleanScope;
  if (isPlainObject(obj.designScope)) {
    const s = obj.designScope;
    cleanScope = {
      photoTarget: typeof s.photoTarget === "string" ? s.photoTarget.slice(0, 32) : "unknown",
      detail: typeof s.detail === "string" ? s.detail.slice(0, 32) : "standard",
      purpose: typeof s.purpose === "string" && allowedPurposes.has(s.purpose) ? s.purpose : "visualization",
      scale: ["relative", "measured"].includes(s.scale) ? s.scale : "relative",
      measurement: typeof s.measurement === "string" ? s.measurement.slice(0, 32) : "",
      length: typeof s.length === "string" ? s.length.slice(0, 32) : "",
      unit: ["mm", "cm", "m", "in"].includes(s.unit) ? s.unit : "mm",
      motion: ["fixed", "movable"].includes(s.motion) ? s.motion : "fixed",
      movingParts: typeof s.movingParts === "string" ? s.movingParts.slice(0, 500) : "",
      cutaway: Boolean(s.cutaway),
      finish: typeof s.finish === "string" ? s.finish.slice(0, 32) : "clean",
      keep: typeof s.keep === "string" ? s.keep.slice(0, 300) : "",
      ignore: typeof s.ignore === "string" ? s.ignore.slice(0, 300) : "",
    };
  }

  let cleanIntake;
  if (isPlainObject(obj.intake)) {
    cleanIntake = {
      idea: typeof obj.intake.idea === "string" ? obj.intake.idea.slice(0, 2000) : "",
      // Never carry sender memory IDs from an imported archive into the local Design Brain!
      memory: [],
    };
  }

  // Keep reference metadata strictly for refs that actually exist in the archive, preserving photo order.
  const orderedRefNames = [];
  const cleanReferences = [];
  const seen = new Set();
  if (Array.isArray(obj.references)) {
    for (const r of obj.references.slice(0, MAX_REFS)) {
      if (!isPlainObject(r) || typeof r.file !== "string") continue;
      const rel = "refs/" + r.file;
      if (!SAFE_REF_RE.test(rel) || !validRefFiles.has(rel) || seen.has(rel)) continue;
      seen.add(rel);
      orderedRefNames.push(rel);
      cleanReferences.push({
        file: r.file,
        sha256: typeof r.sha256 === "string" && HEX64_RE.test(r.sha256) ? r.sha256 : undefined,
        subject: typeof r.subject === "string" ? r.subject.slice(0, 120) : "",
        view: typeof r.view === "string" ? r.view.slice(0, 40) : "unknown",
      });
    }
  }

  // Explicitly strip `spaceProject` and force `discover: false` (no automatic sharing/discovery!).
  const sanitized = {
    schema: "bluedraft.brief.v1",
    objective: cleanObjective,
    discover: false,
    ...(cleanScope ? { designScope: cleanScope } : {}),
    ...(cleanIntake ? { intake: cleanIntake } : {}),
    references: cleanReferences,
  };
  return { sanitized, orderedRefNames };
}

function analyzeManagedArchive(project, { store } = {}) {
  const { basePkg, effectivePkg, archivePath, realDir } = loadManagedArchiveSync(project, { store });

  if (effectivePkg.root !== "root.bp.toml") {
    throw makeError(
      "unsupported_root",
      `Unsupported root blueprint "${effectivePkg.root}". Only Studio measured root.bp.toml projects can be reopened.`
    );
  }

  const fileMap = new Map();
  for (const entry of effectivePkg.files) {
    fileMap.set(entry.path, Buffer.from(entry.data, "base64"));
  }

  // Fast fail-closed checks for unsupported archive classes
  if (effectivePkg.files.some((f) => f.path.startsWith("registry/"))) {
    throw makeError("registry_scene_unsupported", "Registry scenes are edited via Scene Layout, not object reopen.");
  }
  if (fileMap.has("evidence.json")) {
    throw makeError(
      "exact_replica_unsupported",
      "Evidence-bound exact replicas cannot be detached into an uncertified editable copy."
    );
  }
  if (effectivePkg.files.some((f) => f.path.startsWith("spatial/"))) {
    throw makeError(
      "spatial_capture_unsupported",
      "Spatial capture reconstructions cannot be detached via Studio measured reopen."
    );
  }
  if (!fileMap.has("studio.model.json") || !fileMap.has("root.sculta")) {
    throw makeError(
      "non_studio_archive",
      "This archive is not a Bluedraft Full Studio measured model (missing studio.model.json or root.sculta). Native multi-file blueprints fail closed for local execution."
    );
  }

  // Verify embedded finish if present (never copied into detached copy, but reject malformed archives)
  const finishEntry = embeddedFinish(effectivePkg);
  const finishPath = finishEntry?.path || null;

  // Inspect root.bp.toml for forbidden native hooks/directives and extract optional scale S
  const rootInfo = inspectImportedRootToml(fileMap.get("root.bp.toml"));

  // Validate Studio model & Sculta pure-geometry body
  const model = vetStudioModel(fileMap.get("studio.model.json"));
  const sculta = vetScultaSource(decodeUtf8Strict(fileMap.get("root.sculta"), SCULTA_MAX_CHARS + 65536, "root.sculta"));

  // Validate optional Look
  let look = null;
  if (fileMap.has(lookFile)) {
    const { obj } = parseJsonObjectStrict(fileMap.get(lookFile), 16384, lookFile);
    const checked = projectLook(obj);
    if (!checked) throw makeError("invalid_look", "Invalid look.bdlook.json in archive.");
    look = checked;
  }

  // Collect and validate refs/* (magic bytes + size + count)
  const refBytesByPath = new Map();
  const allRefPaths = [];
  for (const [rel, bytes] of fileMap.entries()) {
    if (!rel.startsWith("refs/")) continue;
    if (!SAFE_REF_RE.test(rel)) {
      throw makeError("unsupported_archive_file", `Unsafe reference path "${rel}" in archive.`);
    }
    if (bytes.length > REF_MAX_BYTES) {
      throw makeError("file_too_large", `Reference image "${rel}" exceeds 12 MiB.`);
    }
    if (!hasValidImageMagic(rel, bytes)) {
      throw makeError("invalid_ref_image", `Reference "${rel}" does not match valid image magic bytes.`);
    }
    refBytesByPath.set(rel, bytes);
    allRefPaths.push(rel);
  }
  if (allRefPaths.length > MAX_REFS) {
    throw makeError("too_many_refs", `Archive contains more than ${MAX_REFS} reference images.`);
  }

  // Sanitize optional reference-intent.json and determine canonical photo ordering (matching build-session.mjs)
  let intent = null;
  let orderedRefs = [...allRefPaths].sort();
  if (fileMap.has("reference-intent.json")) {
    const parsedIntent = sanitizeReferenceIntent(fileMap.get("reference-intent.json"), refBytesByPath);
    intent = parsedIntent.sanitized;
    const order = new Map(parsedIntent.orderedRefNames.map((rel, i) => [rel, i]));
    orderedRefs = [...allRefPaths].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
  }

  // Validate optional studio.art.json and studio.surfaces.json
  const art = fileMap.has("studio.art.json") ? vetStudioArt(fileMap.get("studio.art.json")) : null;
  const surfacesInfo = fileMap.has("studio.surfaces.json")
    ? vetStudioSurfaces(fileMap.get("studio.surfaces.json"), orderedRefs, refBytesByPath, fileMap)
    : { procedural: [], photoDecals: [], missingPhotoRefs: [], backedPaths: new Set() };

  if (surfacesInfo.missingPhotoRefs.length > 0) {
    const names = surfacesInfo.missingPhotoRefs.map((m) => m.target).join(", ");
    throw makeError(
      "missing_photo_refs",
      `This design uses photo-cropped decals (${names}), but the prints are missing or changed. Ask for a copy with reference photos included.`
    );
  }

  const declaredArtPaths = new Set(art ? Object.keys(art) : []);
  const declaredPlates = new Set(surfacesInfo.procedural.map((p) => p.target));
  const declaredDecals = new Set([
    ...declaredArtPaths,
    ...surfacesInfo.photoDecals.map((d) => d.target),
  ]);

  // Check for art/surface collision (matching agent-materials.mjs:100)
  for (const rel of declaredArtPaths) {
    if (surfacesInfo.backedPaths.has(rel)) {
      throw makeError("surface_art_conflict", `Path "${rel}" is declared in both studio.art.json and studio.surfaces.json.`);
    }
  }

  // Validate optional bake_config.json with full plate/decal closure
  const bakeConfig = fileMap.has("bake_config.json")
    ? vetBakeConfig(fileMap.get("bake_config.json"), { declaredPlates, declaredDecals })
    : null;

  // Validate knowledge/*.md and verify EVERY single file in the archive is accounted for!
  const knowledge = new Map();
  const backedBinaryPaths = new Set([...declaredArtPaths, ...surfacesInfo.backedPaths]);
  const allowedStaticFiles = new Set([
    "root.bp.toml",
    "root.sculta",
    "bake_config.json",
    "studio.model.json",
    "studio.art.json",
    "studio.surfaces.json",
    lookFile,
    "reference-intent.json",
  ]);
  if (finishPath) allowedStaticFiles.add(finishPath);

  for (const [rel, bytes] of fileMap.entries()) {
    if (allowedStaticFiles.has(rel)) continue;
    if (refBytesByPath.has(rel)) continue;
    if (SAFE_KNOWLEDGE_RE.test(rel)) {
      const text = decodeUtf8Strict(bytes, KNOWLEDGE_MAX_BYTES, rel);
      knowledge.set(rel, text);
      continue;
    }
    if (SAFE_DECAL_RE.test(rel) || SAFE_MATERIAL_FILE_RE.test(rel)) {
      if (!backedBinaryPaths.has(rel)) {
        throw makeError(
          "unbacked_binary_asset",
          `Archive contains binary asset "${rel}" with no declarative recipe in studio.art.json or studio.surfaces.json. Untrusted imported PNGs are rejected.`
        );
      }
      // Only a bounded stamp is decoded. No raw container is copied.
      continue;
    }
    throw makeError(
      "unsupported_archive_file",
      `Archive contains unsupported or unvetted file "${rel}". Fail closed to protect host execution.`
    );
  }
  if (knowledge.size > MAX_KNOWLEDGE) {
    throw makeError("too_many_knowledge_files", `Archive contains more than ${MAX_KNOWLEDGE} knowledge notes.`);
  }

  const suggestedName = sanitizeLabel(project.displayName || rootInfo.metaName || project.name, "Design Copy");

  return {
    basePkg,
    effectivePkg,
    archivePath,
    realDir,
    revision: effectivePkg.revision,
    sourceRevision: basePkg.revision,
    suggestedName,
    rootInfo,
    model,
    sculta,
    art,
    surfacesInfo,
    bakeConfig,
    look,
    intent,
    orderedRefs,
    refBytesByPath,
    knowledge,
  };
}

/**
 * Inspect whether a managed `.bdproject` import is eligible for standalone detached editing.
 * Guaranteed zero native code execution, zero subprocesses, and zero disk writes.
 */
export function inspectEditableCopy(project, options = {}) {
  try {
    const a = analyzeManagedArchive(project, options);
    return {
      eligible: true,
      kind: "studio_measured",
      revision: a.revision,
      sourceRevision: a.sourceRevision,
      suggestedName: a.suggestedName,
      summary: {
        partsDeclared: Object.keys(a.model.parts).length,
        jointsCount: (a.model.joints?.length || 0) + a.model.extraJoints.length,
        sequencesCount: a.model.sequenceCount,
        artMaps: a.art ? Object.keys(a.art).length : 0,
        proceduralPlates: a.surfacesInfo.procedural.length,
        photoDecals: a.surfacesInfo.photoDecals.length,
        stamps: a.surfacesInfo.photoDecals.filter(f=>f.stamp && !f.refPath).length,
        refsCount: a.orderedRefs.length,
        knowledgeCount: a.knowledge.size,
        hasLook: Boolean(a.look),
        preservedScale: a.rootInfo.scale,
      },
    };
  } catch (err) {
    return {
      eligible: false,
      kind: "unsupported",
      code: err.code || "unsupported_archive",
      reason: err.message || "This managed import cannot be reopened as a standalone editable copy.",
      status: err.status || 422,
    };
  }
}

function resolveHostBinary(explicitPath, name) {
  if (explicitPath) {
    if (typeof explicitPath !== "string" || !path.isAbsolute(explicitPath)) {
      throw makeError("invalid_tool_path", `Tool path for ${name} must be an absolute path.`, 500);
    }
    try {
      fs.accessSync(explicitPath, fs.constants.X_OK);
      if (fs.statSync(explicitPath).isFile()) return explicitPath;
    } catch {
      /* fall through */
    }
    throw makeError("missing_tool", `Configured ${name} helper is not executable.`, 500);
  }
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, exe);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* continue */
    }
  }
  throw makeError("missing_tool", `Required host helper "${name}" was not found on PATH.`, 500);
}

// Parse strictly bounded GLB returned by `sculta eval --no-fs --strict --scene`.
async function parseMeasuredGlbSolids(glbBytes) {
  if (glbBytes.length < 32 || glbBytes.length > 32 * 1024 * 1024) {
    throw makeError("invalid_measured_glb", "Measured Sculta GLB exceeded bounds or was truncated.");
  }
  if (glbBytes.readUInt32LE(0) !== 0x46546c67 || glbBytes.readUInt32LE(4) !== 2 || glbBytes.readUInt32LE(16) !== 0x4e4f534a) {
    throw makeError("invalid_measured_glb", "Measured Sculta output is not a valid glTF 2.0 binary.");
  }
  const jsonLen = glbBytes.readUInt32LE(12);
  if (20 + jsonLen > glbBytes.length) {
    throw makeError("invalid_measured_glb", "Truncated JSON chunk in measured Sculta GLB.");
  }
  let list;
  try {
    list = await measuredSolids(glbBytes);
  } catch {
    throw makeError("invalid_measured_scene", "Expected flat, distinct named Sculta solids with valid positions.");
  }
  if (!list.length || list.length > MAX_PARTS || new Set(list.map((p) => p.id)).size !== list.length) {
    throw makeError("invalid_measured_scene", "Measured Sculta scene must export 1..256 distinct named solids.");
  }
  return list;
}

// Re-encode an archive reference image through Sharp to strip EXIF/XMP/ICC/polyglot payloads.
async function reencodeRefImage(rel, bytes) {
  const { default: sharp } = await import("sharp");
  const ext = path.extname(rel).toLowerCase();
  const pipeline = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
  if (ext === ".png") return pipeline.png().toBuffer();
  if (ext === ".webp") return pipeline.webp({ quality: 95 }).toBuffer();
  return pipeline.jpeg({ quality: 95, mozjpeg: false }).toBuffer();
}

function validateExtraJointsAgainstMeasured(extraJoints, solidSet, maxEnvelopeSpan) {
  if (!extraJoints.length) return;
  const numericOnly = [];
  for (const j of extraJoints) {
    const parts = j.part_ids ?? j.parts;
    if (!Array.isArray(parts) || !parts.length) {
      throw makeError("invalid_extra_joints", `Joint "${j.id || "?"}" in extraToml must list moving part_ids.`);
    }
    for (const pid of parts) {
      if (typeof pid !== "string" || !solidSet.has(pid)) {
        throw makeError("invalid_extra_joints", `Joint "${j.id || "?"}" in extraToml references unknown part "${pid}".`);
      }
    }
    if (Array.isArray(j.obstacles)) {
      for (const oid of j.obstacles) {
        if (typeof oid !== "string" || !solidSet.has(oid)) {
          throw makeError("invalid_extra_joints", `Joint "${j.id || "?"}" obstacle references unknown part "${oid}".`);
        }
      }
    }
    if (
      Array.isArray(j.pivot) &&
      j.pivot.every((v) => typeof v === "number") &&
      Array.isArray(j.range) &&
      j.range.every((v) => typeof v === "number")
    ) {
      numericOnly.push(j);
    }
  }
  if (numericOnly.length === extraJoints.length) {
    try {
      validateJointSpecs(numericOnly, solidSet, { maxEnvelopeSpan, maxJoints: MAX_PARTS });
    } catch (err) {
      throw makeError("invalid_extra_joints", err.message);
    }
  }
}

function allocateDetachedId(realLiveDir, displayName) {
  const base = slugify(displayName || "design").slice(0, 40) || "design";
  for (let attempt = 0; attempt < 8; attempt++) {
    const id = `${base}-copy-${crypto.randomBytes(6).toString("hex")}`;
    const candidate = path.join(realLiveDir, id);
    if (!fs.lstatSync(candidate, { throwIfNoEntry: false })) {
      return { id, dir: candidate };
    }
  }
  throw makeError("id_allocation_failed", "Could not allocate a unique local project ID.", 500);
}

/**
 * Explicit host-only action: create a detached, standalone editable copy of a vetted managed
 * Studio `.bdproject` import under `liveDir`.
 *
 * Guarantees:
 * - Requires `consent === true` and `expectedRevision === currentRevision`.
 * - Leaves original managed `project.dir` and `<rev>.bdproject` byte-for-byte immutable.
 * - Regenerates `root.bp.toml`, vector decals, procedural material plates, photo decals,
 *   and metadata-stripped reference photos from declarative data.
 * - Runs `sculta` strictly with `--no-fs` in an isolated empty scratch dir with stripped env.
 * - The host can require a local verification build before the atomic rename. No agent or sharing.
 */
export async function createEditableCopy({
  project,
  liveDir,
  store,
  consent,
  expectedRevision,
  name,
  scultaBin,
  materialBin,
  toolRunner = runTool,
  verifyCopy,
  signal = new AbortController().signal,
} = {}) {
  if (consent !== true) {
    throw makeError(
      "consent_required",
      "Explicit host consent (consent: true) is required before creating a detached editable copy.",
      400
    );
  }
  if (typeof expectedRevision !== "string" || !HEX64_RE.test(expectedRevision)) {
    throw makeError(
      "expected_revision_required",
      "Provide the exact inspected archive revision (expectedRevision) to confirm what is being reopened.",
      400
    );
  }
  if (typeof liveDir !== "string" || !path.isAbsolute(liveDir)) {
    throw makeError("invalid_live_dir", "liveDir must be an absolute path.", 400);
  }

  signal.throwIfAborted();
  const analyzed = analyzeManagedArchive(project, { store });
  if (analyzed.revision !== expectedRevision) {
    throw makeError(
      "revision_mismatch",
      "The managed project changed after inspection. Re-inspect before creating an editable copy.",
      409
    );
  }

  fs.mkdirSync(liveDir, { recursive: true, mode: 0o700 });
  const realLiveDir = fs.realpathSync(liveDir);
  if (realLiveDir === analyzed.realDir || analyzed.realDir.startsWith(realLiveDir + path.sep)) {
    throw makeError("invalid_live_dir", "liveDir cannot contain the managed library directory.", 400);
  }
  if (store) {
    const realStore = fs.realpathSync(path.resolve(store));
    if (realLiveDir === realStore || realLiveDir.startsWith(path.join(realStore, "library") + path.sep)) {
      throw makeError("invalid_live_dir", "Detached editable copies must live outside the managed library.", 400);
    }
  }

  const displayName = sanitizeLabel(name || analyzed.suggestedName, "Design Copy");
  const { id, dir: finalDir } = allocateDetachedId(realLiveDir, displayName);
  if (path.dirname(finalDir) !== realLiveDir) {
    throw makeError("invalid_target", "Detached copy path escaped liveDir.", 400);
  }

  const scultaPath = resolveHostBinary(scultaBin, "sculta");
  const staging = fs.mkdtempSync(path.join(realLiveDir, ".reopen-"));
  const measureTmp = fs.mkdtempSync(path.join(os.tmpdir(), "bd-reopen-sculta-"));
  let committed = false;

  try {
    fs.chmodSync(staging, 0o700);
    fs.chmodSync(measureTmp, 0o700);

    // 1. Measure vetted pure-geometry `root.sculta` inside an isolated empty scratch dir with `--no-fs`!
    const scratchSculta = path.join(measureTmp, ".studio.sculta");
    const scratchGlb = path.join(measureTmp, ".studio.glb");
    fs.writeFileSync(scratchSculta, analyzed.sculta.body + "\n", { mode: 0o600, flag: "wx" });
    await toolRunner(
      scultaPath,
      ["eval", "--no-fs", "--strict", "--scene", "--out", ".studio.glb", ".studio.sculta"],
      measureTmp,
      signal,
      "",
      45_000,
      { PATH: "/usr/bin:/bin", HOME: measureTmp, TMPDIR: measureTmp, NO_COLOR: "1" }
    );
    signal.throwIfAborted();

    const glbStat = fs.lstatSync(scratchGlb, { throwIfNoEntry: false });
    if (!glbStat?.isFile() || glbStat.isSymbolicLink() || glbStat.size > 32 * 1024 * 1024) {
      throw makeError("invalid_measured_glb", "Sandboxed Sculta did not produce a valid measured GLB.", 500);
    }
    const solids = await parseMeasuredGlbSolids(fs.readFileSync(scratchGlb));
    const solidSet = new Set(solids.map((s) => s.id));
    const envelopeSize = [0, 1, 2].map((i) =>
      decimal(Math.max(...solids.map((p) => p.max[i])) - Math.min(...solids.map((p) => p.min[i])))
    );
    const maxSpan = Math.max(...envelopeSize);

    // 2. Validate structured joints & extraToml joints against actual measured solid IDs
    let normalizedJoints = [];
    if (analyzed.model.joints?.length) {
      try {
        normalizedJoints = validateJointSpecs(analyzed.model.joints, solidSet, {
          maxEnvelopeSpan: maxSpan,
          maxJoints: MAX_PARTS,
        });
      } catch (err) {
        throw makeError("invalid_studio_joints", err.message);
      }
    }
    validateExtraJointsAgainstMeasured(analyzed.model.extraJoints, solidSet, maxSpan);

    // 3. Re-encode reference photos cleanly (strips EXIF/XMP/ICC/polyglot data)
    const regeneratedRefs = [];
    const cleanRefBytesByPath = new Map();
    const cleanRefHashByFile = new Map();
    if (analyzed.orderedRefs.length) {
      fs.mkdirSync(path.join(staging, "refs"), { recursive: true, mode: 0o700 });
      for (const rel of analyzed.orderedRefs) {
        signal.throwIfAborted();
        const cleanBytes = await reencodeRefImage(rel, analyzed.refBytesByPath.get(rel));
        const dest = localFile(staging, rel);
        fs.writeFileSync(dest, cleanBytes, { mode: 0o600, flag: "wx" });
        cleanRefBytesByPath.set(rel, cleanBytes);
        cleanRefHashByFile.set(path.basename(rel), sha256(cleanBytes));
        regeneratedRefs.push(rel);
      }
    }

    // 4. Regenerate vector decals from `studio.art.json` (zero imported PNG bytes)
    let regeneratedArt = [];
    if (analyzed.art) {
      put(staging, "studio.art.json", JSON.stringify(analyzed.art, null, 2) + "\n");
      regeneratedArt = await renderArt(staging);
    }

    // 5. Regenerate procedural material plates (`bluedraft-material`) & photo decals (`sharp`)
    const regeneratedPlates = [];
    const regeneratedPhotoDecals = [];
    if (analyzed.surfacesInfo.procedural.length || analyzed.surfacesInfo.photoDecals.length) {
      const nextSurfaces = Object.create(null);
      for (const { target, preset, seed } of analyzed.surfacesInfo.procedural) {
        signal.throwIfAborted();
        const buffers = await maps(preset,seed,signal,false,resolveHostBinary(materialBin,"bluedraft-material"),toolRunner);
        const dir = localFile(staging, target);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        for (const [idx, mapName] of PLATE_MAP_NAMES.entries()) {
          fs.writeFileSync(localFile(staging, `${target}/${mapName}`), buffers[idx], { mode: 0o600, flag: "wx" });
        }
        const cleanSpec = { preset, seed };
        nextSurfaces[target] = {
          ...cleanSpec,
          key: sha256(JSON.stringify(cleanSpec)),
          hashes: buffers.map(sha256),
        };
        regeneratedPlates.push(target);
      }
      for (const { target, photo, refPath, crop, shape, stamp } of analyzed.surfacesInfo.photoDecals) {
        signal.throwIfAborted();
        if(stamp){
          // Decode and flatten to a single bounded, metadata-free RGBA image.
          // Never carry source PNG chunks, hidden colours or container data.
          const {default:sharp}=await import("sharp");
          const {data,info}=await sharp(stamp,{limitInputPixels:768*768}).toColourspace("srgb").ensureAlpha().raw().toBuffer({resolveWithObject:true});
          if(info.width!==768 || info.height!==768 || info.channels!==4)
            throw makeError("invalid_print","Check the resolution of the embedded artwork.");
          for(let i=0;i<data.length;i+=4)if(data[i+3]===0)data[i]=data[i+1]=data[i+2]=0;
          const clean=await sharp(data,{raw:{width:768,height:768,channels:4}}).png().toBuffer();
          const dest=localFile(staging,target);
          fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
          fs.writeFileSync(dest,clean,{mode:0o600,flag:"wx"});
          if(refPath) {
            const spec={photo,crop,shape,sourceHash:sha256(cleanRefBytesByPath.get(refPath))};
            nextSurfaces[target]={...spec,key:sha256(JSON.stringify(spec)),hashes:[sha256(clean)]};
          } else nextSurfaces[target]={stamp:true,hashes:[sha256(clean)]};
          regeneratedPhotoDecals.push(target);
          continue;
        }
        const cleanRefBytes = cleanRefBytesByPath.get(refPath);
        if (!cleanRefBytes) {
          throw makeError("missing_photo_refs", `Missing verified reference photo for ${target}.`);
        }
        const decalPng = await photoDecal(cleanRefBytes,crop,shape);
        const dest = localFile(staging, target);
        fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
        fs.writeFileSync(dest, decalPng, { mode: 0o600, flag: "wx" });
        const cleanSpec = { photo, crop, shape, sourceHash: sha256(cleanRefBytes) };
        nextSurfaces[target] = {
          ...cleanSpec,
          key: sha256(JSON.stringify(cleanSpec)),
          hashes: [sha256(decalPng)],
        };
        regeneratedPhotoDecals.push(target);
      }
      put(staging, "studio.surfaces.json", JSON.stringify(nextSurfaces, null, 2) + "\n");
    }

    // 6. Synthesize clean `root.bp.toml`, `root.sculta` (with canonical scale footer),
    //    `bake_config.json`, `studio.model.json`, `look.bdlook.json`, `reference-intent.json`,
    //    `knowledge/*.md`, and detached `bluedraft.meta.json`.
    const bakeConfig = analyzed.bakeConfig || { preset: "industrial_clean", resolution: 2048 };
    put(staging, "bake_config.json", JSON.stringify(bakeConfig, null, 2) + "\n");

    const canonicalModel = {
      parts: analyzed.model.parts,
      ...(analyzed.model.joints ? { joints: analyzed.model.joints } : {}),
      ...(analyzed.model.sequences ? { sequences: analyzed.model.sequences } : {}),
      ...(analyzed.model.bodies ? { bodies: analyzed.model.bodies } : {}),
      ...(analyzed.model.extraToml ? { extraToml: analyzed.model.extraToml } : {}),
    };
    put(staging, "studio.model.json", JSON.stringify(canonicalModel, null, 2) + "\n");

    writeMeasuredScene(staging, {
      root:"root.bp.toml", name:displayName, scope:analyzed.intent?.designScope
    },canonicalModel,analyzed.sculta.body,solids,analyzed.rootInfo.scale);

    if (analyzed.look) {
      fs.writeFileSync(localFile(staging, lookFile), JSON.stringify(analyzed.look, null, 2) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
    }

    if (analyzed.intent) {
      const updatedIntent = {
        ...analyzed.intent,
        discover: false,
        references: analyzed.intent.references.map((r) => ({
          ...r,
          sha256: cleanRefHashByFile.get(r.file) || r.sha256,
        })),
      };
      fs.writeFileSync(localFile(staging, "reference-intent.json"), JSON.stringify(updatedIntent, null, 2) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
    }

    const copiedKnowledge = [];
    if (analyzed.knowledge.size) {
      fs.mkdirSync(path.join(staging, "knowledge"), { recursive: true, mode: 0o700 });
      for (const [rel, text] of analyzed.knowledge.entries()) {
        fs.writeFileSync(localFile(staging, rel), text, { mode: 0o600, flag: "wx" });
        copiedKnowledge.push(rel);
      }
    }

    // Detached local metadata: NO iteration/historyRoot/originalId/spaceProject/sharing/live_stage.
    const meta = {
      displayName,
      workspace: "live",
      taxonomy: ["design"],
      order: 1,
      tags: [],
      pinned: false,
      notes: analyzed.intent?.intake?.idea ? sanitizeLabel(analyzed.intent.intake.idea, "").slice(0, 1000) : "",
    };
    fs.writeFileSync(localFile(staging, "bluedraft.meta.json"), JSON.stringify(meta, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });

    signal.throwIfAborted();
    const verified=await verifyCopy?.(staging,measureTmp,scultaPath,signal);
    signal.throwIfAborted();
    if(analyzeManagedArchive(project,{store}).revision!==expectedRevision)
      throw makeError("revision_mismatch","The import changed during the build. Review it again.",409);
    if(fs.existsSync(finalDir))throw makeError("already_exists","That project already exists. Choose a new name.",409);
    fs.renameSync(staging, finalDir);
    committed = true;

    return {
      id,
      dir: finalDir,
      displayName,
      root: "root.bp.toml",
      detached: true,
      verified,
      managed: false,
      runnerStarted: !!verifyCopy,
      shared: false,
      sourceProjectId: project.id || null,
      sourceRevision: analyzed.sourceRevision,
      confirmedRevision: analyzed.revision,
      regenerated: {
        blueprint: true,
        sculta: true,
        solidsCount: solids.length,
        art: regeneratedArt,
        proceduralPlates: regeneratedPlates,
        photoDecals: regeneratedPhotoDecals,
        refs: regeneratedRefs,
        knowledge: copiedKnowledge,
        look: Boolean(analyzed.look),
      },
    };
  } finally {
    fs.rmSync(measureTmp, { recursive: true, force: true });
    if (!committed) fs.rmSync(staging, { recursive: true, force: true });
  }
}
