import type { Mesh, MeshStandardMaterial, Object3D, Quaternion } from "three/webgpu";
import { abs, dot, mix, normalGeometry, normalViewGeometry, output, positionGeometry,
  positionViewDirection, smoothstep, uniform, vec3, vec4 } from "three/tsl";
import { upgradeStandardToNodeMaterial } from "./stageFur.ts";

type Axis = [number, number, number];
type Range = [number, number];
type Driver = { node: string; axis: Axis; radians: Range; travel: number };
type Ink = { version: 1; axis: Axis; fade: Range; rib?: Axis | null; lines: number[]; driver?: Driver };
const number = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e6;
const range = (a: unknown): a is Range => Array.isArray(a) && a.length === 2 && a.every(number) && a[1] - a[0] >= 1e-8;
const axis = (a: unknown): a is Axis => Array.isArray(a) && a.length === 3 && a.every(number) && Math.abs(Math.hypot(...a)-1) < 1e-5;

// A GLB may come from outside Companion. The extension is bounded data,
// never shader text. Unsupported styles retain the original material.
export function isBlueprintInk(value: unknown): value is Ink {
  const s = value as Partial<Ink> | null;
  if (!s || s.version !== 1 || !axis(s.axis) || !range(s.fade) || !Array.isArray(s.lines) ||
      s.lines.length > 4 || !s.lines.every(v => number(v) && Math.abs(v) <= 1) ||
      (s.lines.length ? !axis(s.rib) : s.rib != null)) return false;
  const d = s.driver;
  return d === undefined || !!(d && typeof d.node === "string" && /^pivot_[\w-]{1,128}$/.test(d.node) &&
    axis(d.axis) && range(d.radians) && d.radians[0] > -Math.PI && d.radians[1] < Math.PI &&
    number(d.travel) && d.travel !== 0);
}

// Quaternions q and -q represent the same hinge angle. Bind to the
// actual pose so a scrub, a joint handle and a clip all paint identically.
export function inkOffset(d: Driver, q: Quaternion) {
  const angle = 2 * Math.atan2(q.x*d.axis[0]+q.y*d.axis[1]+q.z*d.axis[2], q.w);
  const radians = Math.atan2(Math.sin(angle), Math.cos(angle));
  const t = Math.max(0, Math.min(1, (radians-d.radians[0])/(d.radians[1]-d.radians[0])));
  return d.travel*t*t*(3-2*t);
}

export function blueprintInk(root: Object3D, mesh: Mesh, src: MeshStandardMaterial) {
  const s: unknown = mesh.userData.bluedraftInk;
  if (!isBlueprintInk(s) || src.transparent || src.alphaMap || src.alphaTest || src.opacity < 1 ||
      ("transmission" in src && src.transmission) || src.emissiveMap || src.emissive.getHex() !== 0) return;
  const shift = uniform(0);
  const d = s.driver;
  if (d) {
    const hinge = root.getObjectByName(d.node);
    if (!hinge) return;
    shift.onRenderUpdate(() => inkOffset(d, hinge.quaternion));
  }
  const plane = dot(positionGeometry,vec3(...s.axis)).sub(shift);
  const paper = smoothstep(s.fade[0],s.fade[1],plane).oneMinus();
  const facing = abs(dot(normalViewGeometry,positionViewDirection));
  let stroke = smoothstep(0.40,0.57,facing).oneMinus();
  if (s.rib) {
    const slope = dot(normalGeometry,vec3(...s.rib));
    for (const line of s.lines) {
      stroke = stroke.max(smoothstep(0.018,0.055,abs(slope.sub(line))).oneMinus());
    }
  }
  const mat = upgradeStandardToNodeMaterial(src);
  const draft = mix(vec3(1.7),vec3(0.001,0.035,1.25),stroke);
  mat.outputNode = mix(output,vec4(draft,1),paper);
  return mat;
}

