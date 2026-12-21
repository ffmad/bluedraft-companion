// Domain-agnostic zero-retrace picture finishing engine for BlueDraft Editorial Studio:
// - Calibrated color grade presets + parametric exposure/contrast/saturation/gamma/colorbalance/vignette/grain + .cube 3D LUTs
// - Cinema aspect letterbox mattes (1.85:1 / 2.00:1 / 2.35:1 / 2.39:1)
// - Frame-accurate fade-in / fade-out & dip-to-black cut envelopes (with exact film-QA blackout exemption windows)
// - Deterministic vector typography cards & lower-thirds via sharp (SVG -> RGBA PNG) with alpha fade-in/out & marker binding
// - RFC-compliant SRT & WebVTT caption generation (for soft mov_text MP4 tracks, HTML5 <track>, or safe-area burn-in)
// - High-resolution labeled storyboard contact sheet (`storyboard.png`) for dailies & delivery inspection
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";

const exec = promisify(execFile);

export const EDITORIAL_FINISH_SCHEMA = "bluedraft.editorial.finish.v1";

const FF_COMMON = ["-hide_banner", "-nostdin", "-xerror", "-v", "error", "-protocol_whitelist", "file,pipe"];
const EXEC_LIMITS = { maxBuffer: 32 * 1024 * 1024, timeout: 300000, windowsHide: true };

const round3 = (x) => Math.round(x * 1000) / 1000;
const round4 = (x) => Math.round(x * 10000) / 10000;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function fail(msg) {
  throw Object.assign(Error(msg), { status: 400 });
}

function checkNum(v, lo, hi, label) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) {
    fail(`${label} must be a finite number in [${lo}, ${hi}]`);
  }
  return v;
}

export const FINISH_PRESETS = Object.freeze({
  none: Object.freeze({
    exposure_ev: 0,
    contrast: 1.0,
    saturation: 1.0,
    gamma: 1.0,
    temperature: 0,
    tint: 0,
    lift: 0,
    gain: 0,
    vignette: 0,
    grain: 0,
  }),
  alpine_cinema: Object.freeze({
    exposure_ev: 0.08,
    contrast: 1.09,
    saturation: 0.94,
    gamma: 0.98,
    temperature: -0.09,
    tint: 0.02,
    lift: -0.02,
    gain: 0.04,
    vignette: 0.22,
    grain: 0.06,
  }),
  warm_golden: Object.freeze({
    exposure_ev: 0.1,
    contrast: 1.06,
    saturation: 1.08,
    gamma: 1.02,
    temperature: 0.16,
    tint: 0.03,
    lift: 0.01,
    gain: 0.05,
    vignette: 0.18,
    grain: 0.05,
  }),
  cold_steel: Object.freeze({
    exposure_ev: -0.04,
    contrast: 1.14,
    saturation: 0.82,
    gamma: 0.96,
    temperature: -0.18,
    tint: -0.02,
    lift: -0.03,
    gain: 0.02,
    vignette: 0.28,
    grain: 0.08,
  }),
  noir: Object.freeze({
    exposure_ev: -0.06,
    contrast: 1.28,
    saturation: 0.0,
    gamma: 0.92,
    temperature: 0,
    tint: 0,
    lift: -0.05,
    gain: 0.06,
    vignette: 0.36,
    grain: 0.12,
  }),
  vivid: Object.freeze({
    exposure_ev: 0.12,
    contrast: 1.12,
    saturation: 1.22,
    gamma: 1.02,
    temperature: 0.04,
    tint: 0,
    lift: 0,
    gain: 0.04,
    vignette: 0.1,
    grain: 0,
  }),
});

const LETTERBOX_RATIOS = Object.freeze({
  none: null,
  "16:9": null,
  "1.85:1": 1.85,
  "2.00:1": 2.0,
  "2.35:1": 2.35,
  "2.39:1": 2.39,
});

const TITLE_POSITIONS = new Set(["center", "lower_third", "upper_left", "upper_right", "bottom_center"]);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function validateGrade(raw, presetName) {
  const base = FINISH_PRESETS[presetName] || FINISH_PRESETS.none;
  if (raw === undefined || raw === null) return { ...base };
  if (typeof raw !== "object" || Array.isArray(raw)) fail("finish.grade must be an object");
  const allowed = new Set([
    "exposure_ev",
    "contrast",
    "saturation",
    "gamma",
    "temperature",
    "tint",
    "lift",
    "gain",
    "vignette",
    "grain",
  ]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(`Unknown finish.grade key: ${k}`);
  return {
    exposure_ev: raw.exposure_ev === undefined ? base.exposure_ev : checkNum(raw.exposure_ev, -2, 2, "finish.grade.exposure_ev"),
    contrast: raw.contrast === undefined ? base.contrast : checkNum(raw.contrast, 0.5, 1.8, "finish.grade.contrast"),
    saturation: raw.saturation === undefined ? base.saturation : checkNum(raw.saturation, 0, 2.0, "finish.grade.saturation"),
    gamma: raw.gamma === undefined ? base.gamma : checkNum(raw.gamma, 0.5, 2.0, "finish.grade.gamma"),
    temperature: raw.temperature === undefined ? base.temperature : checkNum(raw.temperature, -1, 1, "finish.grade.temperature"),
    tint: raw.tint === undefined ? base.tint : checkNum(raw.tint, -1, 1, "finish.grade.tint"),
    lift: raw.lift === undefined ? base.lift : checkNum(raw.lift, -0.3, 0.3, "finish.grade.lift"),
    gain: raw.gain === undefined ? base.gain : checkNum(raw.gain, -0.3, 0.3, "finish.grade.gain"),
    vignette: raw.vignette === undefined ? base.vignette : checkNum(raw.vignette, 0, 1, "finish.grade.vignette"),
    grain: raw.grain === undefined ? base.grain : checkNum(raw.grain, 0, 1, "finish.grade.grain"),
  };
}

function validateLetterbox(raw) {
  if (raw === undefined || raw === null || raw === false || raw === "none" || raw === "16:9") {
    return { label: "none", ratio: null };
  }
  if (typeof raw === "object" && !Array.isArray(raw) && typeof raw.label === "string") {
    return validateLetterbox(raw.label);
  }
  if (typeof raw === "string") {
    if (!Object.prototype.hasOwnProperty.call(LETTERBOX_RATIOS, raw)) {
      fail(`Unsupported finish.letterbox value: ${raw} (expected none|16:9|1.85:1|2.00:1|2.35:1|2.39:1 or numeric aspect)`);
    }
    return { label: raw, ratio: LETTERBOX_RATIOS[raw] };
  }
  if (typeof raw === "number") {
    const ratio = checkNum(raw, 1.33, 3.0, "finish.letterbox");
    return { label: `${ratio.toFixed(2)}:1`, ratio };
  }
  fail("finish.letterbox must be a preset string, number, or null");
}

function validateTitles(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail("finish.titles must be an array");
  if (raw.length > 16) fail("finish.titles supports at most 16 title cards");
  const allowed = new Set([
    "id",
    "text",
    "subtitle",
    "start_s",
    "end_s",
    "duration_s",
    "marker",
    "offset_s",
    "fade_s",
    "position",
    "size",
    "color",
    "scrim",
    "letter_spacing",
  ]);
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail(`finish.titles[${idx}] must be an object`);
    }
    for (const k of Object.keys(item)) if (!allowed.has(k)) fail(`Unknown finish.titles[${idx}] key: ${k}`);
    if (typeof item.text !== "string" || !item.text.trim() || item.text.trim().length > 160) {
      fail(`finish.titles[${idx}].text must be a non-empty string up to 160 chars`);
    }
    const subtitle =
      item.subtitle === undefined || item.subtitle === null
        ? null
        : typeof item.subtitle === "string" && item.subtitle.trim().length <= 200
          ? item.subtitle.trim() || null
          : fail(`finish.titles[${idx}].subtitle must be a string up to 200 chars`);
    const marker =
      item.marker === undefined || item.marker === null
        ? null
        : typeof item.marker === "string" && item.marker.trim()
          ? item.marker.trim()
          : fail(`finish.titles[${idx}].marker must be a non-empty string`);
    const offset_s = item.offset_s === undefined || item.offset_s === null ? 0 : checkNum(item.offset_s, -60, 600, `finish.titles[${idx}].offset_s`);
    let start_s = item.start_s === undefined || item.start_s === null ? null : checkNum(item.start_s, 0, 3600, `finish.titles[${idx}].start_s`);
    let end_s = item.end_s === undefined || item.end_s === null ? null : checkNum(item.end_s, 0.05, 3600, `finish.titles[${idx}].end_s`);
    const duration_s = item.duration_s === undefined || item.duration_s === null ? null : checkNum(item.duration_s, 0.1, 600, `finish.titles[${idx}].duration_s`);
    if (marker) {
      if (duration_s === null && end_s === null) {
        fail(`finish.titles[${idx}] with marker requires duration_s or end_s`);
      }
    } else {
      if (start_s === null) start_s = 0;
      if (end_s === null) {
        if (duration_s !== null) end_s = round4(start_s + duration_s);
        else fail(`finish.titles[${idx}] requires end_s or duration_s`);
      }
      if (end_s <= start_s) fail(`finish.titles[${idx}].end_s must be > start_s`);
    }
    const fade_s = item.fade_s === undefined ? 0.35 : checkNum(item.fade_s, 0, 5, `finish.titles[${idx}].fade_s`);
    const position = item.position ?? "center";
    if (!TITLE_POSITIONS.has(position)) {
      fail(`Unsupported finish.titles[${idx}].position: ${position}`);
    }
    const size = item.size === undefined ? 1.0 : checkNum(item.size, 0.5, 2.5, `finish.titles[${idx}].size`);
    const color = item.color === undefined ? "#ffffff" : item.color;
    if (typeof color !== "string" || !HEX_COLOR.test(color)) {
      fail(`finish.titles[${idx}].color must be a #RRGGBB hex string`);
    }
    let scrim = 0.42;
    if (item.scrim === false) scrim = 0;
    else if (item.scrim === true) scrim = 0.45;
    else if (item.scrim !== undefined) scrim = checkNum(item.scrim, 0, 0.88, `finish.titles[${idx}].scrim`);
    const letter_spacing =
      item.letter_spacing === undefined ? 0.12 : checkNum(item.letter_spacing, 0, 0.5, `finish.titles[${idx}].letter_spacing`);
    return {
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 64) : `title_${idx + 1}`,
      text: item.text.trim(),
      subtitle,
      marker,
      offset_s,
      start_s,
      end_s,
      duration_s,
      fade_s,
      position,
      size,
      color,
      scrim,
      letter_spacing,
    };
  });
}

function validateDipCuts(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail("finish.dip_cuts must be an array");
  if (raw.length > 32) fail("finish.dip_cuts supports at most 32 cuts");
  return raw.map((item, idx) => {
    if (Number.isInteger(item) && item >= 0) {
      return { cut: item, duration_s: 0.5 };
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail(`finish.dip_cuts[${idx}] must be a non-negative integer or { cut, duration_s }`);
    }
    const allowed = new Set(["cut", "duration_s"]);
    for (const k of Object.keys(item)) if (!allowed.has(k)) fail(`Unknown finish.dip_cuts[${idx}] key: ${k}`);
    if (!Number.isInteger(item.cut) || item.cut < 0) fail(`finish.dip_cuts[${idx}].cut must be an integer >= 0`);
    const duration_s = item.duration_s === undefined ? 0.5 : checkNum(item.duration_s, 0.08, 4.0, `finish.dip_cuts[${idx}].duration_s`);
    return { cut: item.cut, duration_s };
  });
}

function validateCaptions(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) fail("finish.captions must be an object");
  const allowed = new Set(["entries", "burn_in", "soft_track", "language"]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(`Unknown finish.captions key: ${k}`);
  if (!Array.isArray(raw.entries) || raw.entries.length === 0) {
    fail("finish.captions.entries must be a non-empty array");
  }
  if (raw.entries.length > 500) fail("finish.captions.entries supports at most 500 entries");
  const entries = raw.entries.map((e, idx) => {
    if (!e || typeof e !== "object" || Array.isArray(e)) fail(`finish.captions.entries[${idx}] must be an object`);
    const eAllowed = new Set(["start_s", "end_s", "text", "speaker"]);
    for (const k of Object.keys(e)) if (!eAllowed.has(k)) fail(`Unknown finish.captions.entries[${idx}] key: ${k}`);
    const start_s = checkNum(e.start_s, 0, 36000, `finish.captions.entries[${idx}].start_s`);
    const end_s = checkNum(e.end_s, 0.05, 36000, `finish.captions.entries[${idx}].end_s`);
    if (end_s <= start_s) fail(`finish.captions.entries[${idx}].end_s must be > start_s`);
    if (typeof e.text !== "string" || !e.text.trim() || e.text.trim().length > 240) {
      fail(`finish.captions.entries[${idx}].text must be a non-empty string up to 240 chars`);
    }
    const speaker =
      e.speaker === undefined || e.speaker === null
        ? null
        : typeof e.speaker === "string" && e.speaker.trim().length <= 48
          ? e.speaker.trim() || null
          : fail(`finish.captions.entries[${idx}].speaker must be a string up to 48 chars`);
    return { start_s: round4(start_s), end_s: round4(end_s), text: e.text.trim(), speaker };
  });
  entries.sort((a, b) => a.start_s - b.start_s || a.end_s - b.end_s);
  const burn_in = raw.burn_in === true;
  const soft_track = raw.soft_track !== false;
  const language =
    raw.language === undefined
      ? "eng"
      : typeof raw.language === "string" && /^[a-z]{2,3}$/i.test(raw.language)
        ? raw.language.toLowerCase()
        : fail("finish.captions.language must be a 2-3 letter ISO language code");
  return { entries, burn_in, soft_track, language };
}

const OPTICAL_KINDS = new Set(["radial_bloom", "glint", "vent_mist", "flash"]);

function parseHexRgb(hex, fallback = [1, 1, 1]) {
  if (typeof hex !== "string" || !HEX_COLOR.test(hex)) return fallback;
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

function validateOpticalEffects(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail("finish.optical must be an array");
  const out = [];
  const allowed = new Set([
    "id",
    "kind",
    "start_s",
    "end_s",
    "peak_s",
    "fade_in_s",
    "fade_out_s",
    "x",
    "y",
    "x_end",
    "y_end",
    "radius",
    "radius_end",
    "intensity",
    "peak_whiteout",
    "color",
    "mid_color",
    "outer_color",
    "vx",
    "vy",
    "seed",
    "allow_whiteout",
  ]);
  for (let i = 0; i < raw.length; i++) {
    const o = raw[i];
    if (!o || typeof o !== "object" || Array.isArray(o)) fail(`finish.optical[${i}] must be an object`);
    for (const k of Object.keys(o)) if (!allowed.has(k)) fail(`Unknown finish.optical[${i}] key: ${k}`);
    const kind = String(o.kind || "");
    if (!OPTICAL_KINDS.has(kind)) {
      fail(`Unsupported finish.optical[${i}].kind: ${kind} (expected radial_bloom|glint|vent_mist|flash)`);
    }
    const start_s = checkNum(o.start_s, 0, 36000, `finish.optical[${i}].start_s`);
    const end_s = checkNum(o.end_s, start_s + 0.02, 36000, `finish.optical[${i}].end_s`);
    const dur = end_s - start_s;
    const peak_s =
      o.peak_s === undefined || o.peak_s === null
        ? null
        : checkNum(o.peak_s, start_s, end_s, `finish.optical[${i}].peak_s`);
    const fade_in_s =
      o.fade_in_s === undefined || o.fade_in_s === null
        ? round4(Math.min(0.4, dur * 0.35))
        : checkNum(o.fade_in_s, 0, dur, `finish.optical[${i}].fade_in_s`);
    const fade_out_s =
      o.fade_out_s === undefined || o.fade_out_s === null
        ? round4(Math.min(0.4, dur * 0.35))
        : checkNum(o.fade_out_s, 0, dur, `finish.optical[${i}].fade_out_s`);
    const x = o.x === undefined ? 0.5 : checkNum(o.x, -0.5, 1.5, `finish.optical[${i}].x`);
    const y = o.y === undefined ? 0.5 : checkNum(o.y, -0.5, 1.5, `finish.optical[${i}].y`);
    const x_end = o.x_end === undefined || o.x_end === null ? x : checkNum(o.x_end, -0.5, 1.5, `finish.optical[${i}].x_end`);
    const y_end = o.y_end === undefined || o.y_end === null ? y : checkNum(o.y_end, -0.5, 1.5, `finish.optical[${i}].y_end`);
    const radius = o.radius === undefined ? (kind === "glint" ? 0.08 : 0.28) : checkNum(o.radius, 0.005, 3.0, `finish.optical[${i}].radius`);
    const radius_end =
      o.radius_end === undefined || o.radius_end === null
        ? radius
        : checkNum(o.radius_end, 0.005, 4.0, `finish.optical[${i}].radius_end`);
    const intensity = o.intensity === undefined ? 1.0 : checkNum(o.intensity, 0, 5.0, `finish.optical[${i}].intensity`);
    const peak_whiteout =
      o.peak_whiteout === undefined || o.peak_whiteout === null
        ? kind === "flash"
          ? 0.92
          : 0
        : checkNum(o.peak_whiteout, 0, 1.0, `finish.optical[${i}].peak_whiteout`);
    const color =
      o.color === undefined || o.color === null
        ? kind === "flash"
          ? "#eef8ff"
          : kind === "vent_mist"
            ? "#d8e6f4"
            : "#fff7e6"
        : String(o.color);
    const mid_color =
      o.mid_color === undefined || o.mid_color === null
        ? kind === "flash"
          ? "#9bc8ff"
          : "#ffbe5c"
        : String(o.mid_color);
    const outer_color =
      o.outer_color === undefined || o.outer_color === null
        ? kind === "flash"
          ? "#6f96ff"
          : "#e06d38"
        : String(o.outer_color);
    for (const [ck, cv] of [
      ["color", color],
      ["mid_color", mid_color],
      ["outer_color", outer_color],
    ]) {
      if (!HEX_COLOR.test(cv)) fail(`finish.optical[${i}].${ck} must be #RRGGBB`);
    }
    out.push({
      id: typeof o.id === "string" && o.id.trim() ? o.id.trim() : `opt_${i + 1}`,
      kind,
      start_s,
      end_s,
      peak_s,
      fade_in_s,
      fade_out_s,
      x,
      y,
      x_end,
      y_end,
      radius,
      radius_end,
      intensity,
      peak_whiteout,
      color,
      mid_color,
      outer_color,
      vx: o.vx === undefined ? 0.08 : checkNum(o.vx, -2, 2, `finish.optical[${i}].vx`),
      vy: o.vy === undefined ? 0.04 : checkNum(o.vy, -2, 2, `finish.optical[${i}].vy`),
      seed: o.seed === undefined ? 1999 + i * 31 : Math.floor(checkNum(o.seed, 0, 1e9, `finish.optical[${i}].seed`)),
      allow_whiteout: o.allow_whiteout === true || kind === "flash",
    });
  }
  return out;
}

/**
 * Validate declarative `timeline.finish` specification.
 * Returns `null` when omitted, null, or `{ enabled: false }` so legacy builds bypass finishing bit-for-bit.
 */
export function validateFinishSpec(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) fail("timeline.finish must be an object or null");
  const allowed = new Set([
    "enabled",
    "preset",
    "grade",
    "lut",
    "letterbox",
    "fade_in_s",
    "fade_out_s",
    "dip_cuts",
    "titles",
    "captions",
    "storyboard",
    "optical",
  ]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) fail(`Unknown finish key: ${k}`);
  if (raw.enabled === false) return null;

  const preset = raw.preset === undefined || raw.preset === null ? "none" : String(raw.preset);
  if (!Object.prototype.hasOwnProperty.call(FINISH_PRESETS, preset)) {
    fail(`Unsupported finish.preset: ${preset} (expected ${Object.keys(FINISH_PRESETS).join("|")})`);
  }
  const grade = validateGrade(raw.grade, preset);
  const lut =
    raw.lut === undefined || raw.lut === null || raw.lut === ""
      ? null
      : typeof raw.lut === "string"
        ? raw.lut.trim()
        : fail("finish.lut must be a .cube file path string");
  if (lut && !lut.toLowerCase().endsWith(".cube")) {
    fail("finish.lut must point to a .cube 3D LUT file");
  }
  const letterbox = validateLetterbox(raw.letterbox);
  const fade_in_s = raw.fade_in_s === undefined ? 0 : checkNum(raw.fade_in_s, 0, 10, "finish.fade_in_s");
  const fade_out_s = raw.fade_out_s === undefined ? 0 : checkNum(raw.fade_out_s, 0, 10, "finish.fade_out_s");
  const dip_cuts = validateDipCuts(raw.dip_cuts);
  const titles = validateTitles(raw.titles);
  const captions = validateCaptions(raw.captions);
  const storyboard = raw.storyboard === true;
  const optical = validateOpticalEffects(raw.optical);

  const isGradeIdentity =
    Math.abs(grade.exposure_ev) < 1e-4 &&
    Math.abs(grade.contrast - 1) < 1e-4 &&
    Math.abs(grade.saturation - 1) < 1e-4 &&
    Math.abs(grade.gamma - 1) < 1e-4 &&
    Math.abs(grade.temperature) < 1e-4 &&
    Math.abs(grade.tint) < 1e-4 &&
    Math.abs(grade.lift) < 1e-4 &&
    Math.abs(grade.gain) < 1e-4 &&
    grade.vignette < 1e-4 &&
    grade.grain < 1e-4;

  const hasPixelTransform = Boolean(
    !isGradeIdentity ||
      lut ||
      letterbox.ratio !== null ||
      fade_in_s > 0 ||
      fade_out_s > 0 ||
      dip_cuts.length > 0 ||
      titles.length > 0 ||
      captions?.burn_in ||
      optical.length > 0,
  );

  // If caller explicitly passed an all-default finish with no pixel ops, no captions, and no storyboard, treat as null.
  if (!hasPixelTransform && !captions && !storyboard) return null;

  const spec = {
    enabled: true,
    preset,
    grade,
    lut,
    letterbox: letterbox.label,
    fade_in_s,
    fade_out_s,
    dip_cuts,
    titles,
    captions,
    storyboard,
    ...(optical.length ? { optical } : {}),
  };
  Object.defineProperty(spec, "hasPixelTransform", { value: hasPixelTransform, enumerable: false });
  Object.defineProperty(spec, "letterboxRatio", { value: letterbox.ratio, enumerable: false });
  return spec;
}

/**
 * Resolve any marker-bound `finish.titles` entries against a timeline marker registry.
 */
export function resolveFinishTitles(finishSpec, durationS, markerRegistry = null) {
  if (!finishSpec?.titles?.length) return [];
  return finishSpec.titles.map((t) => {
    let startS = t.start_s ?? 0;
    let endS = t.end_s;
    if (t.marker) {
      const m = markerRegistry?.markers?.get?.(t.marker) ?? markerRegistry?.get?.(t.marker);
      if (!m || !Number.isFinite(m.timeS)) {
        fail(`Unknown finish.titles marker "${t.marker}" on title "${t.id}"`);
      }
      startS = clamp(round4(m.timeS + (t.offset_s || 0)), 0, Math.max(0.05, durationS - 0.05));
      if (t.duration_s !== null) {
        endS = clamp(round4(startS + t.duration_s), startS + 0.05, durationS);
      } else {
        endS = clamp(round4(t.end_s), startS + 0.05, durationS);
      }
    } else {
      startS = clamp(round4(startS), 0, Math.max(0.05, durationS - 0.05));
      endS = clamp(round4(endS), startS + 0.05, durationS);
    }
    return {
      ...t,
      start_s: startS,
      end_s: endS,
    };
  });
}

/**
 * Compute exact intentional blackout time windows (`[startS, endS]`) caused by declared fade-in,
 * fade-out, or dip-to-black cuts so `film-qa` exempts ONLY declared fade envelopes while still
 * failing closed on any accidental blackout anywhere else in the film.
 */
export function computeDeclaredFadeBlackoutWindows(finishSpec, durationS, boundaries = [], fps = 24) {
  if (!finishSpec) return [];
  const pad = Math.max(0.08, Number.isFinite(fps) && fps > 0 ? 1.1 / fps : 0.08);
  const windows = [];
  if (finishSpec.fade_in_s > 0) {
    windows.push([0, round4(Math.min(durationS, finishSpec.fade_in_s + pad))]);
  }
  if (finishSpec.fade_out_s > 0) {
    windows.push([round4(Math.max(0, durationS - finishSpec.fade_out_s - pad)), round4(durationS + pad)]);
  }
  for (const dc of finishSpec.dip_cuts || []) {
    const b = boundaries[dc.cut];
    if (!b || !Number.isFinite(b.cutTimeS)) continue;
    const half = dc.duration_s * 0.5 + pad;
    windows.push([round4(Math.max(0, b.cutTimeS - half)), round4(Math.min(durationS, b.cutTimeS + half))]);
  }
  return windows;
}

/**
 * Compute exact intentional bright/whiteout flash time windows (`[startS, endS]`) from declared
 * `finish.optical` flash/whiteout events so `film-qa` exempts ONLY declared optical flash windows
 * while still failing closed on any accidental 1-frame flash or whiteout outside those windows.
 */
export function computeDeclaredFlashWindows(finishSpec, durationS) {
  if (!finishSpec?.optical?.length) return [];
  const windows = [];
  for (const opt of finishSpec.optical) {
    if (opt.allow_whiteout || opt.kind === "flash" || opt.peak_whiteout >= 0.5) {
      windows.push([round4(Math.max(0, opt.start_s - 0.08)), round4(Math.min(durationS + 0.05, opt.end_s + 0.08))]);
    }
  }
  return windows;
}

// ============================================================================
// Captions (SRT & WebVTT)
// ============================================================================

function pad2(n) {
  return String(Math.floor(n)).padStart(2, "0");
}
function pad3(n) {
  return String(Math.floor(n)).padStart(3, "0");
}

function fmtTimestamp(sec, sep = ",") {
  const msTotal = Math.max(0, Math.round(sec * 1000));
  const ms = msTotal % 1000;
  const sTotal = Math.floor(msTotal / 1000);
  const s = sTotal % 60;
  const mTotal = Math.floor(sTotal / 60);
  const m = mTotal % 60;
  const h = Math.floor(mTotal / 60);
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}${sep}${pad3(ms)}`;
}

export function formatSrt(entries) {
  return (
    entries
      .map((e, i) => {
        const line = e.speaker ? `${e.speaker}: ${e.text}` : e.text;
        return `${i + 1}\n${fmtTimestamp(e.start_s, ",")} --> ${fmtTimestamp(e.end_s, ",")}\n${line}\n`;
      })
      .join("\n") + "\n"
  );
}

export function formatVtt(entries) {
  return (
    "WEBVTT\n\n" +
    entries
      .map((e, i) => {
        const line = e.speaker ? `<v ${e.speaker}>${e.text}` : e.text;
        return `${i + 1}\n${fmtTimestamp(e.start_s, ".")} --> ${fmtTimestamp(e.end_s, ".")}\n${line}\n`;
      })
      .join("\n") +
    "\n"
  );
}

// ============================================================================
// Vector Typography Cards via sharp (SVG -> RGBA PNG)
// ============================================================================

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function computeLetterboxBarPx(width, height, letterbox) {
  const ratio =
    typeof letterbox === "number"
      ? letterbox
      : typeof letterbox === "string"
        ? (LETTERBOX_RATIOS[letterbox] ?? (Number.isFinite(parseFloat(letterbox)) ? parseFloat(letterbox) : null))
        : letterbox?.ratio ?? null;
  if (!ratio) return 0;
  const activeH = Math.round((width / ratio) / 2) * 2;
  const barH = Math.floor((height - activeH) / 2);
  return barH >= 2 ? barH : 0;
}

export async function renderTitleCardPng(title, width, height, { barPx = 0 } = {}) {
  const safeTop = barPx + Math.round(height * 0.06);
  const safeBottom = height - barPx - Math.round(height * 0.06);
  const safeLeft = Math.round(width * 0.07);
  const safeRight = width - safeLeft;

  const basePx = Math.max(16, Math.round(height * 0.052 * (title.size ?? 1.0)));
  const subPx = Math.max(12, Math.round(basePx * 0.42));
  const trackingPx = round3(basePx * (title.letter_spacing ?? 0.12));
  const textEsc = escapeXml(title.text);
  const subEsc = title.subtitle ? escapeXml(title.subtitle) : null;
  const scrimAlpha = clamp(title.scrim ?? 0.42, 0, 0.88);
  const fill = title.color || "#ffffff";

  let x = Math.round(width / 2);
  let y = Math.round((safeTop + safeBottom) / 2);
  let anchor = "middle";
  let scrimSvg = "";

  if (title.position === "center") {
    y = subEsc ? Math.round((safeTop + safeBottom) / 2 - subPx * 0.4) : Math.round((safeTop + safeBottom) / 2 + basePx * 0.32);
    if (scrimAlpha > 0) {
      const bandH = Math.round(basePx * (subEsc ? 3.2 : 2.3));
      const bandY = Math.round(y - basePx * 1.35);
      scrimSvg = `<defs><linearGradient id="scrimC" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#05080f" stop-opacity="0"/>
        <stop offset="30%" stop-color="#05080f" stop-opacity="${scrimAlpha}"/>
        <stop offset="70%" stop-color="#05080f" stop-opacity="${scrimAlpha}"/>
        <stop offset="100%" stop-color="#05080f" stop-opacity="0"/>
      </linearGradient></defs>
      <rect x="0" y="${bandY}" width="${width}" height="${bandH}" fill="url(#scrimC)"/>`;
    }
  } else if (title.position === "lower_third") {
    x = safeLeft;
    y = safeBottom - (subEsc ? Math.round(subPx * 2.1) : Math.round(basePx * 0.5));
    anchor = "start";
    if (scrimAlpha > 0) {
      const boxW = Math.min(width - safeLeft * 2, Math.round(Math.max(title.text.length * basePx * 0.68, (title.subtitle?.length || 0) * subPx * 0.65) + basePx * 1.4));
      const boxH = Math.round(basePx * (subEsc ? 2.55 : 1.75));
      const boxY = Math.round(y - basePx * 1.12);
      scrimSvg = `<rect x="${safeLeft - Math.round(basePx * 0.45)}" y="${boxY}" width="${boxW}" height="${boxH}" rx="10" fill="#060a12" fill-opacity="${scrimAlpha}"/>
        <rect x="${safeLeft - Math.round(basePx * 0.45)}" y="${boxY}" width="4" height="${boxH}" rx="2" fill="#4f8cff" fill-opacity="0.95"/>`;
    }
  } else if (title.position === "upper_left") {
    x = safeLeft;
    y = safeTop + Math.round(basePx * 1.0);
    anchor = "start";
    if (scrimAlpha > 0) {
      const boxW = Math.min(width - safeLeft * 2, Math.round(Math.max(title.text.length * basePx * 0.68, (title.subtitle?.length || 0) * subPx * 0.65) + basePx * 1.2));
      const boxH = Math.round(basePx * (subEsc ? 2.45 : 1.65));
      scrimSvg = `<rect x="${safeLeft - Math.round(basePx * 0.4)}" y="${y - Math.round(basePx * 1.05)}" width="${boxW}" height="${boxH}" rx="8" fill="#060a12" fill-opacity="${scrimAlpha}"/>`;
    }
  } else if (title.position === "upper_right") {
    x = safeRight;
    y = safeTop + Math.round(basePx * 1.0);
    anchor = "end";
    if (scrimAlpha > 0) {
      const boxW = Math.min(width - safeLeft * 2, Math.round(Math.max(title.text.length * basePx * 0.68, (title.subtitle?.length || 0) * subPx * 0.65) + basePx * 1.2));
      const boxH = Math.round(basePx * (subEsc ? 2.45 : 1.65));
      scrimSvg = `<rect x="${safeRight - boxW + Math.round(basePx * 0.4)}" y="${y - Math.round(basePx * 1.05)}" width="${boxW}" height="${boxH}" rx="8" fill="#060a12" fill-opacity="${scrimAlpha}"/>`;
    }
  } else {
    // bottom_center (also used for burned-in captions!)
    x = Math.round(width / 2);
    y = safeBottom - Math.round(basePx * 0.45);
    anchor = "middle";
    if (scrimAlpha > 0) {
      const boxW = Math.min(Math.round(width * 0.84), Math.round(title.text.length * basePx * 0.62 + basePx * 1.4));
      const boxH = Math.round(basePx * (subEsc ? 2.45 : 1.65));
      scrimSvg = `<rect x="${Math.round(x - boxW / 2)}" y="${y - Math.round(basePx * 1.08)}" width="${boxW}" height="${boxH}" rx="8" fill="#060a12" fill-opacity="${scrimAlpha}"/>`;
    }
  }

  const subY = y + Math.round(subPx * 1.55);
  const shadowDx = Math.max(1, Math.round(basePx * 0.04));
  const shadowDy = Math.max(1, Math.round(basePx * 0.06));

  const svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
  ${scrimSvg}
  <text x="${x + shadowDx}" y="${y + shadowDy}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${basePx}" font-weight="700" letter-spacing="${trackingPx}" fill="#000000" fill-opacity="0.65" text-anchor="${anchor}">${textEsc}</text>
  <text x="${x}" y="${y}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${basePx}" font-weight="700" letter-spacing="${trackingPx}" fill="${fill}" text-anchor="${anchor}">${textEsc}</text>
  ${
    subEsc
      ? `<text x="${x + 1}" y="${subY + 1}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${subPx}" font-weight="500" letter-spacing="${round3(subPx * 0.14)}" fill="#000000" fill-opacity="0.6" text-anchor="${anchor}">${subEsc}</text>
  <text x="${x}" y="${subY}" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${subPx}" font-weight="500" letter-spacing="${round3(subPx * 0.14)}" fill="${fill}" fill-opacity="0.86" text-anchor="${anchor}">${subEsc}</text>`
      : ""
  }
</svg>`;

  return sharp(Buffer.from(svg, "utf8")).png().toBuffer();
}

// ============================================================================
// FFmpeg Picture Finishing Graph Execution (Zero-Retrace)
// ============================================================================

function escapeFfFilterPath(filePath) {
  return String(filePath).replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function buildBaseVideoFilters(finishSpec, { width, height, durationS, boundaries = [], lutResolvedPath = null }) {
  const filters = [];
  const g = finishSpec.grade;

  // 1. Optional 3D LUT first (scene-referred / creative look LUT)
  if (lutResolvedPath) {
    filters.push(`lut3d=file='${escapeFfFilterPath(lutResolvedPath)}'`);
  }

  // 2. Parametric EQ (photographic gamma-based exposure EV + gentle brightness + contrast + saturation)
  const effectiveGamma = clamp(round4(g.gamma * 2 ** (g.exposure_ev * 0.45)), 0.35, 3.0);
  const effectiveBrightness = clamp(round4(g.exposure_ev * 0.03), -0.25, 0.25);
  if (
    Math.abs(effectiveBrightness) >= 1e-4 ||
    Math.abs(g.contrast - 1) >= 1e-4 ||
    Math.abs(g.saturation - 1) >= 1e-4 ||
    Math.abs(effectiveGamma - 1) >= 1e-4
  ) {
    filters.push(
      `eq=brightness=${effectiveBrightness}:contrast=${round4(g.contrast)}:saturation=${round4(g.saturation)}:gamma=${effectiveGamma}`,
    );
  }

  // 3. Color balance (temperature amber/cyan, tint magenta/green, shadow lift, highlight gain)
  const rs = clamp(round4(g.lift + g.temperature * 0.25 + g.tint * 0.1), -0.5, 0.5);
  const gs = clamp(round4(g.lift - g.tint * 0.18), -0.5, 0.5);
  const bs = clamp(round4(g.lift - g.temperature * 0.25 + g.tint * 0.1), -0.5, 0.5);
  const rm = clamp(round4(g.temperature * 0.35 + g.tint * 0.12), -0.5, 0.5);
  const gm = clamp(round4(-g.tint * 0.22), -0.5, 0.5);
  const bm = clamp(round4(-g.temperature * 0.35 + g.tint * 0.12), -0.5, 0.5);
  const rh = clamp(round4(g.gain + g.temperature * 0.28 + g.tint * 0.08), -0.5, 0.5);
  const gh = clamp(round4(g.gain - g.tint * 0.15), -0.5, 0.5);
  const bh = clamp(round4(g.gain - g.temperature * 0.28 + g.tint * 0.08), -0.5, 0.5);
  if ([rs, gs, bs, rm, gm, bm, rh, gh, bh].some((v) => Math.abs(v) >= 1e-4)) {
    filters.push(`colorbalance=rs=${rs}:gs=${gs}:bs=${bs}:rm=${rm}:gm=${gm}:bm=${bm}:rh=${rh}:gh=${gh}:bh=${bh}`);
  }

  // 4. Optional vignette (smooth radial edge falloff)
  if (g.vignette >= 1e-3) {
    const angle = round4(clamp(g.vignette * 0.85, 0.05, 0.95));
    filters.push(`vignette=angle=${angle}`);
  }

  // 5. Optional fine film grain (deterministic temporal+uniform noise)
  if (g.grain >= 1e-3) {
    const strength = Math.max(1, Math.round(g.grain * 18));
    filters.push(`noise=alls=${strength}:allf=t+u`);
  }

  // 6. Optional cinema letterbox mattes
  const barPx = computeLetterboxBarPx(width, height, finishSpec.letterbox);
  if (barPx >= 2) {
    filters.push(`drawbox=x=0:y=0:w=iw:h=${barPx}:color=black@1:t=fill`);
    filters.push(`drawbox=x=0:y=ih-${barPx}:w=iw:h=${barPx}:color=black@1:t=fill`);
  }

  // 7. Intentional dip-to-black cuts (timeline-gated so frames outside [cut-half, cut+half] stay 100% untouched!)
  for (const dc of finishSpec.dip_cuts || []) {
    const b = boundaries[dc.cut];
    if (!b || !Number.isFinite(b.cutTimeS)) continue;
    const half = round4(dc.duration_s * 0.5);
    const outStart = round4(Math.max(0, b.cutTimeS - half));
    const cutT = round4(b.cutTimeS);
    const inEnd = round4(Math.min(durationS, cutT + half));
    filters.push(`fade=t=out:st=${outStart}:d=${half}:enable='between(t,${outStart},${cutT})'`);
    filters.push(`fade=t=in:st=${cutT}:d=${half}:enable='between(t,${cutT},${inEnd})'`);
  }

  // 8. Opening fade-in / closing fade-out
  if (finishSpec.fade_in_s > 0) {
    filters.push(`fade=t=in:st=0:d=${round4(finishSpec.fade_in_s)}`);
  }
  if (finishSpec.fade_out_s > 0) {
    const outStart = round4(Math.max(0, durationS - finishSpec.fade_out_s));
    filters.push(`fade=t=out:st=${outStart}:d=${round4(finishSpec.fade_out_s)}`);
  }

  return { filters, barPx };
}

function smootherstep(e0, e1, x) {
  const span = e1 - e0;
  if (!(span > 1e-9)) return x >= e1 ? 1 : 0;
  const t = clamp((x - e0) / span, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function opticalEnvelope(opt, t) {
  if (t < opt.start_s || t > opt.end_s) return 0;
  if (opt.peak_s !== null && opt.peak_s !== undefined) {
    const up = opt.peak_s > opt.start_s ? smootherstep(opt.start_s, opt.peak_s, t) : 1;
    const dn = opt.end_s > opt.peak_s ? 1 - smootherstep(opt.peak_s, opt.end_s, t) : 1;
    return clamp(t <= opt.peak_s ? up : dn, 0, 1);
  }
  const fi = opt.fade_in_s > 1e-4 ? smootherstep(opt.start_s, opt.start_s + opt.fade_in_s, t) : 1;
  const fo = opt.fade_out_s > 1e-4 ? 1 - smootherstep(opt.end_s - opt.fade_out_s, opt.end_s, t) : 1;
  return clamp(fi * fo, 0, 1);
}

function optPrng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic pure-Node linear-light optical pass (`radial_bloom`, `glint`, `vent_mist`, `flash`)
 * evaluated on a smooth quarter-res float field and bilinearly composited onto streaming RGB24 frames.
 */
async function renderOpticalPass({ rawPicturePath, outOpticalPath, opticalEvents, fps, size, frames }) {
  const [W, H] = size;
  const qW = Math.max(32, Math.floor(W / 4));
  const qH = Math.max(18, Math.floor(H / 4));
  const aspect = W / H;
  const frameBytes = W * H * 3;
  const qBuf = new Float32Array(qW * qH * 3);
  const qAlpha = new Float32Array(qW * qH);

  // Precompute static per-event colors & mist lobes
  const prepared = opticalEvents.map((opt) => {
    const cCore = parseHexRgb(opt.color);
    const cMid = parseHexRgb(opt.mid_color);
    const cOut = parseHexRgb(opt.outer_color);
    let lobes = null;
    if (opt.kind === "vent_mist") {
      const rng = optPrng(opt.seed);
      lobes = [];
      for (let i = 0; i < 14; i++) {
        lobes.push({
          ox: (rng() - 0.5) * 0.14,
          oy: (rng() - 0.5) * 0.08,
          dvx: (rng() - 0.35) * 0.14,
          dvy: (rng() - 0.5) * 0.09,
          rScale: 0.45 + rng() * 0.85,
          phase: rng() * Math.PI * 2,
          weight: 0.45 + rng() * 0.65,
        });
      }
    }
    return { opt, cCore, cMid, cOut, lobes };
  });

  // Precompute sRGB <-> linear LUTs for fast filmic shoulder rolloff
  const srgbToLin = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    srgbToLin[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }
  const linToSrgb = (v) => {
    if (v <= 0) return 0;
    if (v >= 1) return 255;
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.min(255, Math.max(0, Math.round(s * 255)));
  };

  const dec = spawn(
    "ffmpeg",
    [...FF_COMMON, "-i", rawPicturePath, "-frames:v", String(frames), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const enc = spawn(
    "ffmpeg",
    [
      ...FF_COMMON,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-s",
      `${W}x${H}`,
      "-r",
      String(fps),
      "-i",
      "pipe:0",
      "-frames:v",
      String(frames),
      "-c:v",
      "libx264",
      "-crf",
      "10",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-an",
      "-y",
      outOpticalPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );

  let decErr = "";
  let encErr = "";
  dec.stderr.on("data", (d) => {
    decErr = (decErr + d.toString("utf8")).slice(-1000);
  });
  enc.stderr.on("data", (d) => {
    encErr = (encErr + d.toString("utf8")).slice(-1000);
  });

  const decExit = new Promise((res, rej) => {
    dec.on("error", rej);
    dec.on("close", (code) => (code === 0 ? res() : rej(Error(`optical decode failed (${code}): ${decErr}`))));
  });
  const encExit = new Promise((res, rej) => {
    enc.on("error", rej);
    enc.on("close", (code) => (code === 0 ? res() : rej(Error(`optical encode failed (${code}): ${encErr}`))));
  });

  let pending = Buffer.alloc(0);
  let frameIdx = 0;

  const processFrame = (frameBuf, idx) => {
    const t = idx / fps;
    const active = [];
    for (const item of prepared) {
      const env = opticalEnvelope(item.opt, t);
      if (env > 1e-4) active.push({ ...item, env });
    }
    if (active.length === 0) return frameBuf;

    qBuf.fill(0);
    qAlpha.fill(0);
    let globalWhiteout = 0;
    let whiteR = 1;
    let whiteG = 1;
    let whiteB = 1;

    for (const item of active) {
      const { opt, env, cCore, cMid, cOut, lobes } = item;
      const u = clamp((t - opt.start_s) / Math.max(1e-6, opt.end_s - opt.start_s), 0, 1);
      const su = u * u * (3 - 2 * u);
      const cx = opt.x + (opt.x_end - opt.x) * su;
      const cy = opt.y + (opt.y_end - opt.y) * su;
      const rad = Math.max(0.005, opt.radius + (opt.radius_end - opt.radius) * su);
      const str = opt.intensity * env;

      if (opt.kind === "flash") {
        const wAmt = opt.peak_whiteout * Math.pow(env, 1.35);
        if (wAmt > globalWhiteout) {
          globalWhiteout = wAmt;
          whiteR = cCore[0];
          whiteG = cCore[1];
          whiteB = cCore[2];
        }
      }

      if (opt.kind === "vent_mist" && lobes) {
        const age = t - opt.start_s;
        for (let py = 0; py < qH; py++) {
          const ny = (py + 0.5) / qH;
          for (let px = 0; px < qW; px++) {
            const nx = (px + 0.5) / qW;
            let density = 0;
            for (let li = 0; li < lobes.length; li++) {
              const lb = lobes[li];
              const lx = cx + lb.ox + (opt.vx + lb.dvx) * age;
              const ly = cy + lb.oy + (opt.vy + lb.dvy) * age;
              const lr = rad * lb.rScale * (0.55 + 0.75 * u);
              const dx = (nx - lx) * aspect;
              const dy = ny - ly;
              const d2 = (dx * dx + dy * dy) / (lr * lr);
              if (d2 > 4.5) continue;
              const turb = 0.72 + 0.28 * Math.sin(nx * 24 + ny * 17 + lb.phase + age * 2.4);
              density += Math.exp(-d2 * 1.4) * lb.weight * turb;
            }
            if (density > 0.002) {
              const a = clamp((1 - Math.exp(-density * 0.42 * str)) * 0.72, 0, 0.75);
              const p = py * qW + px;
              qAlpha[p] = clamp(qAlpha[p] + a * (1 - qAlpha[p]), 0, 0.85);
              const bi = p * 3;
              qBuf[bi] += cCore[0] * a * 0.55;
              qBuf[bi + 1] += cCore[1] * a * 0.55;
              qBuf[bi + 2] += cCore[2] * a * 0.55;
            }
          }
        }
        continue;
      }

      // Spherical radial_bloom, glint, or flash core
      const invR = 1 / rad;
      for (let py = 0; py < qH; py++) {
        const ny = (py + 0.5) / qH;
        const dy = ny - cy;
        for (let px = 0; px < qW; px++) {
          const nx = (px + 0.5) / qW;
          const dx = (nx - cx) * aspect;
          const dist = Math.hypot(dx, dy) * invR;
          let rAdd = 0;
          let gAdd = 0;
          let bAdd = 0;

          if (opt.kind === "radial_bloom") {
            // 3-layer spherical atmospheric sunrise bloom (NO horizontal laser streak)
            const core = Math.exp(-(dist * dist) / 0.048);
            const mid = Math.exp(-dist * 2.15) * 0.82;
            const veil = 0.36 / (1 + Math.pow(dist * 1.12, 2.15));
            rAdd = (cCore[0] * core * 1.45 + cMid[0] * mid + cOut[0] * veil) * str;
            gAdd = (cCore[1] * core * 1.45 + cMid[1] * mid + cOut[1] * veil) * str;
            bAdd = (cCore[2] * core * 1.45 + cMid[2] * mid + cOut[2] * veil) * str;
          } else if (opt.kind === "glint") {
            if (dist > 3.2) continue;
            const core = Math.exp(-(dist * dist) / 0.032) * 1.35;
            const halo = Math.exp(-dist * 3.1) * 0.52;
            // Subtle symmetric 4-point diagonal diffraction (short & feathered)
            const u1 = Math.abs(dx + dy) * invR;
            const u2 = Math.abs(dx - dy) * invR;
            const star =
              (Math.exp(-u1 * 18) * Math.exp(-dist * 2.4) + Math.exp(-u2 * 18) * Math.exp(-dist * 2.4)) * 0.35;
            const e = (core + halo + star) * str;
            rAdd = (cCore[0] * (core + star) + cMid[0] * halo) * str;
            gAdd = (cCore[1] * (core + star) + cMid[1] * halo) * str;
            bAdd = (cCore[2] * (core + star) + cMid[2] * halo) * str;
            if (e < 1e-4) continue;
          } else if (opt.kind === "flash") {
            const core = Math.exp(-(dist * dist) / 0.16) * 2.4;
            const mid = Math.exp(-dist * 1.45) * 1.15;
            const outer = 0.45 / (1 + dist * dist * 1.1);
            rAdd = (cCore[0] * core + cMid[0] * mid + cOut[0] * outer) * str;
            gAdd = (cCore[1] * core + cMid[1] * mid + cOut[1] * outer) * str;
            bAdd = (cCore[2] * core + cMid[2] * mid + cOut[2] * outer) * str;
          }

          if (rAdd > 1e-5 || gAdd > 1e-5 || bAdd > 1e-5) {
            const bi = (py * qW + px) * 3;
            qBuf[bi] += rAdd;
            qBuf[bi + 1] += gAdd;
            qBuf[bi + 2] += bAdd;
          }
        }
      }
    }

    // Bilinear upsample + filmic linear-light additive/screen shoulder blend
    const out = Buffer.from(frameBuf);
    const scaleX = (qW - 1) / Math.max(1, W - 1);
    const scaleY = (qH - 1) / Math.max(1, H - 1);
    const hasMist = active.some((a) => a.opt.kind === "vent_mist");

    for (let y = 0; y < H; y++) {
      const fy = y * scaleY;
      const y0 = Math.floor(fy);
      const y1 = Math.min(qH - 1, y0 + 1);
      const ty = fy - y0;
      const ity = 1 - ty;
      const row0 = y0 * qW;
      const row1 = y1 * qW;
      const outRow = y * W * 3;

      for (let x = 0; x < W; x++) {
        const fx = x * scaleX;
        const x0 = Math.floor(fx);
        const x1 = Math.min(qW - 1, x0 + 1);
        const tx = fx - x0;
        const itx = 1 - tx;

        const w00 = itx * ity;
        const w10 = tx * ity;
        const w01 = itx * ty;
        const w11 = tx * ty;

        const i00 = (row0 + x0) * 3;
        const i10 = (row0 + x1) * 3;
        const i01 = (row1 + x0) * 3;
        const i11 = (row1 + x1) * 3;

        const addR = qBuf[i00] * w00 + qBuf[i10] * w10 + qBuf[i01] * w01 + qBuf[i11] * w11;
        const addG = qBuf[i00 + 1] * w00 + qBuf[i10 + 1] * w10 + qBuf[i01 + 1] * w01 + qBuf[i11 + 1] * w11;
        const addB = qBuf[i00 + 2] * w00 + qBuf[i10 + 2] * w10 + qBuf[i01 + 2] * w01 + qBuf[i11 + 2] * w11;

        const oi = outRow + x * 3;
        let r = srgbToLin[out[oi]];
        let g = srgbToLin[out[oi + 1]];
        let b = srgbToLin[out[oi + 2]];

        if (hasMist) {
          const ma =
            qAlpha[row0 + x0] * w00 + qAlpha[row0 + x1] * w10 + qAlpha[row1 + x0] * w01 + qAlpha[row1 + x1] * w11;
          if (ma > 1e-4) {
            r = r * (1 - ma * 0.55) + ma * 0.34;
            g = g * (1 - ma * 0.55) + ma * 0.38;
            b = b * (1 - ma * 0.55) + ma * 0.44;
          }
        }

        // Smooth shoulder optical addition: base + bloom rolled off smoothly via soft highlight curve
        const tr = r + addR;
        const tg = g + addG;
        const tb = b + addB;
        let fr = tr > 0.72 ? 0.72 + 0.28 * (1 - Math.exp(-(tr - 0.72) / 0.28)) : tr;
        let fg = tg > 0.72 ? 0.72 + 0.28 * (1 - Math.exp(-(tg - 0.72) / 0.28)) : tg;
        let fb = tb > 0.72 ? 0.72 + 0.28 * (1 - Math.exp(-(tb - 0.72) / 0.28)) : tb;

        if (globalWhiteout > 1e-4) {
          const invW = 1 - globalWhiteout;
          fr = fr * invW + whiteR * globalWhiteout;
          fg = fg * invW + whiteG * globalWhiteout;
          fb = fb * invW + whiteB * globalWhiteout;
        }

        out[oi] = linToSrgb(fr);
        out[oi + 1] = linToSrgb(fg);
        out[oi + 2] = linToSrgb(fb);
      }
    }
    return out;
  };

  for await (const chunk of dec.stdout) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= frameBytes && frameIdx < frames) {
      const raw = pending.subarray(0, frameBytes);
      pending = pending.subarray(frameBytes);
      const outBuf = processFrame(raw, frameIdx++);
      if (!enc.stdin.write(outBuf)) {
        await new Promise((r) => enc.stdin.once("drain", r));
      }
    }
  }
  enc.stdin.end();
  await Promise.all([decExit, encExit]);
}

/**
 * Apply the validated finishing graph onto `rawPicturePath`, producing CFR `outPicturePath`
 * with exact frame count, exact resolution, and canonical H.264 parameters.
 */
export async function applyPictureFinish({
  rawPicturePath,
  outPicturePath,
  workDir,
  finishSpec,
  resolvedTitles = [],
  fps,
  size,
  frames,
  durationS,
  boundaries = [],
  lutResolvedPath = null,
}) {
  const [width, height] = size;
  let sourceVideoPath = rawPicturePath;
  let opticalTempPath = null;
  const opticalEvents = Array.isArray(finishSpec.optical) ? finishSpec.optical : [];
  if (opticalEvents.length > 0) {
    opticalTempPath = path.join(workDir, `.optical_pre_${process.pid}.mp4`);
    await renderOpticalPass({
      rawPicturePath,
      outOpticalPath: opticalTempPath,
      opticalEvents,
      fps,
      size,
      frames,
    });
    sourceVideoPath = opticalTempPath;
  }

  const { filters: baseFilters, barPx } = buildBaseVideoFilters(finishSpec, {
    width,
    height,
    durationS,
    boundaries,
    lutResolvedPath,
  });

  // Collect overlay cards: explicit titles + optional burned-in captions (rendered cleanly above letterbox bars!)
  const overlayCards = [...resolvedTitles];
  if (finishSpec.captions?.burn_in && finishSpec.captions.entries.length) {
    for (let i = 0; i < finishSpec.captions.entries.length; i++) {
      const cap = finishSpec.captions.entries[i];
      overlayCards.push({
        id: `cap_${i + 1}`,
        text: cap.speaker ? `${cap.speaker}: ${cap.text}` : cap.text,
        subtitle: null,
        start_s: cap.start_s,
        end_s: cap.end_s,
        fade_s: Math.min(0.08, (cap.end_s - cap.start_s) * 0.2),
        position: "bottom_center",
        size: 0.62,
        color: "#ffffff",
        scrim: 0.62,
        letter_spacing: 0.02,
      });
    }
  }

  const overlaysDir = path.join(workDir, ".finish_overlays");
  const ffArgs = [...FF_COMMON, "-i", sourceVideoPath];
  const overlayPaths = [];

  if (overlayCards.length > 0) {
    await fs.mkdir(overlaysDir, { recursive: true });
    for (let i = 0; i < overlayCards.length; i++) {
      const card = overlayCards[i];
      const pngPath = path.join(overlaysDir, `card_${i}.png`);
      const buf = await renderTitleCardPng(card, width, height, { barPx });
      await fs.writeFile(pngPath, buf);
      overlayPaths.push(pngPath);
      const dur = Math.max(0.05, round4(card.end_s - card.start_s));
      ffArgs.push("-loop", "1", "-framerate", String(fps), "-t", String(dur), "-i", pngPath);
    }
  }

  const graphParts = [];
  const baseChain = baseFilters.length ? baseFilters.join(",") : "null";
  let curLabel = "[v0]";
  graphParts.push(`[0:v:0]${baseChain}${curLabel}`);

  for (let i = 0; i < overlayCards.length; i++) {
    const card = overlayCards[i];
    const inIdx = i + 1;
    const dur = Math.max(0.05, round4(card.end_s - card.start_s));
    const fIn = round4(Math.min(card.fade_s ?? 0.35, dur * 0.45));
    const fOut = round4(Math.min(card.fade_s ?? 0.35, dur * 0.45));
    const fOutSt = round4(Math.max(0, dur - fOut));
    const tLabel = `[ov${i}]`;
    const nextLabel = `[v${i + 1}]`;
    const alphaFades = [];
    if (fIn > 0.005) alphaFades.push(`fade=t=in:st=0:d=${fIn}:alpha=1`);
    if (fOut > 0.005) alphaFades.push(`fade=t=out:st=${fOutSt}:d=${fOut}:alpha=1`);
    const alphaStr = alphaFades.length ? `,${alphaFades.join(",")}` : "";
    graphParts.push(`[${inIdx}:v]format=rgba${alphaStr},setpts=PTS+${round4(card.start_s)}/TB${tLabel}`);
    graphParts.push(
      `${curLabel}${tLabel}overlay=0:0:eof_action=pass:shortest=0:enable='between(t,${round4(card.start_s)},${round4(card.end_s)})'${nextLabel}`,
    );
    curLabel = nextLabel;
  }

  graphParts.push(`${curLabel}fps=${fps},format=yuv420p[vout]`);

  const targetTs = Number.isInteger(fps) ? Math.max(1000, fps * 512) : Math.max(1000, Math.round(fps * 1.001) * 1000);
  const gop = Math.max(1, Math.round(fps));

  ffArgs.push(
    "-filter_complex",
    graphParts.join(";"),
    "-map",
    "[vout]",
    "-an",
    "-sn",
    "-frames:v",
    String(frames),
    "-c:v",
    "libx264",
    "-profile:v",
    "high",
    "-crf",
    "15",
    "-preset",
    "fast",
    "-g",
    String(gop),
    "-keyint_min",
    String(gop),
    "-sc_threshold",
    "0",
    "-pix_fmt",
    "yuv420p",
    "-color_range",
    "tv",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-video_track_timescale",
    String(targetTs),
    "-movflags",
    "+faststart",
    "-y",
    outPicturePath,
  );

  try {
    await exec("ffmpeg", ffArgs, EXEC_LIMITS);
  } finally {
    if (overlayPaths.length > 0) {
      await fs.rm(overlaysDir, { recursive: true, force: true }).catch(() => {});
    }
    if (opticalTempPath) {
      await fs.rm(opticalTempPath, { force: true }).catch(() => {});
    }
  }

  return {
    preset: finishSpec.preset,
    letterbox: typeof finishSpec.letterbox === "string" ? finishSpec.letterbox : finishSpec.letterbox?.label || "none",
    barPx,
    fadeInS: finishSpec.fade_in_s,
    fadeOutS: finishSpec.fade_out_s,
    dipCuts: finishSpec.dip_cuts.length,
    titleCount: resolvedTitles.length,
    opticalCount: opticalEvents.length,
    burnedCaptions: Boolean(finishSpec.captions?.burn_in),
  };
}

// ============================================================================
// Storyboard Contact Sheet (`storyboard.png`) via FFmpeg + sharp
// ============================================================================

export async function renderStoryboardSheet({
  videoPath,
  outPath,
  shots = [],
  boundaries = [],
  totalFrames,
  fps = 24,
  title = "Editorial Cut",
  revisionId = "",
  metaLine = "",
}) {
  const safeFrames = Math.max(1, Number(totalFrames || 1));
  const picks = [];
  const hasAlignedBoundaries = Array.isArray(boundaries) && boundaries.length === Math.max(0, shots.length - 1);
  let cursor = 0;
  if (Array.isArray(shots) && shots.length > 0) {
    const perShot = shots.length <= 5 ? 3 : shots.length <= 7 ? 2 : 1;
    for (let sIdx = 0; sIdx < shots.length; sIdx++) {
      const s = shots[sIdx];
      const count = Math.max(1, Number(s.framesTotal ?? 1));
      let fStart = cursor;
      let fEnd = cursor + Math.max(0, count - 1);
      if (hasAlignedBoundaries) {
        const bPrev = sIdx > 0 ? boundaries[sIdx - 1] : null;
        const bNext = sIdx < boundaries.length ? boundaries[sIdx] : null;
        // For dissolve-adjacent shots, anchor on clean non-overlapping frames so each tile reflects its own shot.
        fStart = bPrev
          ? (bPrev.transition?.endFrame ?? bPrev.cutFrame ?? cursor)
          : 0;
        fEnd = bNext
          ? Math.max(fStart, (bNext.transition?.startFrame ?? bNext.cutFrame ?? (cursor + count)) - 1)
          : safeFrames - 1;
      }
      const fMid = fStart + Math.floor(Math.max(0, fEnd - fStart) / 2);
      const local = perShot === 3 ? [fStart, fMid, fEnd] : perShot === 2 ? [fStart, fEnd] : [fMid];
      const seenLocal = new Set();
      for (const f of local) {
        const clamped = clamp(f, 0, safeFrames - 1);
        if (seenLocal.has(clamped)) continue;
        seenLocal.add(clamped);
        picks.push({ frame: clamped, label: `${sIdx + 1}. ${s.id} · f${clamped} (${(clamped / fps).toFixed(2)}s)` });
      }
      cursor += count;
    }
  }
  if (!picks.length) {
    const count = Math.min(6, safeFrames);
    for (let i = 0; i < count; i++) {
      const f = count === 1 ? 0 : Math.round((i / (count - 1)) * (safeFrames - 1));
      picks.push({ frame: f, label: `f${f} (${(f / fps).toFixed(2)}s)` });
    }
  }
  // Cap at 15 tiles (5 rows x 3 cols) for crisp >= 480px tile legibility
  const selected = picks.slice(0, 15);
  const uniqueFrames = [...new Set(selected.map((p) => p.frame))].sort((a, b) => a - b);

  const tileW = 480;
  const tileH = 270;
  const labelH = 30;
  const pad = 16;
  const cols = Math.min(3, selected.length);
  const rows = Math.ceil(selected.length / cols);
  const headerH = 68;
  const sheetW = pad + cols * (tileW + pad);
  const sheetH = headerH + pad + rows * (tileH + labelH + pad);

  const tmpDir = path.join(path.dirname(outPath), `.sb_tmp_${process.pid}_${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });
  try {
    const expr = uniqueFrames.map((f) => `eq(n\\,${f})`).join("+");
    await exec(
      "ffmpeg",
      [
        ...FF_COMMON,
        "-i",
        videoPath,
        "-vf",
        `select='${expr}',scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2:color=black`,
        "-fps_mode",
        "vfr",
        "-y",
        path.join(tmpDir, "tile_%03d.png"),
      ],
      EXEC_LIMITS,
    );

    const frameToTile = new Map();
    for (let i = 0; i < uniqueFrames.length; i++) {
      const fPath = path.join(tmpDir, `tile_${String(i + 1).padStart(3, "0")}.png`);
      frameToTile.set(uniqueFrames[i], await fs.readFile(fPath));
    }

    const svgOverlays = [];
    svgOverlays.push(
      `<rect x="0" y="0" width="${sheetW}" height="${headerH}" fill="#111827"/>` +
        `<text x="${pad}" y="30" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="20" font-weight="700" fill="#f8fafc">${escapeXml(title)}</text>` +
        `<text x="${pad}" y="52" font-family="Menlo, Consolas, monospace" font-size="12" fill="#94a3b8">${escapeXml(
          [revisionId, metaLine].filter(Boolean).join("  ·  "),
        )}</text>`,
    );

    const composites = [];
    for (let i = 0; i < selected.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (tileW + pad);
      const y = headerH + pad + row * (tileH + labelH + pad);
      const imgBuf = frameToTile.get(selected[i].frame);
      if (imgBuf) {
        composites.push({ input: imgBuf, left: x, top: y });
      }
      svgOverlays.push(
        `<rect x="${x}" y="${y + tileH}" width="${tileW}" height="${labelH}" fill="#161f30"/>` +
          `<text x="${x + 10}" y="${y + tileH + 20}" font-family="Menlo, Consolas, monospace" font-size="12" fill="#cbd5e1">${escapeXml(selected[i].label)}</text>`,
      );
    }

    const bgSvg = Buffer.from(
      `<svg width="${sheetW}" height="${sheetH}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${sheetW}" height="${sheetH}" fill="#0b101b"/>
        ${svgOverlays.join("\n")}
      </svg>`,
      "utf8",
    );

    await sharp(bgSvg).composite(composites).png({ compressionLevel: 6 }).toFile(outPath);
    return {
      path: outPath,
      width: sheetW,
      height: sheetH,
      tiles: selected.length,
      frames: selected.map((s) => s.frame),
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
