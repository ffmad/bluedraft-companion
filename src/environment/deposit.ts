import type { TextureReadback } from "./textureReadback.ts";
import * as T from "three/webgpu";
import { normalGeometry, positionGeometry, screenCoordinate, sRGBTransferOETF, texture,
  uniform, uv, varying, vec2, vec4, wgslFn } from "three/tsl";
import { weatherFactors, wetFinish } from "./finish.ts";
import type { Climate } from "./document.ts";

// Native integer texel loads keep roughness, metalness, and alpha in the
// exact source texels. A single UV surface occupies [0.25, 0.375] in alpha.
// Additive overlaps exceed .44 and keep their original material response.
const transfer = wgslFn(`
fn transfer(paint:texture_2d<f32>, coating:texture_2d<f32>, coord:vec2f, tint:vec3f,
    rough:f32, metal:f32, base:bool) -> vec4f {
  let pos=vec2i(coord);
  let orig=textureLoad(paint,pos,0);
  let size=vec2i(textureDimensions(coating));
  var e=textureLoad(coating,pos,0);
  // Extend a narrow margin into unused chart gutters only.
  if (e.a<.1) {
    for (var d=1; d<=2; d++) {
      for (var i=0; i<4; i++) {
        let q=pos+d*array<vec2i,4>(vec2i(-1,0),vec2i(1,0),vec2i(0,-1),vec2i(0,1))[i];
        e=textureLoad(coating,clamp(q,vec2i(0),size-1),0);
        if (e.a>.1) { break; }
      }
      if (e.a>.1) { break; }
    }
  }
  if (e.a>.44) { e=vec4f(0.); }
  let cap=e.r;
  let beading=e.g;
  let glaze=e.b;
  if (base) {
    let grainIce=clamp(8.*(e.a-.25),0.,1.);
    let coldPores=clamp(.29*(grainIce-.5)+.55*(glaze-.5),-.4,.4);
    let snow=vec3f(.65,.73,.82)*(.93+coldPores*.18);
    return vec4f(mix(orig.rgb*tint*(1.-.28*beading),snow,cap),orig.a);
  }
  let r=mix(orig.g*rough,.155+.083*glaze,.82*beading);
  return vec4f(orig.r,mix(r,.91,cap),orig.b*metal*(1.-cap),orig.a);
}`);
type Surface = T.MeshStandardMaterial;
type Mesh = T.Mesh<T.BufferGeometry, Surface>;
function nativeMap(t: T.Texture): t is T.Texture<{ width: number; height: number }> {
  return (
    !!t.image && typeof t.image === "object" && "width" in t.image && "height" in t.image &&
    typeof t.image.width === "number" && typeof t.image.height === "number" &&
    t.channel === 0 &&
    !t.flipY &&
    !t.isRenderTargetTexture &&
    t.offset.lengthSq() === 0 &&
    t.repeat.x === 1 &&
    t.repeat.y === 1 &&
    t.rotation === 0
  );
}
function size(mesh: Mesh) {
  const m = mesh.material,
    a = m.map,
    r = m.roughnessMap,
    g = mesh.geometry;
  if (
    m.transparent ||
    m.alphaTest > 0 ||
    m.vertexColors ||
    !a ||
    !r ||
    r !== m.metalnessMap ||
    !g.attributes.uv ||
    !g.attributes.normal ||
    !nativeMap(a) ||
    !nativeMap(r) ||
    a.colorSpace !== T.SRGBColorSpace ||
    r.colorSpace !== T.NoColorSpace
  )
    return;
  const w = Number(a.image?.width),
    h = Number(a.image?.height);
  if (!(w > 0 && h > 0 && w <= 4096 && h <= 4096 && r.image?.width === w && r.image?.height === h)) return;
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++)
    if (uv.getX(i) < -0.00001 || uv.getX(i) > 1.00001 || uv.getY(i) < -0.00001 || uv.getY(i) > 1.00001) return;
  return { w, h };
}

export class Deposits {
  private textures: T.Texture[] = [];
  private budget: number;
  report: { surfaces: number; texels: number; approximate: number } = { surfaces: 0, texels: 0, approximate: 0 };
  private jobs: { users: Mesh[]; w: number; h: number; film: T.Vector2 }[] = [];
  private gfx: T.WebGPURenderer;
  private reads: TextureReadback;
  constructor(gfx: T.WebGPURenderer, compact: boolean, reads: TextureReadback) {
    this.reads = reads;
    this.gfx = gfx;
    this.budget = (compact ? 5 : 32) * 1024 ** 2;
  }
  finish(group: T.Object3D, c: Climate, exposure: number) {
    if (!exposure || (!c.wet && !c.snow)) return;
    group.updateMatrixWorld(true);
    const ready = new Set<T.Material>();
    const meshes = new Map<Surface, Mesh[]>();
    const unsupported = new Set<Surface>();
    group.traverse((o) => {
      if (!(o instanceof T.Mesh)) return;
      for (const m of [o.material].flat()) {
        if (!(m instanceof T.MeshStandardMaterial)) continue;
        if (Array.isArray(o.material) || o instanceof T.InstancedMesh) unsupported.add(m);
        let list = meshes.get(m);
        if (!list) meshes.set(m, (list = []));
        list.push(o as Mesh);
      }
    });
    for (const [m, users] of meshes) {
      const info = unsupported.has(m) ? null : size(users[0]);
      if (!info || info.w * info.h > this.budget || users.some((u, i) => i > 0 && !size(u))) {
        this.report.approximate++;
        continue;
      }
      const { w, h } = info;
      this.jobs.push({ users, w, h, film: new T.Vector2(c.wet * exposure, c.snow * exposure) });
      ready.add(m);
      this.budget -= w * h;
      this.report.texels += w * h;
      this.report.surfaces++;
    }
    wetFinish(group, exposure * c.wet, ready);
  }
  async bakeAll() {
    // The pose, materials and climate above are from a synchronous snapshot.
    // Only isolated export copies can change while transfers are in flight.
    for (const { users, w, h, film } of this.jobs) {
      await this.reads.reserve(8 * w * h, 2);
      this.bake(users, w, h, film);
    }
    this.jobs.length = 0;
  }
  private bake(users: Mesh[], w: number, h: number, film: T.Vector2) {
    const r = this.gfx,
      prev = r.getRenderTarget(),
      alpha = r.getClearAlpha(),
      clear = r.getClearColor(new T.Color());
    const m = users[0].material;
    const coat = new T.RenderTarget(w, h, { depthBuffer: false });
    const out = new T.RenderTarget(w, h, { depthBuffer: false });
    const camera = new T.OrthographicCamera(-1, 1, 1, -1);
    const layers = new T.Scene();
    for (const actor of users) {
      const stage = new T.NodeMaterial();
      stage.setValues({
        side: T.DoubleSide, depthWrite: false, depthTest: false, toneMapped: false,
        blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneFactor, blendEquation: T.AddEquation,
      });
      const normalToWorld = uniform(new T.Matrix3().getNormalMatrix(actor.matrixWorld));
      const scale = uniform(new T.Vector3().setFromMatrixScale(actor.matrixWorld));
      const { cap, beading, glaze, grainIce } = weatherFactors(
        varying(positionGeometry.mul(scale)), varying(normalToWorld.mul(normalGeometry).normalize().y), uniform(film),
      );
      stage.vertexNode = vec4(uv().mul(vec2(2, -2)).add(vec2(-1, 1)), 0, 1);
      stage.fragmentNode = vec4(cap, beading, glaze, grainIce.mul(.125).add(.25));
      const mesh = new T.Mesh(actor.geometry, stage);
      mesh.frustumCulled = false;
      layers.add(mesh);
    }
    const pass = (t: T.Texture, base: boolean) => {
      const shader = new T.NodeMaterial();
      shader.setValues({ toneMapped: false, depthTest: false, depthWrite: false, blending: T.NoBlending });
      const result = transfer(texture(t), texture(coat.texture), screenCoordinate, uniform(m.color),
        m.roughness, m.metalness, uniform(base)) as T.Node<"vec4">;
      shader.fragmentNode = base ? vec4(sRGBTransferOETF(result.rgb) as T.Node<"vec3">, result.a) : result;
      r.setRenderTarget(out);
      const raw = new Uint8Array(w * h * 4);
      try {
        new T.QuadMesh(shader).render(r);
        this.reads.read(out, raw);
      } finally {
        shader.dispose();
      }
      const baked = new T.DataTexture(raw, w, h);
      baked.name = t.name;
      baked.colorSpace = t.colorSpace;
      baked.magFilter = t.magFilter;
      baked.minFilter = t.minFilter;
      baked.wrapS = t.wrapS;
      baked.wrapT = t.wrapT;
      baked.generateMipmaps = true;
      baked.needsUpdate = true;
      this.textures.push(baked);
      return baked;
    };
    try {
      r.setClearColor(0, 0);
      r.setRenderTarget(coat);
      r.render(layers, camera);
      const ao = m.aoMap === m.roughnessMap;
      const base = pass(m.map!, true),
        orm = pass(m.roughnessMap!, false);
      m.map = base;
      m.color.setScalar(1);
      m.roughnessMap = m.metalnessMap = orm;
      if (ao) m.aoMap = orm;
      m.roughness = m.metalness = 1;
    } finally {
      r.setClearColor(clear, alpha);
      r.setRenderTarget(prev);
      for (const mesh of layers.children) (mesh as T.Mesh<T.BufferGeometry, T.NodeMaterial>).material.dispose();
      coat.dispose();
      out.dispose();
    }
  }
  dispose() {
    for (const t of this.textures) t.dispose();
    this.textures = [];
  }
}
