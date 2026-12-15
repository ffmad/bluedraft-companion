import type { Node } from "three/webgpu";
import { wgsl } from "three/tsl";

// Native WGSL calls return an untyped Node. Three r187 supports matrix
// indexing in TSL but its declarations omit the column index signature.
// One shared variable avoids evaluating expensive material inputs per output.
export function channels3(node: Node) {
  return (node as Node<"mat3">).toVar() as unknown as Record<0 | 1 | 2, Node<"vec3">>;
}
export function channels4(node: Node) {
  return (node as Node<"mat4">).toVar() as unknown as Record<0 | 1 | 2 | 3, Node<"vec4">>;
}

// Shared across the viewport and offline atlas, including their derivatives
// and the exact metre-scale frequencies used by authored environment recipes.
export const noise = wgsl(/* wgsl */ `
fn sHash(p: vec2f) -> f32 {
  let q = fract(p.xyx * vec3f(.1031, .1030, .0973));
  let v = q + vec3f(dot(q, q.yzx + vec3f(33.33)));
  return fract((v.x + v.y) * v.z);
}
fn sNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let t = fract(p);
  let f = t * t * (vec2f(3.) - 2. * t);
  return mix(mix(sHash(i), sHash(i + vec2f(1., 0.)), f.x),
             mix(sHash(i + vec2f(0., 1.)), sHash(i + vec2f(1.)), f.x), f.y);
}
fn ridgeNoise(p: vec2f) -> f32 {
  let m = mat2x2f(1.83, 1.03, -1.03, 1.83);
  return .57*sNoise(p) + .265*sNoise(p*m) + .115*sNoise(p*m*m) + .05*sNoise(p*m*m*m);
}
`);
