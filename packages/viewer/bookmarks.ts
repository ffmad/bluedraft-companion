import { nearCamera, type ViewTake, type ViewSample } from "./performance.ts";
import { angleDifference, orbitOf } from "./cameraPath.ts";
import { normalElevation, type Lamp } from "./relight.ts";

export interface Bookmark {
  id: string;
  scope: string;
  at: number;
  name: string;
  preview: string;
  view: ViewTake;
}
export type ViewShelf = {
  revision: string;
  read: () => ViewTake | undefined;
  preview: () => HTMLCanvasElement | undefined;
  restore: (view: ViewTake) => void;
  animate: (tour: ViewTake) => void;
};
export function createViewPreview(canvas?: HTMLCanvasElement) {
  if (!canvas || !canvas.width || !canvas.height) return "";
  try {
    const tile = document.createElement("canvas");
    const scale = Math.min(320 / canvas.width, 210 / canvas.height);
    tile.width = Math.max(1, Math.round(canvas.width * scale));
    tile.height = Math.max(1, Math.round(canvas.height * scale));
    const ctx = tile.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(canvas, 0, 0, tile.width, tile.height);
    return tile.toDataURL("image/webp", 0.86);
  } catch {
    return "";
  }
}
function span(a: ViewSample, b: ViewSample) {
  const one = orbitOf(a.camera),
    two = orbitOf(b.camera);
  const angle = Math.hypot(angleDifference(one.theta, two.theta), two.phi - one.phi);
  const size = Math.abs(Math.log(Math.max(1e-7, one.radius) / Math.max(1e-7, two.radius)));
  const shift =
    Math.hypot(...a.camera.target.map((v, i) => v - b.camera.target[i])) / Math.max(1e-7, one.radius, two.radius);
  return Math.round(Math.min(96, Math.max(42, (0.85 + angle * 0.62 + size * 0.48 + shift * 0.76) * 30)));
}
export const maxBookmarks = 12;
/** Convert different window shapes to the first composition, retaining the
 * full framing of every shot. Distances and travel are relative, never metric. */
export function tourOf(views: ViewTake[], subject: string): ViewTake {
  if (views.length < 2 || views.length > maxBookmarks) throw Error("Invalid tour length");
  const aspect = views[0].aspect;
  const samples: ViewSample[] = [];
  const lit = views.some((v) => !!v.lamp);
  const fallback: Lamp = { power: 1, angle: 0, elevation: normalElevation };
  for (const v of views) {
    const sample = v.samples[0],
      prev = samples.at(-1);
    const current: ViewSample = { ...sample, frame: 0, aspect: v.aspect, camera: sample.camera };
    // Produce the delivery FOV just once in fromView. Keep authored camera
    // positions in source coordinates, including any vertical framing.
    if (lit) current.lamp = v.lamp ? { ...v.lamp } : fallback;
    if (prev) current.frame = prev.frame + span(prev, current);
    samples.push(current);
  }
  return { aspect, samples, dark: views[0].dark, lamp: views[0].lamp, subject, tour: true };
}
export function restoreFraming(view: ViewTake, aspect: number) {
  return nearCamera(view.samples[0].camera, [0, 0, 0], view.aspect, aspect);
}
