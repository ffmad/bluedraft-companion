import * as T from "three/webgpu";
import {
  attribute, materialColor, normalWorldGeometry, positionGeometry, positionLocal, select, uniform, varying, vec3, vec4, wgslFn,
} from "three/tsl";
import { Field } from "./field.ts";
import { type Environment } from "./document.ts";
import { noise } from "./noise.ts";
import { evaluateShelterCPU, surfaceWeatherEnabled, vegetationWindWorld, WIND_DIR } from "./surfaceWeather.ts";

function prng(seed: number) {
  let n = seed | 0;
  return () => ((n = (Math.imul(n, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
}
function geometry(pos: number[], rgb: number[]) {
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new T.Float32BufferAttribute(rgb, 3));
  geo.computeVertexNormals();
  return geo;
}
function boulder(seed: number) {
  const r = prng(seed),
    base = new T.IcosahedronGeometry(1, 2);
  const a = base.getAttribute("position");
  const pos: number[] = [],
    rgb: number[] = [];
  const phase = r() * 3,
    flat = 0.43 + r() * 0.34;
  for (let i = 0; i < a.count; i++) {
    const x = a.getX(i),
      y = a.getY(i),
      z = a.getZ(i);
    const swell =
      0.89 +
      0.16 * Math.sin(x * 3.3 + z * 5 - phase + y * 3) +
      0.086 * Math.sin(y * 5.3 + z * 2.3 + phase) +
      0.051 * Math.cos(x * 8 - y * 7 + phase * 0.3);
    const groove = 0.069 * Math.sin(z * 5.1 + phase + x * 1.5);
    const h = (Math.max(-0.96, Math.min(0.85 + 0.27 * x, y * swell)) - 0.25 + groove) * flat;
    pos.push(x * swell + h * 0.26, h, z * swell * 0.84);
    const mix = 0.49 + 0.24 * y + 0.16 * z + 0.096 * Math.sin(x * 11 + 3 * z + phase);
    rgb.push(0.187 * mix, 0.181 * mix, 0.18 * mix);
  }
  base.dispose();
  const result = geometry(pos, rgb);
  // Keep hard breaks at the shoulders and soften the small facets. The
  // icosphere is non-indexed so collect face normals at coincident corners.
  const normal = result.getAttribute("normal"),
    sums = new Map<string, T.Vector3>();
  const key = (i: number) =>
    pos
      .slice(i * 3, i * 3 + 3)
      .map((p) => Math.round(p * 1e4))
      .join("|");
  for (let i = 0; i < normal.count; i++) {
    const id = key(i),
      sum = sums.get(id) ?? new T.Vector3();
    sums.set(id, sum.add(new T.Vector3().fromBufferAttribute(normal, i)));
  }
  for (let i = 0; i < normal.count; i++) {
    const smooth = sums.get(key(i))!.normalize();
    const q = new T.Vector3().fromBufferAttribute(normal, i);
    q.lerp(smooth, q.dot(smooth) > 0.6 ? 0.67 : 0.14).normalize();
    normal.setXYZ(i, q.x, q.y, q.z);
  }
  return result;
}
export function plantGeometry(seed: number, grass: boolean) {
  const r = prng(seed),
    pos: number[] = [],
    rgb: number[] = [];
  function add(a: T.Vector3, b: T.Vector3, c: T.Vector3, color: T.Color, lum: number) {
    pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (const k of [0.66, 0.9, 1.11]) rgb.push(color.r * k * lum, color.g * k * lum, color.b * k * lum);
  }
  const P = (a: number, h: number, d: number) => new T.Vector3(Math.cos(a) * d, h, Math.sin(a) * d);
  if (grass) {
    for (let j = 0; j < 13; j++) {
      const a = r() * Math.PI * 2,
        h = 0.09 + r() * 0.27,
        d = 0.06 + r() * 0.085;
      const root = P(a, -0.045, d * 0.52),
        tip = P(a, h, d);
      const breadth = P(a + 1.57, 0, 0.012);
      add(root.clone().add(breadth), root.clone().sub(breadth), tip, new T.Color(0x978751), 0.68 + r() * 0.9);
    }
  } else {
    const bark = new T.Color(0x615043),
      leaf = new T.Color(0x345449).lerp(new T.Color(0x4b6046), r());
    const width = 0.72 + r() * 0.41,
      tiers = 12;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      add(P(a, -0.16, 0.017), P(a + Math.PI / 3, -0.16, 0.017), P(a, 1, 0.001), bark, 1);
    }
    for (let l = 0; l < tiers; l++) {
      const v = l / tiers,
        h = 0.183 + 0.795 * v + (r() - 0.5) * 0.031;
      const count = 9 - (l >> 2);
      for (let j = 0; j < count; j++) {
        const a = (j * 2 * Math.PI) / count + l * 2.401 + r() * 0.21;
        const d = width * (0.171 - 0.138 * v) * (0.74 + r() * 0.44);
        // Browning, droop and small gaps vary per tier, with the same
        // generated forks in the exported and interactive mesh.
        const droop = (1.12 - v * 0.65) * (0.026 + r() * 0.049);
        const stem = P(a, h + 0.037, 0);
        const mid = P(a, h, d * 0.54),
          tip = P(a, h - droop, d);
        const hue = 0.61 + v * 0.66 + r() * 0.55;
        for (const sign of [-1, 1]) {
          const fringe = P(a + sign * (0.28 + r() * 0.26), h - droop - 0.013, d * (0.48 + 0.28 * r()));
          add(stem, fringe, mid, leaf, hue * 0.78);
          add(mid, fringe, tip, leaf, hue);
          if (r() > 0.27) {
            const fork = P(a + sign * (0.18 + 0.18 * r()), h - droop - r() * 0.034, d * (0.81 + 0.34 * r()));
            add(fringe, mid, fork, leaf, hue * 0.81);
          }
        }
      }
    }
  }
  return geometry(pos, rgb);
}

// Shared bucketed instance index helper used by both live scattering and shot foliage wind.
export function scatterBuckets(env: Environment, field: Field) {
  const f = field.instances,
    ids = Array.from({ length: 10 }, (): number[] => []);
  for (let i = 0; i < f.length; i += 8) {
    const kind = f[i];
    if (env.stage.climate.water !== undefined && f[i + 2] < env.stage.climate.water + (kind === 1 ? 0.02 : -0.1))
      continue;
    ids[
      (kind === 0 ? 0 : kind === 1 ? 5 : 8) +
        Math.min(kind === 0 ? 4 : kind === 1 ? 2 : 1, Math.floor(f[i + 7] * (kind === 0 ? 5 : kind === 1 ? 3 : 2)))
    ].push(i);
  }
  return ids;
}

const frostCover = wgslFn(/* wgsl */ `
fn frostCover(p: vec3f, nWorld: vec3f, powder: f32, lightness: f32, tint: vec3f,
              windDir: vec2f, windSpeed: f32, sheltered: f32, enhanced: f32) -> vec3f {
  let trace = ridgeNoise(p.xz * 7. + vec2f(.79 * p.y));
  // Windward faces collect slightly less loose snow than leeward/upper crowns.
  let leeBias = select(0.0, dot(nWorld.xz, windDir) * windSpeed * .24, enhanced >= .5);
  let shieldMask = select(1.0, 1. - sheltered, enhanced >= .5);
  let frost = smoothstep(.72, 1.218, nWorld.y + .72 * powder - .5 + .26 * p.y + .27 * trace + leeBias);
  let grit = .77 + .43 * ridgeNoise(p.xz * 11. + vec2f(p.y * 8.));
  return mix(tint, vec3f(.59, .674, .775), powder * frost * lightness * shieldMask) * grit;
}
`, [noise]);

export function scattering(env: Environment, field: Field) {
  const group = new T.Group();
  group.name = "Natural cover";
  const u = uniform(env.stage.climate.snow),
    time = uniform(0),
    wind = uniform(env.stage.climate.wind),
    enhanced = uniform(surfaceWeatherEnabled(env.stage.climate) ? 1 : 0);
  const f = field.instances,
    ids = scatterBuckets(env, field);
  const windState = vec4(WIND_DIR[0], WIND_DIR[1], wind, time);
  for (let k = 0; k < ids.length; k++) {
    if (!ids[k].length) continue;
    const seed = (k + 31) * 36141;
    const kind = k < 5 ? 0 : k < 8 ? 1 : 2;
    const geo = kind === 0 ? boulder(seed) : plantGeometry(seed, kind === 2);
    const mat = new T.MeshStandardNodeMaterial({
      name: ["Scree", "Fir", "Tuft"][kind],
      vertexColors: false,
      roughness: 0.89,
      side: kind === 0 ? T.FrontSide : T.DoubleSide,
    });
    const shelterData = new Float32Array(ids[k].length);
    const rootXZ = new Float32Array(ids[k].length * 2);
    const windMeta = new Float32Array(ids[k].length * 4);
    const kindWeight = kind === 1 ? 1.0 : 4.2;
    ids[k].forEach((i, j) => {
      const sh = evaluateShelterCPU(
        env.stage.corridors,
        [f[i + 1], f[i + 2], f[i + 3]],
        env.stage.climate.wind,
        env.stage.climate.snow,
        env.stage.climate.wet,
      );
      shelterData[j] = sh.inside;
      rootXZ.set([f[i + 1], f[i + 3]], j * 2);
      windMeta.set([f[i + 4], f[i + 5], sh.windShield, kindWeight], j * 4);
    });
    geo.setAttribute("coverShelter", new T.InstancedBufferAttribute(shelterData, 1));
    // Instancing happens before positionNode. Apply world-coherent wind
    // directly in metres when enhanced, or fall back to original gust sway when off.
    if (kind !== 0) {
      const phase = new Float32Array(ids[k].length * 2);
      ids[k].forEach((i, j) => phase.set([f[i + 1] * 0.86, f[i + 4] * kind * 0.014], j * 2));
      geo.setAttribute("gustPhase", new T.InstancedBufferAttribute(phase, 2));
      geo.setAttribute("plantRoot", new T.InstancedBufferAttribute(rootXZ, 2));
      geo.setAttribute("plantWind", new T.InstancedBufferAttribute(windMeta, 4));
      const gust = attribute("gustPhase", "vec2");
      const origOffset = vec3(time.mul(1.9).add(gust.x).sin().mul(gust.y).mul(positionGeometry.y.max(0)).mul(wind), 0, 0);
      const enhancedOffset = vegetationWindWorld(
        positionGeometry,
        attribute("plantRoot", "vec2"),
        attribute("plantWind", "vec4"),
        windState,
        1.0,
      ) as T.Node<"vec3">;
      mat.positionNode = positionLocal.add(select(enhanced.greaterThanEqual(0.5), enhancedOffset, origOffset));
    }
    mat.colorNode = frostCover({
      p: varying(positionGeometry),
      nWorld: normalWorldGeometry,
      powder: u,
      lightness: [1, 0.72, 0.42][kind],
      tint: varying(attribute("color", "vec3")).mul(materialColor.rgb),
      windDir: windState.xy,
      windSpeed: wind,
      sheltered: varying(attribute("coverShelter", "float")),
      enhanced,
    }) as T.Node<"vec3">;
    const mesh = new T.InstancedMesh(geo, mat, ids[k].length),
      obj = new T.Object3D();
    mesh.name = mat.name + " " + (k + 1);
    mesh.castShadow = kind !== 2;
    mesh.receiveShadow = true;
    ids[k].forEach((i, j) => {
      const s = f[i + 4],
        slope = field.surface(f[i + 1], f[i + 3]);
      obj.position.set(f[i + 1], f[i + 2], f[i + 3]);
      obj.scale.setScalar(s);
      if (!kind) {
        obj.quaternion.setFromUnitVectors(
          new T.Vector3(0, 1, 0),
          new T.Vector3(-slope.dx, 1, -slope.dz).normalize(),
        );
        obj.rotateY(f[i + 5]);
        obj.rotateX((f[i + 6] - 0.5) * 0.38);
      } else obj.rotation.set(0, f[i + 5], (f[i + 6] - 0.5) * 0.12);
      obj.updateMatrix();
      mesh.setMatrixAt(j, obj.matrix);
      mesh.setColorAt(j, new T.Color().setScalar(0.64 + 0.59 * f[i + 6]));
    });
    group.add(mesh);
  }
  return { group, snow: u, wind, time, enhanced };
}
