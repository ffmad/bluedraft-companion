import { MOUSE, TOUCH, Spherical, Vector3, type PerspectiveCamera } from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export type Point = [number, number, number];
export type CameraPose = { eye: Point; target: Point; fov: number };
export type ViewFace = "hero" | "top" | "bottom" | "side" | "left" | "front" | "back";
export type CameraMode = "orbit" | "pan";
export const faceDirections: Record<ViewFace, Point> = {
  hero: [0.72, 0.53, 0.86],
  front: [0, 0, 1],
  back: [0, 0, -1],
  top: [0, 1, 0.0001],
  bottom: [0, -1, 0.0001],
  side: [1, 0, 0],
  left: [-1, 0, 0],
};
export const faces: { id: ViewFace; label: string }[] = [
  { id: "hero", label: "3/4" },
  { id: "front", label: "Front" },
  { id: "back", label: "Rear" },
  { id: "left", label: "Left" },
  { id: "side", label: "Right" },
  { id: "top", label: "Top" },
  { id: "bottom", label: "Bottom" },
];
const tau = Math.PI * 2;

export function configureNavigation(controls: OrbitControls, mode: CameraMode) {
  controls.mouseButtons.LEFT = mode === "pan" ? MOUSE.PAN : MOUSE.ROTATE;
  controls.mouseButtons.RIGHT = mode === "pan" ? MOUSE.ROTATE : MOUSE.PAN;
  controls.touches.ONE = mode === "pan" ? TOUCH.PAN : TOUCH.ROTATE;
  controls.touches.TWO = TOUCH.DOLLY_PAN;
  controls.zoomToCursor = true;
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.rotateSpeed = 0.81;
  controls.screenSpacePanning = true;
}
export function cameraPose(camera: PerspectiveCamera, controls: OrbitControls): CameraPose {
  return { eye: camera.position.toArray(), target: controls.target.toArray(), fov: camera.fov };
}
export function applyCamera(camera: PerspectiveCamera, controls: OrbitControls, pose: CameraPose) {
  camera.position.fromArray(pose.eye);
  controls.target.fromArray(pose.target);
  if (camera.fov !== pose.fov) {
    camera.fov = pose.fov;
    camera.updateProjectionMatrix();
  }
  controls.update();
  camera.updateMatrixWorld();
}
// Drain damping on deliberate jumps. Without this, residual spin nudges the first
// frames of a shot and the last pixels of a newly focused selection.
export function settleCamera(controls: OrbitControls) {
  const damped = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = damped;
}
export function orbitOf(pose: CameraPose) {
  return new Spherical().setFromVector3(
    new Vector3().fromArray(pose.eye).sub(new Vector3().fromArray(pose.target)),
  );
}
export function fromOrbit(center: Point, orbit: Spherical, fov: number): CameraPose {
  return {
    eye: new Vector3().setFromSpherical(orbit).add(new Vector3().fromArray(center)).toArray(),
    target: [...center],
    fov,
  };
}
export function panZoom(pose: CameraPose, factor: number, min: number, max: number): CameraPose {
  const orbit = orbitOf(pose);
  orbit.radius = Math.min(max, Math.max(min, orbit.radius * factor));
  return fromOrbit(pose.target, orbit, pose.fov);
}
export function turnCamera(pose: CameraPose, yaw: number, pitch = 0): CameraPose {
  const orbit = orbitOf(pose);
  orbit.theta += yaw;
  orbit.phi = Math.min(Math.PI - 0.0001, Math.max(0.0001, orbit.phi + pitch));
  return fromOrbit(pose.target, orbit, pose.fov);
}
export function angleDifference(a: number, b: number) {
  const delta = b - a;
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}
// Move on a sphere around a migrating point of interest. Never take a chord
// through the subject, even on a 180° change or a complete turntable pass.
export function blendCamera(a: CameraPose, b: CameraPose, u: number, turns = 0): CameraPose {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const start = orbitOf(a),
    end = orbitOf(b);
  const center = new Vector3().fromArray(a.target).lerp(new Vector3().fromArray(b.target), u).toArray();
  const orbit = new Spherical(
    Math.max(start.radius, 1e-8) * Math.pow(Math.max(end.radius, 1e-8) / Math.max(start.radius, 1e-8), u),
    start.phi + (end.phi - start.phi) * u,
    start.theta + (angleDifference(start.theta, end.theta) + turns * tau) * u,
  );
  // Interpolate lens magnification logarithmically, as for distance.
  const mag = (fov: number) => Math.tan((fov * Math.PI) / 360);
  const fov = a.fov === b.fov ? a.fov : (360 / Math.PI) * Math.atan(mag(a.fov) * Math.pow(mag(b.fov) / mag(a.fov), u));
  return fromOrbit(center, orbit, fov);
}

export type Flight = { from: CameraPose; to: CameraPose; start: number; ms: number };
export function sampleFlight(flight: Flight, time: number) {
  const t = Math.min(1, Math.max(0, (time - flight.start) / Math.max(1, flight.ms)));
  return { pose: blendCamera(flight.from, flight.to, t * t * (3 - 2 * t)), done: t >= 1 };
}

export const preferStill = () =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// One-finger actions deliberately ignore the release of *both* pointers after
// a pinch. A browser cancellation is never a click.
export class GestureGuard {
  private pointers = new Set<number>();
  private blocked = false;
  private start = [0, 0];
  begin(event: Pick<PointerEvent, "pointerId" | "clientX" | "clientY" | "button">) {
    if (!this.pointers.size) this.blocked = event.button !== 0;
    this.pointers.add(event.pointerId);
    if (this.pointers.size > 1) this.blocked = true;
    this.start = [event.clientX, event.clientY];
    return !this.blocked;
  }
  move(event: Pick<PointerEvent, "pointerId" | "clientX" | "clientY">) {
    if (
      this.pointers.has(event.pointerId) &&
      Math.hypot(event.clientX - this.start[0], event.clientY - this.start[1]) > 5
    )
      this.blocked = true;
  }
  end(event: Pick<PointerEvent, "pointerId" | "type" | "clientX" | "clientY">) {
    this.move(event);
    return this.pointers.delete(event.pointerId) && !this.blocked && event.type === "pointerup";
  }
  clear() {
    this.pointers.clear();
    this.blocked = false;
  }
}
