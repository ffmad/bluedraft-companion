import { Matrix4, Vector3, type Intersection, type Mesh, type InstancedMesh } from "three";
import type { CameraPose, Point } from "../../packages/viewer/cameraPath.ts";

/** A surface location, saved in the model revision's triangle coordinates.
 * Never identify a feature by a translated name or by a stale world position.
 * getVertexPosition evaluates the posed mesh (including morphs and skinning).
 */
export type Feature = { actor: string; part: number; triangle: number; weights: Point; instance?: number };
type TargetMesh = { parts: { mesh: Mesh }[] };
export function featureFromHit(actor: string, part: number, hit: Intersection): Feature | undefined {
  if (part < 0 || hit.faceIndex == null || !hit.barycoord) return;
  const weights = hit.barycoord.toArray().map((n) => Math.max(0, Math.min(1, n))) as Point;
  const sum = weights[0] + weights[1] + weights[2];
  if (!(sum > 0)) return;
  return {
    actor,
    part,
    triangle: hit.faceIndex,
    weights: weights.map((n) => n / sum) as Point,
    ...(hit.instanceId != null ? { instance: hit.instanceId } : {}),
  };
}
export function targetPoint(target: Feature, actor?: TargetMesh): Point | undefined {
  const mesh = actor?.parts?.[target.part]?.mesh;
  if (!mesh) return;
  const geo = mesh.geometry,
    pos = geo.getAttribute("position"),
    idx = geo.index;
  const base = target.triangle * 3;
  if (!pos || !Number.isSafeInteger(base) || base < 0 || base + 2 >= (idx?.count ?? pos.count)) return;
  const point = new Vector3(),
    v = new Vector3();
  for (let j = 0; j < 3; j++) {
    const i = idx ? idx.getX(base + j) : base + j;
    if (i < 0 || i >= pos.count) return;
    point.addScaledVector(mesh.getVertexPosition(i, v), target.weights[j]);
  }
  const inst = mesh as InstancedMesh;
  if (inst.isInstancedMesh) {
    if (
      target.instance == null ||
      target.instance < 0 ||
      target.instance >= inst.count ||
      !Number.isSafeInteger(target.instance)
    )
      return;
    const matrix = new Matrix4();
    inst.getMatrixAt(target.instance, matrix);
    point.applyMatrix4(matrix);
  } else if (target.instance != null) return;
  mesh.updateWorldMatrix(true, false);
  const out = point.applyMatrix4(mesh.matrixWorld).toArray();
  if (out.every(Number.isFinite)) return out;
}
export function tracked(camera: CameraPose, feature?: Feature, actor?: TargetMesh): CameraPose {
  if (!feature) return camera;
  const target = targetPoint(feature, actor);
  if (!target || Math.hypot(...camera.eye.map((v, i) => v - target[i])) < 1e-7) return camera;
  return { ...camera, target };
}
