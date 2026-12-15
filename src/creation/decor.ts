import * as T from "three/webgpu";
import type { SetKit } from "./setKit.ts";

type Point = [number, number, number];

// Local metres. The caller supplies the plaster face at z=0 and the lighting.
export function wallDisplay(k: SetKit) {
  const { box, turned, put, paint, glow, rod } = k;
  const coal = paint(0x222126, 0.49, 0.27),
    chalk = paint(0xf2f1e9, 0.7),
    biscuit = paint(0xe8d9b0, 0.71),
    gold = paint(0xe3a135, 0.32, 0.74),
    red = paint(0xc42429, 0.44),
    pewter = paint(0xbcbfc3, 0.32, 0.74),
    chestnut = paint(0x584034, 0.57),
    green = paint(0x408456, 0.57),
    straw = paint(0xf1ad42, 0.59),
    light = glow(5.5, 3.3, 1.18);
  const pi = Math.PI;
  const ring = (m: T.Material, x: number, y: number, z: number, r: number, gauge: number) =>
    put(new T.TorusGeometry(r, gauge, 6, 36).rotateX(pi / 2), m, x, y, z);
  const bead = (m: T.Material, [x, y, z]: Point, r: number) => put(new T.SphereGeometry(r, 7, 5), m, x, y, z);
  function cord(m: T.Material, points: Point[], width: number, steps = 12) {
    const curve = new T.CatmullRomCurve3(points.map(([x, y, z]) => new T.Vector3(x, y, z)));
    put(new T.TubeGeometry(curve, steps, width, 5, false), m, 0, 0, 0);
  }

  // A small wall hoop with a recessed pale backing and raised white bank mark.
  const cx = 0.22,
    rim = 2.1,
    rz = 0.2,
    radius = 0.113;
  const board = rim + 0.09;
  box(paint(0xc8c5bc, 0.42), cx, board, 0.0435, 0.433, 0.319, 0.015);
  for (const side of [-1, 1]) {
    const x = cx + side * 0.166;
    box(coal, x, board + 0.106, 0.019, 0.028, 0.076, 0.038);
    box(pewter, x, board + 0.128, 0.044, 0.034, 0.021, 0.036);
    box(chalk, cx + side * 0.214, board + 0.034, 0.05, 0.024, 0.226, 0.019);
    box(coal, cx + side * 0.214, board - 0.115, 0.05, 0.024, 0.075, 0.019);
    box(chalk, cx + side * 0.106, board - 0.013, 0.057, 0.022, 0.138, 0.012);
    rod(pewter, [x, board + 0.121, 0.058], [x, board + 0.121, 0.067], 0.005, 8);
  }
  box(chalk, cx, board + 0.158, 0.05, 0.452, 0.024, 0.019);
  box(coal, cx, board - 0.162, 0.05, 0.452, 0.021, 0.019);
  box(chalk, cx, board + 0.067, 0.057, 0.234, 0.022, 0.012);
  box(chalk, cx, board - 0.09, 0.057, 0.234, 0.018, 0.012);
  box(red, cx, rim - 0.008, 0.07, 0.082, 0.035, 0.018);
  box(red, cx, rim, 0.087, 0.067, 0.009, 0.027);
  for (const s of [-1, 1]) {
    rod(red, [cx + s * 0.026, rim - 0.021, 0.077], [cx + s * 0.063, rim, 0.106], 0.004, 6);
    bead(pewter, [cx + s * 0.029, rim - 0.011, 0.079], 0.0045);
  }
  ring(red, cx, rim, rz, radius, 0.0066);
  // Alternating knots put each cord on an actual diamond edge. The last
  // course draws inward under the weight of a tied bell and ribbon.
  const count = 10;
  const widths = [radius, 0.089, 0.066, 0.051, 0.042, 0.026, 0.009];
  const heights = [0, 0.028, 0.062, 0.101, 0.139, 0.173, 0.203];
  function knot(row: number, i: number): Point {
    const a = ((i + 0.5 * (row % 2)) * 2 * pi) / count;
    return [
      cx + widths[row] * Math.cos(a) - (0.008 * row) / 6,
      rim - heights[row],
      rz + widths[row] * Math.sin(a) + (0.009 * row) / 6,
    ];
  }
  for (let i = 0; i < count; ++i) {
    for (let j = 0; j < widths.length - 1; ++j) {
      const a = knot(j, i);
      rod(chalk, a, knot(j + 1, i), 0.00175, 4);
      rod(chalk, a, knot(j + 1, i + (j % 2 ? 1 : -1)), 0.00175, 4);
    }
  }
  const bx = cx - 0.008,
    bz = rz + 0.009;
  const bowY = rim - 0.405;
  rod(biscuit, [bx, rim - 0.2, bz], [bx, bowY, bz], 0.0021, 5);
  turned(gold, bx, rim - 0.212, bz, 0.012, 0.008, 0.018);
  bead(gold, [bx, rim - 0.266, bz], 0.014);
  ring(gold, bx, rim - 0.278, bz, 0.014, 0.0024);
  for (const s of [-1, 1]) {
    cord(
      red,
      [
        [bx, bowY, bz],
        [bx + 0.052 * s, bowY + 0.031, bz],
        [bx + 0.059 * s, bowY + 0.008, bz + 0.017],
        [bx, bowY, bz + 0.008],
      ],
      0.009,
    );
    box(red, bx + s * 0.029, bowY - 0.032, bz, 0.018, 0.079, 0.008, s * 0.58);
    turned(gold, bx + s * 0.014, bowY - 0.053, bz + 0.012, 0.007, 0.017, 0.026);
    bead(red, [bx + s * 0.016, bowY - 0.07, bz + 0.012], 0.008);
  }
  bead(red, [bx, bowY, bz + 0.015], 0.015);

  // Four apertures up and down, with a narrow dried spray bound above.
  const sx = -0.9,
    sy = 1.91;
  box(coal, sx, sy, 0.054, 0.196, 0.077, 0.108);
  for (const s of [-1, 1]) {
    box(coal, sx, sy + s * 0.04, 0.05, 0.199, 0.005, 0.094);
    for (let i = 0; i < 4; ++i) box(light, sx + (i - 1.5) * 0.045, sy + s * 0.043, 0.05, 0.032, 0.004, 0.076);
  }
  for (let i = -2; i <= 2; ++i) {
    const end: Point = [sx + i * 0.024, sy + 0.56 - 0.032 * Math.abs(i), 0.037 + 0.008 * i];
    rod(gold, [sx, sy + 0.04, 0.045], end, 0.003, 6);
    const dx = i * 0.021,
      dy = sy + 0.44 - 0.024 * Math.abs(i);
    for (const s of [-1, 1])
      put(
        new T.SphereGeometry(1, 7, 5).scale(0.006, 0.03, 0.004),
        i === 1 ? red : straw,
        sx + dx + s * 0.009,
        dy + s * 0.018,
        0.05 + i * 0.006,
        -0.42 * s,
      );
  }
  box(chestnut, sx, sy + 0.339, 0.057, 0.043, 0.051, 0.031);
  box(red, sx, sy + 0.334, 0.076, 0.039, 0.012, 0.008);
  box(straw, sx, sy + 0.258, 0.062, 0.037, 0.104, 0.018, -0.04);
  for (let i = -3; i <= 3; ++i) {
    const a = i * 0.26;
    box(straw, sx - 0.04 + Math.sin(a) * 0.086, sy + 0.24 + Math.cos(a) * 0.086, 0.089, 0.023, 0.052, 0.004, -a);
  }
  const dy = sy - 0.214;
  box(coal, sx, dy, 0.003, 0.038, 0.038, 0.006, pi / 4);
  box(red, sx, dy, 0.011, 0.146, 0.146, 0.014, pi / 4);
  for (let i = 0; i < 6; ++i) {
    const a = (i * pi) / 3;
    put(
      new T.SphereGeometry(1, 7, 5).scale(0.007, 0.018, 0.002),
      gold,
      sx + Math.sin(a) * 0.022,
      dy + Math.cos(a) * 0.022,
      0.02,
      -a,
    );
  }
  bead(gold, [sx, dy, 0.023], 0.008);
  // Tiny paper contact prints. Each holds a different still life of dishes,
  // table edges and colored shadows. No portraits or type are needed.
  const papers = [chestnut, straw, coal, chestnut, coal, chestnut, biscuit, red, coal];
  for (let i = 0; i < 9; ++i) {
    const x = sx + 0.018 + ((i === 8 ? 3 : i % 4) - 1.5) * 0.081,
      y = sy - 0.483 - Math.floor(i / 4) * 0.068;
    const tilt = Math.sin(i * 7.9) * 0.028;
    box(chalk, x, y, 0.002, 0.078, 0.064, 0.004, tilt);
    box(papers[i], x, y + 0.002, 0.005, 0.067, 0.049, 0.002, tilt);
    box(i % 2 ? gold : chestnut, x, y - 0.01, 0.007, 0.056, 0.01, 0.0015, Math.cos(i * 1.7) * 0.18);
    const px = x + 0.012 * Math.sin(i * 5.1);
    put(
      new T.SphereGeometry(1, 9, 5).scale(0.016, 0.009, 0.0017),
      i % 3 === 1 ? coal : biscuit,
      px,
      y + 0.003,
      0.008,
      tilt,
    );
    put(
      new T.SphereGeometry(1, 8, 4).scale(0.009, 0.005, 0.001),
      i % 3 ? chestnut : green,
      px,
      y + 0.005,
      0.0096,
      tilt,
    );
  }

  // Packed boxes at the floor. The bottle crate's lattice sits proud of the
  // dark inset to read at a grazing angle without an alpha texture.
  box(coal, -0.488, 0.181, 0.163, 0.185, 0.362, 0.224);
  box(gold, -0.488, 0.119, 0.276, 0.158, 0.009, 0.003);
  box(chestnut, -0.488, 0.072, 0.277, 0.133, 0.062, 0.006);
  box(biscuit, -0.257, 0.182, 0.198, 0.274, 0.364, 0.294);
  box(biscuit, -0.257, 0.356, 0.198, 0.284, 0.029, 0.305);
  for (const s of [-1, 1]) box(biscuit, -0.257 + s * 0.113, 0.183, 0.347, 0.017, 0.333, 0.013);
  const gx = 0.047;
  box(green, gx, 0.184, 0.147, 0.295, 0.368, 0.182);
  box(coal, gx, 0.184, 0.24, 0.269, 0.34, 0.008);
  for (let i = 0; i < 15; i++) box(green, gx + (i - 7) * 0.019, 0.184, 0.248, 0.005, 0.342, 0.01);
  for (let i = 0; i < 18; i++) box(green, gx, 0.022 + i * 0.019, 0.249, 0.269, 0.005, 0.01);
  for (const y of [0.019, 0.182, 0.349]) box(green, gx, y, 0.247, 0.295, 0.014, 0.018);
  const gx2 = -0.427;
  turned(chestnut, gx2, 0.435, 0.179, 0.144, 0.115, 0.144);
  turned(gold, gx2, 0.508, 0.179, 0.149, 0.148, 0.017);
  turned(coal, gx2, 0.516, 0.179, 0.136, 0.135, 0.003);
  for (let i = 0; i < 24; ++i) {
    const a = i * 2.4,
      r = 0.125 * Math.sqrt(i / 24);
    const x = gx2 + r * Math.cos(a),
      z = 0.179 + r * Math.sin(a);
    box([biscuit, straw, red, chalk][i % 4], x, 0.523 + 0.011 * Math.sin(i * 2), z, 0.034, 0.052, 0.023, a);
    box(gold, x, 0.543 + 0.011 * Math.sin(i * 2), z, 0.01, 0.019, 0.025, a);
  }

  // Silver foil twigs with staggered white wool berries. The same branch
  // path meets the vase mouth for every frame and every regeneration.
  const vx = 0.94,
    vz = 0.236;
  const profile = [
    [0.002, 0],
    [0.069, 0],
    [0.074, 0.012],
    [0.074, 0.065],
    [0.09, 0.179],
    [0.089, 0.208],
    [0.076, 0.235],
    [0.046, 0.262],
    [0.043, 0.292],
    [0.048, 0.304],
    [0.047, 0.313],
    [0.038, 0.313],
    [0.036, 0.29],
    [0.033, 0.245],
    [0.002, 0.245],
  ];
  put(
    new T.LatheGeometry(
      profile.map(([x, y]) => new T.Vector2(x, y)),
      24,
    ),
    coal,
    vx,
    0,
    vz,
  );
  ring(gold, vx, 0.307, vz, 0.045, 0.004);
  ring(pewter, vx, 0.015, vz, 0.073, 0.0025);
  const stems = [
    [-0.36, 1.47, 0.107],
    [-0.29, 1.99, -0.078],
    [-0.127, 2.31, 0.055],
    [-0.032, 2.39, -0.045],
    [0.078, 2.14, 0.079],
    [0.127, 1.64, -0.074],
    [0.013, 1.33, 0.19],
  ];
  for (let i = 0; i < stems.length; i++) {
    const [dx, h, dz] = stems[i];
    let p: Point = [vx + 0.005 * (i - 3), 0.26, vz - 0.009 * Math.sin(i)];
    for (let j = 1; j <= 9; j++) {
      const t = j / 9,
        a = i * 2.41 + j * 5.48;
      const q: Point = [
        vx + dx * t ** 1.58 + 0.012 * Math.sin(a),
        0.26 + (h - 0.26) * t,
        vz + dz * t + 0.013 * Math.cos(a),
      ];
      rod(pewter, p, q, 0.0048 - 0.0024 * t, 5);
      if (j > 2) {
        const sign = (i + j) % 2 ? 1 : -1;
        const tip: Point = [
          q[0] + sign * (0.029 + 0.027 * Math.cos(a)),
          q[1] + 0.072 + 0.034 * Math.sin(a),
          q[2] + 0.046 * Math.sin(a),
        ];
        rod(pewter, q, tip, 0.0023, 5);
        bead(chalk, tip, 0.014 + 0.004 * Math.sin(a * 1.5));
        if (j > 5) bead(chalk, q, 0.013 + 0.003 * Math.cos(a * 1.9));
      }
      p = q;
    }
  }
}
