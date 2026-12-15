import * as THREE from "three";
import {
  MeshPhysicalNodeMaterial,
  type Node,
  type UniformNode,
  MeshStandardNodeMaterial,
  PhysicalLightingModel,
} from "three/webgpu";
import {
  BRDF_GGX,
  BRDF_Lambert,
  Fn,
  abs,
  attribute,
  clamp,
  cross,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  float,
  length,
  log2,
  materialColor,
  materialNormal,
  materialOpacity,
  materialRoughness,
  max,
  min,
  mix,
  normalView,
  normalViewGeometry,
  normalize,
  positionViewDirection,
  pow,
  roughness,
  saturate,
  select,
  smoothstep,
  specularColor,
  tangentView,
  bitangentView,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";

export interface BdFurExtras {
  version?: number;
  profile?: string;
  tile?: string;
  tileMM?: number;
  normalStrength?: number;
  colorStrength?: number;
  roughnessStrength?: number;
  specPrimary?: number;
  specSecondary?: number;
  iridescence?: number;
  rimBacklight?: number;
}

export interface BdFurCardExtras {
  version?: number;
  coverageMipScale?: number;
  rimBacklight?: number;
}

interface FurUniforms {
  uBdFurNormalStr: UniformNode<"float">;
  uBdFurColorStr: UniformNode<"float">;
  uBdFurRoughStr: UniformNode<"float">;
  uBdFurSpecPrimary: UniformNode<"float">;
  uBdFurSpecSecondary: UniformNode<"float">;
  uBdFurIridescence: UniformNode<"float">;
  uBdFurRimBacklight: UniformNode<"float">;
  uBdFurDesktopTier: UniformNode<"float">;
}

interface FurCardUniforms {
  uBdCardMipScale: UniformNode<"float">;
  uBdCardRimBacklight: UniformNode<"float">;
}

const SKIP_COPY_KEYS = new Set([
  "id",
  "uuid",
  "type",
  "version",
  "isMaterial",
  "isMeshStandardMaterial",
  "isMeshPhysicalMaterial",
  "isNodeMaterial",
  "isMeshStandardNodeMaterial",
  "isMeshPhysicalNodeMaterial",
  "onBeforeCompile",
  "customProgramCacheKey",
  "defines",
]);

/**
 * Safely copy all PBR properties from a standard `MeshStandardMaterial` / `MeshPhysicalMaterial`
 * onto a TSL `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` (or return it as-is if
 * already a `NodeMaterial`).
 */
export function upgradeStandardToNodeMaterial(
  mat: THREE.Material,
  target?: MeshStandardNodeMaterial
): MeshStandardNodeMaterial {
  if (!target && (mat as any).isNodeMaterial) {
    return mat as MeshStandardNodeMaterial;
  }
  const isPhys = Boolean((mat as any).isMeshPhysicalMaterial || (mat as any).isMeshPhysicalNodeMaterial);
  const dst = target ?? (isPhys ? new MeshPhysicalNodeMaterial() : new MeshStandardNodeMaterial());

  const src = mat as Record<string, any>;
  const dstAny = dst as Record<string, any>;
  for (const key of Object.keys(src)) {
    if (SKIP_COPY_KEYS.has(key)) continue;
    if (key.endsWith("Node") && src[key] == null) continue;
    const val = src[key];
    if (val === undefined) continue;
    if (key === "userData" && val && typeof val === "object") {
      dstAny.userData = { ...val };
      continue;
    }
    if (val instanceof THREE.Color) {
      if (dstAny[key] instanceof THREE.Color) dstAny[key].copy(val);
      else dstAny[key] = val.clone();
      continue;
    }
    if (val instanceof THREE.Vector2 || val instanceof THREE.Vector3) {
      if (dstAny[key] && typeof dstAny[key].copy === "function") dstAny[key].copy(val);
      else dstAny[key] = val.clone();
      continue;
    }
    if (Array.isArray(val)) {
      dstAny[key] = val.slice();
      continue;
    }
    try {
      dstAny[key] = val;
    } catch {
      // Ignore read-only getters on NodeMaterial subclasses
    }
  }
  return dst;
}

// The r187 declarations erase the result type of the BSDF helpers and bitangent.
// All three produce RGB or view-space vectors in the shader.
const lambert = () => BRDF_Lambert({ diffuseColor: diffuseColor.rgb }) as unknown as Node<"vec3">;
const ggx = (lightDirection: Node<"vec3">) => BRDF_GGX({
  lightDirection, f0: specularColor, f90: float(1), roughness,
}) as unknown as Node<"vec3">;

class BdFurCardLightingModel extends PhysicalLightingModel {
  private uRimBacklight: UniformNode<"float">;

  constructor(uRimBacklight: UniformNode<"float">) {
    super(false, false, false, false, false, false);
    this.uRimBacklight = uRimBacklight;
  }

  direct({ lightDirection, lightColor, reflectedLight }: any) {
    const N = normalView;
    const V = positionViewDirection;
    const dotNL = N.dot(lightDirection).clamp();
    const irradiance = dotNL.mul(lightColor);

    const bdWrap = saturate(N.dot(lightDirection).add(0.28).div(1.28));
    const bdWrapIrr = lightColor.mul(bdWrap);
    reflectedLight.directDiffuse.addAssign(
      mix(irradiance, bdWrapIrr, 0.35).mul(lambert())
    );

    const bdCNdotV = saturate(abs(N.dot(V)));
    const bdCRim = pow(float(1.0).sub(bdCNdotV), 2.4);
    const bdCBack = pow(saturate(N.negate().dot(lightDirection).mul(0.55).add(0.45)), 1.5);
    reflectedLight.directDiffuse.addAssign(
      lightColor
        .mul(bdCRim.mul(bdCBack).mul(this.uRimBacklight))
        .mul(diffuseColor.rgb.mul(1.15).add(vec3(0.06, 0.05, 0.04)))
    );

    reflectedLight.directSpecular.addAssign(
      irradiance.mul(
        ggx(lightDirection)
      )
    );
  }
}

interface FurLightingContextNodes {
  groomViewNode: any;
  furMaskNode: any;
  furLodNode: any;
  detValNode: any;
  uniforms: FurUniforms;
}

class BdFurLightingModel extends PhysicalLightingModel {
  private ctx: FurLightingContextNodes;

  constructor(ctx: FurLightingContextNodes, opts: { clearcoat?: boolean; sheen?: boolean; iridescence?: boolean }) {
    super(Boolean(opts.clearcoat), Boolean(opts.sheen), Boolean(opts.iridescence), false, false, false);
    this.ctx = ctx;
  }

  direct({ lightDirection, lightColor, reflectedLight }: any) {
    const N = normalView;
    const V = positionViewDirection;
    const dotNL = N.dot(lightDirection).clamp();
    const irradiance = dotNL.mul(lightColor);
    const { groomViewNode, furMaskNode, furLodNode, detValNode, uniforms } = this.ctx;

    const bdGgxSpec = ggx(lightDirection);

    const bdH = normalize(lightDirection.add(V));
    const bdShiftNoise = detValNode.b.sub(0.5).mul(0.08).mul(furLodNode);
    const bdT1 = normalize(groomViewNode.add(N.mul(float(0.065).add(bdShiftNoise))));
    const bdDotT1H = clamp(dot(bdT1, bdH), -1.0, 1.0);
    const bdLobe1 = pow(max(float(1.0).sub(bdDotT1H.mul(bdDotT1H)), 0.0), 26.0);
    const bdHairPrimary = vec3(0.98, 0.94, 0.88).mul(bdLobe1.mul(uniforms.uBdFurSpecPrimary));

    // Secondary lobe + iridescent feather sheen (evaluated cleanly via branchless weight!)
    const bdT2 = normalize(groomViewNode.sub(N.mul(float(0.12).sub(bdShiftNoise))));
    const bdDotT2H = clamp(dot(bdT2, bdH), -1.0, 1.0);
    const bdLobe2 = pow(max(float(1.0).sub(bdDotT2H.mul(bdDotT2H)), 0.0), 8.5);
    const pigNorm = normalize(diffuseColor.rgb.add(vec3(0.08, 0.08, 0.08)));
    const baseTint2 = mix(vec3(0.95, 0.72, 0.46), pigNorm, 0.65);
    const angleShift = saturate(float(1.0).sub(abs(dot(N, V))));
    const iridTint = mix(vec3(0.22, 0.68, 1.0), vec3(0.48, 0.94, 0.82), angleShift);
    const blueBias = smoothstep(
      0.04,
      0.24,
      diffuseColor.b.sub(diffuseColor.r.add(diffuseColor.g).mul(0.5))
    );
    const bdTint2 = mix(
      baseTint2,
      iridTint,
      uniforms.uBdFurIridescence.mul(float(0.35).add(blueBias.mul(0.65)))
    );
    const secEnable = max(uniforms.uBdFurDesktopTier, smoothstep(0.005, 0.02, uniforms.uBdFurIridescence));
    const bdHairSecondary = bdTint2
      .mul(bdLobe2)
      .mul(uniforms.uBdFurSpecSecondary.add(uniforms.uBdFurIridescence.mul(0.24)))
      .mul(secEnable);
    const bdHairSpec = bdHairPrimary.add(bdHairSecondary);

    const bdNdotV = saturate(dot(N, V));
    const bdRim = pow(float(1.0).sub(bdNdotV), 3.2);
    const bdBack = pow(saturate(dot(N.negate(), lightDirection).mul(0.58).add(0.42)), 1.6);
    const bdBackScat = lightColor
      .mul(bdRim.mul(bdBack).mul(uniforms.uBdFurRimBacklight).mul(furMaskNode))
      .mul(diffuseColor.rgb.mul(1.15).add(vec3(0.14, 0.11, 0.08)));

    const bdStrandShade = float(1.0).add(detValNode.b.sub(0.5).mul(0.26).mul(furMaskNode).mul(furLodNode));
    const baseDiffuse = irradiance.mul(lambert());
    reflectedLight.directDiffuse.addAssign(
      baseDiffuse.mul(mix(float(1.0), bdStrandShade, furMaskNode.mul(0.55)))
    );
    reflectedLight.directSpecular.addAssign(
      irradiance
        .mul(mix(bdGgxSpec, bdGgxSpec.mul(0.5).add(bdHairSpec.mul(0.38)), furMaskNode))
        .add(bdBackScat)
    );
  }
}

const tileCache = new Map<string, THREE.DataTexture>();

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically synthesize a seamless toroidal 512x512 linear bio-surface micro-detail texture
 * representing a physical tile (e.g., 16x16 mm -> 32 texels/mm — 9.3x finer than a 2K coat atlas!).
 * Supported profiles/tiles:
 *   - "short01"    : domestic shorthair fur (cat, shorthair dog, horse)
 *   - "long01"     : longer flowing guard-coat locks (fox, retriever, mane)
 *   - "feathers01" : overlapping imbricated contour feathers with central rachis & angled micro-barbs (birds)
 *   - "scales01"   : imbricated diamond keratin/fish scales with crisp edge ridges
 *   - "skin01"     : organic micro-pore dermal texture
 * Channels:
 *   R = signed cross-flow slope (+u across strands/barbs)
 *   G = signed along-flow slope (+v root-to-tip)
 *   B = signed pigment / structural ridge variation
 *   A = signed roughness / inter-element valley micro-AO
 */
export function getSharedMicroFurTile(tileId = "short01"): THREE.DataTexture {
  const cached = tileCache.get(tileId);
  if (cached) return cached;

  const res = 512;
  const N = res * res;
  const rng = mulberry32(
    tileId === "short01"
      ? 1082026
      : tileId === "feathers01"
        ? 4092026
        : tileId === "long01"
          ? 2082026
          : tileId === "scales01"
            ? 5092026
            : 6092026
  );

  const height = new Float32Array(N);
  const pigment = new Float32Array(N);
  const roughOcc = new Float32Array(N);
  roughOcc.fill(-0.35);

  const mod = (v: number, m: number) => ((v % m) + m) % m;

  if (tileId === "feathers01") {
    // Imbricated contour feather shingle lattice (6 cols x 5 staggered rows across 1 tile) + fine V-angled barbs!
    const cols = 6;
    const rows = 5;
    const cellW = res / cols;
    const cellH = res / rows;
    height.fill(0.05);
    roughOcc.fill(0.45);
    for (let ry = -1; ry <= rows; ry++) {
      for (let cx = -1; cx <= cols; cx++) {
        const stag = (mod(ry, 2) === 1 ? 0.5 : 0.0) * cellW;
        const fx = (cx + 0.5) * cellW + stag + (rng() - 0.5) * cellW * 0.14;
        const fy = ry * cellH + (rng() - 0.5) * cellH * 0.10;
        const fHalfW = cellW * (0.56 + (rng() - 0.5) * 0.08);
        const fLen = cellH * (1.42 + (rng() - 0.5) * 0.10);
        const tilt = (rng() - 0.5) * 0.09;
        const fPig = (rng() * 2 - 1) * 0.52;
        const barbFreq = 0.85 + rng() * 0.30;
        const layerBias = (ry + 2) * 0.14; // lower overlapping feathers rise cleanly above upper roots!

        const xMin = Math.floor(fx - fHalfW - 4);
        const xMax = Math.ceil(fx + fHalfW + 4);
        const yMin = Math.floor(fy - 2);
        const yMax = Math.ceil(fy + fLen + 4);
        for (let py = yMin; py <= yMax; py++) {
          const dy = py - fy;
          const v = dy / fLen; // 0 = concealed root, 1 = rounded feather tip
          if (v < 0 || v > 1.0) continue;
          // Natural teardrop contour feather silhouette: widens smoothly, rounds at tip
          const widthEnv = Math.sin(Math.pow(v, 0.72) * Math.PI);
          const halfWAtV = fHalfW * (0.28 + 0.76 * widthEnv);
          const rootFade = v < 0.12 ? v / 0.12 : 1.0;
          const tipRound = v > 0.84 ? Math.max(0, 1.0 - (v - 0.84) / 0.16) : 1.0;

          const iy = mod(py, res);
          const rowOff = iy * res;
          const centerShift = dy * tilt;

          for (let px = xMin; px <= xMax; px++) {
            const dx = px - (fx + centerShift);
            const u = dx / Math.max(halfWAtV, 1.0);
            const au = Math.abs(u);
            if (au > 1.05) continue;

            // Fine V-shaped barbs radiating outward at ~32 deg from the central rachis shaft!
            const barbPhase = (dy - Math.abs(dx) * 0.62) * barbFreq;
            const barbWave = 0.5 + 0.5 * Math.sin(barbPhase);
            const barbMicro = 0.5 + 0.5 * Math.sin(barbPhase * 2.15 + 1.3);
            const rachis = Math.exp(-Math.pow(dx / 1.85, 2) * 2.2) * (1.0 - v * 0.75);
            const edgeSoft = au > 0.82 ? Math.max(0, 1.0 - (au - 0.82) / 0.23) : 1.0;
            // Subtle barb splitting notches along the outer vane rim
            const notch = au > 0.76 ? 0.78 + 0.22 * barbWave : 1.0;
            const domShape = Math.sqrt(Math.max(1.0 - Math.min(au, 1.0) * Math.min(au, 1.0), 0.0));
            const hVal =
              (layerBias +
                (0.32 + 0.34 * domShape + 0.18 * barbWave + 0.08 * barbMicro + 0.22 * rachis) *
                  rootFade *
                  (0.25 + 0.75 * tipRound)) *
              edgeSoft *
              notch;

            const idx = rowOff + mod(px, res);
            if (hVal > height[idx]) {
              height[idx] = hVal;
              // Pigment: slight central sheen + brighter feather tip edge + subtle barb variation
              const pVal =
                fPig * 0.55 +
                (v - 0.5) * 0.42 +
                (barbWave - 0.5) * 0.45 +
                rachis * 0.28 -
                (1.0 - edgeSoft) * 0.45;
              pigment[idx] = pVal;
              // Roughness/valley AO: valleys between feather edges & barbs are rougher/darker, vane crowns silkier
              roughOcc[idx] = 0.48 - 0.72 * domShape * edgeSoft - 0.22 * barbWave;
            }
          }
        }
      }
    }
  } else if (tileId === "scales01") {
    const cols = 8;
    const rows = 8;
    const cw = res / cols;
    const ch = res / rows;
    for (let y = 0; y < res; y++) {
      const rowOff = y * res;
      for (let x = 0; x < res; x++) {
        const fy = y / ch;
        const ri = Math.floor(fy);
        const fx = x / cw + (ri % 2 === 1 ? 0.5 : 0.0);
        const lx = (fx - Math.floor(fx)) * 2 - 1;
        const ly = fy - ri;
        const r = Math.hypot(lx * 0.92, (ly - 0.25) * 1.15);
        const dome = Math.max(0, 1.0 - r * r);
        const rim = Math.exp(-Math.pow((r - 0.88) / 0.09, 2));
        height[rowOff + x] = dome * 0.85 + rim * 0.15;
        pigment[rowOff + x] = (dome - 0.45) * 1.1 + rim * 0.35;
        roughOcc[rowOff + x] = 0.5 - dome * 0.85;
      }
    }
  } else if (tileId === "skin01") {
    const twoPiOverRes = (2 * Math.PI) / res;
    for (let y = 0; y < res; y++) {
      const ay = y * twoPiOverRes;
      const rowOff = y * res;
      for (let x = 0; x < res; x++) {
        const ax = x * twoPiOverRes;
        const cell =
          Math.sin(ax * 14 + Math.cos(ay * 11)) * Math.cos(ay * 15 - Math.sin(ax * 13)) * 0.45 +
          Math.sin(ax * 29 - ay * 23) * 0.28 +
          Math.cos(ax * 43 + ay * 37) * 0.18;
        height[rowOff + x] = 0.5 + 0.38 * cell;
        pigment[rowOff + x] = cell * 0.6;
        roughOcc[rowOff + x] = -cell * 0.5;
      }
    }
  } else {
    // Fur profiles: "short01" (shorthair mammal) or "long01" (longer flowing coat)
    const isLong = tileId === "long01";
    const clumpAng = new Float32Array(N);
    const twoPiOverRes = (2 * Math.PI) / res;
    for (let y = 0; y < res; y++) {
      const ay = y * twoPiOverRes;
      const rowOff = y * res;
      for (let x = 0; x < res; x++) {
        const ax = x * twoPiOverRes;
        clumpAng[rowOff + x] =
          (isLong ? 0.14 : 0.095) * Math.sin(2 * ax + ay + 0.4) +
          (isLong ? 0.095 : 0.065) * Math.cos(3 * ax - 2 * ay + 1.7) +
          0.045 * Math.sin(5 * ax + 2 * ay + 2.9);
      }
    }

    // 3 hierarchical hair populations: soft locks -> crisp primary shafts -> glistening guard hairs
    const layers: Array<[number, number, number, number, number, number, number, number, number, number, number]> = isLong
      ? [
          [220, 11.0, 21.0, 210, 340, 0.28, 0.42, 0.06, -0.38, 0.30, 0.00],
          [2800, 1.85, 3.3, 130, 240, 0.56, 0.90, 0.13, -0.72, 0.68, 0.16],
          [1250, 1.30, 2.2, 180, 310, 0.78, 1.04, 0.16, -0.40, 0.96, 0.34],
        ]
      : [
          [260, 8.5, 16.0, 120, 210, 0.25, 0.38, 0.05, -0.35, 0.28, 0.00],
          [3400, 1.55, 2.75, 60, 138, 0.56, 0.90, 0.11, -0.70, 0.68, 0.16],
          [1400, 1.15, 1.95, 105, 195, 0.78, 1.04, 0.14, -0.38, 0.96, 0.34],
        ];

    for (const [count, w0, w1, l0, l1, a0, a1, jit, pLo, pHi, dBias] of layers) {
      for (let k = 0; k < count; k++) {
        const x0 = rng() * res;
        const y0 = rng() * res;
        const wk = w0 + rng() * (w1 - w0);
        const lk = l0 + rng() * (l1 - l0);
        const ak = a0 + rng() * (a1 - a0);
        const ck = (rng() * 2 - 1) * (isLong ? 0.22 : 0.14);
        const pk = pLo + rng() * (pHi - pLo);

        const ix0 = mod(Math.floor(x0), res);
        const iy0 = mod(Math.floor(y0), res);
        const ang0 = clumpAng[iy0 * res + ix0] + (rng() * 2 - 1) * jit;

        const nSteps = Math.max(44, Math.floor(lk * 1.9));
        const stepLen = lk / nSteps;
        const rad = Math.max(2, Math.ceil(wk * 1.5));

        let cx = x0;
        let cy = y0;
        for (let s = 0; s < nSteps; s++) {
          const t = s / Math.max(nSteps - 1, 1);
          const angT = ang0 + ck * (t - 0.35);
          cx += Math.sin(angT) * stepLen;
          cy += Math.cos(angT) * stepLen;

          const rootRamp = t < 0.14 ? t / 0.14 : 1.0;
          const tipPow = Math.pow(Math.max(1.0 - t, 0.0), 0.58);
          const taperW = Math.max(
            0.55,
            wk * (0.72 + 0.38 * Math.sin(Math.min(t * 2.4, Math.PI * 0.5))) * (tipPow + 0.12)
          );
          const profH = ak * rootRamp * tipPow + dBias * 0.45;
          const profP = pk + 0.28 * (t - 0.42);
          const invW = 1.0 / taperW;
          const rRamp = t < 0.2 ? t / 0.2 : 1.0;

          const xiC = Math.round(cx);
          const yiC = mod(Math.round(cy), res);
          const rowOff = yiC * res;

          for (let ox = -rad; ox <= rad; ox++) {
            const dx = xiC + ox - cx;
            const u = dx * invW;
            const gauss = Math.exp(-u * u * 1.65);
            const hVal = profH * gauss;
            const idx = rowOff + mod(xiC + ox, res);
            const curH = height[idx];
            if (hVal > curH) {
              const wNew = Math.max(0.72, Math.min(1.0, (hVal - curH + 0.06) / 0.12));
              height[idx] = hVal;
              pigment[idx] = pigment[idx] * (1.0 - wNew) + profP * wNew;
              const rVal = (0.45 - 0.95 * gauss) * rRamp;
              roughOcc[idx] = roughOcc[idx] * (1.0 - wNew) + rVal * wNew;
            }
          }
        }
      }
    }
  }

  // Light periodic 3x3 smoothing pass [0.12, 0.76, 0.12] to eliminate 1px stairs while preserving razor-sharp strands
  const smooth3x3 = (src: Float32Array): Float32Array => {
    const tmp = new Float32Array(N);
    const out = new Float32Array(N);
    for (let y = 0; y < res; y++) {
      const r = y * res;
      for (let x = 0; x < res; x++) {
        const xm = x === 0 ? res - 1 : x - 1;
        const xp = x === res - 1 ? 0 : x + 1;
        tmp[r + x] = 0.12 * src[r + xm] + 0.76 * src[r + x] + 0.12 * src[r + xp];
      }
    }
    for (let y = 0; y < res; y++) {
      const ym = (y === 0 ? res - 1 : y - 1) * res;
      const yc = y * res;
      const yp = (y === res - 1 ? 0 : y + 1) * res;
      for (let x = 0; x < res; x++) {
        out[yc + x] = 0.12 * tmp[ym + x] + 0.76 * tmp[yc + x] + 0.12 * tmp[yp + x];
      }
    }
    return out;
  };

  const hS = smooth3x3(height);
  const pS = smooth3x3(pigment);
  const rS = smooth3x3(roughOcc);

  let pMean = 0;
  let rMean = 0;
  for (let i = 0; i < N; i++) {
    pMean += pS[i];
    rMean += rS[i];
  }
  pMean /= N;
  rMean /= N;

  let pVar = 0;
  let rVar = 0;
  for (let i = 0; i < N; i++) {
    const dp = pS[i] - pMean;
    const dr = rS[i] - rMean;
    pVar += dp * dp;
    rVar += dr * dr;
  }
  const pScale = 1.0 / Math.max(Math.sqrt(pVar / N) * 2.2, 1e-4);
  const rScale = 1.0 / Math.max(Math.sqrt(rVar / N) * 2.2, 1e-4);

  const dhx = new Float32Array(N);
  const dhy = new Float32Array(N);
  let sumSqX = 0;
  for (let y = 0; y < res; y++) {
    const ym = (y === 0 ? res - 1 : y - 1) * res;
    const yc = y * res;
    const yp = (y === res - 1 ? 0 : y + 1) * res;
    for (let x = 0; x < res; x++) {
      const xm = x === 0 ? res - 1 : x - 1;
      const xp = x === res - 1 ? 0 : x + 1;
      const gx = 0.5 * (hS[yc + xp] - hS[yc + xm]);
      const gy = 0.5 * (hS[yp + x] - hS[ym + x]);
      dhx[yc + x] = gx;
      dhy[yc + x] = gy;
      sumSqX += gx * gx;
    }
  }
  const sNorm = 1.0 / Math.max(Math.sqrt(sumSqX / N) * 2.6, 1e-4);

  const data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const sx = Math.max(-1, Math.min(1, dhx[i] * sNorm));
    const sy = Math.max(-1, Math.min(1, dhy[i] * sNorm));
    const pv = Math.max(-1, Math.min(1, (pS[i] - pMean) * pScale));
    const rv = Math.max(-1, Math.min(1, (rS[i] - rMean) * rScale));
    const o = i * 4;
    data[o + 0] = Math.round((0.5 + 0.5 * sx) * 255);
    data[o + 1] = Math.round((0.5 + 0.5 * sy) * 255);
    data[o + 2] = Math.round((0.5 + 0.5 * pv) * 255);
    data[o + 3] = Math.round((0.5 + 0.5 * rv) * 255);
  }

  const tex = new THREE.DataTexture(data, res, res, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;

  tileCache.set(tileId, tex);
  return tex;
}

function assignUpgradedMaterial(mesh: THREE.Mesh | undefined, orig: THREE.Material, upgraded: THREE.Material) {
  if (!mesh || orig === upgraded) return;
  if (Array.isArray(mesh.material)) {
    const idx = mesh.material.indexOf(orig);
    if (idx !== -1) {
      mesh.material[idx] = upgraded;
    }
  } else if (mesh.material === orig) {
    mesh.material = upgraded;
  }
}

/**
 * Attach BlueDraft's v8 real-time groom-aligned micro-fur + shifted Kajiya-Kay hair optics
 * onto any glTF material carrying `material.userData.bdFur` (and coverage-preserving alpha +
 * backlit rim onto sparse silhouette cards carrying `material.userData.bdFurCard`).
 *
 * Uses pure Three.js TSL `MeshStandardNodeMaterial` / `MeshPhysicalNodeMaterial` + custom
 * `PhysicalLightingModel` subclasses for WebGPU.
 * Returns the upgraded material (and updates `mesh.material` in place if `mesh` is provided).
 */
export function upgradeFurMaterial(
  mat: THREE.Material,
  mesh?: THREE.Mesh,
  opts?: { isDesktopTier?: boolean; hasMultisample?: boolean }
): THREE.Material {
  const std = mat as THREE.MeshStandardMaterial;
  const ud = std.userData || {};
  const furCfg = ud.bdFur as BdFurExtras | undefined;
  const cardCfg = ud.bdFurCard as BdFurCardExtras | undefined;

  if (!furCfg && !cardCfg) return mat;

  // 1. Sparse silhouette fur cards: coverage-preserving mips + outward body normals + backlit tip scatter
  if (cardCfg) {
    if (mesh) mesh.castShadow = false;
    const mipScale = cardCfg.coverageMipScale ?? 1.18;
    const rimBack = cardCfg.rimBacklight ?? 0.08;
    const existingCard = ud.__bdFurCardUniforms as FurCardUniforms | undefined;
    if (existingCard && (mat as any).isNodeMaterial && ud.__bdFurCardPatchedMat === mat) {
      existingCard.uBdCardMipScale.value = mipScale;
      existingCard.uBdCardRimBacklight.value = rimBack;
      std.alphaToCoverage = false;
      return mat;
    }

    const nodeMat = upgradeStandardToNodeMaterial(mat);
    // Keep alphaToCoverage off on alpha:true canvases so alphaTest-cutout cards
    // output opaque alpha=1.0 instead of overwriting the body's alpha and bleeding CSS backdrop!
    nodeMat.alphaToCoverage = false;
    const uniforms: FurCardUniforms = {
      uBdCardMipScale: uniform(mipScale),
      uBdCardRimBacklight: uniform(rimBack),
    };
    nodeMat.userData = { ...nodeMat.userData, __bdFurCardUniforms: uniforms, __bdFurCardPatchedMat: nodeMat };

    // Keep outward body-blended vertex normal on backfaces (never flip to floor-pointing -N!)
    nodeMat.normalNode = normalViewGeometry;

    // Coverage-preserving mip alpha boost (multiplies materialColor.a ONCE inside NodeMaterial.setupDiffuseColor!)
    if (nodeMat.map) {
      nodeMat.opacityNode = Fn(() => {
        const mapUv = uv();
        const dx = dFdx(mapUv);
        const dy = dFdy(mapUv);
        const mip = clamp(log2(max(max(length(dx), length(dy)).mul(512.0), 1.0)), 0.0, 3.0);
        return materialOpacity.mul(float(1.0).add(mip.mul(0.22).mul(uniforms.uBdCardMipScale)));
      })();
    }

    const cardLightingModel = new BdFurCardLightingModel(uniforms.uBdCardRimBacklight);
    (nodeMat as any).setupLightingModel = () => cardLightingModel;
    nodeMat.needsUpdate = true;
    assignUpgradedMaterial(mesh, mat, nodeMat);
    return nodeMat;
  }

  // 2. Main coat surface: require rest-space `_bd_fur_uv` & `_bd_groom` attributes on the geometry!
  if (mesh?.geometry) {
    const attrs = mesh.geometry.attributes;
    if (!attrs._bd_fur_uv || !attrs._bd_groom) {
      return mat;
    }
  }

  const desktopTier =
    opts?.isDesktopTier !== undefined
      ? opts.isDesktopTier
        ? 1.0
        : 0.0
      : typeof window !== "undefined" && window.innerWidth >= 768
        ? 1.0
        : 0.0;
  const resolvedTile =
    furCfg?.tile ||
    (furCfg?.profile === "feathers"
      ? "feathers01"
      : furCfg?.profile === "long_fur"
        ? "long01"
        : furCfg?.profile === "scales"
          ? "scales01"
          : furCfg?.profile === "skin_pores"
            ? "skin01"
            : "short01");
  const tileTex = getSharedMicroFurTile(resolvedTile);
  const existingFur = ud.__bdFurUniforms as FurUniforms | undefined;
  if (existingFur && (mat as any).isNodeMaterial && ud.__bdFurPatchedMat === mat) {
    existingFur.uBdFurNormalStr.value = furCfg?.normalStrength ?? 0.92;
    existingFur.uBdFurColorStr.value = furCfg?.colorStrength ?? 0.058;
    existingFur.uBdFurRoughStr.value = furCfg?.roughnessStrength ?? 0.048;
    existingFur.uBdFurSpecPrimary.value = furCfg?.specPrimary ?? 0.22;
    existingFur.uBdFurSpecSecondary.value = furCfg?.specSecondary ?? 0.14;
    existingFur.uBdFurIridescence.value = furCfg?.iridescence ?? 0.0;
    existingFur.uBdFurRimBacklight.value = furCfg?.rimBacklight ?? 0.075;
    existingFur.uBdFurDesktopTier.value = desktopTier;
    return mat;
  }

  const nodeMat = upgradeStandardToNodeMaterial(mat);
  const uniforms: FurUniforms = {
    uBdFurNormalStr: uniform(furCfg?.normalStrength ?? 0.92),
    uBdFurColorStr: uniform(furCfg?.colorStrength ?? 0.058),
    uBdFurRoughStr: uniform(furCfg?.roughnessStrength ?? 0.048),
    uBdFurSpecPrimary: uniform(furCfg?.specPrimary ?? 0.22),
    uBdFurSpecSecondary: uniform(furCfg?.specSecondary ?? 0.14),
    uBdFurIridescence: uniform(furCfg?.iridescence ?? 0.0),
    uBdFurRimBacklight: uniform(furCfg?.rimBacklight ?? 0.075),
    uBdFurDesktopTier: uniform(desktopTier),
  };
  nodeMat.userData = { ...nodeMat.userData, __bdFurUniforms: uniforms, __bdFurPatchedMat: nodeMat };

  const hasTangent = Boolean(mesh?.geometry?.hasAttribute?.("tangent"));
  const furUvNode = attribute("_bd_fur_uv", "vec2").toVarying("v_bdFurUV");
  const groomAttrNode = attribute("_bd_groom", "vec4").toVarying("v_bdGroom");

  // Shared 2-layer parallax micro-fur evaluation nodes (pixel-locked across albedo, roughness, normal & Kajiya-Kay!)
  const furLodNode = Fn(() => {
    const dx = dFdx(furUvNode);
    const dy = dFdy(furUvNode);
    const pxPerTile = float(1.0).div(max(max(length(dx), length(dy)), 1e-5));
    return smoothstep(12.0, 48.0, pxPerTile);
  })();

  const furMaskNode = groomAttrNode.z;

  const groomViewNode = Fn(() => {
    const bdN0 = normalize(normalViewGeometry);
    const gtbRaw = groomAttrNode.xy.mul(2.0).sub(1.0);
    const gtb = gtbRaw.div(max(length(gtbRaw), 1e-4));
    let gv: Node<"vec3">;
    if (hasTangent) {
      gv = normalize(tangentView.mul(gtb.x).add((bitangentView as unknown as Node<"vec3">).mul(gtb.y)));
    } else {
      const ref = select(abs(bdN0.y).lessThan(0.9), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
      gv = normalize(cross(ref, bdN0));
    }
    return normalize(gv.sub(bdN0.mul(dot(gv, bdN0))));
  })();

  const crossViewNode = Fn(() => {
    const bdN0 = normalize(normalViewGeometry);
    return normalize(cross(bdN0, groomViewNode));
  })();

  const detValNode = Fn(() => {
    const bdV = positionViewDirection;
    const liftScale = float(0.022).add(groomAttrNode.w.mul(0.028)).mul(furMaskNode).mul(furLodNode);
    const parUV = furUvNode.add(vec2(dot(bdV, crossViewNode), dot(bdV, groomViewNode)).mul(liftScale));
    const under = texture(tileTex, furUvNode);
    const guard = texture(tileTex, parUV.add(vec2(0.41, 0.27)));
    const guardW = smoothstep(0.5, 0.72, guard.b).mul(furLodNode);
    return mix(under, guard, guardW.mul(0.8));
  })();

  // Pixel-locked pigment ticking + inter-hair groove micro-AO
  nodeMat.colorNode = Fn(() => {
    const baseCol = materialColor;
    const pig = detValNode.b.mul(2.0).sub(1.0);
    const rgh = detValNode.a.mul(2.0).sub(1.0);
    const maxC = max(max(baseCol.r, baseCol.g), baseCol.b);
    const minC = min(min(baseCol.r, baseCol.g), baseCol.b);
    const sat = smoothstep(0.14, 0.36, maxC.sub(minC).div(max(maxC, 1e-4)));
    const tickTint = mix(vec3(1.0, 1.0, 1.0), vec3(1.08, 0.99, 0.86), sat);
    const valleyAO = float(1.0).sub(max(rgh, 0.0).mul(0.12).mul(furMaskNode).mul(furLodNode));
    const tickScale = vec3(1.0, 1.0, 1.0).add(
      tickTint.mul(pig.mul(uniforms.uBdFurColorStr).mul(furMaskNode).mul(furLodNode))
    );
    const outRgb = max(baseCol.rgb.mul(valleyAO).mul(tickScale), vec3(0.0, 0.0, 0.0));
    return vec4(outRgb, nodeMat.map ? texture(nodeMat.map).a : float(1));
  })();

  // Pixel-locked roughness variation + Toksvig far-field compensation
  nodeMat.roughnessNode = Fn(() => {
    const rgh = detValNode.a.mul(2.0).sub(1.0);
    const toksvig = float(1.0).sub(furLodNode).mul(0.025);
    return clamp(
      materialRoughness.add(rgh.mul(uniforms.uBdFurRoughStr).mul(furLodNode).add(toksvig).mul(furMaskNode)),
      0.04,
      0.95
    );
  })();

  // Pixel-locked cylindrical micro-strand normal perturbation in view space
  nodeMat.normalNode = Fn(() => {
    const bdN0 = normalize(normalViewGeometry);
    const baseN = materialNormal;
    const slope = detValNode.rg.mul(2.0).sub(1.0);
    const nw = furMaskNode.mul(furLodNode).mul(uniforms.uBdFurNormalStr);
    const baseSlopeN = baseN.div(max(dot(baseN, bdN0), 0.3));
    const perturb = crossViewNode.mul(slope.x.mul(0.64)).add(groomViewNode.mul(slope.y.mul(0.28)));
    return normalize(baseSlopeN.sub(perturb.mul(nw)));
  })();

  const phys = nodeMat as any;
  const furLightingModel = new BdFurLightingModel(
    { groomViewNode, furMaskNode, furLodNode, detValNode, uniforms },
    {
      clearcoat: Boolean(phys.clearcoat && phys.clearcoat > 0),
      sheen: Boolean(phys.sheen && phys.sheen > 0),
      iridescence: Boolean(phys.iridescence && phys.iridescence > 0),
    }
  );
  (nodeMat as any).setupLightingModel = () => furLightingModel;
  nodeMat.needsUpdate = true;
  assignUpgradedMaterial(mesh, mat, nodeMat);
  return nodeMat;
}
