// Environmental documents use metres, right-handed Y up, north toward -Z.
// Only the stage is owned by Companion. The shared Rust reader owns all terrain fields.
import { normalizeShaders, type Settings } from "../../packages/design-brain/shaders.mjs";
export type V2 = [number, number];
export type V3 = [number, number, number];
export type Op = "raise" | "lower" | "level" | "smooth" | "rock" | "soil" | "snow" | "water" | "clear" | "exclude";
export interface Stroke {
  op: Op;
  radius: number;
  strength: number;
  level?: number;
  points: V2[];
}
export interface Path {
  id: string;
  kind: "road" | "stream" | "trail";
  points: V3[];
  width: number;
  shoulder: number;
  crown: number;
}
export interface Pad {
  at: V3;
  size: V2;
  feather: number;
  yaw?: number;
  cut?: boolean;
  hardscape?: boolean;
}
export interface Peak {
  at: V2;
  size: V2;
  rise: number;
  yaw?: number;
}
export interface Climate {
  shaders?: Settings;
  strike?: number;
  strikeBearing?: number;
  strikeCycle?: boolean;
  hour: number;
  azimuth: number;
  fog: number;
  mist?: number;
  mistLevel?: number;
  mistDepth?: number;
  snow: number;
  wet: number;
  clouds: number;
  wind: number;
  precipitation: number;
  weather: "snow" | "rain" | "dry";
  exposure: number;
  water?: number;
  range?: number;
}
export interface ApertureSpec {
  moisture?: number;
  lining?: boolean;
  color?: string;
  width: number;
  height: number;
  depth: number;
  tilt: number;
  offset?: number;
}
export interface Ride {
  aperture?: ApertureSpec;
  path: string;
  diameter: number;
  front: number;
  rear: number;
  eye: V3;
  axles: string[];
  lamps: V3[];
  track?: number;
  offset?: number;
}
export interface Placed {
  id: string;
  label: string;
  project: string;
  asset: string;
  at: V3;
  scale: number;
  yaw: number;
  clip?: string;
  progress?: number;
  fixed?: boolean;
  opening?: V2;
  ride?: Ride;
  center?: boolean;
  align?: boolean;
  revision?: string;
  weathering?: number;
}
export interface Passage {
  grading?: "existing" | "level" | "covered";
  at: V3;
  yaw: number;
  width: number;
  height: number;
  depth: number;
  spacing: number;
}
export interface Blocking {
  travel?: { actor: string; distance: number; spin?: number };
  clips: { actor: string; at: number }[];
  headlights?: boolean;
}
export interface View {
  label: string;
  eye: V3;
  target: V3;
  fov: number;
  blocking?: Blocking;
}
export interface SiteLine {
  kind: "rail" | "wall" | "post" | "light";
  from: V3;
  to: V3;
  interval: number;
  height: number;
  width: number;
  fixed?: boolean;
}
export interface Emitter {
  label: string;
  at: V3;
  mount?: string;
  power: number;
  reach: number;
  glow: number;
  color: string;
  off?: boolean;
}
export interface Look {
  label: string;
  climate: Climate;
}
export interface Stage {
  looks?: Look[];
  lights?: Emitter[];
  lines?: SiteLine[];
  climate: Climate;
  objects: Placed[];
  corridors: Passage[];
  views: View[];
  start: string;
}
export interface Elevation {
  width: number;
  depth: number;
  heights: number[];
}
export interface Environment {
  version: 1;
  title: string;
  terrain: {
    seed: number;
    span: number;
    cells: number;
    relief: number;
    frequency: number;
    roughness: number;
    crags?: number;
    erosion: number;
    datum: number;
    peaks: Peak[];
    elevation?: Elevation;
  };
  paths: Path[];
  pads: Pad[];
  strokes: Stroke[];
  scatter: { rocks: number; trees: number; grass: number; gap: number };
  stage: Stage;
}
export const clamp = (x: number, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const rad = Math.PI / 180;
export const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .slice(0, 64)
    .replace(/^-|-$/g, "") || "environment";
export const unique = (label: string, used: string[]) => {
  let s = label,
    n = 1;
  while (used.includes(s)) s = label + " " + ++n;
  return s;
};
export const climates: Record<string, Climate> = {
  Clear: {
    hour: 13,
    azimuth: 215,
    clouds: 0.2,
    mist: 0,
    fog: 0.11,
    snow: 0,
    wet: 0,
    wind: 0.22,
    precipitation: 0,
    weather: "dry",
    exposure: 1,
  },
  Golden: {
    hour: 17.25,
    azimuth: 287,
    clouds: 0.27,
    mist: 0.16,
    fog: 0.26,
    snow: 0,
    wet: 0.16,
    wind: 0.27,
    precipitation: 0,
    weather: "dry",
    exposure: 1.02,
  },
  Storm: {
    hour: 15.8,
    azimuth: 241,
    clouds: 0.96,
    mist: 0.45,
    fog: 0.43,
    snow: 0,
    wet: 1,
    wind: 0.93,
    precipitation: 0.8,
    weather: "rain",
    exposure: 1.12,
  },
  Winter: {
    hour: 16.6,
    azimuth: 240,
    clouds: 0.64,
    mist: 0.27,
    fog: 0.32,
    snow: 0.86,
    wet: 0.44,
    wind: 0.35,
    precipitation: 0.52,
    weather: "snow",
    exposure: 1.02,
  },
  Night: {
    hour: 23,
    azimuth: 129,
    clouds: 0.32,
    mist: 0.14,
    fog: 0.2,
    snow: 0.2,
    wet: 0.8,
    wind: 0.2,
    precipitation: 0,
    weather: "dry",
    exposure: 1.3,
  },
};
export const starters = [
  { id: "range", label: "High country", sub: "Alpine road · snow" },
  { id: "valley", label: "Painted valley", sub: "Sandstone · trail" },
  { id: "isles", label: "Tidal basin", sub: "Water · islands" },
  { id: "blank", label: "Empty site", sub: "Flat ground · import heights" },
];
export function starter(id: string): Environment {
  const blank = id === "blank",
    sea = id === "isles",
    winter = id === "range";
  const stage: Stage = {
    climate: {
      ...climates[sea || blank ? "Clear" : winter ? "Winter" : "Golden"],
      ...(sea ? { water: 0, hour: 15.8, azimuth: 288, wind: 0.58, clouds: 0.34, fog: 0.29 } : {}),
      range: blank ? 0 : sea ? 0.153 : 1,
    },
    objects: [],
    corridors: [],
    start: "Overview",
    views: [
      {
        label: "Overview",
        eye: blank ? [27, 28, 43] : sea ? [73, 26, 69] : [31, 34, 78],
        target: blank ? [0, 0, 0] : [-4, 6, -7],
        fov: 51,
      },
    ],
  };
  const env: Environment = {
    version: 1,
    title: starters.find((s) => s.id === id)?.label || "Landscape",
    terrain: {
      seed: winter ? 341 : sea ? 1938 : 46,
      span: 240,
      cells: 384,
      relief: blank ? 0 : sea ? 17 : 16,
      frequency: 3.7,
      roughness: 0.61,
      crags: blank ? 0 : sea ? 0.4 : 0.84,
      erosion: 5,
      datum: sea ? -5.5 : 0,
      peaks: [],
    },
    paths: [],
    pads: [],
    strokes: [],
    stage,
    scatter: {
      rocks: blank ? 0 : 630,
      trees: blank ? 0 : winter ? 280 : sea ? 125 : 8,
      grass: blank ? 0 : 1800,
      gap: 1.1,
    },
  };
  if (blank) return env;
  if (sea) {
    env.terrain.peaks = [
      { at: [-53, -60], size: [61, 58], rise: 27 },
      { at: [39, 4], size: [29, 71], rise: 13, yaw: 12 },
      { at: [-30, 30], size: [32, 39], rise: 8 },
    ];
  } else {
    env.terrain.peaks = [
      { at: [-61, -27], size: [65, 110], rise: 41, yaw: 8 },
      { at: [80, -17], size: [64, 105], rise: 57, yaw: 27 },
      { at: [-47, 82], size: [40, 90], rise: 30 },
    ];
    env.paths.push({
      id: "Route 1",
      kind: winter ? "road" : "trail",
      width: winter ? 7 : 4,
      crown: 0.04,
      shoulder: 11,
      points: [
        [34, 2, 119],
        [20, 2, 92],
        [1, 2.2, 55],
        [-11, 1, 39],
        [-9, 0, 23],
        [8, 1, 0],
        [10, 1, -19],
        [-4, 2, -44],
        [1, 4, -67],
        [21, 6, -93],
        [16, 8, -119],
      ],
    });
    stage.views.push({ label: "Trail", eye: [-9, 2.8, 23], target: [6, 2, 1], fov: 60 });
  }
  return env;
}
function bad(msg: string): never {
  throw Error("Invalid environment. " + msg);
}
function obj(x: any) {
  if (!x || Array.isArray(x) || typeof x !== "object") bad("Expected a record.");
  return x;
}
function list(x: any, limit: number): any[] {
  if (!Array.isArray(x) || x.length > limit) bad("Check the number of layers.");
  return x;
}
function num(x: any, a = -10000, b = 10000): number {
  if (typeof x !== "number" || !Number.isFinite(x) || x < a || x > b)
    bad("Expected a value within " + a + " to " + b + ".");
  return x;
}
function bool(x: any) {
  if (x != null && typeof x !== "boolean") bad("Invalid switch.");
  return !!x;
}
function str(x: any, n = 128): string {
  if (typeof x !== "string" || !x.trim() || x.length > n || /[\x00-\x1f]/.test(x)) bad("Invalid name.");
  return x;
}
function vec<T extends number[]>(x: any, n: number, a = -10000, b = 10000): T {
  if (list(x, n).length !== n) bad("Missing coordinate.");
  return x.map((v: any) => num(v, a, b)) as T;
}
function xyz(x: any): V3 {
  return vec<V3>(x, 3);
}
function checkId(s: any) {
  if (/[/\\?#]/.test(str(s, 256)) || s === ".." || s === ".") bad("Invalid project.");
  return s as string;
}
function placement(o: any): Placed {
  const p: Placed = {
    id: str(obj(o).id),
    label: str(o.label),
    project: checkId(o.project),
    asset: str(o.asset, 512),
    at: xyz(o.at),
    scale: num(o.scale, 0.000001, 1e5),
    yaw: num(o.yaw),
    weathering: num(o.weathering ?? 0, 0, 1),
    fixed: bool(o.fixed),
    center: bool(o.center),
    align: bool(o.align),
  };
  if (o.revision) p.revision = str(o.revision, 512);
  if (o.clip != null) p.clip = str(o.clip);
  if (o.progress != null) p.progress = num(o.progress, 0, 1);
  if (o.opening != null) p.opening = vec<V2>(o.opening, 2, 0.1, 400);
  if (o.ride != null) {
    const r = obj(o.ride);
    p.ride = {
      path: str(r.path),
      diameter: num(r.diameter, 0.005, 200),
      front: num(r.front),
      rear: num(r.rear),
      eye: xyz(r.eye),
      axles: list(r.axles, 32).map((x) => str(x)),
      lamps: list(r.lamps, 4).map(xyz),
      offset: num(r.offset ?? 0, -100, 100),
      track: num(r.track ?? 0, 0, 200),
    };
    if (r.aperture) {
      const a = obj(r.aperture);
      if (a.color != null && !/^#[a-f0-9]{6}$/i.test(str(a.color))) bad("Invalid colour.");
      p.ride.aperture = {
        moisture: num(a.moisture ?? 0, 0, 1),
        color: a.color,
        lining: bool(a.lining),
        width: num(a.width, 0.01, 100),
        height: num(a.height, 0.01, 100),
        depth: num(a.depth, 0.01, 100),
        tilt: num(a.tilt, -80, 80),
        offset: num(a.offset ?? 0, -50, 50),
      };
      if (a.depth * Math.cos(rad * a.tilt) + (a.offset ?? 0) * Math.sin(rad * a.tilt) < 0.001)
        bad("Keep the window ahead of the eye.");
    }
    if (p.ride.front <= p.ride.rear) bad("The front contact must be ahead of the rear contact.");
  }
  return p;
}
function viewpoint(v: any): View {
  const view: View = {
    label: str(obj(v).label),
    eye: xyz(v.eye),
    target: xyz(v.target),
    fov: num(v.fov, 10, 120),
  };
  if (Math.hypot(...view.eye.map((x, i) => x - view.target[i])) < 0.0001)
    bad("Position the camera away from its target.");
  if (v.blocking != null) {
    const b = obj(v.blocking);
    const frozen: Blocking = {
      clips: list(b.clips ?? [], 128).map((m) => ({ actor: str(obj(m).actor), at: num(m.at, 0, 1) })),
    };
    if (b.travel != null)
      frozen.travel = {
        actor: str(obj(b.travel).actor),
        distance: num(b.travel.distance, 0, 1e7),
        spin: b.travel.spin != null ? num(b.travel.spin, -1e9, 1e9) : undefined,
      };
    if (b.headlights != null) frozen.headlights = bool(b.headlights);
    view.blocking = frozen;
  }
  return view;
}
// No external URLs, scripts, filesystem paths or shader snippets are evaluated.
// The terrain keys remain intact so Rust can reject unknown fields.
function readClimate(c: any) {
  const climate = { ...climates.Clear };
  if (c.shaders != null) climate.shaders = normalizeShaders(c.shaders);
  for (const key of ["clouds", "snow", "wet", "fog", "precipitation", "wind"] as const)
    climate[key] = num(c[key] ?? climate[key], 0, 1);
  climate.strike = num(c.strike ?? 0, 0, 1);
  climate.strikeBearing = num(c.strikeBearing ?? 0, 0, 360);
  climate.strikeCycle = bool(c.strikeCycle);
  climate.mist = num(c.mist ?? 0, 0, 1);
  climate.mistLevel = num(c.mistLevel ?? 3, -2000, 2000);
  climate.mistDepth = num(c.mistDepth ?? 13, 1, 150);
  climate.hour = num(c.hour ?? climate.hour, 0, 24);
  climate.azimuth = num(c.azimuth ?? climate.azimuth, 0, 360);
  climate.exposure = num(c.exposure ?? climate.exposure, 0.1, 5);
  climate.range = num(c.range ?? 1, 0, 3);
  if (c.weather != null && !["dry", "snow", "rain"].includes(c.weather)) bad("Unknown precipitation type.");
  climate.weather = c.weather ?? "dry";
  if (c.water != null) climate.water = num(c.water);
  return climate;
}
// Named looks leave water level and the surrounding landform alone.
export function weatherOnly(value: Climate) {
  const climate = readClimate(value);
  delete climate.water;
  delete climate.range;
  return climate;
}
export function parseDocument(source: string): Environment {
  if (source.length > 8388608) bad("Maximum size is 8 MiB.");
  const doc = obj(JSON.parse(source));
  if (Object.hasOwn(doc, "__proto__")) bad("Unexpected field.");
  if (doc.version !== 1) bad("Unsupported version.");
  const s = obj(doc.stage ?? {}),
    c = obj(s.climate ?? {});
  // Equivalent to Terrain::default in bluedraft-environment. Do not use
  // the (flat) empty-site preset for omitted values in native recipes.
  const terrain = {
    seed: 73,
    span: 240,
    cells: 384,
    relief: 20,
    frequency: 2.6,
    roughness: 0.56,
    crags: 0,
    erosion: 5,
    datum: 0,
    peaks: [],
    ...obj(doc.terrain),
  };
  // Before the worker has compiled the field the controls already read these
  // shapes. Geometry ranges, workload and unknown keys are checked in Rust.
  list(terrain.peaks, 64).forEach((p) => {
    vec(obj(p).at, 2);
    vec(p.size, 2);
    num(p.rise);
  });
  if (terrain.elevation != null) {
    const sample = obj(terrain.elevation);
    if (list(sample.heights, 768 * 768).length !== num(sample.width, 2, 768) * num(sample.depth, 2, 768))
      bad("Invalid elevation grid.");
  }
  const pads = list(doc.pads ?? [], 128);
  pads.forEach((p) => {
    xyz(obj(p).at);
    vec(p.size, 2);
    num(p.feather);
  });
  const strokes = list(doc.strokes ?? [], 512);
  strokes.forEach((s) => {
    str(obj(s).op);
    list(s.points, 1024).forEach((p) => vec(p, 2));
  });
  const d = num(terrain.span, 8, 4096),
    base = num(terrain.datum);
  const climate = readClimate(c);
  const looks = list(s.looks ?? [], 24).map((l) => ({
    label: str(obj(l).label, 52),
    climate: weatherOnly(obj(l.climate)),
  }));
  if (new Set(looks.map((l) => l.label)).size !== looks.length) bad("Duplicate lighting setup.");
  const objects = list(s.objects ?? [], 128).map(placement);
  const views: View[] = list(s.views ?? [], 64).map(viewpoint);
  if (!views.length)
    views.push({ label: "Overview", eye: [0.31 * d, base + 0.57 * d, 0.6 * d], target: [0, base, 0], fov: 48 });
  if (
    new Set(objects.map((o) => o.id)).size !== objects.length ||
    new Set(views.map((v) => v.label)).size !== views.length
  )
    bad("Duplicate layer or camera name.");
  const corridors: Passage[] = list(s.corridors ?? [], 24).map((v) => ({
    at: xyz(obj(v).at),
    yaw: num(v.yaw),
    width: num(v.width, 1, 120),
    height: num(v.height, 1, 120),
    depth: num(v.depth, 1, 500),
    grading:
      v.grading == null || v.grading === "existing"
        ? "existing"
        : v.grading === "level" || v.grading === "covered"
          ? v.grading
          : bad("Invalid passage mode."),
    spacing: num(v.spacing, 0.5, 100),
  }));
  if (corridors.reduce((n, p) => n + p.depth / p.spacing, 0) > 640) bad("Too many interior bays.");
  const paths = list(doc.paths ?? [], 16).map((p) => {
    str(obj(p).id);
    if (!["road", "trail", "stream"].includes(p.kind)) bad("Invalid path type.");
    if (list(p.points, 96).map(xyz).length < 2) bad("A path needs two or more points.");
    return { ...p, crown: p.crown ?? 0 };
  });
  for (const p of objects)
    if (p.ride && !paths.some((q) => q.id === p.ride?.path)) bad("A model refers to a missing path.");
  const lights: Emitter[] = list(s.lights ?? [], 64).map((e) => {
    const lamp = obj(e);
    if (!/^#[a-f0-9]{6}$/i.test(str(lamp.color))) bad("Invalid light colour.");
    return {
      at: xyz(lamp.at),
      label: str(lamp.label),
      color: lamp.color,
      power: num(lamp.power, 0, 100000),
      glow: num(lamp.glow, 0, 200),
      reach: num(lamp.reach, 0.1, 500),
      off: bool(lamp.off),
      ...(lamp.mount ? { mount: str(lamp.mount) } : {}),
    };
  });
  if (lights.some((l) => l.mount && !objects.some((o) => o.id === l.mount)))
    bad("A light refers to a missing model.");
  const lines: SiteLine[] = list(s.lines ?? [], 96).map((l) => {
    if (!["wall", "rail", "post", "light"].includes(obj(l).kind)) bad("Unknown fitting.");
    return {
      kind: l.kind,
      from: xyz(l.from),
      to: xyz(l.to),
      height: num(l.height, 0.1, 300),
      width: num(l.width, 0.01, 30),
      interval: num(l.interval, 0.1, 500),
      fixed: bool(l.fixed),
    };
  });
  if (lines.reduce((n, l) => n + Math.hypot(l.to[0] - l.from[0], l.to[2] - l.from[2]) / l.interval, 0) > 1200)
    bad("Too many fittings.");
  const out: Environment = {
    ...doc,
    title: typeof doc.title === "string" && doc.title.trim() ? str(doc.title) : "New site",
    terrain,
    paths,
    scatter: { rocks: 500, trees: 100, grass: 900, gap: 1.1, ...obj(doc.scatter ?? {}) },
    strokes,
    pads,
    stage: {
      ...(looks.length ? { looks } : {}),
      lines,
      lights,
      climate,
      objects,
      corridors,
      views,
      start: views.some((v) => v.label === s.start) ? s.start : views[0].label,
    },
  };
  return out;
}
export function encodeDocument(doc: Environment) {
  return JSON.stringify(doc, (_, v) => (typeof v === "number" ? Number(v.toFixed(6)) : v));
}
