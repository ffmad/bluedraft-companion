import * as T from "three/webgpu";
import {
  cameraPosition, float, mix, normalWorld, output, positionWorld, renderOutput, screenSize, screenUV,
  texture, uniform, vec2, vec3, vec4, wgslFn,
} from "three/tsl";
import type { Climate } from "./document.ts";
import type { Field } from "./field.ts";
import type { TerrainShader } from "./surface.ts";
import { Air } from "./air.ts";
import { Glass } from "./glass.ts";
import { noise } from "./noise.ts";

const glow = wgslFn(/* wgsl */ `
fn glow(uv: vec2f, src: texture_2d<f32>, smp: sampler, delta: vec2f, extract: f32) -> vec4f {
  var c = .227027*sampleGlow(src,smp,uv,extract);
  let a = delta*1.384615;
  let b = delta*3.230769;
  c += .316216*(sampleGlow(src,smp,uv+a,extract)+sampleGlow(src,smp,uv-a,extract));
  c += .070270*(sampleGlow(src,smp,uv+b,extract)+sampleGlow(src,smp,uv-b,extract));
  return vec4f(c,1.);
}
fn sampleGlow(src: texture_2d<f32>, smp: sampler, uv: vec2f, extract: f32) -> vec3f {
  let c = textureSampleLevel(src,smp,uv,0.).rgb;
  let l = dot(c,vec3f(.25,.68,.07));
  return min(c*mix(1.,smoothstep(.84,2.84,l),extract),vec3f(10.));
}
`);

// This is the only multisampled depth consumer. Keep desktop 4x MSAA in
// the beauty pass. Use a real depth sample for the first hit, including
// at discontinuities where averaging depth would create spurious fog.
const occlusion = wgslFn(/* wgsl */ `
fn occlusion(src: vec3f, u: vec2f, depth: f32, zbuf: texture_depth_multisampled_2d,
             proj: vec4f) -> vec3f {
  let z = viewDistance(depth,proj);
  if (z>96.) { return src; }
  let size = vec2f(textureDimensions(zbuf));
  let ux = vec2f(1./size.x,0.);
  let uy = vec2f(0.,1./size.y);
  let p = vec3f((u*2.-vec2f(1.))/proj.xy,-1.)*z;
  let dx = shortest(eyeAt(u+ux,zbuf,proj,size)-p,p-eyeAt(u-ux,zbuf,proj,size));
  let dy = shortest(eyeAt(u+uy,zbuf,proj,size)-p,p-eyeAt(u-uy,zbuf,proj,size));
  let n = normalize(cross(dx,dy));
  let a = 6.2831853*sHash(floor(u*size));
  var st = vec2f(sin(a),cos(a));
  var occ = 0.;
  let rad = clamp(z*.043,.28,1.37);
  for (var i=0;i<14;i++) {
    st = mat2x2f(-.73737,.67549,-.67549,-.73737)*st;
    let f = (f32(i)+.85)/14.;
    let uv = saturate(u+st*proj.xy*min(.064,.5*rad/z)*f*f);
    let v = eyeAt(uv,zbuf,proj,size)-p;
    let d = length(v);
    occ += max(0.,(dot(v,n)-.0015-z*.00012)/max(.0001,d)-.045)*(1.-smoothstep(.09*rad,rad,d));
  }
  let ao = 1.-min(.64,occ*.144)*(1.-smoothstep(45.,96.,z));
  return src*mix(ao,1.,smoothstep(.77,2.5,dot(src,vec3f(.25,.68,.07))));
}
fn shortest(a:vec3f,b:vec3f) -> vec3f {
  return select(b,a,abs(a.z)<abs(b.z));
}
fn viewDistance(d:f32,proj:vec4f) -> f32 {
  return proj.z*proj.w/(proj.w+(proj.z-proj.w)*d);
}
fn eyeAt(uv:vec2f,zbuf:texture_depth_multisampled_2d,proj:vec4f,size:vec2f) -> vec3f {
  let pixel = clamp(vec2f(uv.x,1.-uv.y)*size,vec2f(0.),size-vec2f(1.));
  let z = viewDistance(textureLoad(zbuf,vec2i(pixel),0),proj);
  return vec3f((uv*2.-vec2f(1.))/proj.xy,-1.)*z;
}
`, [noise]);

const finish = wgslFn(/* wgsl */ `
fn grade(c:vec3f,pixel:vec2f) -> vec4f {
  return vec4f(saturate((c-vec3f(.27))*1.038+vec3f(.267+(sHash(pixel)-.5)*.009)),1.);
}
`, [noise]);

// On WebGPU adapters limited to the compatibility feature set, Three
// exposes unfiltered depth as a float texture. Match its binding layout.
function contactSampler(compatibility: boolean) {
  const format = compatibility ? "texture_2d<f32>" : "texture_depth_2d";
  return wgslFn(/* wgsl */ `
fn groundContact(p:vec3f, bounds:vec4f, visible:f32, depth:${format}) -> f32 {
  if (visible<.5) { return 1.; }
  let edge = max(abs(p.x-bounds.x),abs(p.z-bounds.y))/bounds.w;
  if (edge>.49) { return 1.; }
  // Several footprint bands capture the body and tight tyre contact independently.
  var tight = contactBand(p,vec2f(0.),.34,bounds,depth);
  var soft = 0.;
  var broad = 0.;
  var dir = vec2f(.095,.043);
  for(var i=0;i<8;i++){
    dir=mat2x2f(.707107,.707107,-.707107,.707107)*dir;
    tight+=contactBand(p,dir,.51,bounds,depth);
    soft+=contactBand(p,dir*2.95,1.38,bounds,depth);
    broad+=contactBand(p,dir*6.71,2.41,bounds,depth);
  }
  let shade=tight*.064+soft*.07+broad*.048;
  return mix(1.,exp(-1.78*shade),1.-smoothstep(.394,.49,edge));
}
fn contactBand(p:vec3f,offset:vec2f,falloff:f32,bounds:vec4f,depth:${format}) -> f32 {
  let uv = (p.xz-bounds.xy+offset)*vec2f(1.,-1.)/bounds.w+vec2f(.5);
  let size = vec2i(textureDimensions(depth));
  let hit = textureLoad(depth,clamp(vec2i(uv*vec2f(size)),vec2i(0),size-vec2i(1)),0)${compatibility ? ".x" : ""};
  let dy = hit*128.+bounds.z-p.y;
  return (1.-smoothstep(-.055,falloff,dy))*smoothstep(-.32,-.075,dy);
}
`);
}

const reflection = wgslFn(/* wgsl */ `
fn reflectCoating(base:vec3f,p:vec3f,wet:f32,rough:f32,slope:vec2f,eye:vec3f,plane:vec3f,
                  enabled:f32,proj:mat4x4f,tex:texture_2d<f32>,smp:sampler) -> vec3f {
  if(enabled<.01 || wet<.025) { return base; }
  let dist=length(eye-p);
  let h=plane.z+dot(plane.xy,p.xz);
  var mask=(1.-smoothstep(.06,.67,abs(p.y-h)))*(1.-smoothstep(42.,108.,dist));
  let projected=proj*vec4f(p,1.);
  if(mask<.01 || projected.w<=.0) { return base; }
  let grain=ridgeNoise(p.xz*vec2f(4.,21.));
  let streak=sNoise(p.xz*vec2f(21.,81.));
  let offset=slope*.019+vec2f((grain-.48)*.011,(streak-.5)*.016);
  let uv=(projected.xy/projected.w*.5+offset*(.47+rough))*vec2f(1.,-1.)+vec2f(.5);
  let border=vec2f(1.)-smoothstep(vec2f(.44),vec2f(.5),abs(uv-vec2f(.5)));
  mask*=border.x*border.y;
  let v=vec2f(.00068,-.0069)*(.78+rough*3.2);
  var c=textureSampleLevel(tex,smp,uv,0.).rgb*.29;
  c+=.24*(textureSampleLevel(tex,smp,uv+v,0.).rgb+textureSampleLevel(tex,smp,uv-v,0.).rgb);
  c+=.115*(textureSampleLevel(tex,smp,uv+v*2.7,0.).rgb+textureSampleLevel(tex,smp,uv-v*2.7,0.).rgb);
  let f=1.-saturate(abs((eye.y-p.y)/max(dist,.01)));
  let a=clamp(mask*(.056+.385*pow(f,3.))*(.275+1.19*grain)*wet,0.,.67);
  return mix(base,c,a);
}
`, [noise]);

function target(depth = false) {
  return new T.RenderTarget(2, 2, {
    type: T.HalfFloatType, depthBuffer: depth,
    ...(depth ? { depthTexture: new T.DepthTexture(2, 2, T.UnsignedIntType) } : {}),
  });
}

function pass(fragmentNode: T.Node) {
  const material = new T.NodeMaterial();
  material.fragmentNode = fragmentNode;
  material.depthTest = material.depthWrite = material.fog = false;
  return material;
}

// Move the virtual camera's near boundary onto the reflecting surface.
// Keep the inverse in sync for the first-hit air integration.
export function clipReflection(v: T.PerspectiveCamera, plane: T.Plane) {
  const clipPlane = plane.clone().applyMatrix4(v.matrixWorldInverse);
  const n = clipPlane.normal;
  const clip = new T.Vector4(n.x, n.y, n.z, clipPlane.constant);
  const far = new T.Vector4(Math.sign(n.x), Math.sign(n.y), 1, 1).applyMatrix4(v.projectionMatrixInverse);
  if (clip.dot(far) < 1e-4) return false;
  // WebGPU clips z in [0,w]. Its oblique near plane replaces the
  // projection's third row directly, with no subtraction of row four.
  clip.multiplyScalar(1 / clip.dot(far));
  const e = v.projectionMatrix.elements;
  e[2] = clip.x;
  e[6] = clip.y;
  e[10] = clip.z;
  e[14] = clip.w;
  v.projectionMatrixInverse.copy(v.projectionMatrix).invert();
  return true;
}

export class Optics {
  air = new Air();
  glass = new Glass();
  private target = target(true);
  private mirror = target(true);
  private silver = target();
  private contacts = target(true);
  private blur = Array.from({ length: 4 }, () => target());
  private gaussian = this.blur.map((_, i) => {
    const source = texture((i === 0 ? this.target : this.blur[i - 1]).texture);
    const delta = uniform(new T.Vector2());
    return { delta, material: pass(glow(screenUV, source, source, delta, +(i === 0))) };
  });
  private quad = new T.QuadMesh(this.gaussian[0].material);
  private hazeMirror: T.NodeMaterial;
  private combine: T.RenderPipeline;
  private groundContact: ReturnType<typeof contactSampler>;
  private projection = uniform(new T.Vector4());
  private halo = uniform(1);
  private virtual = new T.PerspectiveCamera();
  private shared = {
    contactMap: texture(this.contacts.depthTexture!),
    contactBounds: uniform(new T.Vector4()),
    contactVisibility: uniform(0),
    planarMap: texture(this.silver.texture),
    planarProjection: uniform(new T.Matrix4()),
    planarActive: uniform(0),
    planarWet: uniform(1),
    planarPlane: uniform(new T.Vector3()),
  };
  readonly contributors = new Set<T.Object3D>();
  small: boolean;
  enabled = true;
  readonly supported = true;
  calls = 0;
  tris = 0;
  constructor(renderer: T.WebGPURenderer, compact: boolean, wind: T.Data3DTexture) {
    this.small = compact;
    const compatibility = (renderer.backend as { compatibilityMode?: boolean }).compatibilityMode === true;
    this.groundContact = contactSampler(compatibility);
    this.target.samples = compact || compatibility ? 0 : 4;
    this.virtual.coordinateSystem = T.WebGPUCoordinateSystem;
    // Both maps can be sampled before the first close-up or wet frame.
    renderer.initRenderTarget(this.contacts);
    renderer.initRenderTarget(this.silver);
    const uv = screenUV.flipY();
    this.hazeMirror = pass(vec4(this.air.through(
      texture(this.mirror.texture, screenUV).rgb, uv, texture(this.mirror.depthTexture!, screenUV).r, true, wind,
    ), 1));
    const frame = texture(this.target.texture, screenUV);
    const zbuf = texture(this.target.depthTexture!, screenUV);
    const proj = this.projection;
    const distance = proj.z.mul(proj.w).div(proj.w.add(proj.z.sub(proj.w).mul(zbuf.r)));
    const src = this.target.samples === 0 ? frame.rgb : occlusion(frame.rgb, uv, zbuf.r, zbuf, proj);
    const bloom = texture(this.blur[1].texture, screenUV).rgb.mul(.145)
      .add(texture(this.blur[3].texture, screenUV).rgb.mul(.235));
    const haze = this.air.through(src, uv, zbuf.r, false, wind).add(bloom.mul(this.halo));
    const dir = vec3(uv.mul(2).sub(1).div(proj.xy), -1);
    const c = this.glass.layer(haze, uv, dir, distance, bloom, frame).toVar();
    const lift = c.dot(vec3(.25, .69, .06)).smoothstep(0, .61);
    const v = uv.sub(.5);
    const vignette = v.dot(v).smoothstep(.105, .72).mul(.395).oneMinus();
    const linear = c.mul(mix(vec3(.855, .971, 1.067), vec3(1), lift)).mul(vignette).max(0);
    const mapped = renderOutput(vec4(linear, 1));
    this.combine = new T.RenderPipeline(renderer, finish(mapped.rgb, uv.mul(screenSize)));
    this.combine.outputColorTransform = false;
  }

  coat(obj: T.Mesh, kind: "terrain" | "floor" | "water", surface?: TerrainShader["surface"]) {
    this.contributors.add(obj);
    const m = obj.material as T.MeshStandardNodeMaterial;
    if (m.userData.reflections) return;
    m.userData.reflections = true;
    const s = this.shared, water = kind === "water";
    const wet = surface?.wetness ?? (water ? float(1) : s.planarWet.mul(.6).add(.32));
    const rough = surface?.surfaceRough ?? (water ? .1 : .4);
    const slope = surface?.grain ?? (water ? normalWorld.xz : vec2(0));
    const base = (m.outputNode ?? output) as T.Node<"vec4">;
    const radiance = reflection(base.rgb, positionWorld, wet, rough, slope, cameraPosition,
      s.planarPlane, s.planarActive, s.planarProjection, s.planarMap, s.planarMap) as T.Node<"vec3">;
    const contact = this.groundContact(positionWorld, s.contactBounds, s.contactVisibility, s.contactMap) as T.Node<"float">;
    m.outputNode = vec4(water ? radiance : radiance.mul(contact), base.a);
    m.needsUpdate = true;
  }
  // One orthographic draw of undersides, shared by editing and travel.
  private under = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 128.1);
  private depth = new T.MeshBasicNodeMaterial({ side: T.DoubleSide, colorWrite: false });
  private lastContact = "";
  private contactObjects: T.Object3D[] = [];
  private mutation = 0;
  contactSources(objects: T.Object3D[]) {
    this.contactObjects = objects;
    this.invalidateContacts();
  }
  invalidateContacts() {
    this.mutation++;
  }
  private contactPass(renderer: T.WebGPURenderer, scene: T.Scene, eye: T.Vector3, center: T.Vector3) {
    const u = this.shared;
    u.contactVisibility.value = 0;
    const r = Math.max(15, eye.distanceTo(center) * 0.93);
    if (r > 142) return;
    const size = this.small ? 512 : 1024,
      span = r * 2;
    const snap = (a: number) => (Math.round((a * size) / span) * span) / size;
    const ox = snap(center.x),
      oz = snap(center.z),
      oy = center.y - 64;
    const key = [ox, oz, oy, span, this.mutation].join(":");
    if (this.lastContact !== key) {
      const cam = this.under;
      const previous = scene.overrideMaterial;
      const hidden: T.Object3D[] = [];
      const allow = new Set<T.Object3D>();
      for (const o of this.contactObjects) {
        let v: T.Object3D | null = o;
        while (v && v !== scene) {
          allow.add(v);
          v = v.parent;
        }
      }
      const prune = (p: T.Object3D) => {
        for (const child of p.children)
          if (child.visible) {
            if (!allow.has(child)) {
              hidden.push(child);
              child.visible = false;
            } else if (!this.contactObjects.includes(child)) prune(child);
          }
      };
      prune(scene);
      try {
        scene.overrideMaterial = this.depth;
        Object.assign(cam, { left: -r, right: r, top: r, bottom: -r });
        cam.position.set(ox, oy, oz);
        cam.up.set(0, 0, 1);
        cam.lookAt(ox, oy + 1, oz);
        cam.updateProjectionMatrix();
        this.contacts.setSize(size, size);
        renderer.setRenderTarget(this.contacts);
        renderer.render(scene, cam);
        this.lastContact = key;
      } finally {
        hidden.forEach((o) => (o.visible = true));
        renderer.setRenderTarget(null);
        scene.overrideMaterial = previous;
      }
    }
    u.contactBounds.value.set(ox, oz, oy + 0.1, span);
    u.contactVisibility.value = 1;
  }

  private reflect(
    renderer: T.WebGPURenderer,
    scene: T.Scene,
    cam: T.PerspectiveCamera,
    height: number,
    gx: number,
    gz: number,
    water: boolean,
  ) {
    const r = this.shared;
    const origin = new T.Vector3(cam.position.x, height, cam.position.z),
      normal = new T.Vector3(-gx, 1, -gz).normalize();
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(normal, origin);
    const v = this.virtual;
    v.position.copy(cam.position).addScaledVector(normal, -2 * plane.distanceToPoint(cam.position));
    v.up.set(0, 1, 0).applyQuaternion(cam.quaternion).reflect(normal);
    v.lookAt(cam.getWorldDirection(new T.Vector3()).reflect(normal).add(v.position));
    v.near = cam.near;
    v.far = cam.far;
    v.updateMatrixWorld(true);
    v.projectionMatrix.copy(cam.projectionMatrix);
    r.planarProjection.value.multiplyMatrices(v.projectionMatrix, v.matrixWorldInverse);
    r.planarPlane.value.set(gx, gz, height - gx * cam.position.x - gz * cam.position.z);
    v.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
    if (!clipReflection(v, plane)) return;
    const hidden = [...this.contributors].filter((o) => o.visible && (!water || o.name !== "Terrain"));
    hidden.forEach((o) => (o.visible = false));
    try {
      renderer.setRenderTarget(this.mirror);
      renderer.render(scene, v);
      // Keep the readable planar map distinct from the attachment even
      // when the terrain is visible in the reflection.
      this.silver.setSize(this.mirror.width, this.mirror.height);
      this.air.camera(v, 8, cam);
      this.quad.material = this.hazeMirror;
      renderer.setRenderTarget(this.silver);
      this.quad.render(renderer);
      r.planarActive.value = 1;
    } finally {
      hidden.forEach((o) => (o.visible = true));
      renderer.setRenderTarget(null);
    }
  }
  render(
    renderer: T.WebGPURenderer,
    scene: T.Scene,
    camera: T.PerspectiveCamera,
    c: Climate,
    field: Field,
    inside: boolean,
    level: number,
    focus: T.Vector3,
  ) {
    const s = this.shared;
    s.planarActive.value = 0;
    s.contactVisibility.value = 0;
    s.planarWet.value = c.wet;
    renderer.info.reset();
    if (!this.enabled) {
      renderer.render(scene, camera);
      this.calls = renderer.info.render.drawCalls;
      this.tris = renderer.info.render.triangles;
      return;
    }
    this.contactPass(renderer, scene, camera.position, focus);
    const dims = renderer.getDrawingBufferSize(new T.Vector2());
    const w = dims.x,
      h = dims.y;
    this.target.setSize(w, h);
    const eye = camera.position;
    if (c.wet > 0.18 || inside || c.water != null) {
      const d = camera.getWorldDirection(new T.Vector3());
      let gx = 0,
        gz = 0,
        y = c.water ?? level;
      if (c.water == null && !inside) {
        // Approximate the graded surface over a 10 m baseline, keeping a
        // cambered or uneven road from popping between triangle normals.
        const a = field.surface(eye.x + d.x * 4, eye.z + d.z * 4);
        const b = field.surface(eye.x + d.x * 14, eye.z + d.z * 14);
        const grade = a.cut || b.cut || Math.abs(a.y - b.y) > 2 ? 0 : (b.y - a.y) * 0.1;
        gx = grade * d.x;
        gz = grade * d.z;
        if (!a.cut && Math.abs(a.y - level) < 3) y = a.y - grade * 4;
      }
      if (eye.y - y > 0.09 && eye.y - y < (c.water != null ? 175 : 48)) {
        this.mirror.setSize(Math.ceil(w * 0.46), Math.ceil(h * 0.46));
        this.reflect(renderer, scene, camera, y, gx, gz, c.water != null);
      }
    }
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    for (let i = 0; i < this.blur.length; i++) {
      const down = i < 2 ? 3 : 8, b = this.blur[i];
      b.setSize(Math.ceil(w / down), Math.ceil(h / down));
      this.gaussian[i].delta.value.set(i % 2 ? 0 : 1.26 / b.width, i % 2 ? 1.26 / b.height : 0);
      this.quad.material = this.gaussian[i].material;
      renderer.setRenderTarget(b);
      this.quad.render(renderer);
    }
    this.air.camera(camera, this.small ? 8 : 16);
    const proj = camera.projectionMatrix.elements;
    this.projection.value.set(proj[0], proj[5], camera.near, camera.far);
    this.halo.value = 0.88 + c.fog * 0.47;
    renderer.setRenderTarget(null);
    this.combine.render();
    this.calls = renderer.info.render.drawCalls;
    this.tris = renderer.info.render.triangles;
  }
  dispose() {
    this.hazeMirror.dispose();
    this.air.dispose();
    for (const target of [this.target, this.mirror, this.silver, ...this.blur]) target.dispose();
    this.depth.dispose();
    this.contacts.dispose();
    for (const { material } of this.gaussian) material.dispose();
    this.combine.dispose();
    this.contributors.clear();
  }
}
