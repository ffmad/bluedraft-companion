import * as T from "three/webgpu";
import { Fn, If, Loop, float, mix, screenUV, smoothstep, texture, uniform, vec2, vec4 } from "three/tsl";
import { obscurance, contact, spiralStep } from "./ambient.ts";

/** Always sample this frame's geometry, even when seeking backwards. Keep
 * multisampled colour separate from the opaque proxy used to measure depth:
 * the proxy also covers the glass and emissive surfaces in imported builds. */
export class LensPass {
  private readonly frame = new T.RenderTarget(1, 1, { samples: 4, type: T.HalfFloatType });
  private readonly depth = new T.RenderTarget(1, 1, {
    depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType),
  });
  private readonly proxy = new T.MeshBasicNodeMaterial({ colorWrite: false, side: T.DoubleSide });
  private readonly shade = new T.RenderTarget(1, 1, { depthBuffer: false, format: T.RedFormat });
  private readonly gather = new T.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  private readonly quad = new T.QuadMesh(this.gather);
  private readonly composite: T.RenderPipeline;
  private readonly pixel = uniform(new T.Vector2());
  private readonly clip = uniform(new T.Vector2());
  private readonly cameraSize = uniform(new T.Vector2());
  private readonly reach = uniform(0);
  private readonly distance = uniform(1);
  private readonly aperture = uniform(0);
  private readonly cap = uniform(0);
  private readonly occlusion = uniform(0);

  constructor(private readonly renderer: T.WebGPURenderer) {
    // Bind a valid, tiny target even for blur-only shots.
    renderer.initRenderTarget(this.shade);
    const { pixel, clip, cameraSize, reach, distance, aperture, cap, occlusion } = this;
    const depth = (tc: T.Node<"vec2">) => texture(this.depth.depthTexture!, tc, 0).r;
    const inverseDepth = (tc: T.Node<"vec2">) => mix(clip.x, clip.y, depth(tc));
    const image = (tc: T.Node<"vec2">) => texture(this.frame.texture, tc, 0).rgb;
    this.gather.fragmentNode = Fn(() => {
      const shade = vec4(0).toVar();
      If(depth(screenUV).lessThanEqual(0.999999), () => {
        shade.assign(obscurance(inverseDepth, pixel, cameraSize, reach));
      });
      return shade;
    })();
    const result = Fn(() => {
      const original = image(screenUV);
      const color = original.toVar();
      // A thin lens blurs in reciprocal depth. The sign distinguishes
      // in-focus foregrounds from defocused backgrounds at the same radius.
      const confusion = (tc: T.Node<"vec2">) =>
        distance.mul(inverseDepth(tc)).oneMinus().mul(aperture).clamp(cap.negate(), cap);
      const signed = confusion(screenUV);
      const radius = signed.abs();
      If(radius.greaterThanEqual(0.52), () => {
        const sum = original.toVar(), weight = float(1).toVar();
        const spiral = vec2(1, 0).toVar();
        Loop(44, ({ i }) => {
          const r = float(i).add(0.5).div(44).sqrt().mul(radius);
          spiral.assign(spiralStep.mul(spiral));
          const tc = screenUV.add(spiral.mul(pixel).mul(r)).toVar();
          const tap = confusion(tc);
          const cover = smoothstep(-0.8, 0.8, tap.abs().sub(r));
          const edge = signed.sub(tap).abs().div(radius.max(1));
          const w = smoothstep(0.65, 1.1, edge).oneMinus().mul(cover);
          sum.addAssign(image(tc).mul(w));
          weight.addAssign(w);
        });
        color.assign(mix(original, sum.div(weight), smoothstep(0.52, 1.65, radius)));
      });
      const shadow = float(1).toVar();
      If(depth(screenUV).lessThanEqual(0.999999), () => {
        shadow.assign(contact(inverseDepth, pixel, occlusion, this.shade.texture));
      });
      // Gather linear colour, then encode for display just once.
      return vec4(color.mul(shadow.mul(shadow)), 1);
    })();
    this.composite = new T.RenderPipeline(renderer, result);
  }

  render(scene: T.Scene, camera: T.PerspectiveCamera, focus: number, strength: number, occlusion = 0, span = 1) {
    const { renderer } = this;
    const { width: w, height: h } = renderer.domElement;
    if (!w || !h || focus <= 0) return renderer.render(scene, camera);
    this.frame.setSize(w, h);
    this.depth.setSize(w, h);
    const previous = renderer.getRenderTarget();
    const bg = scene.background, over = scene.overrideMaterial, bits = camera.layers.mask;
    const edge = Math.min(w, h);
    this.pixel.value.set(1 / w, 1 / h);
    this.clip.value.set(1 / camera.near, 1 / camera.far);
    this.distance.value = focus;
    this.aperture.value = edge * 0.051 * strength;
    this.cap.value = Math.min(14, edge * 0.011);
    this.occlusion.value = occlusion;
    try {
      renderer.setRenderTarget(this.frame);
      renderer.render(scene, camera);
      scene.background = null;
      camera.layers.set(2);
      scene.overrideMaterial = this.proxy;
      renderer.setRenderTarget(this.depth);
      renderer.render(scene, camera);
      if (occlusion > 0) {
        this.shade.setSize(w, h);
        this.reach.value = span * 0.095;
        this.cameraSize.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5]);
        renderer.setRenderTarget(this.shade);
        this.quad.render(renderer);
      }
    } finally {
      renderer.setRenderTarget(previous);
      scene.background = bg;
      scene.overrideMaterial = over;
      camera.layers.mask = bits;
    }
    this.composite.render();
  }

  dispose() {
    this.composite.dispose();
    this.proxy.dispose();
    this.frame.dispose();
    this.depth.dispose();
    this.gather.dispose();
    this.shade.dispose();
  }
}
