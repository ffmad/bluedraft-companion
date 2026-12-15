import { Box3, Plane, Raycaster, Vector2, Vector3 } from "three";
import { clamp } from "./score.ts";
import type { CreationScene } from "./scene";
import type { Range } from "./motion";

type Pointer = { clientX: number; clientY: number; pointerType: string };
export type Contact =
  | { type: "slide"; slider: Range; value: number }
  | { type: "spin"; deck: number; angle: number }
  | { type: "pad"; deck: number; preset: number }
  | { type: "orbit" };
export const deltaAngle = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const pads = [-134, -118, -102, -86, -70, -54];
export function performancePad(degrees: number) {
  return pads.findIndex((a) => Math.abs(a - degrees) < 8);
}

/** Intersect the actual dial surfaces and projected glTF motion ranges.
 * The engraved pad positions live only in the authored deck experience. */
export function deckControls(film: CreationScene, canvas: HTMLCanvasElement, raster = false) {
  const ray = new Raycaster();
  const plane = new Plane(new Vector3(0, 1, 0));
  const pointer = new Vector2(),
    vec = new Vector3();
  const dials = film.hasDeck
    ? ["left", "right"].map((side) => {
        const mesh = film.parts.find((p) => p.mesh.name === "jog_platter_" + side)!.mesh;
        // A rotated bounding box grows at 45°. Use the true disc extrema.
        const bounds = new Box3().setFromObject(mesh, true);
        const center = bounds.getCenter(new Vector3());
        center.y = bounds.max.y;
        return { center, radius: bounds.getSize(new Vector3()).x * 0.5 };
      })
    : [];
  function cast(p: Pointer, y: number) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((p.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((p.clientY - rect.top) / rect.height) * 2);
    ray.setFromCamera(pointer, film.camera);
    plane.constant = -y;
    return ray.ray.intersectPlane(plane, vec);
  }
  function screen(point: Vector3) {
    const p = point.clone().project(film.camera);
    return new Vector2(
      (p.x + 1) * (raster ? canvas.width : canvas.clientWidth) * 0.5,
      (1 - p.y) * (raster ? canvas.height : canvas.clientHeight) * 0.5,
    );
  }
  function dialAngle(p: Pointer, deck: number) {
    const { center } = dials[deck];
    const point = cast(p, center.y);
    return point ? Math.atan2(center.z - point.z, point.x - center.x) : null;
  }
  function slide(p: Pointer, slider: Range) {
    const rect = canvas.getBoundingClientRect();
    const start = screen(slider.start);
    const dir = screen(slider.end).sub(start);
    const cursor = new Vector2(p.clientX - rect.left, p.clientY - rect.top).sub(start);
    const value = cursor.dot(dir) / Math.max(0.0001, dir.lengthSq());
    const distance = cursor.sub(dir.multiplyScalar(clamp(value))).length();
    return { value, distance };
  }
  function pick(p: Pointer): Contact {
    let target: Contact = { type: "orbit" };
    // Cap the hit width on a distant model, especially between two
    // adjacent faders. At close range include the ends of the paddles.
    let closest = p.pointerType === "touch" ? 24 : 21;
    for (const slider of film.sliders) {
      const { value, distance } = slide(p, slider);
      const span = screen(slider.start).distanceTo(screen(slider.end));
      if (span > 3 && distance < Math.min(closest, Math.max(11, span * 0.31))) {
        target = { type: "slide", slider, value };
        closest = distance;
      }
    }
    if (target.type === "slide") return target;
    for (const [deck, { center, radius }] of dials.entries()) {
      const v = cast(p, center.y);
      if (v && Math.hypot(v.x - center.x, v.z - center.z) < radius * 1.06)
        return { type: "spin", deck, angle: Math.atan2(center.z - v.z, v.x - center.x) };
      const pad = cast(p, center.y - radius * 0.19);
      if (!pad) continue;
      const r = Math.hypot(pad.x - center.x, pad.z - center.z) / radius;
      if (r > 1.09 && r < 1.61) {
        const preset = performancePad((Math.atan2(center.z - pad.z, pad.x - center.x) * 180) / Math.PI);
        if (preset >= 0) return { type: "pad", deck, preset };
      }
    }
    return target;
  }
  // Project interaction feedback from the same plane as hit testing, even
  // during a focus move. A fixed screen-space ring would slip off the jog.
  function track(contact: Contact, amount: number) {
    if (contact.type === "orbit") return;
    if (contact.type === "slide") {
      const { start, end } = contact.slider;
      const a = screen(start),
        b = screen(end),
        p = a.clone().lerp(b, clamp(amount));
      return { base: "M" + a.x + " " + a.y + "L" + b.x + " " + b.y, follow: "", x: p.x, y: p.y };
    }
    const { center, radius } = dials[contact.deck];
    const pad = contact.type === "pad";
    const phase = pad ? (pads[contact.preset] * Math.PI) / 180 : contact.angle;
    const point = (a: number, r = 1.02) => {
      const p = center.clone();
      p.y -= pad ? 0.19 * radius : 0;
      p.x += r * radius * Math.cos(a);
      p.z -= r * radius * Math.sin(a);
      return screen(p);
    };
    function arc(from: number, to: number, count: number, r = 1.02) {
      let d = "";
      for (let i = 0; i <= count; i++) {
        const p = point(from + ((to - from) * i) / count, r);
        d += (i ? "L" : "M") + p.x.toFixed(2) + " " + p.y.toFixed(2);
      }
      return d;
    }
    const centerMark = point(phase, pad ? 1.35 : 1.02);
    if (pad) {
      const half = Math.PI / 26;
      const a = arc(phase - half, phase + half, 8, 1.47);
      const b = arc(phase + half, phase - half, 8, 1.14);
      return { x: centerMark.x, y: centerMark.y, base: a + "L" + b.slice(1) + "Z", follow: "" };
    }
    return {
      x: centerMark.x,
      y: centerMark.y,
      base: arc(0, 2 * Math.PI, 96),
      follow: arc(phase - amount, phase, 40),
    };
  }
  // The lead-in belongs to the record labels. Derive the two screen axes
  // from the dial plane so the dial art follows the actual zoom and pitch.
  function labels() {
    return dials.flatMap(({ center, radius }, deck) => {
      const point = screen(center);
      const x = screen(center.clone().addScaledVector(right, radius)).sub(point);
      const z = screen(center.clone().addScaledVector(down, radius)).sub(point);
      // Do not draw numbers on the underside or on an edge-on platter.
      if (x.cross(z) < 640) return [];
      return [
        {
          deck,
          transform: `matrix(${x.x / 100} ${x.y / 100} ${z.x / 100} ${z.y / 100} ${point.x} ${point.y})`,
        },
      ];
    });
  }
  const right = new Vector3(1, 0, 0),
    down = new Vector3(0, 0, 1);
  return { pick, slide, dialAngle, track, labels };
}
