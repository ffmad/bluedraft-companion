import { Box3, Mesh, Raycaster, Vector3 } from "three";
import type { Point } from "./cameraPath.ts";
import { framePoints, corners } from "./framing.ts";
type SampleMesh = { box: Box3; mesh: Mesh; target: boolean };
const v3 = () => new Vector3();
const axes: Point[] = [
  [0.45, 0.86, 1],
  [-0.6, 0.6, 1],
  [0.25, 1, 0.24],
  [-0.19, 0.94, -0.32],
  [1, 0.47, 0.18],
  [-1, 0.5, 0.24],
  [0.53, 0.38, -1],
  [-0.53, 0.45, -1],
  [0.12, -1, 0.26],
  [0.07, 0.08, 1],
  [1, 0.14, 0.04],
  [-1, 0.14, 0.04],
  [-0.1, 0.05, -1],
];
/** A small view probe for object focus. Prefer the current angle when a
 * part is legible. Otherwise look for a clear view of the actual geometry.
 * No normals or axis names are assumed for the model. */
export function sightline(meshes: Mesh[], targets: Mesh[], initial: Point): Point {
  if (!targets.length || !meshes.length) return initial;
  const selection = new Set(targets);
  const parts: SampleMesh[] = [],
    area = new Box3();
  let triangles = 0;
  for (const mesh of meshes) {
    if (!mesh.visible) continue;
    mesh.updateWorldMatrix(true, false);
    const g = mesh.geometry;
    triangles += (g.index?.count ?? g.attributes.position?.count ?? 0) / 3;
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingBox || g.boundingBox.isEmpty()) continue;
    const box = g.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
    const target = selection.has(mesh);
    if (target) area.union(box);
    parts.push({ box, mesh, target });
  }
  if (area.isEmpty() || triangles > 600000 || parts.length > 3000) return initial;
  const radius = area.getSize(v3()).length() * 0.5;
  if (radius < 1e-8) return initial;
  const center = area.getCenter(v3()),
    first = new Vector3(...initial).normalize();
  const cast = new Raycaster(),
    reverse = new Raycaster(),
    into = v3();
  const hitTest = (subject: boolean, max: number) => {
    let d = max;
    for (const p of parts) {
      if (p.target !== subject || !cast.ray.intersectBox(p.box, into)) continue;
      if (!p.box.containsPoint(cast.ray.origin) && into.distanceToSquared(cast.ray.origin) >= d * d) continue;
      cast.far = d;
      const hit = cast.intersectObject(p.mesh, false)[0];
      // A tight close-up may put the candidate eye inside an occluder.
      // Its back faces do not hit a forward ray with FrontSide materials.
      // Probe from just before the selected surface without mutating shared
      // materials or temporarily making the rendered object double-sided.
      if (!subject && !hit && p.box.containsPoint(cast.ray.origin)) {
        reverse.ray.origin.copy(cast.ray.at(d, into));
        reverse.ray.direction.copy(cast.ray.direction).negate();
        reverse.far = d;
        const back = reverse.intersectObject(p.mesh, false)[0];
        if (back && back.distance > 0 && back.distance < d) return d - back.distance;
      }
      if (hit && hit.distance < d) {
        if (!subject) return hit.distance;
        d = hit.distance;
      }
    }
    return d;
  };
  function score(dir: Vector3) {
    const right = new Vector3(dir.z, 0, -dir.x).normalize();
    if (!right.lengthSq()) right.set(1, 0, 0);
    const up = v3().crossVectors(dir, right);
    const origin = center.clone().addScaledVector(dir, radius * 3);
    let seen = 0,
      total = 0;
    const grid = triangles > 150000 ? [-0.42, 0, 0.42] : [-0.62, -0.29, 0, 0.29, 0.62];
    for (const y of grid)
      for (const x of grid) {
        const ray = center
          .clone()
          .addScaledVector(right, x * radius)
          .addScaledVector(up, y * radius)
          .sub(origin)
          .normalize();
        cast.set(origin, ray);
        const hit = hitTest(true, Infinity);
        if (!isFinite(hit)) continue;
        const weight = 1 - 0.47 * (x * x + y * y);
        total += weight;
        if (hitTest(false, hit - radius * 0.0001) >= hit - radius * 0.0001) seen += weight;
      }
    const coverage = seen / grid.length ** 2;
    const visible = seen / Math.max(2, total);
    const offset = dir.dot(first);
    return { value: (0.71 * coverage + 0.29 * visible) * (0.77 + 0.17 * offset + 0.06 * dir.y), coverage, visible };
  }
  let direction = initial,
    best = score(first);
  if (best.coverage > 0.19 && best.visible > 0.85) return initial;
  for (const p of axes) {
    const d = new Vector3(...p).normalize();
    if (d.dot(first) > 0.997) continue;
    const next = score(d);
    if (next.value > best.value * 1.1 + 0.01) {
      direction = d.toArray();
      best = next;
    }
  }
  return direction;
}
/** Include intermediate positions of a rotating part, not just the two
 * end stops. Keep the centre stable for a close-up of a small mechanism. */
export function frameSweptPart(bounds: Box3, dir: Point, ratio: number, fov: number) {
  return framePoints(corners(bounds), dir, ratio, fov, 0.64);
}
