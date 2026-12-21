import * as THREE from "three";
// The workbench, motion and creation renderers share a continuous product-studio
// cyclorama dome plus sculpted softbox reflection cards (zero black reflection voids
// on anodized/brushed metals, zero DOM canvas dependency). Each renderer owns its PMREM.
export function makeLightCards() {
  const lights = new THREE.Scene();
  lights.background = new THREE.Color(0.32, 0.35, 0.40);

  // 360° vertex-colored studio cyclorama sweep: bright softbox ceiling -> neutral studio
  // horizon band (preserves specular contrast on chrome/bevels) -> warm-neutral table bounce.
  const domeGeo = new THREE.SphereGeometry(18, 28, 18);
  const pos = domeGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const tmp = new THREE.Color();
  const cZenith = new THREE.Color(0.84, 0.87, 0.92);
  const cUpper = new THREE.Color(0.58, 0.61, 0.66);
  const cHorizon = new THREE.Color(0.36, 0.38, 0.42);
  const cBounce = new THREE.Color(0.28, 0.28, 0.29);
  const cFloor = new THREE.Color(0.20, 0.21, 0.23);
  for (let i = 0; i < pos.count; i++) {
    const ny = pos.getY(i) / 18;
    if (ny >= 0.35) {
      tmp.copy(cUpper).lerp(cZenith, (ny - 0.35) / 0.65);
    } else if (ny >= 0) {
      tmp.copy(cHorizon).lerp(cUpper, ny / 0.35);
    } else if (ny >= -0.45) {
      tmp.copy(cBounce).lerp(cHorizon, (ny + 0.45) / 0.45);
    } else {
      tmp.copy(cFloor).lerp(cBounce, (ny + 1.0) / 0.55);
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  domeGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const domeMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
  lights.add(new THREE.Mesh(domeGeo, domeMat));

  const plane = new THREE.PlaneGeometry(1, 1);
  const cardMats: THREE.Material[] = [];
  const card = (x: number, y: number, z: number, w: number, h: number, power: number, tint: number) => {
    const m = new THREE.MeshBasicMaterial({
      color: new THREE.Color(tint).multiplyScalar(power),
      side: THREE.DoubleSide,
    });
    cardMats.push(m);
    const obj = new THREE.Mesh(plane, m);
    obj.scale.set(w, h, 1);
    obj.position.set(x, y, z);
    obj.lookAt(0, 0, 0);
    lights.add(obj);
  };
  // Overhead softbox key + sculpted front-right warm key + front-left neutral fill + crisp rim strips
  card(-3.5, 9, 2, 7.5, 9.5, 2.25, 0xf2f6ff);
  card(6.5, 3.2, 8.2, 6.5, 6.0, 1.85, 0xfff3e4);
  card(-6.8, 2.4, 7.8, 6.0, 5.5, 1.45, 0xeaf2ff);
  card(0.5, -1.8, 9.2, 9.0, 4.2, 1.05, 0xf5f2ec);
  card(-8, 1.5, -8, 2.6, 13, 3.8, 0xe0f3ff);
  card(2, 4.5, -8, 13, 1.6, 3.6, 0xf5f7ff);
  card(5.5, 7, -2, 1.8, 11, 2.5, 0xffeedb);
  card(-8.5, -0.5, 2, 1.8, 10, 1.85, 0xc8ebff);
  return {
    lights,
    dispose() {
      domeGeo.dispose();
      domeMat.dispose();
      plane.dispose();
      cardMats.forEach((m) => m.dispose());
    },
  };
}
