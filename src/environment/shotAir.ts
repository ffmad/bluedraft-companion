// Local film finishing in the same WebGPU passes as the viewport. Input is
// Jolteon's display-referred colour and a first-hit ray distance, in cm.
// Mixing is in linearised display RGB. Reflections remain in the beauty pass.
import * as T from "three/webgpu";
import { ivec2, positionGeometry, screenCoordinate, screenUV, select, textureLoad, uniform, vec2, vec4 } from "three/tsl";
import { createWebGPU, initWebGPU } from "../utils/gpu.ts";
import {
  applySurfaceWeather,
  applyVegetationWind,
  metricDistance,
  recoverDetail,
  surfacePass,
  type SurfacePass,
} from "./shotSurface.ts";
import { selectShotLamps } from "./surfaceWeather.ts";
import { Air, setRooms } from "./air.ts";
import { Atmosphere } from "./atmosphere.ts";
import { Lamps } from "./lights.ts";
import type { Environment, V3 } from "./document.ts";
import type { Light } from "./handoff.ts";

interface WeatherContext {
  getConfiguration(): {
    device: {
      adapterInfo: { vendor: string; architecture: string; device: string; description: string };
      addEventListener(type: "uncapturederror", handler: (event: { error: GPUError }) => void): void;
      pushErrorScope(filter: "validation"): void;
      popErrorScope(): Promise<GPUError | null>;
    };
  } | null;
}

interface Pose {
  translation: V3;
  rotation: [number, number, number, number];
  scale: number;
}
interface Pass {
  actors: Record<string, Pose>;
  eye: V3;
  target: V3;
  fov: number;
  clock_s: number;
  light_weights?: Record<string, number>;
}
function matrix(p: Pose) {
  return new T.Matrix4().compose(
    new T.Vector3(...p.translation),
    new T.Quaternion(...p.rotation),
    new T.Vector3().setScalar(p.scale),
  );
}
export async function create(
  env: Environment,
  poses: (Pose & { id: string })[],
  lights: (Light & { id: string })[],
  width: number,
  height: number,
  spec?: SurfacePass,
) {
  const renderer = createWebGPU({ antialias: false, alpha: false, powerPreference: "high-performance" });
  await initWebGPU(renderer);
  renderer.setSize(width, height, false);
  const device = (renderer.getContext() as WeatherContext).getConfiguration()?.device;
  if (!device) throw Error("The weather pass has no configured WebGPU device.");
  const failures: string[] = [];
  device.addEventListener("uncapturederror", (event) => failures.push(event.error.message));
  renderer.onDeviceLost = (info) => { failures.push(info.message || "Weather device lost"); };
  const info = device.adapterInfo;
  const camera = new T.PerspectiveCamera(45, width / height, 0.05, 2048);
  camera.coordinateSystem = T.WebGPUCoordinateSystem;
  const stage = new T.Scene(),
    air = new Air(),
    lightsInAir = new Lamps(),
    sky = new Atmosphere(new T.Scene(), false);
  sky.sync(env.stage.climate, env.terrain.span, renderer);
  setRooms(sky.rooms, env.stage.corridors);
  stage.add(sky.weather);
  const sources = lights.filter((l) => l.mount && l.aim).slice(0, lightsInAir.moving.length);
  const bind = new Map(poses.map((p) => [p.id, matrix(p).invert()]));
  const distance = new T.DataTexture(
    new Uint32Array(width * height),
    width,
    height,
    T.RedIntegerFormat,
    T.UnsignedIntType,
  );
  // r187 supports R32Uint. Widen the wire U16 values without quantizing.
  distance.minFilter = distance.magFilter = T.NearestFilter;
  const rgb = new T.Texture();
  rgb.flipY = false;
  rgb.colorSpace = T.SRGBColorSpace;
  rgb.generateMipmaps = false;
  rgb.minFilter = rgb.magFilter = T.NearestFilter;
  const detail = spec ? await surfacePass(env, spec, distance, width, height) : undefined;
  const mat = new T.NodeMaterial();
  mat.toneMapped = false;
  mat.vertexNode = vec4(positionGeometry.xy, 0, 1);
  const axis = uniform(new T.Vector3());
  const uv = vec2(screenUV.x, screenUV.y.oneMinus());
  const plate = detail && detail.hasPlants
    ? applyVegetationWind(rgb, distance, detail.vegTexture, detail.hasPlants)
    : textureLoad(rgb, ivec2(screenCoordinate)).rgb;
  const recovered = detail && spec && spec.amount > 0
    ? recoverDetail(plate, detail.target.texture, spec.amount)
    : plate;
  const src = detail && detail.enhanced
    ? applySurfaceWeather(recovered, detail.target.texture, detail.weatherTexture)
    : recovered;
  const d = metricDistance(distance);
  const direction = air.medium.airRay.mul(vec4(uv.mul(2).sub(1), 1, 1)).xyz.normalize();
  const forward = d.mul(direction.dot(axis)).max(camera.near);
  const z = select(d.equal(0), 1, forward.reciprocal().mul(camera.near).oneMinus()
    .mul(camera.far / (camera.far - camera.near)).clamp());
  // Write actual first-hit depth so foreground geometry shields precipitation.
  mat.depthNode = z;
  mat.fragmentNode = vec4(air.through(src, uv, z, false, sky.windTexture), 1);
  const plane = new T.Mesh(new T.PlaneGeometry(2, 2), mat);
  plane.frustumCulled = false;
  stage.add(plane);
  const tmpPos = new T.Vector3();
  const tmpAim = new T.Vector3();
  const identity = new T.Matrix4();
  return {
    backend: ["WebGPU", info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" "),
    async draw(f: Pass, png: Blob, u16: ArrayBuffer) {
      // Each asynchronously decoding plate owns its image. Drawing and
      // capturing the canvas below happen in a single synchronous turn.
      const photo = new Image();
      const url = URL.createObjectURL(png);
      try {
        photo.src = url;
        await photo.decode();
      } finally {
        URL.revokeObjectURL(url);
      }
      if (photo.width !== width || photo.height !== height) throw Error("Colour dimensions changed");
      rgb.image = photo;
      rgb.needsUpdate = true;
      if (u16.byteLength !== width * height * 2) throw Error("Depth dimensions changed");
      (distance.image.data as Uint32Array).set(new Uint16Array(u16));
      distance.needsUpdate = true;
      camera.position.fromArray(f.eye);
      camera.lookAt(...f.target);
      camera.fov = f.fov;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      camera.getWorldDirection(axis.value);

      const mountOffsets = new Map<string, T.Matrix4>();
      for (const [id, pose] of Object.entries(f.actors ?? {})) {
        const base = bind.get(id);
        if (base) mountOffsets.set(id, matrix(pose).multiply(base));
      }
      sources.forEach((l, i) => {
        const a = lightsInAir.moving[i],
          offset = mountOffsets.get(l.mount!) ?? identity;
        a.position.fromArray(l.at).applyMatrix4(offset);
        a.target.position.fromArray(l.aim!).applyMatrix4(offset);
        a.intensity = l.power * (f.light_weights?.[l.id] ?? 1);
      });
      const focus: V3 = [
        (f.eye[0] + f.target[0]) * 0.5,
        (f.eye[1] + f.target[1]) * 0.5,
        (f.eye[2] + f.target[2]) * 0.5,
      ];
      const activeWetLamps = detail && detail.enhanced
        ? selectShotLamps(lights, env.stage.corridors, focus, f.light_weights, (l) => {
            const offset = l.mount ? (mountOffsets.get(l.mount) ?? identity) : identity;
            tmpPos.fromArray(l.at).applyMatrix4(offset);
            if (l.aim) {
              tmpAim.fromArray(l.aim).applyMatrix4(offset);
              return { pos: [tmpPos.x, tmpPos.y, tmpPos.z], aim: [tmpAim.x, tmpAim.y, tmpAim.z] };
            }
            return { pos: [tmpPos.x, tmpPos.y, tmpPos.z] };
          })
        : [];

      sky.update(f.clock_s, camera.position, 60, false, false);
      air.sync(env, sky, lightsInAir, f.clock_s, true);
      air.camera(camera, 20);
      device.pushErrorScope("validation");
      let checked: Promise<GPUError | null>;
      try {
        detail?.draw(renderer, camera, f.clock_s, air.medium.airAxis.value, f.actors, activeWetLamps);
        renderer.render(stage, camera);
      } finally {
        checked = device.popErrorScope();
      }
      // Snapshot before yielding. The canvas may be presented or reused by
      // another frame while the PNG encoder and validation run in parallel.
      const snapshot = new Promise<Blob>((resolve, reject) => {
        renderer.domElement.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(Error("Weather encoding failed"));
        }, "image/png");
      });
      const [blob, validation] = await Promise.all([snapshot, checked]);
      if (validation) failures.push(validation.message);
      if (failures.length) throw Error("Weather rendering failed " + failures.join(" "));
      return blob;
    },
  };
}
