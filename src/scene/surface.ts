import { Box3, Matrix3, Mesh, Plane, Ray, Raycaster, Vector3, Vector2, type PerspectiveCamera } from "three";
import type { Point } from "../../packages/viewer/cameraPath.ts";
export type Landing = {
  height: number;
  at: Point;
  center: Point;
  status: "surface" | "floor" | "wall" | "edge" | "blocked";
};
type Receiver = { mesh: Mesh; box: Box3 };
const floor = new Plane(new Vector3(0, 1, 0), 0);
const down = new Vector3(0, -1, 0);
export const allowed = (v?: Landing | null) => v?.status === "surface" || v?.status === "floor";
const footprint = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
] as const;
/**
 * Place the bottom of a world-oriented envelope on a real triangle or the
 * studio floor. A side face never projects through to a hidden tabletop.
 * The receiver geometry is immutable for one placement session. Use a
 * conservative envelope for clearance and four inset probes for support.
 */
export class SurfaceField {
  readonly receivers: Receiver[] = [];
  readonly size: Vector3;
  readonly offset: Vector3;
  readonly tolerance: number;
  private caster = new Raycaster();
  constructor(meshes: Iterable<Mesh>, bounds: Box3, pivot: Point) {
    this.size = bounds.getSize(new Vector3());
    this.offset = new Vector3(...pivot).sub(bounds.getCenter(new Vector3()));
    this.offset.y = pivot[1] - bounds.min.y;
    this.tolerance = Math.max(1e-6, Math.min(0.002, Math.max(this.size.x, this.size.z) * 0.001));
    for (const m of meshes) {
      if (m.visible === false) continue;
      m.updateWorldMatrix(true, false);
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const b =
        (m as any).isSkinnedMesh || (m as any).isInstancedMesh
          ? new Box3().setFromObject(m)
          : m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld);
      if (!b.isEmpty()) this.receivers.push({ mesh: m, box: b });
    }
  }
  private nearer(ray: Ray, distance = Infinity) {
    this.caster.ray.copy(ray);
    this.caster.near = 0;
    this.caster.far = distance;
    const eligible = this.receivers.filter((r) => ray.intersectsBox(r.box)).map((r) => r.mesh);
    return this.caster.intersectObjects(eligible, false)[0];
  }
  along(ray: Ray, allowEdge = false): Landing | null {
    const hit = this.nearer(ray);
    let at: Vector3, status: Landing["status"];
    if (hit) {
      at = hit.point;
      const n = hit.face?.normal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(hit.object.matrixWorld));
      status = !n || n.y < 0.995 ? "wall" : "surface";
    } else {
      if (ray.direction.y >= -0.035) return null;
      const target = ray.intersectPlane(floor, new Vector3());
      if (!target) return null;
      at = target;
      status = "floor";
    }
    const center = at.clone().addScaledVector(new Vector3(0, 1, 0), this.size.y * 0.5);
    const result: Landing = {
      height: at.y,
      center: center.toArray(),
      at: at.clone().add(this.offset).toArray(),
      status,
    };
    if (status === "wall") return result;
    const pad = this.tolerance;
    const volume = new Box3()
      .setFromCenterAndSize(center, this.size)
      .expandByScalar(-Math.min(pad, this.size.y * 0.1, this.size.x * 0.1, this.size.z * 0.1));
    // Re-use the same broad phase for placement and preview. Expanded mesh
    // boxes can include air for an arch or a hollow object. For those wide
    // envelopes probe the vertical span locally before reporting a conflict.
    const overlap = this.receivers.filter((r) => r.box.intersectsBox(volume));
    const checks = [[0, 0], ...footprint] as const;
    if (overlap.length) {
      const top = volume.max.y + pad;
      if (
        overlap.some((r) => volume.containsPoint(r.box.getCenter(new Vector3()))) ||
        checks.some(([x, z]) => {
          const origin = new Vector3(center.x + this.size.x * x * 0.43, top, center.z + this.size.z * z * 0.43);
          const ray = new Ray(origin, down);
          this.caster.ray.copy(ray);
          this.caster.near = 0;
          this.caster.far = Math.max(0, top - volume.min.y);
          return !!this.caster.intersectObjects(
            overlap.map((c) => c.mesh),
            false,
          )[0];
        })
      ) {
        result.status = "blocked";
        return result;
      }
    }
    if (status === "surface" && !allowEdge) {
      for (const [x, z] of footprint) {
        const o = new Vector3(center.x + x * this.size.x * 0.41, at.y + pad * 2, center.z + z * this.size.z * 0.41);
        const below = this.nearer(new Ray(o, down), pad * 4);
        if (!below || Math.abs(below.point.y - at.y) > pad) {
          result.status = "edge";
          break;
        }
      }
    }
    return result;
  }
  below(origin: Point): Landing | null {
    const pos = new Vector3(...origin).sub(this.offset);
    pos.y += this.tolerance * 4;
    return this.along(new Ray(pos, down));
  }
  /** Prefer a central, supported location on the set; never use the
   * background floor as a guess outside an existing room. */
  suggest(camera: PerspectiveCamera) {
    const picker = new Raycaster();
    camera.updateMatrixWorld();
    const entire = new Box3();
    for (const r of this.receivers) entire.union(r.box);
    const height = entire.max.y - entire.min.y;
    let best: Landing | null = null,
      score = -Infinity;
    const compact = height > this.size.y * 3.5;
    for (const [x, y] of [
      [0, 0],
      [0.08, -0.15],
      [-0.09, -0.15],
      [0.1, -0.09],
      [-0.07, -0.07],
      [0.2, 0.07],
      [-0.22, 0.04],
      [-0.14, -0.16],
      [0.14, -0.16],
      [0, -0.25],
      [-0.24, 0],
      [0.24, 0],
      [-0.13, 0.14],
      [0.13, 0.14],
      [-0.05, -0.12],
      [0.05, -0.12],
      [-0.2, -0.26],
      [0.2, -0.26],
      [0, -0.37],
      [-0.3, 0.14],
      [0.3, 0.14],
    ]) {
      picker.setFromCamera(new Vector2(x, y), camera);
      const hit = this.along(picker.ray);
      if (hit?.status !== "surface") continue;
      const elevation = (hit.height - entire.min.y) / Math.max(0.0001, height);
      const value = (compact && elevation > 0.055 && elevation < 0.7 ? 0.65 : 0) - Math.hypot(x, y);
      if (value > score) {
        score = value;
        best = hit;
      }
      if (value > 0.53) break;
    }
    return best;
  }
}
