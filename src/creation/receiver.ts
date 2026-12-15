import * as T from "three/webgpu";
import { abs, exp, float, materialAO, mix, positionWorld, smoothstep, texture, vec2, vec3 } from "three/tsl";

// Project from the receiver towards its casters. RGB encodes three height
// falloffs before filtering, keeping the feet sharper than the seat above them.
// The proxy scene shares vertex/index buffers without reparenting the model.
export function contactReceiver(
  renderer: T.WebGPURenderer,
  center: T.Vector3,
  width: number,
  resolution: number,
  strength: T.Node<"float">,
) {
  const target = new T.RenderTarget(resolution, resolution, {
    generateMipmaps: true,
    minFilter: T.LinearMipmapLinearFilter,
    depthBuffer: true,
  });
  const pass = new T.Scene();
  pass.background = new T.Color(0);
  const distance = new T.MeshBasicNodeMaterial({ side: T.DoubleSide, toneMapped: false });
  const h = positionWorld.y.sub(center.y).div(width);
  distance.colorNode = exp(vec3(-480, -62, -13).mul(h.max(0)));
  let masked: T.MeshBasicNodeMaterial | undefined;
  const eye = new T.OrthographicCamera(
    -width / 2,
    width / 2,
    width / 2,
    -width / 2,
    width * 0.0001,
    width * 0.35,
  );
  eye.position.copy(center);
  eye.position.y -= width * 0.001;
  eye.up.set(0, 0, 1);
  eye.lookAt(center);

  const q = positionWorld.xz.sub(vec2(center.x, center.z)).div(width);
  const sample = texture(target.texture, q.mul(vec2(1, -1)).add(0.5));
  const close = sample.level(float(0.85)).r;
  const middle = sample.level(float(2.85)).g;
  const broad = sample.level(float(5.36)).b;
  const occlusion = float(1)
    .sub(close.mul(0.83))
    .mul(float(1).sub(middle.mul(0.61)))
    .mul(float(1).sub(broad.mul(0.68)));
  const mask = float(1)
    .sub(smoothstep(0.42, 0.5, abs(q.x).max(abs(q.y))))
    .mul(float(1).sub(smoothstep(0.0001, 0.001, abs(h))));
  const contact = mix(float(1), occlusion, mask.mul(strength));
  const casters: { source: T.Mesh; proxy: T.Mesh }[] = [];
  let dirty = true;
  return {
    cast(source: T.Mesh, reveal?: T.Node<"bool">) {
      if (
        (source as T.InstancedMesh).isInstancedMesh ||
        (source as T.SkinnedMesh).isSkinnedMesh ||
        source.morphTargetInfluences?.length
      )
        return;
      if (reveal && !masked) {
        masked = new T.MeshBasicNodeMaterial({ side: T.DoubleSide, toneMapped: false });
        masked.colorNode = distance.colorNode;
        masked.maskNode = reveal;
      }
      const proxy = new T.Mesh(source.geometry, reveal ? masked! : distance);
      proxy.matrixAutoUpdate = false;
      pass.add(proxy);
      casters.push({ source, proxy });
      dirty = true;
    },
    receive(material: T.Material) {
      if (!(material instanceof T.MeshStandardNodeMaterial)) return;
      const old = material.aoNode ?? (material.aoMap ? materialAO : float(1));
      material.aoNode = (old as T.Node<"float">).mul(contact);
      if (material.colorNode)
        material.colorNode = (material.colorNode as T.Node<"vec3">).mul(mix(float(1), contact, 0.74));
    },
    sample() {
      for (const { source, proxy } of casters) {
        source.updateWorldMatrix(true, false);
        let visible = true;
        for (let o: T.Object3D | null = source; o; o = o.parent) if (!o.visible) visible = false;
        if (!proxy.matrix.equals(source.matrixWorld) || proxy.visible !== visible) {
          proxy.matrix.copy(source.matrixWorld);
          proxy.matrixWorldNeedsUpdate = true;
          proxy.visible = visible;
          dirty = true;
        }
      }
      if (!dirty) return;
      const previous = renderer.getRenderTarget();
      try {
        renderer.setRenderTarget(target);
        renderer.render(pass, eye);
        dirty = false;
      } finally {
        renderer.setRenderTarget(previous);
      }
    },
    dispose() {
      target.dispose();
      distance.dispose();
      masked?.dispose();
      pass.clear();
    },
  };
}
