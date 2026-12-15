import * as THREE from "three/webgpu";
import {
  abs,
  atan,
  cos,
  dot,
  exp,
  float,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  positionWorld,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { makeLightCards } from "@bluedraft/viewer/studioCards.ts";
import { beat, pulse, smooth } from "./score";
import { type surfaceClock } from "./surface";

export function reflectionCards(renderer: THREE.WebGPURenderer) {
  const { lights, dispose } = makeLightCards();
  const generator = new THREE.PMREMGenerator(renderer);
  const env = generator.fromScene(lights, 0.012, 0.2, 40);
  generator.dispose();
  dispose();
  return env;
}

// A single upward orthographic depth pass on the unmodified rest object.
// Bake three falloff lengths before filtering; a tall leg and an overhang
// should never cast identical contact shadows on the studio floor.
export function contactPass(scene: THREE.Scene, renderer: THREE.WebGPURenderer) {
  const map = new THREE.RenderTarget(512, 512, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    depthBuffer: true,
  });
  const eye = new THREE.OrthographicCamera(-8, 8, 8, -8, 0.05, 12.05);
  eye.position.y = -0.05;
  eye.up.set(0, 0, 1);
  eye.lookAt(0, 0, 0);
  const distanceMat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, toneMapped: false });
  // World-space height above the floor (0..12) matches the ortho camera depth band
  // without depending on backend depth-buffer conventions.
  distanceMat.colorNode = exp(vec3(-13.0, -3.7, -0.68).mul(positionWorld.y.clamp(0.0, 12.0)));
  const previous = renderer.getRenderTarget();
  const previousMaterial = scene.overrideMaterial;
  const previousBackground = scene.background;
  const black = new THREE.Color(0, 0, 0);
  try {
    scene.background = black;
    scene.overrideMaterial = distanceMat;
    renderer.setRenderTarget(map);
    renderer.render(scene, eye);
    return map;
  } catch (err) {
    map.dispose();
    throw err;
  } finally {
    renderer.setRenderTarget(previous);
    scene.overrideMaterial = previousMaterial;
    scene.background = previousBackground;
    distanceMat.dispose();
  }
}

/** Analytic TSL drafting table, with the grid fixed in model space. Its divisions
 * remain stable throughout the move from orthographic plan to perspective. */
function makeGroundMaterial(
  clock: ReturnType<typeof surfaceClock>,
  dimensions: THREE.Vector3,
  origin: number[],
  gridScale: number,
  showcase: THREE.UniformNode<"float">,
  balance: THREE.UniformNode<"float">,
  foot?: THREE.RenderTarget,
) {
  const uSize = uniform(dimensions.clone());
  const uOrigin = uniform(new THREE.Vector3().fromArray(origin));
  const uDivision = uniform(gridScale);

  const gridLine = (q: THREE.Node<"vec2">) => {
    const delta = fwidth(q);
    const s = abs(fract(q.sub(0.5)).sub(0.5)).div(max(delta, vec2(0.00001)));
    return float(1.0)
      .sub(smoothstep(0.27, 1.03, min(s.x, s.y)))
      .mul(float(1.0).sub(smoothstep(0.25, 0.55, max(delta.x, delta.y))));
  };

  const penLine = (d: THREE.Node<"float">) =>
    float(1.0).sub(smoothstep(0.14, 1.05, abs(d).div(max(fwidth(d), float(0.00001)))));

  const sdRect = (x: THREE.Node<"vec2">, s: THREE.Node<"vec2">, r: number) => {
    const d = abs(x).sub(s).add(r);
    return length(max(d, vec2(0.0)))
      .add(min(max(d.x, d.y), 0.0))
      .sub(r);
  };

  const q = positionWorld.xz;
  const rad = length(q.mul(vec2(0.83, 1.0)));
  const near = exp(rad.mul(rad).negate().mul(0.014));
  const fall = exp(rad.mul(rad).negate().mul(0.0014));

  const g = q.div(uDivision);
  const big = gridLine(g.div(5.0));
  const little = gridLine(g);
  const crosses = penLine(length(fract(g.div(5.0).add(0.5)).sub(0.5)).sub(0.009));

  const x = q.sub(uOrigin.xz);
  const angle = atan(x.y, x.x);
  const r = length(x);
  const tickTime = select(clock.bdClock.greaterThan(31.0), clock.bdClock.sub(32.0), clock.bdClock);
  const count = angle.add(tickTime.mul(1.4)).mul(9.55);
  const arcs = penLine(r.sub(1.73))
    .add(penLine(r.sub(1.93)).mul(step(0.28, cos(angle.mul(4.0).sub(tickTime.mul(3.0))))))
    .add(penLine(r.sub(2.05)).mul(step(0.08, cos(angle.mul(5.0).add(tickTime.mul(2.5))))));
  const ruler = penLine(sin(count.mul(3.14159)))
    .mul(smoothstep(1.78, 1.82, r))
    .mul(float(1.0).sub(smoothstep(1.86, 1.9, r)));
  const gate = float(1.0)
    .sub(smoothstep(0.18, 1.75, clock.bdClock))
    .add(smoothstep(31.12, 31.97, clock.bdClock));

  // Technical drafting grids & compass fade early as real context appears (bdContext 0->1).
  const techFade = float(1.0).sub(smoothstep(0.0, 0.55, clock.bdContext));
  const gridDensity = near.mul(little.mul(0.026).add(big.mul(0.081)).add(crosses.mul(0.24))).mul(techFade);
  const compassDensity = gate.mul(arcs.mul(0.57).add(ruler.mul(0.67))).mul(techFade);
  const compassGlow = gate
    .mul(exp(abs(r.sub(1.73)).negate().mul(29.0)))
    .mul(0.7)
    .mul(techFade);

  // Blueprint dark table vs warm ivory architectural paper (bdPaper = 1).
  const blueprintBase = vec3(0.005, 0.02, 0.046).add(vec3(0.013, 0.045, 0.085).mul(near));
  const blueprintInk = vec3(0.13, 0.47, 0.68);
  const blueDraft = blueprintBase
    .add(blueprintInk.mul(gridDensity))
    .add(vec3(0.14, 0.46, 0.67).mul(compassDensity))
    .add(vec3(0.23, 0.7, 0.94).mul(compassGlow));

  // Linear warm ivory drafting paper with deep umber grid/compass lines.
  const ivorySheet = mix(vec3(0.71, 0.65, 0.55), vec3(0.84, 0.78, 0.67), near);
  const umberInk = vec3(0.11, 0.072, 0.045);
  const paperInkMask = gridDensity.mul(2.15).add(compassDensity.mul(0.62)).add(compassGlow.mul(0.35)).clamp(0.0, 0.85);
  const paperDraft = mix(ivorySheet, umberInk, paperInkMask);
  const draftSurface = mix(blueDraft, paperDraft, clock.bdPaper);

  const ext = uSize.xz.mul(0.5);
  const box = sdRect(q, ext, 0.32);
  const shine = exp(abs(box).negate().mul(0.32));

  // Studio stage surface (dark satin vs warm ivory paper stage when bdPaper = 1).
  const darkStageBase = vec3(0.0026, 0.0042, 0.0096).add(vec3(0.029, 0.043, 0.067).mul(near));
  const paperStageBase = mix(vec3(0.69, 0.63, 0.54), vec3(0.82, 0.76, 0.66), near);
  let stage = mix(darkStageBase, paperStageBase, clock.bdPaper);

  const colorDrive = clock.bdPower.mul(float(0.64).add(clock.bdKick.mul(0.36))).mul(float(1.0).sub(clock.bdContext));
  const aurora = mix(
    vec3(0.011, 0.26, 0.56),
    vec3(0.47, 0.041, 0.036),
    smoothstep(-4.0, 4.0, q.x.add(balance.mul(2.85))),
  );
  const studioAccent = float(1.0).sub(clock.bdPaper.mul(0.82));
  stage = stage.add(
    colorDrive
      .mul(aurora)
      .mul(shine.mul(0.38).add(near.mul(0.05)))
      .mul(studioAccent),
  );

  const spotDelta = q.add(vec2(-3.0, 5.0));
  stage = stage.add(
    vec3(0.1, 0.146, 0.19)
      .mul(exp(dot(spotDelta, spotDelta).negate().mul(0.052)))
      .mul(float(0.4).add(float(1.0).sub(clock.bdPower).mul(0.6)))
      .mul(studioAccent)
      .mul(float(1.0).sub(clock.bdContext)),
  );

  if (foot) {
    // The resting silhouette belongs to the product, including the gaps
    // between feet. Directional shadows continue to follow animated parts.
    const footUv = q.mul(vec2(1, -1)).div(16.0).add(0.5);
    const footTex = texture(foot.texture, footUv);
    const f0 = footTex.level(float(1.38)).r;
    const f1 = footTex.level(float(3.54)).g;
    const f2 = footTex.level(float(5.64)).b;
    const aoMult = float(1.0)
      .sub(f0.mul(0.81))
      .mul(float(1.0).sub(f1.mul(0.56)))
      .mul(float(1.0).sub(f2.mul(0.48)));
    stage = stage.mul(mix(float(1), aoMult, smoothstep(3, 14, clock.bdClock)));
  } else {
    stage = stage.mul(float(1.0).sub(exp(max(box, 0.0).negate().mul(6.0)).mul(0.88)));
    stage = stage.mul(float(1.0).sub(exp(max(box, 0.0).negate()).mul(0.53)));
    const rim = clock.bdPower
      .mul(exp(abs(box.sub(0.05)).negate().mul(11.0)))
      .mul(float(1.0).sub(clock.bdContext))
      .mul(studioAccent);
    stage = stage.add(aurora.mul(rim).mul(0.045));
  }

  // On warm paper keep full ivory falloff instead of fading to black at the edge.
  const edgeFall = mix(fall, mix(float(0.92), float(1.0), fall), clock.bdPaper);
  const result = mix(stage, draftSurface, clock.bdDraw).mul(edgeFall);
  const horizonColor = mix(vec3(0.002, 0.004, 0.009), vec3(0.75, 0.69, 0.59), clock.bdPaper);
  const distant = mix(horizonColor, result, float(1.0).sub(smoothstep(17.0, 62.0, rad)));
  const backdrop = mix(vec3(0.014, 0.035, 0.069), vec3(0.04, 0.035, 0.025), clock.bdPaper).mul(showcase);
  const finalColor = distant.add(backdrop.mul(smoothstep(7.0, 23.0, rad)));

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: true,
    toneMapped: false,
  });
  mat.colorNode = finalColor;
  mat.opacityNode = float(1.0).sub(smoothstep(0.0, 0.85, clock.bdContext));
  return mat;
}

export function setStudio(
  scene: THREE.Scene,
  renderer: THREE.WebGPURenderer,
  clock: ReturnType<typeof surfaceClock>,
  dimensions: THREE.Vector3,
  origin: number[],
  gridScale: number,
  compact: boolean,
  foot?: THREE.RenderTarget,
  daylight?: { value: number },
) {
  scene.background = new THREE.Color(0.002, 0.004, 0.009);
  const environment = reflectionCards(renderer);
  const background = scene.background as THREE.Color;
  scene.environment = environment.texture;

  const key = new THREE.DirectionalLight(0xfff6e8, 2.1);
  key.position.set(-4, 11, 2);
  key.castShadow = true;
  key.shadow.mapSize.setScalar(compact ? 1024 : 2048);
  Object.assign(key.shadow.camera, { left: -8, right: 8, bottom: -8, top: 8, near: 0.3, far: 26 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias = 0.003;
  key.shadow.bias = -0.000125;
  key.shadow.radius = 3.8;

  const rim = new THREE.DirectionalLight(0x8cd9ff, 1.35);
  rim.position.set(2, 3, -7);

  // Natural sky fill light that stays off (0) in studio mode and blooms smoothly as bdContext 0->1.
  const skyFill = new THREE.HemisphereLight(0xd9ecff, 0x8c8172, 0);

  const left = new THREE.PointLight(0x09afff, 0, 13);
  const right = new THREE.PointLight(0xff5725, 0, 12);
  const stripe = new THREE.DirectionalLight(0xfff8e3, 0.5);

  const showcase = uniform(0);
  const balance = uniform(0);
  const groundMat = makeGroundMaterial(clock, dimensions, origin, gridScale, showcase, balance, foot);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), groundMat);
  ground.rotation.x = -Math.PI * 0.5;
  ground.position.y = -0.004;

  const shadeMat = new THREE.ShadowNodeMaterial({
    color: 0x030507,
    opacity: 0.54,
    transparent: true,
    depthWrite: false,
  });
  const shade = new THREE.Mesh(ground.geometry, shadeMat);
  shade.rotation.x = -Math.PI * 0.5;
  shade.position.y = -0.003;
  shade.receiveShadow = true;
  scene.add(key, rim, skyFill, left, right, stripe, ground, shade);

  const studioKeyColor = new THREE.Color(0xfff6e8);
  const naturalKey = new THREE.Vector3(-5, 7, 5);
  const naturalKeyColor = new THREE.Color(0xffeed6);
  const studioRimPowerColor = new THREE.Color(0x81cbff);
  const studioRimCalmColor = new THREE.Color(0xb7dbff);
  const naturalRimColor = new THREE.Color(0xffe6c4);
  const studioLeftColor = new THREE.Color(0x09afff);
  const naturalLeftColor = new THREE.Color(0xd2e7ff);
  const studioRightColor = new THREE.Color(0xff5725);
  const naturalRightColor = new THREE.Color(0xffe7cc);
  const paperBgColor = new THREE.Color(0.76, 0.7, 0.6);

  return {
    move(t: number, cover = false, automatic = false, channel = 0) {
      balance.value = channel;
      const power = clock.bdPower.value;
      const kick = clock.bdKick.value;
      const paper = Math.max(0, Math.min(1, clock.bdPaper.value));
      const ctx = Math.max(0, Math.min(1, clock.bdContext.value));
      const studioWeight = 1 - ctx;
      const clay = 1 - smooth(15.3, 18.65, t);
      const travel = smooth(15.5, 19.9, t);
      const sweep = pulse(t, 15.3, 20);
      const drive = (0.6 + kick * 0.4) * power;
      const sun = t - smooth(30.7, 31.54, t) * 32;

      scene.environmentRotation.y = (0.42 * Math.sin(0.95 * sun) - 0.83 * sweep) * studioWeight;
      let envIntensity =
        0.6 -
        0.18 * smooth(0.08, 2.32, clock.bdIris.value.z) +
        0.09 * Math.cos(sun * 1.13) -
        0.17 * power -
        0.13 * clay;

      let keyIntensity = 1.89 - 0.18 * Math.max(clay, clock.bdDraw.value) - 0.85 * power;
      key.position.set(-5.1 + 1.4 * Math.cos(0.48 * sun), 8, 3.4 + 2 * Math.sin(0.37 * sun));
      let rimIntensity = 1.1 + drive * 1.1;
      const baseRimColor = power > 0.3 ? studioRimPowerColor : studioRimCalmColor;
      const aperture = smooth(0.08, 2.32, clock.bdIris.value.z);
      let leftIntensity = drive * 32 * (1 - channel * 0.43) + aperture * 29;
      left.position.set(-5.9, 2, -0.8 + 2.4 * Math.sin(sun * 1.55));
      let rightIntensity = (0.85 + 0.15 * beat(t + 0.25)) * power * 36 * (1 + channel * 0.43) + aperture * 12;
      right.position.set(6.1, 2.45, 0.5 + 2.7 * Math.cos(sun * 1.6));
      let stripeIntensity = sweep * 1.52 + 0.13;
      stripe.position.set(-10 + 20 * travel * (1 - clock.bdDraw.value), 4, -4);
      showcase.value = Number(cover);

      background.setRGB(0.002, 0.004, 0.009);
      if (automatic) {
        envIntensity += 0.24;
        left.position.x = -7.85;
        right.position.x = 7.85;
        left.position.y = right.position.y = 3.36;
        leftIntensity *= 0.8;
        rightIntensity *= 0.8;
        stripe.position.set(-4 + 6 * travel, 3, 9);
        stripeIntensity = 0.57 + sweep;
        rimIntensity += 0.45;
        key.position.z += 3;
      }
      if (cover) {
        // Carry the floor's distant blue into the sky behind airborne parts.
        background.setRGB(0.016, 0.039, 0.078);
        envIntensity = 0.74;
        keyIntensity = 1.38;
        rimIntensity = 2.35;
        stripe.position.set(0.5, 2.5, 9);
        stripeIntensity = 1.05;
        left.position.y = 6.7;
        right.position.y = 6.8;
      }

      // Warm ivory paper background when bdPaper > 0 (before context takes over).
      if (paper > 0.001 && ctx < 0.999) {
        background.lerp(paperBgColor, paper * studioWeight);
      }

      // Exchange the frontal studio light for the room's actual aperture
      // and practicals. Keep the original setup at zero room-light strength.
      const windowWeight = smooth(0.34, 0.97, ctx) * (daylight?.value ?? 0);
      scene.environmentIntensity = THREE.MathUtils.lerp(envIntensity, 0.72, ctx) * (1 - 0.17 * windowWeight);
      key.color.copy(studioKeyColor).lerp(naturalKeyColor, ctx);
      key.intensity = THREE.MathUtils.lerp(keyIntensity, 2.35, ctx) * (1 - 0.68 * windowWeight);
      key.position.lerp(naturalKey, windowWeight);
      key.shadow.intensity = 1 - windowWeight;
      rim.color.copy(baseRimColor).lerp(naturalRimColor, ctx);
      rim.intensity = THREE.MathUtils.lerp(rimIntensity, 0.65, ctx) * (1 - 0.31 * windowWeight);
      skyFill.intensity = 0.85 * ctx * (1 - 0.18 * windowWeight) + 0.35 * paper * studioWeight;

      const neonSuppress = studioWeight * (1 - 0.8 * paper);
      left.color.copy(studioLeftColor).lerp(naturalLeftColor, Math.max(ctx, paper));
      right.color.copy(studioRightColor).lerp(naturalRightColor, Math.max(ctx, paper));
      left.intensity = leftIntensity * neonSuppress;
      right.intensity = rightIntensity * neonSuppress;
      stripe.intensity = stripeIntensity * studioWeight;

      // Smoothly hide studio floor, technical grids, and shadow catcher as context appears.
      ground.visible = ctx < 0.995;
      groundMat.depthWrite = ctx < 0.02;
      shade.visible = clock.bdDraw.value < 0.97 && ctx < 0.995;
      shadeMat.opacity = 0.29 * (1 - clock.bdDraw.value) * studioWeight;
    },
    dispose() {
      foot?.dispose();
      key.shadow.dispose();
      ground.geometry.dispose();
      groundMat.dispose();
      shadeMat.dispose();
      environment.dispose();
    },
  };
}
