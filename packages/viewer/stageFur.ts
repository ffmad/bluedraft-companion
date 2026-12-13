import * as THREE from "three";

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
  rimBacklight?: number;
}

export interface BdFurCardExtras {
  version?: number;
  coverageMipScale?: number;
  rimBacklight?: number;
}

interface FurUniforms {
  uBdFurTile: { value: THREE.DataTexture };
  uBdFurNormalStr: { value: number };
  uBdFurColorStr: { value: number };
  uBdFurRoughStr: { value: number };
  uBdFurSpecPrimary: { value: number };
  uBdFurSpecSecondary: { value: number };
  uBdFurRimBacklight: { value: number };
  uBdFurDesktopTier: { value: number };
}

interface FurCardUniforms {
  uBdCardMipScale: { value: number };
  uBdCardRimBacklight: { value: number };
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
 * Deterministically synthesize a seamless toroidal 512x512 linear micro-fur detail texture
 * representing a 16x16 mm patch (32 texels/mm — 9.3x finer than a 2K coat atlas!).
 * Runs once per browser tab in ~18 ms with zero network fetches or external asset paths:
 *   R = signed cross-strand slope (+u across hairs)
 *   G = signed along-strand slope (+v root-to-tip)
 *   B = signed agouti pigment ticking
 *   A = signed roughness / hair-valley occlusion variation
 */
export function getSharedMicroFurTile(tileId = "short01"): THREE.DataTexture {
  const cached = tileCache.get(tileId);
  if (cached) return cached;

  const res = 512;
  const N = res * res;
  const rng = mulberry32(tileId === "short01" ? 1082026 : 314159);

  const clumpAng = new Float32Array(N);
  const twoPiOverRes = (2 * Math.PI) / res;
  for (let y = 0; y < res; y++) {
    const ay = y * twoPiOverRes;
    const rowOff = y * res;
    for (let x = 0; x < res; x++) {
      const ax = x * twoPiOverRes;
      clumpAng[rowOff + x] =
        0.095 * Math.sin(2 * ax + ay + 0.4) +
        0.065 * Math.cos(3 * ax - 2 * ay + 1.7) +
        0.045 * Math.sin(5 * ax + 2 * ay + 2.9);
    }
  }

  const height = new Float32Array(N);
  const pigment = new Float32Array(N);
  const roughOcc = new Float32Array(N);
  roughOcc.fill(-0.35);

  // 3 hierarchical shorthair strand populations: soft locks -> crisp primary shafts -> glistening guard hairs
  const layers: Array<[number, number, number, number, number, number, number, number, number, number, number]> = [
    // [count, wMin, wMax, lMin, lMax, aMin, aMax, jit, pLo, pHi, depthBias]
    [260, 8.5, 16.0, 120, 210, 0.25, 0.38, 0.05, -0.35, 0.28, 0.00],
    [3400, 1.55, 2.75, 60, 138, 0.56, 0.90, 0.11, -0.70, 0.68, 0.16],
    [1400, 1.15, 1.95, 105, 195, 0.78, 1.04, 0.14, -0.38, 0.96, 0.34],
  ];

  const mod = (v: number, m: number) => ((v % m) + m) % m;

  for (const [count, w0, w1, l0, l1, a0, a1, jit, pLo, pHi, dBias] of layers) {
    for (let k = 0; k < count; k++) {
      const x0 = rng() * res;
      const y0 = rng() * res;
      const wk = w0 + rng() * (w1 - w0);
      const lk = l0 + rng() * (l1 - l0);
      const ak = a0 + rng() * (a1 - a0);
      const ck = (rng() * 2 - 1) * 0.14;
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

/**
 * Attach BlueDraft's v8 real-time groom-aligned micro-fur + shifted Kajiya-Kay hair optics
 * onto any glTF material carrying `material.userData.bdFur` (and coverage-preserving alpha +
 * backlit rim onto sparse silhouette cards carrying `material.userData.bdFurCard`).
 *
 * Safe for repeated calls and lazy material cloning in Stage3D.vue!
 */
export function upgradeFurMaterial(
  mat: THREE.Material,
  mesh?: THREE.Mesh,
  opts?: { isWebGL2?: boolean; isDesktopTier?: boolean; hasMultisample?: boolean }
): boolean {
  const std = mat as THREE.MeshStandardMaterial;
  const ud = std.userData || {};
  const furCfg = ud.bdFur as BdFurExtras | undefined;
  const cardCfg = ud.bdFurCard as BdFurCardExtras | undefined;

  if (!furCfg && !cardCfg) return false;

  // 1. Sparse silhouette fur cards: multisample-aware alphaToCoverage + coverage-preserving mips + outward body normals + backlit tip scatter
  if (cardCfg) {
    // Prevent tiny contour fur tufts from casting dark speckled shadow artifacts onto the smooth body coat!
    if (mesh) mesh.castShadow = false;
    if (std.alphaTest > 0 && opts?.isWebGL2 !== false && opts?.hasMultisample !== false && !std.alphaToCoverage) {
      std.alphaToCoverage = true;
    }
    const existingCard = ud.__bdFurCardUniforms as FurCardUniforms | undefined;
    const mipScale = cardCfg.coverageMipScale ?? 1.18;
    const rimBack = cardCfg.rimBacklight ?? 0.08;
    if (existingCard && ud.__bdFurCardPatchedMat === std) {
      existingCard.uBdCardMipScale.value = mipScale;
      existingCard.uBdCardRimBacklight.value = rimBack;
      return true;
    }
    const uniforms: FurCardUniforms = {
      uBdCardMipScale: { value: mipScale },
      uBdCardRimBacklight: { value: rimBack },
    };
    std.userData = { ...ud, __bdFurCardUniforms: uniforms, __bdFurCardPatchedMat: std };
    const prevCompile = std.onBeforeCompile;
    const prevKey = std.customProgramCacheKey?.bind(std);
    std.customProgramCacheKey = () => `${prevKey ? prevKey() + "_" : ""}bd_fur_card_v2`;
    std.onBeforeCompile = (shader, renderer) => {
      prevCompile?.call(std, shader, renderer);
      shader.uniforms.uBdCardMipScale = uniforms.uBdCardMipScale;
      shader.uniforms.uBdCardRimBacklight = uniforms.uBdCardRimBacklight;

      // Keep outward body-blended vertex normal on backfaces (never flip to floor-pointing -N, which causes dark silhouette speckles!)
      const cardNormalBegin = THREE.ShaderChunk.normal_fragment_begin.replace(
        "normal *= faceDirection;",
        "/* bdFurCard: preserve outward body-blended surface normal on backfaces */"
      );

      const cardDirectPars = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
        "reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );",
        `{
  float bdWrap = saturate( ( dot( geometryNormal, directLight.direction ) + 0.28 ) / 1.28 );
  vec3 bdWrapIrr = directLight.color * bdWrap;
  reflectedLight.directDiffuse += mix( irradiance, bdWrapIrr, 0.35 ) * BRDF_Lambert( material.diffuseColor );
  float bdCNdotV = saturate( abs( dot( geometryNormal, geometryViewDir ) ) );
  float bdCRim = pow( 1.0 - bdCNdotV, 2.4 );
  float bdCBack = pow( saturate( dot( -geometryNormal, directLight.direction ) * 0.55 + 0.45 ), 1.5 );
  reflectedLight.directDiffuse += directLight.color * ( bdCRim * bdCBack * uBdCardRimBacklight ) * ( bdCardPigment * 1.15 + vec3( 0.06, 0.05, 0.04 ) );
}`
      );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
uniform float uBdCardMipScale;
uniform float uBdCardRimBacklight;
vec3 bdCardPigment;`
        )
        .replace("#include <normal_fragment_begin>", cardNormalBegin)
        .replace("#include <lights_physical_pars_fragment>", cardDirectPars)
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
bdCardPigment = diffuseColor.rgb;`
        )
        .replace(
          "#include <alphatest_fragment>",
          `#ifdef USE_MAP
{
  // Coverage-preserving mip alpha boost so fine tapered hair tips stay crisp at medium distance
  vec2 bdCdx = dFdx( vMapUv );
  vec2 bdCdy = dFdy( vMapUv );
  float bdMip = clamp( log2( max( max( length( bdCdx ), length( bdCdy ) ) * 512.0, 1.0 ) ), 0.0, 3.0 );
  diffuseColor.a = clamp( diffuseColor.a * ( 1.0 + bdMip * 0.22 * uBdCardMipScale ), 0.0, 1.0 );
}
#endif
#include <alphatest_fragment>`
        );
    };
    std.needsUpdate = true;
    return true;
  }

  // 2. Main coat surface: require rest-space `_bd_fur_uv` & `_bd_groom` attributes on the geometry!
  if (mesh?.geometry) {
    const attrs = mesh.geometry.attributes;
    if (!attrs._bd_fur_uv || !attrs._bd_groom) {
      return false;
    }
  }

  const desktopTier = opts?.isDesktopTier !== undefined ? (opts.isDesktopTier ? 1.0 : 0.0) : (typeof window !== "undefined" && window.innerWidth >= 768 ? 1.0 : 0.0);
  const tileTex = getSharedMicroFurTile(furCfg?.tile || "short01");
  const existingFur = ud.__bdFurUniforms as FurUniforms | undefined;
  if (existingFur && ud.__bdFurPatchedMat === std) {
    existingFur.uBdFurNormalStr.value = furCfg?.normalStrength ?? 0.92;
    existingFur.uBdFurColorStr.value = furCfg?.colorStrength ?? 0.058;
    existingFur.uBdFurRoughStr.value = furCfg?.roughnessStrength ?? 0.048;
    existingFur.uBdFurSpecPrimary.value = furCfg?.specPrimary ?? 0.22;
    existingFur.uBdFurSpecSecondary.value = furCfg?.specSecondary ?? 0.14;
    existingFur.uBdFurRimBacklight.value = furCfg?.rimBacklight ?? 0.075;
    existingFur.uBdFurDesktopTier.value = desktopTier;
    return true;
  }

  const uniforms: FurUniforms = {
    uBdFurTile: { value: tileTex },
    uBdFurNormalStr: { value: furCfg?.normalStrength ?? 0.92 },
    uBdFurColorStr: { value: furCfg?.colorStrength ?? 0.058 },
    uBdFurRoughStr: { value: furCfg?.roughnessStrength ?? 0.048 },
    uBdFurSpecPrimary: { value: furCfg?.specPrimary ?? 0.22 },
    uBdFurSpecSecondary: { value: furCfg?.specSecondary ?? 0.14 },
    uBdFurRimBacklight: { value: furCfg?.rimBacklight ?? 0.075 },
    uBdFurDesktopTier: { value: desktopTier },
  };
  std.userData = { ...ud, __bdFurUniforms: uniforms, __bdFurPatchedMat: std };

  const prevCompile = std.onBeforeCompile;
  const prevKey = std.customProgramCacheKey?.bind(std);
  std.customProgramCacheKey = () => `${prevKey ? prevKey() + "_" : ""}bd_fur_coat_v2`;
  std.onBeforeCompile = (shader, renderer) => {
    prevCompile?.call(std, shader, renderer);
    shader.uniforms.uBdFurTile = uniforms.uBdFurTile;
    shader.uniforms.uBdFurNormalStr = uniforms.uBdFurNormalStr;
    shader.uniforms.uBdFurColorStr = uniforms.uBdFurColorStr;
    shader.uniforms.uBdFurRoughStr = uniforms.uBdFurRoughStr;
    shader.uniforms.uBdFurSpecPrimary = uniforms.uBdFurSpecPrimary;
    shader.uniforms.uBdFurSpecSecondary = uniforms.uBdFurSpecSecondary;
    shader.uniforms.uBdFurRimBacklight = uniforms.uBdFurRimBacklight;
    shader.uniforms.uBdFurDesktopTier = uniforms.uBdFurDesktopTier;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec2 _bd_fur_uv;
attribute vec4 _bd_groom;
varying vec2 vBdFurUV;
varying vec4 vBdGroom;`
      )
      .replace(
        "#include <uv_vertex>",
        `#include <uv_vertex>
vBdFurUV = _bd_fur_uv;
vBdGroom = _bd_groom;`
      );

    // Expand #include <lights_physical_pars_fragment> explicitly so shifted Kajiya-Kay hair lobes
    // & shadow-gated backlit edge scattering compile directly inside RE_Direct_Physical!
    const furDirectPars = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
      "reflectedLight.directSpecular += irradiance * BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );",
      `{
  vec3 bdGgxSpec = BRDF_GGX( directLight.direction, geometryViewDir, geometryNormal, material );
  vec3 bdH = normalize( directLight.direction + geometryViewDir );
  float bdShiftNoise = ( bdFurDetVal.b - 0.5 ) * 0.08 * bdFurLodVal;
  vec3 bdT1 = normalize( bdFurGroomView + geometryNormal * ( 0.065 + bdShiftNoise ) );
  float bdDotT1H = clamp( dot( bdT1, bdH ), -1.0, 1.0 );
  float bdLobe1 = pow( max( 1.0 - bdDotT1H * bdDotT1H, 0.0 ), 26.0 );
  vec3 bdHairSpec = vec3( 0.98, 0.94, 0.88 ) * ( bdLobe1 * uBdFurSpecPrimary );
  if ( uBdFurDesktopTier > 0.5 ) {
    vec3 bdT2 = normalize( bdFurGroomView - geometryNormal * ( 0.120 - bdShiftNoise ) );
    float bdDotT2H = clamp( dot( bdT2, bdH ), -1.0, 1.0 );
    float bdLobe2 = pow( max( 1.0 - bdDotT2H * bdDotT2H, 0.0 ), 8.5 );
    vec3 bdTint2 = mix( vec3( 0.95, 0.72, 0.46 ), normalize( bdFurBasePigment + vec3( 0.08 ) ), 0.65 );
    bdHairSpec += bdTint2 * ( bdLobe2 * uBdFurSpecSecondary );
  }
  float bdNdotV = saturate( dot( geometryNormal, geometryViewDir ) );
  float bdRim = pow( 1.0 - bdNdotV, 3.2 );
  float bdBack = pow( saturate( dot( -geometryNormal, directLight.direction ) * 0.58 + 0.42 ), 1.6 );
  vec3 bdBackScat = directLight.color * ( bdRim * bdBack * uBdFurRimBacklight * bdFurMaskVal ) * ( bdFurBasePigment * 1.15 + vec3( 0.14, 0.11, 0.08 ) );
  // Crisp micro-strand directional diffuse self-shadowing modulation locked to the exact same 2-layer hairs!
  float bdStrandShade = 1.0 + ( bdFurDetVal.b - 0.5 ) * 0.26 * bdFurMaskVal * bdFurLodVal;
  reflectedLight.directSpecular += irradiance * mix( bdGgxSpec, bdGgxSpec * 0.50 + bdHairSpec * 0.38, bdFurMaskVal ) + bdBackScat;
  reflectedLight.directDiffuse *= mix( 1.0, bdStrandShade, bdFurMaskVal * 0.55 );
}`
    );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform sampler2D uBdFurTile;
uniform float uBdFurNormalStr;
uniform float uBdFurColorStr;
uniform float uBdFurRoughStr;
uniform float uBdFurSpecPrimary;
uniform float uBdFurSpecSecondary;
uniform float uBdFurRimBacklight;
uniform float uBdFurDesktopTier;
varying vec2 vBdFurUV;
varying vec4 vBdGroom;
vec3 bdFurGroomView;
float bdFurMaskVal;
float bdFurLodVal;
vec3 bdFurBasePigment;
vec4 bdFurDetVal;`
      )
      .replace("#include <lights_physical_pars_fragment>", furDirectPars)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
{
  // Single coherent 2-layer parallax micro-fur evaluation: albedo ticking, valley micro-AO,
  // roughness variation, and cylindrical strand normals ALL pixel-locked to the exact same hairs!
  vec2 bdDx = dFdx( vBdFurUV );
  vec2 bdDy = dFdy( vBdFurUV );
  float bdPxPerTile = 1.0 / max( max( length( bdDx ), length( bdDy ) ), 1e-5 );
  // Continuous screen-space derivative LOD: 0 in room view (<12 px/16mm), 1.0 on close-up (>48 px/16mm)
  bdFurLodVal = smoothstep( 12.0, 48.0, bdPxPerTile );
  bdFurMaskVal = vBdGroom.z;

  vec3 bdN0 = normalize( nonPerturbedNormal );
  vec2 bdGtb = vBdGroom.xy * 2.0 - 1.0;
  float bdGlen = max( length( bdGtb ), 1e-4 );
  bdGtb /= bdGlen;
  #ifdef USE_TANGENT
    vec3 bdGv = normalize( tbn * vec3( bdGtb, 0.0 ) );
  #else
    vec3 bdRef = abs( bdN0.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 );
    vec3 bdGv = normalize( cross( bdRef, bdN0 ) );
  #endif
  bdGv = normalize( bdGv - bdN0 * dot( bdGv, bdN0 ) );
  vec3 bdCv = normalize( cross( bdN0, bdGv ) );
  bdFurGroomView = bdGv;

  // View-parallax guard-hair layer at exact same physical scale (sharp max-over occlusion, zero 3-frequency blur!)
  vec3 bdV = normalize( vViewPosition );
  float bdLiftScale = ( 0.022 + 0.028 * vBdGroom.w ) * bdFurMaskVal * bdFurLodVal;
  vec2 bdParUV = vBdFurUV + vec2( dot( bdV, bdCv ), dot( bdV, bdGv ) ) * bdLiftScale;
  vec4 bdUnder = texture2D( uBdFurTile, vBdFurUV );
  vec4 bdGuard = texture2D( uBdFurTile, bdParUV + vec2( 0.41, 0.27 ) );
  float bdGuardW = smoothstep( 0.50, 0.72, bdGuard.b ) * bdFurLodVal;
  bdFurDetVal = mix( bdUnder, bdGuard, bdGuardW * 0.80 );

  // Pixel-locked pigment ticking + inter-hair groove micro-AO (gives tactile 3D hair depth even on bright cream fur!)
  float bdPig = bdFurDetVal.b * 2.0 - 1.0;
  float bdRgh = bdFurDetVal.a * 2.0 - 1.0;
  float bdMaxC = max( max( diffuseColor.r, diffuseColor.g ), diffuseColor.b );
  float bdMinC = min( min( diffuseColor.r, diffuseColor.g ), diffuseColor.b );
  float bdSat = smoothstep( 0.14, 0.36, ( bdMaxC - bdMinC ) / max( bdMaxC, 1e-4 ) );
  vec3 bdTickTint = mix( vec3( 1.0 ), vec3( 1.08, 0.99, 0.86 ), bdSat );
  float bdValleyAO = 1.0 - max( bdRgh, 0.0 ) * 0.12 * bdFurMaskVal * bdFurLodVal;
  diffuseColor.rgb = max( diffuseColor.rgb * bdValleyAO * ( 1.0 + bdPig * uBdFurColorStr * bdFurMaskVal * bdFurLodVal * bdTickTint ), vec3( 0.0 ) );
  bdFurBasePigment = diffuseColor.rgb;

  // Pixel-locked roughness variation (smoother hair crown, rougher inter-hair valley + Toksvig far-field compensation)
  float bdToksvig = ( 1.0 - bdFurLodVal ) * 0.025;
  roughnessFactor = clamp( roughnessFactor + ( bdRgh * uBdFurRoughStr * bdFurLodVal + bdToksvig ) * bdFurMaskVal, 0.04, 0.95 );

  // Pixel-locked cylindrical micro-strand normal perturbation
  vec2 bdSlope = bdFurDetVal.rg * 2.0 - 1.0;
  float bdNw = bdFurMaskVal * bdFurLodVal * uBdFurNormalStr;
  vec3 bdBaseSlopeN = normal / max( dot( normal, bdN0 ), 0.30 );
  normal = normalize( bdBaseSlopeN - bdNw * ( bdSlope.x * 0.64 * bdCv + bdSlope.y * 0.28 * bdGv ) );
}`
      );
  };
  std.needsUpdate = true;
  return true;
}
