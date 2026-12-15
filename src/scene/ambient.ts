import type { Node, Texture } from "three/webgpu";
import {
  If, Loop, cos, cross, dot, float, mat2, max, min, screenCoordinate, screenUV,
  sin, smoothstep, texture, vec2, vec3, vec4,
} from "three/tsl";

type UV = Node<"vec2">;
type Scalar = Node<"float">;
type InverseDepth = (uv: UV) => Scalar;

// Golden-angle taps stay locked to the raster during scrubs and offline export.
export const spiralStep = mat2(-0.737368878, 0.675490294, -0.675490294, -0.737368878);

export function obscurance(inverseDepth: InverseDepth, pixel: UV, cameraSize: UV, reach: Scalar) {
  // Raster Y increases down. Both derivatives point toward the positive
  // view-space axes. Use the shorter difference at a depth discontinuity.
  const point = (tc: UV) =>
    vec3(tc.mul(2).sub(1).mul(vec2(1, -1)).mul(cameraSize), -1).div(inverseDepth(tc));
  const p = point(screenUV).toVar();
  function derivative(delta: UV) {
    const a = point(screenUV.add(delta)).sub(p);
    const b = p.sub(point(screenUV.sub(delta)));
    return a.z.abs().lessThan(b.z.abs()).select(a, b);
  }
  const radius = min(p.z.mul(-0.28), reach);
  const footprint = p.z.mul(-2).mul(pixel.y).mul(cameraSize.y).max(1e-9);
  const screen = radius.div(footprint).min(132);
  const ao = float(0).toVar();
  If(screen.greaterThanEqual(1.75), () => {
    const n = cross(derivative(vec2(pixel.x, 0)), derivative(vec2(0, pixel.y.negate()))).toVar();
    n.divAssign(n.length().max(1e-18));
    const pattern = screenCoordinate.mod(4);
    const angle = dot(pattern, vec2(0.25, 0.4375)).fract().mul(Math.PI * 2);
    const v = vec2(cos(angle), sin(angle)).toVar();
    Loop(28, ({ i }) => {
      const u = float(i).add(0.48).div(28);
      v.assign(spiralStep.mul(v));
      const offset = v.mul(u.mul(u).mul(screen).add(1.35)).add(0.5).floor();
      const tc = screenUV.add(offset.mul(pixel)).toVar();
      If(min(tc.x, tc.y).greaterThanEqual(0).and(max(tc.x, tc.y).lessThanEqual(1)), () => {
        const delta = point(tc).sub(p).toVar();
        const r2 = dot(delta, delta);
        const cosine = dot(n, delta).mul(r2.max(1e-15).inverseSqrt());
        const attenuate = smoothstep(0, radius.mul(radius), r2).oneMinus();
        ao.addAssign(cosine.sub(0.065).max(0).mul(attenuate));
      });
    });
  });
  return vec4(vec3(ao.mul(2.9 / 28).min(0.62)), 1);
}

// A bilateral filter preserves thin silhouettes and suppresses the tap pattern.
export function contact(inverseDepth: InverseDepth, pixel: UV, amount: Scalar, shade: Texture) {
  const center = inverseDepth(screenUV);
  const sum = float(0).toVar(), weights = float(0).toVar();
  If(amount.greaterThan(0), () => {
    Loop<"int">({ start: -1, end: 2 }, { start: -1, end: 2 }, ({ i, j }) => {
      const tc = screenUV.add(vec2(float(i), float(j)).mul(pixel).mul(1.27));
      const delta = inverseDepth(tc).div(center).sub(1).abs();
      const weight = smoothstep(0.003, 0.027, delta).oneMinus();
      sum.addAssign(weight.mul(texture(shade, tc, 0).r));
      weights.addAssign(weight);
    });
  });
  return amount.mul(sum).div(weights.max(1)).oneMinus();
}
