import { directed } from "./actions";
import { freeSpin, nearCamera, type ViewTake } from "../../packages/viewer/performance.ts";
import { isMomentaryJoint } from "../../packages/viewer/stageJoints.ts";
import { turnCamera } from "../../packages/viewer/cameraPath.ts";
import { limits } from "./timeline";
import { Box3, Vector3 } from "three";
import { sightline, frameSweptPart } from "../../packages/viewer/sightline.ts";
import { type Reel, type ClipSetting, type StagePose, type Shot, uid, FPS, screenRatio, sample } from "./timeline";
import { type CameraPose, type Point, fromOrbit, orbitOf, blendCamera } from "../../packages/viewer/cameraPath.ts";
import { defaults, dimensions } from "./actors";
import { framePoints, shotDirection } from "./framing";
import type { SceneStage } from "./stage";

import { interior } from "./interior";
import { largeEnough } from "../../packages/viewer/walk.ts";
import { product } from "./product";
export const recipes = {
  product: "Product film",
  interior: "Room film",
  showcase: "Showcase",
  orbit: "Full orbit",
  assembly: "Assembly",
  move: "Moving parts",
  tour: "Guided tour",
  still: "Two shots",
};
export type Recipe = keyof typeof recipes;
export const marks: Record<Recipe, string> = {
  product: "scene",
  interior: "scene",
  showcase: "sparkles",
  orbit: "orbit",
  assembly: "explode",
  move: "joint",
  tour: "compass",
  still: "camera",
};

function padded(pose: CameraPose, factor: number) {
  const o = orbitOf(pose);
  o.radius *= factor;
  return fromOrbit(pose.target, o, pose.fov);
}
function makeShot(
  frame: number,
  camera: CameraPose,
  objects: StagePose["objects"],
  caption = "",
  turns = 0,
  ease: Shot["ease"] = "smooth",
): Shot {
  return { id: uid(), frame, camera, objects, caption, turns, ease };
}
export function availableRecipes(stage: SceneStage) {
  return (Object.keys(recipes) as Recipe[]).filter((k) =>
    k === "interior"
      ? largeEnough(stage.bounds)
      : k === "product"
        ? stage.items.length === 1 && !stage.items[0].source.linked
        : k === "assembly"
          ? stage.items.some((a) => a.canSpread)
          : k === "move"
            ? stage.items.some((a) => a.motions.length)
            : k === "tour"
              ? stage.items.length > 1
              : true,
  );
}
// Keep moving parts and oblique corners in frame between keys, too. The
// same multiplier across shots avoids a pulse of zoom in a full orbit.
export function protect(stage: SceneStage, reel: Reel) {
  let ratio = 1;
  for (const [i, key] of reel.shots.entries()) {
    const last = reel.shots[i - 1];
    if (!last) continue;
    const count = Math.min(key.frame - last.frame, key.turns || reel.cues?.length ? 24 : 6);
    for (let j = 0; j <= count; j++) {
      const frame = Math.round(last.frame + ((key.frame - last.frame) * j) / count);
      const pose = sample(reel, frame);
      stage.pose(directed(reel, frame, pose.objects), reel.clips, frame);
      const needed = framePoints(
        stage.points(),
        shotDirection(pose.camera),
        screenRatio(reel.aspect),
        pose.camera.fov,
        0.924,
        new Vector3(...pose.camera.target),
      );
      ratio = Math.max(ratio, orbitOf(needed).radius / orbitOf(pose.camera).radius);
    }
  }
  if (ratio <= 1) return reel;
  return { ...reel, shots: reel.shots.map((k) => ({ ...k, camera: padded(k.camera, ratio) })) };
}
export function recipe(stage: SceneStage, kind: Recipe, original?: Reel, pose?: StagePose): Reel {
  const items = stage.items;
  const primary = items[0];
  const sources = original?.sources || [primary.source.ref];
  const aspect = original?.aspect || "16:9";
  const shots: Shot[] = [];
  const objects = pose?.objects || defaults(items);
  const clips: Record<string, ClipSetting> = {};
  const reel: Reel = {
    schema: 1,
    title: original?.title || primary.label,
    aspect,
    style: original?.style || {
      look: primary.source.linked ? "day" : "night",
      ...(primary.source.linked ? { occlusion: 0.92 } : {}),
      ground: true,
      grid: false,
      angle: 0,
      power: 1,
    },
    clips,
    sources,
    ...(original?.track ? { track: original.track } : {}),
    shots,
  };
  if (kind === "product") return product(stage, reel, objects);
  if (kind === "move") {
    for (const a of items)
      if (a.motions.length) clips[a.id] = { name: a.motions[0].name, start: 0, speed: 1, loop: false };
  }
  stage.pose(objects, clips, 0);
  if (kind === "interior")
    return interior(stage.objects, reel, { objects, camera: pose?.camera ?? stage.fit(screenRatio(aspect)) });
  const ratio = screenRatio(aspect);
  const view = (v: Point, id?: string, margin = 0.852, lens = 30) =>
    framePoints(stage.points(id), v, ratio, lens, margin);
  const hero: Point = primary.source.linked ? [0.52, 0.56, 1] : [0.56, 0.57, 1];
  const start = view(hero);
  if (kind === "showcase") {
    const seqMotion = items.length === 1 ? primary.motions.find((m) => Boolean(m.sequence)) : undefined;
    if (seqMotion?.sequence) {
      clips[primary.id] = { name: seqMotion.name, start: 0, speed: 1, loop: false };
      const dur = Math.max(2, seqMotion.duration || 4);
      const totalFrames = Math.max(90, Math.min(240, Math.round(dur * FPS)));
      // Detect peak opening step timestamps (steps moving away from rest) so round-trip
      // open-then-close sequences frame their peak open poses instead of ending closed.
      const openingEnds: number[] = [];
      for (const st of seqMotion.sequence.steps) {
        const j = primary.joints.find((x) => x.id === st.joint);
        const rest = j ? (j.initial ?? j.range[0]) : 0;
        const fromV = st.from ?? rest;
        const toV = st.to ?? (j ? j.range[1] : 1);
        if (Math.abs(toV - rest) > Math.abs(fromV - rest) + 1e-4) {
          openingEnds.push(Math.min(dur, st.start_s + st.duration_s));
        }
      }
      const uniqueEnds = [...new Set(openingEnds.map((t) => Math.round(t * 20) / 20))].sort((a, b) => a - b);
      const peakTime = uniqueEnds.length ? uniqueEnds[uniqueEnds.length - 1] : dur * 0.55;
      const midTime = uniqueEnds.length >= 2 ? uniqueEnds[0] : peakTime * 0.5;
      const midFrame = Math.max(24, Math.min(totalFrames - 30, Math.round(midTime * FPS)));
      const peakFrame = Math.max(midFrame + 24, Math.min(totalFrames, Math.round(peakTime * FPS)));
      stage.pose(objects, clips, 0);
      const shot0 = view(hero);
      stage.pose(objects, clips, midFrame);
      const shot1 = view([-0.42, 0.34, 1], undefined, 0.88, 27);
      stage.pose(objects, clips, peakFrame);
      const shot2 = view([0.28, 0.62, 1], undefined, 0.86, 30);
      stage.pose(objects, clips, 0);
      shots.push(
        makeShot(0, shot0, objects, "Rest"),
        makeShot(midFrame, shot1, objects, "Stage 1"),
        makeShot(peakFrame, shot2, objects, "Open"),
      );
      if (peakFrame < totalFrames - 18) {
        stage.pose(objects, clips, totalFrames);
        const shot3 = view(hero);
        stage.pose(objects, clips, 0);
        shots.push(makeShot(totalFrames, shot3, objects, "Close"));
      }
    } else {
      shots.push(
        makeShot(0, start, objects),
        makeShot(93, view([-0.45, 0.29, 1], undefined, 0.9, 26), objects),
        makeShot(180, view([-0.12, 1.6, 0.83], undefined, 0.85, 34), objects),
      );
    }
  } else if (kind === "orbit") {
    const center = stage.bounds.getCenter(new Vector3());
    const shot = framePoints(stage.points(), hero, ratio, 29, 0.877, center);
    shots.push(makeShot(0, shot, objects), makeShot(240, shot, objects, "", 1, "linear"));
  } else if (kind === "assembly") {
    const apart = Object.fromEntries(
      items.map((a) => [a.id, { ...objects[a.id], spread: a.canSpread ? 0.58 : 0 }]),
    );
    stage.pose(apart, clips, 0);
    const first = view([0.84, 0.85, 1], undefined, 0.83, 28);
    const turned = view([0.38, 0.54, 1]);
    stage.pose(objects, clips, 0);
    const last = view([-0.49, 0.4, 1], undefined, 0.9, 26);
    shots.push(
      makeShot(0, first, apart),
      makeShot(46, turned, apart),
      makeShot(127, view([-0.16, 0.45, 1]), objects),
      makeShot(175, last, objects),
    );
  } else if (kind === "move") {
    const end = Math.min(
      3600,
      Math.max(45, Math.round(Math.max(...items.map((i) => i.motions[0]?.duration || 0)) * FPS)),
    );
    stage.pose(objects, clips, end);
    shots.push(makeShot(0, start, objects), makeShot(end, view([-0.46, 0.54, 1]), objects));
  } else if (kind === "tour") {
    shots.push(makeShot(0, start, objects));
    const features = items.slice(1, 6);
    let at = 1;
    for (const a of features) {
      const v: Point = [a.rest.at[0] > 0 ? 0.39 : -0.39, 0.5, 1];
      // Cut into a close tracking shot rather than crossing the set.
      const head = view(v, a.id, 0.69, 34);
      const end = view([-v[0], 0.32, 1], a.id, 0.8, 30);
      shots.push(makeShot(at * 78, head, objects, "", 0, "cut"), makeShot(at * 78 + 69, end, objects));
      at++;
    }
    shots.push(
      makeShot(at * 78, view([-0.42, 0.75, 1]), objects, "", 0, "cut"),
      makeShot(at * 78 + 64, start, objects),
    );
  } else {
    const camera = pose?.camera ?? start;
    shots.push(makeShot(0, camera, objects), makeShot(90, camera, objects));
  }
  return kind === "still" || kind === "tour" ? reel : protect(stage, reel);
}

/** Translate the active viewport from the GLB coordinate system into the
 * floor-centred scene. Retain a manually chosen composition and start a
 * separate take. No existing timeline is rewritten by entering from 3D. */
export function fromView(stage: SceneStage, source: ViewTake): Reel {
  const items = stage.items,
    primary = items[0];
  const reel = recipe(stage, "still");
  const ratio = source.aspect;
  reel.aspect = ratio < 0.66 ? "9:16" : ratio < 0.92 ? "4:5" : ratio < 1.24 ? "1:1" : "16:9";
  if (source.lamp) Object.assign(reel.style, source.lamp);
  if (source.dark !== undefined) reel.style.look = source.dark ? "night" : "day";
  const orig = primary.origin.toArray();
  const base = defaults(items);
  const driver = primary.joints.find((j) => j.id === source.joint && !j.driven_by);
  const converted = source.samples.map((sample) => {
    const first = base[primary.id];
    const joints = { ...first.joints };
    for (const j of primary.joints) {
      const value = sample.joints[j.id];
      if (!j.driven_by && Number.isFinite(value)) {
        const [a, b] = j.range;
        joints[j.id] = freeSpin(j)
          ? value
          : limits(value, Math.min(a, b, j.initial ?? a), Math.max(a, b, j.initial ?? b));
      }
    }
    const objects = { ...base, [primary.id]: { ...first, joints, spread: primary.canSpread ? sample.spread : 0 } };
    const shot = makeShot(
      sample.frame,
      nearCamera(sample.camera, orig, sample.aspect ?? ratio, screenRatio(reel.aspect)),
      objects,
      sample.caption ?? "",
      0,
      source.tour ? "smooth" : "linear",
    );
    if (sample.lamp) shot.light = { ...sample.lamp };
    return shot;
  });
  const shot = converted[0];
  if (!shot) throw Error("The camera did not move.");
  const name = source.subject || (converted.length > 1 ? "Motion" : "Camera");
  reel.title = (reel.title + " · " + name).slice(0, 156);
  if (source.film) {
    reel.aspect = ratio < 0.86 ? "9:16" : "16:9";
    return recipe(stage, source.film, reel, shot);
  }
  if (converted.length > 1) {
    reel.shots = converted;
    if (source.walk) reel.eyeLevel = true;
    if (source.tour && converted.length >= 3) reel.glide = true;
    return reel;
  }
  const camera = shot.camera;
  if (driver) {
    const obj = shot.objects[primary.id],
      from = obj.joints[driver.id];
    const [a, b] = driver.range,
      to = Math.abs(a - from) > Math.abs(b - from) ? a : b;
    const active = { ...shot.objects, [primary.id]: { ...obj, joints: { ...obj.joints, [driver.id]: to } } };
    const target = new Set(driver.part_ids);
    const focus = primary.parts.filter((p) => target.has(p.partId)).map((p) => p.mesh);
    if (focus.length) {
      stage.pose(shot.objects, {}, 0);
      const angle = sightline(
        items.flatMap((a) => a.parts.map((p) => p.mesh)),
        focus,
        shotDirection(camera),
      );
      const bounds = new Box3();
      for (let i = 0; i <= 8; i++) {
        const joints = { ...obj.joints, [driver.id]: from + ((to - from) * i) / 8 };
        stage.pose({ ...shot.objects, [primary.id]: { ...obj, joints } }, {}, i);
        for (const mesh of focus) bounds.expandByObject(mesh, true);
      }
      stage.pose(shot.objects, {}, 0);
      if (!bounds.isEmpty()) Object.assign(camera, frameSweptPart(bounds, angle, screenRatio(reel.aspect), 32));
    }
    const travel = driver.kind === "spin" ? 65 : isMomentaryJoint(driver) ? 9 : 33;
    const step = 12 + travel,
      hold = step + 13;
    reel.shots = [
      shot,
      makeShot(12, camera, shot.objects),
      makeShot(step, camera, active),
      makeShot(hold, camera, active),
      makeShot(hold + travel, camera, shot.objects),
      makeShot(hold + travel + 12, camera, shot.objects),
    ];
  } else {
    const end = turnCamera(camera, -0.34, 0.048);
    reel.shots = [shot, makeShot(96, end, shot.objects)];
  }
  return reel;
}
