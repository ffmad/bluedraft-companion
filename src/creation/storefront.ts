import * as T from "three/webgpu";
import { fixtureKit, type SetKit } from "./setKit.ts";
import { coffeeBar } from "./counter.ts";
import { bistroSet } from "./seating.ts";
import { wallDisplay } from "./decor.ts";

export const shopWindow = { left: -1.73, sill: 0.06, pitch: 0.51, rise: 0.44, z: -6.42, columns: 6, rows: 5 };
export type Fixture = { bulb: T.Vector3; radius: number; depth: number };
// Physical ceiling services in a continuous room. The track, cable, shade,
// emitter and spot share the same anchor even when the clock runs backwards.
function services(k: SetKit) {
  const { paint, glow, put, turned, box, rod, ball } = k;
  const concrete = paint(0xaaa59f),
    enamel = paint(0xc8c3b7, 0.44, 0.19),
    zinc = paint(0x96908c, 0.38, 0.58);
  const wire = paint(0x282323, 0.53, 0.2),
    dark = paint(0x171617, 0.54, 0.38),
    brass = paint(0xb48348, 0.36, 0.65);
  const light = glow(7.7, 4.15, 1.42),
    paper = glow(3.28, 1.67, 0.48),
    rib = glow(1.34, 0.58, 0.14);
  const ceiling = 3.17;
  box(concrete, 0.3, ceiling + 0.05, -1.4, 5, 0.1, 10.8);
  for (const z of [-5.66, -2.45, 1.68]) box(concrete, 0.3, 3.076, z, 4.95, 0.19, 0.2);
  for (const x of [-1.46, 0.86, 1.7]) {
    const y = x > 1 ? 2.82 : 2.94;
    box(dark, x, y, -1.9, 0.033, 0.027, 8.8);
    for (const z of [-5.92, -3.2, -0.75, 1.94]) turned(wire, x, (ceiling + y) / 2, z, 0.004, 0.004, ceiling - y);
  }
  for (const z of [-4.18, -0.81, 1.56]) {
    box(enamel, -0.25, 3.044, z, 0.88, 0.16, 0.85);
    box(enamel, -0.25, 2.962, z, 0.91, 0.033, 0.88);
    box(wire, -0.25, 2.94, z, 0.61, 0.014, 0.59);
    for (let i = -10; i <= 10; i++) box(zinc, -0.25, 2.927, z + i * 0.027, 0.605, 0.01, 0.012);
    for (const s of [-1, 1]) {
      box(wire, -0.25, 2.937, z + s * 0.368, 0.692, 0.015, 0.046);
      box(zinc, -0.25 + s * 0.378, 2.938, z, 0.048, 0.014, 0.63);
    }
  }
  for (const [x, y, r] of [
    [2.46, 2.85, 0.097],
    [2.19, 3.008, 0.043],
    [-1.8, 2.92, 0.058],
    [-1.62, 3.02, 0.025],
  ]) {
    rod(enamel, [x, y, -6.39], [x, y, 3.1], r, 18);
    for (let j = 0; j < 12; j++) {
      const z = 2.67 - j * 0.78;
      rod(zinc, [x, y, z], [x, y, z + 0.018], r + 0.004, 18);
      if (j % 2 === 0) rod(zinc, [x, y, z], [x, ceiling, z], 0.006);
    }
  }
  for (const z of [-5.55, -2.69, 0.8]) {
    rod(enamel, [1.01, 2.84, z], [2.46, 2.84, z], 0.046, 16);
    put(new T.TorusGeometry(0.131, 0.046, 10, 18, Math.PI / 2).rotateZ(Math.PI), enamel, 1.01, 2.97, z);
    turned(enamel, 0.879, 3.066, z, 0.046, 0.046, 0.194);
  }
  const sources: Fixture[] = [];
  function hang(x: number, z: number, y: number, kind: "paper" | "cone" | "cage", spill: boolean) {
    const depth = kind === "paper" ? 0.4 : kind === "cone" ? 0.115 : 0.165;
    const r = kind === "paper" ? 0.106 : kind === "cone" ? 0.15 : 0.065;
    turned(dark, x, 3.143, z, 0.062, 0.062, 0.054);
    turned(wire, x, (3.123 + y) / 2, z, 0.003, 0.003, 3.123 - y);
    turned(brass, x, y + depth * 0.5 + 0.037, z, 0.021, 0.024, 0.078);
    if (kind === "paper") {
      const silhouette = Array.from(
        { length: 19 },
        (_, i) =>
          new T.Vector2(r * (0.38 + 0.62 * Math.pow(Math.sin((i * Math.PI) / 18), 0.32)), depth * (i / 18 - 0.5)),
      );
      put(new T.LatheGeometry(silhouette, 24), paper, x, y, z);
      for (let i = 1; i < 34; i++) {
        const a = i / 34;
        const radius = r * (0.38 + 0.62 * Math.pow(Math.sin(a * Math.PI), 0.32));
        turned(rib, x, y + depth * (a - 0.5), z, radius + 0.0008, radius + 0.0008, 0.00165);
      }
      turned(brass, x, y - depth * 0.5, z, 0.037, 0.035, 0.012);
    } else if (kind === "cone") {
      put(new T.CylinderGeometry(0.07, 0.151, 0.116, 6), dark, x, y, z);
      put(new T.CylinderGeometry(0.15, 0.125, 0.014, 6), brass, x, y - 0.062, z);
      put(new T.CylinderGeometry(0.117, 0.117, 0.003, 6), paper, x, y - 0.07, z);
    } else {
      for (let j = 0; j < 6; j++) {
        const a = (j * Math.PI) / 3;
        const mid: [number, number, number] = [x + 0.088 * Math.cos(a), y - 0.022, z + 0.088 * Math.sin(a)];
        const low: [number, number, number] = [
          x + 0.061 * Math.cos(a + 0.524),
          y - 0.102,
          z + 0.061 * Math.sin(a + 0.524),
        ];
        rod(brass, [x + 0.024 * Math.cos(a), y + 0.097, z + 0.024 * Math.sin(a)], mid, 0.0023);
        rod(brass, mid, low, 0.0023);
        rod(brass, low, [x + 0.088 * Math.cos(a + 1.047), y - 0.022, z + 0.088 * Math.sin(a + 1.047)], 0.0023);
      }
    }
    const base = kind === "cage" ? y : y - depth * 0.5 - 0.017;
    ball(light, x, base, z, 0.031, 0.039, 0.031);
    if (spill)
      sources.push({ bulb: new T.Vector3(x, base - 0.037, z), radius: r, depth: kind === "paper" ? 0.066 : 0.071 });
  }
  for (const [z, y] of [
    [-5.68, 2.49],
    [-4.13, 2.47],
    [-2.64, 2.39],
    [-1.32, 2.36],
  ])
    hang(1.69, z, y, "cone", z === -2.64 || z === -1.32);
  hang(-1.19, -1.46, 2.31, "paper", true);
  hang(0.53, -4.51, 2.32, "paper", false);
  hang(0.46, -0.43, 2.42, "paper", true);
  for (const z of [-5.77, -3.48, -2.52, 0.66, 1.38]) hang(0.32, z, 2.7, "cage", false);
  for (const z of [-4.94, -3.7, -1.62, -0.5, 0.33]) {
    turned(dark, -1.46, 2.86, z, 0.042, 0.042, 0.158);
    turned(light, -1.46, 2.776, z, 0.036, 0.036, 0.014);
  }
  return sources;
}

// The street beyond the glazing has actual depth. The cool outer facade,
// railings, half-height privacy film and door frame occlude independently.
function facade(k: SetKit, plaster: T.Material) {
  const { paint, glow, box, rod, put, turned } = k;
  const metal = paint(0x24262a, 0.44, 0.42),
    silver = paint(0x888984, 0.36, 0.6),
    trim = paint(0x4e4947);
  const glass = glow(1.61, 2.03, 2.3),
    rafter = glow(0.67, 0.86, 0.98),
    frosted = glow(0.95, 1.21, 1.4);
  const { left, pitch, z, rows, columns, rise, sill } = shopWindow;
  const w = pitch * columns,
    h = rows * rise,
    mid = left + w * 0.5;
  box(glass, 0, 1.5, z - 3.78, 13, 6, 0.22);
  for (const y of [0.65, 1.44, 2.62, 3.78]) box(rafter, 0, y, z - 3.56, 11, 0.1, 0.32);
  for (let i = -8; i <= 8; i++) box(rafter, 0.66 * i, 1.68, z - 3.55, 0.05, 4.6, 0.26);
  box(frosted, -0.4, 0.3, z - 1, 7, 0.59, 0.075);
  for (let i = -12; i < 12; i++) rod(silver, [i * 0.23, -0.02, z - 0.9], [i * 0.23, 0.84, z - 0.9], 0.012);
  for (const y of [0.38, 0.81]) rod(silver, [-3, y, z - 0.9], [3, y, z - 0.9], 0.022);
  for (let i = 0; i <= columns; i++) {
    box(metal, left + i * pitch, 1.15, z, i === 2 || i === 4 ? 0.045 : 0.024, h + 0.13, 0.065);
    if (i > 1 && i < 5) box(silver, left + i * pitch + 0.016, 1.16, z + 0.03, 0.01, h, 0.015);
  }
  for (let i = 0; i <= rows; i++) box(metal, mid, sill + rise * i, z, w, i === rows ? 0.11 : 0.021, 0.06);
  box(plaster, 0.27, 2.74, z, 5.12, 0.88, 0.23);
  box(plaster, -1.988, 1.18, z, 0.51, 2.52, 0.23);
  box(plaster, 2.067, 1.18, z, 1.48, 2.52, 0.23);
  box(trim, mid, 2.355, z + 0.028, w + 0.055, 0.148, 0.222);
  for (const y of [0.92, 1.31]) rod(silver, [0.26, y, z], [0.26, y, z + 0.144], 0.016);
  rod(silver, [0.26, 0.92, z + 0.144], [0.26, 1.31, z + 0.144], 0.018);
  box(metal, mid, 2.46, z + 0.19, 0.273, 0.13, 0.12);
  box(glow(0.07, 1.52, 0.57), mid, 2.46, z + 0.256, 0.248, 0.104, 0.012);
  // Exit marker and the rack are silhouettes at the far end of the aisle.
  const sign = glow(2.15, 2.41, 2.35);
  box(sign, mid - 0.049, 2.46, z + 0.264, 0.04, 0.071, 0.003);
  box(sign, mid + 0.036, 2.462, z + 0.264, 0.062, 0.009, 0.003);
  for (const s of [-1, 1]) box(sign, mid + 0.057, 2.462 + s * 0.012, z + 0.265, 0.035, 0.008, 0.002, s * 0.72);
  for (const u of [-1.92, -1.18]) {
    rod(metal, [u, 0, -5.55], [u, 1.67, -5.55], 0.014);
    rod(metal, [u, 0.015, -5.79], [u, 0.015, -5.32], 0.014);
  }
  rod(metal, [-1.94, 1.66, -5.55], [-1.16, 1.66, -5.55], 0.014);
  for (let i = 0; i < 6; i++) {
    const u = -1.86 + i * 0.108;
    rod(trim, [u, 1.67, -5.55], [u, 1.584, -5.55], 0.004);
    for (const s of [-1, 1]) rod(trim, [u, 1.584, -5.55], [u, 1.513, -5.55 + s * 0.203], 0.009);
    if (i === 3 || i === 5) continue;
    // Draped coats, gathered at the shoulders.
    const length = 0.9 + 0.16 * Math.sin(3.68 * i);
    const coat = paint([0x242632, 0x312f2b, 0x262023, 0x31333a, 0x191c22][i], 0.94);
    const path = [
      [0.69, 0],
      [0.71, 0.36],
      [0.54, 0.91],
      [0.52, 0.95],
      [0.31, 0.988],
      [0.18, 1],
    ];
    const cloth = new T.LatheGeometry(
      path.map(([d, h]) => new T.Vector2(d, h * length)),
      22,
    );
    const p = cloth.attributes.position;
    for (let n = 0; n < p.count; n++) {
      const a = Math.atan2(p.getX(n), p.getZ(n));
      p.setX(n, p.getX(n) * 0.096 + 0.014 * Math.sin(a * 8 + i));
      p.setZ(n, p.getZ(n) * 0.358);
    }
    cloth.computeVertexNormals();
    put(cloth, coat, u, 1.59 - length, -5.55);
  }
  const pot = paint(0x544636),
    stem = paint(0x514734),
    leaves = [0x2a4935, 0x476238, 0x687742, 0x344d2c].map((c) => paint(c, 0.57));
  for (const [x, pz, phase] of [
    [-0.94, -5.92, 1],
    [0.9, -5.85, 4],
    [-1.84, -1.19, 6],
  ]) {
    turned(pot, x, 0.188, pz, 0.175, 0.126, 0.376);
    turned(trim, x, 0.375, pz, 0.185, 0.182, 0.037);
    for (let j = 0; j < 7; j++) {
      const angle = 2.399 * j + phase,
        height = 0.6 + 0.56 * (0.5 + 0.5 * Math.sin(j * 3.69 + phase));
      const u = Math.cos(angle) * 0.17,
        v = Math.sin(angle) * 0.196;
      rod(stem, [x, 0.36, pz], [x + u, 0.39 + height, pz + v], 0.005, 6);
      for (let i = 0; i < 9; i++) {
        const t = 0.4 + (0.6 * i) / 8,
          a = i * 2.4 + angle;
        const at: [number, number, number] = [x + u * t, 0.39 + t * height, pz + v * t];
        const end: [number, number, number] = [
          at[0] + Math.cos(a) * 0.075,
          at[1] + 0.026,
          at[2] + Math.sin(a) * 0.075,
        ];
        rod(stem, at, end, 0.0019, 5);
        const blade = new T.SphereGeometry(1, 10, 6);
        const p = blade.attributes.position;
        const rise = 0.036 + 0.05 * Math.sin(a + phase);
        for (let n = 0; n < p.count; n++) {
          const y = p.getY(n),
            w = (y + 1) * 0.5;
          p.setXYZ(
            n,
            0.133 * w,
            rise * w + 0.044 * Math.sin(w * Math.PI) + p.getZ(n) * 0.003,
            p.getX(n) * (0.036 - 0.026 * y * y),
          );
        }
        blade.computeVertexNormals();
        put(blade.rotateX(0.45 * Math.sin(angle + i)).rotateY(-a), leaves[(i + 3 * j) % 4], ...end);
      }
    }
  }
}

export function furnishStorefront(k: SetKit, wall: T.Material, tiles: T.Material[], grout: T.Material) {
  const { box, rod, paint, glow, turned } = k;
  const graphite = paint(0x322f2c, 0.4, 0.28),
    oak = paint(0x8b6544);
  box(grout, 0.285, -0.025, -1.36, 5, 0.047, 10.5);
  for (let i = 0; i < 10; i++)
    for (let j = 0; j < 21; j++) {
      const row = Math.abs((i * 193 + j * 41 + i * j * 7) % tiles.length);
      box(tiles[row], -1.96 + i * 0.5, -0.006, -6.285 + j * 0.5, 0.4975, 0.011, 0.4975);
    }
  box(wall, -2.28, 1.62, -1.39, 0.16, 3.3, 10.45);
  box(wall, 2.85, 1.62, -1.39, 0.16, 3.3, 10.45);
  for (const x of [-2.185, 2.755]) box(graphite, x, 0.056, -1.4, 0.028, 0.11, 10.34);
  for (const z of [-4.96, -1.75, 1.42]) {
    box(wall, -2.08, 1.58, z, 0.29, 3.19, 0.32);
    box(wall, 2.67, 1.58, z, 0.22, 3.19, 0.28);
  }
  facade(k, wall);
  coffeeBar(k);
  wallDisplay(fixtureKit(k, 2.755, 0, 0.015, -Math.PI / 2));
  bistroSet(k, -1.015, -2.39, -0.17, false);
  bistroSet(k, -1.11, -4.41, 0.18, false);
  bistroSet(k, 1.98, 0.19, 0.08, true);
  // The tray and open oak cubbies are freestanding furniture at the bar end.
  for (const u of [0.82, 1.051]) for (const v of [-1.95, -1.49]) turned(graphite, u, 0.042, v, 0.013, 0.013, 0.084);
  box(graphite, 0.935, 0.762, -1.72, 0.351, 0.024, 0.6);
  for (const y of [0.09, 0.32, 0.545, 0.742]) box(oak, 0.935, y, -1.72, 0.34, 0.018, 0.585);
  for (const z of [-2.005, -1.72, -1.435]) box(oak, 0.935, 0.418, z, 0.33, 0.655, 0.019);
  for (const [x, z] of [
    [0.895, -1.904],
    [0.838, -1.584],
  ]) {
    turned(paint(0xdcd5c1), x, 0.415, z, 0.065, 0.054, 0.165);
    turned(graphite, x, 0.501, z, 0.065, 0.066, 0.009);
  }
  const light = glow(3.14, 1.61, 0.58);
  for (const z of [-4.77]) {
    box(graphite, 2.733, 1.899, z, 0.072, 0.102, 0.106);
    box(light, 2.733, 1.958, z, 0.067, 0.008, 0.092);
    box(light, 2.733, 1.84, z, 0.067, 0.008, 0.092);
  }
  // Printed paper and a companion print, on the plaster between columns.
  const panel = fixtureKit(k, -2.19, 1.64, -3.42, Math.PI / 2);
  const paper = paint(0xcebfa8);
  for (const z of [-0.41, 0.41]) {
    panel.box(graphite, z, 0, 0, 0.625, 0.91, 0.018);
    panel.box(paper, z, 0, 0.01, 0.603, 0.889, 0.012);
    for (let j = 0; j < 6; j++)
      panel.box(j === 0 ? oak : graphite, z, -0.21 + j * 0.024, 0.017, 0.22 + 0.08 * Math.cos(j), 0.009, 0.002);
    panel.put(new T.CircleGeometry(0.135, 28), z > 0 ? oak : graphite, z, 0.1, 0.017);
  }
  return services(k);
}
