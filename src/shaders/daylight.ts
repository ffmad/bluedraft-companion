import * as T from "three/webgpu";
import {
  context,
  smoothstep,
  float,
  normalWorld,
  positionWorld,
  texture,
  uniform,
  vec2,
  vec3,
  wgslFn,
} from "three/tsl";

type Portal = {
  center: T.Vector3;
  inward: T.Vector3;
  width: number;
  height: number;
  at: T.Vector3;
  power: number;
  tint?: number;
};

// Cosine-weighted diffuse transfer from a disk with the same area as the
// opening. The finite source size softens the terminator at grazing angles.
const diffusePatch = wgslFn(/* wgsl */ `
fn bdDiffusePatch(toPatch: vec3f, receiver: vec3f, axis: vec3f, radius: f32) -> f32 {
  let inv = inverseSqrt(dot(toPatch,toPatch)+radius*radius);
  let subtended = radius*inv;
  let seen = clamp(-dot(toPatch,axis)*inv,0.,1.);
  let incidence = clamp(dot(toPatch,receiver)*inv + .34*subtended,0.,1.);
  return subtended*subtended*seen*incidence;
}`);

// Aim through a measured opening. Direct light is occluded by the real
// mullions and furniture. Approximate the lower-frequency sky fill and one
// diffuse floor return in material irradiance, without a specular point source.
export function windowLight(
  scene: T.Scene,
  scale: number,
  gain: { value: number },
  aperture: Portal,
  support: T.Box3,
) {
  const { center, inward, width, height, at, power } = aperture;
  const axis = at.clone().sub(center);
  const source = center.clone().addScaledVector(axis, -0.9);
  const reach = source.distanceTo(at);
  const spread = Math.atan2(Math.hypot(width, height) * 0.69, source.distanceTo(center));
  const light = new T.SpotLight(aperture.tint ?? 0xffda9e, 0, 0, spread, 0.48, 2);
  light.position.copy(source).multiplyScalar(scale);
  light.target.position.copy(at).multiplyScalar(scale);
  light.castShadow = true;
  light.shadow.mapSize.setScalar(1024);
  light.shadow.camera.near = 0.46 * scale;
  light.shadow.camera.far = 2 * reach * scale;
  light.shadow.normalBias = 0.0011 * scale;
  light.shadow.bias = -0.000043;
  // Screen-varying PCF rotations sparkle across glossy surfaces during a
  // dolly. Use the same 3x3 tent at every point in aperture texel space.
  const filterNode = ({
    depthTexture,
    shadowCoord,
  }: {
    depthTexture: T.DepthTexture;
    shadowCoord: T.Node<"vec3">;
  }) => {
    let sum: T.Node<"float"> = float(0);
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++) {
        const offset = vec2(x, y).mul(1.37 / light.shadow.mapSize.x);
        const lit = texture(depthTexture, shadowCoord.xy.add(offset)).compare(shadowCoord.z);
        sum = sum.add(lit.x.mul(((2 - Math.abs(x)) * (2 - Math.abs(y))) / 16));
      }
    return sum;
  };
  Object.assign(light.shadow, { filterNode });
  scene.add(light, light.target);

  const level = uniform(0);
  const p = positionWorld.div(scale);
  const radius = Math.sqrt((width * height) / Math.PI);
  const floor = at;
  const sky = diffusePatch(vec3(center).sub(p), normalWorld, vec3(inward), radius) as T.Node<"float">;
  const bounce = diffusePatch(vec3(floor).sub(p), normalWorld, vec3(0, 1, 0), radius * 1.3) as T.Node<"float">;
  const irradiance = vec3(6.64, 6.25, 5.74)
    .mul(sky)
    .add(vec3(2.34, 1.46, 0.88).mul(bounce))
    .mul(level);
  const room = context({ getGI: () => irradiance });
  // Close to the broad top face, reflected light arrives from the lower
  // hemisphere. The top-facing drink keeps its own shading and artwork.
  const size = support.getSize(new T.Vector3());
  const surface = support.getCenter(new T.Vector3()).setY(support.max.y).divideScalar(scale);
  const delta = p.sub(vec3(surface)).div(Math.max(0.001, (0.5 * Math.min(size.x, size.z)) / scale));
  const solidAngle = float(1)
    .sub(delta.y.div(delta.y.mul(delta.y).add(1).sqrt()))
    .saturate();
  const footprint = smoothstep(0.66, 1.22, delta.xz.length()).oneMinus();
  const wrap = float(1).sub(normalWorld.y).mul(0.5).mul(solidAngle).mul(footprint);
  const reflected = vec3(2.28, 1.98, 1.7).mul(wrap).mul(level);
  const onTop = context({ getGI: () => irradiance.add(reflected) });
  const blockers: T.Mesh[] = [];
  return {
    blocker(mesh: T.Mesh) {
      blockers.push(mesh);
    },
    reflect(material: T.Material) {
      // Analytic point lights over-concentrate reflections on a polished
      // worktop. Add the window's angular spread in quadrature to the
      // microfacet width while retaining authored roughness variation.
      if (!(material instanceof T.MeshStandardNodeMaterial) || !material.roughnessNode) return;
      const rough = material.roughnessNode as T.Node<"float">;
      const distance2 = vec3(center).sub(p).lengthSq();
      const variance = float(radius * radius)
        .div(distance2.add(radius * radius))
        .mul(0.24);
      const spread = variance.mul(level).mul(normalWorld.y.max(0));
      material.roughnessNode = rough.pow(4).add(spread).pow(0.25).min(1);
    },
    receive(material: T.Material, onSupport = false) {
      if (material instanceof T.MeshStandardNodeMaterial && !material.contextNode)
        material.contextNode = onSupport ? onTop : room;
    },
    sample(t: number) {
      const amount = gain.value * t;
      level.value = amount;
      light.intensity = amount * power * reach * reach * scale * scale;
      // A shadow catcher multiplies masks even when the light itself is
      // dark. Do not let a future aperture cast onto the studio paper.
      light.shadow.intensity = Math.min(1, amount * 6);
      for (const mesh of blockers) mesh.castShadow = amount > 0;
    },
    dispose() {
      light.shadow.dispose();
      scene.remove(light, light.target);
    },
  };
}

// Match each shade to its illuminated opening. Inverse square attenuation
// uses normalized scene units, but the throw and fixture sizes are in metres.
export function pendantLight(scene: T.Scene, scale: number, bulb: T.Vector3, radius: number, depth: number) {
  const spill = new T.SpotLight(0xffc17b, 0, 2.55 * scale, Math.atan2(radius, depth * 0.55), 0.68, 2);
  spill.position.copy(bulb).multiplyScalar(scale);
  spill.target.position.copy(spill.position);
  spill.target.position.y -= scale;
  scene.add(spill, spill.target);
  return {
    sample(value: number) {
      spill.intensity = value * 2.18 * scale * scale;
    },
    dispose() {
      scene.remove(spill, spill.target);
    },
  };
}
