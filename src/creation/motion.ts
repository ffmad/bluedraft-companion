import * as THREE from "three";
import type { GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { smooth, clamp, type Score } from "./score.ts";

function keyAt(track: THREE.KeyframeTrack, distances: number[], end: number) {
  const length = distances[end];
  return (position: number) => {
    const value = clamp(position) * length;
    for (let i = 1; i <= end; i++) {
      const a = distances[i - 1],
        b = distances[i];
      if (b >= value && b > a) return THREE.MathUtils.lerp(track.times[i - 1], track.times[i], (value - a) / (b - a));
    }
    return track.times[end];
  };
}

export type PoseValues = Record<string, number>;
export interface OrbitPose {
  pan: number;
  elevation: number;
  zoom: number;
  focus?: number;
  crop?: number;
  pulse?: number;
  space?: { usable: number; offset: number };
  step: "assembly" | "form" | "final" | "room";
  controls: PoseValues;
  seconds: number;
}

export interface Range {
  clip: string;
  start: THREE.Vector3;
  end: THREE.Vector3;
  time: (value: number) => number;
}

// Invert just the straight outbound leg of a measured slide. A full
// semantic range maps to real world endpoints, even on a posed parent.
// Composite, curved or stepped motions keep their original timing.
export function linearControl(root: THREE.Object3D, clip: THREE.AnimationClip): Range | null {
  const k = clip.tracks[0];
  if (
    clip.tracks.length !== 1 ||
    !k.name.endsWith(".position") ||
    k.getValueSize() !== 3 ||
    k.getInterpolation() !== THREE.InterpolateLinear
  )
    return null;
  const pivot = root.getObjectByName(k.name.slice(0, -9));
  if (!pivot?.parent) return null;
  const parent = pivot.parent;
  const xyz = Array.from(k.times, (_, i) =>
    new THREE.Vector3().fromArray(k.values, i * 3).applyMatrix4(parent.matrixWorld),
  );
  const start = xyz[0];
  const distance = xyz.map((p) => p.distanceTo(start));
  let last = 0;
  for (let i = 1; i < xyz.length; i++) if (distance[i] > distance[last]) last = i;
  if (!last || distance[last] < 0.00001) return null;
  const end = xyz[last];
  const line = new THREE.Line3(start, end);
  for (let i = 1; i <= last; i++) {
    if (
      distance[i] + 1e-5 < distance[i - 1] ||
      line.closestPointToPoint(xyz[i], true, new THREE.Vector3()).distanceTo(xyz[i]) > 1e-5
    )
      return null;
  }
  return { clip: clip.name, start, end, time: keyAt(k, distance, last) };
}

// A full-turn glTF motion study often eases in, holds, then reverses.
// Re-time only a measured full rotation, keeping the authored pivot/axis.
export function phaseMap(clip: THREE.AnimationClip, score: Score) {
  const track = clip.tracks[0],
    direct = (t: number) => t * clip.duration;
  if (!score.center || clip.tracks.length !== 1 || track.getValueSize() !== 4 || !track.name.endsWith(".quaternion"))
    return direct;
  const q = new THREE.Quaternion().fromArray(track.values);
  const n = new THREE.Quaternion(),
    angle = [0];
  for (let i = 1; i < track.times.length; i++) {
    n.fromArray(track.values, i * 4);
    angle.push(angle[i - 1] + q.angleTo(n));
    q.copy(n);
    if (Math.abs(angle[i] - 2 * Math.PI) < 0.0001) {
      return keyAt(track, angle, i);
    }
  }
  return direct;
}

export function motion(model: GLTF, score: Score) {
  // BlueDraft exports one track per joint and composite sequence clips.
  // Never play the composite on top of the same joint a second time.
  let clips = model.animations.filter((a) => a.name.startsWith("joint_") && a.duration > 0);
  if (!clips.length) clips = model.animations.filter((a) => a.duration > 0).slice(0, 1);
  const mixer = new THREE.AnimationMixer(model.scene);
  const actions = clips.map((clip) => {
    const action = mixer.clipAction(clip).play();
    action.paused = true;
    const phase = phaseMap(clip, score);
    const slider = linearControl(model.scene, clip);
    return { clip, action, phase, slider };
  });
  return {
    joints: actions.length,
    sliders: actions.flatMap((a) => (a.slider ? [a.slider] : [])),
    channels: actions.map((a) => ({ name: a.clip.name, duration: a.clip.duration })),
    sample(t: number, controls?: PoseValues, weight = 1) {
      if (!actions.length) return;
      const power = smooth(21.96, 22.42, t) * smooth(31.2, 30.78, t);
      for (const { clip, action, phase, slider } of actions) {
        const value = controls?.[clip.name];
        action.time = value === undefined ? phase(score.phase(clip.name, t)) : (slider?.time ?? phase)(value);
        // When exploring an object, leave untouched joints in their authored
        // rest pose. The first key of a glTF clip can be far from rest.
        action.setEffectiveWeight(value === undefined ? (controls ? 0 : power) : weight);
      }
      mixer.update(0);
    },
    dispose() {
      mixer.stopAllAction();
      mixer.uncacheRoot(model.scene);
    },
  };
}
