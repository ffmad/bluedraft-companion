import { Box3, Vector3 } from "three";
import { type CameraPose, type Point } from "../../packages/viewer/cameraPath.ts";
import { cameraSegment, type Reel } from "./timeline.ts";

export type Section = "top" | "front";
export type Handle = "eye" | "target";
export type XY = [number, number];

export interface Plane {
  section: Section;
  scale: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
}
export function pair(section: Section, p: Point): XY {
  return [p[0], section === "top" ? p[2] : -p[1]];
}
export function project(plane: Plane, p: Point): XY {
  const [x, y] = pair(plane.section, p);
  return [(x - plane.cx) * plane.scale + plane.width / 2, (y - plane.cy) * plane.scale + plane.height / 2];
}
// A full turn may begin and end at the same pixel. Preserve the swept path.
// Cuts are a break, never a line through the model.
export function traceCamera(doc: Reel) {
  return doc.shots.slice(1).map((b, i) => {
    const a = doc.shots[i];
    if (b.ease === "cut") return [];
    const sample = cameraSegment(doc, i);
    const count = Math.min(160, Math.max(6, Math.ceil((b.frame - a.frame) / 2), 32 * Math.abs(b.turns)));
    return Array.from({ length: count + 1 }, (_, index) => {
      const t = index / count;
      return {
        frame: a.frame + (b.frame - a.frame) * t,
        point: sample(t).eye,
      };
    });
  });
}
export function mapWindow(
  box: Box3,
  reel: Reel,
  paths: ReturnType<typeof traceCamera>,
  section: Section,
  width: number,
  height: number,
  padding: number,
): Plane {
  const b = box.clone();
  for (const { camera: c } of reel.shots) {
    b.expandByPoint(new Vector3(...c.eye));
    b.expandByPoint(new Vector3(...c.target));
  }
  for (const line of paths) for (const p of line) b.expandByPoint(new Vector3(...p.point));
  const [cx, cy] = pair(section, b.getCenter(new Vector3()).toArray());
  const size = b.getSize(new Vector3());
  const scale = Math.min(
    Math.max(1, width - 2 * padding) / Math.max(size.x, 1e-6),
    Math.max(1, height - 2 * padding) / Math.max(section === "top" ? size.z : size.y, 1e-6),
  );
  return { cx, cy, scale, width, height, section };
}
export function relocate(c: CameraPose, plane: Plane, handle: Handle, dx: number, dy: number, both = false) {
  const d: Point = [
    dx / plane.scale,
    plane.section === "front" ? -dy / plane.scale : 0,
    plane.section === "top" ? dy / plane.scale : 0,
  ];
  const move = (key: Handle) => (key === handle || both ? (c[key].map((v, i) => v + d[i]) as Point) : c[key]);
  const eye = move("eye"),
    target = move("target");
  if (Math.hypot(...eye.map((v, i) => v - target[i])) < Math.max(1e-5, 0.5 / plane.scale)) return c;
  return { eye, target, fov: c.fov };
}
export function pathAt(plane: Plane, curves: ReturnType<typeof traceCamera>, pixel: XY, threshold = 10) {
  let best = threshold,
    frame: number | undefined;
  for (const line of curves) {
    if (!line.length) continue;
    let a = project(plane, line[0].point);
    for (let i = 1; i < line.length; i++) {
      const b = project(plane, line[i].point);
      const dx = b[0] - a[0],
        dy = b[1] - a[1],
        len2 = dx * dx + dy * dy;
      if (len2 === 0) continue;
      const t = Math.max(0, Math.min(1, ((pixel[0] - a[0]) * dx + (pixel[1] - a[1]) * dy) / len2));
      const dist = Math.hypot(pixel[0] - a[0] - t * dx, pixel[1] - a[1] - t * dy);
      if (dist < best) {
        best = dist;
        frame = Math.round(line[i - 1].frame + t * (line[i].frame - line[i - 1].frame));
      }
      a = b;
    }
  }
  return frame;
}

// Project all four corners of the focus plane. Looking down or sideways
// can turn a triangular top-down cone into a quadrilateral or a rectangle.
export function footprint(camera: CameraPose, p: Plane, aspect: number) {
  const eye = new Vector3(...camera.eye),
    aim = new Vector3(...camera.target);
  const ray = aim.clone().sub(eye),
    h = ray.length() * Math.tan((camera.fov * Math.PI) / 360);
  const right = ray.clone().cross(new Vector3(0, 1, 0));
  if (right.lengthSq() < 1e-15) right.set(1, 0, 0);
  right.normalize();
  const up = right.clone().cross(ray).normalize();
  const vertices = [project(p, camera.eye)];
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      vertices.push(
        project(
          p,
          aim
            .clone()
            .addScaledVector(right, h * aspect * x)
            .addScaledVector(up, h * y)
            .toArray(),
        ),
      );
  vertices.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (points: XY[]) => {
    const hull: XY[] = [];
    for (const c of points) {
      while (hull.length > 1) {
        const [a, b] = hull.slice(-2);
        if ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) > 1e-8) break;
        hull.pop();
      }
      hull.push(c);
    }
    return hull.slice(0, -1);
  };
  return [...chain(vertices), ...chain([...vertices].reverse())]
    .map((v) => v.map((x) => x.toFixed(1)).join(","))
    .join(" ");
}
