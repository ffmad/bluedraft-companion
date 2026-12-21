// Domain-agnostic BlueDraft look-dev & lighting engine shared across Companion,
// Studio (via scripts/sync-runtime.mjs), ProjectView, StudyStage, and offline HTML viewers.
// Powered by Three.js WebGPURenderer + TSL.
import * as THREE from "three";
import {
  PMREMGenerator,
  PhysicalLightingModel,
  RenderPipeline,
  type UniformNode,
  type WebGPURenderer,
  type WebGPURendererParameters,
  Renderer, WebGPUBackend, StandardNodeLibrary,
} from "three/webgpu";
import {
  cameraViewMatrix,
  clamp,
  diffuseColor,
  dot,
  float,
  mix,
  mrt,
  normalView,
  normalize,
  output,
  pass,
  positionViewDirection,
  pow,
  uniform,
  vec3,
  vec4,
} from "three/tsl";
import { ao } from "three/examples/jsm/tsl/display/GTAONode.js";
import { bloom } from "three/examples/jsm/tsl/display/BloomNode.js";
import { upgradeFurMaterial, upgradeStandardToNodeMaterial } from "./stageFur";

export { upgradeFurMaterial, upgradeStandardToNodeMaterial };
export type StageRenderer = WebGPURenderer;


export const GPU_REQUIRED = "WebGPU is unavailable. Open this page over HTTPS or localhost in a WebGPU-enabled browser with hardware acceleration.";

/** Reproduce Three r187's native renderer setup via its public constructor
 * parameters. Never construct a second backend or depend on private fields. */
export function createWebGPU(options: Omit<WebGPURendererParameters, "forceWebGL" | "getFallback"> = {}): WebGPURenderer {
  const config = { ...options, getFallback: null };
  const renderer = new Renderer(new WebGPUBackend(config), config);
  return Object.assign(renderer, {
    library: new StandardNodeLibrary(),
    isWebGPURenderer: true as const,
  });
}

export async function initWebGPU(renderer: WebGPURenderer): Promise<void> {
  if (!(globalThis.navigator as (Navigator & { gpu?: unknown }) | undefined)?.gpu || !globalThis.isSecureContext)
    throw new Error(GPU_REQUIRED);
  try {
    if (!(renderer.backend instanceof WebGPUBackend)) throw new Error("Unexpected graphics backend");
    await renderer.init();
    if (getRendererBackendLabel(renderer) !== "WebGPU") throw new Error("No WebGPU device");
    if ("dataset" in renderer.domElement) renderer.domElement.dataset.backend = "WebGPU";
  } catch (cause) {
    throw new Error(GPU_REQUIRED, { cause });
  }
}

export function getRendererBackendLabel(renderer?: WebGPURenderer | null): "WebGPU" | "none" {
  const b = renderer?.backend as {isWebGPUBackend?:boolean,device?:unknown}|undefined;
  return b?.isWebGPUBackend && b.device ? "WebGPU" : "none";
}

export type StudioLightingMode = "studio" | "bright" | "fixed";
export type LightingPreset = "studio" | "editorial_sunlit" | "overcast_daylight" | "gallery_dramatic";
export type ToneMappingKind = "agx" | "aces" | "neutral";
export type GoboKind = "none" | "foliage_dapple" | "venetian_blinds" | "window_grid";
export type PortalStyle = "daylight_sky" | "warm_courtyard" | "softbox";

export interface LightingSunSpec {
  enabled?: boolean;
  dir?: [number, number, number];
  color?: string;
  intensity?: number;
  gobo?: GoboKind | string;
  gobo_scale?: number;
  gobo_contrast?: number;
  gobo_softness?: number;
  shadow_bias?: number;
  shadow_normal_bias?: number;
  shadow_radius?: number;
}

export interface LightingEnvironmentSpec {
  sky_color?: string;
  horizon_color?: string;
  floor_color?: string;
  intensity?: number;
  hemi_intensity?: number;
  bounce_intensity?: number;
  rim_color?: string;
  rim_intensity?: number;
}

export interface LightingPostSpec {
  contact_ao?: boolean;
  ao_radius?: number;
  ao_intensity?: number;
  bloom?: boolean;
  bloom_threshold?: number;
  bloom_strength?: number;
  bloom_radius?: number;
}

export interface LightingPortalSpec {
  id: string;
  pos: [number, number, number];
  size: [number, number];
  normal?: [number, number, number];
  style?: PortalStyle | string;
  color?: string;
  horizon_color?: string;
  foliage_tint?: string;
  map?: string;
  intensity?: number;
}

export interface LightingDraftingSpec {
  enabled?: boolean;
  color?: string;
  opacity?: number;
  door_swing?: [number, number, number];
  chamfer_corner?: [number, number];
  wall_extensions?: boolean;
}

export interface LightingSpec {
  preset?: LightingPreset | string;
  tone_mapping?: ToneMappingKind | string;
  exposure?: number;
  sun?: LightingSunSpec;
  environment?: LightingEnvironmentSpec;
  post?: LightingPostSpec;
  portals?: LightingPortalSpec[];
  drafting_lines?: LightingDraftingSpec;
}

export interface ResolvedLightingSpec {
  preset: LightingPreset;
  tone_mapping: ToneMappingKind;
  exposure: number;
  sun: {
    enabled: boolean;
    dir: [number, number, number];
    color: string;
    intensity: number;
    gobo: GoboKind;
    gobo_scale: number;
    gobo_contrast: number;
    gobo_softness: number;
    shadow_bias: number;
    shadow_normal_bias: number;
    shadow_radius: number;
  };
  environment: {
    sky_color: string;
    horizon_color: string;
    floor_color: string;
    intensity: number;
    hemi_intensity: number;
    bounce_intensity: number;
    rim_color: string;
    rim_intensity: number;
  };
  post: {
    contact_ao: boolean;
    ao_radius: number;
    ao_intensity: number;
    bloom: boolean;
    bloom_threshold: number;
    bloom_strength: number;
    bloom_radius: number;
  };
  portals: LightingPortalSpec[];
  drafting_lines: LightingDraftingSpec | null;
}

const PRESET_DEFAULTS: Record<LightingPreset, Omit<ResolvedLightingSpec, "portals" | "drafting_lines">> = {
  studio: {
    preset: "studio",
    tone_mapping: "agx",
    exposure: 1.12,
    sun: {
      enabled: false,
      dir: [0.6, 0.85, 0.7],
      color: "#fff8ee",
      intensity: 1.8,
      gobo: "none",
      gobo_scale: 1.0,
      gobo_contrast: 0.7,
      gobo_softness: 0.35,
      shadow_bias: -0.0002,
      shadow_normal_bias: 0.008,
      shadow_radius: 2.0,
    },
    environment: {
      sky_color: "#eef6ff",
      horizon_color: "#dbe7f5",
      floor_color: "#7488a3",
      intensity: 1.18,
      hemi_intensity: 0.56,
      bounce_intensity: 0.45,
      rim_color: "#c7e6ff",
      rim_intensity: 1.15,
    },
    post: {
      contact_ao: false,
      ao_radius: 0.16,
      ao_intensity: 0.65,
      bloom: false,
      bloom_threshold: 1.1,
      bloom_strength: 0.16,
      bloom_radius: 0.4,
    },
  },
  editorial_sunlit: {
    preset: "editorial_sunlit",
    tone_mapping: "agx",
    exposure: 1.08,
    sun: {
      enabled: true,
      dir: [-0.91, 0.4, -0.08],
      color: "#ffd18b",
      intensity: 8.6,
      gobo: "none",
      gobo_scale: 1.0,
      gobo_contrast: 0.86,
      gobo_softness: 0.24,
      shadow_bias: -0.00018,
      shadow_normal_bias: 0.007,
      shadow_radius: 1.7,
    },
    environment: {
      sky_color: "#cfe4ff",
      horizon_color: "#ffe8c2",
      floor_color: "#c97c38",
      intensity: 0.28,
      hemi_intensity: 0.21,
      bounce_intensity: 0.36,
      rim_color: "#bfd8f8",
      rim_intensity: 0.16,
    },
    post: {
      contact_ao: true,
      ao_radius: 0.22,
      ao_intensity: 0.94,
      bloom: true,
      bloom_threshold: 1.65,
      bloom_strength: 0.1,
      bloom_radius: 0.28,
    },
  },
  overcast_daylight: {
    preset: "overcast_daylight",
    tone_mapping: "agx",
    exposure: 1.06,
    sun: {
      enabled: true,
      dir: [-0.5, 0.85, 0.35],
      color: "#f4f7fb",
      intensity: 2.1,
      gobo: "none",
      gobo_scale: 1.0,
      gobo_contrast: 0.5,
      gobo_softness: 0.55,
      shadow_bias: -0.0002,
      shadow_normal_bias: 0.01,
      shadow_radius: 3.5,
    },
    environment: {
      sky_color: "#e6eef8",
      horizon_color: "#eef2f6",
      floor_color: "#8c8780",
      intensity: 0.92,
      hemi_intensity: 0.65,
      bounce_intensity: 0.35,
      rim_color: "#dce8f8",
      rim_intensity: 0.35,
    },
    post: {
      contact_ao: true,
      ao_radius: 0.28,
      ao_intensity: 0.85,
      bloom: false,
      bloom_threshold: 1.15,
      bloom_strength: 0.14,
      bloom_radius: 0.4,
    },
  },
  gallery_dramatic: {
    preset: "gallery_dramatic",
    tone_mapping: "agx",
    exposure: 1.04,
    sun: {
      enabled: true,
      dir: [-0.65, 0.72, 0.28],
      color: "#ffdfad",
      intensity: 4.1,
      gobo: "none",
      gobo_scale: 1.0,
      gobo_contrast: 0.82,
      gobo_softness: 0.25,
      shadow_bias: -0.00018,
      shadow_normal_bias: 0.008,
      shadow_radius: 1.8,
    },
    environment: {
      sky_color: "#c8d8ee",
      horizon_color: "#f6e6cf",
      floor_color: "#7a5b3c",
      intensity: 0.48,
      hemi_intensity: 0.32,
      bounce_intensity: 0.38,
      rim_color: "#b8d6fa",
      rim_intensity: 0.45,
    },
    post: {
      contact_ao: true,
      ao_radius: 0.22,
      ao_intensity: 0.9,
      bloom: true,
      bloom_threshold: 1.04,
      bloom_strength: 0.24,
      bloom_radius: 0.45,
    },
  },
};

function normPreset(raw?: string, fallback: LightingPreset = "studio"): LightingPreset {
  const s = (raw || "").trim().toLowerCase();
  if (s === "editorial_sunlit" || s === "sunlit_interior" || s === "sunlit" || s === "architectural") return "editorial_sunlit";
  if (s === "overcast_daylight" || s === "overcast") return "overcast_daylight";
  if (s === "gallery_dramatic" || s === "dramatic" || s === "gallery") return "gallery_dramatic";
  if (s === "studio" || s === "studio_dark" || s === "studio_light") return "studio";
  return fallback;
}

function normToneMapping(raw?: string, fallback: ToneMappingKind = "agx"): ToneMappingKind {
  const s = (raw || "").trim().toLowerCase();
  if (s === "agx") return "agx";
  if (s === "aces" || s === "aces_filmic") return "aces";
  if (s === "neutral" || s === "khronos_neutral") return "neutral";
  return fallback;
}

function normGobo(raw?: string, fallback: GoboKind = "none"): GoboKind {
  const s = (raw || "").trim().toLowerCase();
  if (s === "foliage_dapple" || s === "foliage" || s === "trees") return "foliage_dapple";
  if (s === "venetian_blinds" || s === "blinds") return "venetian_blinds";
  if (s === "window_grid" || s === "mullions") return "window_grid";
  if (s === "none" || s === "off") return "none";
  return fallback;
}

export function toThreeToneMapping(kind: ToneMappingKind): THREE.ToneMapping {
  if (kind === "aces") return THREE.ACESFilmicToneMapping;
  if (kind === "neutral") return THREE.NeutralToneMapping;
  return THREE.AgXToneMapping;
}

/**
 * Resolve declarative blueprint `[lighting]` with sensible domain-agnostic defaults.
 * Small hardware products without `[lighting]` stay on `"studio"`; large interiors/furniture
 * (`maxDim >= 1.2m` or architecture/furniture category) default cleanly to `"editorial_sunlit"`.
 */
export function resolveLightingSpec(
  raw?: LightingSpec | null,
  opts?: { maxDim?: number; category?: string }
): ResolvedLightingSpec {
  const cat = (opts?.category || "").toLowerCase();
  const autoEditorial =
    // Companion design brief models open in the same studio family as
    // their clay / finish review. A taller version is still the same
    // design. Preserve architectural presets and explicit authored rigs.
    ((opts?.maxDim ?? 0) >= 1.2 && (cat !== "design" || !!raw)) ||
    cat === "architecture" ||
    cat === "interior" ||
    cat === "furniture" ||
    cat === "botanical" ||
    cat === "scene";
  const inferredPreset: LightingPreset = autoEditorial ? "editorial_sunlit" : "studio";
  const preset = normPreset(raw?.preset, inferredPreset);
  const base = PRESET_DEFAULTS[preset];

  const isBotanical = cat === "botanical";
  return {
    preset,
    tone_mapping: normToneMapping(raw?.tone_mapping, base.tone_mapping),
    exposure: raw?.exposure ?? base.exposure,
    sun: {
      enabled: raw?.sun?.enabled ?? base.sun.enabled,
      dir: raw?.sun?.dir ?? [...base.sun.dir],
      color: raw?.sun?.color ?? base.sun.color,
      intensity: raw?.sun?.intensity ?? base.sun.intensity,
      gobo: normGobo(raw?.sun?.gobo, base.sun.gobo),
      gobo_scale: raw?.sun?.gobo_scale ?? base.sun.gobo_scale,
      gobo_contrast: raw?.sun?.gobo_contrast ?? base.sun.gobo_contrast,
      gobo_softness: raw?.sun?.gobo_softness ?? base.sun.gobo_softness,
      shadow_bias: raw?.sun?.shadow_bias ?? base.sun.shadow_bias,
      shadow_normal_bias: raw?.sun?.shadow_normal_bias ?? base.sun.shadow_normal_bias,
      shadow_radius: raw?.sun?.shadow_radius ?? base.sun.shadow_radius,
    },
    environment: {
      sky_color: raw?.environment?.sky_color ?? base.environment.sky_color,
      horizon_color: raw?.environment?.horizon_color ?? base.environment.horizon_color,
      floor_color: raw?.environment?.floor_color ?? base.environment.floor_color,
      intensity: raw?.environment?.intensity ?? base.environment.intensity,
      hemi_intensity: raw?.environment?.hemi_intensity ?? base.environment.hemi_intensity,
      bounce_intensity: raw?.environment?.bounce_intensity ?? base.environment.bounce_intensity,
      rim_color: raw?.environment?.rim_color ?? base.environment.rim_color,
      rim_intensity: raw?.environment?.rim_intensity ?? base.environment.rim_intensity,
    },
    post: {
      contact_ao: raw?.post?.contact_ao ?? (isBotanical ? false : base.post.contact_ao),
      ao_radius: raw?.post?.ao_radius ?? base.post.ao_radius,
      ao_intensity: raw?.post?.ao_intensity ?? base.post.ao_intensity,
      bloom: raw?.post?.bloom ?? (isBotanical ? false : base.post.bloom),
      bloom_threshold: raw?.post?.bloom_threshold ?? base.post.bloom_threshold,
      bloom_strength: raw?.post?.bloom_strength ?? base.post.bloom_strength,
      bloom_radius: raw?.post?.bloom_radius ?? base.post.bloom_radius,
    },
    portals: Array.isArray(raw?.portals) ? raw!.portals.map((p) => ({ ...p })) : [],
    drafting_lines: raw?.drafting_lines ? { ...raw.drafting_lines } : null,
  };
}

/** Deterministic PRNG (Mulberry32) so gobo cookies & daylight portals are 100% reproducible. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const goboTextureCache = new Map<string, THREE.CanvasTexture>();
const sunlitPmremCache = new WeakMap<WebGPURenderer, Map<string, THREE.Texture>>();

/**
 * Procedural sun gobo cookie generator for Three.js `SpotLight.map`.
 * Draws each layer unblurred on a scratch canvas and applies `ctx.filter` ONCE per layer
 * (preventing 1,000+ per-shape Canvas2D blur stalls on mobile/desktop GPUs) and caches by key.
 */
export function createGoboTexture(
  kind: GoboKind,
  opts?: { scale?: number; contrast?: number; softness?: number }
): THREE.CanvasTexture | null {
  if (kind === "none") return null;
  const scale = Math.max(0.4, Math.min(2.5, opts?.scale ?? 1.0));
  const contrast = Math.max(0.15, Math.min(0.95, opts?.contrast ?? 0.78));
  const softness = Math.max(0.05, Math.min(1.0, opts?.softness ?? 0.34));
  const cacheKey = `${kind}|${scale.toFixed(2)}|${contrast.toFixed(2)}|${softness.toFixed(2)}`;
  const cached = goboTextureCache.get(cacheKey);
  if (cached) return cached;

  const size = 512;
  const k = size / 1024;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const scratch = document.createElement("canvas");
  scratch.width = size;
  scratch.height = size;
  const lctx = scratch.getContext("2d");
  if (!lctx) return null;

  const compositeBlurredLayer = (blurPx: number, alpha = 1.0) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.filter = blurPx > 0.3 ? `blur(${blurPx.toFixed(1)}px)` : "none";
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
  };

  // Warm sunlit white base (full sun beam transmission)
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);

  // Shade color inside gobo occlusion: warm amber-olive floor so canopy shadows stay lively
  const floor = Math.max(0.05, 1.0 - contrast);
  const sR = Math.round(255 * Math.min(1, floor * 1.1));
  const sG = Math.round(255 * Math.min(1, floor * 0.98));
  const sB = Math.round(255 * Math.min(1, floor * 0.8));
  const midFloor = Math.min(1, floor + (1 - floor) * 0.28);
  const mR = Math.round(255 * Math.min(1, midFloor * 1.08));
  const mG = Math.round(255 * Math.min(1, midFloor * 0.98));
  const mB = Math.round(255 * Math.min(1, midFloor * 0.84));

  if (kind === "foliage_dapple") {
    const rand = mulberry32(42197);

    ctx.fillStyle = `rgb(${mR},${mG},${mB})`;
    ctx.fillRect(0, 0, size, size);

    // Pass 1 & 2: Broad golden sunlight ribbons + sky apertures (drawn unblurred, blurred ONCE!)
    lctx.clearRect(0, 0, size, size);
    lctx.fillStyle = "#ffffff";
    const bandCount = Math.max(5, Math.round(8 * scale));
    for (let i = 0; i < bandCount; i++) {
      const cx = ((i + 0.35 + (rand() - 0.5) * 0.3) / bandCount) * size;
      const cy = (0.1 + rand() * 0.8) * size;
      const rx = ((155 + rand() * 155) / Math.sqrt(scale)) * k;
      const ry = ((54 + rand() * 62) / Math.sqrt(scale)) * k;
      lctx.save();
      lctx.translate(cx, cy);
      lctx.rotate(-0.46 + (rand() - 0.5) * 0.24);
      lctx.beginPath();
      lctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      lctx.fill();
      lctx.restore();
    }
    const gapCount = Math.min(180, Math.round(86 * scale * scale));
    for (let i = 0; i < gapCount; i++) {
      const gx = (0.04 + rand() * 0.92) * size;
      const gy = (0.04 + rand() * 0.92) * size;
      const rx = ((28 + rand() * 48) / scale) * k;
      const ry = ((14 + rand() * 28) / scale) * k;
      lctx.save();
      lctx.translate(gx, gy);
      lctx.rotate(-0.48 + (rand() - 0.5) * 0.72);
      lctx.beginPath();
      lctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      lctx.fill();
      lctx.restore();
    }
    compositeBlurredLayer((9 * softness + 3.5) * k, 1.0);

    // Pass 3: Botanical branches & overlapping pointed leaf clusters (drawn unblurred, blurred ONCE per layer!)
    const drawCanopyLayer = (
      blurPx: number,
      color: string,
      branchCount: number,
      leavesPerBranch: number,
      leafLenRange: [number, number],
      leafWidRange: [number, number],
      alpha: number
    ) => {
      lctx.clearRect(0, 0, size, size);
      lctx.fillStyle = color;
      lctx.strokeStyle = color;

      for (let b = 0; b < branchCount; b++) {
        const gridN = Math.max(3, Math.ceil(Math.sqrt(branchCount)));
        const gx = b % gridN;
        const gy = Math.floor(b / gridN);
        const startX = ((gx + rand()) / gridN) * size;
        const startY = ((gy + rand()) / gridN) * size;
        const angle = -0.52 + (rand() - 0.5) * 0.72;
        const len = ((180 + rand() * 220) / scale) * k;
        const endX = startX + Math.cos(angle) * len;
        const endY = startY + Math.sin(angle) * len;
        const ctrlX = (startX + endX) * 0.5 + (rand() - 0.5) * 75 * k;
        const ctrlY = (startY + endY) * 0.5 + (rand() - 0.5) * 75 * k;

        lctx.lineWidth = Math.max(1.5, ((6.5 + rand() * 5.5) / scale) * k);
        lctx.lineCap = "round";
        lctx.beginPath();
        lctx.moveTo(startX, startY);
        lctx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        lctx.stroke();

        for (let l = 0; l < leavesPerBranch; l++) {
          const t = rand();
          const omt = 1 - t;
          const bx = omt * omt * startX + 2 * omt * t * ctrlX + t * t * endX;
          const by = omt * omt * startY + 2 * omt * t * ctrlY + t * t * endY;
          const spread = ((32 + rand() * 68) / scale) * k;
          const lx = bx + (rand() - 0.5) * spread;
          const ly = by + (rand() - 0.5) * spread;
          const lLen = ((leafLenRange[0] + rand() * (leafLenRange[1] - leafLenRange[0])) / scale) * k;
          const lWid = ((leafWidRange[0] + rand() * (leafWidRange[1] - leafWidRange[0])) / scale) * k;
          const lAng = angle + (rand() - 0.5) * 2.1;

          lctx.save();
          lctx.translate(lx, ly);
          lctx.rotate(lAng);
          lctx.beginPath();
          lctx.moveTo(-lLen, 0);
          lctx.quadraticCurveTo(0, -lWid * 1.4, lLen, 0);
          lctx.quadraticCurveTo(0, lWid * 1.4, -lLen, 0);
          lctx.closePath();
          lctx.fill();
          lctx.restore();
        }
      }
      compositeBlurredLayer(blurPx * k, alpha);
    };

    drawCanopyLayer(
      3.5 * softness + 1.5,
      `rgb(${sR},${sG},${sB})`,
      Math.min(44, Math.round(28 * scale)),
      14,
      [18, 38],
      [8, 17],
      0.92
    );

    drawCanopyLayer(
      1.8 * softness + 0.8,
      `rgb(${sR},${sG},${sB})`,
      Math.min(32, Math.round(20 * scale)),
      11,
      [11, 23],
      [5, 11],
      0.82
    );
  } else if (kind === "venetian_blinds") {
    lctx.clearRect(0, 0, size, size);
    lctx.fillStyle = `rgb(${sR},${sG},${sB})`;
    const count = Math.max(8, Math.round(18 * scale));
    const step = size / count;
    const slatH = step * 0.42;
    for (let i = 0; i < count; i++) {
      lctx.fillRect(0, i * step, size, slatH);
    }
    compositeBlurredLayer((4 * softness + 1) * k, 1.0);
  } else if (kind === "window_grid") {
    lctx.clearRect(0, 0, size, size);
    lctx.fillStyle = `rgb(${sR},${sG},${sB})`;
    const cols = Math.max(2, Math.round(4 * scale));
    const rows = Math.max(2, Math.round(4 * scale));
    const bar = Math.max(6, Math.round((24 / scale) * k));
    for (let c = 1; c < cols; c++) {
      lctx.fillRect((c * size) / cols - bar * 0.5, 0, bar, size);
    }
    for (let r = 1; r < rows; r++) {
      lctx.fillRect(0, (r * size) / rows - bar * 0.5, size, bar);
    }
    compositeBlurredLayer((3 * softness + 1) * k, 1.0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  if (goboTextureCache.size >= 8) {
    const oldest = goboTextureCache.keys().next().value;
    if (oldest) goboTextureCache.delete(oldest);
  }
  goboTextureCache.set(cacheKey, tex);
  return tex;
}

/**
 * Build a 360° continuous studio light-tent PMREM environment (zero black reflection holes!).
 * Ideal for consumer hardware, watches, cameras, and precision mechanical assemblies.
 */
export function createStudioLightTentEnv(renderer: WebGPURenderer): THREE.Texture {
  const pmrem = new PMREMGenerator(renderer);

  const envScene = new THREE.Scene();

  const domeCanvas = document.createElement("canvas");
  domeCanvas.width = 64;
  domeCanvas.height = 256;
  const ctx = domeCanvas.getContext("2d");
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, "#eef6ff");
    g.addColorStop(0.28, "#dbe7f5");
    g.addColorStop(0.5, "#b8c7db");
    g.addColorStop(0.68, "#8fa2ba");
    g.addColorStop(1.0, "#7488a3");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 256);
  }
  const domeTex = new THREE.CanvasTexture(domeCanvas);
  domeTex.colorSpace = THREE.SRGBColorSpace;
  envScene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(24, 24, 16),
      new THREE.MeshBasicMaterial({ map: domeTex, side: THREE.BackSide })
    )
  );

  const addSoftbox = (pos: [number, number, number], size: [number, number], colorHex: number, hdrGain: number) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(size[0], size[1]),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(colorHex).multiplyScalar(hdrGain), side: THREE.DoubleSide })
    );
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };

  addSoftbox([0, 11, 0], [16, 16], 0xffffff, 2.0);
  addSoftbox([9, 5.5, 9], [10, 8], 0xfff8ee, 2.8);
  addSoftbox([-9.5, 4.0, 8.5], [11, 8], 0xeaf4ff, 2.1);
  addSoftbox([8.5, 4.5, -9.5], [10, 8], 0xf0f7ff, 2.3);
  addSoftbox([-8.5, 4.0, -9.5], [10, 8], 0xe0f2fe, 2.2);
  addSoftbox([12, 0.8, 1.0], [3.2, 13], 0xffffff, 3.1);
  addSoftbox([-12, 0.8, -1.0], [3.2, 13], 0xe8f4ff, 2.7);
  addSoftbox([0, -10.5, 0], [18, 18], 0xdbeafe, 1.45);

  const envRT = pmrem.fromScene(envScene, 0.035);
  disposeTempScene(envScene, domeTex, pmrem);
  return envRT.texture;
}

/**
 * Build a sun-aligned procedural PMREM environment for sunlit interiors & architectural dioramas.
 * Aligns an HDR sun disc + sky dome + warm honey floor bounce directly with `sunDir`, so brass,
 * chrome, marble, oak, and plaster carry coherent warm indirect reflections instead of cool grey.
 */
export function createSunlitPmremEnv(
  renderer: WebGPURenderer,
  envSpec: ResolvedLightingSpec["environment"],
  sunSpec: ResolvedLightingSpec["sun"]
): THREE.Texture {
  const key = `${envSpec.sky_color}|${envSpec.horizon_color}|${envSpec.floor_color}|${sunSpec.color}|${sunSpec.dir.map((n) => n.toFixed(2)).join(",")}`;
  let byKey = sunlitPmremCache.get(renderer);
  if (!byKey) {
    byKey = new Map();
    sunlitPmremCache.set(renderer, byKey);
  }
  const hit = byKey.get(key);
  if (hit) return hit;

  const pmrem = new PMREMGenerator(renderer);

  const envScene = new THREE.Scene();

  const domeCanvas = document.createElement("canvas");
  domeCanvas.width = 64;
  domeCanvas.height = 256;
  const ctx = domeCanvas.getContext("2d");
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, envSpec.sky_color);
    g.addColorStop(0.36, envSpec.horizon_color);
    g.addColorStop(0.52, envSpec.horizon_color);
    g.addColorStop(0.68, envSpec.floor_color);
    g.addColorStop(1.0, envSpec.floor_color);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 256);
  }
  const domeTex = new THREE.CanvasTexture(domeCanvas);
  domeTex.colorSpace = THREE.SRGBColorSpace;
  envScene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(24, 24, 16),
      new THREE.MeshBasicMaterial({ map: domeTex, side: THREE.BackSide })
    )
  );

  const sunDir = new THREE.Vector3(...sunSpec.dir);
  if (sunDir.lengthSq() < 1e-6) sunDir.set(-0.85, 0.48, -0.16);
  sunDir.normalize();

  const addCard = (dir: THREE.Vector3, dist: number, size: [number, number], color: string, hdrGain: number) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(size[0], size[1]),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(color).multiplyScalar(hdrGain),
        side: THREE.DoubleSide,
      })
    );
    mesh.position.copy(dir).multiplyScalar(dist);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };

  // Bright HDR sun disc + wide window sky glow along exact sun vector
  addCard(sunDir, 15, [4.6, 4.6], sunSpec.color, 5.2);
  addCard(sunDir, 16.5, [13.5, 9.5], envSpec.horizon_color, 2.2);

  // Warm opposite-wall indirect bounce card (reflects sunlit wall glow into shadowed faces)
  const oppDir = new THREE.Vector3(-sunDir.x, 0.25, -sunDir.z).normalize();
  addCard(oppDir, 14, [15, 11], envSpec.horizon_color, 1.45);

  // Soft zenith skylight canopy
  addCard(new THREE.Vector3(0, 1, 0), 14, [18, 18], envSpec.sky_color, 1.35);

  // Luminous warm honey floor bounce plate (eliminates grey undersides on tables & appliances!)
  addCard(new THREE.Vector3(0, -1, 0), 11, [20, 20], envSpec.floor_color, 1.55);

  const envRT = pmrem.fromScene(envScene, 0.032);
  disposeTempScene(envScene, domeTex, pmrem);
  if (byKey.size >= 6) {
    const oldest = byKey.keys().next().value;
    if (oldest) byKey.delete(oldest);
  }
  byKey.set(key, envRT.texture);
  return envRT.texture;
}

function disposeTempScene(envScene: THREE.Scene, domeTex: THREE.Texture, pmrem: PMREMGenerator) {
  envScene.traverse((obj) => {
    const m = obj as THREE.Mesh;
    m.geometry?.dispose();
    if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
    else m.material?.dispose();
  });
  domeTex.dispose();
  pmrem.dispose();
}

/**
 * Procedural daylight opening backdrop texture for FrontSide-only window portals.
 * Reads as bright warm afternoon daylight from inside the room while staying completely
 * invisible from outside the cutaway shell (`side: THREE.FrontSide`).
 */
function createDaylightPortalTexture(portal: LightingPortalSpec): THREE.CanvasTexture {
  const w = 512;
  const h = 512;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");

  const style = (portal.style || "warm_courtyard").toLowerCase();
  const topColor = portal.color || "#eef6ff";
  const horizonColor = portal.horizon_color || "#ffe7ba";
  const foliageTint = portal.foliage_tint || "#8ca14e";

  if (ctx) {
    // 1. Radiant sunlit sky gradient
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    if (style === "softbox") {
      sky.addColorStop(0.0, "#ffffff");
      sky.addColorStop(1.0, horizonColor);
    } else {
      sky.addColorStop(0.0, topColor);
      sky.addColorStop(0.46, "#fff6e2");
      sky.addColorStop(0.74, horizonColor);
      sky.addColorStop(1.0, "#f2ce96");
    }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    if (style === "warm_courtyard") {
      const rand = mulberry32(8119);
      // 1b. Luminous warm afternoon sky band at top
      const clearSky = ctx.createLinearGradient(0, 0, 0, h * 0.28);
      clearSky.addColorStop(0, "#d4e7fb");
      clearSky.addColorStop(0.55, "#f2f4ec");
      clearSky.addColorStop(1, "#fff2d6");
      ctx.fillStyle = clearSky;
      ctx.fillRect(0, 0, w, h * 0.28);

      // 2. Sunlit warm limestone apartment facade across the courtyard (single-pass offscreen blur!)
      const layer = document.createElement("canvas");
      layer.width = w;
      layer.height = h;
      const lctx = layer.getContext("2d") || ctx;
      lctx.clearRect(0, 0, w, h);

      // Subtle zinc cornice strip near top edge (keeps upper window panes airy & golden)
      lctx.fillStyle = "#8a95a0";
      lctx.fillRect(0, h * 0.04, w, h * 0.055);
      lctx.fillStyle = "#efe0c6";
      lctx.fillRect(0, h * 0.095, w, h * 0.025);

      // Sun-drenched warm cream limestone facade
      const facadeGrad = lctx.createLinearGradient(0, h * 0.11, 0, h * 0.92);
      facadeGrad.addColorStop(0, "#fbf0dc");
      facadeGrad.addColorStop(0.45, "#f0dfc0");
      facadeGrad.addColorStop(1, "#d8bd92");
      lctx.fillStyle = facadeGrad;
      lctx.fillRect(0, h * 0.11, w, h * 0.85);

      // Delicate sunlit ashlar cornice lines
      for (const frac of [0.12, 0.38, 0.66]) {
        lctx.fillStyle = "#fff8e8";
        lctx.fillRect(0, h * frac, w, 6);
        lctx.fillStyle = "rgba(138, 112, 82, 0.24)";
        lctx.fillRect(0, h * frac + 6, w, 4);
      }

      // Tall classic courtyard French windows with golden-sky reflections & slim iron railings
      for (let row = 0; row < 3; row++) {
        const wy = h * (0.16 + row * 0.26);
        for (let col = 0; col < 5; col++) {
          const wx = 26 + col * 98;
          lctx.fillStyle = "rgba(155, 132, 102, 0.34)";
          lctx.fillRect(wx - 4, wy - 4, 54, 102);
          lctx.fillStyle = "rgba(74, 82, 92, 0.56)";
          lctx.fillRect(wx, wy, 46, 94);
          lctx.fillStyle = "rgba(255, 246, 224, 0.42)";
          lctx.fillRect(wx + 3, wy + 3, 18, 40);
          lctx.fillRect(wx + 24, wy + 3, 18, 40);
          lctx.fillStyle = "rgba(246, 234, 210, 0.58)";
          lctx.fillRect(wx + 21, wy, 3, 94);
          lctx.fillStyle = "rgba(46, 50, 56, 0.58)";
          lctx.fillRect(wx - 4, wy + 66, 54, 4);
          lctx.fillRect(wx - 4, wy + 90, 54, 4);
          for (let b = 0; b < 6; b++) {
            lctx.fillRect(wx + b * 9, wy + 68, 2, 24);
          }
        }
      }
      ctx.save();
      ctx.filter = "blur(1.4px)";
      ctx.drawImage(layer, 0, 0);
      ctx.restore();

      // 3. Organic golden-backlit courtyard tree foliage clusters (single-pass offscreen blur!)
      lctx.clearRect(0, 0, w, h);
      const clusters = [
        { x: 0.14, y: 0.72, spread: 135, n: 65 },
        { x: 0.52, y: 0.78, spread: 165, n: 75 },
        { x: 0.88, y: 0.68, spread: 145, n: 68 },
        { x: 0.32, y: 0.58, spread: 105, n: 40 },
        { x: 0.74, y: 0.52, spread: 115, n: 42 },
      ];
      for (const cl of clusters) {
        for (let i = 0; i < cl.n; i++) {
          const ang = rand() * Math.PI * 2;
          const dist = Math.pow(rand(), 0.75) * cl.spread;
          const lx = cl.x * w + Math.cos(ang) * dist;
          const ly = cl.y * h + Math.sin(ang) * dist * 0.72;
          const lLen = 10 + rand() * 19;
          const lWid = 5 + rand() * 10;
          const pick = rand();
          if (pick > 0.58) {
            lctx.fillStyle = "#ebda72";
            lctx.globalAlpha = 0.86;
          } else if (pick > 0.24) {
            lctx.fillStyle = foliageTint;
            lctx.globalAlpha = 0.88;
          } else {
            lctx.fillStyle = "#526c28";
            lctx.globalAlpha = 0.76;
          }
          lctx.save();
          lctx.translate(lx, ly);
          lctx.rotate(rand() * Math.PI * 2);
          lctx.beginPath();
          lctx.moveTo(-lLen, 0);
          lctx.quadraticCurveTo(0, -lWid * 1.4, lLen, 0);
          lctx.quadraticCurveTo(0, lWid * 1.4, -lLen, 0);
          lctx.closePath();
          lctx.fill();
          lctx.restore();
        }
      }
      lctx.globalAlpha = 1.0;
      ctx.save();
      ctx.filter = "blur(1.8px)";
      ctx.drawImage(layer, 0, 0);
      ctx.restore();
    }

    // 4. Warm afternoon sun wash pouring diagonally from upper-left
    const glow = ctx.createRadialGradient(w * 0.18, h * 0.12, 12, w * 0.24, h * 0.18, w * 0.92);
    glow.addColorStop(0, "rgba(255, 249, 224, 0.62)");
    glow.addColorStop(0.45, "rgba(255, 232, 182, 0.24)");
    glow.addColorStop(1, "rgba(255, 214, 150, 0.0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Create FrontSide-only daylight opening portals declared in `[[lighting.portals]]`.
 * Portals do not cast shadows (sunlight passes straight through) and are tagged `skipGTAO = true`.
 */
export function buildDaylightPortals(
  portals: LightingPortalSpec[],
  bpToWorld: number,
  onAssetReady?: () => void
): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = "bluedraft_lighting_portals";
  const disposables: Array<{ dispose: () => void }> = [];
  let disposed = false;

  for (const p of portals) {
    const w = Math.max(0.01, (p.size[0] || 1000) * bpToWorld);
    const h = Math.max(0.01, (p.size[1] || 1000) * bpToWorld);
    const fallbackTex = createDaylightPortalTexture(p);
    const gain = Math.max(0.2, Math.min(4.0, p.intensity ?? 1.55));
    const mat = new THREE.MeshBasicMaterial({
      map: fallbackTex,
      color: new THREE.Color(1, 1, 1).multiplyScalar(gain),
      side: THREE.FrontSide,
      toneMapped: true,
    });
    if (p.map && typeof p.map === "string") {
      const loader = new THREE.TextureLoader();
      loader.load(
        p.map,
        (loadedTex) => {
          if (disposed) {
            loadedTex.dispose();
            return;
          }
          loadedTex.colorSpace = THREE.SRGBColorSpace;
          loadedTex.anisotropy = 8;
          loadedTex.needsUpdate = true;
          mat.map = loadedTex;
          mat.needsUpdate = true;
          disposables.push(loadedTex);
          onAssetReady?.();
        },
        undefined,
        () => {
          // Keep procedural daylight fallback on network/404 error
        }
      );
    }
    const geo = new THREE.PlaneGeometry(w, h);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `lighting_portal_${p.id}`;
    mesh.position.set(p.pos[0] * bpToWorld, p.pos[1] * bpToWorld, p.pos[2] * bpToWorld);

    const n = new THREE.Vector3(...(p.normal || [1, 0, 0]));
    if (n.lengthSq() < 1e-6) n.set(1, 0, 0);
    n.normalize();
    if (n.z < -0.9999) {
      mesh.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    } else {
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    }

    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.userData.skipGTAO = true;
    mesh.userData.isLightingPortal = true;
    group.add(mesh);
    disposables.push(geo, mat, fallbackTex);
  }

  return {
    group,
    dispose: () => {
      disposed = true;
      group.removeFromParent();
      for (const d of disposables) d.dispose();
    },
  };
}

/**
 * Optional 3D architectural blueprint drafting linework around cutaway rooms (`[lighting.drafting_lines]`).
 * Draws crisp floorplan perimeter extensions, corner dimension ticks, door swing arc, and cutaway wall guides.
 */
export function buildDraftingLines(
  draft: LightingDraftingSpec,
  bounds: THREE.Box3,
  bpToWorld: number
): { group: THREE.Group; dispose: () => void } | null {
  if (!draft.enabled || bounds.isEmpty()) return null;
  const group = new THREE.Group();
  group.name = "bluedraft_drafting_lines";

  const pts: number[] = [];
  const seg = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number) => {
    pts.push(x1, y1, z1, x2, y2, z2);
  };

  const y0 = bounds.min.y + 0.036;
  const yTop = bounds.max.y;
  const x0 = bounds.min.x;
  const x1 = bounds.max.x;
  const z0 = bounds.min.z;
  const z1 = bounds.max.z;
  const pad = 0.055;
  const ext = 0.30;
  const ox0 = x0 - pad;
  const ox1 = x1 + pad;
  const oz0 = z0 - pad;
  const oz1 = z1 + pad;

  const chDx = draft.chamfer_corner ? draft.chamfer_corner[0] * bpToWorld : 0;
  const chDz = draft.chamfer_corner ? draft.chamfer_corner[1] * bpToWorld : 0;

  // Outer blueprint perimeter frame cleanly outside the floor slab
  seg(ox0 - ext, y0, oz1, ox1 + 0.16, y0, oz1);
  seg(ox0, y0, oz0 - 0.16, ox0, y0, oz1 + ext);
  seg(ox0 - 0.16, y0, oz0, ox1 + ext, y0, oz0);
  seg(ox1, y0, oz0 - 0.16, ox1, y0, oz1 + 0.16);
  // Secondary parallel double plan-section line offset outward (with optional corner cut outside floor)
  const off = 0.072;
  if (chDx > 0.05 && chDz > 0.05) {
    seg(ox0 - 0.18, y0, oz1 + off, ox1 - chDx * 0.45, y0, oz1 + off);
    seg(ox1 - chDx * 0.45, y0, oz1 + off, ox1 + off, y0, oz1 - chDz * 0.45);
    seg(ox1 + off, y0, oz1 - chDz * 0.45, ox1 + off, y0, oz0 - 0.08);
  } else {
    seg(ox0 - 0.18, y0, oz1 + off, ox1 + off, y0, oz1 + off);
    seg(ox1 + off, y0, oz1 + off, ox1 + off, y0, oz0 - 0.08);
  }

  // Architectural floor-level door swing quarter-arc (front-left, raised cleanly above floor slab!)
  if (draft.door_swing && draft.door_swing.length === 3) {
    const hx = draft.door_swing[0] * bpToWorld;
    const hz = draft.door_swing[1] * bpToWorld;
    const r = Math.max(0.2, draft.door_swing[2] * bpToWorld);
    const steps = 20;
    const aStart = 0;
    const aEnd = -Math.PI * 0.46;
    const leafX = hx + Math.cos(aEnd) * r;
    const leafZ = hz + Math.sin(aEnd) * r;
    seg(hx, y0 + 0.002, hz, leafX, y0 + 0.002, leafZ);
    seg(hx + 0.020, y0 + 0.002, hz, leafX + 0.020, y0 + 0.002, leafZ);
    for (let i = 0; i < steps; i++) {
      const a0 = aStart + ((aEnd - aStart) * i) / steps;
      const a1 = aStart + ((aEnd - aStart) * (i + 1)) / steps;
      seg(
        hx + Math.cos(a0) * r,
        y0 + 0.002,
        hz + Math.sin(a0) * r,
        hx + Math.cos(a1) * r,
        y0 + 0.002,
        hz + Math.sin(a1) * r
      );
    }
  }

  // Subtle architectural wall cutaway elevation/extension guidelines (tight to cutaway wall top!)
  if (draft.wall_extensions !== false) {
    const wallTopY = y0 + (yTop - y0) * 0.96;
    // West upper parapet guide
    seg(x0 - 0.015, wallTopY + 0.06, z0 - 0.08, x0 - 0.015, wallTopY + 0.06, z0 + 2.86);
    // North-East architectural elevation box & dimension extension ticks
    seg(x0 + 1.05, wallTopY + 0.08, z0 - 0.015, x1 + 0.28, wallTopY + 0.08, z0 - 0.015);
    seg(x1 + 0.015, wallTopY + 0.08, z0 - 0.015, x1 + 0.015, wallTopY + 0.08, z0 + 0.85);
    seg(x1 + 0.16, y0, z0 - 0.015, x1 + 0.16, wallTopY + 0.16, z0 - 0.015);
    seg(x1 + 0.015, y0, z0 + 0.65, x1 + 0.015, wallTopY + 0.10, z0 + 0.65);
    seg(x1 + 0.015, y0 + 0.89, z0 - 0.015, x1 + 0.16, y0 + 0.89, z0 - 0.015);
    seg(x1 + 0.015, y0 + 0.89, z0 - 0.015, x1 + 0.015, y0 + 0.89, z0 + 0.65);
    for (const tx of [x0 + 1.15, x0 + 2.4, x1 - 0.35, x1 + 0.16]) {
      seg(tx, wallTopY + 0.04, z0 - 0.015, tx, wallTopY + 0.12, z0 - 0.015);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  const normals = new Float32Array(pts.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  const mat = new THREE.LineBasicMaterial({
    color: new THREE.Color(draft.color || "#d6ecff"),
    transparent: true,
    opacity: Math.max(0.08, Math.min(0.95, draft.opacity ?? 0.42)),
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.name = "architectural_drafting_lines";
  lines.castShadow = false;
  lines.receiveShadow = false;
  lines.userData.skipGTAO = true;
  lines.userData.isDraftingLine = true;
  group.add(lines);

  return {
    group,
    dispose: () => {
      group.removeFromParent();
      geo.dispose();
      mat.dispose();
    },
  };
}

interface BotanicalSssUniforms {
  uBdSunDir: UniformNode<"vec3">;
  uBdSunColor: UniformNode<"color">;
  uBdSssStrength: UniformNode<"float">;
}

class BdBotanicalSssLightingModel extends PhysicalLightingModel {
  private uniforms: BotanicalSssUniforms;

  constructor(uniforms: BotanicalSssUniforms) {
    super(false, false, false, false, false, false);
    this.uniforms = uniforms;
  }

  finish(builder: any) {
    super.finish(builder);
    const { reflectedLight } = builder.context;
    const bdSunView = normalize(cameraViewMatrix.mul(vec4(this.uniforms.uBdSunDir, 0.0)).xyz);
    const bdTransDir = normalize(bdSunView.negate().add(normalView.mul(0.45)));
    const bdBacklit = pow(clamp(dot(positionViewDirection, bdTransDir), 0.0, 1.0), 3.0);
    const bdWrap = clamp(dot(normalView.negate(), bdSunView).mul(0.5).add(0.5), 0.0, 1.0).mul(0.22);
    reflectedLight.directDiffuse.addAssign(
      diffuseColor.rgb
        .mul(this.uniforms.uBdSunColor)
        .mul(bdBacklit.mul(0.45).add(bdWrap))
        .mul(this.uniforms.uBdSssStrength)
    );
  }
}

function upgradeBotanicalCutoutMaterial(
  mat: THREE.Material,
  opts?: { sunDir?: THREE.Vector3; sunColor?: THREE.Color; sssStrength?: number; isSkinned?: boolean }
): THREE.Material {
  const std = mat as THREE.MeshStandardMaterial;
  const matName = (std.name || "").toLowerCase();
  const isFurOrHair =
    Boolean(opts?.isSkinned) ||
    Boolean((std as THREE.MeshPhysicalMaterial).sheen && (std as THREE.MeshPhysicalMaterial).sheen > 0.01) ||
    Boolean(std.userData?.fur || std.userData?.hair || std.userData?.feather || std.userData?.bdFur || std.userData?.bdFurCard) ||
    /fur|hair|whisker|eyelid|feather|coat|skin/.test(matName);

  // Never route animal fur, hair cards, or skinned creature layers through botanical leaf backlighting.
  if (isFurOrHair) {
    if (std.alphaToCoverage) {
      std.alphaToCoverage = false;
      std.needsUpdate = true;
    }
    return mat;
  }

  const metalness = typeof std.metalness === "number" ? std.metalness : 0;
  const isFoliageCard =
    (std.alphaTest > 0 && std.side === THREE.DoubleSide && metalness < 0.25) ||
    Boolean(std.userData?.foliage || std.userData?.botanical);
  if (!isFoliageCard) return mat;

  const sunDir = opts?.sunDir ? opts.sunDir.clone().normalize() : new THREE.Vector3(-0.86, 0.48, -0.16).normalize();
  const sunColor = opts?.sunColor ? opts.sunColor.clone() : new THREE.Color("#ffd088");
  const sssStrength = opts?.sssStrength ?? 0.55;

  const existing = std.userData?.bdFoliageUniforms as BotanicalSssUniforms | undefined;
  if (existing && (mat as any).isNodeMaterial && std.userData?.__bdFoliagePatchedMat === mat) {
    existing.uBdSunDir.value.copy(sunDir);
    existing.uBdSunColor.value.copy(sunColor);
    existing.uBdSssStrength.value = sssStrength;
    std.alphaToCoverage = false;
    return mat;
  }

  const nodeMat = upgradeStandardToNodeMaterial(mat);
  nodeMat.alphaToCoverage = false;
  // Keep dielectric leaves deep and rich under bright PMREM studio/sky domes (no milky specular washout!)
  if (typeof nodeMat.envMapIntensity !== "number" || nodeMat.envMapIntensity > 0.52) {
    nodeMat.envMapIntensity = 0.52;
  }

  const uniforms: BotanicalSssUniforms = {
    uBdSunDir: uniform(sunDir),
    uBdSunColor: uniform(sunColor),
    uBdSssStrength: uniform(sssStrength),
  };
  nodeMat.userData = { ...nodeMat.userData, bdFoliageUniforms: uniforms, __bdFoliagePatchedMat: nodeMat };
  const sssModel = new BdBotanicalSssLightingModel(uniforms);
  (nodeMat as any).setupLightingModel = () => sssModel;
  nodeMat.needsUpdate = true;
  return nodeMat;
}

/**
 * Configure opaque vs transparent meshes cleanly for shadows, transparent-safe GTAO,
 * and generic botanical foliage shading (`alphaToCoverage` + sun-aligned backlit translucency
 * on dielectric `alphaTest > 0` + `DoubleSide` cutout cards) + TSL fur/feather shaders.
 */
export function prepareShadowReceivers(
  root: THREE.Object3D,
  enableShadows: boolean,
  opts?: { sunDir?: THREE.Vector3; sunColor?: THREE.Color; sssStrength?: number }
) {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.userData.isLightingPortal) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.userData.skipGTAO = true;
      return;
    }
    const isArr = Array.isArray(obj.material);
    const mats = isArr ? (obj.material as THREE.Material[]).slice() : [obj.material as THREE.Material];
    const isTransparent = mats.some((m) => {
      if (!m) return false;
      const anyM = m as THREE.MeshPhysicalMaterial;
      return (
        Boolean(anyM.transparent) ||
        (typeof anyM.opacity === "number" && anyM.opacity < 0.88) ||
        (typeof anyM.transmission === "number" && anyM.transmission > 0.05)
      );
    });
    const isCutout = mats.some((m) => {
      const anyM = m as THREE.MeshStandardMaterial | undefined;
      return Boolean(anyM && typeof anyM.alphaTest === "number" && anyM.alphaTest > 0.05);
    });
    const isSkinned = obj instanceof THREE.SkinnedMesh;
    if (isSkinned) {
      obj.frustumCulled = false;
    }
    let replaced = false;
    for (let i = 0; i < mats.length; i++) {
      const orig = mats[i];
      if (!orig) continue;
      let next = upgradeFurMaterial(orig, obj);
      next = upgradeBotanicalCutoutMaterial(next, opts ? { ...opts, isSkinned } : { isSkinned });
      if (next !== orig) {
        mats[i] = next;
        replaced = true;
      }
    }
    if (replaced) {
      obj.material = isArr ? mats : mats[0];
    }
    // Outer alpha-cutout skinned shells (fur layers, hair cards) skip castShadow to avoid
    // multi-layer shadow-map acne while the solid skinned core body casts crisp grounded shadows.
    obj.castShadow = enableShadows && !isTransparent && !(isSkinned && isCutout);
    obj.receiveShadow = enableShadows;
    if (isTransparent || isCutout) {
      obj.userData.skipGTAO = true;
    }
  });
}

export interface EditorialLightingHandle {
  spec: ResolvedLightingSpec;
  group: THREE.Group;
  envTexture: THREE.Texture;
  sunLight: THREE.SpotLight | THREE.DirectionalLight | null;
  dispose: () => void;
}

/**
 * Build and attach a complete domain-agnostic editorial sunlit lighting rig onto `scene`:
 * - Collimated shadow-casting Sun (`SpotLight` + procedural gobo cookie OR tight ortho `DirectionalLight`)
 * - Sun-aligned procedural PMREM environment (warm sun disc + sky + honey floor bounce)
 * - Shadowless upward floor bounce + opposite wall indirect bounce + subtle separation rim
 * - Optional FrontSide-only daylight portals (`[[lighting.portals]]`)
 */
export function createEditorialLightingRig(
  scene: THREE.Scene,
  renderer: WebGPURenderer,
  spec: ResolvedLightingSpec,
  bounds: THREE.Box3,
  bpToWorld = 0.001,
  onAssetReady?: () => void
): EditorialLightingHandle {
  const group = new THREE.Group();
  group.name = "bluedraft_editorial_lighting";
  const disposables: Array<{ dispose: () => void }> = [];

  const size = bounds.isEmpty() ? new THREE.Vector3(3, 2, 3) : bounds.getSize(new THREE.Vector3());
  const center = bounds.isEmpty() ? new THREE.Vector3(0, 1, 0) : bounds.getCenter(new THREE.Vector3());
  const radius = Math.max(size.length() * 0.5, 0.35);

  const sunDir = new THREE.Vector3(...spec.sun.dir);
  if (sunDir.lengthSq() < 1e-6) sunDir.set(-0.86, 0.48, -0.16);
  sunDir.normalize();

  // 1. Renderer tone mapping & shadow map configuration
  renderer.toneMapping = toThreeToneMapping(spec.tone_mapping);
  renderer.toneMappingExposure = spec.exposure;
  renderer.shadowMap.enabled = spec.sun.enabled;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  // 2. Sun-aligned procedural PMREM environment (cached per renderer — do not dispose on switch!)
  const envTexture = createSunlitPmremEnv(renderer, spec.environment, spec.sun);
  scene.environment = envTexture;
  scene.environmentIntensity = spec.environment.intensity;

  // 3. Primary Sun key light (SpotLight + gobo cookie when gobo != "none", else tight DirectionalLight)
  let sunLight: THREE.SpotLight | THREE.DirectionalLight | null = null;
  if (spec.sun.enabled) {
    const targetPos = new THREE.Vector3(
      center.x + size.x * 0.04,
      bounds.isEmpty() ? center.y : bounds.min.y + size.y * 0.24,
      center.z + size.z * 0.04
    );
    const goboTex = createGoboTexture(spec.sun.gobo, {
      scale: spec.sun.gobo_scale,
      contrast: spec.sun.gobo_contrast,
      softness: spec.sun.gobo_softness,
    });

    if (goboTex) {
      // Cached in goboTextureCache — do not dispose on switch!
      // Collimated far spotlight (`decay = 0, distance = 0`) projects sharp architectural shadows + foliage gobo!
      const dist = Math.max(radius * 5.2, 6.0);
      const coneAngle = Math.min(Math.PI * 0.32, Math.atan2(radius * 1.15, dist));
      const spot = new THREE.SpotLight(
        new THREE.Color(spec.sun.color),
        spec.sun.intensity,
        0,
        coneAngle,
        0.08,
        0
      );
      spot.position.copy(targetPos).addScaledVector(sunDir, dist);
      spot.target.position.copy(targetPos);
      spot.map = goboTex;
      spot.castShadow = true;
      spot.shadow.mapSize.set(2048, 2048);
      spot.shadow.bias = spec.sun.shadow_bias;
      spot.shadow.normalBias = spec.sun.shadow_normal_bias;
      spot.shadow.radius = spec.sun.shadow_radius;
      spot.shadow.camera.near = Math.max(dist - radius * 2.2, 0.3);
      spot.shadow.camera.far = dist + radius * 2.5;
      spot.shadow.camera.updateProjectionMatrix();
      group.add(spot, spot.target);
      sunLight = spot;
    } else {
      const dist = Math.max(radius * 2.8, 3.0);
      const dir = new THREE.DirectionalLight(new THREE.Color(spec.sun.color), spec.sun.intensity);
      dir.position.copy(targetPos).addScaledVector(sunDir, dist);
      dir.target.position.copy(targetPos);
      dir.castShadow = true;
      dir.shadow.mapSize.set(2048, 2048);
      dir.shadow.bias = spec.sun.shadow_bias;
      dir.shadow.normalBias = spec.sun.shadow_normal_bias;
      dir.shadow.radius = spec.sun.shadow_radius;
      const span = radius * 1.15;
      Object.assign(dir.shadow.camera, {
        left: -span,
        right: span,
        top: span,
        bottom: -span,
        near: 0.25,
        far: Math.max(dist + radius * 2.8, 14),
      });
      dir.shadow.camera.updateProjectionMatrix();
      group.add(dir, dir.target);
      sunLight = dir;
    }
  }

  // 4. Warm indirect bounce GI lights (shadowless — zero extra shadow passes)
  const hemi = new THREE.HemisphereLight(
    new THREE.Color(spec.environment.sky_color),
    new THREE.Color(spec.environment.floor_color),
    spec.environment.hemi_intensity
  );
  group.add(hemi);

  // Upward honey floor bounce (radiosity from sunlit oak/floor onto table undersides & cabinets)
  const floorBounce = new THREE.DirectionalLight(
    new THREE.Color(spec.environment.floor_color),
    spec.environment.bounce_intensity
  );
  floorBounce.position.set(center.x + radius * 0.35, center.y - radius * 2.0, center.z + radius * 0.25);
  floorBounce.target.position.copy(center);
  group.add(floorBounce, floorBounce.target);

  // Warm opposite-wall indirect bounce fill (lifts shaded vertical faces cleanly without cool grey wash)
  const wallBounce = new THREE.DirectionalLight(
    new THREE.Color(spec.environment.horizon_color),
    spec.environment.bounce_intensity * 0.62
  );
  wallBounce.position.set(
    center.x - sunDir.x * radius * 2.0,
    center.y + radius * 0.55,
    center.z - sunDir.z * radius * 2.0
  );
  wallBounce.target.position.copy(center);
  group.add(wallBounce, wallBounce.target);

  // Subtle cool cutaway separation rim
  if (spec.environment.rim_intensity > 0.001) {
    const rim = new THREE.DirectionalLight(
      new THREE.Color(spec.environment.rim_color),
      spec.environment.rim_intensity
    );
    rim.position.set(center.x + radius * 1.4, center.y + radius * 0.9, center.z + radius * 1.5);
    rim.target.position.copy(center);
    group.add(rim, rim.target);
  }

  // 5. Optional FrontSide-only daylight portals
  let portalHandle: { group: THREE.Group; dispose: () => void } | null = null;
  if (spec.portals.length > 0) {
    portalHandle = buildDaylightPortals(spec.portals, bpToWorld, onAssetReady);
    group.add(portalHandle.group);
  }

  // 6. Optional 3D architectural blueprint drafting lines
  let draftingHandle: { group: THREE.Group; dispose: () => void } | null = null;
  if (spec.drafting_lines?.enabled) {
    draftingHandle = buildDraftingLines(spec.drafting_lines, bounds, bpToWorld);
    if (draftingHandle) group.add(draftingHandle.group);
  }

  // Sync sun direction & color into any upgraded botanical alpha-cutout materials in the scene
  const sunColorObj = new THREE.Color(spec.sun.color);
  prepareShadowReceivers(scene, spec.sun.enabled, {
    sunDir,
    sunColor: sunColorObj,
    sssStrength: spec.sun.enabled ? Math.min(1.0, spec.sun.intensity * 0.22) : 0.25,
  });

  scene.add(group);
  if (sunLight?.shadow) {
    sunLight.shadow.needsUpdate = true;
  }

  return {
    spec,
    group,
    envTexture,
    sunLight,
    dispose: () => {
      portalHandle?.dispose();
      draftingHandle?.dispose();
      group.removeFromParent();
      for (const d of disposables) d.dispose();
    },
  };
}

export interface StagePostHandle {
  postProcessing: RenderPipeline;
  active: boolean;
  resize: (width: number, height: number, pixelRatio?: number) => void;
  render: () => void;
  dispose: () => void;
}

/**
 * Alpha-safe TSL `RenderPipeline` pipeline for `WebGPURenderer`:
 * `pass(scene, camera)` with MRT (`output`, `normal: normalView`) -> `ao()` (`GTAONode`) ->
 * alpha-preserving high-threshold `bloom()` (`BloomNode`) -> single AgX/ACES tone-mapping + sRGB output.
 * Automatically returns `null` when both `contact_ao` and `bloom` are disabled (zero cost for products!).
 */
export function createStagePostPipeline(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  postSpec: ResolvedLightingSpec["post"],
  width: number,
  height: number,
  opts?: { allowPost?: boolean; samples?: number }
): StagePostHandle | null {
  const allowPost = opts?.allowPost ?? true;
  if (!allowPost || (!postSpec.contact_ao && !postSpec.bloom)) return null;

  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const msaaSamples = Math.max(0, Math.min(4, opts?.samples ?? 4));

  const postProcessing = new RenderPipeline(renderer);
  // Note: WebGPU cannot resolve multisampled depth textures for GTAONode sampling;
  // use MSAA when only bloom is active and full-DPR single-sample MRT when GTAO reads depth.
  const scenePass = pass(scene, camera, {
    type: THREE.HalfFloatType,
    samples: postSpec.contact_ao ? 0 : msaaSamples,
  });
  if (postSpec.contact_ao) {
    scenePass.setMRT(
      mrt({
        output,
        normal: normalView,
      })
    );
  }
  scenePass.setSize(Math.floor(w * renderer.getPixelRatio()), Math.floor(h * renderer.getPixelRatio()));

  const scenePassColor = scenePass.getTextureNode("output");
  let rgbNode: any = scenePassColor.rgb;
  let aoPass: ReturnType<typeof ao> | null = null;
  let bloomPass: ReturnType<typeof bloom> | null = null;

  if (postSpec.contact_ao) {
    const scenePassNormal = scenePass.getTextureNode("normal");
    const scenePassDepth = scenePass.getTextureNode("depth");
    aoPass = ao(scenePassDepth, scenePassNormal, camera);
    aoPass.resolutionScale = 0.75;
    aoPass.radius.value = Math.max(0.04, Math.min(1.2, postSpec.ao_radius));
    aoPass.distanceExponent.value = 2.0;
    aoPass.thickness.value = 1.0;
    aoPass.scale.value = 1.0;
    aoPass.samples.value = 16;
    aoPass.distanceFallOff.value = 1.0;

    const aoWeight = Math.max(0.1, Math.min(1.5, postSpec.ao_intensity));
    // Blend GTAO by intensity and restrict strictly to rendered pixels (scenePassColor.a > 0)
    const aoFactor = mix(float(1.0), aoPass.getTextureNode().r, float(aoWeight).mul(scenePassColor.a));
    rgbNode = rgbNode.mul(aoFactor);
  }

  if (postSpec.bloom) {
    bloomPass = bloom(
      scenePassColor,
      Math.max(0, Math.min(0.8, postSpec.bloom_strength)),
      Math.max(0, Math.min(1.0, postSpec.bloom_radius)),
      Math.max(0.85, postSpec.bloom_threshold)
    );
    // Keep bloom within rendered alpha so `alpha: true` transparent canvases stay crisp with zero opaque backdrop bleed!
    rgbNode = rgbNode.add(bloomPass.rgb.mul(scenePassColor.a));
  }

  postProcessing.outputNode = vec4(rgbNode, scenePassColor.a);
  postProcessing.outputColorTransform = true;
  postProcessing.needsUpdate = true;

  return {
    postProcessing,
    active: true,
    resize: (nextW: number, nextH: number, nextDpr?: number) => {
      // r187 PassNode works in physical pixels, matching renderer.getDrawingBufferSize().
      const dpr = nextDpr ?? renderer.getPixelRatio();
      scenePass.setSize(Math.max(1, Math.floor(nextW * dpr)), Math.max(1, Math.floor(nextH * dpr)));
    },
    render: () => {
      postProcessing.render();
    },
    dispose: () => {
      aoPass?.dispose();
      bloomPass?.dispose();
      scenePass.dispose();
      postProcessing.dispose();
    },
  };
}

export interface StudioLightRig {
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  under: THREE.DirectionalLight;
  setVisible: (visible: boolean) => void;
  updateForCamera: (
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    mode: StudioLightingMode,
    explodeRatio: number,
    isLightPaper: boolean
  ) => { exposure: number; envIntensity: number };
}

/**
 * Balanced 5-light camera-following product studio rig (`studio` | `bright` | `fixed`),
 * keeping hardware assemblies crisp at every orbit angle (Front, Side, Back, Top, Bottom).
 */
export function createStudioLightRig(scene: THREE.Scene): StudioLightRig {
  const hemi = new THREE.HemisphereLight(0xf1f5f9, 0x64748b, 0.82);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xfff9f2, 1.55);
  key.position.set(2.5, 3.8, 3.2);
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xe8f1fc, 0.88);
  fill.position.set(-2.8, 1.2, 2.4);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xc7e6ff, 1.05);
  rim.position.set(-2.2, 2.6, -3.0);
  scene.add(rim);

  const under = new THREE.DirectionalLight(0xdbeafe, 0.52);
  under.position.set(0.6, -3.2, 1.8);
  scene.add(under);
  scene.add(key.target, fill.target, rim.target, under.target);

  const camForward = new THREE.Vector3();
  const camRight = new THREE.Vector3();
  const camUp = new THREE.Vector3();
  const tmpPos = new THREE.Vector3();

  const setVisible = (visible: boolean) => {
    hemi.visible = visible;
    key.visible = visible;
    fill.visible = visible;
    rim.visible = visible;
    under.visible = visible;
  };

  const updateForCamera = (
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    mode: StudioLightingMode,
    explodeRatio: number,
    isLightPaper: boolean
  ) => {
    const ex = Math.max(0, Math.min(1, explodeRatio));

    if (mode === "fixed") {
      key.position.set(target.x + 2.6, target.y + 3.8, target.z + 3.0);
      fill.position.set(target.x - 2.8, target.y + 1.4, target.z + 2.4);
      rim.position.set(target.x - 2.4, target.y + 2.4, target.z - 3.0);
      under.position.set(target.x + 1.6, target.y - 2.8, target.z - 1.6);
    } else {
      camForward.copy(camera.position).sub(target);
      if (camForward.lengthSq() < 1e-8) camForward.set(0, 0, 1);
      camForward.normalize();

      camera.updateMatrixWorld();
      camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

      const d = 4.0;
      tmpPos
        .copy(target)
        .addScaledVector(camForward, d * 1.15)
        .addScaledVector(camRight, d * 0.92)
        .addScaledVector(camUp, d * 0.98);
      key.position.copy(tmpPos);

      tmpPos
        .copy(target)
        .addScaledVector(camForward, d * 0.95)
        .addScaledVector(camRight, -d * 1.15)
        .addScaledVector(camUp, -d * 0.28);
      fill.position.copy(tmpPos);

      tmpPos
        .copy(target)
        .addScaledVector(camForward, -d * 1.05)
        .addScaledVector(camRight, -d * 0.78)
        .addScaledVector(camUp, d * 0.92);
      rim.position.copy(tmpPos);

      tmpPos
        .copy(target)
        .addScaledVector(camForward, d * 0.72)
        .addScaledVector(camRight, d * 0.45)
        .addScaledVector(camUp, -d * 1.15);
      under.position.copy(tmpPos);
    }

    key.target.position.copy(target);
    fill.target.position.copy(target);
    rim.target.position.copy(target);
    under.target.position.copy(target);
    key.target.updateMatrixWorld();
    fill.target.updateMatrixWorld();
    rim.target.updateMatrixWorld();
    under.target.updateMatrixWorld();

    if (mode === "bright") {
      hemi.intensity = 1.18 + ex * 0.35;
      key.intensity = 1.85;
      fill.intensity = 1.32 + ex * 0.35;
      rim.intensity = 1.25 + ex * 0.25;
      under.intensity = 0.88 + ex * 0.25;
      return {
        exposure: isLightPaper ? 1.22 : 1.32,
        envIntensity: 1.48 + ex * 0.15,
      };
    }

    if (mode === "fixed") {
      hemi.intensity = 0.85 + ex * 0.45;
      key.intensity = 1.75;
      fill.intensity = 0.92 + ex * 0.45;
      rim.intensity = 1.22 + ex * 0.3;
      under.intensity = 0.62 + ex * 0.25;
      return {
        exposure: isLightPaper ? 1.08 : 1.14,
        envIntensity: 1.12 + ex * 0.15,
      };
    }

    hemi.intensity = 0.56 + ex * 0.42;
    key.intensity = 1.82;
    fill.intensity = 0.72 + ex * 0.42;
    rim.intensity = 1.28 + ex * 0.28;
    under.intensity = 0.5 + ex * 0.25;
    return {
      exposure: isLightPaper ? 1.06 : 1.12,
      envIntensity: 1.18 + ex * 0.18,
    };
  };

  return { hemi, key, fill, rim, under, setVisible, updateForCamera };
}
