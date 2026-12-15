import * as THREE from "three/webgpu";
import {
  abs,
  atan,
  clamp,
  cos,
  distance,
  dot,
  exp,
  float,
  length,
  max,
  min,
  mix,
  positionLocal,
  pow,
  select,
  sin,
  smoothstep,
  uniform,
  varying,
  vec3,
} from "three/tsl";
import { footprint, spanAt, type Point } from "./footprint";
import { smooth } from "./score";
import type { surfaceClock } from "./surface";

/** The animated blank fills the space inside the actual casing. Its top
 * descends at two moving section fronts. The original ribs, posts, slots and
 * fillets emerge through it, untouched. Never added to the saved asset. */
export function carving(
  scene: THREE.Scene,
  shell: THREE.Mesh,
  centers: THREE.Vector3[],
  clock: ReturnType<typeof surfaceClock>,
  compact: boolean,
) {
  const pts = shell.geometry.getAttribute("position");
  const cloud: Point[] = [];
  const p = new THREE.Vector3();
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < pts.count; i++) {
    p.fromBufferAttribute(pts, i).applyMatrix4(shell.matrixWorld);
    low = Math.min(low, p.y);
    high = Math.max(high, p.y);
    cloud.push([p.x, p.z]);
  }
  const rim = footprint(cloud);
  if (rim.length < 3 || centers.length < 2 || high - low < 0.00001) return;
  const near = Math.min(...rim.map((q) => q[1])),
    far = Math.max(...rim.map((q) => q[1]));
  const nx = compact ? 168 : 336,
    nz = compact ? 106 : 212;
  const plane = new THREE.PlaneGeometry(1, 1, nx, nz);
  const pos = plane.getAttribute("position");
  for (let j = 0; j <= nz; j++) {
    const z = THREE.MathUtils.lerp(near + 1e-4, far - 1e-4, j / nz);
    const [x0, x1] = spanAt(rim, z);
    for (let i = 0; i <= nx; i++) pos.setXYZ(j * (nx + 1) + i, THREE.MathUtils.lerp(x0, x1, i / nx), high + 0.003, z);
  }
  const depth = high - low - 0.008;
  const span = new THREE.Vector4(centers[0].x, centers[0].z, centers[1].x, centers[1].z);
  const travel =
    Math.max(
      ...rim.map(([x, z]) => Math.min(Math.hypot(x - span.x, z - span.y), Math.hypot(x - span.z, z - span.w) + 0.7)),
    ) +
    Math.abs(span.z - span.x) * 0.45;
  const detail = curls(scene, rim, span, high, travel, clock);

  const bdCenters = uniform(span);
  const bdDepth = uniform(depth);
  const bdPass = uniform(-1);

  const material = new THREE.MeshStandardNodeMaterial({
    color: 0x7290a5,
    roughness: 0.47,
    metalness: 0.38,
    flatShading: true,
  });

  // Vertex displacement: descend blank top across two dual-platter section fronts.
  const distA = distance(positionLocal.xz, bdCenters.xy);
  const distB = distance(positionLocal.xz, bdCenters.zw).add(0.68);
  const cutVert = bdPass.sub(min(distA, distB));
  const displaced = vec3(
    positionLocal.x,
    positionLocal.y.sub(bdDepth.mul(smoothstep(-0.12, 0.16, cutVert))),
    positionLocal.z,
  );
  material.positionNode = displaced;

  const bdSample = varying(displaced, "bdSample");
  const bdCut = varying(cutVert, "bdCut");

  // Fragment machining reveal, platter registration marks, tooling grooves, and glint.
  const grow = clock.bdTrace.sub(dot(bdSample, vec3(1.0, 0.4, 0.5)));
  material.maskNode = grow.greaterThanEqual(0.0).and(bdCut.lessThanEqual(0.157));

  const pt = bdSample.xz;
  const ctr = select(pt.x.lessThan(0.0), bdCenters.xy, bdCenters.zw);
  const q = abs(pt.sub(ctr));
  const d = abs(bdCut.sub(0.036));
  const crosshair = float(1.0)
    .sub(smoothstep(0.004, 0.011, min(q.x, q.y)))
    .mul(float(1.0).sub(smoothstep(0.15, 0.22, max(q.x, q.y))));
  const angle = atan(pt.y.sub(ctr.y), pt.x.sub(ctr.x));
  const r = length(q);
  const dial = abs(r.sub(1.38));
  const registration = float(1.0).sub(smoothstep(0.004, 0.014, dial));
  const seat = float(1.0).sub(smoothstep(0.003, 0.009, abs(r.sub(1.05))));
  const groove = float(1.0).sub(smoothstep(0.002, 0.009, abs(r.sub(1.31))));
  const ticks = float(1.0)
    .sub(smoothstep(0.1, 0.39, abs(sin(angle.mul(32.0)))))
    .mul(smoothstep(1.4, 1.44, r))
    .mul(float(1.0).sub(smoothstep(1.496, 1.53, r)));
  const trace = smoothstep(3.56, 4.01, clock.bdClock).mul(float(1.0).sub(smoothstep(-0.3, -0.04, bdCut)));
  const marks = clamp(crosshair.add(registration).add(ticks).add(seat.mul(0.52)).add(groove.mul(0.76)), 0.0, 1.0).mul(
    trace,
  );
  const spinTerm = float(1.0).sub(cos(angle.add(clock.bdClock.mul(10.0)).sub(q.x.mul(0.04))));
  const spinning = exp(spinTerm.mul(spinTerm).negate().mul(12.0));

  const fringe = exp(abs(bdCut.add(0.099)).negate().mul(44.0));
  const tooling = pow(float(0.5).add(float(0.5).mul(sin(d.mul(69.0)))), 5.0).mul(
    float(1.0).sub(smoothstep(0.17, 0.75, d)),
  );
  const planes = abs(sin(bdSample.y.mul(76.0).add(0.4)));
  const wall = smoothstep(-0.1, -0.06, bdCut);
  const glint = float(0.7).add(float(0.3).mul(sin(angle.mul(6.0).sub(clock.bdClock.mul(45.0)))));

  const stockRgb = mix(vec3(0x72 / 255, 0x90 / 255, 0xa5 / 255), vec3(0.84, 0.81, 0.76), clock.bdPaper);
  const darkened = stockRgb
    .mul(float(1.0).sub(marks.mul(0.83)))
    .mul(float(1.0).sub(tooling.mul(0.36)).sub(float(1.0).sub(planes).mul(0.53).mul(wall)));

  material.colorNode = darkened;
  material.roughnessNode = mix(float(0.47), float(0.86), clock.bdPaper);
  material.metalnessNode = mix(float(0.38), float(0.0), clock.bdPaper);

  const glowScale = mix(float(1.0), float(0.18), clock.bdPaper);
  const markGlow = marks.mul(vec3(0.0, 0.14, 0.2)).mul(float(0.25).add(spinning.mul(2.5)));
  const sparkGlow = vec3(1.1, 1.8, 2.2)
    .mul(glint)
    .mul(exp(abs(bdCut.add(0.104)).negate().mul(134.0)));
  const frontGlow = vec3(0.24, 1.44, 2.1).mul(fringe.add(exp(grow.negate().mul(13.0))));
  const softGlow = vec3(0.03, 0.09, 0.13).mul(exp(d.negate().mul(4.0)));
  material.emissiveNode = markGlow.add(sparkGlow).add(frontGlow).add(softGlow).mul(glowScale);

  const blank = new THREE.Mesh(plane, material);
  blank.frustumCulled = false;
  blank.visible = false;
  scene.add(blank);
  return {
    update(t: number) {
      detail.update(t);
      blank.visible = t >= 3 && t <= 5.89;
      bdPass.value = -0.15 + travel * smooth(3.99, 6.13, t);
    },
    dispose() {
      detail.dispose();
      scene.remove(blank);
      plane.dispose();
      material.dispose();
    },
  };
}

// A curled, tapered strip thrown tangentially from each cutting front.
// Sample each ballistic path in absolute time so scrubs, shutter samples
// and a live reverse seek leave exactly the same pieces in the air.
function curls(
  scene: THREE.Scene,
  rim: Point[],
  span: THREE.Vector4,
  top: number,
  travel: number,
  clock: ReturnType<typeof surfaceClock>,
) {
  const geo = new THREE.PlaneGeometry(1, 1, 1, 15);
  const v = geo.getAttribute("position");
  for (let i = 0; i < v.count; i++) {
    const k = i >> 1,
      frac = k / 15,
      a = frac * 6.9;
    v.setXYZ(i, (frac - 0.5) * 2 + v.getX(i) * 0.62 * (1 - 0.7 * frac), 0.45 * Math.sin(a), 0.45 * Math.cos(a));
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardNodeMaterial({
    color: 0x9fcadd,
    roughness: 0.34,
    metalness: 0.46,
    emissive: 0x183e5a,
    side: THREE.DoubleSide,
  });
  mat.colorNode = mix(vec3(0x9f / 255, 0xca / 255, 0xdd / 255), vec3(0.84, 0.81, 0.76), clock.bdPaper);
  mat.roughnessNode = mix(float(0.34), float(0.86), clock.bdPaper);
  mat.metalnessNode = mix(float(0.46), float(0.0), clock.bdPaper);
  mat.emissiveNode = vec3(0x18 / 255, 0x3e / 255, 0x5a / 255).mul(float(1.0).sub(clock.bdPaper));

  const bits = new THREE.InstancedMesh(geo, mat, 250);
  bits.frustumCulled = false;
  scene.add(bits);
  const d = new THREE.Object3D();
  const chips: { at: number; x: number; z: number; dx: number; dy: number; dz: number; size: number; a: number }[] = [];
  const near = Math.min(...rim.map((q) => q[1])),
    far = Math.max(...rim.map((q) => q[1]));
  for (let i = 0; i < 250; i++) {
    const side = i & 1;
    const at = 4.08 + side * 0.379 + (i >> 1) * 0.008;
    const r = -0.043 + travel * smooth(3.99, 6.13, at) - side * 0.68;
    const a = (at - 4) * 18 + (Math.floor(i * 0.5) % 5) * 1.25664 + Math.sin(i * 1.79) * 0.18;
    const x = (side ? span.z : span.x) + Math.cos(a) * r,
      z = (side ? span.w : span.y) + Math.sin(a) * r;
    const [lo, hi] = spanAt(rim, z);
    if (
      r < 0 ||
      x < lo + 0.075 ||
      x > hi - 0.075 ||
      z < near + 0.075 ||
      z > far - 0.075 ||
      (side ? Math.hypot(x - span.x, z - span.y) - 0.68 : Math.hypot(x - span.z, z - span.w) + 0.68) < r
    )
      continue;
    const size = 0.029 + (0.108 * ((i * 117) % 91)) / 91;
    const impulse = 1.36 + (1.96 * ((i * 47) % 71)) / 71;
    chips.push({
      at,
      x,
      z,
      dx: -Math.sin(a) * impulse,
      dz: Math.cos(a) * impulse,
      dy: 2.4 + (3.51 * ((i * 41) % 113)) / 113,
      size,
      a,
    });
  }
  return {
    update(t: number) {
      bits.visible = t > 4 && t < 5.58;
      if (!bits.visible) return;
      let count = 0;
      for (const c of chips) {
        const u = t - c.at,
          y = u * (c.dy - 17 * u);
        if (u < 0 || y < 0) continue;
        d.position.set(c.x + u * c.dx, top + y, c.z + u * c.dz);
        d.rotation.set(c.a * 0.3 + u * 15, c.a - u * 24, u * 9);
        d.scale.setScalar(c.size * smooth(0, 0.057, y) * smooth(5.58, 5.29, t));
        d.updateMatrix();
        bits.setMatrixAt(count++, d.matrix);
      }
      bits.count = count;
      bits.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      scene.remove(bits);
      bits.dispose();
      geo.dispose();
      mat.dispose();
    },
  };
}
