import { fixtureKit } from "./setKit.ts";
import { finishNoise } from "../../packages/viewer/finish.ts";
import { wgslFn } from "three/tsl";
import { furnishStorefront, shopWindow } from "./storefront.ts";
import { vaporVolume } from "../shaders/vapor.ts";
import { contactReceiver } from "./receiver.ts";
import { pendantLight, windowLight } from "../shaders/daylight.ts";
import type { FinishLibrary } from "../shaders/finish.ts";
import * as T from "three/webgpu";
import {
  abs,
  float,
  mix,
  sin,
  smoothstep,
  uniform,
  uv,
  vec3,
  positionWorld,
  materialColor,
  floor,
  fract,
  dot,
  vec2,
} from "three/tsl";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { smooth } from "./score.ts";
import type { directAssembly } from "./direction";

// The floor and the sconce use the same world coordinates as the set.
// No photo projection or camera-aligned highlights.
const plasterLight = wgslFn(`
fn plasterLight(p: vec3f) -> vec3f {
  let dy=abs(p.y-1.91);
  let dz=min(abs(p.z+0.885),abs(p.z+4.77));
  let fan=exp(-pow(dz/(0.049+0.67*dy),2.0)-dy*3.2);
  let close=exp(-5.*(dz+dy));
  let fall=smoothstep(2.6,2.76,p.x)*(1.-smoothstep(1.0,1.6,dy));
  return vec3f(2.26,1.26,0.47)*(fan+.08*close)*fall;
}`);
const firedTile = wgslFn(
  `
fn firedTile(p: vec3f) -> f32 {
  return 1.+bdBody(p*3.)*.16+bdBody(p*21.)*.08+bdBody(p*105.)*.023;
}`,
  [finishNoise],
);
// A reversible presentation set in metres. This subtree is a sibling of the
// model, never part of its GLB, engineering measurements or verification.
export function furnish(
  scene: T.Scene,
  plan: ReturnType<typeof directAssembly>,
  scale: number,
  library: FinishLibrary,
  renderer: T.WebGPURenderer,
) {
  const vapor = plan.emitter && vaporVolume(scene, plan.emitter);
  const steamGain = library.level("vapor");
  if (!plan.cafe)
    return {
      sample(t: number) {
        vapor?.sample(t, steamGain.value * smooth(20.7, 23, t) * smooth(30.8, 30.1, t));
      },
      dispose() {
        vapor?.dispose();
      },
    };
  const daylightGain = library.level("daylight");
  const roomGain = uniform(0);
  const floorContact = contactReceiver(renderer, new T.Vector3(0, -0.0005 * scale, 0), 6.6 * scale, 1024, roomGain);
  const service = plan.subject.getCenter(new T.Vector3());
  service.y = plan.table!.box.max.y;
  const footprint = plan.subject.getSize(new T.Vector3());
  const width = Math.max(footprint.x, footprint.z, 0.001 * scale) / scale;
  const tableContact = contactReceiver(renderer, service, width * scale * 2.1, 256, roomGain);
  const table = new Set(plan.table!.leaves.map(({ mesh }) => mesh));
  const room = new T.Group();
  room.name = plan.storefront ? "Presentation • storefront" : "Presentation • reading room";
  room.scale.setScalar(scale);
  scene.add(room);
  const materials: T.Material[] = [];
  // The cut plane rises through the unscaled set. Each board, leaf, pendant
  // and pot retains the same proportions and position throughout the shot.
  const progress = uniform(0);
  const p = positionWorld.div(scale);
  const plane = progress.mul(4.7).sub(0.03).sub(p.y).sub(p.x.add(3.2).mul(0.115)).sub(p.z.add(3.3).mul(0.069));
  const mask = plane.greaterThan(0);
  const grain = (x: T.Node<"float">, y: T.Node<"float">) => {
    const v = vec2(x, y);
    return fract(sin(dot(floor(v), vec2(12.9898, 78.233))).mul(43758.543));
  };
  const wood = (color: number, roughness = 0.68, metalness = 0) => {
    const m = new T.MeshStandardNodeMaterial({ color, roughness, metalness });
    m.maskNode = mask;
    const line = float(1).sub(smoothstep(0.0, 0.032, plane));
    const paper = smoothstep(0.0, 0.38, plane);
    m.colorNode = mix(vec3(0.89, 0.79, 0.61), materialColor.rgb, paper);
    m.emissiveNode = vec3(0.56, 0.32, 0.13).mul(line);
    materials.push(m);
    return m;
  };
  const walnut = wood(0x6f3a22),
    light = wood(0xbb764a),
    espresso = wood(0x36241e),
    plaster = wood(0xd6af7f),
    green = wood(0x294639),
    bronze = wood(0xbb8041, 0.37, 0.72),
    cream = wood(0xe2cfad),
    leaf = wood(0x48602e),
    brick = wood(0x9c5435),
    slate = wood(0x29362d);
  const boards = [0x975936, 0x90512d, 0x864226, 0xa4603b, 0x854826].map((c) => wood(c));
  for (const board of boards) {
    const x = p.x.mul(255).add(sin(p.z.mul(10).add(p.x.mul(4))).mul(0.85));
    const g = grain(x, p.z.mul(8))
      .mul(0.155)
      .add(sin(x.add(p.z.mul(3))).mul(0.065));
    board.colorNode = materialColor.rgb.mul(g.add(0.86));
    board.maskNode = null;
    board.roughnessNode = float(board.roughness);
    library.finish({ material: "Oak boards" }, board, p, float(1));
    floorContact.receive(board);
  }
  for (const trim of [walnut, light, espresso]) {
    trim.roughnessNode = float(trim.roughness);
    library.finish({ material: "Walnut" }, trim, p.xzy, smoothstep(0, 0.36, plane));
  }
  const lamp = new T.MeshBasicNodeMaterial({ color: new T.Color(4, 2.15, 0.82) });
  lamp.maskNode = mask;
  materials.push(lamp);
  const opening = plan.storefront
    ? shopWindow
    : { left: -3.07, sill: 0.91, pitch: 0.37, rise: 0.59, z: -3.16, columns: 6, rows: 3 };
  const widthOfGlass = opening.columns * opening.pitch,
    heightOfGlass = opening.rows * opening.rise;
  const focus = plan.table!.box.getCenter(new T.Vector3()).lerp(plan.seat!.box.getCenter(new T.Vector3()), 0.55);
  const daylight = windowLight(
    scene,
    scale,
    daylightGain,
    {
      // Aim through the top row, so the lintel shades the polished top.
      center: new T.Vector3(
        opening.left + widthOfGlass / 2,
        opening.sill + heightOfGlass - opening.rise / 2,
        opening.z,
      ),
      inward: new T.Vector3(0, 0, 1),
      tint: plan.storefront ? 0xffe8cb : undefined,
      width: widthOfGlass,
      height: heightOfGlass,
      at: focus.divideScalar(scale).setY(0),
      power: plan.storefront ? 1.08 : 3.74,
    },
    plan.table!.box,
  );
  for (const { mesh } of plan.whole.leaves) {
    floorContact.cast(mesh);
    if (plan.feature.has(mesh)) tableContact.cast(mesh);
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      daylight.receive(m, plan.feature.has(mesh));
      if (table.has(mesh)) {
        tableContact.receive(m);
        daylight.reflect(m);
      }
    }
  }
  const batches = new Map<T.Material, T.BufferGeometry[]>();
  const put = (g: T.BufferGeometry, m: T.Material, x: number, y: number, z: number, r = 0) => {
    g.rotateZ(r).translate(x, y, z);
    const batch = batches.get(m) ?? [];
    batch.push(g);
    batches.set(m, batch);
  };
  const box = (m: T.Material, x: number, y: number, z: number, w: number, h: number, d: number, r = 0) =>
    put(new T.BoxGeometry(w, h, d), m, x, y, z, r);
  const turned = (m: T.Material, x: number, y: number, z: number, top: number, bottom: number, h: number) =>
    put(new T.CylinderGeometry(top, bottom, h, 24), m, x, y, z);
  const ball = (m: T.Material, x: number, y: number, z: number, a: number, b: number, c: number, r = 0) =>
    put(new T.SphereGeometry(1, 16, 10).scale(a, b, c), m, x, y, z, r);
  const pendants: ReturnType<typeof pendantLight>[] = [];
  const day = new T.MeshBasicNodeMaterial({ color: new T.Color(2.28, 2.42, 2.08) });
  day.maskNode = mask;
  materials.push(day);
  if (plan.storefront) {
    const paintCache = new Map<string, T.MeshStandardNodeMaterial>();
    const glowCache = new Map<string, T.MeshBasicNodeMaterial>();
    const kit = fixtureKit({
      put,
      paint(color, r = 0.68, m = 0) {
        const key = [color, r, m].join("/");
        let v = paintCache.get(key);
        if (!v) {
          v = wood(color, r, m);
          paintCache.set(key, v);
        }
        return v;
      },
      glow(r, g, b) {
        const key = [r, g, b].join("/");
        let v = glowCache.get(key);
        if (!v) {
          v = new T.MeshBasicNodeMaterial({ color: new T.Color(r, g, b) });
          v.maskNode = mask;
          materials.push(v);
          glowCache.set(key, v);
        }
        return v;
      },
    });
    const wall = wood(0xb0aaa3, 0.82);
    wall.emissiveNode = (wall.emissiveNode as T.Node<"vec3">).add(
      (plasterLight(p) as T.Node<"vec3">).mul(roomGain),
    );
    wall.colorNode = (wall.colorNode as T.Node<"vec3">).mul(
      (firedTile(p.mul(1.7)) as T.Node<"float">).sub(1).mul(0.4).add(1),
    );
    const grout = wood(0x5e554c, 0.8);
    const tiles = [0x897468, 0x87705d, 0x776556, 0x937961, 0x887565].map((c) => wood(c, 0.53));
    for (const m of [...tiles, grout]) {
      m.colorNode = materialColor.rgb.mul(firedTile(p) as T.Node<"float">);
      m.maskNode = null;
      m.emissiveNode = null;
      floorContact.receive(m);
      boards.push(m);
    }
    const fixtures = furnishStorefront(kit, wall, tiles, grout);
    for (const { bulb, radius, depth } of fixtures) pendants.push(pendantLight(scene, scale, bulb, radius, depth));
  } else {
    // Matched floorboards, base rails and panelled plaster return walls.
    for (let i = -23; i <= 23; i++) {
      for (let j = -1; j <= 1; j++)
        box(boards[Math.abs(17 * i + j * 3) % 5], i * 0.163, -0.024, j * 3 + (i % 3) * 0.44, 0.162, 0.047, 2.998);
    }
    for (const side of [-1, 1]) {
      box(plaster, side * 3.15, 1.5, -0.4, 0.15, 3.1, 7.5);
      box(green, side * 3.03, 0.48, -0.4, 0.1, 0.96, 7.5);
      box(bronze, side * 2.97, 0.98, -0.4, 0.05, 0.02, 7.5);
      for (let i = -6; i < 6; i++) box(walnut, side * 2.97, 0.47, i * 0.52, 0.045, 0.94, 0.043);
    }
    // Keep the ceiling outside the dolly volume throughout the build.
    for (let x = -3; x < 3; x += 0.67) box(walnut, x, 2.97, -2.5, 0.08, 0.11, 1.15);
    box(plaster, 1.24, 1.5, -3.24, 4.2, 3.1, 0.17);
    box(green, 0, 0.46, -3.13, 6.4, 0.92, 0.14);
    box(walnut, 0, 0.935, -3.05, 6.4, 0.05, 0.16);
    // Light well with several real depth layers behind the mullions.
    box(day, -2, 1.65, -4.3, 3.1, 3.1, 0.1);
    box(plaster, -2, 2.89, -3.24, 2.52, 0.36, 0.18);
    for (let j = 0; j < 28; j++) {
      const t = j * 39.32;
      ball(
        j % 3 === 0 ? green : leaf,
        -2 + 1.53 * Math.sin(t),
        1.1 + 0.46 * Math.cos(j * 2.1),
        -3.94 - 0.1 * Math.sin(t),
        0.24,
        0.46,
        0.17,
        0.5 * Math.sin(t),
      );
    }
    for (let i = 0; i <= opening.columns; i++)
      box(espresso, opening.left + i * opening.pitch, 1.78, opening.z, 0.041, 1.93, 0.12);
    for (let j = 0; j <= opening.rows; j++)
      box(
        walnut,
        opening.left + widthOfGlass / 2 - 0.01,
        opening.sill + j * opening.rise,
        opening.z - 0.01,
        widthOfGlass,
        0.034,
        0.095,
      );
    // Back bar. Ripples and seams are physical, so parallax survives the dolly.
    box(green, 1.14, 0.5, -2.32, 3.3, 1, 0.61);
    for (let i = 0; i < 67; i++) box(i % 3 ? walnut : light, -0.48 + i * 0.049, 0.5, -2, 0.026, 0.92, 0.035);
    box(cream, 1.14, 1.02, -2.32, 3.42, 0.06, 0.72);
    box(bronze, 1.14, 0.095, -1.96, 3.35, 0.03, 0.04);
    for (let j = 0; j < 3; j++) {
      const y = 1.35 + j * 0.395;
      box(walnut, 1.1, y, -2.98, 3.25, 0.052, 0.34);
      box(lamp, 1.1, y - 0.033, -2.86, 3.08, 0.012, 0.014);
      for (let i = 0; i < 17; i++) {
        const x = -0.34 + i * 0.174;
        const h = 0.105 + 0.073 * Math.cos(i * 0.83 + j) * 0.47 + 0.036 * (i % 3);
        turned([cream, green, brick, espresso][(j * 7 + i) % 4], x, y + 0.026 + h / 2, -2.966, 0.054, 0.049, h);
        turned(bronze, x, y + 0.032 + h, -2.966, 0.056, 0.056, 0.012);
        if (i % 4 !== 2) turned(i % 2 ? cream : bronze, x, y + 0.026 + h * 0.54, -2.966, 0.053, 0.052, h * 0.29);
      }
    }
    box(slate, 0.61, 1.236, -2.34, 0.78, 0.356, 0.397);
    box(bronze, 0.61, 1.395, -2.123, 0.78, 0.026, 0.036);
    for (let i = 0; i < 3; i++) {
      const x = 0.39 + 0.22 * i;
      turned(espresso, x, 1.43, -2.326, 0.099, 0.075, 0.066);
      turned(cream, x, 1.487, -2.326, 0.097, 0.073, 0.063);
      box(light, x, 1.245, -2.12, 0.04, 0.045, 0.18);
    }
    for (const x of [-1.94, 1.79]) {
      box(green, x, 0.46, -1.34, 1.72, 0.14, 0.56);
      box(walnut, x, 0.22, -1.35, 1.65, 0.44, 0.51);
      for (let i = -6; i <= 6; i++) ball(green, x + 0.13 * i, 0.782, -1.56, 0.09, 0.39, 0.091);
      turned(espresso, x, 0.355, -0.84, 0.046, 0.046, 0.71);
      turned(espresso, x, 0.015, -0.84, 0.224, 0.253, 0.03);
      turned(cream, x, 0.717, -0.84, 0.38, 0.38, 0.04);
      turned(bronze, x, 0.831, -0.84, 0.049, 0.067, 0.19);
      for (let j = -3; j <= 3; j++) ball(leaf, x + 0.047 * j, 0.963, -0.84, 0.036, 0.137, 0.013, -0.31 * j);
    }
    for (const x of [-1.96, -0.47, 0.81, 1.95]) {
      const y = 1.67 + 0.12 * Math.sin(4 * x),
        z = x < 0 ? -1.14 : -1.83;
      turned(espresso, x, (3 + y) / 2, z, 0.006, 0.006, 3 - y);
      turned(bronze, x, y + 0.113, z, 0.04, 0.04, 0.157);
      const depth = 0.168,
        radius = 0.212,
        bulb = new T.Vector3(x, y - depth / 2 - 0.003, z);
      turned(green, x, y, z, 0.064, 0.225, depth);
      turned(lamp, x, bulb.y - 0.004, z, radius, radius, 0.008);
      ball(lamp, x, bulb.y, z, 0.072, 0.074, 0.072);
      turned(bronze, x, y - 0.083, z, 0.225, 0.226, 0.008);
      pendants.push(pendantLight(scene, scale, bulb, radius, depth));
    }
    for (let i = 0; i < 2; i++) {
      const x = i ? 1.45 : -1.1,
        z = i ? -0.66 : -1.8;
      turned(brick, x, 0.236, z, 0.227, 0.172, 0.47);
      turned(brick, x, 0.46, z, 0.234, 0.232, 0.028);
      turned(espresso, x, 0.475, z, 0.217, 0.217, 0.008);
      for (let j = -9; j <= 9; j++) {
        const angle = j * 0.168,
          y = 0.67 + 0.38 * (Math.cos(j * 0.92) * 0.5 + 0.5);
        const u = x + 0.216 * Math.sin(angle),
          v = z + 0.16 * Math.cos(j * 5);
        box(green, u, 0.53, v, 0.006, 0.62, 0.006, -angle * 0.37);
        const blade = new T.SphereGeometry(1, 14, 12);
        const p = blade.attributes.position;
        for (let k = 0; k < p.count; k++) {
          const a = p.getY(k),
            b = p.getX(k);
          p.setXYZ(
            k,
            b * (1 - a * a) * (0.057 + 0.02 * Math.sin(j * 7)) + 0.05 * a * a,
            a * (0.302 + 0.06 * Math.cos(j * 8)),
            0.044 * Math.abs(b) + 0.138 * a * a + 0.005 * p.getZ(k) + 0.007 * Math.sin(12 * a + j) * b,
          );
        }
        blade.computeVertexNormals();
        put(blade.rotateY(j * 0.7), j % 3 === 0 ? leaf : green, u, y, v, -angle);
      }
    }
  }
  // Merge only decoration materials, leaving all project parts editable.
  for (const [m, geos] of batches) {
    const mixed = geos.some((g) => !!g.index !== !!geos[0].index);
    const input = mixed ? geos.map((g) => (g.index ? g.toNonIndexed() : g)) : geos;
    const geo = mergeGeometries(input);
    if (mixed)
      input.forEach((g, i) => {
        if (g !== geos[i]) g.dispose();
      });
    geos.forEach((g) => g.dispose());
    const mesh = new T.Mesh(geo, m);
    mesh.receiveShadow = true;
    daylight.receive(m);
    if (!(m instanceof T.MeshBasicNodeMaterial) && !boards.includes(m as T.MeshStandardNodeMaterial)) {
      daylight.blocker(mesh);
      floorContact.cast(mesh, mask);
    }
    room.add(mesh);
  }
  batches.clear();
  // Keep the Original comparison available at zero effect strength.
  const shadows = new T.Group();
  scene.add(shadows);
  const shade = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const fade = uniform(0);
  shade.colorNode = vec3(0.018, 0.006, 0.003);
  shade.opacityNode = float(1)
    .sub(smoothstep(0.175, 0.5, uv().sub(0.5).length()))
    .mul(fade);
  materials.push(shade);
  function shadow(b: T.Box3, h: number, w: number) {
    const o = new T.Mesh(new T.PlaneGeometry(w, w), shade);
    o.position.copy(b.getCenter(new T.Vector3()));
    o.position.y = h + 0.003;
    o.rotation.x = -Math.PI * 0.5;
    shadows.add(o);
  }
  shadow(plan.subject, plan.table!.box.max.y, width * scale * 1.41);
  shadow(plan.table!.box, 0, scale * 0.85);
  for (const [x, z, w] of plan.storefront
    ? [
        [-1.015, -2.39, 0.85],
        [-1.11, -4.41, 0.85],
        [1.98, 0.19, 0.77],
      ]
    : [
        [1.45, -0.66, 0.73],
        [-1.1, -1.8, 0.73],
        [-1.94, -0.84, 0.88],
        [1.79, -0.84, 0.88],
      ]) {
    const at = new T.Vector3(x * scale, 0, z * scale);
    shadow(new T.Box3(at, at), 0, w * scale);
  }
  const steam = new T.Group();
  scene.add(steam);
  const now = uniform(0),
    strength = uniform(0);
  const origin = (plan.art?.box || plan.hero!.box).getCenter(new T.Vector3());
  origin.y = plan.subject.max.y;
  const rest = new T.Vector3();
  plan.emitter?.sample(rest);
  const plumeHeight = width * scale * 0.81;
  for (let j = 0; plan.emitter && j < 4; j++) {
    const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: T.DoubleSide });
    const p = uv();
    const y = p.y;
    const phase = now
      .mul(1.56)
      .sub(y.mul(6.4))
      .add(j * 2.42);
    const drift = sin(phase)
      .mul(y.mul(0.097).add(0.036))
      .add(sin(phase.mul(1.4).add(y.mul(6))).mul(0.045));
    const d = abs(p.x.sub(0.5).sub(drift).sub(y.mul(0.087)));
    const edge = smoothstep(0, 0.08, y).mul(float(1).sub(smoothstep(0.25, 1, y)));
    const original = float(1)
      .sub(smoothstep(0, mix(float(0.042), float(0.24), y), d))
      .mul(edge)
      .mul(strength)
      .mul(sin(phase.mul(0.85)).mul(0.39).add(0.61));
    m.opacityNode = original;
    m.colorNode = vec3(2.62, 2.4, 2.05);
    materials.push(m);
    const o = new T.Mesh(new T.PlaneGeometry(width * scale * 0.64, plumeHeight), m);
    o.renderOrder = 3;
    o.position
      .copy(origin)
      .add(new T.Vector3((j - 2) * width * scale * 0.068, plumeHeight * 0.49, Math.cos(j * 4) * 0.07));
    steam.add(o);
  }
  const glow = new T.PointLight(0xffb164, 0, scale * 3);
  glow.position.set(0.25 * scale, 1.86 * scale, -1.55 * scale);
  scene.add(glow);
  return {
    sample(t: number, a: number, camera: T.PerspectiveCamera, elapsed = 0) {
      room.visible = a > 0;
      daylight.sample(smooth(0.34, 0.97, a));
      progress.value = a;
      room.position.y = -0.015 * (1 - a);
      roomGain.value = daylightGain.value * smooth(0.04, 0.52, a);
      if (roomGain.value > 0) {
        floorContact.sample();
        tableContact.sample();
      }
      for (const spill of pendants) spill.sample(smooth(0.65, 0.91, a) * daylightGain.value);
      glow.intensity = smooth(0.3, 1, a) * scale * scale * 1.65 * (1 - daylightGain.value);
      fade.value = smooth(10, 11.3, t) * 0.32 * (1 - smooth(0, 0.56, daylightGain.value));
      shadows.visible = a > 0 && fade.value > 0;
      now.value = t + elapsed;
      const rise = smooth(24.8, 29.1, t) * a;
      const blend = smooth(0, 0.42, steamGain.value);
      vapor?.sample(t + elapsed, rise * blend * (0.46 + steamGain.value * 0.69));
      strength.value = 0.138 * rise * (1 - blend);
      steam.visible = strength.value > 0 && !!plan.emitter?.sample(steam.position);
      if (steam.visible) {
        steam.position.sub(rest);
        for (const p of steam.children) {
          p.rotation.y = Math.atan2(
            camera.position.x - steam.position.x - p.position.x,
            camera.position.z - steam.position.z - p.position.z,
          );
        }
      }
    },
    dispose() {
      for (const obj of [room, shadows, steam]) {
        obj.traverse((m) => {
          if (m instanceof T.Mesh) m.geometry.dispose();
        });
        obj.removeFromParent();
      }
      glow.removeFromParent();
      for (const spill of pendants) spill.dispose();
      floorContact.dispose();
      tableContact.dispose();
      vapor?.dispose();
      daylight.dispose();
      materials.forEach((m) => m.dispose());
    },
  };
}
