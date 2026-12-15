import * as THREE from "three";
// The workbench, motion and creation renderers share reflection strips.
// Each renderer owns its own PMREM.
export function makeLightCards() {
  const lights = new THREE.Scene();
  lights.background = new THREE.Color(0.025, 0.033, 0.051);
  const plane = new THREE.PlaneGeometry(1, 1);
  const card = (x: number, y: number, z: number, w: number, h: number, power: number, tint: number) => {
    const m = new THREE.MeshBasicMaterial({
      color: new THREE.Color(tint).multiplyScalar(power),
      side: THREE.DoubleSide,
    });
    const obj = new THREE.Mesh(plane, m);
    obj.scale.set(w, h, 1);
    obj.position.set(x, y, z);
    obj.lookAt(0, 0, 0);
    lights.add(obj);
  };
  card(-4, 8, 1, 6, 9, 2.35, 0xe3edff);
  card(-8, 1, -8, 2.1, 13, 5.4, 0xdbf4ff);
  card(2, 4, -8, 13, 1.2, 5.25, 0xf3f6ff);
  card(5, 7, -2, 1.3, 11, 3, 0xffecd6);
  card(6, 0, 4, 1, 5, 1.3, 0xf3e0cd);
  card(0, 0, 8, 8, 2, 0.65, 0xa7d6ff);
  card(-8, -1, 2, 1.4, 10, 2.4, 0x59dfff);
  return {
    lights,
    dispose() {
      plane.dispose();
      lights.children.forEach((m) => ((m as THREE.Mesh).material as THREE.Material).dispose());
    },
  };
}
