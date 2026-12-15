import * as T from "three/webgpu";
import { exp, float, positionGeometry, vec3 } from "three/tsl";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { SetKit } from "./setKit.ts";

/** Café service island and recessed shelving, in metres. The operator stands
 * in the aisle on the positive X side. The guest sees the long brushed rear
 * panel and the inset, tapered end of the two-group machine. */
export function coffeeBar(k: SetKit) {
  const { box, turned, ball, put, paint, glow, rod } = k;
  const black = paint(0x141415, 0.43, 0.17),
    rubber = paint(0x08080a, 0.77),
    top = paint(0x222021, 0.225, 0.26),
    joint = paint(0x55504b, 0.76),
    brass = paint(0xc49754, 0.285, 0.74),
    steel = paint(0xbdbab2, 0.35, 0.54),
    chrome = paint(0xe0dfdc, 0.19, 0.76),
    smoke = paint(0x4b4744, 0.19, 0.61),
    white = paint(0xf4e8d7, 0.25),
    kraft = paint(0xc38c55, 0.74),
    roast = paint(0x45271c, 0.61),
    blue = paint(0x25314d, 0.34),
    ochre = paint(0xc96524, 0.51),
    claret = paint(0x732436, 0.39),
    light = glow(3.2, 2.33, 1.22),
    screen = glow(0.42, 0.68, 0.69);
  // Keep flat normals/UV seams on extrusions while sharing the kit's indexed batches.
  function indexed(g: T.BufferGeometry) {
    if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i));
    return g;
  }
  const rounded = (m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number, r: number) =>
    put(indexed(new RoundedBoxGeometry(w, h, d, 1, r)), m, x, y, z);
  const ring = (m: T.Material, x: number, y: number, z: number, r: number, t: number) =>
    put(new T.TorusGeometry(r, t, 5, 20).rotateX(Math.PI / 2), m, x, y, z);
  function cup(x: number, y: number, z: number, m: T.Material, scale = 1) {
    const bowl = new T.LatheGeometry(
      [
        [0.011, 0],
        [0.026, 0],
        [0.036, 0.014],
        [0.042, 0.055],
        [0.042, 0.061],
        [0.038, 0.061],
        [0.034, 0.025],
        [0.019, 0.009],
        [0, 0.009],
      ].map(([r, h]) => new T.Vector2(r * scale, h * scale)),
      14,
    );
    put(bowl, m, x, y, z);
    put(new T.TorusGeometry(0.016, 0.0038, 5, 12).scale(0.8, 1, 1), m, x - 0.042 * scale, y + 0.036 * scale, z);
  }
  function paperCups(x: number, y: number, z: number, count: number) {
    const height = 0.106 + (count - 1) * 0.012;
    turned(kraft, x, y + height / 2, z, 0.045, 0.032, height);
    for (let i = 0; i < count; i++) turned(white, x, y + 0.104 + i * 0.012, z, 0.047, 0.046, 0.004);
    turned(roast, x, y + height + 0.0003, z, 0.042, 0.042, 0.0005);
  }
  function jar(x: number, y: number, z: number, h: number, r: number, m: T.Material) {
    turned(m, x, y + 0.46 * h, z, r, r, 0.92 * h);
    turned(steel, x, y + 0.94 * h, z, r * 0.86, r * 0.94, 0.065 * h);
    turned(chrome, x, y + 0.986 * h, z, r * 0.97, r * 0.97, 0.047 * h);
    turned(white, x, y + 0.49 * h, z, r + 0.001, r + 0.001, 0.24 * h);
    box(black, x - r - 0.002, y + 0.5 * h, z, 0.002, 0.054 * h, 0.83 * r);
  }

  // Narrow stacked glazed strips wrap the corner without a change of course.
  // The outer ring of each face rolls back into the recessed grout bed.
  const x0 = 1.12,
    x1 = 1.85,
    front = -1.32,
    back = -4.7,
    cy = 1,
    zc = (front + back) / 2,
    xc = (x0 + x1) / 2;
  const length = front - back,
    width = x1 - x0,
    ledY = cy - 0.027;
  box(joint, xc, 0.496, zc, width - 0.065, 0.942, length - 0.065);
  box(rubber, xc, 0.018, zc, width - 0.081, 0.036, length - 0.081);
  const tiles = [0x363331, 0x45423f, 0x39393b].map((c) => {
    const m = paint(c, 0.208, 0.31);
    // Diffuse spill from the continuous warm underside of the stone cap.
    const falloff = exp(float(ledY).sub(positionGeometry.y).max(0).mul(-16));
    const spill = vec3(0.34, 0.207, 0.097).mul(falloff);
    m.emissiveNode = m.emissiveNode ? (m.emissiveNode as T.Node<"vec3">).add(spill) : spill;
    return m;
  });
  const rows = 43,
    pitch = 0.938 / rows;
  function tileFace(w: number) {
    const g = new T.PlaneGeometry(w, pitch, 3, 3);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const outerX = i % 4 === 0 || i % 4 === 3,
        outerY = i < 4 || i >= 12;
      p.setXYZ(
        i,
        Math.sign(p.getX(i)) * (w / 2 - (outerX ? 0.0012 : 0.0038)),
        Math.sign(p.getY(i)) * (pitch / 2 - (outerY ? 0.00072 : 0.0025)),
        outerX || outerY ? 0 : 0.00125,
      );
    }
    g.computeVertexNormals();
    return g;
  }
  const along = (length - 0.062) / 15,
    end = (width - 0.062) / 3;
  const sideTile = tileFace(along).rotateY(-Math.PI / 2),
    endTile = tileFace(end);
  for (let j = 0; j < rows; j++) {
    const y = 0.029 + (j + 0.5) * pitch;
    for (let i = 0; i < 18; i++) {
      const m = tiles[Math.floor(3 * (0.5 + 0.499 * Math.sin(27 * i + 42.3 * j + 0.17 * j * i)))];
      if (i < 15) put(sideTile.clone(), m, x0 + 0.031, y, front - 0.031 - (i + 0.5) * along);
      else put(endTile.clone(), m, x0 + 0.031 + (i - 14.5) * end, y, front - 0.031);
    }
  }
  sideTile.dispose();
  endTile.dispose();
  box(brass, xc, cy - 0.018, zc, width - 0.009, 0.009, length - 0.009);
  box(light, x0 + 0.019, ledY, zc, 0.015, 0.009, length - 0.03);
  box(light, xc, ledY, front - 0.019, width - 0.03, 0.009, 0.015);
  rounded(top, xc, cy - 0.007, zc, width, 0.014, length, 0.0035);

  // Stainless shell with a rolled rear, tapering side caps and smoked inset.
  const mz = -2.043,
    half = 0.468;
  const cover = new T.Shape();
  cover.moveTo(-0.244, 0.105);
  cover.quadraticCurveTo(-0.29, 0.101, -0.271, 0.049);
  cover.lineTo(-0.206, -0.069);
  cover.quadraticCurveTo(-0.193, -0.102, -0.151, -0.102);
  cover.lineTo(0.201, -0.102);
  cover.quadraticCurveTo(0.242, -0.1, 0.255, -0.049);
  cover.lineTo(0.268, 0.06);
  cover.quadraticCurveTo(0.273, 0.105, 0.229, 0.105);
  cover.quadraticCurveTo(0.012, 0.119, -0.244, 0.105);
  function casing(m: T.Material, z: number, span: number, factor: number) {
    const g = new T.ExtrudeGeometry(cover, {
      depth: span,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.002,
      bevelSegments: 2,
      curveSegments: 4,
    }).scale(factor, factor, 1);
    put(indexed(g), m, xc, 1.263, z - span / 2);
  }
  casing(steel, mz, 2 * half, 1);
  for (const side of [-1, 1]) {
    const z = mz + side * (half + 0.009);
    casing(black, z, 0.017, 0.999);
    casing(chrome, z + side * 0.012, 0.009, 0.856);
    casing(smoke, z + side * 0.019, 0.005, 0.793);
    rod(chrome, [1.301, 1.292, z + side * 0.024], [1.665, 1.298, z + side * 0.024], 0.005);
    rod(black, [1.36, 1.225, z + side * 0.024], [1.671, 1.226, z + side * 0.024], 0.009);
    for (const x of [1.354, 1.68]) ball(chrome, x, 1.268, z + side * 0.024, 0.005, 0.005, 0.004);
    // A real gap under the projecting shoulder and two swept steel supports.
    box(black, 1.44, 1.107, mz + side * 0.383, 0.118, 0.172, 0.052, -0.41);
    box(steel, 1.43, 1.113, mz + side * 0.415, 0.103, 0.177, 0.018, -0.41);
    for (const x of [1.342, 1.705]) turned(rubber, x, 1.013, mz + side * 0.39, 0.027, 0.028, 0.026);
  }
  rounded(black, 1.524, 1.037, mz, 0.51, 0.038, 0.903, 0.009);
  box(chrome, 1.631, 1.06, mz, 0.283, 0.014, 0.858);
  for (let i = -15; i <= 15; i++) box(smoke, 1.642, 1.068, mz + i * 0.026, 0.248, 0.003, 0.006);
  for (const q of [-0.184, 0.184]) {
    const z = mz + q;
    turned(chrome, 1.64, 1.15, z, 0.064, 0.055, 0.037);
    turned(black, 1.64, 1.12, z, 0.052, 0.052, 0.023);
    rod(chrome, [1.642, 1.119, z], [1.731, 1.115, z + 0.009], 0.009);
    rod(rubber, [1.713, 1.115, z + 0.009], [1.843, 1.103, z + 0.025], 0.015);
    for (const d of [-1, 1]) turned(chrome, 1.642, 1.093, z + 0.017 * d, 0.008, 0.004, 0.031);
  }
  // A bent steam wand wraps around the operator's end of the machine.
  rod(chrome, [1.706, 1.32, mz + 0.453], [1.778, 1.316, mz + 0.505], 0.008);
  rod(chrome, [1.778, 1.316, mz + 0.505], [1.779, 1.153, mz + 0.539], 0.006);
  rod(black, [1.778, 1.283, mz + 0.512], [1.779, 1.216, mz + 0.526], 0.011);
  rod(chrome, [1.779, 1.153, mz + 0.539], [1.751, 1.054, mz + 0.525], 0.005);
  box(smoke, 1.283, 1.156, mz, 0.017, 0.009, 0.9);
  rounded(chrome, 1.485, 1.381, mz, 0.485, 0.015, 0.925, 0.006);
  for (const x of [1.276, 1.685]) {
    rod(chrome, [x, 1.422, mz - 0.412], [x, 1.422, mz + 0.412], 0.006);
    for (const dz of [-0.412, 0, 0.412]) turned(chrome, x, 1.404, mz + dz, 0.006, 0.006, 0.042);
  }
  for (let i = -3; i <= 3; i++) {
    const z = mz + i * 0.112;
    cup(1.37, 1.389, z, i % 3 === 0 ? black : white, 0.91);
    if (i > -3 && i < 2) cup(1.554, 1.389, z, i % 2 ? white : blue, 0.82);
  }
  paperCups(1.559, 1.389, mz - 0.31, 10);

  // Ceramic utensil crocks at the end, a glass water jar and a low pitcher.
  for (const side of [-1, 1]) {
    const x = 1.318 + side * 0.049;
    turned(side < 0 ? white : kraft, x, 1.061, -1.425, 0.043, 0.04, 0.122);
    turned(roast, x, 1.123, -1.425, 0.038, 0.038, 0.002);
    for (let i = -2; i <= 2; i++)
      rod(
        i % 2 ? steel : kraft,
        [x + 0.006 * i, 1.117, -1.425],
        [x + 0.017 * i, 1.179 + 0.009 * Math.cos(3 * i), -1.425 + 0.006 * i],
        0.003,
      );
  }
  jar(1.188, 1, -2.365, 0.224, 0.058, smoke);
  turned(steel, 1.21, 1.058, -2.196, 0.04, 0.048, 0.116);
  ring(chrome, 1.21, 1.116, -2.196, 0.04, 0.002);
  put(new T.TorusGeometry(0.028, 0.0035, 5, 14).rotateY(Math.PI / 2), chrome, 1.21, 1.063, -2.151);

  // Twin grinders, the second hopper lower. Separate collars, feed cones,
  // dosing forks, bean windows and lids make the profile read across the aisle.
  for (let i = 0; i < 2; i++) {
    const z = -2.722 - i * 0.313,
      base = 1.325 - i * 0.082,
      x = 1.5;
    rounded(black, x + 0.037, 1.016, z, 0.307, 0.032, 0.225, 0.011);
    turned(i ? black : steel, x, (base + 1.03) / 2, z, 0.086, 0.117, base - 1.03);
    turned(smoke, x, base, z, 0.104, 0.106, 0.028);
    turned(chrome, x, base + 0.021, z, 0.103, 0.103, 0.012);
    turned(black, x, base + 0.046, z, 0.048, 0.057, 0.04);
    turned(roast, x, base + 0.155, z, 0.12, 0.043, 0.187);
    turned(smoke, x, base + 0.256, z, 0.121, 0.12, 0.018);
    turned(black, x, base + 0.271, z, 0.127, 0.128, 0.014);
    turned(chrome, x, base + 0.288, z, 0.028, 0.026, 0.023);
    rounded(black, x + 0.101, base - 0.041, z, 0.082, 0.075, 0.094, 0.008);
    box(screen, x + 0.143, base - 0.036, z, 0.003, 0.027, 0.063);
    turned(chrome, x + 0.121, base - 0.103, z, 0.032, 0.018, 0.069);
    for (const d of [-1, 1]) rod(chrome, [x + 0.073, 1.108, z + d * 0.034], [x + 0.18, 1.1, z + d * 0.032], 0.006);
  }
  paperCups(1.24, 1, -2.716, 9);
  paperCups(1.242, 1, -2.844, 5);
  rounded(roast, 1.376, 1.015, -3.38, 0.403, 0.03, 0.391, 0.007);
  for (const [z, m] of [
    [-3.28, white],
    [-3.43, kraft],
  ] as const) {
    turned(chrome, 1.363, 1.039, z, 0.065, 0.065, 0.017);
    turned(smoke, 1.363, 1.101, z, 0.05, 0.06, 0.108);
    turned(m, 1.363, 1.206, z, 0.077, 0.019, 0.111);
    turned(roast, 1.363, 1.262, z, 0.07, 0.07, 0.001);
    for (let i = -3; i <= 3; i++)
      rod(steel, [1.348, 1.083, z + i * 0.007], [1.311, 1.149, z + i * 0.007], 0.0016, 5);
  }

  // Customer terminal, angled glass, receipt slot and low pastry display.
  const tillZ = -3.843;
  rounded(black, 1.564, 1.027, tillZ, 0.349, 0.054, 0.36, 0.009);
  rod(smoke, [1.585, 1.052, tillZ], [1.546, 1.216, tillZ], 0.034);
  box(black, 1.505, 1.228, tillZ, 0.037, 0.198, 0.304, -0.31);
  box(smoke, 1.485, 1.235, tillZ, 0.008, 0.18, 0.282, -0.31);
  for (let i = 0; i < 4; i++)
    box(
      i === 0 ? screen : steel,
      1.464 + i * 0.009,
      1.18 + i * 0.028,
      tillZ - 0.04,
      0.003,
      0.009,
      0.138 - i * 0.021,
      -0.31,
    );
  rounded(white, 1.273, 1.051, tillZ, 0.152, 0.102, 0.144, 0.014);
  box(rubber, 1.262, 1.102, tillZ, 0.008, 0.003, 0.103);
  box(white, 1.254, 1.124, tillZ, 0.002, 0.047, 0.088, 0.33);
  for (let j = 0; j < 2; j++) {
    const z = -4.18 - 0.293 * j;
    rounded(brass, 1.453, 1.012, z, 0.472, 0.024, 0.269, 0.008);
    box(white, 1.453, 1.026, z, 0.455, 0.006, 0.255);
    for (let i = 0; i < 3; i++) {
      const x = 1.314 + 0.138 * i;
      ball(j ? roast : kraft, x, 1.061, z, 0.058, 0.034, 0.087);
      for (let h = -1; h <= 1; h++)
        ball(j ? claret : ochre, x + 0.003 * h, 1.077, z + 0.036 * h, 0.045, 0.021, 0.025, 0.15 * h);
    }
  }

  // Shallow service alcove. Pale boxed stock and dark vessels are clustered
  // in small runs like the photographed ledge, leaving the recess visible.
  const wall = 2.77,
    shelfZ = -2.83,
    run = 2.55,
    shelfY = 2.036;
  box(black, wall - 0.017, 1.743, shelfZ, 0.03, 2.05, run);
  for (let i = 0; i <= 4; i++)
    box(rubber, wall - 0.047, 1.743, shelfZ - run / 2 + (i * run) / 4, 0.042, 2.05, 0.027);
  box(black, wall - 0.142, 2.755, shelfZ, 0.28, 0.033, run + 0.02);
  for (const d of [-1, 1]) box(black, wall - 0.132, 1.736, shelfZ + (d * run) / 2, 0.262, 2.048, 0.034);
  box(black, wall - 0.191, 0.477, shelfZ, 0.376, 0.954, run);
  box(top, wall - 0.212, 0.97, shelfZ, 0.421, 0.033, run + 0.016);
  box(black, wall - 0.19, shelfY - 0.013, shelfZ, 0.378, 0.026, run);
  box(black, wall - 0.181, 2.469, shelfZ - 0.023, 0.36, 0.029, 0.976);
  for (const d of [-1, 1])
    rod(smoke, [wall - 0.31, shelfY, shelfZ + 0.47 * d], [wall - 0.31, 2.74, shelfZ + 0.47 * d], 0.004);
  // A small black service screen sits in the shadow below the shelf.
  box(rubber, wall - 0.093, 1.695, shelfZ + 0.26, 0.072, 0.337, 0.624);
  box(top, wall - 0.131, 1.695, shelfZ + 0.26, 0.007, 0.31, 0.597);
  box(screen, wall - 0.133, 1.542, shelfZ + 0.499, 0.005, 0.004, 0.009);
  for (let i = 0; i < 6; i++) {
    const z = -3.212 + i * 0.133,
      h = i % 3 === 0 ? 0.137 : 0.163;
    for (let j = 0; j < (i < 2 ? 1 : 2); j++) {
      const y = shelfY + h * (0.5 + j);
      box(i === 1 ? kraft : white, wall - 0.211, y, z, 0.183, h - 0.003, 0.129);
      box(i === 2 || i === 3 ? ochre : roast, wall - 0.304, y + 0.014, z, 0.003, 0.019, 0.076);
      box(brass, wall - 0.304, y - 0.029, z, 0.003, 0.007, 0.048);
    }
  }
  for (const [z, m] of [
    [-2.225, black],
    [-1.914, white],
  ] as const) {
    turned(m, wall - 0.21, shelfY + 0.011, z, 0.083, 0.089, 0.022);
    turned(m, wall - 0.21, shelfY + 0.071, z, 0.018, 0.035, 0.108);
    turned(m, wall - 0.21, shelfY + 0.133, z, 0.103, 0.039, 0.038);
    ball(m, wall - 0.21, shelfY + 0.179, z, 0.104, 0.079, 0.104);
    ring(brass, wall - 0.21, shelfY + 0.18, z, 0.104, 0.006);
    ball(chrome, wall - 0.21, shelfY + 0.265, z, 0.022, 0.019, 0.022);
  }
  for (let i = 0; i < 4; i++) {
    const z = -3.872 + i * 0.15;
    jar(wall - 0.218, shelfY, z, 0.19 + 0.027 * (i % 2), 0.065, [ochre, ochre, blue, smoke][i]);
    jar(wall - 0.185, 0.987, z, 0.16, 0.054, i % 2 ? white : roast);
  }
  for (let i = 0; i < 3; i++) {
    const z = shelfZ + i * 0.199 - 0.194;
    turned(brass, wall - 0.197, 2.506, z, 0.037, 0.065, 0.045);
    ball(i === 1 ? ochre : claret, wall - 0.197, 2.567, z, 0.065, 0.054, 0.064);
    for (let j = -1; j <= 1; j++)
      rod(brass, [wall - 0.197, 2.605, z], [wall - 0.19, 2.685 - 0.025 * Math.abs(j), z + j * 0.043], 0.004);
  }
}
