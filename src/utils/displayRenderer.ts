/**
 * Digital Screens v2 — Physical Optical Display Shader, Live 3D Viewfinder Integration,
 * Real Web Audio FFT/VU, Embedded Screen OS (Boot Splash + Multi-Page), UV Capacitive Touch
 * & Universal Engineering Widgets for BlueDraft v0.5+ `[[sim.displays]]`.
 */
import * as THREE from "three";
import { MeshPhysicalNodeMaterial, type WebGPURenderer } from "three/webgpu";
import {
  Fn,
  clamp,
  dot,
  float,
  floor,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  sin,
  smoothstep,
  texture,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { SimDisplaySpec, SimTouchAction, SimValue, SimWidgetSpec } from "../types";
import { evalSimBool, evalSimExpr } from "@bluedraft/simulation/simEngine.ts";
import type { OpticalViewfinder } from "@bluedraft/viewer/opticalViewfinder.ts";
import type { LiveAudioTelemetry } from "@bluedraft/simulation/liveAudioEngine.ts";
import type { FirmwareInstance } from "./firmwareHost";

export interface MountedDisplay {
  spec: SimDisplaySpec;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  material: THREE.MeshPhysicalMaterial | THREE.MeshBasicMaterial;
  mesh: THREE.Mesh;
  parentMesh: THREE.Mesh;
  bounceLight: THREE.PointLight | null;
  touchRipple: { u: number; v: number; startMs: number } | null;
  lastDrawMs: number;
  lastHash: string;
  wasPowered: boolean;
  bootStartMs: number;
}

export interface DisplayRuntimeContext {
  nowMs?: number;
  renderer?: WebGPURenderer | null;
  viewfinder?: OpticalViewfinder | null;
  onViewfinderReady?: () => void;
  audio?: LiveAudioTelemetry | null;
  cameraYawRad?: number;
  cameraPitchRad?: number;
  activePage?: string | null;
  audioPage?: "tape" | "fft" | "scope";
  firmwareHosts?: Map<string, FirmwareInstance> | null;
}

export function triggerDisplayRipple(d: MountedDisplay, u: number, v: number) {
  d.touchRipple = {
    u: Math.max(0, Math.min(1, u)),
    v: Math.max(0, Math.min(1, v)),
    startMs: performance.now(),
  };
}

export interface DisplayTouchHit {
  action: SimTouchAction;
  localU: number;
  localV: number;
  widget?: SimWidgetSpec;
}

const THEME_PALETTES: Record<string, { bg: string; fg: string; accent: string; dim: string }> = {
  oled_mono: { bg: "#05070a", fg: "#f4f7fb", accent: "#ff5442", dim: "#596574" },
  oled_amber: { bg: "#090604", fg: "#ffb84d", accent: "#ff6b35", dim: "#6e4e24" },
  lcd_color: { bg: "#080c12", fg: "#f1f5f9", accent: "#38bdf8", dim: "#64748b" },
  eink: { bg: "#d9dfd6", fg: "#181d1a", accent: "#c23b2b", dim: "#6c766d" },
  hud_green: { bg: "#040d08", fg: "#4ade80", accent: "#fbbf24", dim: "#1e5638" },
  vfd_cyan: { bg: "#041114", fg: "#5eead4", accent: "#fb923c", dim: "#1a5259" },
  crt_green: { bg: "#030b06", fg: "#4ade80", accent: "#facc15", dim: "#194d2c" },
  analog_cream: { bg: "#f0ece1", fg: "#1b1d1f", accent: "#d94832", dim: "#7b786e" },
  analog_dark: { bg: "#14171c", fg: "#f1f5f9", accent: "#f97316", dim: "#64748b" },
};

function asNum(v: SimValue | undefined, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const n = parseFloat(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

export function formatBoundValue(val: SimValue | undefined, fmt?: string): string {
  if (val === undefined) return "";
  if (!fmt) {
    if (typeof val === "number") return Number.isInteger(val) ? String(val) : val.toFixed(1);
    return String(val);
  }
  const num = asNum(val, 0);
  switch (fmt) {
    case "mm:ss": {
      const clamped = Math.max(0, Math.ceil(num - 1e-4));
      const mins = Math.floor(clamped / 60);
      const secs = clamped % 60;
      return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    case "mm:ss.cc": {
      const clamped = Math.max(0, num);
      const mins = Math.floor(clamped / 60);
      const secs = Math.floor(clamped % 60);
      const cs = Math.floor((clamped - Math.floor(clamped)) * 100);
      return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
    }
    case "hh:mm:ss": {
      const clamped = Math.max(0, Math.floor(num));
      const h = Math.floor(clamped / 3600);
      const m = Math.floor((clamped % 3600) / 60);
      const s = clamped % 60;
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    case "shutter_frac": {
      if (num >= 0.99) return `${Math.round(num)}s`;
      if (num <= 1e-6) return "1/4000";
      const denom = Math.round(1 / num);
      return `1/${denom}`;
    }
    case "fstop":
      return `f/${num >= 10 ? Math.round(num) : num.toFixed(1)}`;
    case "focus_m":
      return num >= 14 ? "∞" : `${num.toFixed(1)}m`;
    case "ev": {
      const r = Math.round(num * 3) / 3;
      const sign = r > 0.05 ? "+" : "";
      return `${sign}${r.toFixed(1)} EV`;
    }
    case "fixed1":
      return num.toFixed(1);
    case "int":
      return String(Math.round(num));
    case "pad2":
      return String(Math.round(num)).padStart(2, "0");
    case "pad3":
      return String(Math.round(num)).padStart(3, "0");
    case "temp_c":
      return `${num.toFixed(1)}°C`;
    case "bar":
      return `${num.toFixed(1)} bar`;
    case "pct":
      return `${Math.round(num)}%`;
    case "sec1":
      return `${num.toFixed(1)}s`;
    default:
      return String(val);
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function resolveScreenShaderKind(spec: SimDisplaySpec): number {
  const th = (spec.theme || "oled_mono").toLowerCase();
  const gf = (spec.glass_finish || "").toLowerCase();
  if (th.startsWith("analog_") || gf === "analog") return 5; // printed analog dial behind glossy sapphire glass
  if (th === "eink" || gf === "eink") return 3; // matte reflective e-paper
  if (th.includes("crt") || th.includes("vfd") || gf === "crt") return 4; // phosphor scanline
  if (th === "lcd_color") return 2; // RGB stripe subpixels + IPS glass
  return 1; // OLED square dot-matrix
}

/**
 * Create a physically based optical screen material using TSL `MeshPhysicalNodeMaterial`
 * (native WebGPU):
 * - Self-luminous OLED/LCD/VFD/CRT pixels emit underneath glossy clearcoat cover glass (IOR 1.52)
 * - E-Ink renders as matte light-reactive paper (non-emissive)
 * - Analog dial renders as printed matte enamel face underneath glossy sapphire cover glass
 * - Zoom-adaptive subpixel microstructure + bezel shadow + diagonal AR sheen (0 KB textures!)
 */
function createOpticalScreenMaterial(
  spec: SimDisplaySpec,
  screenTexture: THREE.CanvasTexture,
  resW: number,
  resH: number
): THREE.MeshPhysicalMaterial {
  const kind = resolveScreenShaderKind(spec);
  const isEink = kind === 3;
  const isAnalog = kind === 5;
  const isCircle = (spec.shape || "rect").toLowerCase() === "circle";
  const isMatte = spec.glass_finish === "matte";
  const emissiveScale = isEink ? 0.0 : isAnalog ? (spec.emissive_intensity ?? 0.24) : (spec.emissive_intensity ?? 1.18);

  const material = new MeshPhysicalNodeMaterial({
    color: isEink || isAnalog ? 0xffffff : 0x05070a,
    emissive: isEink ? new THREE.Color(0x000000) : new THREE.Color(0xffffff),
    emissiveIntensity: emissiveScale,
    roughness: isEink ? 0.78 : isAnalog ? 0.14 : isMatte ? 0.24 : 0.045,
    metalness: 0.02,
    clearcoat: isEink ? 0.08 : isMatte ? 0.25 : 1.0,
    clearcoatRoughness: isMatte ? 0.2 : 0.035,
    ior: isAnalog ? 1.76 : 1.52,
    specularIntensity: isEink ? 0.12 : 0.92,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const buildOpticalRgb = Fn(() => {
    const suv = uv();
    const sampled = texture(screenTexture, suv);
    let rgb: any = sampled.rgb.toVar();

    // Subtle recessed inner bezel shadow (0.35mm glass-gap depth cue)
    const bezelShadow = isCircle
      ? smoothstep(0.0, 0.085, float(1.0).sub(length(suv.sub(0.5).mul(2.0))))
      : smoothstep(0.0, 0.032, min(min(suv.x, float(1.0).sub(suv.x)), min(suv.y, float(1.0).sub(suv.y))));
    rgb = rgb.mul(mix(0.64, 1.0, bezelShadow));

    // Subtle cover-glass anti-reflective (AR) optical diagonal sheen
    if (kind < 2.5 || kind > 3.5) {
      const diagCoord = suv.x.mul(0.72).add(suv.y.mul(0.52));
      const diag = smoothstep(0.18, 0.48, diagCoord).mul(smoothstep(0.86, 0.52, diagCoord));
      rgb = rgb.add(vec3(0.014, 0.018, 0.026).mul(diag).mul(bezelShadow));
    }

    // Zoom-adaptive subpixel microstructure (fades smoothly via fwidth -> 0 moire from afar!)
    if (kind < 4.5) {
      const pxCoord = suv.mul(vec2(resW, resH));
      const fw = max(fwidth(pxCoord), vec2(1e-4, 1e-4));
      const zoomVis = clamp(float(1.0).sub(max(fw.x, fw.y).mul(1.45)), 0.0, 1.0);
      const cell = fract(pxCoord);

      if (kind === 1) {
        // OLED square dot-matrix pitch
        const gap = smoothstep(0.0, 0.14, cell.x)
          .mul(smoothstep(1.0, 0.86, cell.x))
          .mul(smoothstep(0.0, 0.14, cell.y))
          .mul(smoothstep(1.0, 0.86, cell.y));
        rgb = rgb.mul(mix(1.0, float(0.78).add(gap.mul(0.34)), zoomVis.mul(0.72)));
      } else if (kind === 2) {
        // RGB vertical LCD subpixel triad
        const gx = smoothstep(0.0, 0.1, cell.y).mul(smoothstep(1.0, 0.9, cell.y));
        const triad = vec3(
          smoothstep(0.02, 0.12, cell.x).mul(smoothstep(0.35, 0.25, cell.x)),
          smoothstep(0.35, 0.45, cell.x).mul(smoothstep(0.68, 0.58, cell.x)),
          smoothstep(0.68, 0.78, cell.x).mul(smoothstep(0.98, 0.88, cell.x))
        );
        const lcdMask = vec3(0.68, 0.68, 0.68).add(triad.mul(0.62)).mul(float(0.85).add(gx.mul(0.15)));
        rgb = rgb.mul(mix(vec3(1.0, 1.0, 1.0), lcdMask, zoomVis.mul(0.52)));
      } else if (kind === 3) {
        // E-Ink matte paper micro-grain
        const grain = fract(sin(dot(floor(pxCoord.mul(1.5)), vec2(12.9898, 78.233))).mul(43758.5453));
        rgb = rgb.mul(mix(1.0, float(0.94).add(grain.mul(0.08)), zoomVis));
      } else {
        // VFD / CRT horizontal phosphor scanline mask
        const scan = float(0.72).add(sin(pxCoord.y.mul(6.2831853)).mul(0.28));
        rgb = rgb.mul(mix(1.0, scan, zoomVis.mul(0.65)));
      }
    }

    return vec4(rgb, sampled.a);
  });

  if (isEink || isAnalog) {
    material.colorNode = buildOpticalRgb();
    if (isAnalog) {
      material.emissiveNode = texture(screenTexture, uv()).rgb.mul(emissiveScale);
    }
  } else {
    material.emissiveNode = buildOpticalRgb().rgb.mul(emissiveScale);
  }

  return material as unknown as THREE.MeshPhysicalMaterial;
}

/**
 * Mount a physical optical CanvasTexture display quad parented to `parentMesh`.
 */
export function mountLiveDisplay(
  spec: SimDisplaySpec,
  parentMesh: THREE.Mesh,
  bpToWorld: number,
  rendering: "optical" | "portable" = "optical"
): MountedDisplay {
  const resW = Math.max(64, Math.min(1024, spec.resolution?.[0] ?? 256));
  const resH = Math.max(32, Math.min(1024, spec.resolution?.[1] ?? 128));
  const canvas = document.createElement("canvas");
  canvas.width = resW;
  canvas.height = resH;
  const ctx = canvas.getContext("2d")!;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.minFilter = THREE.LinearFilter;
  const wantCrispPixels = spec.pixelated === true || (spec.theme === "oled_mono" && resW <= 192);
  texture.magFilter = wantCrispPixels ? THREE.NearestFilter : THREE.LinearFilter;

  const material = rendering === "portable"
    ? new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.5, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
    : createOpticalScreenMaterial(spec, texture, resW, resH);

  const wM = spec.size_mm[0] * bpToWorld;
  const hM = spec.size_mm[1] * bpToWorld;
  const isCircle = (spec.shape || "rect").toLowerCase() === "circle";
  const geom = isCircle ? new THREE.CircleGeometry(wM * 0.5, 64) : new THREE.PlaneGeometry(wM, hM);
  const mesh = new THREE.Mesh(geom, material);
  mesh.name = `bd_live_display_${spec.id}`;
  mesh.renderOrder = 3;

  const normalW = new THREE.Vector3(...(spec.normal || [0, 0, 1])).normalize();
  let upW = new THREE.Vector3(...(spec.up || [0, 1, 0])).normalize();
  if (Math.abs(normalW.dot(upW)) > 0.98) {
    upW = new THREE.Vector3(0, 0, 1);
  }
  const rightW = new THREE.Vector3().crossVectors(upW, normalW).normalize();
  upW.crossVectors(normalW, rightW).normalize();

  parentMesh.updateWorldMatrix(true, false);

  let worldCenter: THREE.Vector3;
  const offsetM = (spec.offset_mm ?? 0.05) * bpToWorld;
  if (spec.pos) {
    worldCenter = new THREE.Vector3(
      spec.pos[0] * bpToWorld,
      spec.pos[1] * bpToWorld,
      spec.pos[2] * bpToWorld
    ).addScaledVector(normalW, offsetM);
  } else {
    const box = new THREE.Box3().setFromObject(parentMesh);
    const c = box.getCenter(new THREE.Vector3());
    const s = box.getSize(new THREE.Vector3());
    const halfAlongNormal =
      Math.abs(normalW.x) * s.x * 0.5 +
      Math.abs(normalW.y) * s.y * 0.5 +
      Math.abs(normalW.z) * s.z * 0.5;
    worldCenter = c.addScaledVector(normalW, halfAlongNormal + offsetM);
  }

  const invParent = parentMesh.matrixWorld.clone().invert();
  const localPos = worldCenter.clone().applyMatrix4(invParent);

  const worldRot = new THREE.Matrix4().makeBasis(rightW, upW, normalW);
  const parentRotInv = new THREE.Matrix4().extractRotation(parentMesh.matrixWorld).invert();
  const localRot = new THREE.Matrix4().multiplyMatrices(parentRotInv, worldRot);
  const localQuat = new THREE.Quaternion().setFromRotationMatrix(localRot);

  mesh.position.copy(localPos);
  mesh.quaternion.copy(localQuat);
  parentMesh.add(mesh);

  return {
    spec,
    canvas,
    ctx,
    texture,
    material,
    mesh,
    parentMesh,
    bounceLight: null,
    touchRipple: null,
    lastDrawMs: 0,
    lastHash: "",
    wasPowered: true,
    bootStartMs: 0,
  };
}

export function disposeMountedDisplay(d: MountedDisplay) {
  if (d.bounceLight) {
    d.mesh.remove(d.bounceLight);
    d.bounceLight.dispose();
    d.bounceLight = null;
  }
  d.parentMesh.remove(d.mesh);
  d.mesh.geometry.dispose();
  d.material.dispose();
  d.texture.dispose();
}

/**
 * Returns true while any mounted display has an active short-lived optical FX animation
 * (power-on boot splash or capacitive touch ripple) so Stage3D keeps rAF alive until it settles.
 */
export function hasActiveDisplayFx(displays: MountedDisplay[], nowMs = performance.now()): boolean {
  for (const d of displays) {
    if (d.bootStartMs > 0 && nowMs - d.bootStartMs < 760) return true;
    if (d.touchRipple && nowMs - d.touchRipple.startMs < 520) return true;
  }
  return false;
}

/**
 * UV Capacitive Touchscreen hit-tester: maps Three.js `hit.uv` (u: L->R, v: B->T)
 * to screen normalized coordinates (sx: 0..1 L->R, sy: 0..1 T->B) and resolves widget actions.
 */
export function hitTestDisplayUv(
  d: MountedDisplay,
  uv: THREE.Vector2,
  env: Record<string, SimValue>,
  runtime?: DisplayRuntimeContext
): DisplayTouchHit | null {
  const sx = Math.max(0, Math.min(1, uv.x));
  const sy = Math.max(0, Math.min(1, 1 - uv.y));
  const activePage = d.spec.page_var ? String(env[d.spec.page_var] ?? "") : runtime?.activePage || null;

  // 0. Full-screen Photo Gallery capacitive touch zones take top priority when gallery is open
  const widgets = d.spec.widgets || [];
  const vfWidget = widgets.find(
    (w) => w.kind === "viewfinder_sim" && (!w.visible_if || evalSimBool(w.visible_if, env))
  );
  if (vfWidget && runtime?.viewfinder?.galleryOpen) {
    if (sx > 0.72 && sy < 0.22) {
      return { action: { action: "cycle_page", value: "live" }, localU: sx, localV: sy, widget: vfWidget };
    }
    if (sx < 0.28) {
      return { action: { action: "gallery_prev" }, localU: sx, localV: sy, widget: vfWidget };
    }
    if (sx > 0.72) {
      return { action: { action: "gallery_next" }, localU: sx, localV: sy, widget: vfWidget };
    }
    return { action: { action: "cycle_page", value: "live" }, localU: sx, localV: sy, widget: vfWidget };
  }

  // 1. Check explicit widget `on_tap` hitboxes (top-most first)
  for (let i = widgets.length - 1; i >= 0; i--) {
    const w = widgets[i];
    if (!w.on_tap) continue;
    if (w.page && activePage && w.page !== activePage) continue;
    if (w.visible_if && !evalSimBool(w.visible_if, env)) continue;
    const [rx, ry, rw, rh] = w.rect;
    if (sx >= rx && sx <= rx + rw && sy >= ry && sy <= ry + rh) {
      return {
        action: w.on_tap,
        localU: (sx - rx) / Math.max(rw, 1e-4),
        localV: (sy - ry) / Math.max(rh, 1e-4),
        widget: w,
      };
    }
  }

  // 2. Smart built-in capacitive touch on `viewfinder_sim` (Gallery badge + Touch-to-Focus AF!)
  if (vfWidget) {
    const [rx, ry, rw, rh] = vfWidget.rect;
    if (sx >= rx && sx <= rx + rw && sy >= ry && sy <= ry + rh) {
      const lu = (sx - rx) / Math.max(rw, 1e-4);
      const lv = (sy - ry) / Math.max(rh, 1e-4);
      const vf = runtime?.viewfinder;

      // Live Viewfinder: tapping bottom-left GAL pill (clear of top HUD & histogram) opens gallery
      if (vf && vf.photos.length > 0 && lu < 0.24 && lv > 0.66 && lv < 0.80) {
        return { action: { action: "cycle_page", value: "gallery" }, localU: lu, localV: lv, widget: vfWidget };
      }

      // Anywhere else on the viewfinder => real Touch-to-Focus AF lock!
      return { action: { action: "touch_focus" }, localU: lu, localV: lv, widget: vfWidget };
    }
  }

  // 3. Built-in capacitive Screen OS page cycling on Audio OLEDs (Tape -> FFT -> Scope!)
  const hasAudioWidget = widgets.some((w) =>
    ["waveform", "vu_meter", "spectrum_fft", "oscilloscope"].includes(w.kind)
  );
  if (hasAudioWidget) {
    return { action: { action: "cycle_page", value: "audio_next" }, localU: sx, localV: sy };
  }

  return null;
}

/**
 * Redraw a mounted display canvas from declarative simulation state + live 3D viewfinder / Web Audio telemetry.
 */
export function renderLiveDisplay(
  d: MountedDisplay,
  env: Record<string, SimValue>,
  clockSec: number,
  force = false,
  runtime?: DisplayRuntimeContext
): boolean {
  const nowMs = runtime?.nowMs ?? performance.now();
  if (!force && nowMs - d.lastDrawMs < 38) return false;

  const { spec, ctx, canvas } = d;
  const W = canvas.width;
  const H = canvas.height;
  const pal = THEME_PALETTES[spec.theme || "oled_mono"] || THEME_PALETTES.oled_mono;
  const bg = spec.bg_color || pal.bg;
  const fg = spec.fg_color || pal.fg;
  const accent = spec.accent_color || pal.accent;
  const dim = pal.dim;

  const powered = spec.power_var ? evalSimBool(spec.power_var, env) : true;
  if (powered && !d.wasPowered) {
    d.bootStartMs = nowMs;
  } else if (!powered && d.wasPowered) {
    runtime?.firmwareHosts?.get(spec.id)?.onPowerOff();
  }
  d.wasPowered = powered;
  d.lastDrawMs = nowMs;

  ctx.save();
  ctx.clearRect(0, 0, W, H);
  if ((spec.shape || "rect").toLowerCase() === "circle") {
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, Math.min(W, H) * 0.5, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
  } else {
    roundRectPath(ctx, 0, 0, W, H, spec.corner_radius_px ?? 6);
    ctx.clip();
  }

  if (!powered) {
    if (d.bounceLight) d.bounceLight.intensity = 0;
    ctx.fillStyle = spec.theme === "eink" ? "#cfd5cc" : "#040608";
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 2;
    ctx.strokeRect(2, 2, W - 4, H - 4);
    ctx.restore();
    d.texture.needsUpdate = true;
    return true;
  }

  // Dynamically tint physical screen-glow bounce light to match live display content
  if (d.bounceLight) {
    const tr = String(env.transport ?? "");
    const vf = runtime?.viewfinder;
    if (tr === "REC" || runtime?.audio?.micRecording) {
      d.bounceLight.color.setHex(0xff4a38);
      d.bounceLight.intensity = 0.085;
    } else if (runtime?.audioPage === "fft" || runtime?.audioPage === "scope") {
      d.bounceLight.color.setHex(0x38bdf8);
      d.bounceLight.intensity = 0.075;
    } else if (vf && (spec.widgets || []).some((w) => w.kind === "viewfinder_sim")) {
      d.bounceLight.color.setHex(
        vf.sceneId === "neon" ? 0x38bdf8 : vf.sceneId === "lab" ? 0xe2e8f0 : 0xffbe76
      );
      d.bounceLight.intensity = 0.07;
    } else {
      d.bounceLight.color.set(fg);
      d.bounceLight.intensity = 0.045;
    }
  }

  // Authentic 0.65s power-on boot splash when waking up from powered-off state!
  const bootElapsed = d.bootStartMs > 0 ? (nowMs - d.bootStartMs) / 650 : 2;
  if (bootElapsed < 1.0) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    const barW = W * Math.min(1, bootElapsed * 2.2);
    ctx.fillStyle = fg;
    ctx.globalAlpha = Math.sin(bootElapsed * Math.PI);
    ctx.fillRect((W - barW) * 0.5, H * 0.5 - 1, barW, 2);
    const logo = spec.boot_logo || spec.id.toUpperCase().replace(/_/g, " ");
    ctx.font = `800 ${Math.max(10, Math.floor(H * 0.22))}px ui-monospace, "SF Mono", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(logo, W * 0.5, H * 0.36, W * 0.85);
    ctx.globalAlpha = 1;
    ctx.restore();
    d.texture.needsUpdate = true;
    return true;
  }

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Project-local firmware display hook (100% domain-agnostic Canvas2D framebuffer!)
  const fw = runtime?.firmwareHosts?.get(spec.id);
  if (fw) {
    fw.render(ctx, W, H, env);
  }

  // Full-screen In-Camera Photo Gallery supersedes sibling live-view HUD widgets cleanly
  const vfRuntime = runtime?.viewfinder || null;
  if (vfRuntime?.galleryOpen && (spec.widgets || []).some((w) => w.kind === "viewfinder_sim")) {
    drawPhotoGallery(ctx, 0, 0, W, H, "#f1f5f9", "#38bdf8", vfRuntime);
    drawTouchRippleOverlay(ctx, W, H, d.touchRipple, nowMs);
    ctx.restore();
    d.texture.needsUpdate = true;
    return true;
  }

  // Built-in Audio Screen OS Pages ("fft" 24-band spectrum analyzer & "scope" triggered oscilloscope!)
  const isAudioScreen = (spec.widgets || []).some((w) =>
    ["waveform", "vu_meter", "spectrum_fft", "oscilloscope"].includes(w.kind)
  );
  if (isAudioScreen && (runtime?.audioPage === "fft" || runtime?.audioPage === "scope")) {
    drawAudioOsPage(ctx, W, H, runtime.audioPage, env, fg, accent, dim, clockSec, runtime.audio || null);
    drawTouchRippleOverlay(ctx, W, H, d.touchRipple, nowMs);
    ctx.restore();
    d.texture.needsUpdate = true;
    return true;
  }

  const activePage = spec.page_var ? String(env[spec.page_var] ?? "") : runtime?.activePage || null;

  for (const w of spec.widgets || []) {
    if (w.page && activePage && w.page !== activePage) continue;
    if (w.visible_if && !evalSimBool(w.visible_if, env)) continue;
    if (w.blink_if && evalSimBool(w.blink_if, env) && Math.sin(clockSec * Math.PI * 3.2) < 0) {
      continue;
    }

    const rx = w.rect[0] * W;
    const ry = w.rect[1] * H;
    const rw = w.rect[2] * W;
    const rh = w.rect[3] * H;
    const wColor = w.color || fg;

    switch (w.kind) {
      case "viewfinder_sim":
        drawViewfinderSim(ctx, rx, ry, rw, rh, w, env, clockSec, runtime);
        break;
      case "photo_gallery":
        drawPhotoGallery(ctx, rx, ry, rw, rh, fg, accent, runtime?.viewfinder || null);
        break;
      case "histogram":
        drawHistogram(ctx, rx, ry, rw, rh, w, env, wColor, runtime);
        break;
      case "meter_scale":
        drawMeterScale(ctx, rx, ry, rw, rh, w, env, fg, accent, dim);
        break;
      case "waveform":
        drawWaveform(ctx, rx, ry, rw, rh, w, env, wColor, accent, dim, clockSec, runtime?.audio || null);
        break;
      case "vu_meter":
        drawVuMeter(ctx, rx, ry, rw, rh, w, env, wColor, accent, dim, clockSec, runtime?.audio || null);
        break;
      case "spectrum_fft":
        drawSpectrumFft(ctx, rx, ry, rw, rh, w, env, wColor, accent, dim, clockSec, runtime?.audio || null);
        break;
      case "oscilloscope":
        drawOscilloscope(ctx, rx, ry, rw, rh, w, env, wColor, dim, clockSec, runtime?.audio || null);
        break;
      case "dial_gauge":
        drawDialGauge(ctx, rx, ry, rw, rh, w, env, wColor, accent, dim);
        break;
      case "analog_gauge":
        drawAnalogGauge(ctx, rx, ry, rw, rh, w, env, bg, wColor, accent, dim);
        break;
      case "radar":
        drawRadar(ctx, rx, ry, rw, rh, w, env, wColor, accent, dim, clockSec);
        break;
      case "horizon":
        drawHorizon(ctx, rx, ry, rw, rh, w, env, wColor, accent);
        break;
      case "seven_seg":
        drawSevenSeg(ctx, rx, ry, rw, rh, w, env, wColor, dim);
        break;
      case "bar":
        drawBarGauge(ctx, rx, ry, rw, rh, w, env, wColor, accent, dim);
        break;
      case "badge":
        drawBadge(ctx, rx, ry, rw, rh, w, env, bg, wColor, accent);
        break;
      case "timecode":
      case "text":
        drawTextWidget(ctx, rx, ry, rw, rh, w, env, wColor);
        break;
      case "icon_toggle":
        drawIconToggle(ctx, rx, ry, rw, rh, w, env, wColor, dim);
        break;
      case "divider":
        ctx.fillStyle = w.color || dim;
        ctx.globalAlpha = 0.5;
        ctx.fillRect(rx, ry, rw, Math.max(1, rh));
        ctx.globalAlpha = 1;
        break;
      case "rect":
        ctx.fillStyle = w.bg_color || w.color || "rgba(0,0,0,0.6)";
        roundRectPath(ctx, rx, ry, rw, rh, 4);
        ctx.fill();
        break;
      case "flash_overlay": {
        const t = w.bind ? asNum(evalSimExpr(w.bind, env), 0) : 0;
        if (t > 0.005) {
          ctx.fillStyle = w.color || "#000000";
          ctx.globalAlpha = Math.min(0.95, t > 0.08 ? 0.95 : t / 0.08);
          ctx.fillRect(rx, ry, rw, rh);
          ctx.globalAlpha = 1;
        }
        break;
      }
    }
  }

  // Live Mic indicator pip on audio OLEDs when user enabled real microphone input!
  if (runtime?.audio?.micActive && (spec.theme === "oled_mono" || spec.theme === "oled_amber")) {
    ctx.fillStyle = runtime.audio.micRecording ? "#ff2a2a" : "#ff6b35";
    ctx.beginPath();
    ctx.arc(W - 8, 8, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  drawTouchRippleOverlay(ctx, W, H, d.touchRipple, nowMs);

  if (spec.theme === "oled_mono" || spec.theme === "oled_amber") {
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1.5;
    if ((spec.shape || "rect").toLowerCase() === "circle") {
      ctx.beginPath();
      ctx.arc(W * 0.5, H * 0.5, Math.min(W, H) * 0.5 - 1, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      roundRectPath(ctx, 1, 1, W - 2, H - 2, Math.max(2, (spec.corner_radius_px ?? 6) - 1));
      ctx.stroke();
    }
  }

  ctx.restore();
  d.texture.needsUpdate = true;
  return true;
}

function drawTextWidget(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  color: string
) {
  const val = spec.bind ? evalSimExpr(spec.bind, env) : undefined;
  const formatted = formatBoundValue(val, spec.format || (spec.kind === "timecode" ? "mm:ss.cc" : undefined));
  let text = formatted;
  if (spec.label) {
    text = spec.label.includes("{val}") ? spec.label.replace("{val}", formatted) : spec.label;
  }
  const fSize = Math.max(8, Math.floor(h * (spec.font_scale ?? 0.78)));
  ctx.fillStyle = color;
  ctx.font = `700 ${fSize}px ui-monospace, "SF Mono", Menlo, monospace`;
  ctx.textBaseline = "middle";
  const align = spec.align || "left";
  ctx.textAlign = align === "center" ? "center" : align === "right" ? "right" : "left";
  const tx = align === "center" ? x + w * 0.5 : align === "right" ? x + w : x;
  ctx.fillText(text, tx, y + h * 0.54, w);
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  screenBg: string,
  fg: string,
  accent: string
) {
  const active = spec.active_if ? evalSimBool(spec.active_if, env) : true;
  const val = spec.bind ? evalSimExpr(spec.bind, env) : undefined;
  const text = spec.label
    ? spec.label.includes("{val}")
      ? spec.label.replace("{val}", String(val ?? ""))
      : spec.label
    : String(val ?? "");

  const fill = active ? spec.bg_color || accent : "rgba(255,255,255,0.14)";
  roundRectPath(ctx, x, y, w, h, Math.min(h * 0.35, 6));
  ctx.fillStyle = fill;
  ctx.fill();

  const fSize = Math.max(8, Math.floor(h * (spec.font_scale ?? 0.68)));
  ctx.fillStyle = active ? (spec.color || screenBg) : (spec.bg_color ? "#e2e8f0" : fg);
  ctx.font = `800 ${fSize}px ui-monospace, "SF Mono", Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + w * 0.5, y + h * 0.54, w - 4);
}

function drawBarGauge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string
) {
  const val = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : 0;
  const lo = spec.min ?? 0;
  const hi = spec.max ?? 100;
  const u = Math.max(0, Math.min(1, (val - lo) / Math.max(hi - lo, 1e-6)));

  ctx.fillStyle = "rgba(255,255,255,0.12)";
  roundRectPath(ctx, x, y, w, h, Math.min(h * 0.4, 4));
  ctx.fill();

  const fillW = Math.max(2, w * u);
  ctx.fillStyle = u > 0.85 ? accent : spec.color || fg;
  roundRectPath(ctx, x, y, fillW, h, Math.min(h * 0.4, 4));
  ctx.fill();

  ctx.strokeStyle = dim;
  ctx.lineWidth = 1;
  roundRectPath(ctx, x, y, w, h, Math.min(h * 0.4, 4));
  ctx.stroke();
}

function drawVuMeter(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string,
  clockSec: number,
  audio: LiveAudioTelemetry | null
) {
  const active = spec.active_if ? evalSimBool(spec.active_if, env) : true;
  const gain = spec.bind ? Math.max(0.1, Math.min(1.2, (asNum(evalSimExpr(spec.bind, env), 0) + 48) / 48)) : 0.85;
  const segs = 14;
  const gap = 2;
  const segW = (w - gap * (segs - 1)) / segs;

  let lvlL = 0.04;
  let lvlR = 0.04;
  if (audio?.active && (active || audio.micActive)) {
    lvlL = Math.min(1, audio.vuL * gain * 1.15);
    lvlR = Math.min(1, audio.vuR * gain * 1.15);
  } else if (active) {
    const t = clockSec * 7.5;
    lvlL = Math.min(1, gain * (0.48 + 0.34 * Math.abs(Math.sin(t * 1.13)) + 0.22 * Math.sin(t * 2.71 + 0.8)));
    lvlR = Math.min(1, gain * (0.45 + 0.36 * Math.abs(Math.cos(t * 0.97 + 0.4)) + 0.2 * Math.sin(t * 3.19)));
  }

  const rowH = Math.max(3, (h - 3) * 0.5);
  [lvlL, lvlR].forEach((lvl, row) => {
    const ry = y + row * (rowH + 3);
    for (let i = 0; i < segs; i++) {
      const u = (i + 0.5) / segs;
      const lit = u <= lvl;
      ctx.fillStyle = !lit ? "rgba(255,255,255,0.10)" : u > 0.82 ? accent : fg;
      ctx.fillRect(x + i * (segW + gap), ry, Math.max(1.5, segW), rowH);
    }
  });
  void dim;
}

function drawWaveform(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string,
  clockSec: number,
  audio: LiveAudioTelemetry | null
) {
  const tc = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : clockSec;
  const active = spec.active_if ? evalSimBool(spec.active_if, env) : true;
  const cols = Math.max(20, Math.floor(w / 4));
  const colW = w / cols;
  const midY = y + h * 0.5;

  ctx.fillStyle = dim;
  ctx.globalAlpha = 0.35;
  ctx.fillRect(x, midY - 0.5, w, 1);
  ctx.globalAlpha = 1;

  const useRealWave = Boolean(audio?.active && audio.wave.length >= 32 && (active || audio.micActive));

  for (let i = 0; i < cols; i++) {
    let amp = 0.12;
    if (useRealWave && audio) {
      const idx = Math.floor((i / cols) * audio.wave.length);
      const raw = Math.abs((audio.wave[idx] - 128) / 128);
      const fftIdx = Math.min(audio.fft.length - 1, Math.floor((i / cols) * 40));
      const specBoost = (audio.fft[fftIdx] || 0) / 255;
      amp = Math.min(1, Math.max(0.08, raw * 1.9 + specBoost * 0.48));
    } else {
      const sampleT = tc * 6.0 + (i - cols * 0.5) * 0.32;
      const envAmp =
        0.22 +
        0.38 * Math.abs(Math.sin(sampleT * 0.73)) +
        0.25 * Math.abs(Math.sin(sampleT * 1.91 + 0.7)) +
        0.15 * Math.abs(Math.cos(sampleT * 3.37));
      amp = active ? envAmp : envAmp * 0.45;
    }
    const bh = Math.max(2, amp * h * 0.88);
    const isPlayhead = Math.abs(i - cols * 0.5) < 1.2;
    ctx.fillStyle = isPlayhead ? accent : i < cols * 0.5 ? fg : dim;
    ctx.fillRect(x + i * colW + 0.5, midY - bh * 0.5, Math.max(1.5, colW - 1.5), bh);
  }
}

function drawSpectrumFft(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string,
  clockSec: number,
  audio: LiveAudioTelemetry | null
) {
  const active = spec.active_if ? evalSimBool(spec.active_if, env) : true;
  const bars = 24;
  const gap = 2;
  const bw = (w - gap * (bars - 1)) / bars;
  for (let i = 0; i < bars; i++) {
    let val = 0.08;
    let peak = 0;
    if (audio?.active && audio.fft.length > bars) {
      const bin = Math.min(audio.fft.length - 1, Math.floor(1 + i * 1.45));
      val = (audio.fft[bin] || 0) / 255;
      peak = audio.peakFft[bin] || val;
    } else if (active) {
      val = Math.min(
        1,
        Math.max(0.06, (0.64 - i * 0.018) * (0.52 + 0.48 * Math.abs(Math.sin(clockSec * 5.6 + i * 0.58))))
      );
      peak = Math.min(1, val + 0.14 * Math.abs(Math.cos(clockSec * 2.1 + i * 0.4)));
    }
    const bx = x + i * (bw + gap);
    const bh = Math.max(2, val * h);
    ctx.fillStyle = val > 0.78 ? accent : val > 0.52 ? "#38bdf8" : fg;
    ctx.fillRect(bx, y + h - bh, Math.max(1.5, bw), bh);
    // Gravity-falling crisp peak-hold cap
    if (peak > 0.08) {
      const py = y + h - Math.max(2, peak * h) - 2;
      ctx.fillStyle = peak > 0.8 ? accent : "#ffffff";
      ctx.fillRect(bx, Math.max(y, py), Math.max(1.5, bw), 2);
    }
  }
  void dim;
}

function drawOscilloscope(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  dim: string,
  clockSec: number,
  audio: LiveAudioTelemetry | null
) {
  // Instrument graticule divisions
  ctx.strokeStyle = dim;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(x + (w * i) / 4, y);
    ctx.lineTo(x + (w * i) / 4, y + h);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(x, y + h * 0.5);
  ctx.lineTo(x + w, y + h * 0.5);
  ctx.stroke();
  ctx.globalAlpha = 1;

  const active = spec.active_if ? evalSimBool(spec.active_if, env) : true;
  const n = 72;

  // Rising-edge zero-crossing trigger so live audio trace locks rock-steady!
  let trigOff = 0;
  if (audio?.active && audio.wave.length >= n * 2) {
    for (let k = 1; k < audio.wave.length - n; k++) {
      if (audio.wave[k - 1] < 128 && audio.wave[k] >= 128) {
        trigOff = k;
        break;
      }
    }
  }

  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const px = x + (i / (n - 1)) * w;
    let s = 0;
    if (audio?.active && audio.wave.length >= n) {
      const idx = Math.min(audio.wave.length - 1, trigOff + Math.floor((i / n) * (audio.wave.length - trigOff)));
      s = ((audio.wave[idx] - 128) / 128) * 1.65;
    } else if (active) {
      s =
        0.58 * Math.sin(clockSec * 7.2 + i * 0.28) +
        0.24 * Math.sin(clockSec * 14.4 + i * 0.56 + 0.9);
    }
    const py = y + h * 0.5 - Math.max(-0.92, Math.min(0.92, s)) * h * 0.44;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  void fg;
}

/** Built-in full-screen Audio Screen OS pages (24-Band FFT Analyzer & Triggered Oscilloscope). */
function drawAudioOsPage(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  page: "fft" | "scope",
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string,
  clockSec: number,
  audio: LiveAudioTelemetry | null
) {
  const tr = String(env.transport ?? env.mode ?? "STOP");
  const tc = formatBoundValue(env.timecode_s ?? 0, "mm:ss.cc");
  const presetTag = (audio?.preset || "rhodes").toUpperCase();
  const modePill = page === "fft" ? "FFT 24B" : "SCOPE";
  const hdrH = Math.round(H * 0.26);

  // Header strip
  ctx.fillStyle = "rgba(255,255,255,0.06)";
  ctx.fillRect(0, 0, W, hdrH);

  // Transport badge
  roundRectPath(ctx, 5, 4, Math.round(W * 0.21), hdrH - 8, 4);
  ctx.fillStyle = tr === "REC" || audio?.micRecording ? accent : tr === "PLAY" ? "#38bdf8" : dim;
  ctx.fill();
  ctx.fillStyle = "#05070a";
  ctx.font = `800 ${Math.max(8, Math.floor(hdrH * 0.42))}px ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(audio?.micRecording ? "MIC●" : tr, 5 + W * 0.105, hdrH * 0.52);

  // Mode + preset label (bounded strictly so it never overlaps right-side timecode / dB!)
  ctx.fillStyle = "#38bdf8";
  ctx.font = `800 ${Math.max(8, Math.floor(hdrH * 0.38))}px ui-monospace, monospace`;
  ctx.textAlign = "left";
  const shortMode = page === "fft" ? "FFT" : "SCP";
  ctx.fillText(`${shortMode}·${presetTag}`, W * 0.25, hdrH * 0.52, W * 0.41);

  // Live timecode or dB peak on right
  ctx.fillStyle = fg;
  ctx.textAlign = "right";
  const rightText = page === "scope" ? `${audio?.active ? audio.peakDb : -12} dB` : tc;
  ctx.fillText(rightText, W - 6, hdrH * 0.52, W * 0.31);

  const dummySpec: SimWidgetSpec = { kind: page === "fft" ? "spectrum_fft" : "oscilloscope", rect: [0, 0, 1, 1] };
  const padX = 6;
  const bodyY = hdrH + 5;
  const bodyH = H - hdrH - 11;
  if (page === "fft") {
    drawSpectrumFft(ctx, padX, bodyY, W - padX * 2, bodyH, dummySpec, env, fg, accent, dim, clockSec, audio);
  } else {
    drawOscilloscope(ctx, padX, bodyY, W - padX * 2, bodyH, dummySpec, env, fg, dim, clockSec, audio);
  }
}

/** Animated capacitive glass touch ripple rendered directly on the 3D screen! */
function drawTouchRippleOverlay(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  ripple: { u: number; v: number; startMs: number } | null,
  nowMs: number
) {
  if (!ripple) return;
  const age = (nowMs - ripple.startMs) / 420;
  if (age < 0 || age > 1) return;
  const ease = 1 - Math.pow(1 - age, 3);
  const maxR = Math.min(W, H) * 0.16;
  const cx = ripple.u * W;
  const cy = ripple.v * H;
  ctx.save();
  ctx.strokeStyle = `rgba(56, 189, 248, ${(1 - age) * 0.85})`;
  ctx.lineWidth = Math.max(1.5, (1 - age) * 3);
  ctx.beginPath();
  ctx.arc(cx, cy, 4 + ease * maxR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawDialGauge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string
) {
  const val = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : 0;
  const lo = spec.min ?? 0;
  const hi = spec.max ?? 100;
  const u = Math.max(0, Math.min(1, (val - lo) / Math.max(hi - lo, 1e-6)));

  const extra = spec.extra || {};
  const hasCustomArc = extra.start_deg !== undefined || extra.sweep_deg !== undefined;
  const cx = x + w * 0.5;
  const cy = y + h * (hasCustomArc ? 0.5 : 0.54);
  const r = Math.min(w, h) * (hasCustomArc ? 0.44 : 0.4);
  const startA = extra.start_deg !== undefined ? (asNum(extra.start_deg, -90) * Math.PI) / 180 : Math.PI * 0.78;
  const sweep = extra.sweep_deg !== undefined ? (asNum(extra.sweep_deg, 360) * Math.PI) / 180 : Math.PI * 1.44;
  const ringW = extra.ring_width !== undefined ? Math.max(2, asNum(extra.ring_width, 6)) : Math.max(3, r * 0.16);

  // Optional radial chapter-ring tick marks (kept cleanly inside the circular glass bezel)
  const ticks = Math.max(0, Math.round(asNum(extra.ticks, 0)));
  if (ticks > 0) {
    const majorEvery = Math.max(1, Math.round(asNum(extra.major_every, 5)));
    const tickOuter = r * 0.94;
    for (let i = 0; i < ticks; i++) {
      const a = startA + (i / ticks) * sweep;
      const isMajor = i % majorEvery === 0;
      const isZero = i === 0;
      const tickInner = isZero ? r * 0.84 : isMajor ? r * 0.85 : r * 0.90;
      ctx.strokeStyle = isZero ? accent : isMajor ? "#c8d1dc" : dim;
      ctx.globalAlpha = isZero ? 1 : isMajor ? 0.86 : 0.48;
      ctx.lineWidth = isZero ? Math.max(2.4, r * 0.02) : isMajor ? Math.max(1.7, r * 0.013) : Math.max(1, r * 0.008);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * tickInner, cy + Math.sin(a) * tickInner);
      ctx.lineTo(cx + Math.cos(a) * tickOuter, cy + Math.sin(a) * tickOuter);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // Optional 4-cardinal numeral labels neatly tucked between the arc and center readout
  if (typeof extra.cardinals === "string" && extra.cardinals.trim()) {
    const labels = extra.cardinals.split(",").map((s) => s.trim());
    const cardR = r * 0.715;
    ctx.fillStyle = "#8a96a6";
    ctx.font = `700 ${Math.max(10, Math.floor(r * 0.082))}px ui-monospace, "SF Mono", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    labels.forEach((lbl, idx) => {
      if (!lbl) return;
      const a = startA + (idx / labels.length) * sweep;
      ctx.fillText(lbl, cx + Math.cos(a) * cardR, cy + Math.sin(a) * cardR);
    });
  }

  // Background track ring (neatly inset inside the perimeter tick ring)
  const arcR = ticks > 0 ? r * 0.805 : r;
  ctx.lineWidth = ringW;
  ctx.lineCap = "round";
  ctx.strokeStyle = typeof extra.track_color === "string" ? extra.track_color : dim;
  ctx.globalAlpha = ticks > 0 ? 0.22 : 0.35;
  ctx.beginPath();
  ctx.arc(cx, cy, arcR, startA, startA + sweep);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Active progress sweep arc
  if (u > 1e-4) {
    ctx.strokeStyle = spec.color || (u > 0.85 ? accent : fg);
    ctx.beginPath();
    ctx.arc(cx, cy, arcR, startA, startA + sweep * u);
    ctx.stroke();
  }

  if (extra.hide_value === true) return;

  ctx.fillStyle = fg;
  ctx.font = `800 ${Math.max(9, Math.floor(r * 0.55))}px ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(formatBoundValue(val, spec.format || "fixed1"), cx, cy + 1);
  if (spec.label) {
    ctx.fillStyle = dim;
    ctx.font = `700 ${Math.max(7, Math.floor(r * 0.3))}px ui-monospace, monospace`;
    ctx.fillText(spec.label, cx, cy + r * 0.68);
  }
}

/**
 * Precision physical analog instrument gauge (manometer, barometer, tachometer, thermometer,
 * and bottom-pivot rectangular sector gauges such as VU meters, panel ammeters, and fuel gauges).
 * Drawn completely from declarative `SimWidgetSpec` + `extra` scale ranges.
 */
function drawAnalogGauge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  bg: string,
  fg: string,
  accent: string,
  dim: string
) {
  const val = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : 0;
  const lo = spec.min ?? 0;
  const hi = spec.max ?? 16;
  const u = Math.max(0, Math.min(1, (val - lo) / Math.max(hi - lo, 1e-6)));

  const pivotYFrac = asNum(spec.extra?.pivot_y, 0.5);
  const isSector = pivotYFrac > 0.65;
  const cx = x + w * 0.5;
  const cy = y + h * pivotYFrac;
  const r = isSector
    ? h * asNum(spec.extra?.radius_scale, 0.96)
    : Math.min(w, h) * asNum(spec.extra?.radius_scale, 0.48);
  const startDeg = asNum(spec.extra?.start_deg, isSector ? 232 : 135);
  const sweepDeg = asNum(spec.extra?.sweep_deg, isSector ? 76 : 270);
  const startA = (startDeg * Math.PI) / 180;
  const sweepA = (sweepDeg * Math.PI) / 180;
  const toAng = (v: number) => startA + sweepA * Math.max(0, Math.min(1, (v - lo) / Math.max(hi - lo, 1e-6)));
  const toAngU = (frac: number) => startA + sweepA * Math.max(0, Math.min(1, frac));

  if (isSector) {
    // Recessed instrument housing backdrop with warm cove backlight + corner vignette
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);

    const backlight = typeof spec.extra?.backlight_color === "string" ? spec.extra.backlight_color : "";
    if (backlight) {
      const lamp = ctx.createRadialGradient(x + w * 0.5, y - h * 0.06, h * 0.04, x + w * 0.5, y + h * 0.25, w * 0.62);
      lamp.addColorStop(0, backlight);
      lamp.addColorStop(0.32, `${backlight}55`);
      lamp.addColorStop(0.72, `${backlight}14`);
      lamp.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = lamp;
      ctx.fillRect(x, y, w, h);

      // Subtle warm reflection pool near bottom bezel glass
      const floorGlow = ctx.createRadialGradient(x + w * 0.5, y + h * 1.02, h * 0.02, x + w * 0.5, y + h * 0.96, w * 0.36);
      floorGlow.addColorStop(0, `${backlight}42`);
      floorGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = floorGlow;
      ctx.fillRect(x, y, w, h);
    }

    const vig = ctx.createRadialGradient(x + w * 0.5, y + h * 0.48, Math.min(w, h) * 0.22, x + w * 0.5, y + h * 0.5, Math.max(w, h) * 0.68);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, "rgba(0,0,0,0.46)");
    ctx.fillStyle = vig;
    ctx.fillRect(x, y, w, h);
  } else {
    // Soft radial dial shading for subtle concave depth
    const grad = ctx.createRadialGradient(cx - r * 0.14, cy - r * 0.18, r * 0.08, cx, cy, r);
    grad.addColorStop(0, bg);
    grad.addColorStop(0.86, bg);
    grad.addColorStop(1, "rgba(0,0,0,0.16)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const arcR = isSector ? r * 0.72 : r * 0.91;

  // Outer fine chapter ring
  ctx.strokeStyle = isSector ? fg : dim;
  ctx.globalAlpha = isSector ? 0.72 : 0.55;
  ctx.lineWidth = Math.max(1.5, r * (isSector ? 0.0085 : 0.015));
  ctx.beginPath();
  ctx.arc(cx, cy, arcR, startA, startA + sweepA);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Optional green optimal operating band
  const gMin = spec.extra?.zone_green_min;
  const gMax = spec.extra?.zone_green_max;
  if (gMin !== undefined && gMax !== undefined) {
    ctx.strokeStyle = "#16a34a";
    ctx.lineWidth = Math.max(4, r * (isSector ? 0.032 : 0.075));
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.arc(cx, cy, isSector ? arcR : r * 0.84, toAng(asNum(gMin, lo)), toAng(asNum(gMax, hi)));
    ctx.stroke();
  }

  // Optional red over-limit band
  const rMin = spec.extra?.zone_red_min;
  const rMax = spec.extra?.zone_red_max;
  if (rMin !== undefined && rMax !== undefined) {
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(4, r * (isSector ? 0.036 : 0.075));
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.arc(cx, cy, isSector ? arcR + r * 0.014 : r * 0.84, toAng(asNum(rMin, hi)), toAng(asNum(rMax, hi)));
    ctx.stroke();
  }

  // Custom comma-separated scale labels OR uniform radial ticks + numerals
  const rawLabels = typeof spec.extra?.tick_labels === "string" ? spec.extra.tick_labels.trim() : "";
  if (rawLabels) {
    const labels = rawLabels.split(",").map((s) => s.trim()).filter(Boolean);
    const rawPos = typeof spec.extra?.tick_positions === "string" ? spec.extra.tick_positions.trim() : "";
    const positions = rawPos
      ? rawPos.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n))
      : [];
    const minorTicks = Math.max(0, Math.round(asNum(spec.extra?.minor_ticks, 20)));
    const redStartFrac = rMin !== undefined ? (asNum(rMin, hi) - lo) / Math.max(hi - lo, 1e-6) : 2.0;

    // Fine intermediate subdivision ticks along the arc
    for (let i = 0; i <= minorTicks; i++) {
      const f = minorTicks > 0 ? i / minorTicks : 0;
      const a = toAngU(f);
      const inRed = f >= redStartFrac - 1e-4;
      ctx.strokeStyle = inRed ? accent : dim;
      ctx.globalAlpha = inRed ? 0.9 : 0.65;
      ctx.lineWidth = Math.max(1.2, r * 0.0055);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * arcR, cy + Math.sin(a) * arcR);
      ctx.lineTo(cx + Math.cos(a) * (arcR + r * 0.038), cy + Math.sin(a) * (arcR + r * 0.038));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Major labeled scale marks
    labels.forEach((lbl, idx) => {
      const f =
        positions.length === labels.length
          ? positions[idx]
          : labels.length > 1
            ? idx / (labels.length - 1)
            : 0.5;
      const a = toAngU(f);
      const inRed = f >= redStartFrac - 1e-4;
      ctx.strokeStyle = inRed ? accent : fg;
      ctx.lineWidth = Math.max(2, r * 0.01);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (arcR - r * 0.01), cy + Math.sin(a) * (arcR - r * 0.01));
      ctx.lineTo(cx + Math.cos(a) * (arcR + r * 0.068), cy + Math.sin(a) * (arcR + r * 0.068));
      ctx.stroke();

      const rTxt = arcR + r * 0.135;
      ctx.fillStyle = inRed ? accent : fg;
      ctx.font = `700 ${Math.max(11, Math.floor(r * 0.072))}px ui-sans-serif, -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(lbl, cx + Math.cos(a) * rTxt, cy + Math.sin(a) * rTxt);
    });
  } else {
    // Radial major & minor tick marks + numerals
    const majorStep = Math.max(0.1, asNum(spec.extra?.major_step, (hi - lo) / 8));
    const minorDivs = Math.max(1, Math.round(asNum(spec.extra?.minor_divs, 4)));
    const totalMajors = Math.round((hi - lo) / majorStep);
    const totalMinors = totalMajors * minorDivs;

    for (let i = 0; i <= totalMinors; i++) {
      const v = lo + ((hi - lo) * i) / totalMinors;
      const a = toAng(v);
      const isMajor = i % minorDivs === 0;
      const rOut = arcR;
      const rIn = isMajor ? arcR * 0.85 : arcR * 0.92;
      ctx.strokeStyle = isMajor ? fg : dim;
      ctx.lineWidth = isMajor ? Math.max(2, r * 0.022) : Math.max(1, r * 0.011);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * rIn, cy + Math.sin(a) * rIn);
      ctx.lineTo(cx + Math.cos(a) * rOut, cy + Math.sin(a) * rOut);
      ctx.stroke();

      if (isMajor) {
        const rTxt = isSector ? arcR + r * 0.12 : r * 0.64;
        const tx = cx + Math.cos(a) * rTxt;
        const ty = cy + Math.sin(a) * rTxt;
        ctx.fillStyle = fg;
        ctx.font = `700 ${Math.max(11, Math.floor(r * (isSector ? 0.072 : 0.145)))}px ui-sans-serif, -apple-system, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const numStr = Number.isInteger(v) ? String(Math.round(v)) : v.toFixed(1);
        ctx.fillText(numStr, tx, ty);
      }
    }
  }

  // Dial title / unit label
  if (spec.label) {
    ctx.fillStyle = isSector ? fg : dim;
    ctx.globalAlpha = isSector ? 0.82 : 1;
    ctx.font = `700 ${Math.max(10, Math.floor(r * (isSector ? 0.088 : 0.11)))}px ui-sans-serif, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(spec.label, cx, isSector ? y + h * 0.64 : cy - r * 0.30);
    ctx.globalAlpha = 1;
  }
  const unit = spec.extra?.unit ? String(spec.extra.unit) : "";
  if (unit) {
    ctx.fillStyle = isSector ? fg : fg;
    ctx.globalAlpha = isSector ? 0.72 : 1;
    ctx.font = `700 ${Math.max(10, Math.floor(r * (isSector ? 0.068 : 0.115)))}px ui-sans-serif, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(unit, isSector ? x + w * 0.86 : cx, isSector ? y + h * 0.56 : cy - r * 0.17);
    ctx.globalAlpha = 1;
  }

  // Sweeping tapered needle with subtle cast shadow
  const needleA = startA + sweepA * u;
  const needleColor = typeof spec.extra?.needle_color === "string" ? spec.extra.needle_color : accent;
  const needleTip = isSector ? arcR + r * 0.078 : r * 0.82;
  const needleTail = isSector ? -r * 0.08 : -r * 0.18;
  const baseHalfW = isSector ? r * 0.011 : r * 0.036;
  const tipHalfW = isSector ? r * 0.004 : r * 0.011;
  const drawNeedle = (ox: number, oy: number, color: string, alpha: number) => {
    ctx.save();
    ctx.translate(cx + ox, cy + oy);
    ctx.rotate(needleA);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(needleTail, -baseHalfW);
    ctx.lineTo(needleTip - r * 0.025, -tipHalfW);
    ctx.lineTo(needleTip, 0);
    ctx.lineTo(needleTip - r * 0.025, tipHalfW);
    ctx.lineTo(needleTail, baseHalfW);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  drawNeedle(r * 0.014, r * 0.02, "#000000", 0.34);
  drawNeedle(0, 0, needleColor, 1.0);

  // Center brushed metallic pivot cap (visible for circular gauges & subtle crest for bottom-pivot sector meters)
  ctx.fillStyle = isSector ? "#2b2824" : fg;
  ctx.beginPath();
  ctx.arc(cx, cy, r * (isSector ? 0.13 : 0.095), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = isSector ? needleColor : bg;
  ctx.beginPath();
  ctx.arc(cx, cy, r * (isSector ? 0.045 : 0.042), 0, Math.PI * 2);
  ctx.fill();
}

function drawRadar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string,
  clockSec: number
) {
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const r = Math.min(w, h) * 0.45;
  const sweepA = (clockSec * 1.8) % (Math.PI * 2);

  ctx.strokeStyle = dim;
  ctx.lineWidth = 1;
  for (const f of [0.33, 0.66, 1.0]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * f, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx - r, cy);
  ctx.lineTo(cx + r, cy);
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx, cy + r);
  ctx.stroke();

  // Sweep wedge
  ctx.fillStyle = fg;
  ctx.globalAlpha = 0.22;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, r, sweepA - 0.55, sweepA);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.strokeStyle = fg;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(sweepA) * r, cy + Math.sin(sweepA) * r);
  ctx.stroke();

  // Tactical contacts
  const blips: Array<[number, number]> = [
    [0.42, 0.8],
    [0.7, 2.3],
    [0.56, 4.5],
  ];
  for (const [br, ba] of blips) {
    const diff = ((sweepA - ba) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
    const fade = Math.max(0.25, 1 - diff / (Math.PI * 1.6));
    ctx.fillStyle = accent;
    ctx.globalAlpha = fade;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ba) * r * br, cy + Math.sin(ba) * r * br, Math.max(2, r * 0.06), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  void spec;
  void env;
}

function drawHorizon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string
) {
  const pitch = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : 0;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5 + (pitch / 45) * h * 0.35;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = "#0e3a5c";
  ctx.fillRect(x, y, w, Math.max(0, cy - y));
  ctx.fillStyle = "#3f2e21";
  ctx.fillRect(x, cy, w, Math.max(0, y + h - cy));
  ctx.strokeStyle = fg;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, cy);
  ctx.lineTo(x + w, cy);
  ctx.stroke();

  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.16, y + h * 0.5);
  ctx.lineTo(cx - w * 0.04, y + h * 0.5);
  ctx.moveTo(cx + w * 0.04, y + h * 0.5);
  ctx.lineTo(cx + w * 0.16, y + h * 0.5);
  ctx.stroke();
  ctx.restore();
}

function drawSevenSeg(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  dim: string
) {
  const val = spec.bind ? evalSimExpr(spec.bind, env) : "00";
  const text = formatBoundValue(val, spec.format);
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  roundRectPath(ctx, x, y, w, h, 4);
  ctx.fill();
  ctx.fillStyle = dim;
  ctx.globalAlpha = 0.2;
  const fSize = Math.max(10, Math.floor(h * 0.78));
  ctx.font = `900 ${fSize}px ui-monospace, "SF Mono", monospace`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText("8".repeat(Math.max(2, text.length)), x + w - 4, y + h * 0.54, w - 8);
  ctx.globalAlpha = 1;
  ctx.fillStyle = fg;
  ctx.fillText(text, x + w - 4, y + h * 0.54, w - 8);
}

function drawPhotoGallery(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fg: string,
  accent: string,
  vf: OpticalViewfinder | null
) {
  ctx.fillStyle = "#06080c";
  ctx.fillRect(x, y, w, h);
  if (!vf || vf.photos.length === 0) {
    ctx.fillStyle = fg;
    ctx.font = `700 ${Math.max(10, Math.floor(h * 0.09))}px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("NO PHOTOS — PRESS SHUTTER", x + w * 0.5, y + h * 0.5);
    return;
  }
  const idx = Math.max(0, Math.min(vf.photos.length - 1, vf.galleryIndex));
  const photo = vf.photos[idx];
  if (photo.img.complete && photo.img.naturalWidth > 0) {
    ctx.drawImage(photo.img, x, y, w, h);
  }
  // Top-left photo counter & Top-right LIVE exit badge
  ctx.fillStyle = "rgba(0,0,0,0.68)";
  ctx.fillRect(x, y, w, h * 0.16);
  ctx.fillStyle = fg;
  ctx.font = `700 ${Math.max(9, Math.floor(h * 0.085))}px ui-monospace, monospace`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(`PLAY ${idx + 1}/${vf.photos.length} · #${String(photo.shotNum).padStart(3, "0")}`, x + 8, y + h * 0.08);

  roundRectPath(ctx, x + w * 0.76, y + h * 0.03, w * 0.21, h * 0.11, 4);
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.fillStyle = "#05070a";
  ctx.textAlign = "center";
  ctx.fillText("LIVE", x + w * 0.865, y + h * 0.085);

  // Left/right touch chevrons when multiple photos are stored
  if (vf.photos.length > 1) {
    ctx.fillStyle = "rgba(0,0,0,0.48)";
    roundRectPath(ctx, x + 6, y + h * 0.43, 22, h * 0.14, 5);
    ctx.fill();
    roundRectPath(ctx, x + w - 28, y + h * 0.43, 22, h * 0.14, 5);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.font = `800 ${Math.max(12, Math.floor(h * 0.085))}px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("‹", x + 17, y + h * 0.5);
    ctx.fillText("›", x + w - 17, y + h * 0.5);
  }

  // Bottom EXIF strip (with Film Simulation profile!)
  ctx.fillStyle = "rgba(0,0,0,0.74)";
  ctx.fillRect(x, y + h * 0.84, w, h * 0.16);
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  const simSuffix = photo.filmSim && photo.filmSim !== "STD" ? `  · ${photo.filmSim}` : "";
  ctx.fillText(
    `${photo.shutter}  ${photo.aperture}  ISO ${photo.iso}  ${photo.focusM}${simSuffix}`,
    x + w * 0.5,
    y + h * 0.92,
    w - 12
  );
}

function drawMeterScale(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  accent: string,
  dim: string
) {
  const ev = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : 0;
  const clamped = Math.max(-2.5, Math.min(2.5, ev));
  const midX = x + w * 0.5;
  const tickY = y + h * 0.42;

  ctx.font = `700 ${Math.max(8, Math.floor(h * 0.42))}px ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";

  for (let s = -6; s <= 6; s++) {
    const tx = midX + (s / 6) * (w * 0.44);
    const major = s % 3 === 0;
    ctx.fillStyle = s === 0 ? fg : dim;
    ctx.fillRect(tx - 0.75, tickY, 1.5, major ? h * 0.3 : h * 0.16);
    if (major) {
      const lbl = s === 0 ? "0" : s > 0 ? `+${s / 3}` : `${s / 3}`;
      ctx.fillText(lbl, tx, tickY - 2);
    }
  }

  const nx = midX + (clamped / 2.0) * (w * 0.44);
  ctx.fillStyle = Math.abs(ev) > 1.3 ? "#fb7185" : Math.abs(ev) < 0.35 ? "#4ade80" : accent;
  ctx.beginPath();
  ctx.moveTo(nx, tickY + h * 0.2);
  ctx.lineTo(nx - 5, tickY + h * 0.52);
  ctx.lineTo(nx + 5, tickY + h * 0.52);
  ctx.closePath();
  ctx.fill();
}

function drawHistogram(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  runtime?: DisplayRuntimeContext
) {
  const ev = spec.bind ? asNum(evalSimExpr(spec.bind, env), 0) : 0;
  ctx.fillStyle = "rgba(4,8,14,0.62)";
  roundRectPath(ctx, x, y, w, h, 4);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();

  const bins = 28;
  const bw = (w - 6) / bins;
  const live = runtime?.viewfinder?.liveHistogram;
  let hasLive = false;
  if (live) {
    for (let i = 0; i < bins; i++) {
      if (live.luma[i] > 0.001) {
        hasLive = true;
        break;
      }
    }
  }

  if (hasLive && live) {
    // True pixel-computed layered RGB Parade + White Luminance Envelope!
    const channels: Array<[Float32Array, string]> = [
      [live.r, "rgba(248, 113, 113, 0.52)"],
      [live.g, "rgba(74, 222, 128, 0.48)"],
      [live.b, "rgba(96, 165, 250, 0.52)"],
    ];
    for (const [arr, col] of channels) {
      ctx.fillStyle = col;
      for (let i = 0; i < bins; i++) {
        const bh = Math.max(1, Math.min(1, arr[i]) * (h - 6));
        ctx.fillRect(x + 3 + i * bw, y + h - 3 - bh, Math.max(1, bw - 0.5), bh);
      }
    }
    // Crisp white luminance outline
    ctx.strokeStyle = "rgba(248, 250, 252, 0.9)";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    for (let i = 0; i < bins; i++) {
      const px = x + 3 + (i + 0.5) * bw;
      const py = y + h - 3 - Math.min(1, live.luma[i]) * (h - 6);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    return;
  }

  const shift = ev * 0.16;
  ctx.fillStyle = fg;
  ctx.globalAlpha = 0.78;
  for (let i = 0; i < bins; i++) {
    const u = i / (bins - 1) - shift;
    const v1 = Math.exp(-Math.pow((u - 0.32) / 0.16, 2));
    const v2 = 0.75 * Math.exp(-Math.pow((u - 0.68) / 0.19, 2));
    const clipHi = i === bins - 1 && ev > 1.2 ? Math.min(1, (ev - 1.0) * 0.6) : 0;
    const clipLo = i === 0 && ev < -1.2 ? Math.min(1, (-ev - 1.0) * 0.6) : 0;
    const bh = Math.min(1, Math.max(0.04, (v1 + v2) * 0.72 + clipHi + clipLo)) * (h - 6);
    ctx.fillRect(x + 3 + i * bw, y + h - 3 - bh, Math.max(1, bw - 0.6), bh);
  }
  ctx.globalAlpha = 1;
}

/**
 * Real-time optical camera viewfinder:
 * Uses lazy-loaded Real 3D WebGPU RenderTarget OpticalViewfinder (with 3-plane parallax DoF + live webcam + Photo Gallery)
 * when available, falling back seamlessly to 2D optical simulation on frame 0!
 */
function drawViewfinderSim(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  clockSec: number,
  runtime?: DisplayRuntimeContext
) {
  const extra = spec.extra || {};
  const evVar = typeof extra.ev_var === "string" ? extra.ev_var : "ev_delta";
  const apVar = typeof extra.aperture_var === "string" ? extra.aperture_var : "aperture_f";
  const focVar = typeof extra.focus_var === "string" ? extra.focus_var : "focus_m";
  const flashVar = typeof extra.flash_var === "string" ? extra.flash_var : "shutter_flash_t";

  const ev = asNum(env[evVar], 0);
  const fStop = Math.max(1.4, asNum(env[apVar], 2.8));
  const focusM = Math.max(0.6, asNum(env[focVar], 2.2));
  const flashT = asNum(env[flashVar], 0);

  const vf = runtime?.viewfinder || null;

  // In-camera Photo Gallery playback mode!
  if (vf?.galleryOpen) {
    drawPhotoGallery(ctx, x, y, w, h, "#f1f5f9", "#38bdf8", vf);
    return;
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  if (vf && runtime?.renderer) {
    const frameCanvas = vf.renderFrame(
      runtime.renderer,
      {
        ev,
        fStop,
        focusM,
        yawRad: runtime.cameraYawRad ?? 0,
        pitchRad: runtime.cameraPitchRad ?? 0,
        flashT,
      },
      runtime.onViewfinderReady
    );
    ctx.drawImage(frameCanvas, x, y, w, h);
  } else {
    // Instant zero-latency fallback while lazy OpticalViewfinder chunk loads (<5ms)
    const expGain = Math.max(0.14, Math.min(2.6, Math.pow(2, ev * 0.55)));
    const sky = ctx.createLinearGradient(x, y, x, y + h);
    sky.addColorStop(0, `rgb(${Math.min(255, Math.round(38 * expGain))},${Math.min(255, Math.round(66 * expGain))},${Math.min(255, Math.round(112 * expGain))})`);
    sky.addColorStop(1, `rgb(${Math.min(255, Math.round(218 * expGain))},${Math.min(255, Math.round(168 * expGain))},${Math.min(255, Math.round(122 * expGain))})`);
    ctx.fillStyle = sky;
    ctx.fillRect(x, y, w, h);
  }

  // Rangefinder rule-of-thirds overlay
  ctx.strokeStyle = "rgba(255,255,255,0.20)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + w / 3, y);
  ctx.lineTo(x + w / 3, y + h);
  ctx.moveTo(x + (2 * w) / 3, y);
  ctx.lineTo(x + (2 * w) / 3, y + h);
  ctx.moveTo(x, y + h / 3);
  ctx.lineTo(x + w, y + h / 3);
  ctx.moveTo(x, y + (2 * h) / 3);
  ctx.lineTo(x + w, y + (2 * h) / 3);
  ctx.stroke();

  // Touch-to-Focus AF Reticle (moves wherever user taps the 3.0" rear LCD!)
  const afU = vf ? vf.afPoint.u : 0.5;
  const afV = vf ? vf.afPoint.v : 0.5;
  const ax = x + afU * w;
  const ay = y + afV * h;
  const bSize = Math.min(w, h) * 0.1;
  const pulsing = vf && performance.now() < vf.afPoint.pulseUntilMs;
  ctx.strokeStyle = pulsing ? "#38bdf8" : "#4ade80";
  ctx.lineWidth = pulsing ? 2.6 : 1.8;
  ctx.strokeRect(ax - bSize, ay - bSize * 0.72, bSize * 2, bSize * 1.44);
  if (pulsing && vf) {
    ctx.fillStyle = "rgba(5,7,10,0.72)";
    roundRectPath(ctx, ax - 48, ay + bSize * 0.85, 96, 16, 4);
    ctx.fill();
    ctx.fillStyle = "#4ade80";
    ctx.font = `700 10px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`AF ${vf.afPoint.label}`, ax, ay + bSize * 0.85 + 8, 90);
  }

  // Live Webcam / Optical Pro Status & Gallery pills (clear of top HUD & histogram)
  if (vf?.webcamActive) {
    const camY = y + Math.round(h * 0.16);
    roundRectPath(ctx, x + 8, camY, 64, 18, 4);
    ctx.fillStyle = "#ef4444";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 9px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("● LIVE CAM", x + 40, camY + 9);
  }
  const badgeY = y + Math.round(h * 0.69);
  let cursorX = x + 8;
  if (vf && vf.photos.length > 0) {
    roundRectPath(ctx, cursorX, badgeY, 58, 18, 4);
    ctx.fillStyle = "rgba(8,12,18,0.84)";
    ctx.fill();
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = "#38bdf8";
    ctx.font = `800 9px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`GAL (${vf.photos.length})`, cursorX + 29, badgeY + 9);
    cursorX += 64;
  }
  if (vf && (vf.filmSim !== "STD" || vf.peakingMode !== "off" || vf.zebraEnabled)) {
    const tags: string[] = [];
    if (vf.filmSim !== "STD") tags.push(vf.filmSim);
    if (vf.peakingMode !== "off") tags.push(`PK:${vf.peakingMode === "red" ? "R" : "C"}`);
    if (vf.zebraEnabled) tags.push("ZEB");
    const txt = tags.join(" · ");
    const pillW = Math.max(46, txt.length * 6.2 + 12);
    roundRectPath(ctx, cursorX, badgeY, pillW, 18, 4);
    ctx.fillStyle = "rgba(8,12,18,0.78)";
    ctx.fill();
    ctx.fillStyle = vf.peakingMode === "red" ? "#fb7185" : "#38bdf8";
    ctx.font = `800 9px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(txt, cursorX + pillW * 0.5, badgeY + 9);
  }

  // Shutter blackout + white exposure flash
  if (flashT > 0.005) {
    ctx.fillStyle = flashT > 0.14 ? "#000000" : "#ffffff";
    ctx.globalAlpha = flashT > 0.14 ? 0.96 : Math.min(0.45, flashT * 3.0);
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
  }

  ctx.restore();
  void clockSec;
}

function drawIconToggle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spec: SimWidgetSpec,
  env: Record<string, SimValue>,
  fg: string,
  dim: string
) {
  const on = spec.active_if ? evalSimBool(spec.active_if, env) : true;
  const extra = spec.extra || {};
  const onLbl = typeof extra.on_label === "string" ? extra.on_label : "ON";
  const offLbl = typeof extra.off_label === "string" ? extra.off_label : "OFF";
  const txt = on ? onLbl : offLbl;
  const fSize = Math.max(8, Math.floor(h * 0.72));
  ctx.fillStyle = on ? fg : dim;
  ctx.font = `700 ${fSize}px ui-monospace, "SF Mono", Menlo, monospace`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(txt, x + w, y + h * 0.54, w);
}
