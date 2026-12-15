import * as T from "three/webgpu";
import { uniform, wgslFn } from "three/tsl";
import { noise } from "./noise.ts";
import type { Climate, Ride } from "./document.ts";

// Camera-space ray -> carrier local coordinates. Keep inverse scale:
// intersection travel can then be compared with the scene depth in metres.
export class Glass {
  params = {
    paneFromEye: { value: new T.Matrix3() },
    paneRect: { value: new T.Vector4() },
    paneWet: { value: new T.Vector4() },
  };
  private cameraToFrame = new T.Matrix4();
  set(camera: T.PerspectiveCamera, climate: Climate, actor?: T.Object3D, ride?: Ride) {
    const u = this.params,
      w = ride?.aperture;
    u.paneWet.value.x = 0;
    if (!w?.moisture || !actor) return;
    actor.updateWorldMatrix(true, false);
    camera.updateWorldMatrix(true, false);
    this.cameraToFrame.copy(actor.matrixWorld).invert().multiply(camera.matrixWorld);
    u.paneFromEye.value.setFromMatrix4(this.cameraToFrame);
    u.paneRect.value.set(w.depth, w.offset ?? 0, w.width, w.height);
    const t = T.MathUtils.degToRad(w.tilt);
    const wet = Math.max(climate.wet, climate.weather === "dry" ? 0 : climate.precipitation);
    u.paneWet.value.set(w.moisture * wet, Math.sin(t), Math.cos(t), climate.snow);
  }
  layer(c: T.Node, uv: T.Node, dir: T.Node, d: T.Node, bloom: T.Node, frame: T.Node) {
    const u = this.params;
    return pane(c, uv, dir, d, bloom, frame, frame,
      uniform(u.paneFromEye.value), uniform(u.paneRect.value), uniform(u.paneWet.value)) as T.Node<"vec3">;
  }
}

// A head turn moves the world and the pane together. The droplets stay
// on the local metric plane of the carrier's viewing aperture.
const pane = wgslFn(`
fn glassLayer(c:vec3f, uv:vec2f, dir:vec3f, depth:f32, glow:vec3f,
    frame:texture_2d<f32>, frameSampler:sampler, paneFromEye:mat3x3f,
    paneRect:vec4f, paneWet:vec4f) -> vec3f {
  if (paneWet.x<=0.) { return c; }
  let r=paneFromEye*dir;
  let n=vec3f(0.,paneWet.yz);
  let up=vec3f(0.,n.z,-n.y);
  let center=vec3f(0.,paneRect.yx);
  let den=dot(n,r);
  let dist=dot(center,n)/max(.0001,den);
  let hit=r*dist-center;
  let p=vec2f(hit.x,dot(hit,up));
  let border=paneRect.zw*.5-abs(p);
  let edge=min(border.x,border.y);
  let moist=paneWet.x*step(.0001,den)*smoothstep(0.,.006,edge)*step(dist,depth);
  // The centre stays clearer than the cold edges around the seal.
  let mist=1.-smoothstep(.006,.16,edge+.025*sNoise(p*26.));
  let fleck=sNoise(p*34.+sNoise(p*5.));
  let frost=(.16+.84*mist)*(.42+.58*fleck)*(.12+.34*paneWet.w);
  let small=bead(p*54.,1.9,.71-.27*mist);
  let large=bead(p*29.,.3,.925-.16*mist);
  let drop=mix(small,large,large.z);
  // Project local droplet slope into screen axes before the top-down read.
  let slope=vec2f(-drop.x,drop.y);
  let size=vec2f(textureDimensions(frame));
  let shift=.016*slope*vec2f(size.y/size.x,1.);
  let q=clamp(uv+shift,vec2f(.001),vec2f(.999));
  let refracted=textureSampleLevel(frame,frameSampler,vec2f(q.x,1.-q.y),0.).rgb;
  let rim=pow(max(0.,dot(slope,vec2f(.44,.86))),4.);
  let beadLight=glow*.62+vec3f(.41,.54,.68);
  var seen=mix(c,refracted,.39*drop.z)+rim*beadLight-c*drop.z*.087;
  seen=mix(seen,vec3f(.18,.235,.29)+glow*.45,frost);
  seen*=vec3f(.972,.998,1.012);
  return mix(c,seen,moist);
}
fn bead(p:vec2f,salt:f32,sparsity:f32) -> vec3f {
  let cell=floor(p);
  let hash=sHash(cell+salt);
  let jitter=vec2f(sHash(cell+3.3),sHash(cell+.67))-.5;
  let xy=(fract(p)-.5-jitter*.52)*vec2f(1.07,.91);
  let r=.083+.121*hash;
  let aa=clamp(length(fwidth(p)),.024,.22);
  let a=(1.-smoothstep(r-aa*.55,r+aa*.55,length(xy)))*step(sparsity,hash);
  return vec3f(xy*a/max(r,.01),a);
}`, [noise]);
