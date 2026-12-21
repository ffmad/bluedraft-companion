import * as T from "three";
const V = T.Vector3,
  Q = T.Quaternion;
const central = /(pelvis|hips?|root|^spine|chest|waist|body)/i;
// Use the actual skin weights under the pointer. Surface proximity alone can
// select the torso instead of an arm when the character is seated.
export function weightedBone(hit: T.Intersection) {
  const m = hit.object as T.SkinnedMesh;
  if (!m.isSkinnedMesh || !hit.face) return;
  const ids = m.geometry.attributes.skinIndex,
    w = m.geometry.attributes.skinWeight;
  if (!ids || !w) return;
  const scores = new Map<number, number>();
  for (const i of [hit.face.a, hit.face.b, hit.face.c])
    for (let j = 0; j < 4; j++) {
      const ix = ids.getComponent(i, j);
      scores.set(ix, (scores.get(ix) || 0) + w.getComponent(i, j));
    }
  const bone = m.skeleton.bones[[...scores].sort((a, b) => b[1] - a[1])[0][0]];
  return bone && !central.test(bone.name) && bone.parent?.type === "Bone" ? bone : undefined;
}
// CCD on the local orientation of each link. Bound the total angle from its
// starting pose. Never change the bone length, translation, scale or bind data.
export function reachBone(
  bone: T.Bone,
  bones: T.Bone[],
  pose: number[][],
  rest: number[][],
  tip: T.Vector3,
  target: T.Vector3,
) {
  const chain: T.Bone[] = [];
  for (
    let b: T.Bone | null = bone;
    b && b.isBone && chain.length < 4 && !central.test(b.name);
    b = b.parent as T.Bone
  ) {
    const i = bones.indexOf(b);
    if (i === -1) break;
    chain.push(b);
    b.quaternion.fromArray(pose[i]);
  }
  const local = bone.worldToLocal(tip.clone());
  for (let pass = 0; pass < 8; pass++)
    for (const b of chain) {
      const current = bone.localToWorld(local.clone());
      const origin = b.getWorldPosition(new V());
      const src = current.sub(origin),
        dst = target.clone().sub(origin);
      if (Math.min(src.lengthSq(), dst.lengthSq()) < 1e-12) continue;
      const parent = b.parent!.getWorldQuaternion(new Q());
      const q = new Q().setFromUnitVectors(src.normalize(), dst.normalize());
      const next = parent.clone().invert().multiply(q).multiply(parent).multiply(b.quaternion);
      const home = new Q().fromArray(rest[bones.indexOf(b)]);
      b.quaternion.copy(home.rotateTowards(next, Math.PI * (b === bone ? 0.37 : 0.22)));
    }
  chain.at(-1)?.updateWorldMatrix(true, true);
}
// Preserve the authored body and proportions. Use authored actions wherever present.
export function walkTargets(bones: T.Bone[]) {
  return bones
    .map((b, i) => ({ name: b.name.toLowerCase(), i }))
    .filter((b) => /(thigh|shin|foreleg|hind|calf|shoulder|upperarm|upperleg|lowerleg)/.test(b.name));
}
export function gait(bones: T.Bone[], rest: number[][], phase: number, seated = false) {
  for (const { name, i } of walkTargets(bones)) {
    const left = /(left|[_.-]l$)/.test(name) ? 1 : -1;
    const arm = /(foreleg|shoulder|upperarm)/.test(name),
      lower = /(calf|shin|lowerleg)/.test(name);
    const bent = /(thigh|upperleg)/.test(name);
    const swing = Math.sin(phase) * left;
    const angle = seated
      ? bent
        ? -1.27
        : lower
          ? 1.21
          : 0
      : arm
        ? -0.25 * swing
        : lower
          ? Math.max(0, -swing) * 0.52
          : 0.35 * swing;
    bones[i].quaternion.fromArray(rest[i]).multiply(new Q().setFromAxisAngle(new V(1, 0, 0), angle));
  }
}
