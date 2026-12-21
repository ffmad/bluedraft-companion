import {
  CatmullRomCurve3,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from "three";
import { ports } from "../../packages/simulation/hanging.ts";

// Clip a panel to the load's projected sweep. A broad flat panel can cover
// the entire sweep without a single vertex inside it.
function clip(poly: Vector3[], axis: "x" | "y", limit: number, side: number) {
  const result: Vector3[] = [];
  if (!poly.length) return result;
  let prev = poly[poly.length - 1];
  for (const next of poly) {
    const a = (prev[axis] - limit) * side,
      b = (next[axis] - limit) * side;
    if (a < 0 !== b < 0) result.push(prev.clone().lerp(next, a / (a - b)));
    if (b >= 0) result.push(next);
    prev = next;
  }
  return result;
}

// Studio-created hardware is an accessory of the host, not part of the source
// asset. Store the choice on the scene's source ref and reconstruct it on load.
const adapters = new WeakMap<Object3D, { hardware: Group; radius: number; metal: MeshStandardMaterial }>();
export function ringAdapter(root: Object3D, enabled: boolean) {
  let link = adapters.get(root);
  if (!enabled) {
    if (link) {
      link.hardware.removeFromParent();
      link.hardware.traverse((obj) => {
        if ((obj as Mesh).isMesh) (obj as Mesh).geometry.dispose();
      });
      link.metal.dispose();
      adapters.delete(root);
    }
    return;
  }
  if (!link) {
    const port = ports(root)[0];
    if (!port) return;
    const center = root.worldToLocal(port.center.clone());
    const radius = Math.max(0.009, Math.min(0.018, (port.radius / root.getWorldScale(new Vector3()).x) * 1.53));
    // Sample the front envelope below the port. Use a short swivel to keep
    // the rigid payload on the outside of folds, edge piping and straps.
    let front = center.z;
    const inv = root.matrixWorld.clone().invert();
    root.traverse((n) => {
      const mesh = n as Mesh;
      if (!mesh.isMesh || n.userData.port) return;
      const pos = mesh.geometry.getAttribute("position"),
        matrix = inv.clone().multiply(mesh.matrixWorld);
      const ix = mesh.geometry.index,
        verts = [new Vector3(), new Vector3(), new Vector3()];
      for (let i = 0; i + 2 < (ix?.count ?? pos.count); i += 3) {
        for (let j = 0; j < 3; j++) verts[j].fromBufferAttribute(pos, ix ? ix.getX(i + j) : i + j).applyMatrix4(matrix);
        if (verts.every((v) => v.z <= front)) continue;
        let poly = clip(verts, "y", center.y, -1);
        poly = clip(poly, "y", center.y - radius * 9, 1);
        poly = clip(poly, "x", center.x - radius * 3.4, 1);
        poly = clip(poly, "x", center.x + radius * 3.4, -1);
        for (const v of poly) front = Math.max(front, v.z);
      }
    });
    const reach = Math.min(radius * 3.2, Math.max(radius, front - center.z + 0.008));
    const drop = radius * 2;
    const hardware = new Group();
    hardware.name = "Swivel and split ring";
    hardware.position.copy(center).add(new Vector3(0, -drop, reach));
    hardware.userData.seated = hardware.position.clone();
    const metal = new MeshStandardMaterial({ color: 0xd7dbe3, roughness: 0.27, metalness: 0.86 });
    const ring = new Mesh(new TorusGeometry(radius, radius * 0.067, 10, 52), metal);
    ring.name = "Split ring";
    hardware.add(ring);
    // Closed wire link through the host port and through the top of the ring.
    const anchorY = port.radius / root.getWorldScale(new Vector3()).x;
    const a = drop - anchorY,
      w = 0.0036;
    const loop = new CatmullRomCurve3(
      [
        new Vector3(0, a + w, -reach),
        new Vector3(0, a + w * 0.9, -reach * 0.55),
        new Vector3(0, radius + w, 0),
        new Vector3(0, radius, w),
        new Vector3(0, radius - w, 0),
        new Vector3(0, a - w, -reach * 0.55),
        new Vector3(0, a - w, -reach),
        new Vector3(0, a, -reach - w),
      ],
      true,
    );
    const bail = new Mesh(new TubeGeometry(loop, 44, 0.00091, 9, true), metal);
    bail.name = "Swivel link";
    hardware.add(bail);
    hardware.traverse((n) => {
      n.castShadow = true;
      n.receiveShadow = true;
    });
    root.add(hardware);
    link = { hardware, radius, metal };
    adapters.set(root, link);
  }
  return {
    hardware: link.hardware,
    rest: {
      center: root.localToWorld(link.hardware.userData.seated.clone()),
      radius: link.radius * root.getWorldScale(new Vector3()).x,
    },
    center: link.hardware.getWorldPosition(new Vector3()),
    radius: link.radius * root.getWorldScale(new Vector3()).x,
  };
}
