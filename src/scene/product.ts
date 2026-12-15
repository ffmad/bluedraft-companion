import { Box3, Vector3 } from "three";
import type { SceneStage } from "./stage.ts";
import type { Actor } from "./actors.ts";
import { isMomentaryJoint } from "../../packages/viewer/stageJoints.ts";
import { freeSpin } from "../../packages/viewer/performance.ts";
import { corners, framePoints, shotDirection } from "../../packages/viewer/framing.ts";
import { type Point, type CameraPose, orbitOf, fromOrbit } from "../../packages/viewer/cameraPath.ts";
import { sightline } from "../../packages/viewer/sightline.ts";
import { uid, sample, screenRatio, type Shot, type Reel, type StagePose } from "./timeline.ts";

type Objects = StagePose["objects"];
const distance = (b: Box3) => b.getSize(new Vector3()).length();
function chosen(a: Actor) {
  // A tiny switch should not outrank a movement that changes the silhouette.
  // Give continuous motion a small advantage when the visible areas match.
  return a.joints
    .flatMap((j) => {
      if (j.driven_by || isMomentaryJoint(j) || j.range[0] === j.range[1]) return [];
      const ids = new Set(j.part_ids),
        group = a.parts.filter((p) => ids.has(p.partId)).map((p) => p.mesh);
      const box = new Box3();
      for (const m of group) box.expandByObject(m);
      if (box.isEmpty() || !distance(box)) return [];
      const [wide, high] = box
        .getSize(new Vector3())
        .toArray()
        .sort((a, b) => b - a);
      return [{ j, group, box, importance: wide * high * (freeSpin(j) ? 1.2 : 1) }];
    })
    .sort((a, b) => b.importance - a.importance)[0];
}
const offset = (axis: Point, yaw: number, tilt = 0): Point => {
  const d = new Vector3(...axis).normalize().applyAxisAngle(new Vector3(0, 1, 0), yaw);
  d.y = Math.max(0.14, d.y + tilt);
  return d.normalize().toArray();
};
function back(camera: CameraPose, ratio: number) {
  const o = orbitOf(camera);
  o.radius *= ratio;
  return fromOrbit(camera.target, o, camera.fov);
}
/** An editable, silent ten-second product cut. Every angle and control is
 * derived from world geometry. Only the first shot deliberately crops the
 * object. The other sequences are checked independently, so the assembly
 * cannot pull the closing beauty shot away. No pre-rendered frames. */
export function product(stage: SceneStage, seed: Reel, initial: Objects): Reel {
  const a = stage.items[0],
    id = a.id,
    base = { ...initial[id], spread: 0 },
    still = { ...initial, [id]: base };
  const aspect = screenRatio(seed.aspect);
  const { track: _, ...template } = seed;
  const doc: Reel = { ...template, shots: [], clips: {}, style: { ...seed.style, grid: false } };
  stage.pose(still, {}, 0);
  const detail = chosen(a);
  const rest = stage.bounds.clone(),
    scale = distance(rest);
  const finger = detail?.j,
    spin = finger && freeSpin(finger);
  const hero: Point = [0.55, 0.6, 1];
  // A wide, flat piece reads as a thin stripe in a vertical frame. Look
  // along its major axis from above while retaining a true upright horizon.
  const extents = rest.getSize(new Vector3());
  const tall =
    aspect < 0.93 &&
    Math.max(extents.x, extents.z) > Math.max(extents.y * 2.6, Math.min(extents.x, extents.z) * 1.26);
  const shot = (normal: Point, side: Point): Point =>
    !tall ? normal : extents.x > extents.z ? side : [side[2], side[1], -side[0]];
  const pose = (fraction = 0, spread = 0): Objects => {
    const joints = { ...base.joints };
    if (finger) {
      const from = joints[finger.id],
        [l, h] = finger.range;
      const far = spin ? from + 360 : Math.abs(h - from) > Math.abs(l - from) ? h : l;
      joints[finger.id] = from + fraction * (far - from);
    }
    return { ...still, [id]: { ...base, joints, spread } };
  };
  const whole = (o: Objects, direction: Point, fill = 0.86, lens = 26): CameraPose => {
    stage.pose(o, {}, 0);
    return framePoints(stage.points(), direction, aspect, lens, fill);
  };
  const push = (
    frame: number,
    cam: CameraPose,
    objects: Objects,
    angle: number,
    power: number,
    elevation: number,
    ease: Shot["ease"] = "smooth",
  ) => {
    doc.shots.push({
      id: uid(),
      frame,
      caption: "",
      camera: cam,
      objects,
      ease,
      turns: 0,
      light: { angle, power, elevation },
    });
  };
  // Short macro sweep over a visible mechanism where it occupies an
  // appreciable fraction of the body. A long lens keeps the eye outside.
  const accent = detail && distance(detail.box) > scale * 0.065 && distance(detail.box) < scale * 0.72 && detail;
  const dir = accent
    ? sightline(
        a.parts.map((p) => p.mesh),
        accent.group,
        [0.15, 1.1, 1],
      )
    : hero;
  const close = (angle: number, elevation: number, factor: number) => {
    const axis = offset(dir, angle, elevation);
    const medium = framePoints(stage.points(), axis, aspect, 22, 1.25);
    if (!accent) return back(medium, factor);
    const focus = framePoints(corners(accent.box), axis, aspect, 24, aspect < 1 ? 0.91 : 0.8);
    const o = orbitOf(focus);
    o.radius = Math.max(scale * 0.62, o.radius * factor);
    return fromOrbit(focus.target, o, focus.fov);
  };
  push(0, close(-0.29, -0.2, 0.91), pose(), -59, 0.91, 29);
  push(55, close(0.18, 0.1, 1.08), pose(spin ? 0.6 : 0), 36, 1.11, 58, "linear");
  // The far end of a bounded hinge can be a closed case. Resolve back to
  // the artist's starting pose here, before separating the construction.
  const action = pose(spin ? 0.6 : 1);
  push(56, whole(action, shot([-0.88, 0.46, 1], [-1, 1.85, -0.14]), 0.87), action, 48, 1.08, 63, "cut");
  push(127, whole(still, shot([0.09, 0.48, 1], [-1, 0.63, 0.23]), 0.89), spin ? pose(1.25) : still, -20, 1.14, 38);
  const apart = pose(0, a.canSpread ? 0.57 : 0);
  push(128, whole(apart, shot([0.89, 1.23, 1], [1, 0.6, 0.17]), 0.86, 31), apart, 12, 1.23, 54, "cut");
  push(162, whole(apart, shot([0.36, 0.78, 1], [1, 0.86, -0.025]), 0.88, 29), apart, 63, 1.06, 48, "linear");
  push(216, whole(still, shot([-0.52, 0.47, 1], [1, 1.39, -0.22]), 0.87), still, 94, 1.14, 53, "ease-out");
  push(217, whole(still, shot([-0.19, 1.48, 1], [1, 1.61, 0.28]), 0.86), still, 37, 1.1, 59, "cut");
  push(300, whole(still, shot(hero, [1, 4.6, 0.012]), 0.865), spin ? pose(0.61) : still, -11, 1.01, 49);
  for (const [lo, hi] of [
    [2, 3],
    [4, 6],
    [7, 8],
  ]) {
    let ratio = 1;
    for (let i = lo; i < hi; i++) {
      const f = doc.shots[i].frame,
        span = doc.shots[i + 1].frame - f;
      for (let j = 0; j <= 16; j++) {
        const t = f + Math.round((span * j) / 16);
        const { objects, camera: c } = sample(doc, t);
        stage.pose(objects, {}, t);
        const safe = framePoints(stage.points(), shotDirection(c), aspect, c.fov, 0.925, new Vector3(...c.target));
        ratio = Math.max(ratio, orbitOf(safe).radius / orbitOf(c).radius);
      }
    }
    if (ratio > 1) for (let i = lo; i <= hi; i++) doc.shots[i].camera = back(doc.shots[i].camera, ratio * 1.002);
  }
  return doc;
}
