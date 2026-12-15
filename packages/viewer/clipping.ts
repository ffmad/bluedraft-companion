import { Box3, Vector3 } from "three";
import type { CameraPose } from "./cameraPath.ts";

/** Use actual clear space between the eye and the nearest projected corner.
 * Micron-thick lettering and display layers otherwise share depth codes at a
 * global near value. For a camera inside the set, protect close details. */
export function clipping(box: Box3, camera: CameraPose) {
  const eye = new Vector3(...camera.eye);
  const axis = new Vector3(...camera.target).sub(eye);
  const d = axis.length();
  axis.normalize();
  const min = box.min,
    max = box.max;
  const corner = new Vector3(axis.x < 0 ? max.x : min.x, axis.y < 0 ? max.y : min.y, axis.z < 0 ? max.z : min.z);
  const gap = corner.sub(eye).dot(axis);
  const span = box.getSize(new Vector3()).length();
  const interior = Math.min(span * 0.003, d * 0.006);
  const near = Math.max(1e-6, interior, Math.min(gap * 0.35, d * 0.12));
  const far = Math.max(near * 10, 5 * Math.max(d, span, box.getCenter(new Vector3()).distanceTo(eye)));
  return { near, far };
}
