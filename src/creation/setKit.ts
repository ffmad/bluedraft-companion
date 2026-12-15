// Metres, +Y up, +Z towards the guest. Each fixture can be reused with
// its own rigid transform without changing the authored assembly.
import * as T from "three/webgpu";

type Point = [number, number, number];
export type SetKit = {
  paint: (hex: number, roughness?: number, metalness?: number) => T.MeshStandardNodeMaterial;
  glow: (r: number, g: number, b: number) => T.MeshBasicNodeMaterial;
  put: (geo: T.BufferGeometry, material: T.Material, x: number, y: number, z: number, roll?: number) => void;
  box: (m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number, roll?: number) => void;
  turned: (m: T.Material, x: number, y: number, z: number, top: number, bottom: number, h: number) => void;
  ball: (m: T.Material, x: number, y: number, z: number, a: number, b: number, c: number, roll?: number) => void;
  rod: (m: T.Material, a: Point, b: Point, radius: number, n?: number) => void;
};

export function fixtureKit(parent: Pick<SetKit, "put" | "paint" | "glow">, x = 0, y = 0, z = 0, yaw = 0): SetKit {
  const up = new T.Vector3(0, 1, 0);
  const put: SetKit["put"] = (geometry, m, u, v, w, roll = 0) => {
    if (roll) geometry.rotateZ(roll);
    geometry.translate(u, v, w);
    if (yaw) geometry.rotateY(yaw);
    parent.put(geometry, m, x, y, z);
  };
  return {
    paint: parent.paint,
    glow: parent.glow,
    put,
    box(m, u, v, w, a, b, c, r = 0) {
      put(new T.BoxGeometry(a, b, c), m, u, v, w, r);
    },
    turned(m, u, v, w, top, bottom, height) {
      put(new T.CylinderGeometry(top, bottom, height, 24), m, u, v, w);
    },
    ball(m, u, v, w, a, b, c, r = 0) {
      put(new T.SphereGeometry(1, 12, 8).scale(a, b, c), m, u, v, w, r);
    },
    rod(m, a, b, radius, n = 8) {
      const direction = new T.Vector3().fromArray(b).sub(new T.Vector3().fromArray(a));
      const length = direction.length();
      if (length < 1e-6) return;
      const tube = new T.CylinderGeometry(radius, radius, length, n);
      tube.applyQuaternion(new T.Quaternion().setFromUnitVectors(up, direction.normalize()));
      put(tube, m, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    },
  };
}
