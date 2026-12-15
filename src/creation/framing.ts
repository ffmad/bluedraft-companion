import * as THREE from "three";
import { DURATION, smooth, type CameraPose } from "./score.ts";
import type { motion } from "./motion";

/**
 * Fit all eight corners of a world box to a lens with independent horizontal
 * and vertical margins. In camera space, x + slope*z <= slope*distance.
 * Solving both sides of each frustum plane gives a centre shift as well as
 * the minimum dolly distance. Works for tall products, thin plates and rolls.
 */
export function fitBox(
  camera: THREE.PerspectiveCamera,
  bounds: THREE.Box3,
  aspect: number,
  width: number,
  height: number,
) {
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
  const horizontal = aspect * tan * width,
    vertical = tan * height;
  const center = bounds.getCenter(new THREE.Vector3());
  const inverse = camera.quaternion.clone().invert();
  const q = new THREE.Vector3();
  let r = -Infinity,
    l = Infinity,
    top = -Infinity,
    base = Infinity;
  const a = bounds.min,
    b = bounds.max;
  for (let k = 0; k < 8; k++) {
    q.set(k & 1 ? b.x : a.x, k & 2 ? b.y : a.y, k & 4 ? b.z : a.z)
      .sub(center)
      .applyQuaternion(inverse);
    r = Math.max(r, q.x + horizontal * q.z);
    l = Math.min(l, q.x - horizontal * q.z);
    top = Math.max(top, q.y + vertical * q.z);
    base = Math.min(base, q.y - vertical * q.z);
  }
  const distance = Math.max(((r - l) * 0.5) / horizontal, ((top - base) * 0.5) / vertical, 1);
  center.add(q.set((r + l) * 0.5, (top + base) * 0.5, 0).applyQuaternion(camera.quaternion));
  return { center, distance };
}

// A single motion envelope keeps the camera stable as controls move.
// The envelope is advisory. No sampled pose replaces an authored clip.
export function survey(root: THREE.Object3D, rig: ReturnType<typeof motion>) {
  const rest = new THREE.Box3().setFromObject(root);
  const moving = rest.clone();
  if (rig.joints) {
    const box = new THREE.Box3();
    try {
      for (let i = 0; i <= 40; i++) {
        rig.sample(22 + (i * 8.4) / 40);
        root.updateWorldMatrix(true, true);
        moving.union(box.setFromObject(root));
      }
    } finally {
      rig.sample(0);
      root.updateWorldMatrix(true, true);
    }
  }
  return { rest, moving };
}

export interface DirectorView {
  pan: number;
  elevation: number;
  zoom: number;
  turn: boolean;
  time: number;
}

export function rotation(time: number) {
  return (time * 360) / DURATION;
}

// Analytic support of the full yaw sweep of the bounds. A turntable should
// have one radius, never breathe in and out at the four broadside angles.
export function fitTurn(
  eye: THREE.PerspectiveCamera,
  box: THREE.Box3,
  elevation: number,
  width: number,
  height: number,
) {
  const a = THREE.MathUtils.degToRad(elevation);
  const cos = Math.cos(a),
    sin = Math.sin(a);
  const extent = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const r = Math.hypot(extent.x, extent.z),
    y = extent.y;
  const tan = Math.tan(THREE.MathUtils.degToRad(eye.fov) * 0.5);
  const sx = tan * eye.aspect * width,
    sy = tan * height;
  const dx = (r * Math.hypot(1, sx * cos)) / sx + y * Math.abs(sin);
  const top = r * Math.abs(sin - sy * cos) + y * Math.abs(cos + sy * sin);
  const bottom = r * Math.abs(sin + sy * cos) + y * Math.abs(cos - sy * sin);
  const center = box.getCenter(new THREE.Vector3());
  center.add(new THREE.Vector3(0, (top - bottom) / 2, 0).applyQuaternion(eye.quaternion));
  return { center, distance: Math.max(dx, (top + bottom) / 2 / sy, 1) };
}

export function frameProduct(
  eye: THREE.PerspectiveCamera,
  shot: CameraPose,
  time: number,
  study: ReturnType<typeof survey>,
  lift: number,
  manual?: { width: number; height: number; zoom: number; turn?: boolean },
) {
  const { rest, moving } = study;
  const motion = smooth(19.85, 22, time) * smooth(31.65, 31.1, time);
  const space = rest.clone();
  space.min.lerp(moving.min, motion);
  space.max.lerp(moving.max, motion);
  space.max.y += lift * smooth(4.16, 7.48, time) * smooth(14.78, 13.21, time);
  // Leave room for typography on the hero views. Only the dedicated
  // finish insert deliberately crops into the model.
  const width = manual?.width ?? 0.877;
  const height = manual?.height ?? 0.783;
  const fit = manual?.turn
    ? fitTurn(eye, space, shot.elevation, width, height)
    : fitBox(eye, space, eye.aspect, width, height);
  const zoom = manual?.zoom ?? 14 / shot.width;
  eye.position
    .set(0, 0, fit.distance / zoom)
    .applyQuaternion(eye.quaternion)
    .add(fit.center);
  return fit.distance / zoom;
}
