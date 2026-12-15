import * as T from "three/webgpu";
import { positionGeometry, vec4 } from "three/tsl";
import { skyAtlas, type Atmosphere } from "./atmosphere.ts";
import type { TextureReadback } from "./textureReadback.ts";
import { packRadiance } from "./rgbe.ts";

export function bakeSky(renderer: T.WebGPURenderer, sky: Atmosphere, eye: T.Vector3, reads: TextureReadback, w = 2048) {
  const h = w / 2;
  const target = new T.RenderTarget(w, h, { depthBuffer: false });
  const saved = renderer.getRenderTarget();
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  camera.position.copy(eye);
  const shader = new T.NodeMaterial();
  shader.setValues({ depthWrite: false, depthTest: false, toneMapped: false, blending: T.NoBlending });
  shader.vertexNode = vec4(positionGeometry.xy, 0, 1);
  shader.fragmentNode = skyAtlas(sky);
  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), shader);
  quad.frustumCulled = false;
  const rgb = new Uint8Array(w * h * 4);
  try {
    renderer.setRenderTarget(target);
    renderer.render(quad, camera);
    reads.read(target, rgb);
  } finally {
    renderer.setRenderTarget(saved);
    target.dispose();
    quad.geometry.dispose();
    shader.dispose();
  }
  // Keep sky and terrain on exactly the same clock. Pack only after the
  // caller's readback barrier. WebGPU scanlines begin at the north pole.
  return () => {
    if (!rgb.some((b, i) => i % 4 === 3 && b)) throw Error("The HDR sky did not render.");
    return packRadiance(rgb, w, h);
  };
}
