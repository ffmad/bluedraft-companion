import * as T from "three";
import type { Models, Model } from "./objects.ts";
import { type Environment, type V3, clamp, rad } from "./document.ts";
import { release } from "./kit.ts";

function softPoint() {
  const size = 128,
    a = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const r = (Math.hypot(i + 0.5 - size * 0.5, j + 0.5 - size * 0.5) / size) * 2;
      const e = (0.78 * Math.exp(-r * 8.6) + 0.22 * Math.exp(-r * r * 6.3)) * clamp((1 - r) * 4);
      a.set([255, 255, 255, e * 255], (j * size + i) * 4);
    }
  const t = new T.DataTexture(a, size, size, T.RGBAFormat);
  t.needsUpdate = true;
  t.magFilter = t.minFilter = T.LinearFilter;
  return t;
}

export class Lamps {
  group = new T.Group();
  aura = new T.Group();
  glares: { object: T.Sprite; ref: V3 }[] = [];
  glow = softPoint();
  moving: T.SpotLight[] = [];
  bulbs: T.PointLight[] = [];
  sources: {
    slot: number;
    at: T.Vector3;
    power: number;
    colour: number;
    distance: number;
    custom?: boolean;
    mount?: string;
  }[] = [];
  custom: { base: V3; anchor?: T.Group; point: T.Vector3; glow?: T.Sprite }[] = [];
  pool: T.PointLight[] = [];
  env!: Environment;
  enabled = true;
  constructor() {
    this.group.name = "Practical lighting";
    for (let i = 0; i < 2; i++) {
      const lamp = new T.SpotLight(0xffebcc, 0, 45, 0.326, 0.6, 1.8);
      this.moving.push(lamp);
      this.group.add(lamp, lamp.target);
    }
    for (let i = 0; i < 5; i++) {
      const light = new T.PointLight(0xe1f5ff, 0, 9, 1.82);
      this.bulbs.push(light);
      this.group.add(light);
    }
    for (let i = 0; i < 5; i++) {
      const bulb = new T.PointLight(0xffffff, 0, 4, 2);
      this.pool.push(bulb);
      this.group.add(bulb);
    }
    this.group.add(this.aura);
  }
  halo(xyz: V3, size: number, colour: number, opacity: number) {
    const m = new T.SpriteMaterial({
      map: this.glow,
      color: colour,
      transparent: true,
      blending: T.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      opacity,
      fog: true,
      toneMapped: false,
    });
    const s = new T.Sprite(m);
    s.renderOrder = 18;
    s.scale.set(size, size, 1);
    s.position.set(...xyz);
    this.aura.add(s);
    return s;
  }
  update(env: Environment, lamps: V3[], models: Models, vehicle?: Model) {
    this.env = env;
    this.aura.children.forEach((s: any) => s.material.dispose());
    this.aura.clear();
    this.glares = [];
    this.sources = [];
    this.custom = [];
    // Reserve the travelling lights first. Muting a source or removing the
    // actor layer must not renumber the other passes exported for this rig.
    let slot = this.moving.length;
    for (const l of env.stage.lights ?? []) {
      slot++;
      const anchor = l.mount ? models.active.get(l.mount)?.group : undefined;
      if (l.off || (l.mount && !anchor)) continue;
      const point = new T.Vector3(...l.at);
      const colour = Number.parseInt(l.color.slice(1), 16);
      const glow = l.glow ? this.halo(l.at, l.glow, colour, 0.93) : undefined;
      if (glow) {
        const m = glow.material;
        m.color.multiplyScalar(1.95);
      }
      this.custom.push({ base: l.at, anchor, point, glow });
      this.sources.push({
        slot,
        at: point,
        power: l.power,
        colour,
        distance: l.reach,
        custom: true,
        mount: l.mount,
      });
    }
    for (const p of lamps) {
      this.halo(p, 2.38, 0xbcdcff, 0.78);
      this.sources.push({ slot: ++slot, at: new T.Vector3(...p), power: 34, colour: 0xc5deff, distance: 9.5 });
    }
    for (const c of env.stage.corridors) {
      const n = Math.ceil(c.depth / c.spacing),
        h = c.height,
        b = c.depth / n;
      const pt = (u: number, v: number, w: number) =>
        new T.Vector3(u, v, w).applyAxisAngle(new T.Vector3(0, 1, 0), c.yaw * rad).add(new T.Vector3(...c.at));
      for (let j = 0; j < n; j++) {
        const z = -(j + 0.5) * b;
        for (const x of [-0.258, 0.258])
          this.halo(pt(x * c.width, h - 0.343, z).toArray() as V3, 2.86, 0xc5e9ff, 0.65);
        this.sources.push({ slot: ++slot, at: pt(0, h - 0.95, z), power: 72, colour: 0xc1e1ff, distance: 10 });
      }
      this.sources.push({ slot: ++slot, at: pt(0, h - 1.12, 3.8), power: 78, colour: 0xb3d5ff, distance: 14 });
    }
    for (const ref of vehicle?.cfg.ride?.lamps ?? [])
      this.glares.push({ object: this.halo(ref, 2.94, 0xffe2a4, 0.83), ref });
  }
  tick(camera: T.Camera, vehicle: Model | undefined) {
    const point = camera.position;
    const c = this.env?.stage.climate;
    if (!c) return;
    const n = Math.min(1, 0.47 + Math.abs(c.hour - 12) / 9 + 0.45 * c.clouds);
    // Always prioritize the nearest portal light as it illuminates a large
    // facade across the entire approach. Other practicals fade at distance.
    for (const l of this.custom) {
      if (l.anchor) {
        l.anchor.updateWorldMatrix(true, false);
        l.point.set(...l.base).applyMatrix4(l.anchor.matrixWorld);
        l.glow?.position.copy(l.point);
      }
    }
    const sources = this.sources
      .filter((l) => !l.custom)
      .sort((a, b) => a.at.distanceTo(point) - b.at.distanceTo(point) - (a.power - b.power) * 0.235);
    const custom = this.sources
      .filter((l) => l.custom)
      .sort((a, b) => a.at.distanceTo(point) - b.at.distanceTo(point));
    this.pool.forEach((lamp, i) => {
      const s = custom[i];
      if (!s) {
        lamp.intensity = 0;
        return;
      }
      lamp.color.setHex(s.colour);
      lamp.position.copy(s.at);
      lamp.distance = s.distance;
      lamp.intensity = s.power;
    });
    this.bulbs.forEach((lamp, i) => {
      const source = sources[i];
      if (!source) {
        lamp.intensity = 0;
        return;
      }
      lamp.color.setHex(source.colour);
      lamp.position.copy(source.at);
      lamp.distance = source.distance;
      lamp.intensity =
        source.power * n * clamp((source.distance * 4.5 - source.at.distanceTo(point)) / (source.distance * 1.85));
    });
    if (vehicle) vehicle.group.updateMatrixWorld();
    this.moving.forEach((light, i) => {
      const g = this.glares[i];
      if (!g || !vehicle) {
        light.intensity = 0;
        return;
      }
      light.position.set(...g.ref).applyMatrix4(vehicle.group.matrixWorld);
      g.object.position.copy(light.position);
      light.target.position
        .set(g.ref[0] * 1.24, g.ref[1] - 1.72, g.ref[2] + 11)
        .applyMatrix4(vehicle.group.matrixWorld);
      const cos = light.target.position
        .clone()
        .sub(light.position)
        .normalize()
        .dot(point.clone().sub(light.position).normalize());
      g.object.material.opacity = this.enabled ? clamp(cos) * 0.85 : 0;
      light.intensity = this.enabled ? 243 * n : 0;
    });
  }
  dispose() {
    this.aura.children.forEach((s: any) => s.material.dispose());
    this.glow.dispose();
    this.group.removeFromParent();
  }
}
