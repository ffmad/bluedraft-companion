import * as T from "three/webgpu";
import { abs, dot, float, mix, modelViewMatrix, normalViewGeometry, vec4, positionGeometry, positionViewDirection, uniform, vec3, uv, wgsl, wgslFn } from "three/tsl";
import { shaderPlan, shaderGain, surfaceHint, type Hint, type Settings, type ShaderId } from "@bluedraft/brain/shaders.mjs";

// In model metres, before articulation. Use derivatives to extinguish subpixel
// detail rather than letting individual grains sparkle as the lens pulls out.
const hash = wgsl(`
fn bdGrain(cell: vec3f) -> f32 {
  var q = fract(cell * vec3f(.1031,.1030,.0973));
  q += dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}`);
export const finishNoise = wgsl(`
fn bdBody(p: vec3f) -> f32 {
  let a = floor(p);
  let f = fract(p);
  let u = f*f*(3.-2.*f);
  let dy = vec3f(0.,1.,0.);
  let dx = vec3f(1.,0.,0.);
  let dz = vec3f(0.,0.,1.);
  return mix(mix(mix(bdGrain(a),bdGrain(a+dx),u.x),
                 mix(bdGrain(a+dy),bdGrain(a+dx+dy),u.x),u.y),
             mix(mix(bdGrain(a+dz),bdGrain(a+dx+dz),u.x),
                 mix(bdGrain(a+dy+dz),bdGrain(a+dx+dy+dz),u.x),u.y),u.z) - .5;
}`, [hash]);

// Return albedo multiplier, roughness delta and diffuse grazing lift.
// Only the chosen graph is compiled. No UV dependence or texture replacement.
const fired = wgslFn(`
fn bdGlaze(p: vec3f, footprint: f32, rim: f32) -> vec3f {
  let body = bdBody(p*140.);
  let glaze = bdBody(p*640.) * (1.-smoothstep(.0006,.002,footprint));
  let micro = bdBody(p*2100.) * (1.-smoothstep(.0002,.00075,footprint));
  let fleck = smoothstep(.21,.39,micro+.095*body);
  let band = sin(p.y*1220.+body*1.3)*(1.-smoothstep(.001,.0038,footprint));
  return vec3f(1.10+.14*body+.085*glaze-.29*fleck+.016*band,
               -.046+.073*body+.11*glaze+.14*micro+.015*band,.17*rim);
}`, [finishNoise]);
const milk = wgslFn(`
fn bdFoam(p: vec3f, footprint: f32, rim: f32) -> vec3f {
  // Two scales of entrained air. The original art remains the pigment.
  var grain = 0.;
  var glint = 0.;
  for (var j=0; j<2; j++) {
    let freq = select(560.,1340.,j==1);
    let q = p.xz*freq;
    let cell = floor(q);
    let seed = bdGrain(vec3f(cell,5.));
    let c = vec2f(.25+.5*bdGrain(vec3f(cell,1.)),.25+.5*bdGrain(vec3f(cell,2.)));
    let delta = fract(q)-c;
    let r = .065+.164*seed;
    let width = max(.035,footprint*freq*.62);
    let visible = (1.-smoothstep(.14,.56,width))*smoothstep(.26,.84,seed);
    let dist = length(delta);
    grain += visible*(1.-smoothstep(r-width,r+width,dist));
    glint += visible*(1.-smoothstep(.0,r*.42+width,length(delta+vec2f(.34,.46)*r)));
  }
  let film = bdBody(p*1820.)*(1.-smoothstep(.0002,.0009,footprint));
  return vec3f(1.+.14*film-.25*grain+.29*glint,.045+.18*film-.13*glint,.04*rim);
}`, [finishNoise]);
const pile = wgslFn(`
fn bdNap(p: vec3f, footprint: f32, rim: f32) -> vec3f {
  let pile = bdBody(p*vec3f(68.,26.,74.));
  let fibre = bdBody(p*vec3f(1400.,300.,1100.))*(1.-smoothstep(.00026,.0018,footprint));
  return vec3f(1.15+.42*pile+.47*fibre+.5*rim, .08*fibre, rim*(.57+.24*pile));
}`, [finishNoise]);
const grain = wgslFn(`
fn bdBrushed(p: vec3f, footprint: f32, rim: f32) -> vec3f {
  let fine = bdBody(p*vec3f(340.,2600.,340.)) * (1.-smoothstep(.00014,.00075,footprint));
  let micro = bdBody(p*vec3f(720.,5200.,720.)) * (1.-smoothstep(.00007,.00038,footprint));
  let brush = fine * .68 + micro * .32;
  let satin = bdBody(p*115.) * (1.-smoothstep(.0008,.003,footprint));
  return vec3f(1.+brush*.055, brush*.13+.024*satin, .024*rim);
}`, [finishNoise]);
const mineral = wgslFn(`
fn bdStone(p: vec3f, footprint: f32, rim: f32) -> vec3f {
  let polish = bdBody(p*36.);
  let vein = bdBody(p*733.) * (1.-smoothstep(.00045,.0024,footprint));
  return vec3f(1.+vein*.14, clamp(-.037+.079*polish+.14*vein,-.11,.08),.033*rim);
}`, [finishNoise]);
// A cut through a three-dimensional growth field. The long axis is Z.
// Periodic rings are band-limited independently from the broader grain.
const timber = wgslFn(`
fn bdTimber(p: vec3f, footprint: f32, rim: f32) -> vec3f {
  let broad = bdBody(p * vec3f(12.,7.,1.8));
  let warp = bdBody(p * vec3f(20.,24.,3.));
  let grain = bdBody(p * vec3f(182.,95.,8.));
  let pores = bdBody(p * vec3f(580.,354.,31.));
  let centre = p.xy + vec2f(0.045*warp, 0.095 + 0.026*broad);
  let ring = length(centre) * 592. + warp*3.8 + grain;
  let late = pow(0.5 + 0.5*sin(ring), 4.) * (1.-smoothstep(.002,.008,footprint));
  let pore = max(0.,pores-.10) * (1.-smoothstep(.0007,.003,footprint));
  let fibre = grain*(1.-smoothstep(.003,.012,footprint));
  let shade = -.05 + .44*broad + .37*fibre - .35*late - .66*pore;
  return vec3f(1.+shade, -.18 + shade*.22+.43*pore, .016*rim);
}`,[finishNoise]);
const finishes = { timber, glaze: fired, foam: milk, nap: pile, metal: grain, stone: mineral };
const footprint = wgslFn(`fn bdWidth(p: vec3f) -> f32 {return max(length(dpdx(p)),length(dpdy(p)));}`);

export type SurfaceMetadata = {
  material?: string;
  part?: string;
  effect?: string;
  metalness?: number;
};

const GENERIC_BAKED_RE = /^baked(?:[_\s-]*pbr)?$/i;
export function isGenericBakedMaterialName(name?: string | null): boolean {
  const clean = String(name ?? "").trim();
  return !clean || GENERIC_BAKED_RE.test(clean);
}

function isOpticalMaterial(src: T.Material): boolean {
  const pbr = src as T.MeshStandardMaterial;
  return Boolean(
    src.transparent || src.alphaTest > 0 || pbr.alphaMap ||
    (src as T.MeshPhysicalMaterial).transmission > 0 || pbr.emissiveMap ||
    (pbr.emissiveIntensity > 0 && pbr.emissive?.getHex() !== 0)
  );
}

// Route a baked PBR atlas by exact node ID, never by fuzzy matches, parent names,
// raw/clay/unnamed materials, optical layers, capture atlases, or authored extras.
export function surfaceResolver(hints?: Record<string,string>) {
  if (!hints) return;
  return (mesh:T.Mesh, material:T.Material): SurfaceMetadata | undefined => {
    const cleanName = String(material.name ?? "").trim();
    if (!GENERIC_BAKED_RE.test(cleanName)) return;
    if (!(material as T.MeshStandardMaterial).isMeshStandardMaterial || "isNodeMaterial" in material) return;
    const pbr = material as T.MeshStandardMaterial;
    if (!pbr.map || (!pbr.roughnessMap && !pbr.metalnessMap)) return;
    if (isOpticalMaterial(material)) return;
    if (material.userData.bdFur || material.userData.bdFurCard) return;
    if (material.userData.roughness === "inferred") return;
    if (material.userData.bluedraftShader != null || mesh.userData.bluedraftShader != null) return;
    if (!Object.hasOwn(hints, mesh.name)) return;
    const effect = hints[mesh.name];
    if (typeof effect !== "string" || !Object.hasOwn(finishes, effect)) return;
    return { effect };
  };
}

export function materialHint(mesh:T.Mesh, src:T.Material, meta?:SurfaceMetadata):Hint {
    const pbr = src as T.MeshStandardMaterial;
    // Only an explicit tag may opt a transmissive, emissive or cutout
    // material into a surface finish. Preserve authored optical layers.
    const optical = isOpticalMaterial(src);
    const explicit = src.userData.bluedraftShader ?? mesh.userData.bluedraftShader;
    const generic = isGenericBakedMaterialName(src.name);
    return {
      material: generic ? (meta?.material || undefined) : src.name,
      part: meta?.part || mesh.name,
      effect: explicit ?? (optical ? "off" : meta?.effect),
      projected: !!(pbr.roughnessMap && pbr.map && src.userData.roughness === "inferred" &&
        Number.isFinite(src.userData.frontEnd) && Number.isFinite(src.userData.sideStart)),
      metalness: pbr.metalnessMap
        ? (generic && Number.isFinite(meta?.metalness) ? meta!.metalness : undefined)
        : pbr.metalness,
    };
}

export class FinishLibrary {
  private readonly signals: Hint[] = [];
  private readonly levels = new Map<ShaderId, ReturnType<typeof makeGain>>();
  private readonly scene: {emitter?:boolean; aperture?:boolean};
  constructor(scene: {emitter?:boolean; aperture?:boolean} = {}) { this.scene = scene; }
  get plan() { return shaderPlan({ materials:this.signals, ...this.scene }); }
  level(id:ShaderId) {
    let g = this.levels.get(id);
    if (!g) { g = makeGain(id); this.levels.set(id,g); }
    return g;
  }
  apply(settings:Settings) {
    for (const [id,g] of this.levels) g.value = shaderGain(settings,id);
  }
  record(hint: Hint) {
    if (surfaceHint(hint)) this.signals.push(hint);
  }
  // Presentational geometry can supply its own material space. This lets
  // a batch preserve metre-scale detail regardless of its scene transform.
  finish(hint: Hint, mat: T.MeshStandardNodeMaterial, metres:T.Node<"vec3">, reveal:T.Node<"float">) {
    const id = surfaceHint(hint);
    if (!id || !Object.hasOwn(finishes,id)) return;
    this.signals.push(hint);
    const f = finishes[id as keyof typeof finishes];
    const strength = this.level(id).mul(reveal);
    const rim = float(1).sub(abs(dot(normalViewGeometry,positionViewDirection))).saturate().pow(2.4);
    // Tilt the grazing lobe with the nap. The pile axis follows the part
    // through rotations, instead of sliding with a camera-space gradient.
    let grazing = rim;
    if (id === "nap") {
      const up = modelViewMatrix.mul(vec4(0,1,0,0)).xyz.normalize();
      const n = normalViewGeometry;
      const tangent = up.sub(n.mul(dot(up,n)));
      const tilt = dot(tangent,positionViewDirection);
      grazing = rim.mul(tilt.mul(.56).add(.91)).add(tilt.abs().pow(3).mul(.12));
    }
    const data = (f(metres,footprint(metres),grazing) as T.Node<"vec3">).toVar();
    const base = mat.colorNode as T.Node<"vec3">;
    const rough = mat.roughnessNode as T.Node<"float">;
    const tint = id === "nap" ? vec3(.4,.55,.84) : vec3(1,.92,.8);
    mat.colorNode = mix(base,base.mul(data.x).add(tint.mul(data.z)),strength);
    mat.roughnessNode = mix(rough, rough.add(data.y).clamp(.065,1),strength);
  }
  attach(mesh:T.Mesh, src:T.Material, mat:T.MeshStandardNodeMaterial, reveal:T.Node<"float">, meta?:SurfaceMetadata) {
    const pbr = src as T.MeshStandardMaterial;
    const hint = materialHint(mesh,src,meta);
    const id = surfaceHint(hint);
    if (id === "response" && hint.projected) {
      this.signals.push(hint);
      // BlueDraft's capture atlas separates supported front/side charts
      // from the invented rear. Keep inferred pixels at their authored finish.
      const u = uv(pbr.roughnessMap!.channel).x;
      const a = Math.max(0, Math.min(1,src.userData.frontEnd));
      const b = Math.max(a, Math.min(1,src.userData.sideStart));
      const known = u.lessThan(a).or(u.greaterThanEqual(b));
      const amount = this.level(id).mul(reveal).mul(float(known));
      const rough = mat.roughnessNode as T.Node<"float">;
      const reflected = float(1).sub(rough);
      mat.roughnessNode = mix(rough,rough.sub(reflected.mul(rough).mul(.84)).max(.095),amount);
      return;
    }
    this.finish(hint,mat,positionGeometry,reveal);
  }
}
function makeGain(id:ShaderId) { return uniform(shaderGain(undefined,id)); }
