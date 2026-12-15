import * as T from "three/webgpu";
import {
  cameraPosition,
  modelWorldMatrixInverse,
  positionGeometry,
  uniform,
  vec3,
  vec4,
  wgslFn,
} from "three/tsl";
import type { Emitter } from "../creation/emitter.ts";

// Integrate through a small volume in units of the exposed liquid's diameter.
// The front faces bound the work to the plume's footprint on screen. Density
// follows the flow, never the camera plane or a previous frame's particles.
const extinction = wgslFn(/* wgsl */ `
fn bdSteam(entry: vec3f, eye: vec3f, clock: f32) -> f32 {
  let ray = normalize(entry-eye);
  let edge = select(vec3f(-.5,0.,-.5), vec3f(.5,1.42,.5), ray>vec3f(0.));
  let far = abs(edge-entry)/max(vec3f(.00001),abs(ray));
  let ds = min(far.x,min(far.y,far.z))/20.;
  let seeds = vec3f(.21,2.64,4.8);
  let rootsX = vec3f(-.231,-.072,.241);
  let rootsZ = vec3f(.1,.145,.041);
  var sum = 0.;
  for (var j=0; j<20; j++) {
    let p = entry + ray*((f32(j)+.5)*ds);
    let h = p.y;
    let age = h*(1.42-.32*h);
    let time = clock - age;
    let curl = seeds + time*vec3f(3.6,3.1,3.85) - 2.7*h;
    let twist = 1.91*curl - 4.6*h + 1.2*sin(time*2.+seeds);
    let air = .059*sin(2.36*time) + .044*sin(5.2*time-1.4*h);
    let drift = (.012 + .102*age);
    let dx = p.x - rootsX - (.043+air)*age - drift*(sin(curl)+.35*cos(twist)+.11*sin(twist*2.17));
    let dz = p.z - rootsZ - drift*(.68*cos(curl)+.31*sin(twist));
    let width = .022 + .054*age;
    let core = (dx*dx + dz*dz)/max(.0001,width*width);
    let ribbon = .58 + .42*sin((dx+dz*.54)*(3.2/width) + twist);
    let pulse = .73 + .27*sin(seeds + 5.7*time + sin(twist));
    let lift = smoothstep(.0,.043,h)*(1.-smoothstep(.28,1.32,h))*(1.18-.37*smoothstep(.0,.54,h));
    let wake = exp(-core*.41)*.13 + exp(-core*1.25)*ribbon;
    sum += dot(wake,pulse)*lift*(1.-smoothstep(.34,.49,max(abs(p.x),abs(p.z))));
  }
  return 1.-exp(-ds*sum*3.45);
}`);

export function vaporVolume(scene: T.Scene, emitter: Emitter) {
  const clock = uniform(0),
    weight = uniform(0);
  const material = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
  material.opacityNode = (extinction(positionGeometry, eye, clock) as T.Node<"float">).mul(weight);
  material.colorNode = vec3(2.18, 2.05, 1.91);
  const volume = new T.Mesh(new T.BoxGeometry(1, 1.42, 1).translate(0, 0.71, 0), material);
  volume.renderOrder = 3;
  volume.visible = false;
  scene.add(volume);
  return {
    sample(t: number, amount: number) {
      const span = amount > 0 ? emitter.sample(volume.position) : 0;
      volume.visible = span > 0;
      if (!volume.visible) return;
      volume.scale.setScalar(span);
      weight.value = amount;
      clock.value = t;
    },
    dispose() {
      volume.removeFromParent();
      volume.geometry.dispose();
      material.dispose();
    },
  };
}
