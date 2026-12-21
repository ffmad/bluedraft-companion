// General-purpose, domain-agnostic free-space / orbital / multi-actor Metal 3 path-traced
// shot renderer for BlueDraft Companion, powered by resident `jolteon eval-worker` and
// `bluedraft sample`. Supports animated glTF clips, keyframed cameras, animated sun/practical
// lights, custom HDRIs, material optical refinements, deterministic starfield backdrops,
// and content-hashed per-frame incremental caching.
import { validateWindTrack, windPivotCount, windPivots } from "./wind-track.mjs";
import { normalizeCinema, directStage } from "./cine-plan.mjs";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import { inspectGlbMetadata } from "./sequence-reel.mjs";

const exec = promisify(execFile);
const DEFAULT_JOLTEON = process.env.JOLTEON_BIN || "jolteon";
const DEFAULT_BLUEDRAFT = process.env.BLUEDRAFT_BIN || "bluedraft";
const EXEC_LIMITS = { maxBuffer: 16 * 1024 * 1024, timeout: 600_000 };

const ALLOWED_ENGINES = new Set(["pt", "fast", "realtime"]);
const ALLOWED_TONES = new Set(["agx", "agx_punchy", "pbr_neutral", "aces", "filmic", "standard"]);
const ALLOWED_DENOISE = new Set(["atrous", "fast", "oidn", "off"]);
const ALLOWED_ENV_PRESETS = new Set([
  "studio_soft",
  "studio_3point",
  "product_dark_rim",
  "arch_overcast",
  "clear_day_sky",
  "golden_hour_sky",
  "sky",
]);
const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const UNSAFE_PARAM_RE = /[;\r\n]|import\s*\(|render\s*\(|env\s*\(|camera\s*\(|sun_light\s*\(|point_light\s*\(|area_light\s*\(/i;

function fail(msg, status = 400) {
  return Object.assign(Error(msg), { status });
}

function round(v, d = 6) {
  const m = 10 ** d;
  return Math.round(v * m) / m;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function stableStringify(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(stableStringify).join(",") + "]";
  const keys = Object.keys(v).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(v[k])).join(",") + "}";
}

function stableHash(v) {
  return crypto.createHash("sha256").update(stableStringify(v)).digest("hex");
}

async function sha256File(filePath) {
  const h = crypto.createHash("sha256");
  const fh = await fs.open(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(256 * 1024);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close();
  }
  return h.digest("hex");
}

function normalizeScalarTrack(raw, label, { defaultVal = 0, min = -Infinity, max = Infinity } = {}) {
  if (raw === undefined || raw === null) return [{ t: 0, v: defaultVal, ease: "smooth" }];
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < min || raw > max) {
      throw fail(`${label} must be a finite number in [${min}, ${max}]`);
    }
    return [{ t: 0, v: raw, ease: "smooth" }];
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw fail(`${label} must be a number or non-empty keyframe array`);
  }
  const keys = [];
  let prevT = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    const k = raw[i];
    let t;
    let v;
    let ease = "smooth";
    if (Array.isArray(k)) {
      if (k.length < 2 || k.length > 3) throw fail(`${label}[${i}] must be [timeS, value] or [timeS, value, ease]`);
      t = Number(k[0]);
      v = Number(k[1]);
      if (k[2] !== undefined) ease = String(k[2]);
    } else if (k && typeof k === "object") {
      t = Number(k.t);
      v = Number(k.v);
      if (k.ease !== undefined) ease = String(k.ease);
    } else {
      throw fail(`${label}[${i}] must be [timeS, value] or { t, v }`);
    }
    if (!Number.isFinite(t) || t < prevT) throw fail(`${label}[${i}] time must be finite and non-decreasing`);
    if (!Number.isFinite(v) || v < min || v > max) {
      throw fail(`${label}[${i}] value must be finite in [${min}, ${max}]`);
    }
    if (!["linear", "smooth", "catmull", "step"].includes(ease)) {
      throw fail(`${label}[${i}] ease must be linear|smooth|catmull|step`);
    }
    keys.push({ t, v, ease });
    prevT = t;
  }
  return keys;
}

function normalizeVecTrack(raw, dims, label, { defaultVal = null } = {}) {
  const def = defaultVal || Array(dims).fill(0);
  if (raw === undefined || raw === null) return [{ t: 0, v: [...def], ease: "smooth" }];
  if (Array.isArray(raw) && raw.length === dims && raw.every((n) => typeof n === "number" && Number.isFinite(n))) {
    return [{ t: 0, v: raw.map(Number), ease: "smooth" }];
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw fail(`${label} must be a ${dims}-number vector or non-empty keyframe array`);
  }
  const keys = [];
  let prevT = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    const k = raw[i];
    let t;
    let v;
    let ease = "smooth";
    if (Array.isArray(k)) {
      if (k.length < 2 || k.length > 3) throw fail(`${label}[${i}] must be [timeS, vec${dims}]`);
      t = Number(k[0]);
      v = k[1];
      if (k[2] !== undefined) ease = String(k[2]);
    } else if (k && typeof k === "object") {
      t = Number(k.t);
      v = k.v;
      if (k.ease !== undefined) ease = String(k.ease);
    } else {
      throw fail(`${label}[${i}] must be [timeS, vec${dims}] or { t, v }`);
    }
    if (!Number.isFinite(t) || t < prevT) throw fail(`${label}[${i}] time must be finite and non-decreasing`);
    if (!Array.isArray(v) || v.length !== dims || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw fail(`${label}[${i}] value must be a ${dims}-number vector`);
    }
    if (!["linear", "smooth", "catmull", "step"].includes(ease)) {
      throw fail(`${label}[${i}] ease must be linear|smooth|catmull|step`);
    }
    keys.push({ t, v: v.map(Number), ease });
    prevT = t;
  }
  return keys;
}

function catmullRom(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

export function sampleScalarTrack(keys, t) {
  if (!keys.length) return 0;
  if (keys.length === 1 || t <= keys[0].t) return keys[0].v;
  const last = keys.length - 1;
  if (t >= keys[last].t) return keys[last].v;
  let i = 0;
  while (i < last - 1 && keys[i + 1].t < t) i++;
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const span = k1.t - k0.t;
  if (!(span > 1e-9)) return k1.v;
  const u = clamp((t - k0.t) / span, 0, 1);
  const ease = k0.ease || "smooth";
  if (ease === "step") return k0.v;
  if (ease === "linear") return k0.v + (k1.v - k0.v) * u;
  if (ease === "catmull") {
    const p0 = keys[Math.max(0, i - 1)].v;
    const p3 = keys[Math.min(last, i + 2)].v;
    return catmullRom(p0, k0.v, k1.v, p3, u);
  }
  // Default smooth Hermite (C1, zero overshoot)
  const s = u * u * (3 - 2 * u);
  return k0.v + (k1.v - k0.v) * s;
}

export function sampleVecTrack(keys, t) {
  if (!keys.length) return [0, 0, 0];
  if (keys.length === 1 || t <= keys[0].t) return [...keys[0].v];
  const last = keys.length - 1;
  if (t >= keys[last].t) return [...keys[last].v];
  let i = 0;
  while (i < last - 1 && keys[i + 1].t < t) i++;
  const k0 = keys[i];
  const k1 = keys[i + 1];
  const span = k1.t - k0.t;
  if (!(span > 1e-9)) return [...k1.v];
  const u = clamp((t - k0.t) / span, 0, 1);
  const ease = k0.ease || "smooth";
  const dims = k0.v.length;
  const out = new Array(dims);
  if (ease === "step") {
    for (let d = 0; d < dims; d++) out[d] = k0.v[d];
    return out;
  }
  if (ease === "linear") {
    for (let d = 0; d < dims; d++) out[d] = k0.v[d] + (k1.v[d] - k0.v[d]) * u;
    return out;
  }
  if (ease === "catmull") {
    const p0 = keys[Math.max(0, i - 1)].v;
    const p3 = keys[Math.min(last, i + 2)].v;
    for (let d = 0; d < dims; d++) out[d] = catmullRom(p0[d], k0.v[d], k1.v[d], p3[d], u);
    return out;
  }
  const s = u * u * (3 - 2 * u);
  for (let d = 0; d < dims; d++) out[d] = k0.v[d] + (k1.v[d] - k0.v[d]) * s;
  return out;
}

/**
 * Validate and normalize a domain-agnostic `stage_shot` plan.
 */
export function validateStageShotPlan(raw, { defaultFps = 24, defaultSize = [1280, 720], label = "stage_shot" } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw fail(`${label} plan must be a JSON object`);
  }
  const allowedTop = new Set([
    "fps",
    "frames",
    "size",
    "engine",
    "spp",
    "tone",
    "denoise",
    "bloom",
    "dark_field",
    "seed",
    "ev",
    "env",
    "sun",
    "lights",
    "camera",
    "actors",
    "backdrop",
    "holds",
    "workers",
    "cinema",
  ]);
  for (const k of Object.keys(raw)) {
    if (!allowedTop.has(k)) throw fail(`Unknown ${label} plan key: ${k}`);
  }

  const fps = raw.fps !== undefined ? Number(raw.fps) : Number(defaultFps);
  if (!Number.isFinite(fps) || fps < 1 || fps > 120) throw fail(`${label} plan.fps must be in [1..120]`);
  const frames = Number(raw.frames);
  if (!Number.isInteger(frames) || frames < 1 || frames > 20000) {
    throw fail(`${label} plan.frames must be an integer in [1..20000]`);
  }
  const size = raw.size !== undefined ? raw.size : defaultSize;
  if (
    !Array.isArray(size) ||
    size.length !== 2 ||
    !size.every((n) => Number.isInteger(n) && n >= 64 && n <= 7680 && n % 2 === 0)
  ) {
    throw fail(`${label} plan.size must be [evenW, evenH] in [64..7680]`);
  }

  const engine = raw.engine !== undefined ? String(raw.engine) : "pt";
  if (!ALLOWED_ENGINES.has(engine)) throw fail(`${label} plan.engine must be pt|fast|realtime`);
  const spp = raw.spp !== undefined ? Number(raw.spp) : 16;
  if (!Number.isInteger(spp) || spp < 1 || spp > 4096) throw fail(`${label} plan.spp must be an integer in [1..4096]`);
  const tone = raw.tone !== undefined ? String(raw.tone) : "agx_punchy";
  if (!ALLOWED_TONES.has(tone)) throw fail(`${label} plan.tone is unsupported: ${tone}`);
  const denoise = raw.denoise !== undefined ? String(raw.denoise) : "atrous";
  if (!ALLOWED_DENOISE.has(denoise)) throw fail(`${label} plan.denoise must be atrous|fast|oidn|off`);
  const bloom = raw.bloom !== undefined ? Number(raw.bloom) : 0.012;
  if (!Number.isFinite(bloom) || bloom < 0 || bloom > 2) throw fail(`${label} plan.bloom must be in [0..2]`);
  const dark_field = raw.dark_field !== undefined ? Boolean(raw.dark_field) : true;
  const seed = raw.seed !== undefined ? Number(raw.seed) : 42;
  if (!Number.isInteger(seed) || seed < 0) throw fail(`${label} plan.seed must be a non-negative integer`);
  const workers = raw.workers !== undefined ? Number(raw.workers) : 1;
  if (!Number.isInteger(workers) || workers !== 1) {
    throw fail(`${label} plan.workers must be 1 (serialized Metal 3 GPU execution prevents concurrent tile contention)`);
  }

  const ev = normalizeScalarTrack(raw.ev, `${label}.ev`, { defaultVal: 0, min: -12, max: 12 });

  // Environment HDRI or preset
  let env = { preset: "studio_3point", path: null, ev: normalizeScalarTrack(0, `${label}.env.ev`), bg_ev: normalizeScalarTrack(-24, `${label}.env.bg_ev`), rot: normalizeScalarTrack(0, `${label}.env.rot`), bg_blur: normalizeScalarTrack(0, `${label}.env.bg_blur`) };
  if (raw.env !== undefined && raw.env !== null) {
    if (typeof raw.env !== "object" || Array.isArray(raw.env)) throw fail(`${label}.env must be an object`);
    const preset = raw.env.preset !== undefined && raw.env.preset !== null ? String(raw.env.preset) : null;
    const envPath = raw.env.path !== undefined && raw.env.path !== null ? String(raw.env.path) : null;
    if (preset && !ALLOWED_ENV_PRESETS.has(preset)) throw fail(`${label}.env.preset unsupported: ${preset}`);
    if (!preset && !envPath) throw fail(`${label}.env must set either preset or path`);
    env = {
      preset,
      path: envPath,
      ev: normalizeScalarTrack(raw.env.ev, `${label}.env.ev`, { defaultVal: 0, min: -24, max: 24 }),
      bg_ev: normalizeScalarTrack(raw.env.bg_ev, `${label}.env.bg_ev`, { defaultVal: -24, min: -48, max: 24 }),
      rot: normalizeScalarTrack(raw.env.rot, `${label}.env.rot`, { defaultVal: 0, min: -3600, max: 3600 }),
      bg_blur: normalizeScalarTrack(raw.env.bg_blur, `${label}.env.bg_blur`, { defaultVal: 0, min: 0, max: 1 }),
    };
  }

  // Optional directional sun light
  let sun = null;
  if (raw.sun !== undefined && raw.sun !== null) {
    if (typeof raw.sun !== "object" || Array.isArray(raw.sun)) throw fail(`${label}.sun must be an object`);
    sun = {
      az: normalizeScalarTrack(raw.sun.az, `${label}.sun.az`, { defaultVal: 35 }),
      el: normalizeScalarTrack(raw.sun.el, `${label}.sun.el`, { defaultVal: 42 }),
      power: normalizeScalarTrack(raw.sun.power, `${label}.sun.power`, { defaultVal: 12, min: 0, max: 1e6 }),
      temp: normalizeScalarTrack(raw.sun.temp, `${label}.sun.temp`, { defaultVal: 5500, min: 1000, max: 25000 }),
      angle: raw.sun.angle !== undefined ? Number(raw.sun.angle) : 0.53,
    };
    if (!Number.isFinite(sun.angle) || sun.angle <= 0 || sun.angle > 30) {
      throw fail(`${label}.sun.angle must be in (0..30] degrees`);
    }
  }

  // Optional practical point/area lights
  const lights = [];
  if (raw.lights !== undefined && raw.lights !== null) {
    if (!Array.isArray(raw.lights)) throw fail(`${label}.lights must be an array`);
    for (let i = 0; i < raw.lights.length; i++) {
      const l = raw.lights[i];
      if (!l || typeof l !== "object") throw fail(`${label}.lights[${i}] must be an object`);
      const id = String(l.id || `light_${i}`);
      if (!SAFE_IDENT.test(id)) throw fail(`${label}.lights[${i}].id invalid: ${id}`);
      const kind = String(l.kind || "point");
      if (!["point", "area"].includes(kind)) throw fail(`${label}.lights[${i}].kind must be point|area`);
      lights.push({
        id,
        kind,
        pos: normalizeVecTrack(l.pos, 3, `${label}.lights[${i}].pos`),
        power: normalizeScalarTrack(l.power, `${label}.lights[${i}].power`, { defaultVal: 50, min: 0, max: 1e7 }),
        color: l.color !== undefined ? normalizeVecTrack(l.color, 3, `${label}.lights[${i}].color`, { defaultVal: [1, 1, 1] }) : null,
        temp: l.temp !== undefined ? normalizeScalarTrack(l.temp, `${label}.lights[${i}].temp`, { defaultVal: 5600, min: 1000, max: 25000 }) : null,
        radius: l.radius !== undefined ? Number(l.radius) : 0.08,
        size: l.size !== undefined ? l.size : [1.0, 1.0],
      });
    }
  }

  // Camera
  if (!raw.camera || typeof raw.camera !== "object" || Array.isArray(raw.camera)) {
    throw fail(`${label}.camera is required`);
  }
  const camera = {
    pos: normalizeVecTrack(raw.camera.pos, 3, `${label}.camera.pos`, { defaultVal: [0, 0, 0] }),
    target: normalizeVecTrack(raw.camera.target, 3, `${label}.camera.target`, { defaultVal: [0, 1, 0] }),
    fov: normalizeScalarTrack(raw.camera.fov, `${label}.camera.fov`, { defaultVal: 28, min: 2, max: 150 }),
    roll: normalizeScalarTrack(raw.camera.roll, `${label}.camera.roll`, { defaultVal: 0, min: -720, max: 720 }),
    fstop: normalizeScalarTrack(raw.camera.fstop, `${label}.camera.fstop`, { defaultVal: 0, min: 0, max: 64 }),
    focus: normalizeScalarTrack(raw.camera.focus, `${label}.camera.focus`, { defaultVal: 10, min: 0.05, max: 1e5 }),
    shift: raw.camera.shift !== undefined ? normalizeVecTrack(raw.camera.shift, 2, `${label}.camera.shift`, { defaultVal: [0, 0] }) : null,
  };

  // Actors
  if (!Array.isArray(raw.actors) || raw.actors.length === 0) {
    throw fail(`${label}.actors must be a non-empty array`);
  }
  const seenActors = new Set();
  const actors = [];
  for (let i = 0; i < raw.actors.length; i++) {
    const a = raw.actors[i];
    if (!a || typeof a !== "object") throw fail(`${label}.actors[${i}] must be an object`);
    const id = String(a.id || "");
    if (!SAFE_IDENT.test(id)) throw fail(`${label}.actors[${i}].id must match ${SAFE_IDENT}`);
    if (seenActors.has(id)) throw fail(`Duplicate ${label} actor id: ${id}`);
    seenActors.add(id);
    if (typeof a.model !== "string" || !a.model.trim()) throw fail(`${label}.actors[${i}].model must be a path string`);

    const scaleRaw = a.scale === undefined || a.scale === null ? 1.0 : a.scale;
    const isScalarScale =
      typeof scaleRaw === "number" ||
      (Array.isArray(scaleRaw) &&
        scaleRaw.length > 0 &&
        ((Array.isArray(scaleRaw[0]) && typeof scaleRaw[0][1] === "number") ||
          (typeof scaleRaw[0] === "object" && !Array.isArray(scaleRaw[0]) && typeof scaleRaw[0]?.v === "number")));

    const scaleTrack = isScalarScale
      ? normalizeScalarTrack(scaleRaw, `${label}.actors[${i}].scale`, { defaultVal: 1.0, min: 1e-4, max: 1e5 }).map((k) => ({
          t: k.t,
          v: [k.v, k.v, k.v],
          ease: k.ease,
        }))
      : normalizeVecTrack(scaleRaw, 3, `${label}.actors[${i}].scale`, { defaultVal: [1, 1, 1] });

    const materials = [];
    if (Array.isArray(a.materials)) {
      for (let m = 0; m < a.materials.length; m++) {
        const mat = a.materials[m];
        if (!mat || typeof mat !== "object") throw fail(`${label}.actors[${i}].materials[${m}] must be an object`);
        if (!Array.isArray(mat.parts) || !mat.parts.length || !mat.parts.every((p) => typeof p === "string" && SAFE_IDENT.test(p))) {
          throw fail(`${label}.actors[${i}].materials[${m}].parts must be safe identifier strings`);
        }
        if (typeof mat.from !== "string" || !SAFE_IDENT.test(mat.from)) {
          throw fail(`${label}.actors[${i}].materials[${m}].from must be a safe material identifier`);
        }
        if (typeof mat.params !== "string" || !mat.params.trim() || UNSAFE_PARAM_RE.test(mat.params)) {
          throw fail(`${label}.actors[${i}].materials[${m}].params contains disallowed syntax`);
        }
        materials.push({ parts: [...mat.parts], from: mat.from, params: mat.params.trim() });
      }
    }

    let visibleWindow = null;
    if (Array.isArray(a.visible)) {
      if (a.visible.length !== 2 || !Number.isFinite(Number(a.visible[0])) || !Number.isFinite(Number(a.visible[1]))) {
        throw fail(`${label}.actors[${i}].visible must be boolean or [startS, endS]`);
      }
      visibleWindow = [Number(a.visible[0]), Number(a.visible[1])];
    } else if (a.visible === false) {
      visibleWindow = [-1, -1];
    }

    actors.push({
      id,
      model: a.model.trim(),
      clip: a.clip !== undefined && a.clip !== null ? String(a.clip).trim() : null,
      clip_start_s: a.clip_start_s !== undefined ? Number(a.clip_start_s) : 0,
      clip_offset_s: a.clip_offset_s !== undefined ? Number(a.clip_offset_s) : 0,
      clip_rate: a.clip_rate !== undefined ? Number(a.clip_rate) : 1.0,
      clip_hold: a.clip_hold !== undefined ? String(a.clip_hold) : "clamp",
      clip_time: a.clip_time !== undefined && a.clip_time !== null ? normalizeScalarTrack(a.clip_time, `${label}.actors[${i}].clip_time`, { defaultVal: 0, min: 0, max: 36000 }) : null,
      pos: normalizeVecTrack(a.pos, 3, `${label}.actors[${i}].pos`, { defaultVal: [0, 0, 0] }),
      rot: normalizeVecTrack(a.rot, 3, `${label}.actors[${i}].rot`, { defaultVal: [0, 0, 0] }),
      scale: scaleTrack,
      ...(a.windTrack != null ? { windTrack: validateWindTrack(a.windTrack, frames, fps) } : {}),
      visibleWindow,
      materials,
    });
  }

  const windActors = actors.filter(a => a.windTrack);
  if (windActors.length && (!raw.cinema || windActors.some(a => a.clip || a.visibleWindow || a.materials.length)))
    throw fail("Simulated wind requires mounted cinema with no clip or visibility overrides");
  if (windActors.reduce((n,a) => n + a.windTrack.rows.length * windPivotCount(a.windTrack),0) > 160000)
    throw fail("Wind shot exceeds playback budget");

  // Optional deterministic backdrop (starfield)
  let backdrop = null;
  if (raw.backdrop !== undefined && raw.backdrop !== null) {
    if (typeof raw.backdrop !== "object" || Array.isArray(raw.backdrop)) {
      throw fail(`${label}.backdrop must be an object`);
    }
    if (raw.backdrop.stars && raw.backdrop.stars.enabled !== false) {
      const s = raw.backdrop.stars;
      backdrop = {
        stars: {
          enabled: true,
          density: clamp(Number(s.density ?? 1.0), 0.05, 5.0),
          seed: Number.isInteger(Number(s.seed)) ? Number(s.seed) : 1999,
          brightness: clamp(Number(s.brightness ?? 1.0), 0.1, 3.0),
          drift:
            Array.isArray(s.drift) && s.drift.length === 2
              ? [Number(s.drift[0]) || 0, Number(s.drift[1]) || 0]
              : [0, 0],
          luma_cutoff: clamp(Number(s.luma_cutoff ?? 4), 1, 24),
        },
      };
    }
  }

  return {
    fps,
    frames,
    size: [size[0], size[1]],
    engine,
    spp,
    tone,
    denoise,
    bloom,
    dark_field,
    seed,
    workers,
    ev,
    env,
    sun,
    lights,
    camera,
    actors,
    backdrop,
    ...(raw.cinema != null ? { cinema: normalizeCinema(raw.cinema, seenActors) } : {}),
    holds: raw.holds || [],
  };
}

/**
 * Resolve & validate all confined file paths and glTF clips for a `stage_shot` plan before rendering.
 */
export async function preflightStageShot(planObj, { baseDir, allowedRoots, resolveConfinedPath, label = "stage_shot" }) {
  const spec = validateStageShotPlan(planObj, { label });
  const resolvedEnvPath = spec.env.path
    ? await resolveConfinedPath(baseDir, spec.env.path, allowedRoots, `${label} env.path`, { kind: "file" })
    : null;
  const envSha256 = resolvedEnvPath ? await sha256File(resolvedEnvPath) : null;

  const resolvedActors = [];
  const actionMarkers = [];
  const shotDurS = spec.frames / spec.fps;

  for (const actor of spec.actors) {
    const modelPath = await resolveConfinedPath(baseDir, actor.model, allowedRoots, `${label} actor ${actor.id} model`, {
      kind: "file",
    });
    const [modelSha256, glbMeta] = await Promise.all([sha256File(modelPath), inspectGlbMetadata(modelPath)]);
    let clipInfo = null;
    if (actor.clip) {
      if(glbMeta.clips.filter(c=>c.name===actor.clip).length>1)throw fail("Ambiguous actor animation " + actor.id);
      clipInfo = glbMeta.clips.find((c) => c.name === actor.clip) || null;
      if (!clipInfo) {
        const avail = glbMeta.clips.map((c) => c.name).join(", ") || "none";
        throw fail(`${label} actor ${actor.id}: unknown clip ${JSON.stringify(actor.clip)} (available: ${avail})`);
      }
      const clipStart = clamp(actor.clip_start_s, 0, shotDurS);
      const effectiveDur = actor.clip_rate > 0 ? Math.max(0, clipInfo.duration_s - actor.clip_offset_s) / actor.clip_rate : 0;
      const clipEnd = clamp(actor.clip_start_s + effectiveDur, clipStart, shotDurS);
      actionMarkers.push(
        { name: `${actor.id}.clip_start`, localTimeS: round(clipStart, 4), source: "stage_shot_clip", clip: actor.clip },
        { name: `${actor.id}.clip_mid`, localTimeS: round((clipStart + clipEnd) * 0.5, 4), source: "stage_shot_clip", clip: actor.clip },
        { name: `${actor.id}.clip_end`, localTimeS: round(clipEnd, 4), source: "stage_shot_clip", clip: actor.clip },
      );
    }
    resolvedActors.push({
      ...actor,
      modelPath,
      modelSha256,
      clipDurationS: clipInfo ? clipInfo.duration_s : 0,
      bounds: { size: glbMeta.size, center: glbMeta.center },
    });
  }

  const actorBoxes = Object.create(null);
  for (const a of resolvedActors) actorBoxes[a.id] = a.bounds;

  return {
    spec,
    resolvedEnvPath,
    envSha256,
    resolvedActors,
    actorBoxes,
    actionMarkers,
    durationS: round(shotDurS, 6),
    fingerprint: stableHash({
      ...(spec.cinema ? {directionHash:await sha256File(new URL(import.meta.resolve("@bluedraft/brain/cinema-direction.mjs"))),cinemaRuntime:await Promise.all(["cine-plan","cine-session","cine-meadow","stage-shot","cinematography",...(spec.actors.some(a=>a.windTrack)?["wind-track"]:[])].map(id=>sha256File(new URL("./"+id+".mjs",import.meta.url))))} : {}),
      spec,
      envSha256,
      actorHashes: resolvedActors.map((a) => ({ id: a.id, modelSha256: a.modelSha256 })),
    }),
  };
}

// ============================================================================
// 6-DOF World-to-Rolled-Camera Transform & Cinematography Evaluation
// ============================================================================

function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vCross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function vNorm(a) {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-10 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0];
}

// Matches Jolteon `Mat4::from_euler_deg(rx, ry, rz) = Rz(rz) * Ry(ry) * Rx(rx)`
function eulerDegToMat3(rxDeg, ryDeg, rzDeg) {
  const d = Math.PI / 180;
  const cx = Math.cos(rxDeg * d), sx = Math.sin(rxDeg * d);
  const cy = Math.cos(ryDeg * d), sy = Math.sin(ryDeg * d);
  const cz = Math.cos(rzDeg * d), sz = Math.sin(rzDeg * d);
  return [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
}

function mat3Mul(A, B) {
  const C = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      C[r][c] = A[r][0] * B[0][c] + A[r][1] * B[1][c] + A[r][2] * B[2][c];
    }
  }
  return C;
}

function mat3MulVec(M, v) {
  return [
    M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
    M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
    M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
  ];
}

function mat3ToEulerDeg(R) {
  const rad2deg = 180 / Math.PI;
  const sy = clamp(-R[2][0], -1, 1);
  const ry = Math.asin(sy);
  let rx;
  let rz;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(R[2][1], R[2][2]);
    rz = Math.atan2(R[1][0], R[0][0]);
  } else {
    rx = 0;
    rz = Math.atan2(-R[0][1], R[1][1]);
  }
  return [rx * rad2deg, ry * rad2deg, rz * rad2deg];
}

function mat3ToQuat(R) {
  const tr = R[0][0] + R[1][1] + R[2][2];
  let x, y, z, w;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s;
    x = (R[2][1] - R[1][2]) / s;
    y = (R[0][2] - R[2][0]) / s;
    z = (R[1][0] - R[0][1]) / s;
  } else if (R[0][0] > R[1][1] && R[0][0] > R[2][2]) {
    const s = Math.sqrt(1 + R[0][0] - R[1][1] - R[2][2]) * 2;
    w = (R[2][1] - R[1][2]) / s;
    x = 0.25 * s;
    y = (R[0][1] + R[1][0]) / s;
    z = (R[0][2] + R[2][0]) / s;
  } else if (R[1][1] > R[2][2]) {
    const s = Math.sqrt(1 + R[1][1] - R[0][0] - R[2][2]) * 2;
    w = (R[0][2] - R[2][0]) / s;
    x = (R[0][1] + R[1][0]) / s;
    y = 0.25 * s;
    z = (R[1][2] + R[2][1]) / s;
  } else {
    const s = Math.sqrt(1 + R[2][2] - R[0][0] - R[1][1]) * 2;
    w = (R[1][0] - R[0][1]) / s;
    x = (R[0][2] + R[2][0]) / s;
    y = (R[1][2] + R[2][1]) / s;
    z = 0.25 * s;
  }
  const l = Math.hypot(x, y, z, w) || 1;
  return [x / l, y / l, z / l, w / l];
}

function buildRolledCameraMatrix(camPos, camTarget, rollDeg) {
  const fwd = vNorm(vSub(camTarget, camPos));
  const worldUp = Math.abs(fwd[2]) > 0.995 ? [0, 1, 0] : [0, 0, 1];
  const right0 = vNorm(vCross(fwd, worldUp));
  const up0 = vNorm(vCross(right0, fwd));
  const r = (rollDeg * Math.PI) / 180;
  const cr = Math.cos(r);
  const sr = Math.sin(r);
  const right = [right0[0] * cr + up0[0] * sr, right0[1] * cr + up0[1] * sr, right0[2] * cr + up0[2] * sr];
  const up = [-right0[0] * sr + up0[0] * cr, -right0[1] * sr + up0[1] * cr, -right0[2] * sr + up0[2] * cr];
  // Rows [right, fwd, up] map world space -> Jolteon camera Z-up (+X right, +Y forward, +Z up)
  return { M: [right, fwd, up], fwd };
}

// Convert Jolteon Z-up world coordinates -> glTF Y-up coordinates for cinematography.mjs
function zupToYupVec(v) {
  return [v[0], v[2], -v[1]];
}

/**
 * Evaluate world-space camera & actor poses per frame in glTF Y-up convention so
 * `server/cinematography.mjs` can run genuine jump-cut, framing, and jerk QA on `stage_shot`.
 */
export function evaluateStageShotCinematographyFrames(preflight, frameIndices = null) {
  const { spec, resolvedActors } = preflight;
  const S_zup_to_yup = [
    [1, 0, 0],
    [0, 0, 1],
    [0, -1, 0],
  ];
  const S_yup_to_zup = [
    [1, 0, 0],
    [0, 0, -1],
    [0, 1, 0],
  ];
  const frames = [];
  for (const f of frameIndices ?? Array.from({length:spec.frames}, (_,i)=>i)) {
    const timeS = f / spec.fps;
    const eye = zupToYupVec(sampleVecTrack(spec.camera.pos, timeS));
    const target = zupToYupVec(sampleVecTrack(spec.camera.target, timeS));
    const fov = sampleScalarTrack(spec.camera.fov, timeS);
    const actors = Object.create(null);
    for (const a of resolvedActors) {
      if (a.visibleWindow && (timeS < a.visibleWindow[0] || timeS > a.visibleWindow[1])) continue;
      const pos = sampleVecTrack(a.pos, timeS);
      const rot = sampleVecTrack(a.rot, timeS);
      const scl = sampleVecTrack(a.scale, timeS);
      const Rz = eulerDegToMat3(rot[0], rot[1], rot[2]);
      const Ry = mat3Mul(mat3Mul(S_zup_to_yup, Rz), S_yup_to_zup);
      actors[a.id] = {
        translation: zupToYupVec(pos),
        rotation: mat3ToQuat(Ry),
        scale: [scl[0], scl[2], scl[1]],
        ...(a.windTrack ? { pivots: windPivots(a.windTrack,timeS) } : {}),
      };
    }
    frames.push({ frame:f, t: round(timeS, 6), eye, target, fov, actors,
      roll:sampleScalarTrack(spec.camera.roll,timeS), shift:spec.camera.shift ? sampleVecTrack(spec.camera.shift,timeS) : [0,0],
      focus:sampleScalarTrack(spec.camera.focus,timeS), fstop:sampleScalarTrack(spec.camera.fstop,timeS) });
  }
  return directStage(frames, spec.cinema?.direct);
}

function fmtVec(arr) {
  return `(${arr.map((n) => Number(n.toFixed(6))).join(",")})`;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateStarsList(width, height, starsCfg) {
  const rng = mulberry32(starsCfg.seed);
  const count = Math.round(((width * height) / 1400) * starsCfg.density);
  const stars = [];
  for (let i = 0; i < count; i++) {
    const x = rng() * width;
    const y = rng() * height;
    const mag = Math.pow(rng(), 3.6); // mostly faint pinpoints, few bright hero stars
    const lum = clamp((0.18 + 0.82 * mag) * starsCfg.brightness, 0.08, 1.35);
    const tintRoll = rng();
    let r = 1.0;
    let g = 1.0;
    let b = 1.0;
    if (tintRoll < 0.28) {
      r = 0.78;
      g = 0.88;
      b = 1.0;
    } else if (tintRoll > 0.82) {
      r = 1.0;
      g = 0.90;
      b = 0.76;
    }
    const radius = mag > 0.72 ? 1.45 : mag > 0.35 ? 1.05 : 0.72;
    stars.push({ x, y, lum, r, g, b, radius });
  }
  return stars;
}

async function compositeStarfieldOntoPng(pngPath, stars, starsCfg, timeS, width, height) {
  const { data, info } = await sharp(pngPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const buf = Buffer.from(data);
  const cutoff = starsCfg.luma_cutoff;
  const dx = starsCfg.drift[0] * timeS;
  const dy = starsCfg.drift[1] * timeS;

  for (let i = 0; i < stars.length; i++) {
    const s = stars[i];
    const sx = (((s.x + dx) % W) + W) % W;
    const sy = (((s.y + dy) % H) + H) % H;
    const ix = Math.floor(sx);
    const iy = Math.floor(sy);
    // Check center pixel is true vacuum dark before splatting
    const cIdx = (iy * W + ix) * 4;
    if (Math.max(buf[cIdx], buf[cIdx + 1], buf[cIdx + 2]) > cutoff) continue;

    const rad = s.radius;
    const span = Math.ceil(rad + 1);
    for (let oy = -span; oy <= span; oy++) {
      const py = iy + oy;
      if (py < 0 || py >= H) continue;
      for (let ox = -span; ox <= span; ox++) {
        const px = ix + ox;
        if (px < 0 || px >= W) continue;
        const pIdx = (py * W + px) * 4;
        if (Math.max(buf[pIdx], buf[pIdx + 1], buf[pIdx + 2]) > cutoff + 2) continue;
        const dist = Math.hypot(px + 0.5 - sx, py + 0.5 - sy);
        if (dist > rad + 0.85) continue;
        const w = Math.exp(-(dist * dist) / (2 * (rad * 0.52) * (rad * 0.52)));
        const add = s.lum * w * 255;
        buf[pIdx] = Math.min(255, Math.round(buf[pIdx] + add * s.r));
        buf[pIdx + 1] = Math.min(255, Math.round(buf[pIdx + 1] + add * s.g));
        buf[pIdx + 2] = Math.min(255, Math.round(buf[pIdx + 2] + add * s.b));
      }
    }
  }
  const tmpPng = `${pngPath}.stars.tmp.png`;
  await sharp(buf, { raw: { width: W, height: H, channels: 4 } }).png({ compressionLevel: 4 }).toFile(tmpPng);
  await fs.rename(tmpPng, pngPath);
}

/**
 * Persistent Metal 3 `jolteon eval-worker` client using NUL-framed stdio IPC.
 */
class JolteonEvalWorker {
  constructor() {
    this.proc = null;
    this.buf = Buffer.alloc(0);
    this.waiter = null;
    this.deadErr = null;
  }

  async start() {
    this.proc = spawn(DEFAULT_JOLTEON, ["eval-worker", "--backend", "gpu", "--no-strict"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderrTail = "";
    this.proc.stderr.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
    });
    this.proc.stdout.on("data", (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this._drain();
    });
    this.proc.on("error", (err) => {
      this.deadErr = err;
      this._rejectWaiter(err);
    });
    this.proc.on("close", (code, sig) => {
      const err = Error(`jolteon eval-worker exited (${code ?? sig}): ${stderrTail}`);
      this.deadErr = err;
      this._rejectWaiter(err);
    });
    const ready = await this._readNullMessage();
    if (!ready.startsWith("READY")) {
      throw Error(`Unexpected jolteon eval-worker greeting: ${ready}`);
    }
  }

  _drain() {
    if (!this.waiter) return;
    const nul = this.buf.indexOf(0);
    if (nul === -1) return;
    const msg = this.buf.subarray(0, nul).toString("utf8");
    this.buf = this.buf.subarray(nul + 1);
    const w = this.waiter;
    this.waiter = null;
    w.resolve(msg);
  }

  _rejectWaiter(err) {
    if (!this.waiter) return;
    const w = this.waiter;
    this.waiter = null;
    w.reject(err);
  }

  _readNullMessage() {
    const nul = this.buf.indexOf(0);
    if (nul !== -1) {
      const msg = this.buf.subarray(0, nul).toString("utf8");
      this.buf = this.buf.subarray(nul + 1);
      return Promise.resolve(msg);
    }
    if (this.deadErr) return Promise.reject(this.deadErr);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async render(joltPath, outPngPath) {
    if (this.deadErr) throw this.deadErr;
    this.proc.stdin.write(Buffer.from(`${joltPath}\0${outPngPath}\0`, "utf8"));
    const reply = await this._readNullMessage();
    const nl = reply.indexOf("\n");
    const status = nl === -1 ? reply.trim() : reply.slice(0, nl).trim();
    const detail = nl === -1 ? "" : reply.slice(nl + 1).trim();
    if (status !== "OK") {
      throw Error(`jolteon eval-worker failed for ${path.basename(joltPath)}: ${detail || reply}`);
    }
    const nanMatch = /\bnan=(\d+)/.exec(detail);
    const nanCount = nanMatch ? Number(nanMatch[1]) : 0;
    return { detail, nanCount };
  }

  async close() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    try {
      p.stdin.end();
    } catch {
      // ignore
    }
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          p.kill("SIGKILL");
        } catch {
          // ignore
        }
        resolve();
      }, 2000);
      p.once("close", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }
}

function buildFrameJoltScript({ frameIndex, timeS, preflight, posePathsByActorId, seedOffset = 0, denoiseOverride = null }) {
  const { spec, resolvedEnvPath, resolvedActors } = preflight;
  const lines = [];

  const camPosW = sampleVecTrack(spec.camera.pos, timeS);
  const camTargetW = sampleVecTrack(spec.camera.target, timeS);
  const camRoll = sampleScalarTrack(spec.camera.roll, timeS);
  const useRolledSpace = Math.abs(camRoll) > 1e-4;
  const rolled = useRolledSpace ? buildRolledCameraMatrix(camPosW, camTargetW, camRoll) : null;

  for (const actor of resolvedActors) {
    if (actor.visibleWindow) {
      const [v0, v1] = actor.visibleWindow;
      if (timeS < v0 || timeS > v1) continue;
    }
    const glbPath = posePathsByActorId.get(actor.id) || actor.modelPath;
    let rot = sampleVecTrack(actor.rot, timeS);
    let pos = sampleVecTrack(actor.pos, timeS);
    const scl = sampleVecTrack(actor.scale, timeS);
    if (useRolledSpace) {
      const Rw = eulerDegToMat3(rot[0], rot[1], rot[2]);
      const Rc = mat3Mul(rolled.M, Rw);
      rot = mat3ToEulerDeg(Rc);
      pos = mat3MulVec(rolled.M, vSub(pos, camPosW));
    }
    const hasScale = Math.abs(scl[0] - 1) > 1e-6 || Math.abs(scl[1] - 1) > 1e-6 || Math.abs(scl[2] - 1) > 1e-6;
    const hasRot = Math.abs(rot[0]) > 1e-6 || Math.abs(rot[1]) > 1e-6 || Math.abs(rot[2]) > 1e-6;
    const hasPos = Math.abs(pos[0]) > 1e-6 || Math.abs(pos[1]) > 1e-6 || Math.abs(pos[2]) > 1e-6;

    let stmt = `${actor.id} = import(${JSON.stringify(glbPath)}, as=${JSON.stringify(actor.id)})`;
    if (hasScale) stmt += ` | scale${fmtVec(scl)}`;
    if (hasRot) stmt += ` | rot${fmtVec(rot)}`;
    if (hasPos) stmt += ` | move${fmtVec(pos)}`;
    lines.push(stmt);

    for (const mat of actor.materials) {
      for (const part of mat.parts) {
        lines.push(`${part} | mat(${JSON.stringify(`film_${part}`)}, from=${JSON.stringify(mat.from)}, ${mat.params})`);
      }
    }
  }

  // Environment HDRI or preset
  const envTarget = resolvedEnvPath || spec.env.preset || "studio_3point";
  const envEv = round(sampleScalarTrack(spec.env.ev, timeS), 4);
  const envBgEv = round(sampleScalarTrack(spec.env.bg_ev, timeS), 4);
  let envRot = sampleScalarTrack(spec.env.rot, timeS);
  if (useRolledSpace) {
    // Keep world HDRI azimuth locked as camera orbits around world Z
    const yawDeg = (Math.atan2(rolled.fwd[0], rolled.fwd[1]) * 180) / Math.PI;
    envRot += yawDeg;
  }
  envRot = round(envRot, 4);
  const envBlur = round(sampleScalarTrack(spec.env.bg_blur, timeS), 4);
  const envArgs = [JSON.stringify(envTarget), `ev=${envEv}`, `bg_ev=${envBgEv}`];
  if (Math.abs(envRot) > 1e-4) envArgs.push(`rot=${envRot}`);
  if (envBlur > 1e-4) envArgs.push(`bg_blur=${envBlur}`);
  lines.push(`env(${envArgs.join(", ")})`);

  // Sun light
  if (spec.sun) {
    const power = round(sampleScalarTrack(spec.sun.power, timeS), 4);
    if (power > 1e-4) {
      let az = sampleScalarTrack(spec.sun.az, timeS);
      let el = sampleScalarTrack(spec.sun.el, timeS);
      if (useRolledSpace) {
        const azR = (az * Math.PI) / 180;
        const elR = (el * Math.PI) / 180;
        const dw = [Math.sin(azR) * Math.cos(elR), -Math.cos(azR) * Math.cos(elR), Math.sin(elR)];
        const dc = vNorm(mat3MulVec(rolled.M, dw));
        el = (Math.asin(clamp(dc[2], -1, 1)) * 180) / Math.PI;
        az = (Math.atan2(dc[0], -dc[1]) * 180) / Math.PI;
      }
      const temp = round(sampleScalarTrack(spec.sun.temp, timeS), 2);
      lines.push(`sun_light("sun", az=${round(az, 4)}, el=${round(el, 4)}, power=${power}, temp=${temp}, angle=${spec.sun.angle})`);
    }
  }

  // Practical point/area lights
  for (const l of spec.lights) {
    const power = round(sampleScalarTrack(l.power, timeS), 4);
    if (power <= 1e-4) continue;
    let pos = sampleVecTrack(l.pos, timeS);
    if (useRolledSpace) {
      pos = mat3MulVec(rolled.M, vSub(pos, camPosW));
    }
    const lArgs = [JSON.stringify(l.id), `pos=${fmtVec(pos)}`, `power=${power}`];
    if (l.color) {
      lArgs.push(`color=${fmtVec(sampleVecTrack(l.color, timeS))}`);
    } else if (l.temp) {
      lArgs.push(`temp=${round(sampleScalarTrack(l.temp, timeS), 2)}`);
    }
    if (l.kind === "point") {
      lArgs.push(`radius=${round(l.radius, 4)}`);
      lines.push(`point_light(${lArgs.join(", ")})`);
    } else {
      lArgs.push(`size=${fmtVec(l.size)}`);
      lines.push(`area_light(${lArgs.join(", ")})`);
    }
  }

  // Camera
  const camPos = useRolledSpace ? [0, 0, 0] : camPosW;
  const camTarget = useRolledSpace ? [0, 1, 0] : camTargetW;
  const fov = round(sampleScalarTrack(spec.camera.fov, timeS), 4);
  const fstop = round(sampleScalarTrack(spec.camera.fstop, timeS), 4);
  const focus = round(sampleScalarTrack(spec.camera.focus, timeS), 4);
  const camArgs = [`fov=${fov}`];
  if (fstop > 0.05) {
    camArgs.push(`fstop=${fstop}`, `focus=${focus}`);
  }
  if (spec.camera.shift) {
    camArgs.push(`shift=${fmtVec(sampleVecTrack(spec.camera.shift, timeS))}`);
  }
  camArgs.push(`pos=${fmtVec(camPos)}`, `target=${fmtVec(camTarget)}`);
  lines.push(`camera(${camArgs.join(", ")})`);

  // Render settings
  const ev = round(sampleScalarTrack(spec.ev, timeS), 4);
  const frameSeed = spec.seed + frameIndex + seedOffset;
  const effDenoise = denoiseOverride || spec.denoise;
  lines.push(
    `render(engine=${JSON.stringify(spec.engine)}, res=(${spec.size[0]},${spec.size[1]}), spp=${spec.spp}, tone=${JSON.stringify(spec.tone)}, denoise=${JSON.stringify(effDenoise)}, ev=${ev}, bloom=${spec.bloom}, dark_field=${spec.dark_field ? "true" : "false"}, seed=${frameSeed}, strict=false)`,
  );

  return lines.join("\n") + "\n";
}

/**
 * Render a `stage_shot` into `outMp4Path` via persistent Metal 3 `jolteon eval-worker`
 * with content-hashed per-frame PNG caching and deduplicated `bluedraft sample` pose caching.
 */
export async function renderStageShot({
  preflight, signal, onFrame,
  workDir,
  cacheDir,
  outMp4Path,
  targetTimescale = 24000,
}) {
  const t0 = performance.now();
  const { spec, resolvedActors } = preflight;
  if (spec.cinema) {
    const { renderCineFrames } = await import("./cine-session.mjs");
    const rendered = await renderCineFrames({ preflight, workDir, cacheDir, signal, onFrame });
    await encodeStageFrames(spec, path.join(workDir, "frames"), outMp4Path, targetTimescale);
    return {...rendered,wallMs:Math.round(performance.now()-t0)};
  }
  const framesDir = path.join(workDir, "frames");
  const scriptsDir = path.join(workDir, "scripts");
  const posesDir = path.join(workDir, "poses");
  const frameCacheDir = path.join(cacheDir, "stage-frames");
  await Promise.all([
    fs.mkdir(framesDir, { recursive: true }),
    fs.mkdir(scriptsDir, { recursive: true }),
    fs.mkdir(posesDir, { recursive: true }),
    fs.mkdir(frameCacheDir, { recursive: true }),
  ]);

  const starsCfg = spec.backdrop?.stars?.enabled ? spec.backdrop.stars : null;
  const starsList = starsCfg ? generateStarsList(spec.size[0], spec.size[1], starsCfg) : null;

  // Plan all frame cache keys first (zero bluedraft sample calls for cached frames!)
  const frameTasks = [];
  for (let f = 0; f < spec.frames; f++) {
    const timeS = f / spec.fps;
    const posePlans = [];
    const poseHashes = [];

    for (const actor of resolvedActors) {
      if (!actor.clip) {
        posePlans.push({ actor, tClipMs: null, poseKey: null });
        poseHashes.push({ id: actor.id, modelSha: actor.modelSha256, tClipMs: null });
        continue;
      }
      const rawClipT = actor.clip_time
        ? sampleScalarTrack(actor.clip_time, timeS)
        : actor.clip_offset_s + (timeS - actor.clip_start_s) * actor.clip_rate;
      const dur = Math.max(1e-6, actor.clipDurationS);
      const tClip =
        actor.clip_hold === "loop"
          ? ((rawClipT % dur) + dur) % dur
          : clamp(rawClipT, 0, actor.clipDurationS);
      const tClipMs = Math.round(tClip * 1000);
      const poseKey = stableHash({
        modelSha: actor.modelSha256,
        clip: actor.clip,
        tClipMs,
      }).slice(0, 24);
      posePlans.push({ actor, tClipMs, poseKey });
      poseHashes.push({ id: actor.id, modelSha: actor.modelSha256, clip: actor.clip, tClipMs });
    }

    // Build canonical cache-key script using symbolic pose placeholders so cache key is path-independent
    const canonicalPaths = new Map();
    for (const p of posePlans) {
      canonicalPaths.set(p.actor.id, p.poseKey ? `pose://${p.poseKey}` : `model://${p.actor.modelSha256}`);
    }
    const canonicalJolt = buildFrameJoltScript({
      frameIndex: f,
      timeS,
      preflight,
      posePathsByActorId: canonicalPaths,
    });
    const frameKey = stableHash({
      v: 2,
      canonicalJolt,
      envSha: preflight.envSha256,
      poseHashes,
      starsCfg,
    }).slice(0, 32);
    const cachePng = path.join(frameCacheDir, `${frameKey}.png`);
    const framePng = path.join(framesDir, `frame_${String(f).padStart(6, "0")}.png`);
    frameTasks.push({ f, timeS, posePlans, frameKey, cachePng, framePng });
  }

  // Partition into cache hits vs misses
  const misses = [];
  let cacheHits = 0;
  for (const task of frameTasks) {
    const hit = await fs
      .stat(task.cachePng)
      .then((st) => st.isFile() && st.size > 0)
      .catch(() => false);
    if (hit) {
      await fs.copyFile(task.cachePng, task.framePng);
      cacheHits++;
    } else {
      misses.push(task);
    }
  }

  // Count how many miss frames need each temporary poseKey so we can delete pose GLBs as soon as done
  const poseRefCount = new Map();
  for (const task of misses) {
    for (const p of task.posePlans) {
      if (p.poseKey) poseRefCount.set(p.poseKey, (poseRefCount.get(p.poseKey) || 0) + 1);
    }
  }
  const poseInFlight = new Map();
  let posesSampled = 0;

  async function acquirePosePath(p) {
    if (!p.poseKey) return p.actor.modelPath;
    if (poseInFlight.has(p.poseKey)) return poseInFlight.get(p.poseKey);
    const promise = (async () => {
      const posePath = path.join(posesDir, `${p.poseKey}.glb`);
      const tmpPose = `${posePath}.${process.pid}.tmp.glb`;
      await exec(
        DEFAULT_BLUEDRAFT,
        ["sample", p.actor.modelPath, "--clip", p.actor.clip, "--time", (p.tClipMs / 1000).toFixed(4), "--out", tmpPose],
        EXEC_LIMITS,
      );
      await fs.rename(tmpPose, posePath);
      posesSampled++;
      return posePath;
    })();
    poseInFlight.set(p.poseKey, promise);
    return promise;
  }

  async function releasePosePath(p) {
    if (!p.poseKey) return;
    const rem = (poseRefCount.get(p.poseKey) || 1) - 1;
    poseRefCount.set(p.poseKey, rem);
    if (rem <= 0) {
      const posePath = path.join(posesDir, `${p.poseKey}.glb`);
      poseInFlight.delete(p.poseKey);
      await fs.rm(posePath, { force: true }).catch(() => {});
    }
  }

  // Render misses sequentially on a single Metal 3 eval-worker (recycling every 96 frames to keep GPU memory clean)
  if (misses.length > 0) {
    const RECYCLE_EVERY = 96;
    let worker = null;
    let framesOnWorker = 0;
    try {
      for (const task of misses) {
        if (!worker || framesOnWorker >= RECYCLE_EVERY) {
          if (worker) await worker.close();
          worker = new JolteonEvalWorker();
          await worker.start();
          framesOnWorker = 0;
        }
        const posePathsByActorId = new Map();
        try {
          for (const p of task.posePlans) {
            posePathsByActorId.set(p.actor.id, await acquirePosePath(p));
          }
          // Deterministic NaN self-healing: rare single-ray grazing NaNs expand into black tiles under
          // spatial wavelet denoising (`atrous`). Retry with deterministic prime seed offsets (and recycle
          // the worker if needed) so zero NaN-corrupted frames can ever enter the cache or film.
          const tmpOut = `${task.cachePng}.${process.pid}.${task.f}.tmp.png`;
          const RETRY_SEEDS = [0, 10007, 20011, 30013, 40009];
          let renderedClean = false;
          let lastNan = 0;
          for (let attempt = 0; attempt < RETRY_SEEDS.length; attempt++) {
            const joltText = buildFrameJoltScript({
              frameIndex: task.f,
              timeS: task.timeS,
              preflight,
              posePathsByActorId,
              seedOffset: RETRY_SEEDS[attempt],
            });
            const joltPath = path.join(scriptsDir, `frame_${String(task.f).padStart(6, "0")}.jolt`);
            await fs.writeFile(joltPath, joltText, "utf8");
            const res = await worker.render(joltPath, tmpOut);
            framesOnWorker++;
            if (res.nanCount === 0) {
              renderedClean = true;
              break;
            }
            lastNan = res.nanCount;
          }
          if (!renderedClean) {
            throw Error(`jolteon eval-worker reported persistent nan=${lastNan} on frame ${task.f} after ${RETRY_SEEDS.length} deterministic seeds`);
          }
          if (starsList && starsCfg) {
            await compositeStarfieldOntoPng(tmpOut, starsList, starsCfg, task.timeS, spec.size[0], spec.size[1]);
          }
          await fs.rename(tmpOut, task.cachePng);
          await fs.copyFile(task.cachePng, task.framePng);
        } finally {
          for (const p of task.posePlans) {
            await releasePosePath(p);
          }
        }
      }
    } finally {
      if (worker) await worker.close();
      await fs.rm(posesDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  await encodeStageFrames(spec, framesDir, outMp4Path, targetTimescale);
  return {
    framesTotal: spec.frames,
    framesTraced: misses.length,
    framesCached: cacheHits,
    posesSampled,
    wallMs: Math.round(performance.now() - t0),
  };
}

async function encodeStageFrames(spec, framesDir, outMp4Path, targetTimescale) {
  // Encode canonical CFR H.264 High yuv420p MP4
  const gop = Math.max(1, Math.round(spec.fps));
  const tmpMp4 = `${outMp4Path}.tmp.mp4`;
  await exec(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostdin",
      "-xerror",
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-framerate",
      String(spec.fps),
      "-start_number",
      "0",
      "-i",
      path.join(framesDir, "frame_%06d.png"),
      "-frames:v",
      String(spec.frames),
      "-vf",
      `scale=${spec.size[0]}:${spec.size[1]},setsar=1,format=yuv420p`,
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-crf",
      "16",
      "-preset",
      "fast",
      "-g",
      String(gop),
      "-bf",
      "0",
      "-video_track_timescale",
      String(targetTimescale),
      "-movflags",
      "+faststart",
      "-an",
      "-y",
      tmpMp4,
    ],
    EXEC_LIMITS,
  );
  await fs.rename(tmpMp4, outMp4Path);

}
