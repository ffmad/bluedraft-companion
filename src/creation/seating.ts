import * as T from "three/webgpu";
import {
  abs,
  dot,
  float,
  fwidth,
  materialColor,
  mx_noise_float,
  normalViewGeometry,
  positionViewDirection,
  smoothstep,
  uv,
  vec3,
} from "three/tsl";
import type { SetKit } from "./setKit.ts";

type Point = [number, number, number];
type Profile = [number, number][];
const pi = Math.PI;
const finished = new WeakSet<T.MeshStandardNodeMaterial>();

// The paint cache belongs to the set. Extend each reveal graph just once,
// even when several tables of the same kind share a single merged draw.
function upholstery(m: T.MeshStandardNodeMaterial) {
  if (finished.has(m)) return;
  finished.add(m);
  const rim = float(1)
    .sub(abs(dot(normalViewGeometry, positionViewDirection)))
    .clamp()
    .pow(3);
  const base = (m.colorNode ?? materialColor.rgb) as T.Node<"vec3">;
  m.colorNode = base.add(vec3(0.025, 0.03, 0.038).mul(rim));
}

function marble(m: T.MeshStandardNodeMaterial, high: boolean) {
  if (finished.has(m)) return;
  finished.add(m);
  // Planar stone coordinates in metres continue over the bevel and lip.
  const p = uv();
  const base = (m.colorNode ?? materialColor.rgb) as T.Node<"vec3">;
  const a = mx_noise_float(p.mul(11.4));
  const b = mx_noise_float(p.mul(36.1));
  const c = mx_noise_float(p.mul(113.5));
  const width = fwidth(p.x).add(fwidth(p.y)).max(0.0002);
  if (high) {
    const warp = a.mul(0.019).add(b.mul(0.005)).add(c.mul(0.0015));
    const fissure = abs(p.x.add(p.y.mul(0.29)).add(warp).add(0.061));
    const seam = abs(p.y.sub(p.x.mul(0.42)).sub(warp).sub(0.153));
    const vein = smoothstep(0.0024, width.mul(0.62).add(0.0045), fissure).oneMinus();
    const thread = smoothstep(0, width.mul(0.52).add(0.0019), seam).oneMinus();
    m.colorNode = base
      .mul(a.mul(0.17).add(1))
      .add(vec3(0.58, 0.36, 0.17).mul(vein).mul(b.mul(0.39).add(0.82)))
      .add(vec3(0.32, 0.23, 0.15).mul(thread).mul(float(0.003).div(width).min(1)));
  } else {
    const chip = a.add(b.mul(0.46)).add(c.mul(0.16));
    const white = smoothstep(0.009, 0.078, abs(chip)).oneMinus();
    const polish = smoothstep(0.002, 0.011, width).oneMinus();
    const fleck = mx_noise_float(p.mul(272)).mul(polish);
    const shade = chip.mul(0.95).add(c.mul(0.32)).add(fleck.mul(0.29)).add(0.96).max(0.25);
    m.colorNode = base.mul(shade).add(vec3(0.36, 0.345, 0.33).mul(white).mul(polish.mul(0.83).add(0.17)));
  }
}

function lathe(points: Profile, segments = 32) {
  return new T.LatheGeometry(
    points.map(([r, h]) => new T.Vector2(r, h)),
    segments,
  );
}

// Fluted inside, smooth outside on the dining chair. The stool's thinner,
// floating back has flutes on both sides. Each seam follows the curved shell.
function shell(high: boolean) {
  // Height, padded radius offset, relative tuft depth for a closed cross-section.
  const section: Point[] = [
    [0.03, 0.016, 0.2],
    [0.1, 0.02, 0.75],
    [0.42, 0.021, 1],
    [0.78, 0.021, 1],
    [0.94, 0.019, 0.94],
    [0.985, 0.013, 0.6],
    [1, 0, 0.28],
    [0.987, -0.013, 0.58],
    [0.95, -0.017, 0.9],
    [0.81, -0.019, 1],
    [0.42, -0.018, 1],
    [0.12, -0.017, 0.92],
    [0.035, -0.014, 0.52],
    [0, 0, 0.22],
  ];
  const ribs = high ? 15 : 11;
  const steps = ribs * 6;
  const stride = section.length;
  const positions: number[] = [],
    coords: number[] = [],
    indices: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const side = u * 2 - 1;
    const end = Math.abs(side);
    const pad = Math.pow(Math.abs(Math.sin(u * ribs * pi)), 0.55);
    const top = high ? 1.033 - 0.019 * end ** 2 : 0.827 - 0.168 * end ** 2.5;
    const bottom = high ? 0.814 - 0.006 * end ** 2 : 0.398 + 0.016 * end ** 2;
    for (let j = 0; j < stride; j++) {
      const [t, depth, tuft] = section[j];
      const angle = side * (high ? 1.63 : 1.73) + (high ? (t - 0.5) * 0.076 : 0);
      const rib = depth < 0 ? -0.011 : high ? 0.006 : 0;
      const dr = depth + rib * pad * tuft;
      const rx = (high ? 0.193 + 0.043 * t : 0.212 + 0.037 * t) + dr;
      const rz = (high ? 0.174 + 0.057 * t : 0.191 + 0.063 * t) + dr;
      const y = bottom + t * (top - bottom) + (2 * t - 1) * (0.0035 * pad - 0.011 * end ** 19);
      positions.push(Math.sin(angle) * rx, y, Math.cos(angle) * rz);
      coords.push(u, j / stride);
      if (i === steps) continue;
      const a = i * stride + j;
      const b = i * stride + ((j + 1) % stride);
      indices.push(a, a + stride, b, b, a + stride, b + stride);
    }
  }
  // Close the padded wing ends with the same winding as the adjacent skin.
  for (const i of [0, steps]) {
    const center = positions.length / 3;
    for (let n = 0; n < 3; n++) {
      const f = 3 * i * stride + n;
      positions.push((positions[f + 3 * 2] + positions[f + 3 * 10]) * 0.5);
    }
    coords.push(i / steps, 0.5);
    for (let j = 0; j < stride; j++) {
      const a = i * stride + j,
        b = i * stride + ((j + 1) % stride);
      if (i) indices.push(center, b, a);
      else indices.push(center, a, b);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
  g.setAttribute("uv", new T.Float32BufferAttribute(coords, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function cushion(high: boolean) {
  const g = lathe(
    [
      [0, 0],
      [0.175, 0],
      [0.199, 0.007],
      [0.207, 0.017],
      [0.208, 0.03],
      [0.207, 0.033],
      [0.208, 0.036],
      [0.202, 0.05],
      [0.183, 0.059],
      [0.128, 0.063],
      [0, 0.061],
    ],
    40,
  );
  if (high) return g;
  // Ease the round cushion into a rounded square at the front of the seat.
  const { position: p, normal } = g.attributes;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      z = p.getZ(i),
      radius = Math.hypot(x, z);
    if (!radius) continue;
    const n = 2.75 - (0.74 * z) / radius;
    const s = (Math.abs(x / radius) ** n + Math.abs(z / radius) ** n) ** (-1 / n);
    p.setXYZ(i, x * s * 1.035, p.getY(i), z * s);
    // Rotate the radial part of the profile normal onto the new outline.
    // Retaining the pole normals also keeps the centre and UV seam smooth.
    const nx = (Math.sign(x) * Math.abs(x / radius) ** (n - 1)) / 1.035;
    const nz = Math.sign(z) * Math.abs(z / radius) ** (n - 1);
    const w = Math.hypot(normal.getX(i), normal.getZ(i)) / Math.hypot(nx, nz);
    normal.setXYZ(i, nx * w, normal.getY(i), nz * w);
  }
  return g;
}

/** Two facing seats and a dressed table, in room metres. Local +Z faces the near seat. */
export function bistroSet(k: SetKit, x: number, z: number, yaw: number, high: boolean) {
  const { put, paint, rod } = k;
  const velvet = paint(0x15191e, 0.83);
  const brass = paint(0xe4ac59, 0.235, 0.89);
  const steel = paint(0x19191a, 0.39, 0.52);
  const stone = high ? paint(0x211e1f, 0.27) : paint(0x938b88, 0.22);
  const ceramic = paint(0xe2dac7, 0.23);
  const brew = paint(0x61432a, 0.19);
  const cover = paint(0x283c34, 0.66);
  upholstery(velvet);
  marble(stone, high);

  const cs = Math.cos(yaw),
    sn = Math.sin(yaw);
  const world = (a: number, h: number, b: number): Point => [x + cs * a + sn * b, h, z - sn * a + cs * b];
  const place = (g: T.BufferGeometry, m: T.Material, a = 0, h = 0, b = 0, angle = 0) =>
    put(g.rotateY(yaw + angle), m, ...world(a, h, b));
  const ring = (r: number, tube: number) => new T.TorusGeometry(r, tube, 7, 40).rotateX(pi / 2);
  const height = high ? 1.02 : 0.72;
  const radius = high ? 0.3 : 0.34;

  // Shallow black steel plate or spun brass tulip, each with a recessed collar.
  place(
    lathe(
      high
        ? [
            [0, 0],
            [0.204, 0],
            [0.207, 0.004],
            [0.206, 0.008],
            [0.173, 0.013],
            [0.114, 0.031],
            [0.063, 0.054],
            [0.039, 0.077],
            [0.03, 0.098],
            [0.028, 0.135],
            [0.028, height - 0.067],
            [0.036, height - 0.048],
            [0.103, height - 0.034],
            [0.103, height - 0.019],
          ]
        : [
            [0, 0],
            [0.227, 0],
            [0.23, 0.004],
            [0.23, 0.009],
            [0.227, 0.011],
            [0.06, 0.014],
            [0.037, 0.016],
            [0.029, 0.02],
            [0.027, 0.024],
            [0.027, height - 0.061],
            [0.034, height - 0.052],
            [0.12, height - 0.034],
            [0.12, height - 0.018],
          ],
      40,
    ),
    high ? brass : steel,
  );
  const top = lathe(
    [
      [0, -0.02],
      [radius - 0.003, -0.02],
      [radius, -0.018],
      [radius, -0.002],
      [radius - 0.002, 0],
      [radius - 0.005, 0],
      [0, 0],
    ],
    56,
  );
  const p = top.attributes.position;
  for (let i = 0; i < p.count; i++) top.attributes.uv.setXY(i, p.getX(i) + p.getY(i) * 0.21, p.getZ(i));
  place(top, stone, 0, height);
  if (high) {
    const rim = lathe(
      [
        [0.299, -0.003],
        [0.3, 0],
        [0.3, 0.01],
        [0.298, 0.012],
        [0.289, 0.012],
        [0.287, 0.01],
        [0.287, -0.001],
      ],
      56,
    );
    for (let i = 0; i < rim.attributes.position.count; i++)
      rim.attributes.uv.setXY(i, rim.attributes.position.getX(i), rim.attributes.position.getZ(i));
    place(rim, stone, 0, height);
  }

  for (const side of [-1, 1]) {
    const seatZ = side * 0.54;
    const turn = side === 1 ? 0 : pi;
    const point = (a: number, h: number, b: number) => world(side * a, h, seatZ + side * b);
    place(shell(high), velvet, 0, 0, seatZ, turn);
    place(cushion(high), velvet, 0, high ? 0.697 : 0.393, seatZ, turn);
    if (high) {
      place(
        lathe([
          [0, 0],
          [0.189, 0],
          [0.195, 0.004],
          [0.194, 0.009],
          [0.154, 0.018],
          [0.1, 0.035],
          [0.059, 0.061],
          [0.036, 0.083],
          [0.032, 0.105],
          [0.031, 0.393],
          [0.027, 0.397],
          [0.026, 0.397],
          [0.026, 0.648],
          [0.038, 0.664],
          [0.132, 0.682],
          [0.203, 0.686],
          [0.212, 0.693],
          [0.212, 0.7],
          [0.205, 0.704],
          [0, 0.704],
        ]),
        brass,
        0,
        0,
        seatZ,
      );
      place(ring(0.211, 0.008), brass, 0, 0.701, seatZ);
      place(ring(0.171, 0.009), brass, 0, 0.284, seatZ);
      for (const s of [-1, 1]) {
        rod(brass, point(s * 0.171, 0.284, 0), point(s * 0.021, 0.284, 0), 0.008, 10);
        rod(brass, point(s * 0.164, 0.699, 0.132), point(s * 0.167, 0.932, 0.151), 0.006, 10);
      }
    } else {
      for (const sx of [-1, 1])
        for (const sz of [-1, 1]) {
          const foot = point(sx * 0.18, 0.005, sz * 0.172);
          rod(brass, foot, point(sx * 0.139, 0.408, sz * 0.132), 0.009, 12);
          put(new T.CylinderGeometry(0.0094, 0.009, 0.01, 12), steel, ...foot);
        }
    }
  }

  // Vary the occupied settings without changing them as the film scrubs.
  const pair = Math.sin(x * 12.1 + z * 7.7) > 0;
  for (const s of pair ? [1, -1] : [1]) {
    const a = 0.039 * s,
      b = 0.148 * s;
    place(
      lathe(
        [
          [0, 0],
          [0.038, 0],
          [0.04, 0.002],
          [0.071, 0.009],
          [0.076, 0.013],
          [0.075, 0.016],
          [0.071, 0.016],
          [0.05, 0.008],
          [0.031, 0.006],
          [0, 0.006],
        ],
        24,
      ),
      ceramic,
      a,
      height,
      b,
    );
    place(
      lathe(
        [
          [0, 0.006],
          [0.024, 0.006],
          [0.026, 0.012],
          [0.035, 0.018],
          [0.041, 0.031],
          [0.045, 0.06],
          [0.044, 0.063],
          [0.041, 0.063],
          [0.04, 0.052],
          [0, 0.047],
        ],
        24,
      ),
      ceramic,
      a,
      height,
      b,
    );
    place(new T.CylinderGeometry(0.0407, 0.04, 0.002, 24), brew, a, height + 0.057, b);
    const handle = new T.TorusGeometry(0.017, 0.0048, 7, 18, pi * 1.23).rotateZ(-pi * 0.615);
    place(handle, ceramic, a + s * 0.041, height + 0.039, b, s === 1 ? 0 : pi);
  }
  const angle = 0.21;
  place(new T.BoxGeometry(0.122, 0.004, 0.172), cover, -0.172, height + 0.002, 0.012, angle);
  place(new T.BoxGeometry(0.116, 0.003, 0.166), ceramic, -0.172, height + 0.0055, 0.012, angle);
  place(new T.BoxGeometry(0.122, 0.0015, 0.172), cover, -0.172, height + 0.00775, 0.012, angle);
  place(new T.CylinderGeometry(0.009, 0.009, 0.0005, 16), brass, -0.172, height + 0.00875, 0.012);
}
