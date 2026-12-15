import * as T from "three/webgpu";
import { Fn, depth, dot, exp, fwidth, max, min, mix, output, positionWorld, smoothstep, texture, uniform, vec2, vec3, vec4 } from "three/tsl";
import { reflectionCards } from "../creation/studio";
import type { Style, Look } from "./timeline";
import { toDirection } from "../../packages/viewer/relight.ts";
import { dimensions } from "./actors";

type Palette = {
  sky: string;
  edge: string;
  floor: string;
  key: number;
  rim: number;
  fill: number;
  env: number;
  shadow: number;
  exposure: number;
};
export const studios: Record<Look, Palette> = {
  day: {
    sky: "#f4f6f8",
    edge: "#b1bbc7",
    floor: "#edf1fa",
    key: 0xffefd9,
    rim: 0xb3d9ff,
    fill: 0xf5faff,
    env: 0.87,
    shadow: 0.19,
    exposure: 1.04,
  },
  night: {
    sky: "#293244",
    edge: "#070910",
    floor: "#4b6786",
    key: 0xffefdb,
    rim: 0x7bbcff,
    fill: 0xadd5ff,
    env: 0.76,
    shadow: 0.38,
    exposure: 1,
  },
  warm: {
    sky: "#ffebd2",
    edge: "#af8466",
    floor: "#ffead4",
    key: 0xffdfaf,
    rim: 0xffda9f,
    fill: 0xe8ecff,
    env: 0.85,
    shadow: 0.21,
    exposure: 1.08,
  },
  cool: {
    sky: "#5479ad",
    edge: "#092449",
    floor: "#588dec",
    key: 0xe7f8ff,
    rim: 0x82ffff,
    fill: 0xbbdfff,
    env: 0.78,
    shadow: 0.36,
    exposure: 1,
  },
  ink: {
    sky: "#441e39",
    edge: "#100819",
    floor: "#ff485b",
    key: 0xffebe9,
    rim: 0xff6748,
    fill: 0x8abaff,
    env: 0.71,
    shadow: 0.42,
    exposure: 0.99,
  },
  draft: {
    sky: "#dfebfc",
    edge: "#b1c9e0",
    floor: "#f2f4ff",
    key: 0xf8faff,
    rim: 0x88aaff,
    fill: 0xf7fcff,
    env: 0.94,
    shadow: 0.17,
    exposure: 1.12,
  },
};

function gridLines(q: T.Node<"vec2">) {
  const px = fwidth(q).max(0.000001);
  const d = q.add(0.5).fract().sub(0.5).abs().div(px);
  const coverage = smoothstep(0, 0.91, min(d.x, d.y)).oneMinus();
  return coverage.mul(smoothstep(0.15, 0.51, max(px.x, px.y)).oneMinus());
}

function groundLayer(map: T.Texture) {
  const uniforms = {
    uOrigin: uniform(new T.Vector3()),
    uExtent: uniform(1),
    uGrid: uniform(0),
    uTone: uniform(new T.Color()),
    uDivision: uniform(1),
    uLight: uniform(1),
  };
  const material = new T.ShadowNodeMaterial({ color: 0x000209, opacity: 0.21, depthWrite: false });
  material.toneMapped = false;
  // ShadowNodeMaterial supplies the key light's mask and opacity in
  // output.a. Composite contact, grid and key once on a transparent floor.
  material.outputNode = Fn(() => {
    const { uOrigin, uExtent, uDivision, uGrid, uTone, uLight } = uniforms;
    const q = positionWorld.xz.sub(uOrigin.xz).div(uExtent);
    // The underside camera looks up with +Z at the top of the texture.
    const tc = q.mul(vec2(1, -1)).add(0.5);
    const area = smoothstep(0.375, 0.5, max(q.x.abs(), q.y.abs())).oneMinus();
    const foot = texture(map, tc, 1.15).r.mul(0.71);
    const close = texture(map, tc, 3.25).g.mul(0.48);
    const soft = texture(map, tc, 5.12).b.mul(0.30);
    const shadow = foot.oneMinus().mul(close.oneMinus()).mul(soft.oneMinus()).oneMinus().mul(area);
    const coords = positionWorld.xz.div(uDivision);
    const r2 = dot(q, q);
    const lines = gridLines(coords.mul(0.2)).mul(0.19).add(gridLines(coords).mul(0.105));
    const grid = lines.mul(uGrid).mul(exp(r2.mul(-2)));
    const base = exp(r2.mul(-4.6)).mul(0.17).add(grid);
    const stage = mix(uTone, vec3(0.105, 0.29, 0.6), uLight.mul(grid.mul(5).min(1)));
    const a = output.a.oneMinus().mul(shadow.oneMinus()).oneMinus();
    const floor = base.mul(a.oneMinus());
    const alpha = floor.add(a);
    return vec4(stage.mul(floor).add(output.rgb.mul(a)).div(alpha.max(0.000001)), alpha);
  })();
  const plane = new T.Mesh(new T.PlaneGeometry(1, 1), material);
  plane.rotation.x = -Math.PI / 2;
  plane.receiveShadow = true;
  plane.renderOrder = -1;
  return { plane, uniforms };
}

/** The same rig is used while editing, while scrubbing, for shot thumbnails
 * and offline video frames. The small underside pass captures the moving
 * model's real footprint, even when it is resting on several small feet. */
export function makeStudio(scene: T.Scene, renderer: T.WebGPURenderer) {
  const env = reflectionCards(renderer);
  scene.environment = env.texture;
  const bg = document.createElement("canvas");
  bg.width = bg.height = 512;
  const backdrop = new T.CanvasTexture(bg);
  backdrop.colorSpace = T.SRGBColorSpace;
  scene.background = backdrop;
  const key = new T.DirectionalLight(),
    rim = new T.DirectionalLight();
  const fill = new T.HemisphereLight(0xf2f5ff, 0xe2d4cc);
  scene.add(key, fill, rim, key.target, rim.target);
  key.castShadow = true;
  key.shadow.autoUpdate = false;
  key.shadow.mapSize.set(1536, 1536);
  key.shadow.bias = -0.00016;
  key.shadow.radius = 3.5;
  key.shadow.blurSamples = 9;
  const eye = new T.OrthographicCamera();
  eye.up.set(0, 0, 1);
  eye.layers.set(2);
  const footprint = new T.RenderTarget(512, 512, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
  });
  const ground = groundLayer(footprint.texture);
  scene.add(ground.plane);
  const altitude = new T.MeshBasicNodeMaterial({ side: T.DoubleSide, toneMapped: false });
  altitude.fragmentNode = vec4(exp(vec3(-192, -59, -10).mul(depth)), 1);
  const cam = key.shadow.camera;
  let look: Look | undefined,
    poseChanged = true,
    lastLight = "",
    lastModel = "";
  const center = new T.Vector3();
  const axis = new T.Vector3(0, 1, 0);
  let radius = 0;
  function update(style: Style, bounds: T.Box3, modelStamp: string, above: boolean) {
    const p = studios[style.look];
    if (style.look !== look) {
      const c = bg.getContext("2d")!;
      const g = c.createRadialGradient(284, 222, 40, 284, 222, 400);
      g.addColorStop(0, p.sky);
      g.addColorStop(1, p.edge);
      c.fillStyle = g;
      c.fillRect(0, 0, bg.width, bg.height);
      backdrop.needsUpdate = true;
      ground.uniforms.uTone.value.set(p.floor);
      ground.uniforms.uLight.value =
        style.look === "day" || style.look === "warm" || style.look === "draft" ? 1 : 0;
      look = style.look;
    }
    if (lastModel !== modelStamp || !radius) {
      lastModel = modelStamp;
      poseChanged = true;
      bounds.getCenter(center);
      radius = dimensions(bounds);
    }
    const stamp = [style.angle, style.elevation, style.look].join(":");
    if (poseChanged || lastLight !== stamp) {
      lastLight = stamp;
      const sz = radius * 1.13;
      const direction = new T.Vector3(...toDirection(style)).multiplyScalar(1.58);
      key.position.copy(center).addScaledVector(direction, 2.4 * radius);
      rim.position
        .copy(center)
        .addScaledVector(
          new T.Vector3(0.66, 0.88, -1).applyAxisAngle(axis, (style.angle * Math.PI) / 180),
          3 * radius,
        );
      key.target.position.copy(center);
      rim.target.position.copy(center);
      key.shadow.normalBias = 0.00065 * radius;
      cam.bottom = cam.left = -sz;
      cam.top = cam.right = sz;
      cam.near = radius;
      cam.far = 6 * radius;
      cam.updateProjectionMatrix();
      key.shadow.needsUpdate = true;
    }
    key.color.setHex(p.key);
    key.intensity = 2.06;
    rim.color.setHex(p.rim);
    rim.intensity = 1.92;
    fill.color.setHex(p.fill);
    fill.intensity = 0.84;
    scene.environmentIntensity = p.env;
    scene.environmentRotation.y = (style.angle * Math.PI) / 180;
    renderer.toneMappingExposure = p.exposure * style.power;
    ground.plane.visible = style.ground && above;
    if (!ground.plane.visible) return;
    ground.plane.material.opacity = p.shadow;
    ground.uniforms.uGrid.value = style.grid ? 1 : 0;
    if (!poseChanged) return;
    poseChanged = false;
    const extent = radius * 2.3;
    ground.plane.position.set(center.x, -0.00004 * radius, center.z);
    ground.plane.scale.setScalar(radius * 120);
    ground.uniforms.uOrigin.value.copy(center);
    ground.uniforms.uExtent.value = extent;
    ground.uniforms.uDivision.value = 10 ** Math.round(Math.log10(radius / 17));
    eye.left = eye.bottom = -extent * 0.5;
    eye.top = eye.right = extent * 0.5;
    eye.position.set(center.x, -0.0001 * radius, center.z);
    eye.lookAt(center.x, 1, center.z);
    eye.near = 0.00001 * radius;
    eye.far = radius * 1.3;
    eye.updateProjectionMatrix();
    const old = renderer.getRenderTarget(),
      oldBg = scene.background,
      oldMat = scene.overrideMaterial;
    try {
      scene.background = null;
      scene.overrideMaterial = altitude;
      renderer.setRenderTarget(footprint);
      renderer.render(scene, eye);
    } finally {
      scene.background = oldBg;
      scene.overrideMaterial = oldMat;
      renderer.setRenderTarget(old);
    }
  }
  return {
    update,
    dispose: () => {
      altitude.dispose();
      key.shadow.dispose();
      footprint.dispose();
      env.dispose();
      backdrop.dispose();
      ground.plane.geometry.dispose();
      ground.plane.material.dispose();
    },
  };
}
