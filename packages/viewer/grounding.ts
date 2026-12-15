import {
  Color,
  DoubleSide,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  Vector3,
  type Box3,
  type Object3D,
  type Scene,
} from "three";
import { MeshBasicNodeMaterial, type WebGPURenderer } from "three/webgpu";
import { exp, float, positionWorld, texture, uniform, uv, vec3, smoothstep } from "three/tsl";

// A local contact map under each assembly. Looking up at the model records
// only its nearest underside. Filter three distance bands at different
// radii, so an overhang doesn't leave the same dark print as a foot.
export function makeFootlight(
  scene: Scene,
  root: Object3D,
  box: Box3,
  compact: boolean,
  sun: readonly number[] = [-0.77, 1.27, 0.54],
) {
  if (box.isEmpty()) return null;
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  const reach = Math.max(size.x, size.z, size.y * 0.25);
  if (!Number.isFinite(reach) || reach < 1e-5) return null;
  const r = reach * 0.82;
  const castR = Math.max(reach, size.y) * 1.12;
  let dx = -Math.max(-0.85, Math.min(0.85, sun[0] / Math.max(0.3, sun[1])));
  let dz = -Math.max(-0.85, Math.min(0.85, sun[2] / Math.max(0.3, sun[1])));
  const n = compact ? 256 : 512;
  const target = new RenderTarget(n, n, { minFilter: LinearMipmapLinearFilter, generateMipmaps: true });
  const castTarget = new RenderTarget(n, n, { minFilter: LinearMipmapLinearFilter, generateMipmaps: true });
  const camera = new OrthographicCamera(-r, r, r, -r, reach * 0.005, size.y + reach * 0.12);
  camera.position.set(center.x, box.min.y - reach * 0.015, center.z);
  camera.up.set(0, 0, 1);
  camera.lookAt(center);
  const angled = camera.clone();
  angled.left = angled.bottom = -castR;
  angled.right = angled.top = castR;
  // Shear the view frustum so the footprint of each point falls along the
  // key-light ray. No mesh copies, dynamic point sampling or per-asset UVs.
  const project = angled.updateProjectionMatrix.bind(angled);
  angled.updateProjectionMatrix = () => {
    project();
    const e = angled.projectionMatrix.elements;
    e[8] = -dx / castR;
    e[9] = -dz / castR;
    e[12] = (-dx * (box.min.y - angled.position.y)) / castR;
    e[13] = (-dz * (box.min.y - angled.position.y)) / castR;
    angled.projectionMatrixInverse.copy(angled.projectionMatrix).invert();
  };
  angled.updateProjectionMatrix();
  const castDepth = new MeshBasicNodeMaterial({ side: DoubleSide, toneMapped: false });
  const depth = new MeshBasicNodeMaterial({ side: DoubleSide, toneMapped: false });
  const height = positionWorld.y.sub(box.min.y).div(reach).max(0);
  depth.colorNode = exp(vec3(-95, -28, -4.6).mul(height));
  const close = smoothstep(0.0, 0.074, height).oneMinus();
  const lift = smoothstep(0.042, 0.33, height);
  castDepth.colorNode = vec3(close, close.oneMinus().mul(lift.oneMinus()), lift);
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    color: 0x06112b,
  });
  const weight = uniform(0.8);
  const level = compact ? 0 : 1;
  const at = uv()
    .sub(0.5)
    .mul(castR / r)
    .add(0.5);
  const mask = texture(target.texture, at);
  // Mip levels represent lengths in the actual subject's coordinate frame.
  const tight = mask.level(float(0.55 + level)).r.mul(0.48);
  const mid = mask.level(float(2.4 + level)).g.mul(0.33);
  const ambient = mask.level(float(4.1 + level)).b.mul(0.26);
  const overhang = texture(castTarget.texture, uv());
  const soft = overhang
    .level(float(1.4 + level))
    .r.mul(0.24)
    .add(overhang.level(float(2.9 + level)).g.mul(0.21))
    .add(overhang.level(float(4.2 + level)).b.mul(0.16));
  const foot = tight.add(mid).add(ambient).mul(weight).min(0.88);
  mat.opacityNode = foot.add(foot.oneMinus().mul(soft).mul(weight));
  const plane = new Mesh(new PlaneGeometry(2 * castR, 2 * castR), mat);
  plane.rotation.x = -Math.PI * 0.5;
  plane.position.set(center.x, box.min.y - reach * 0.002, center.z);
  plane.renderOrder = -8;
  plane.visible = false;
  plane.raycast = () => {};
  plane.name = "studio contact";
  plane.userData.skipGTAO = true;
  scene.add(plane);
  let stale = true,
    last = -Infinity;
  const ink = new Color(0);
  function refresh(renderer: WebGPURenderer) {
    const previous = renderer.getRenderTarget();
    const background = scene.background,
      material = scene.overrideMaterial;
    const hidden: Object3D[] = [];
    try {
      for (const child of scene.children)
        if (child !== root && child.visible) {
          hidden.push(child);
          child.visible = false;
        }
      scene.background = ink;
      scene.overrideMaterial = depth;
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      scene.overrideMaterial = castDepth;
      renderer.setRenderTarget(castTarget);
      renderer.render(scene, angled);
    } finally {
      renderer.setRenderTarget(previous);
      scene.background = background;
      scene.overrideMaterial = material;
      for (const o of hidden) o.visible = true;
    }
  }
  return {
    direction(dir: readonly number[] = sun) {
      const x = -Math.max(-0.85, Math.min(0.85, dir[0] / Math.max(0.3, dir[1]))),
        z = -Math.max(-0.85, Math.min(0.85, dir[2] / Math.max(0.3, dir[1])));
      if (x === dx && z === dz) return;
      dx = x;
      dz = z;
      angled.updateProjectionMatrix();
      stale = true;
    },
    invalidate() {
      stale = true;
    },
    draw(renderer: WebGPURenderer, now: number, strength: number) {
      plane.visible = strength > 0.001;
      if (!plane.visible) return;
      weight.value = strength;
      if (stale && now - last >= 48) {
        refresh(renderer);
        last = now;
        stale = false;
      }
    },
    dispose() {
      plane.removeFromParent();
      plane.geometry.dispose();
      mat.dispose();
      depth.dispose();
      target.dispose();
      castTarget.dispose();
      castDepth.dispose();
    },
  };
}
