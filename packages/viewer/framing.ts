import { Box3, Vector3 } from "three";
import type { CameraPose, Point } from "./cameraPath.ts";
export function corners(box: Box3) {
  const result: Vector3[] = [];
  for (const x of [box.min.x, box.max.x])
    for (const y of [box.min.y, box.max.y])
      for (const z of [box.min.z, box.max.z]) result.push(new Vector3(x, y, z));
  return result;
}
export function shotDirection(camera: CameraPose): Point {
  return new Vector3(...camera.eye)
    .sub(new Vector3(...camera.target))
    .normalize()
    .toArray();
}
/** Solve the camera distance in screen space using all eight corners of
 * each part. The denominator includes the part's own camera-space depth,
 * so a close front corner is never sacrificed to fit the back of a room. */
export function framePoints(
  points: Vector3[],
  direction: Point,
  aspect: number,
  fov = 31,
  margin = 0.88,
  target?: Vector3,
): CameraPose {
  const forward = new Vector3(...direction).normalize();
  if (!forward.lengthSq()) forward.set(0, 0, 1);
  const right = new Vector3(forward.z, 0, -forward.x).normalize();
  if (!right.lengthSq()) right.set(1, 0, 0);
  const up = new Vector3().crossVectors(forward, right);
  const vertical = Math.tan((fov * Math.PI) / 360) * margin,
    horizontal = vertical * aspect;
  const center = target?.clone() ?? new Box3().setFromPoints(points).getCenter(new Vector3());
  const v = new Vector3();
  function solve() {
    let distance = 0.0001,
      x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity;
    for (const p of points) {
      v.copy(p).sub(center);
      const x = v.dot(right),
        y = v.dot(up),
        z = v.dot(forward);
      // Fitting a translated frustum is a 1-D interval intersection on
      // each axis. Solve both the optimal offset and distance in one pass.
      x0 = Math.min(x0, x - horizontal * z);
      x1 = Math.max(x1, x + horizontal * z);
      y0 = Math.min(y0, y - vertical * z);
      y1 = Math.max(y1, y + vertical * z);
      distance = Math.max(distance, z + 0.0001);
      if (target) distance = Math.max(distance, z + Math.abs(x) / horizontal, z + Math.abs(y) / vertical);
    }
    if (!target && points.length) {
      center.addScaledVector(right, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2);
      distance = Math.max(distance, ((x1 - x0) * 0.5) / horizontal, ((y1 - y0) * 0.5) / vertical);
    }
    return distance;
  }
  const distance = solve();
  return { eye: forward.multiplyScalar(distance).add(center).toArray(), target: center.toArray(), fov };
}
