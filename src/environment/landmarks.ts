import { type Stage, slug, weatherOnly } from "./document.ts";
import type { Seat } from "./journey.ts";

// Only reference local named data. A link never provides external model URLs,
// paths, raw transforms, playback, or a replacement environment document.
export interface Landmark {
  camera?: string;
  look?: string;
  ride?: { seat: Seat; at: number; speed: number; sync: boolean };
}
export const driveSpeeds = [2, 5, 8, 12, 16, 24];
export function readLandmark(stage: Stage, hash: string): Landmark {
  if (!hash.startsWith("#") || hash.length > 3000) return {};
  const p = new URLSearchParams(hash.slice(1)),
    loc: Landmark = {};
  const camera = stage.views.find((v) => v.label === p.get("camera"));
  const look = stage.looks?.find((l) => l.label === p.get("look"));
  if (camera) loc.camera = camera.label;
  if (look) loc.look = look.label;
  const seat = p.get("seat"),
    raw = p.get("at")?.trim();
  if ((seat === "cab" || seat === "side" || seat === "chase") && raw && Number.isFinite(+raw) && +raw >= 0) {
    const speed = Number(p.get("speed"));
    loc.ride = { seat, at: +raw, speed: driveSpeeds.includes(speed) ? speed : 8, sync: p.get("sync") === "1" };
  }
  return loc;
}
export function matchesLook(stage: Stage) {
  const set = JSON.stringify(weatherOnly(stage.climate));
  return stage.looks?.find((l) => JSON.stringify(weatherOnly(l.climate)) === set)?.label;
}
// One named camera can yield several lighting comparisons or sampled drive poses.
// Bound each segment independently so a long site title cannot hide the station.
export function takeName(
  site: string,
  camera: string,
  look: string | undefined,
  ride?: Pick<NonNullable<Landmark["ride"]>, "seat" | "at">,
) {
  const parts = [slug(site), slug(camera)];
  if (look) parts.push(slug(look));
  if (ride) parts.push(ride.seat, ride.at.toFixed(2).replace(".", "p") + "m");
  return parts.join("-");
}

export function localAddress(source: string, id: string, scope: string | undefined, l: Landmark) {
  const src = new URL(source);
  const url = new URL(src.pathname, src.origin);
  if (scope) {
    url.searchParams.set("space", scope);
    url.searchParams.set("tab", "environments");
  } else url.searchParams.set("section", "environments");
  url.searchParams.set("world", id);
  const fragment = new URLSearchParams();
  if (l.camera) fragment.set("camera", l.camera);
  if (l.look) fragment.set("look", l.look);
  if (l.ride) {
    fragment.set("seat", l.ride.seat);
    fragment.set("at", String(l.ride.at));
    fragment.set("speed", String(l.ride.speed));
    if (l.ride.sync) fragment.set("sync", "1");
  }
  url.hash = fragment.toString();
  return url.href;
}
