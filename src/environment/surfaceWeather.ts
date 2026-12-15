// Shared physical surface-weather interactions for WebGPU live viewports and
// offline shot finishing: slope/shelter/wind snow deposition, shelter-entry
// thermal melt, deterministic swept tyre paths, wet-asphalt lamp reflections,
// and world-coherent vegetation wind sway.
import * as T from "three/webgpu";
import { Fn, If, Loop, uniform, uniformArray, vec2, vec3, vec4, wgslFn } from "three/tsl";
import { clamp, rad, type Environment, type Passage, type Placed, type V3 } from "./document.ts";
import { ROOM_LIMIT, type roomShapes } from "./air.ts";
import { noise } from "./noise.ts";
import type { Field, Route } from "./field.ts";
import type { Light } from "./handoff.ts";
import { nearestStation } from "./navigation.ts";

// Matches the air/atmosphere drift bearing (2.7, 0.84) so falling snow, mist,
// snowdrifts, thermal melt plumes, and vegetation sway stay physically aligned.
const WIND_BASE_X = 2.7;
const WIND_BASE_Z = 0.84;
const WIND_NORM = Math.hypot(WIND_BASE_X, WIND_BASE_Z);
export const WIND_DIR: readonly [number, number] = [WIND_BASE_X / WIND_NORM, WIND_BASE_Z / WIND_NORM];

export const TRACK_LIMIT = 32;
export const LAMP_LIMIT = 12;

export function windVector(speed: number): [number, number, number] {
  const s = clamp(Number.isFinite(speed) ? speed : 0, 0, 1);
  return [WIND_DIR[0], WIND_DIR[1], s];
}

export interface TrackPoint {
  x: number;
  z: number;
  arcS: number;
  weight: number;
}

export interface SweptTrack {
  points: TrackPoint[];
  halfTrack: number;
  tyreWidth: number;
  strength: number;
  dualSplit: number;
  bounds: [number, number, number, number];
}

export interface TrackTimeline {
  actorId: string;
  halfTrack: number;
  tyreWidth: number;
  frontAxle: number;
  rearAxle: number;
  pathIndex: number;
  offset: number;
  // Ordered by clock_s: [clock_s, x, z, station] (station is NaN for non-route actors).
  samples: [number, number, number, number][];
}

export interface WetLamp {
  position: V3;
  reach: number;
  color: [number, number, number];
  power: number;
  direction?: V3;
  cosOuter?: number;
}

export function trackUniforms() {
  return {
    trackSegs: uniform(0, "int"),
    trackPts: { value: Array.from({ length: TRACK_LIMIT }, () => new T.Vector4()) },
    trackGeom: uniform(new T.Vector4(0.95, 0.36, 0, 0)),
    trackBounds: uniform(new T.Vector4(1e9, 1e9, -1e9, -1e9)),
  };
}

export type TrackUniforms = ReturnType<typeof trackUniforms>;

export function setTrack(u: TrackUniforms, track: SweptTrack | null | undefined) {
  if (!track || track.points.length < 2 || track.strength <= 0.0001) {
    u.trackSegs.value = 0;
    u.trackGeom.value.set(0.95, 0.36, 0, 0);
    u.trackBounds.value.set(1e9, 1e9, -1e9, -1e9);
    return;
  }
  const n = Math.min(track.points.length, TRACK_LIMIT);
  for (let i = 0; i < n; i++) {
    const p = track.points[i];
    u.trackPts.value[i].set(p.x, p.z, p.arcS, p.weight);
  }
  u.trackSegs.value = Math.max(0, n - 1);
  u.trackGeom.value.set(track.halfTrack, track.tyreWidth, track.strength, track.dualSplit);
  u.trackBounds.value.set(...track.bounds);
}

export function lampUniforms() {
  return {
    lampCount: uniform(0, "int"),
    lampPos: { value: Array.from({ length: LAMP_LIMIT }, () => new T.Vector4()) },
    lampCol: { value: Array.from({ length: LAMP_LIMIT }, () => new T.Vector4()) },
    lampDir: { value: Array.from({ length: LAMP_LIMIT }, () => new T.Vector4(0, -1, 0, -2)) },
  };
}

export type LampUniforms = ReturnType<typeof lampUniforms>;

export function setWetLamps(u: LampUniforms, lamps: WetLamp[]) {
  const n = Math.min(lamps.length, LAMP_LIMIT);
  u.lampCount.value = n;
  for (let i = 0; i < n; i++) {
    const l = lamps[i];
    u.lampPos.value[i].set(l.position[0], l.position[1], l.position[2], l.reach);
    u.lampCol.value[i].set(l.color[0], l.color[1], l.color[2], l.power);
    if (l.direction && l.cosOuter != null) {
      u.lampDir.value[i].set(l.direction[0], l.direction[1], l.direction[2], l.cosOuter);
    } else {
      u.lampDir.value[i].set(0, -1, 0, -2);
    }
  }
}

function smooth01(lo: number, hi: number, x: number) {
  const t = clamp((x - lo) / Math.max(1e-6, hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

function hexToLinearRgb(hex: number): [number, number, number] {
  const c = new T.Color(hex);
  return [c.r, c.g, c.b];
}

function kelvinToLinearRgb(temp: number): [number, number, number] {
  return hexToLinearRgb(temp > 6000 ? 0xd5eaff : temp < 2600 ? 0xff4018 : 0xffdfb3);
}

export function roomLocalPoint(room: Passage, x: number, y: number, z: number) {
  const t = rad * room.yaw,
    cs = Math.cos(t),
    sn = Math.sin(t);
  const dx = x - room.at[0],
    dy = y - room.at[1],
    dz = z - room.at[2];
  return { x: dx * cs - dz * sn, y: dy, z: dx * sn + dz * cs };
}

// Pure CPU mirror of shelterStep (noise term optional/zeroed for deterministic bounds).
export function evaluateShelterCPU(
  rooms: Passage[],
  point: V3,
  windSpeed: number,
  snowpack = 0.8,
  wetBase = 0.5,
): { inside: number; meltHeat: number; meltWet: number; windShield: number } {
  let inside = 0,
    meltHeat = 0,
    meltWet = 0,
    windShield = 0;
  const [wx, wz, ws] = windVector(windSpeed);
  for (const r of rooms) {
    const ex = r.width * 0.5,
      ey = r.height,
      ez = r.depth;
    const t = rad * r.yaw,
      cs = Math.cos(t),
      sn = Math.sin(t);
    const l = roomLocalPoint(r, point[0], point[1], point[2]);
    const inFootprint = Math.abs(l.x) < ex + 0.05 && l.y > -0.45 && l.y < ey + 0.45 && l.z > -ez - 0.15 && l.z <= 1.6;
    if (inFootprint) {
      inside = 1;
      windShield = 1;
      continue;
    }
    if (l.y > -1.4 && l.y < ey + 1.4 && l.z > 1.6) {
      const outZ = l.z - 1.6;
      const reach = clamp(ex * 1.65 + 1.4, 4.5, 9.5);
      const wLocX = wx * cs - wz * sn;
      const driftX = l.x - wLocX * ws * outZ * 0.28;
      const halfW = ex * 0.94 + outZ * 0.36;
      const axial = outZ / reach;
      const lateral = Math.max(0, Math.abs(driftX) - halfW * 0.5) / Math.max(0.6, halfW * 0.78);
      const radial = Math.hypot(axial, lateral);
      const heat = 1 - smooth01(0.16, 1.0, radial);
      const dryRamp = smooth01(0.0, 0.85, outZ);
      const wet = heat * dryRamp * smooth01(0.04, 0.32, snowpack + wetBase);
      if (heat > meltHeat) meltHeat = heat;
      if (wet > meltWet) meltWet = wet;
    }
    // Leeward windbreak shadow cast by corridor mass along wind direction.
    const cx = r.at[0] - sn * (ez * 0.5),
      cz = r.at[2] - cs * (ez * 0.5);
    const relX = point[0] - cx,
      relZ = point[2] - cz;
    const along = relX * wx + relZ * wz;
    const across = Math.abs(-relX * wz + relZ * wx);
    const wakeLen = Math.max(12, ey * 3.2);
    const wakeHalf = Math.max(ex, ez * 0.32) + 2.6;
    if (along > -wakeHalf && along < wakeLen && across < wakeHalf) {
      const shield =
        smooth01(-wakeHalf, 0, along) *
        (1 - smooth01(wakeLen * 0.25, wakeLen, along)) *
        (1 - smooth01(wakeHalf * 0.55, wakeHalf, across)) *
        0.72;
      if (shield > windShield) windShield = shield;
    }
  }
  if (inside > 0.5) return { inside: 1, meltHeat: 0, meltWet: 0, windShield: 1 };
  return { inside, meltHeat, meltWet, windShield };
}

// Pure CPU mirror of windward scour vs leeward drift bias.
export function evaluateWindSnowBiasCPU(normal: V3, windSpeed: number, windShield: number) {
  const [wx, wz, ws] = windVector(windSpeed);
  const horiz = Math.hypot(normal[0], normal[2]);
  const facing = normal[0] * wx + normal[2] * wz;
  const exposure = ws * (1 - clamp(windShield, 0, 1));
  const scour = Math.max(0, -facing) * smooth01(0.06, 0.52, horiz) * exposure;
  const leeDrift = Math.max(0, facing) * smooth01(0.05, 0.48, horiz) * exposure;
  return { scour, leeDrift, bias: leeDrift * 0.44 - scour * 0.52 };
}

export function buildRouteTrack(
  env: Environment,
  field: Field,
  placed: Placed,
  currentStation: number,
  maxStation = currentStation,
  trailLength = 68,
): SweptTrack | null {
  const ride = placed.ride;
  if (!ride) return null;
  const idx = env.paths.findIndex((p) => p.id === ride.path);
  const route: Route | undefined = field.routes[idx];
  if (!route || !Number.isFinite(currentStation)) return null;
  const scale = placed.scale || 1;
  const front = ride.front * scale;
  const rear = ride.rear * scale;
  const halfTrack = Math.max(0.45, ((ride.track || 1.8) * scale) * 0.5);
  const tyreWidth = clamp(ride.diameter * scale * 0.34, 0.24, 0.52);
  const dualSplit = tyreWidth > 0.34 ? 1 : 0;
  const sHead = Math.max(currentStation, maxStation);
  const sLead = sHead + front;
  const sRear = sHead + rear;
  const sTail = Math.max(0, sLead - trailLength);
  if (sLead - sTail < 0.25) return null;

  // Allocate denser samples near the active wheelbase so leading-edge wheel
  // emergence and road curves stay smooth under close-up tracking cameras.
  const stations: number[] = [];
  const split = Math.max(sTail, sLead - Math.max(8, (front - rear) * 1.6));
  const backSteps = split > sTail + 0.5 ? 20 : 0;
  const frontSteps = TRACK_LIMIT - 1 - backSteps;
  for (let i = 0; i < backSteps; i++) {
    stations.push(sTail + ((split - sTail) * i) / backSteps);
  }
  for (let i = 0; i <= frontSteps; i++) {
    stations.push(split + ((sLead - split) * i) / Math.max(1, frontSteps));
  }

  const offset = ride.offset || 0;
  const points: TrackPoint[] = [];
  let minX = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxZ = -Infinity;
  for (const s of stations) {
    const sample = route.sample(s);
    const x = sample.x + sample.tz * offset;
    const z = sample.z - sample.tx * offset;
    // Taper weight smoothly from 1 behind the rear/mid axles down to 0 right
    // at the front tire contact patch so tracks never appear ahead of the wheels.
    const weight = 1 - smooth01(sRear + (front - rear) * 0.35, sLead + 0.12, s);
    points.push({ x, z, arcS: s, weight });
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const pad = halfTrack + tyreWidth * 2.2 + 0.75;
  return {
    points,
    halfTrack,
    tyreWidth,
    strength: 1,
    dualSplit,
    bounds: [minX - pad, minZ - pad, maxX + pad, maxZ + pad],
  };
}

export function extractShotTrackTimelines(
  env: Environment,
  field: Field,
  frames: { clock_s: number; actors?: Record<string, { translation: V3; scale?: number }> }[],
): TrackTimeline[] {
  if (!frames.length) return [];
  const sorted = [...frames].sort((a, b) => a.clock_s - b.clock_s);
  const timelines: TrackTimeline[] = [];
  const riders = env.stage.objects.filter((o) => o.ride);
  for (const o of riders) {
    const ride = o.ride!;
    const pathIndex = env.paths.findIndex((p) => p.id === ride.path);
    const route = field.routes[pathIndex];
    if (!route) continue;
    const scale = o.scale || 1;
    const halfTrack = Math.max(0.45, ((ride.track || 1.8) * scale) * 0.5);
    const tyreWidth = clamp(ride.diameter * scale * 0.34, 0.24, 0.52);
    const frontAxle = ride.front * scale;
    const rearAxle = ride.rear * scale;
    const samples: [number, number, number, number][] = [];
    for (const f of sorted) {
      const pose = f.actors?.[o.id];
      if (!pose) continue;
      const [x, , z] = pose.translation;
      const maxExt = route.length + 120;
      const s = nearestStation(route, x, z, 0, maxExt).s;
      samples.push([f.clock_s, x, z, s]);
    }
    if (samples.length) {
      timelines.push({
        actorId: o.id,
        halfTrack,
        tyreWidth,
        frontAxle,
        rearAxle,
        pathIndex,
        offset: ride.offset || 0,
        samples,
      });
    }
  }
  return timelines;
}

// Deterministic, scrubbing-invariant shot track evaluation at arbitrary clock_s.
export function sampleShotTrack(
  env: Environment,
  field: Field,
  timelines: TrackTimeline[],
  clockS: number,
  currentActors?: Record<string, { translation: V3; scale?: number }>,
): SweptTrack | null {
  for (const tl of timelines) {
    const placed = env.stage.objects.find((o) => o.id === tl.actorId);
    if (!placed?.ride) continue;
    const route = field.routes[tl.pathIndex];
    if (!route || !tl.samples.length) continue;

    // Interpolate current station and track maximum swept station up to clockS
    // strictly from the immutable timeline (never mutable frame history).
    let curStation = tl.samples[0][3];
    let maxStation = curStation;
    const eps = 1e-6;
    for (let i = 0; i < tl.samples.length; i++) {
      const [t0, , , s0] = tl.samples[i];
      if (t0 <= clockS + eps) {
        curStation = s0;
        if (s0 > maxStation) maxStation = s0;
      }
      if (i + 1 < tl.samples.length) {
        const [t1, , , s1] = tl.samples[i + 1];
        if (t0 <= clockS && clockS < t1 && t1 > t0 + eps) {
          const frac = (clockS - t0) / (t1 - t0);
          curStation = s0 + (s1 - s0) * frac;
          if (curStation > maxStation) maxStation = curStation;
          break;
        }
      }
    }
    // If live actor pose is given for this exact frame, refine current station to exact pose.
    const live = currentActors?.[tl.actorId];
    if (live) {
      const sExact = nearestStation(route, live.translation[0], live.translation[2], 0, route.length + 120).s;
      curStation = sExact;
      if (sExact > maxStation) maxStation = sExact;
    }
    return buildRouteTrack(env, field, placed, curStation, maxStation);
  }
  return null;
}

// Pure CPU mirror of track evaluation for tests.
export function evaluateTrackCPU(track: SweptTrack | null, x: number, z: number) {
  if (!track || track.points.length < 2 || track.strength <= 0) {
    return { rut: 0, berm: 0, center: 0, arcS: 0 };
  }
  const [minX, minZ, maxX, maxZ] = track.bounds;
  if (x < minX || x > maxX || z < minZ || z > maxZ) return { rut: 0, berm: 0, center: 0, arcS: 0 };
  let bestD2 = 1e12,
    bestArc = 0,
    bestW = 0;
  for (let i = 0; i < track.points.length - 1; i++) {
    const a = track.points[i],
      b = track.points[i + 1];
    const abx = b.x - a.x,
      abz = b.z - a.z;
    const denom = Math.max(abx * abx + abz * abz, 1e-6);
    const t = clamp(((x - a.x) * abx + (z - a.z) * abz) / denom, 0, 1);
    const qx = a.x + abx * t,
      qz = a.z + abz * t;
    const dx = x - qx,
      dz = z - qz;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestArc = a.arcS + (b.arcS - a.arcS) * t;
      bestW = a.weight + (b.weight - a.weight) * t;
    }
  }
  if (bestW <= 0.001) return { rut: 0, berm: 0, center: 0, arcS: bestArc };
  const dist = Math.sqrt(bestD2);
  const wheelDist = Math.abs(dist - track.halfTrack);
  const w = track.tyreWidth;
  const rut = (1 - smooth01(w * 0.28, w * 0.68, wheelDist)) * bestW * track.strength;
  const berm =
    smooth01(w * 0.48, w * 0.78, wheelDist) *
    (1 - smooth01(w * 0.82, w * 1.48, wheelDist)) *
    bestW *
    track.strength;
  const center = (1 - smooth01(track.halfTrack - w * 0.85, track.halfTrack - w * 0.32, dist)) * bestW * track.strength;
  return { rut, berm, center, arcS: bestArc };
}

// Select the highest-impact exterior + mounted active lights for wet-asphalt specular reflections.
// Excludes deep interior corridor ceiling fixtures so they never leak through solid shelter walls.
export function selectShotLamps(
  lights: (Light & { id: string })[],
  rooms: Passage[],
  focus: V3,
  lightWeights: Record<string, number> | undefined,
  transformLight: (light: Light & { id: string }) => { pos: V3; aim?: V3 },
): WetLamp[] {
  const candidates: (WetLamp & { score: number })[] = [];
  for (const l of lights) {
    const weight = lightWeights?.[l.id] ?? 1;
    const power = (l.power ?? 0) * weight;
    if (power <= 0.001) continue;
    const { pos, aim } = transformLight(l);
    // Reject fixed fixtures tucked deep inside a covered corridor (l.z < -2.0).
    if (!l.mount && rooms.some((r) => {
      const loc = roomLocalPoint(r, pos[0], pos[1], pos[2]);
      return Math.abs(loc.x) < r.width * 0.52 && loc.y > -0.2 && loc.y < r.height + 0.3 && loc.z < -1.8 && loc.z > -r.depth - 0.5;
    })) continue;
    const col = l.color != null ? hexToLinearRgb(l.color) : kelvinToLinearRgb(l.temp ?? 4800);
    const reach = Math.max(2.5, l.reach ?? (l.aim ? 38 : 11));
    const dist = Math.hypot(pos[0] - focus[0], pos[1] - focus[1], pos[2] - focus[2]);
    let direction: V3 | undefined;
    let cosOuter: number | undefined;
    if (aim) {
      const dx = aim[0] - pos[0],
        dy = aim[1] - pos[1],
        dz = aim[2] - pos[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-4) {
        direction = [dx / len, dy / len, dz / len];
        cosOuter = Math.cos(Math.min(Math.PI * 0.48, (l.angle ?? 0.55) * 1.15));
      }
    }
    // Always prioritize mounted vehicle lights (taillights/headlights) and near-field practicals.
    const mountedBoost = l.mount ? 1000 : 0;
    const score = mountedBoost + (power * reach) / Math.max(4, dist * dist * 0.12 + 4);
    candidates.push({ position: pos, reach, color: col, power, direction, cosOuter, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, LAMP_LIMIT).map(({ score: _s, ...lamp }) => lamp);
}

// Pure CPU mirror of vegetationWindWorld for unit verification.
export function evaluateVegetationWindCPU(
  localPos: V3,
  rootXZ: [number, number],
  heightScale: number,
  windSpeed: number,
  time: number,
  shield: number,
  kindWeight: number,
  steadyFactor = 1,
): V3 {
  const h = Math.max(0, localPos[1]);
  if (h <= 0 || windSpeed <= 0 || heightScale <= 0) return [0, 0, 0];
  const [wx, wz, ws] = windVector(windSpeed);
  const w = ws * (1 - clamp(shield, 0, 1));
  if (w <= 0) return [0, 0, 0];
  const flex = Math.pow(Math.min(h, 1.25), 1.65);
  const along = rootXZ[0] * wx + rootXZ[1] * wz;
  const cross = -rootXZ[0] * wz + rootXZ[1] * wx;
  const gustSpeed = 1.25 + 1.85 * w;
  const gustWave = 0.5 + 0.5 * Math.sin(along * 0.13 - time * gustSpeed + Math.sin(cross * 0.07) * 1.4);
  const swayOsc = Math.sin(time * (1.55 + 1.15 * w) + along * 0.21 + cross * 0.11);
  const flutter = Math.sin(time * (4.2 + 2.8 * w) + localPos[0] * 11.0 + localPos[2] * 9.0 + along * 0.6);
  const radial = Math.hypot(localPos[0], localPos[2]);
  const meanLean = 0.038 * steadyFactor;
  const dynAlong = (gustWave - 0.5) * 0.056 + 0.038 * swayOsc + 0.015 * radial * flutter;
  const magAlong = w * flex * (meanLean + dynAlong) * kindWeight;
  const magCross =
    w * flex * (0.022 * Math.cos(time * (1.28 + 0.9 * w) + along * 0.17 + cross * 0.23) + 0.010 * radial * flutter) * kindWeight;
  const worldDx = (wx * magAlong - wz * magCross) * heightScale;
  const worldDz = (wz * magAlong + wx * magCross) * heightScale;
  const worldDy = -0.35 * (magAlong * magAlong + magCross * magCross) * h * heightScale;
  return [worldDx, worldDy, worldDz];
}

// ============================================================================
// SHARED WEBGPU WGSL PRIMITIVES (strictly low < high smoothstep throughout!)
// ============================================================================

const shelterStepFn = wgslFn(/* wgsl */ `
fn shelterStep(acc: vec4f, w: vec3f, a: vec4f, e: vec4f, windDir: vec2f, windSpeed: f32,
               snowWet: f32) -> vec4f {
  let d = w - a.xyz;
  let lx = d.x * a.w - d.z * e.w;
  let ly = d.y;
  let lz = d.x * e.w + d.z * a.w;

  var outAcc = acc;
  // Strict shelter interior + short canopy (matches air.ts:underRoof with small floor margin).
  if (abs(lx) < e.x + 0.05 && ly > -0.45 && ly < e.y + 0.45 && lz > -e.z - 0.15 && lz <= 1.6) {
    return vec4f(1.0, 0.0, 0.0, 1.0);
  }

  // Smooth doorway thermal melt plume across exterior entry apron (lz > 1.6).
  if (outAcc.x < 0.5 && ly > -1.4 && ly < e.y + 1.4 && lz > 1.6) {
    let outZ = lz - 1.6;
    let reach = clamp(e.x * 1.65 + 1.4, 4.5, 9.5);
    let wLocX = windDir.x * a.w - windDir.y * e.w;
    let driftX = lx - wLocX * windSpeed * outZ * 0.28;
    let halfW = e.x * 0.94 + outZ * 0.36;
    let n = (ridgeNoise(w.xz * 0.37 + vec2f(1.3, -0.7)) - 0.5) * 1.75 + (sNoise(w.xz * 1.15) - 0.5) * 0.65;
    let axial = (outZ + n * smoothstep(0.0, 2.1, outZ)) / reach;
    let lateral = max(0.0, abs(driftX) - halfW * 0.5) / max(0.6, halfW * 0.78);
    let radial = sqrt(axial * axial + lateral * lateral);
    let heat = 1.0 - smoothstep(0.16, 1.0, radial);
    let dryRamp = smoothstep(0.0, 0.85, outZ);
    let wet = heat * dryRamp * smoothstep(0.04, 0.32, snowWet);
    outAcc.y = max(outAcc.y, heat);
    outAcc.z = max(outAcc.z, wet);
  }

  // Downwind windbreak shadow cast by corridor mass.
  let cx = a.x - e.w * (e.z * 0.5);
  let cz = a.z - a.w * (e.z * 0.5);
  let rel = w.xz - vec2f(cx, cz);
  let along = dot(rel, windDir);
  let across = abs(-rel.x * windDir.y + rel.y * windDir.x);
  let wakeLen = max(12.0, e.y * 3.2);
  let wakeHalf = max(e.x, e.z * 0.32) + 2.6;
  if (along > -wakeHalf && along < wakeLen && across < wakeHalf) {
    let shield = smoothstep(-wakeHalf, 0.0, along)
      * (1.0 - smoothstep(wakeLen * 0.25, wakeLen, along))
      * (1.0 - smoothstep(wakeHalf * 0.55, wakeHalf, across))
      * 0.72;
    outAcc.w = max(outAcc.w, shield);
  }
  return outAcc;
}
`, [noise]);

const finalizeShelterFn = wgslFn(/* wgsl */ `
fn finalizeShelter(s: vec4f) -> vec4f {
  if (s.x > 0.5) {
    return vec4f(1.0, 0.0, 0.0, 1.0);
  }
  return s;
}
`);

export function evaluateShelter(
  rooms: ReturnType<typeof roomShapes>,
  worldPos: T.Node<"vec3">,
  windState: T.Node<"vec3">,
  snowWet: T.Node<"float">,
) {
  const centers = uniformArray(rooms.coverAt.value, "vec4");
  const extents = uniformArray(rooms.coverExtent.value, "vec4");
  return Fn(() => {
    const acc = vec4(0, 0, 0, 0).toVar();
    Loop(rooms.coverCount, ({ i }) => {
      acc.assign(
        shelterStepFn(
          acc,
          worldPos,
          centers.element(i),
          extents.element(i),
          windState.xy,
          windState.z,
          snowWet,
        ) as T.Node<"vec4">,
      );
    });
    return finalizeShelterFn(acc) as T.Node<"vec4">;
  })();
}

const trackSegStepFn = wgslFn(/* wgsl */ `
fn trackSegStep(best: vec4f, xz: vec2f, a: vec4f, b: vec4f) -> vec4f {
  let ab = b.xy - a.xy;
  let denom = max(dot(ab, ab), 0.000001);
  let t = clamp(dot(xz - a.xy, ab) / denom, 0.0, 1.0);
  let q = mix(a.xy, b.xy, t);
  let d = xz - q;
  let d2 = dot(d, d);
  if (d2 < best.x) {
    let dir = ab / sqrt(denom);
    let side = d.x * dir.y - d.y * dir.x;
    return vec4f(d2, mix(a.z, b.z, t), mix(a.w, b.w, t), side);
  }
  return best;
}
`);

const trackResolveFn = wgslFn(/* wgsl */ `
fn trackResolve(best: vec4f, geom: vec4f, xz: vec2f) -> vec4f {
  if (best.x > 1.0e8 || best.z <= 0.001 || geom.z <= 0.001) {
    return vec4f(0.0);
  }
  let dist = sqrt(best.x);
  let halfTrack = geom.x;
  let w = geom.y;
  let strength = geom.z * best.z;
  let arcS = best.y;
  // Subtle organic wheel wobble (< 2.5 cm) so tracks look physically driven.
  let wander = (sNoise(vec2f(arcS * 0.27, 1.7)) - 0.5) * 0.045;
  let wheelDist = abs(dist - halfTrack + wander);
  let grain = 0.78 + 0.22 * sNoise(vec2f(wheelDist * 14.0, arcS * 0.42));
  // Dual-wheel shoulder profile for wide heavy vehicles (geom.w > 0.5).
  let innerGroove = select(1.0, 0.86 + 0.14 * smoothstep(0.015, 0.075, abs(wheelDist)), geom.w > 0.5);
  let rut = (1.0 - smoothstep(w * 0.28, w * 0.68, wheelDist)) * strength * grain * innerGroove;
  let berm = smoothstep(w * 0.48, w * 0.78, wheelDist)
    * (1.0 - smoothstep(w * 0.82, w * 1.48, wheelDist))
    * strength
    * (0.68 + 0.32 * ridgeNoise(xz * 2.4 + vec2f(arcS * 0.31)));
  // World-locked staggered tyre lug tread (strictly anti-aliased with fwidth).
  let stride = arcS * 4.35 + wheelDist * 1.75 + 0.35 * step(0.0, best.w);
  let fw = fwidth(stride);
  let tread = rut * (1.0 - smoothstep(0.14, 0.46, fw))
    * (1.0 - smoothstep(0.16, 0.30 + fw, abs(fract(stride) - 0.5)));
  let center = (1.0 - smoothstep(max(0.05, halfTrack - w * 0.85), max(0.12, halfTrack - w * 0.32), dist)) * strength;
  return vec4f(clamp(rut, 0.0, 1.0), clamp(berm, 0.0, 1.0), clamp(tread, 0.0, 1.0), clamp(center, 0.0, 1.0));
}
`, [noise]);

export function evaluateSweptTrack(tracks: TrackUniforms, worldXZ: T.Node<"vec2">) {
  const pts = uniformArray(tracks.trackPts.value, "vec4");
  return Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar();
    const b = tracks.trackBounds;
    const inBox = tracks.trackSegs
      .greaterThan(0)
      .and(worldXZ.x.greaterThanEqual(b.x))
      .and(worldXZ.y.greaterThanEqual(b.y))
      .and(worldXZ.x.lessThanEqual(b.z))
      .and(worldXZ.y.lessThanEqual(b.w));
    If(inBox, () => {
      const best = vec4(1e9, 0, 0, 0).toVar();
      Loop(tracks.trackSegs, ({ i }) => {
        best.assign(
          trackSegStepFn(best, worldXZ, pts.element(i), pts.element(i.add(1))) as T.Node<"vec4">,
        );
      });
      out.assign(trackResolveFn(best, tracks.trackGeom, worldXZ) as T.Node<"vec4">);
    });
    return out;
  })();
}

// Physically based GGX wet-film specular reflection for active practical & vehicle lights.
const wetLampStepFn = wgslFn(/* wgsl */ `
fn wetLampStep(acc: vec3f, w: vec3f, n: vec3f, eye: vec3f, rough: f32,
               lPos: vec4f, lCol: vec4f, lDir: vec4f) -> vec3f {
  let toL = lPos.xyz - w;
  let d = length(toL);
  let maxDist = lPos.w * 2.35;
  if (d < 0.05 || d > maxDist || lCol.w <= 0.001) { return acc; }
  let L = toL / d;
  let NoL = dot(n, L);
  if (NoL <= 0.01) { return acc; }

  // Spotlight cone attenuation when light carries a forward aim (lDir.w > -1.0).
  var spot = 1.0;
  if (lDir.w > -1.0) {
    let cosTheta = dot(-L, normalize(lDir.xyz));
    let cosInner = min(0.999, lDir.w + 0.14);
    spot = smoothstep(lDir.w, cosInner, cosTheta);
    if (spot <= 0.001) { return acc; }
  }

  let V = normalize(eye - w);
  let NoV = max(dot(n, V), 0.02);
  let H = normalize(L + V);
  let NoH = max(dot(n, H), 0.0);
  let VoH = max(dot(V, H), 0.0);

  let a = max(0.055, rough * rough);
  let a2 = a * a;
  let denom = NoH * NoH * (a2 - 1.0) + 1.0;
  let D = a2 / (3.14159265 * max(0.0001, denom * denom));
  let F = 0.028 + 0.972 * pow(1.0 - VoH, 5.0);
  let k = (rough + 1.0) * (rough + 1.0) * 0.125;
  let gV = NoV / (NoV * (1.0 - k) + k);
  let gL = NoL / (NoL * (1.0 - k) + k);
  let spec = (D * F * gV * gL) / max(0.001, 4.0 * NoV * NoL);

  let fade = clamp(1.0 - d / maxDist, 0.0, 1.0);
  let att = (lCol.w * spot * fade * fade) / (1.0 + d * d * 0.42);
  let grazing = 0.50 + 0.90 * pow(1.0 - NoV, 2.3);
  return acc + lCol.rgb * min(spec * att * NoL * grazing * 0.24, 2.4);
}
`);

export function evaluateWetLampReflections(
  lamps: LampUniforms,
  worldPos: T.Node<"vec3">,
  wetNormal: T.Node<"vec3">,
  eyePos: T.Node<"vec3">,
  roughness: T.Node<"float">,
  wetMask: T.Node<"float">,
) {
  const posArr = uniformArray(lamps.lampPos.value, "vec4");
  const colArr = uniformArray(lamps.lampCol.value, "vec4");
  const dirArr = uniformArray(lamps.lampDir.value, "vec4");
  return Fn(() => {
    const acc = vec3(0, 0, 0).toVar();
    If(lamps.lampCount.greaterThan(0).and(wetMask.greaterThan(0.01)), () => {
      Loop(lamps.lampCount, ({ i }) => {
        acc.assign(
          wetLampStepFn(
            acc,
            worldPos,
            wetNormal,
            eyePos,
            roughness,
            posArr.element(i),
            colArr.element(i),
            dirArr.element(i),
          ) as T.Node<"vec3">,
        );
      });
    });
    // Soft tone compression preserves chroma and matches post-AgX display dynamic range.
    const scaled = acc.mul(wetMask);
    return scaled.div(scaled.add(1.0).max(1.0)).mul(1.35);
  })();
}

// Shared world-coherent cantilever wind sway + traveling gust wave for foliage.
// Outputs world-space metres directly (Three.js InstancedMesh applies instanceMatrix
// before positionNode, so positionLocal is already in world/group space).
export const vegetationWindWorld = wgslFn(/* wgsl */ `
fn vegetationWindWorld(localPos: vec3f, rootXZ: vec2f, scaleYawShield: vec4f,
                       windState: vec4f, steadyFactor: f32) -> vec3f {
  let h = max(0.0, localPos.y);
  let heightScale = scaleYawShield.x;
  let w = windState.z * (1.0 - clamp(scaleYawShield.z, 0.0, 1.0));
  if (h <= 0.0001 || w <= 0.0001 || heightScale <= 0.0001) { return vec3f(0.0); }
  let flex = pow(min(h, 1.25), 1.65);
  let along = dot(rootXZ, windState.xy);
  let crossCoord = -rootXZ.x * windState.y + rootXZ.y * windState.x;
  let t = windState.w;
  let gustSpeed = 1.25 + 1.85 * w;
  let gustWave = 0.5 + 0.5 * sin(along * 0.13 - t * gustSpeed + sin(crossCoord * 0.07) * 1.4);
  let swayOsc = sin(t * (1.55 + 1.15 * w) + along * 0.21 + crossCoord * 0.11);
  let flutter = sin(t * (4.2 + 2.8 * w) + localPos.x * 11.0 + localPos.z * 9.0 + along * 0.6);
  let radial = length(localPos.xz);
  let kindWeight = scaleYawShield.w;
  let meanLean = 0.038 * steadyFactor;
  let dynAlong = (gustWave - 0.5) * 0.056 + 0.038 * swayOsc + 0.015 * radial * flutter;
  let magAlong = w * flex * (meanLean + dynAlong) * kindWeight;
  let magCross = w * flex
    * (0.022 * cos(t * (1.28 + 0.9 * w) + along * 0.17 + crossCoord * 0.23) + 0.010 * radial * flutter)
    * kindWeight;
  let worldDx = (windState.x * magAlong - windState.y * magCross) * heightScale;
  let worldDz = (windState.y * magAlong + windState.x * magCross) * heightScale;
  let worldDy = -0.35 * (magAlong * magAlong + magCross * magCross) * h * heightScale;
  return vec3f(worldDx, worldDy, worldDz);
}
`);

export function surfaceWeatherEnabled(climate?: { shaders?: { enabled?: boolean } } | null) {
  return climate?.shaders?.enabled !== false;
}

export const hasDynamicSurfaceWeather = (env: Environment, plan?: { surface_detail?: number; travel?: unknown }) => {
  if (plan?.surface_detail) return true;
  if (!surfaceWeatherEnabled(env.stage.climate)) return false;
  const c = env.stage.climate;
  return Boolean(
    plan?.travel ||
      c.snow > 0.01 ||
      c.wet > 0.01 ||
      c.wind > 0.01 ||
      env.stage.corridors.length > 0,
  );
};
