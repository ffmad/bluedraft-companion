import * as T from "three/webgpu";
import { diffuseColor, materialEmissive, output, positionGeometry, positionView, uniform, varying, wgslFn } from "three/tsl";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Materials } from "./surface.ts";
import { rad, clamp, type Passage, type Environment, type V3, type SiteLine } from "./document.ts";
import type { Field } from "./field.ts";

export function release(group: T.Object3D, textures = false) {
  const disposed = new Set<any>();
  function free(v: any) {
    if (!v || disposed.has(v)) return;
    disposed.add(v);
    v.dispose?.();
  }
  group.traverse((o: any) => {
    if (o.isInstancedMesh) free(o);
    free(o.geometry);
    if (o.isLight) free(o.shadow);
    for (const m of Array.isArray(o.material) ? o.material : [o.material])
      if (m) {
        if (textures)
          for (const t of Object.values(m) as any[])
            if (t?.isTexture) {
              free(t);
              t.image?.close?.();
            }
        free(m);
      }
  });
  group.removeFromParent();
}

export class Kit {
  parts = new Map<T.Material, T.BufferGeometry[]>();
  concrete: T.MeshStandardMaterial;
  panel: T.MeshStandardMaterial;
  floor: T.MeshStandardMaterial;
  frame = new T.MeshStandardMaterial({
    name: "Galvanised rib",
    color: 0x697481,
    roughness: 0.38,
    metalness: 0.77,
  });
  shadow = new T.MeshStandardMaterial({
    name: "Slotted channel",
    color: 0x191f29,
    roughness: 0.59,
    metalness: 0.38,
  });
  enamel = new T.MeshStandardMaterial({ name: "Enamel band", color: 0xeca44e, roughness: 0.43, metalness: 0.18 });
  silver = new T.MeshStandardMaterial({ name: "Rail", color: 0xc4ced3, roughness: 0.28, metalness: 0.86 });
  neon = new T.MeshStandardMaterial({
    name: "Luminous diffuser",
    color: 0xe9f4ff,
    emissive: 0xc5e5ff,
    emissiveIntensity: 6,
    roughness: 0.42,
  });
  amber = new T.MeshStandardMaterial({
    name: "Reflector",
    color: 0xffb27c,
    emissive: 0xff6e24,
    emissiveIntensity: 1.45,
  });
  constructor(m: Materials) {
    this.concrete = m.stone("raw_pitted_concrete", 0xb8bdc6);
    this.concrete.name = "Casting";
    this.floor = m.stone("raw_pitted_concrete", 0x495766, 0.36);
    this.floor.name = "Sealed slab";
    this.panel = m.stone("board_formed_concrete", 0xb6bdc7);
    this.panel.name = "Shuttered concrete";
  }
  add(
    geo: T.BufferGeometry,
    mat: T.Material,
    x: number,
    y: number,
    z: number,
    rot?: T.Euler | T.Quaternion,
    scale = 1,
  ) {
    if (scale !== 1) {
      const uv = geo.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * scale, uv.getY(i) * scale);
    }
    if (rot) geo.applyQuaternion(rot instanceof T.Quaternion ? rot : new T.Quaternion().setFromEuler(rot));
    geo.translate(x, y, z);
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat)!.push(geo);
  }
  box(m: T.Material, w: number, h: number, d: number, x: number, y: number, z: number, rz = 0, ry = 0) {
    const geo = new T.BoxGeometry(w, h, d);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const face = Math.floor(i / 8);
      uv.setXY(i, uv.getX(i) * (face === 0 ? d : w) * 0.4, uv.getY(i) * (face === 1 ? d : h) * 0.4);
    }
    this.add(geo, m, x, y, z, new T.Euler(0, ry, rz, "YXZ"));
  }
  pipe(m: T.Material, r: number, a: V3, b: V3, sides = 10) {
    const delta = new T.Vector3(...b).sub(new T.Vector3(...a)),
      l = delta.length();
    if (l < 0.00001) return;
    const q = new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), delta.normalize());
    this.add(
      new T.CylinderGeometry(r, r, l, sides),
      m,
      (a[0] + b[0]) * 0.5,
      (a[1] + b[1]) * 0.5,
      (a[2] + b[2]) * 0.5,
      q,
    );
  }
  build(name: string) {
    const root = new T.Group();
    root.name = name;
    for (const [m, parts] of this.parts) {
      const geo = mergeGeometries(parts);
      for (const p of parts) p.dispose();
      const mesh = new T.Mesh(geo, m);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.name = m.name;
      root.add(mesh);
    }
    this.parts.clear();
    return root;
  }
}

// Integrate finite practicals analytically so light count stays independent
// of passage length. All coordinates are measured in the passage frame.
const gallery = wgslFn(/* wgsl */ `
fn gallery(lit: vec4f, base: vec3f, emissive: vec3f, localPos: vec3f, bay: vec4f, dist: f32) -> vec4f {
  let endFade=smoothstep(-.5,4.,-localPos.z);
  let aisle=abs(localPos.x)/bay.x;
  let row=abs(fract((-localPos.z-.03)/bay.w)-.5);
  let shadowBay=1.-smoothstep(.19,.52,row);
  let wall=1.-smoothstep(.0,.37,abs(localPos.y/bay.y-.64));
  let lightRow=1.-smoothstep(.0,.13,abs(aisle-.258));
  let floorGlow=(1.-smoothstep(.01,.24,localPos.y))*lightRow;
  let ceiling=vec3f(.63,.81,.99);
  let light=ceiling*(.071+1.41*shadowBay*(.2+.55*wall+.57*lightRow));
  let ao=1.-.54*smoothstep(.43,.53,aisle)*(1.-smoothstep(0.,.58,localPos.y));
  var outgoingLight=mix(lit.rgb,lit.rgb*.21+light*base*ao+ceiling*shadowBay*floorGlow*.115,endFade);
  outgoingLight+=emissive*endFade*.81;
  outgoingLight=mix(outgoingLight,vec3f(.087,.141,.214),min(.29,.005*dist));
  return vec4f(outgoingLight, lit.a);
}
`);

// Continuous recessed service gallery. End cap, inner reveals, retaining shell,
// coffered light bays and service conduits all share one local datum.
export function passage(p: Passage, m: Materials) {
  const kit = new Kit(m);
  const box = kit.box.bind(kit),
    pipe = kit.pipe.bind(kit);
  const w = p.width,
    h = p.height,
    d = p.depth,
    n = Math.ceil(d / p.spacing),
    b = d / n;
  const skin = Math.min(0.25, w * 0.05),
    run = Math.min(0.55, w * 0.075);
  const bottom = 0.013;
  box(kit.floor, w + 5, 0.48, d + 3.4, 0, bottom - 0.24, -d / 2 + 0.5);
  box(kit.concrete, w + 0.63, 0.54, d + 1.8, 0, h + 0.27, -d * 0.5 + 0.32);
  box(kit.panel, w + 2.5, h + 0.52, 1, 0, h * 0.5, -d - 0.48);
  for (const sign of [-1, 1]) {
    const x = w * 0.5 * sign;
    // Return cheek closes the earth cut, including the gap below the ground surface.
    box(kit.panel, 2.1, h + 1.85, d + 1.6, x + 1.05 * sign, h * 0.5 - 0.75, -d * 0.5 + 0.68);
    box(kit.shadow, run, 0.135, d + 0.21, x - run * 0.5 * sign, 0.079, -d * 0.5);
    box(kit.frame, 0.12, 0.23, d + 0.21, x - (run - 0.065) * sign, 0.128, -d * 0.5);
    box(kit.silver, 0.045, 0.039, d + 0.32, x - (run + 0.031) * sign, 0.18, -d * 0.5);
    for (let j = 0; j < 4; j++) {
      const u = x - sign * (0.32 + 0.143 * j),
        v = h - 0.39 - 0.13 * (j % 2);
      pipe(j === 0 ? kit.enamel : j === 1 ? kit.frame : kit.shadow, 0.048 + j * 0.007, [u, v, 0.72], [u, v, -d]);
    }
    pipe(kit.frame, 0.045, [x - 0.19 * sign, 0.88, 0.57], [x - 0.19 * sign, 0.88, -d]);
    for (let k = 0; k < n; k++) {
      const z = -k * b - 0.03,
        mid = z - b * 0.5;
      box(kit.shadow, 0.49, h + 0.015, 0.39, x - sign * 0.075, h * 0.5, z);
      box(kit.frame, 0.53, h, 0.21, x - sign * 0.1, h * 0.5, z);
      box(kit.frame, 0.44, 1.56, 0.34, x - sign * 0.51, h - 0.63, z, -sign * 0.785);
      box(kit.shadow, 0.13, 0.29, b * 0.74, x - sign * 0.022, h * 0.64, mid);
      box(kit.silver, 0.15, 0.07, b * 0.74, x - sign * 0.031, h * 0.64 + 0.113, mid);
      box(kit.neon, 0.19, 0.057, b * 0.58, x - sign * 0.032, h * 0.64 - 0.02, mid);
      box(kit.shadow, 0.38, 0.17, b * 0.77, sign * w * 0.258, h - 0.14, mid);
      box(kit.silver, 0.33, 0.09, b * 0.71, sign * w * 0.258, h - 0.215, mid);
      box(kit.neon, 0.244, 0.075, b * 0.69, sign * w * 0.258, h - 0.255, mid);
      box(kit.shadow, 0.15, 0.19, b * 0.7, x - sign * 0.311, h * 0.36, z);
      box(kit.amber, 0.03, 0.07, 0.128, x - sign * 0.404, h * 0.36, z);
      box(kit.shadow, 0.084, 0.016, b * 0.96, x - sign * (run + 0.32), bottom + 0.001, mid);
      box(kit.enamel, 0.055, 0.01, b * 0.82, x - sign * (run + 0.42), bottom + 0.002, mid);
      box(kit.frame, 0.1, 0.18, 0.2, x - sign * 0.047, 0.87, mid);
      for (let j = 0; j < 3; j++) {
        box(kit.enamel, 0.043, 0.125, 0.22, x - sign * 0.381, 0.37 + j * 0.23, z, 0);
      }
    }
  }
  for (let k = 0; k < n; k++) {
    const z = -k * b - 0.03;
    box(kit.frame, w, 0.285, 0.295, 0, h - 0.134, z);
    box(kit.shadow, w, 0.093, 0.072, 0, h - 0.293, z);
    box(kit.shadow, w - 0.19, 0.023, 0.028, 0, bottom - 0.005, z);
    box(kit.frame, w * 0.12, 0.126, b * 0.85, 0, h - 0.045, z - b * 0.5);
    box(kit.shadow, w * 0.052, 0.152, b * 0.85, 0, h - 0.044, z - b * 0.5);
  }
  // Recessed end wall and backlit jambs keep the destination legible.
  box(kit.shadow, w * 0.64, h * 0.8, 0.16, 0, h * 0.4, -d);
  box(kit.frame, w * 0.62, h * 0.77, 0.08, 0, h * 0.385, -d + 0.1);
  box(kit.shadow, 0.036, h * 0.74, 0.04, 0, h * 0.37, -d + 0.16);
  box(kit.neon, w * 0.51, 0.09, 0.04, 0, h * 0.756, -d + 0.16);
  const group = kit.build("Gallery");
  group.position.set(...p.at);
  group.rotation.y = p.yaw * rad;
  const bay = uniform(new T.Vector4(w, h, d, b));
  for (const mesh of group.children) {
    if (!(mesh instanceof T.Mesh)) continue;
    const mat = new T.MeshStandardNodeMaterial();
    mat.copy(mesh.material);
    mat.outputNode = gallery({
      lit: output, base: diffuseColor.rgb, emissive: materialEmissive, localPos: varying(positionGeometry),
      bay, dist: positionView.length(),
    });
    mesh.material.dispose();
    mesh.material = mat;
  }
  return group;
}

export function siteDetails(env: Environment, field: Field, m: Materials) {
  const kit = new Kit(m),
    pipe = kit.pipe.bind(kit),
    box = kit.box.bind(kit);
  const lamps: V3[] = [];
  for (const row of env.stage.lines ?? []) {
    const [x1, y1, z1] = row.from,
      [x2, y2, z2] = row.to;
    const len = Math.hypot(x2 - x1, z2 - z1),
      n = Math.max(1, Math.ceil(len / row.interval));
    const yaw = Math.atan2(x2 - x1, z2 - z1);
    let last: V3 | undefined;
    for (let i = 0; i <= (len < 0.01 ? 0 : n); i++) {
      const t = i / n,
        x = x1 + (x2 - x1) * t,
        z = z1 + (z2 - z1) * t;
      const y = y1 + (y2 - y1) * t + (row.fixed ? 0 : field.surface(x, z).y),
        h = row.height,
        w = row.width;
      if (row.kind === "wall") {
        if (last) {
          const [u, v, r] = last,
            a = len / n + 0.012,
            f = Math.max(v, y) + h,
            base = Math.min(v, y) - 0.56;
          box(kit.panel, w, f - base, a, (x + u) / 2, (f + base) / 2, (z + r) / 2, 0, yaw);
          box(kit.concrete, w + 0.085, 0.086, a, (x + u) / 2, f + 0.043, (z + r) / 2, 0, yaw);
        }
        box(kit.concrete, w + 0.018, h + 0.48, 0.11, x, y + h * 0.5 - 0.192, z, 0, yaw);
      } else if (row.kind === "light") {
        const tip = y + h,
          r = w * 0.5;
        pipe(kit.frame, r, [x, y - 0.22, z], [x, tip, z]);
        pipe(kit.shadow, r * 1.65, [x, y - 0.1, z], [x, y + 0.41, z]);
        pipe(kit.neon, r * 1.11, [x, tip - 0.51, z], [x, tip - 0.07, z], 12);
        pipe(kit.frame, r * 1.26, [x, tip - 0.07, z], [x, tip + 0.04, z]);
        lamps.push([x, tip - 0.28, z]);
      } else {
        pipe(kit.frame, w * 0.5, [x, y - 0.18, z], [x, y + h, z], 14);
        pipe(kit.shadow, w * 0.69, [x, y - 0.16, z], [x, y + 0.21, z]);
        pipe(kit.silver, w * 0.564, [x, y + h - 0.16, z], [x, y + h - 0.11, z]);
        pipe(kit.amber, w * 0.572, [x, y + h - 0.11, z], [x, y + h - 0.05, z]);
        if (row.kind === "rail" && last)
          for (const s of [0.62, 0.95]) {
            const [u, v, r] = last;
            pipe(kit.frame, w * 0.51, [u, v + h * s, r], [x, y + h * s, z]);
          }
      }
      last = [x, y, z];
    }
  }
  const group = kit.build("Site fittings");
  return { group, lamps };
}
