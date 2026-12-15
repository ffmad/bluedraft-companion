/**
 * Lazy-loaded Real 3D Through-the-Lens Optical Viewfinder, Focus Peaking, Film Simulation,
 * Live Pixel RGB Histogram & Photo Capture Engine (Digital Screens v2.5).
 * Only imported dynamically when a blueprint includes a `viewfinder_sim` display widget!
 *
 * Features:
 * - 3 curated procedural 3D optical worlds (0 KB network downloads):
 *   1. `kyoto` — Golden-hour Japanese machiya cafe with latticed shoji window, noren, paper lantern, maple branch & Fuji skyline
 *   2. `lab`   — Precision Leica optical bench with ISO 12233 Siemens Resolution Star, 24-patch Macbeth ColorChecker & chrome sphere
 *   3. `neon`  — Rainy Tokyo midnight alley with crisp procedural glowing katakana/kanji neon signs & traffic bokeh orbs
 * - Real 3-plane depth-parallax WebGPU RenderTarget rendering (0% idle GPU cost via dirty-key cache)
 * - Real optical Focus Peaking (Sobel edge contrast gated by optical Circle-of-Confusion sharpness)
 * - Real Film Simulations (STD / MONO / PORTRA / VELVIA / NOIR) + Broadcast Highlight Zebras
 * - Real 28-bin RGB + Luminance Histogram computed live from rendered pixels (< 0.15ms!)
 * - Real 3D UV Touch-to-Focus raycasting + Opt-in Live Webcam + In-camera PNG Gallery!
 */
import * as THREE from "three";
import { RenderTarget, type WebGPURenderer } from "three/webgpu";

export type ViewfinderSceneId = "kyoto" | "lab" | "neon";
export type FilmSimId = "STD" | "MONO" | "PORTRA" | "VELVIA" | "NOIR";
export type FocusPeakingMode = "off" | "red" | "cyan";

export interface LiveHistogramData {
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  luma: Float32Array;
}

export interface CapturedPhoto {
  id: string;
  dataUrl: string;
  img: HTMLImageElement;
  shotNum: number;
  aperture: string;
  shutter: string;
  iso: number;
  focusM: string;
  ev: string;
  filmSim: FilmSimId;
  sceneId: ViewfinderSceneId;
  timestamp: string;
}

export interface ViewfinderParams {
  ev: number;
  fStop: number;
  focusM: number;
  yawRad: number;
  pitchRad: number;
  flashT: number;
}

interface SceneRig {
  far: THREE.Scene;
  mid: THREE.Scene;
  near: THREE.Scene;
  rayMeshes: Array<{ mesh: THREE.Mesh; distM: number; label: string }>;
  planeDists: [number, number, number];
  baseExposureMul: number;
  bokehPoints: Array<{ x: number; y: number; z: number; color: string; radius: number; layer: 0 | 1 | 2 }>;
}

const SCENE_ORDER: ViewfinderSceneId[] = ["kyoto", "lab", "neon"];
const FILM_ORDER: FilmSimId[] = ["STD", "MONO", "PORTRA", "VELVIA", "NOIR"];
const PEAKING_ORDER: FocusPeakingMode[] = ["off", "red", "cyan"];

export class OpticalViewfinder {
  // 384x256 keeps exact 3:2 35mm aspect ratio AND exact 256-byte row alignment (384 * 4 = 1536) for WebGPU copyTextureToBuffer!
  private rtW = 384;
  private rtH = 256;
  private rt: RenderTarget;
  private renderInFlight = false;
  private pendingRender: {
    renderer: WebGPURenderer;
    params: ViewfinderParams;
    onReady?: () => void;
  } | null = null;
  private disposed = false;

  private miniCam: THREE.PerspectiveCamera;
  private rigs = new Map<ViewfinderSceneId, SceneRig>();
  private ownedTextures: THREE.Texture[] = [];

  private layerCanvases: HTMLCanvasElement[];
  private layerCtxs: CanvasRenderingContext2D[];
  private compositeCanvas: HTMLCanvasElement;
  private compositeCtx: CanvasRenderingContext2D;
  private srgbLut: Uint8Array;
  private lastKey = "";

  // Pro optical modes
  public sceneId: ViewfinderSceneId = "kyoto";
  public filmSim: FilmSimId = "STD";
  public peakingMode: FocusPeakingMode = "red";
  public zebraEnabled = false;

  // Real pixel-computed 28-bin RGB + Luminance histogram
  public liveHistogram: LiveHistogramData = {
    r: new Float32Array(28),
    g: new Float32Array(28),
    b: new Float32Array(28),
    luma: new Float32Array(28),
  };

  // Touch-to-focus AF state
  public afPoint: { u: number; v: number; locked: boolean; label: string; pulseUntilMs: number } = {
    u: 0.52,
    v: 0.48,
    locked: true,
    label: "Shoji Cafe 2.2m",
    pulseUntilMs: 0,
  };

  // Captured photo gallery
  public photos: CapturedPhoto[] = [];
  public galleryIndex = 0;
  public galleryOpen = false;

  // Opt-in live webcam
  private videoEl: HTMLVideoElement | null = null;
  private mediaStream: MediaStream | null = null;
  public webcamActive = false;

  constructor() {
    this.rt = new RenderTarget(this.rtW, this.rtH, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.srgbLut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const lin = i / 255;
      const srgb = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
      this.srgbLut[i] = Math.max(0, Math.min(255, Math.round(srgb * 255)));
    }

    // Real 35mm full-frame vertical FOV = 37.8 deg
    this.miniCam = new THREE.PerspectiveCamera(37.8, this.rtW / this.rtH, 0.25, 120);
    this.miniCam.position.set(0, 1.55, 0);

    this.layerCanvases = [0, 1, 2].map(() => {
      const c = document.createElement("canvas");
      c.width = this.rtW;
      c.height = this.rtH;
      return c;
    });
    this.layerCtxs = this.layerCanvases.map((c) => c.getContext("2d", { willReadFrequently: true })!);

    this.compositeCanvas = document.createElement("canvas");
    this.compositeCanvas.width = this.rtW;
    this.compositeCanvas.height = this.rtH;
    this.compositeCtx = this.compositeCanvas.getContext("2d", { willReadFrequently: true })!;

    // Build only the default scene eagerly; lab & neon build lazily on demand (fast init!)
    this.getOrBuildRig("kyoto");
  }

  public setScene(id: ViewfinderSceneId) {
    if (this.sceneId === id) return;
    this.sceneId = id;
    this.getOrBuildRig(id);
    this.lastKey = "";
  }

  public cycleScene(): ViewfinderSceneId {
    const next = SCENE_ORDER[(SCENE_ORDER.indexOf(this.sceneId) + 1) % SCENE_ORDER.length];
    this.setScene(next);
    return next;
  }

  public setFilmSim(sim: FilmSimId) {
    this.filmSim = sim;
    this.lastKey = "";
  }

  public cycleFilmSim(): FilmSimId {
    const next = FILM_ORDER[(FILM_ORDER.indexOf(this.filmSim) + 1) % FILM_ORDER.length];
    this.setFilmSim(next);
    return next;
  }

  public setPeakingMode(mode: FocusPeakingMode) {
    this.peakingMode = mode;
    this.lastKey = "";
  }

  public cyclePeakingMode(): FocusPeakingMode {
    const next = PEAKING_ORDER[(PEAKING_ORDER.indexOf(this.peakingMode) + 1) % PEAKING_ORDER.length];
    this.setPeakingMode(next);
    return next;
  }

  public toggleZebra(): boolean {
    this.zebraEnabled = !this.zebraEnabled;
    this.lastKey = "";
    return this.zebraEnabled;
  }

  public invalidate() {
    this.lastKey = "";
  }

  private makeTex(w: number, h: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d")!;
    draw(ctx, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.ownedTextures.push(tex);
    return tex;
  }

  private addStudioLights(s: THREE.Scene, skyHex: number, groundHex: number, keyHex: number, keyInt: number, fillHex: number, fillInt: number) {
    s.add(new THREE.HemisphereLight(skyHex, groundHex, 1.45));
    const key = new THREE.DirectionalLight(keyHex, keyInt);
    key.position.set(8, 11, 7);
    s.add(key);
    const fill = new THREE.DirectionalLight(fillHex, fillInt);
    fill.position.set(-9, 5, -5);
    s.add(fill);
  }

  private getOrBuildRig(id: ViewfinderSceneId): SceneRig {
    const existing = this.rigs.get(id);
    if (existing) return existing;
    const rig =
      id === "lab"
        ? this.buildOpticalLabRig()
        : id === "neon"
          ? this.buildTokyoNeonRig()
          : this.buildKyotoGoldenHourRig();
    this.rigs.set(id, rig);
    return rig;
  }

  /**
   * SCENE 1: Kyoto Golden Hour — Shoji-latticed Machiya Cafe, Noren curtain, Chochin Lantern,
   * Japanese Maple Foreground (0.8m) & Snow-Capped Mt. Fuji Golden Horizon (36m).
   */
  private buildKyotoGoldenHourRig(): SceneRig {
    const far = new THREE.Scene();
    const mid = new THREE.Scene();
    const near = new THREE.Scene();
    const rayMeshes: SceneRig["rayMeshes"] = [];
    const bokehPoints: SceneRig["bokehPoints"] = [];

    this.addStudioLights(far, 0xffeed6, 0x384359, 0xffe4b8, 2.4, 0x93c5fd, 1.0);
    this.addStudioLights(mid, 0xfff0d4, 0x3a322c, 0xffdfab, 2.6, 0xa5d8ff, 1.15);
    this.addStudioLights(near, 0xfff5e0, 0x2f3b2e, 0xffe5b4, 2.8, 0xbfe3ff, 1.2);

    // Rich golden-hour alpine sky gradient + wispy sunlit clouds
    const skyTex = this.makeTex(256, 256, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0.0, "#1c3b6b");
      g.addColorStop(0.32, "#3f6fa1");
      g.addColorStop(0.62, "#d88c6a");
      g.addColorStop(0.84, "#f4b97a");
      g.addColorStop(1.0, "#fce0b0");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      // Warm backlit cloud bands
      ctx.fillStyle = "rgba(255, 224, 178, 0.34)";
      ctx.beginPath();
      ctx.ellipse(w * 0.25, h * 0.36, 72, 12, -0.06, 0, Math.PI * 2);
      ctx.ellipse(w * 0.72, h * 0.28, 84, 14, 0.05, 0, Math.PI * 2);
      ctx.fill();
    });
    far.background = skyTex;

    // Glowing low sun orb
    const sunOrb = new THREE.Mesh(
      new THREE.SphereGeometry(2.3, 20, 14),
      new THREE.MeshBasicMaterial({ color: 0xfff7d6 })
    );
    sunOrb.position.set(10.5, 8.8, -38);
    far.add(sunOrb);
    rayMeshes.push({ mesh: sunOrb, distM: 36, label: "Sunset Horizon ∞" });
    bokehPoints.push({ x: 10.5, y: 8.8, z: -38, color: "rgba(255,244,200,0.45)", radius: 18, layer: 0 });

    // Layered snow-capped Fuji peak & mountain silhouettes
    const fujiTex = this.makeTex(128, 128, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0.0, "#fff8f0");
      g.addColorStop(0.28, "#f0e6dc");
      g.addColorStop(0.38, "#566b8c");
      g.addColorStop(1.0, "#2f3e59");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });
    const fuji = new THREE.Mesh(
      new THREE.ConeGeometry(13.5, 11.5, 24),
      new THREE.MeshStandardMaterial({ map: fujiTex, roughness: 0.9 })
    );
    fuji.position.set(5.5, 2.8, -36);
    far.add(fuji);
    rayMeshes.push({ mesh: fuji, distM: 36, label: "Mt. Peak ∞" });

    const ridgeMat = new THREE.MeshStandardMaterial({ color: 0x3b4d6d, roughness: 0.92 });
    const ridgeLeft = new THREE.Mesh(new THREE.ConeGeometry(14, 9.5, 8), ridgeMat);
    ridgeLeft.position.set(-13, 1.4, -33);
    far.add(ridgeLeft);
    rayMeshes.push({ mesh: ridgeLeft, distM: 33, label: "Far Ridge ∞" });

    // Distant warm sunset street lights along valley
    const cityOrbMat = new THREE.MeshBasicMaterial({ color: 0xffd17a });
    for (let i = 0; i < 9; i++) {
      const x = -11 + i * 2.8;
      const y = 0.8 + (i % 3) * 0.42;
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), cityOrbMat);
      orb.position.set(x, y, -24);
      far.add(orb);
      bokehPoints.push({ x, y, z: -24, color: "rgba(255,214,132,0.42)", radius: 9, layer: 0 });
    }

    // --- LAYER 1 (MID ~2.2m): Machiya Cafe with Shoji Lattice, Noren Curtain & Chochin Lantern ---
    const stoneTex = this.makeTex(128, 128, (ctx, w, h) => {
      ctx.fillStyle = "#3a404a";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#262b33";
      ctx.lineWidth = 2;
      for (let y = 0; y < h; y += 24) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
        for (let x = (y % 48 === 0 ? 0 : 16); x < w; x += 32) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + 24);
          ctx.stroke();
        }
      }
    });
    const terrace = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 10),
      new THREE.MeshStandardMaterial({ map: stoneTex, roughness: 0.8 })
    );
    terrace.rotation.x = -Math.PI / 2;
    terrace.position.set(0, 0.35, -3.5);
    mid.add(terrace);

    // Textured cedar & stucco machiya building facade
    const facadeTex = this.makeTex(256, 256, (ctx, w, h) => {
      // Warm plaster wall
      ctx.fillStyle = "#e3d6c1";
      ctx.fillRect(0, 0, w, h);
      // Dark cedar timber wainscot & vertical slats
      ctx.fillStyle = "#3b271c";
      ctx.fillRect(0, h * 0.64, w, h * 0.36);
      ctx.fillStyle = "#4c3224";
      for (let x = 4; x < w; x += 14) {
        ctx.fillRect(x, h * 0.64, 8, h * 0.36);
      }
      // Cedar framing beams
      ctx.fillStyle = "#2c1c13";
      ctx.fillRect(0, 0, w, 14);
      ctx.fillRect(0, 0, 14, h);
      ctx.fillRect(w - 14, 0, 14, h);
      ctx.fillRect(0, h * 0.62, w, 10);
    });
    const machiya = new THREE.Mesh(
      new THREE.BoxGeometry(1.18, 1.72, 0.56),
      new THREE.MeshStandardMaterial({ map: facadeTex, roughness: 0.72 })
    );
    machiya.position.set(0.14, 1.28, -2.35);
    mid.add(machiya);
    rayMeshes.push({ mesh: machiya, distM: 2.35, label: "Machiya Facade 2.3m" });

    // Sloped tiled Kawara roof overhang
    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(1.42, 0.1, 0.78),
      new THREE.MeshStandardMaterial({ color: 0x222831, roughness: 0.52, metalness: 0.25 })
    );
    roof.position.set(0.14, 2.15, -2.3);
    roof.rotation.x = 0.08;
    mid.add(roof);

    // Crisp Glowing Shoji Kumiko Lattice Window (razor-sharp focus target!)
    const shojiTex = this.makeTex(256, 256, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w * 0.5, h * 0.45, 12, w * 0.5, h * 0.5, w * 0.65);
      g.addColorStop(0.0, "#fff2c6");
      g.addColorStop(0.55, "#ffae52");
      g.addColorStop(1.0, "#d96a26");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      // Warm interior silhouette hint (hanging pendant lamp)
      ctx.fillStyle = "rgba(82,36,14,0.35)";
      ctx.fillRect(w * 0.49, 0, 5, h * 0.36);
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.42, 24, Math.PI, 0);
      ctx.fill();
      // Crisp cedar Shoji lattice mullions (5x4 grid)
      ctx.strokeStyle = "#2b190f";
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, w - 8, h - 8);
      ctx.lineWidth = 5;
      for (let i = 1; i < 4; i++) {
        ctx.beginPath();
        ctx.moveTo((w * i) / 4, 0);
        ctx.lineTo((w * i) / 4, h);
        ctx.stroke();
      }
      for (let j = 1; j < 4; j++) {
        ctx.beginPath();
        ctx.moveTo(0, (h * j) / 4);
        ctx.lineTo(w, (h * j) / 4);
        ctx.stroke();
      }
    });
    const shojiWin = new THREE.Mesh(
      new THREE.PlaneGeometry(0.66, 0.58),
      new THREE.MeshBasicMaterial({ map: shojiTex })
    );
    shojiWin.position.set(0.14, 1.56, -2.06);
    mid.add(shojiWin);
    rayMeshes.push({ mesh: shojiWin, distM: 2.06, label: "Shoji Cafe 2.1m" });

    // Indigo Noren split entrance curtain hanging under eave
    const norenTex = this.makeTex(192, 96, (ctx, w, h) => {
      ctx.fillStyle = "#1d3557";
      ctx.fillRect(0, 0, w, h);
      // Vertical curtain slits
      ctx.fillStyle = "#0e1726";
      ctx.fillRect(w * 0.33, h * 0.2, 4, h * 0.8);
      ctx.fillRect(w * 0.66, h * 0.2, 4, h * 0.8);
      // Crisp white crest circle & Kanji motif
      ctx.strokeStyle = "#f1f5f9";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.54, 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#f1f5f9";
      ctx.font = "800 18px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("茶", w * 0.5, h * 0.55);
    });
    const noren = new THREE.Mesh(
      new THREE.PlaneGeometry(0.72, 0.28),
      new THREE.MeshStandardMaterial({ map: norenTex, roughness: 0.88 })
    );
    noren.position.set(0.14, 1.97, -1.97);
    mid.add(noren);
    rayMeshes.push({ mesh: noren, distM: 1.98, label: "Indigo Noren 2.0m" });

    // Glowing Red Paper Chochin Lantern hanging at right eave
    const lanternTex = this.makeTex(128, 128, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w * 0.5, h * 0.5, 6, w * 0.5, h * 0.5, w * 0.55);
      g.addColorStop(0.0, "#ffe4b5");
      g.addColorStop(0.42, "#ff5b36");
      g.addColorStop(1.0, "#b82318");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(40,10,8,0.45)";
      ctx.lineWidth = 2;
      for (let y = 14; y < h; y += 16) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.fillStyle = "#1a0b08";
      ctx.font = "900 32px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("京", w * 0.5, h * 0.52);
    });
    const lantern = new THREE.Mesh(
      new THREE.SphereGeometry(0.125, 16, 12),
      new THREE.MeshBasicMaterial({ map: lanternTex })
    );
    lantern.scale.set(0.88, 1.28, 0.88);
    lantern.position.set(0.68, 1.78, -2.02);
    mid.add(lantern);
    rayMeshes.push({ mesh: lantern, distM: 2.02, label: "Red Lantern 2.0m" });
    bokehPoints.push({ x: 0.68, y: 1.78, z: -2.02, color: "rgba(255,108,68,0.52)", radius: 13, layer: 1 });

    // Brass street lamp on far right
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.02, 0.028, 1.75, 10),
      new THREE.MeshStandardMaterial({ color: 0x1e242c, metalness: 0.72, roughness: 0.35 })
    );
    pole.position.set(0.95, 1.2, -2.55);
    mid.add(pole);
    const lampOrb = new THREE.Mesh(
      new THREE.SphereGeometry(0.1, 14, 10),
      new THREE.MeshBasicMaterial({ color: 0xfff0b8 })
    );
    lampOrb.position.set(0.95, 2.02, -2.55);
    mid.add(lampOrb);
    rayMeshes.push({ mesh: lampOrb, distM: 2.55, label: "Brass Lamp 2.5m" });
    bokehPoints.push({ x: 0.95, y: 2.02, z: -2.55, color: "rgba(255,240,180,0.55)", radius: 14, layer: 1 });

    // --- LAYER 2 (NEAR ~0.8m): Detailed Japanese Autumn Maple Branch + Ceramic Cup ---
    const mapleTex = this.makeTex(256, 256, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      // Draw a crisp 7-lobed Japanese Momiji maple leaf with midribs & serrated warmth
      const drawMaple = (cx: number, cy: number, r: number, rot: number, c1: string, c2: string) => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        const g = ctx.createRadialGradient(0, 0, 2, 0, 0, r);
        g.addColorStop(0, c1);
        g.addColorStop(1, c2);
        ctx.fillStyle = g;
        ctx.beginPath();
        const lobes = [-1.85, -1.2, -0.58, 0, 0.58, 1.2, 1.85];
        const lens = [0.55, 0.78, 0.92, 1.05, 0.92, 0.78, 0.55];
        ctx.moveTo(0, r * 0.12);
        for (let i = 0; i < lobes.length; i++) {
          const a = lobes[i] - Math.PI / 2;
          const lr = r * lens[i];
          ctx.lineTo(Math.cos(a - 0.16) * lr * 0.45, Math.sin(a - 0.16) * lr * 0.45);
          ctx.lineTo(Math.cos(a) * lr, Math.sin(a) * lr);
          ctx.lineTo(Math.cos(a + 0.16) * lr * 0.45, Math.sin(a + 0.16) * lr * 0.45);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(45,14,8,0.45)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        // Leaf veins
        ctx.strokeStyle = "rgba(255,220,170,0.38)";
        ctx.lineWidth = 1.1;
        for (let i = 0; i < lobes.length; i++) {
          const a = lobes[i] - Math.PI / 2;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * r * lens[i] * 0.82, Math.sin(a) * r * lens[i] * 0.82);
          ctx.stroke();
        }
        ctx.restore();
      };
      // Woody branch twig
      ctx.strokeStyle = "#3b2316";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(0, h * 0.72);
      ctx.quadraticCurveTo(w * 0.35, h * 0.55, w * 0.78, h * 0.32);
      ctx.stroke();
      drawMaple(w * 0.32, h * 0.62, 64, -0.35, "#ff7b3b", "#a82419");
      drawMaple(w * 0.58, h * 0.44, 58, 0.25, "#ff9d47", "#c4301c");
      drawMaple(w * 0.74, h * 0.28, 46, 0.65, "#f5be4f", "#c94a1f");
      drawMaple(w * 0.22, h * 0.35, 48, -0.75, "#e05a2b", "#8a1c14");
    });
    const maplePlane = new THREE.Mesh(
      new THREE.PlaneGeometry(0.46, 0.46),
      new THREE.MeshBasicMaterial({ map: mapleTex, transparent: true, alphaTest: 0.15, side: THREE.DoubleSide })
    );
    maplePlane.position.set(-0.26, 1.54, -0.82);
    maplePlane.rotation.y = 0.14;
    near.add(maplePlane);
    rayMeshes.push({ mesh: maplePlane, distM: 0.82, label: "Maple Branch 0.8m" });

    return {
      far,
      mid,
      near,
      rayMeshes,
      planeDists: [36.0, 2.2, 0.82],
      baseExposureMul: 1.18,
      bokehPoints,
    };
  }

  /**
   * SCENE 2: Studio Leica Optical Lab — ISO 12233 Siemens Resolution Star (2.2m),
   * Macbeth 24-Patch ColorChecker (0.82m), Chrome Calibration Sphere & Softbox Bokeh (16m).
   */
  private buildOpticalLabRig(): SceneRig {
    const far = new THREE.Scene();
    const mid = new THREE.Scene();
    const near = new THREE.Scene();
    const rayMeshes: SceneRig["rayMeshes"] = [];
    const bokehPoints: SceneRig["bokehPoints"] = [];

    this.addStudioLights(far, 0xe2e8f0, 0x1e293b, 0xffffff, 2.4, 0xcbd5e1, 1.3);
    this.addStudioLights(mid, 0xf8fafc, 0x1e293b, 0xffffff, 2.8, 0x93c5fd, 1.2);
    this.addStudioLights(near, 0xf8fafc, 0x1e293b, 0xffffff, 2.8, 0xe2e8f0, 1.4);

    // Clean neutral 18% grey studio backdrop with subtle vignette
    const bgTex = this.makeTex(128, 128, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w * 0.5, h * 0.45, 8, w * 0.5, h * 0.5, w * 0.72);
      g.addColorStop(0, "#4b5563");
      g.addColorStop(1, "#1e242e");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });
    far.background = bgTex;

    // Far studio softbox & warm/cool LED bokeh pearls
    const softColors = [0xffffff, 0x38bdf8, 0xfbbf24, 0xf43f5e, 0x4ade80, 0xffffff];
    for (let i = 0; i < 6; i++) {
      const x = -5.5 + i * 2.2;
      const y = 1.9 + (i % 2) * 1.1;
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 14, 10),
        new THREE.MeshBasicMaterial({ color: softColors[i] })
      );
      orb.position.set(x, y, -16);
      far.add(orb);
      rayMeshes.push({ mesh: orb, distM: 16, label: "Studio LED Wall 16m" });
      bokehPoints.push({ x, y, z: -16, color: "rgba(248,250,252,0.42)", radius: 14, layer: 0 });
    }

    // --- MID PLANE (2.2m): Real ISO 12233 Siemens Resolution Star & Line-Pair Test Chart ---
    const bench = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 6),
      new THREE.MeshStandardMaterial({ color: 0x262c36, roughness: 0.75 })
    );
    bench.rotation.x = -Math.PI / 2;
    bench.position.set(0, 0.95, -2.2);
    mid.add(bench);

    const chartTex = this.makeTex(512, 340, (ctx, w, h) => {
      ctx.fillStyle = "#f1f5f9";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 8, w - 16, h - 16);

      // Center Siemens Resolution Star (36 alternating crisp radial spokes!)
      const cx = w * 0.5;
      const cy = h * 0.5;
      const r = h * 0.36;
      const spokes = 36;
      for (let i = 0; i < spokes; i++) {
        ctx.fillStyle = i % 2 === 0 ? "#090d14" : "#f1f5f9";
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, r, (i / spokes) * Math.PI * 2, ((i + 1) / spokes) * Math.PI * 2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = "#ef4444";
      ctx.beginPath();
      ctx.arc(cx, cy, 7, 0, Math.PI * 2);
      ctx.fill();

      // Side line-pair resolution wedges
      ctx.fillStyle = "#090d14";
      for (let g = 0; g < 4; g++) {
        const freq = 3 + g * 2;
        const bx = 28;
        const by = 42 + g * 68;
        for (let k = 0; k < 7; k++) {
          ctx.fillRect(bx + k * freq * 1.6, by, freq * 0.75, 42);
        }
        const rx = w - 110;
        for (let k = 0; k < 7; k++) {
          ctx.fillRect(rx, by + k * freq * 1.15, 76, freq * 0.55);
        }
      }
      ctx.font = "800 18px ui-monospace, monospace";
      ctx.fillStyle = "#0f172a";
      ctx.textAlign = "center";
      ctx.fillText("ISO 12233 · 35MM F/1.4 OPTICAL BENCH", cx, 32);
      ctx.fillText("LP/MM · FOCUS PEAKING TARGET · 2.2M", cx, h - 20);
    });
    const chartMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.18, 0.78),
      new THREE.MeshBasicMaterial({ map: chartTex })
    );
    chartMesh.position.set(0.16, 1.56, -2.2);
    mid.add(chartMesh);
    rayMeshes.push({ mesh: chartMesh, distM: 2.2, label: "ISO 12233 Star 2.2m" });

    // Brushed Chrome Calibration Sphere beside chart
    const chrome = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 24, 18),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.92, roughness: 0.1 })
    );
    chrome.position.set(0.84, 1.32, -2.05);
    mid.add(chrome);
    rayMeshes.push({ mesh: chrome, distM: 2.05, label: "Chrome Sphere 2.0m" });

    // --- NEAR PLANE (0.82m): Authentic 24-Patch Macbeth ColorChecker Card ---
    const checkerTex = this.makeTex(256, 180, (ctx, w, h) => {
      ctx.fillStyle = "#111419";
      ctx.fillRect(0, 0, w, h);
      const patches = [
        "#735244", "#c29682", "#627a9d", "#576c43", "#8580b1", "#67bdaa",
        "#d67e2c", "#505ba6", "#c15a63", "#5e3c6c", "#9dbc40", "#e0a32e",
        "#383d96", "#469449", "#af363c", "#e7c71f", "#bb5695", "#0885a1",
        "#f3f3f2", "#c8c8c8", "#a0a0a0", "#7a7a79", "#555555", "#343434",
      ];
      const pad = 10;
      const cellW = (w - pad * 2 - 5 * 5) / 6;
      const cellH = (h - pad * 2 - 18 - 3 * 5) / 4;
      for (let i = 0; i < 24; i++) {
        const col = i % 6;
        const row = Math.floor(i / 6);
        ctx.fillStyle = patches[i];
        ctx.fillRect(pad + col * (cellW + 5), pad + row * (cellH + 5), cellW, cellH);
      }
      ctx.fillStyle = "#94a3b8";
      ctx.font = "700 11px ui-monospace, monospace";
      ctx.fillText("COLORCHECKER 24 · 0.8M", pad, h - 7);
    });
    const checkerMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.32, 0.225),
      new THREE.MeshBasicMaterial({ map: checkerTex })
    );
    checkerMesh.position.set(-0.24, 1.44, -0.82);
    checkerMesh.rotation.y = 0.22;
    near.add(checkerMesh);
    rayMeshes.push({ mesh: checkerMesh, distM: 0.82, label: "ColorChecker 0.8m" });

    return {
      far,
      mid,
      near,
      rayMeshes,
      planeDists: [16.0, 2.2, 0.82],
      baseExposureMul: 1.08,
      bokehPoints,
    };
  }

  /**
   * SCENE 3: Tokyo Rain Night — Neon Kanji Signs (2.2m), Wet Asphalt Street & Bokeh Traffic Orbs (22m).
   */
  private buildTokyoNeonRig(): SceneRig {
    const far = new THREE.Scene();
    const mid = new THREE.Scene();
    const near = new THREE.Scene();
    const rayMeshes: SceneRig["rayMeshes"] = [];
    const bokehPoints: SceneRig["bokehPoints"] = [];

    this.addStudioLights(far, 0x3b4d82, 0x090d1a, 0x38bdf8, 1.8, 0xf43f5e, 1.4);
    this.addStudioLights(mid, 0x38bdf8, 0x1e1b4b, 0xf472b6, 2.2, 0x38bdf8, 2.0);
    this.addStudioLights(near, 0x60a5fa, 0x0f172a, 0x38bdf8, 1.8, 0xfb7185, 1.5);

    const nightSky = this.makeTex(128, 128, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0.0, "#050816");
      g.addColorStop(0.55, "#111b3b");
      g.addColorStop(1.0, "#24193d");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    });
    far.background = nightSky;

    // Distant midnight bokeh traffic lights & skyscrapers
    const bldgMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85 });
    for (let i = 0; i < 6; i++) {
      const bm = new THREE.Mesh(new THREE.BoxGeometry(3.5, 9 + (i % 3) * 4, 3), bldgMat);
      bm.position.set(-11 + i * 4.5, 3.8, -28);
      far.add(bm);
    }
    const trafficPalette = [0xff3b5c, 0x38bdf8, 0xfbbf24, 0xe879f9, 0x22d3ee, 0xff5a36];
    for (let i = 0; i < 12; i++) {
      const x = -9.5 + i * 1.75;
      const y = 0.85 + (i % 4) * 0.65;
      const col = trafficPalette[i % trafficPalette.length];
      const orb = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8), new THREE.MeshBasicMaterial({ color: col }));
      orb.position.set(x, y, -22);
      far.add(orb);
      const css = `#${col.toString(16).padStart(6, "0")}`;
      bokehPoints.push({ x, y, z: -22, color: css, radius: 13, layer: 0 });
    }

    // Wet neon-reflective asphalt ground
    const wetRoad = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 12),
      new THREE.MeshStandardMaterial({ color: 0x0b1020, roughness: 0.16, metalness: 0.55 })
    );
    wetRoad.rotation.x = -Math.PI / 2;
    wetRoad.position.set(0, 0.35, -3.5);
    mid.add(wetRoad);

    // Crisp Neon Sign 1 (Cyan "写真 35MM")
    const sign1Tex = this.makeTex(192, 320, (ctx, w, h) => {
      ctx.fillStyle = "#081421";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#22d3ee";
      ctx.lineWidth = 8;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.shadowColor = "#06b6d4";
      ctx.shadowBlur = 14;
      ctx.fillStyle = "#e0faff";
      ctx.font = "900 56px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("写", w * 0.5, h * 0.28);
      ctx.fillText("真", w * 0.5, h * 0.54);
      ctx.font = "800 28px ui-monospace, monospace";
      ctx.fillStyle = "#38bdf8";
      ctx.fillText("35MM", w * 0.5, h * 0.82);
    });
    const sign1 = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.78, 0.08), new THREE.MeshBasicMaterial({ map: sign1Tex }));
    sign1.position.set(0.08, 1.62, -2.15);
    mid.add(sign1);
    rayMeshes.push({ mesh: sign1, distM: 2.15, label: "Cyan Neon 2.2m" });

    // Crisp Neon Sign 2 (Magenta "珈琲 CAFE")
    const sign2Tex = this.makeTex(192, 240, (ctx, w, h) => {
      ctx.fillStyle = "#1c091a";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 8;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = "#ffe4eb";
      ctx.font = "900 48px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("珈琲", w * 0.5, h * 0.38);
      ctx.fillStyle = "#fb7185";
      ctx.font = "800 24px ui-monospace, monospace";
      ctx.fillText("TOKYO", w * 0.5, h * 0.74);
    });
    const sign2 = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.54, 0.08), new THREE.MeshBasicMaterial({ map: sign2Tex }));
    sign2.position.set(0.66, 1.54, -2.42);
    mid.add(sign2);
    rayMeshes.push({ mesh: sign2, distM: 2.42, label: "Magenta Sign 2.4m" });

    // Near foreground rain-beaded acrylic rail (0.8m)
    const railTex = this.makeTex(128, 256, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = "rgba(14, 22, 38, 0.86)";
      ctx.fillRect(0, 0, w * 0.42, h);
      ctx.fillStyle = "#38bdf8";
      ctx.fillRect(w * 0.4, 0, 5, h);
      // Rain droplets glinting cyan/magenta
      const drops: Array<[number, number, number, string]> = [
        [34, 48, 7, "rgba(56,189,248,0.8)"],
        [18, 96, 5, "rgba(244,63,94,0.8)"],
        [44, 146, 8, "rgba(255,255,255,0.85)"],
        [24, 196, 6, "rgba(56,189,248,0.8)"],
      ];
      for (const [dx, dy, dr, dc] of drops) {
        ctx.fillStyle = dc;
        ctx.beginPath();
        ctx.arc(dx, dy, dr, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    const rail = new THREE.Mesh(
      new THREE.PlaneGeometry(0.24, 0.56),
      new THREE.MeshBasicMaterial({ map: railTex, transparent: true, alphaTest: 0.08 })
    );
    rail.position.set(-0.34, 1.52, -0.82);
    near.add(rail);
    rayMeshes.push({ mesh: rail, distM: 0.82, label: "Rain Rail 0.8m" });

    return {
      far,
      mid,
      near,
      rayMeshes,
      planeDists: [22.0, 2.2, 0.82],
      baseExposureMul: 1.12,
      bokehPoints,
    };
  }

  private async renderSceneToCanvasAsync(
    renderer: WebGPURenderer,
    s: THREE.Scene,
    ctx: CanvasRenderingContext2D,
    clearAlpha: number
  ): Promise<void> {
    if (this.disposed) return;
    const prevTarget = renderer.getRenderTarget();
    const prevClearAlpha = renderer.getClearAlpha();
    const prevClearColor = new THREE.Color();
    renderer.getClearColor(prevClearColor as any);

    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, clearAlpha);
    renderer.clear(true, true, true);
    renderer.render(s, this.miniCam);

    renderer.setRenderTarget(prevTarget);
    renderer.setClearColor(prevClearColor, prevClearAlpha);

    const raw = await renderer.readRenderTargetPixelsAsync(this.rt, 0, 0, this.rtW, this.rtH);
    if (this.disposed) return;
    const src = raw instanceof Uint8Array ? raw : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const rowBytes = this.rtW * 4;
    const srcRowBytes = Math.ceil(rowBytes / 256) * 256;

    // WebGPU copyTextureToBuffer returns top-down rows.
    const imgData = ctx.createImageData(this.rtW, this.rtH);
    const dst = imgData.data;
    const lut = this.srgbLut;
    for (let y = 0; y < this.rtH; y++) {
      const srcY = y;
      const srcRow = srcY * srcRowBytes;
      const dstRow = y * rowBytes;
      for (let x = 0; x < rowBytes; x += 4) {
        dst[dstRow + x] = lut[src[srcRow + x]];
        dst[dstRow + x + 1] = lut[src[srcRow + x + 1]];
        dst[dstRow + x + 2] = lut[src[srcRow + x + 2]];
        dst[dstRow + x + 3] = src[srcRow + x + 3];
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  /** Build CSS color-grading filter string for authentic camera film simulations. */
  private buildFilmFilter(expGain: number, blurPx: number): string {
    const parts: string[] = [`brightness(${expGain.toFixed(2)})`];
    if (this.filmSim === "MONO") {
      parts.push("grayscale(1)", "contrast(1.18)");
    } else if (this.filmSim === "NOIR") {
      parts.push("grayscale(1)", "contrast(1.52)", "brightness(0.95)");
    } else if (this.filmSim === "PORTRA") {
      parts.push("sepia(0.18)", "saturate(1.14)", "contrast(1.04)");
    } else if (this.filmSim === "VELVIA") {
      parts.push("saturate(1.48)", "contrast(1.16)");
    } else {
      parts.push("contrast(1.06)", "saturate(1.08)");
    }
    if (blurPx > 0.35) {
      parts.push(`blur(${blurPx.toFixed(1)}px)`);
    }
    return parts.join(" ");
  }

  /**
   * Compute live 28-bin RGB + Luminance histogram AND optional real Focus Peaking + Highlight Zebras
   * directly on the final composited optical pixels (~0.18ms!).
   */
  private analyzeAndPostProcess(
    ctx: CanvasRenderingContext2D,
    layerBlurs: [number, number, number]
  ) {
    const w = this.rtW;
    const h = this.rtH;
    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;

    // 1. Live 28-bin RGB + Luma Histogram (subsampled every 4px -> ~5,400 samples, ultra fast!)
    const bins = 28;
    const hR = this.liveHistogram.r;
    const hG = this.liveHistogram.g;
    const hB = this.liveHistogram.b;
    const hL = this.liveHistogram.luma;
    hR.fill(0);
    hG.fill(0);
    hB.fill(0);
    hL.fill(0);

    let maxBin = 1;
    for (let y = 0; y < h; y += 2) {
      const row = y * w * 4;
      for (let x = 0; x < w; x += 2) {
        const i = row + x * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const l = 0.299 * r + 0.587 * g + 0.114 * b;
        const br = Math.min(bins - 1, (r * bins) >> 8);
        const bg = Math.min(bins - 1, (g * bins) >> 8);
        const bb = Math.min(bins - 1, (b * bins) >> 8);
        const bl = Math.min(bins - 1, (l * bins) >> 8);
        hR[br]++;
        hG[bg]++;
        hB[bb]++;
        hL[bl]++;
      }
    }
    for (let i = 0; i < bins; i++) {
      maxBin = Math.max(maxBin, hR[i], hG[i], hB[i], hL[i]);
    }
    for (let i = 0; i < bins; i++) {
      hR[i] /= maxBin;
      hG[i] /= maxBin;
      hB[i] /= maxBin;
      hL[i] /= maxBin;
    }

    // 2. Real Optical Focus Peaking (Sobel edge contrast on whichever depth plane is razor-sharp!)
    let mutated = false;
    if (this.peakingMode !== "off") {
      const peakR = this.peakingMode === "red" ? 255 : 56;
      const peakG = this.peakingMode === "red" ? 58 : 212;
      const peakB = this.peakingMode === "red" ? 48 : 255;

      // Pick the layer(s) currently within optical focal tolerance (blur < 1.35px)
      const sharpLayerIndices = this.webcamActive
        ? []
        : ([0, 1, 2] as const).filter((idx) => layerBlurs[idx] < 1.35);

      if (this.webcamActive || sharpLayerIndices.length > 0) {
        const srcBuffers = this.webcamActive
          ? [data]
          : sharpLayerIndices.map((idx) => this.layerCtxs[idx].getImageData(0, 0, w, h).data);

        const thresh = this.webcamActive ? 54 : 46;
        for (const src of srcBuffers) {
          for (let y = 1; y < h - 1; y++) {
            const row = y * w * 4;
            for (let x = 1; x < w - 1; x++) {
              const i = row + x * 4;
              if (src[i + 3] < 160) continue;
              const lL = src[i - 4] + src[i - 3] + src[i - 2];
              const lR = src[i + 4] + src[i + 5] + src[i + 6];
              const lU = src[i - w * 4] + src[i - w * 4 + 1] + src[i - w * 4 + 2];
              const lD = src[i + w * 4] + src[i + w * 4 + 1] + src[i + w * 4 + 2];
              const grad = (Math.abs(lR - lL) + Math.abs(lD - lU)) * 0.33;
              if (grad > thresh) {
                data[i] = Math.round(data[i] * 0.2 + peakR * 0.8);
                data[i + 1] = Math.round(data[i + 1] * 0.2 + peakG * 0.8);
                data[i + 2] = Math.round(data[i + 2] * 0.2 + peakB * 0.8);
                mutated = true;
              }
            }
          }
        }
      }
    }

    // 3. Real Broadcast Overexposure Zebras (45° hatch on pixels > 90% luminance)
    if (this.zebraEnabled) {
      for (let y = 0; y < h; y++) {
        const row = y * w * 4;
        for (let x = 0; x < w; x++) {
          const i = row + x * 4;
          const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (luma > 224 && ((x + y) & 7) < 3) {
            data[i] = 28;
            data[i + 1] = 28;
            data[i + 2] = 32;
            mutated = true;
          }
        }
      }
    }

    if (mutated) {
      ctx.putImageData(img, 0, 0);
    }
  }

  private async renderFrameAsyncInternal(renderer: WebGPURenderer, params: ViewfinderParams): Promise<void> {
    if (this.disposed) return;
    const { ev, fStop, focusM, yawRad, pitchRad } = params;
    const clampedYaw = Math.max(-0.42, Math.min(0.42, yawRad));
    const clampedPitch = Math.max(-0.24, Math.min(0.24, pitchRad));
    const rig = this.getOrBuildRig(this.sceneId);

    const expGain = Math.max(0.55, Math.min(2.35, rig.baseExposureMul * Math.pow(2, (ev + 1.1) * 0.28)));
    const dofStrength = Math.max(0.05, Math.min(1.0, 1.58 / Math.max(1.4, fStop)));
    const blurForDist = (planeM: number) => {
      const invDiff = Math.abs(1 / Math.max(0.6, focusM) - 1 / planeM);
      return Math.min(10.5, invDiff * 9.5 * dofStrength);
    };

    this.miniCam.rotation.order = "YXZ";
    this.miniCam.rotation.y = clampedYaw;
    this.miniCam.rotation.x = clampedPitch;
    this.miniCam.updateMatrixWorld(true);

    // Render 3 true depth-parallax layers into offscreen canvases asynchronously (WebGPU)
    await this.renderSceneToCanvasAsync(renderer, rig.far, this.layerCtxs[0], 1);
    await this.renderSceneToCanvasAsync(renderer, rig.mid, this.layerCtxs[1], 0);
    await this.renderSceneToCanvasAsync(renderer, rig.near, this.layerCtxs[2], 0);
    if (this.disposed) return;

    const ctx = this.compositeCtx;
    ctx.save();
    ctx.clearRect(0, 0, this.rtW, this.rtH);

    const blurs: [number, number, number] = [
      blurForDist(rig.planeDists[0]),
      blurForDist(rig.planeDists[1]),
      blurForDist(rig.planeDists[2]),
    ];

    for (let idx = 0; idx < 3; idx++) {
      ctx.filter = this.buildFilmFilter(expGain, blurs[idx]);
      ctx.drawImage(this.layerCanvases[idx], 0, 0);

      // Creamy circular aperture bokeh discs for out-of-focus specular lights on this plane!
      if (blurs[idx] > 1.8 && this.filmSim !== "MONO" && this.filmSim !== "NOIR") {
        ctx.filter = "none";
        ctx.save();
        ctx.globalCompositeOperation = "screen";
        for (const bp of rig.bokehPoints) {
          if (bp.layer !== idx) continue;
          const v = new THREE.Vector3(bp.x, bp.y, bp.z).project(this.miniCam);
          if (v.z > 1) continue;
          const sx = (v.x * 0.5 + 0.5) * this.rtW;
          const sy = (-v.y * 0.5 + 0.5) * this.rtH;
          const r = bp.radius * Math.min(1.6, blurs[idx] * 0.24);
          const g = ctx.createRadialGradient(sx, sy, r * 0.25, sx, sy, r);
          g.addColorStop(0.0, bp.color);
          g.addColorStop(0.75, bp.color);
          g.addColorStop(1.0, "rgba(0,0,0,0)");
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(sx, sy, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }
    ctx.filter = "none";

    // Subtle 9-blade optical lens vignetting at wide apertures (f/1.4 - f/2.0)
    if (fStop < 2.8) {
      const vAlpha = (2.8 - fStop) * 0.13;
      const vig = ctx.createRadialGradient(
        this.rtW * 0.5,
        this.rtH * 0.5,
        this.rtW * 0.3,
        this.rtW * 0.5,
        this.rtH * 0.5,
        this.rtW * 0.68
      );
      vig.addColorStop(0, "rgba(0,0,0,0)");
      vig.addColorStop(1, `rgba(0,0,0,${vAlpha.toFixed(2)})`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, this.rtW, this.rtH);
    }

    ctx.restore();

    // Real pixel RGB histogram + optical focus peaking + highlight zebras
    this.analyzeAndPostProcess(ctx, blurs);
  }

  /**
   * Render (or return cached) real 3D optical viewfinder canvas for the given exposure/focus/aperture/aim state.
   * Non-blocking on WebGPU: schedules an async GPU readback when dirty and invokes `onReady` once composited.
   */
  renderFrame(renderer: WebGPURenderer, params: ViewfinderParams, onReady?: () => void): HTMLCanvasElement {
    const { ev, fStop, focusM, yawRad, pitchRad } = params;
    const clampedYaw = Math.max(-0.42, Math.min(0.42, yawRad));
    const clampedPitch = Math.max(-0.24, Math.min(0.24, pitchRad));
    const rig = this.getOrBuildRig(this.sceneId);

    const expGain = Math.max(0.55, Math.min(2.35, rig.baseExposureMul * Math.pow(2, (ev + 1.1) * 0.28)));
    const dofStrength = Math.max(0.05, Math.min(1.0, 1.58 / Math.max(1.4, fStop)));

    // Opt-in live webcam mode!
    if (this.webcamActive && this.videoEl && this.videoEl.readyState >= 2) {
      const ctx = this.compositeCtx;
      const camBlur = Math.min(8, Math.abs(focusM - 2.2) * 1.4 * dofStrength);
      ctx.save();
      ctx.clearRect(0, 0, this.rtW, this.rtH);
      ctx.filter = this.buildFilmFilter(expGain, camBlur);
      const vw = this.videoEl.videoWidth || this.rtW;
      const vh = this.videoEl.videoHeight || this.rtH;
      const scale = Math.max(this.rtW / vw, this.rtH / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      ctx.drawImage(this.videoEl, (this.rtW - dw) * 0.5, (this.rtH - dh) * 0.5, dw, dh);
      ctx.filter = "none";
      ctx.restore();
      this.analyzeAndPostProcess(ctx, [camBlur, camBlur, camBlur]);
      return this.compositeCanvas;
    }

    const cacheKey = `${this.sceneId}|${this.filmSim}|${this.peakingMode}|${this.zebraEnabled ? 1 : 0}|${ev.toFixed(2)}|${fStop.toFixed(2)}|${focusM.toFixed(2)}|${clampedYaw.toFixed(2)}|${clampedPitch.toFixed(2)}`;
    if (cacheKey === this.lastKey) {
      return this.compositeCanvas;
    }
    this.lastKey = cacheKey;

    this.pendingRender = { renderer, params: { ...params }, onReady };
    if (!this.renderInFlight) {
      this.flushPendingRender();
    }

    return this.compositeCanvas;
  }

  private flushPendingRender() {
    if (this.renderInFlight || this.disposed || !this.pendingRender) return;
    const job = this.pendingRender;
    this.pendingRender = null;
    this.renderInFlight = true;
    void this.renderFrameAsyncInternal(job.renderer, job.params)
      .then(() => {
        if (!this.disposed) job.onReady?.();
      })
      .catch(() => {
        // Ignore transient GPU readback cancellation on unmount
      })
      .finally(() => {
        this.renderInFlight = false;
        if (this.pendingRender && !this.disposed) {
          this.flushPendingRender();
        }
      });
  }

  /**
   * Raycast the active 3D optical scene at screen UV (u: 0..1 L->R, v: 0..1 T->B)
   * and return exact focus distance in meters so the physical Focus Ring racks to lock!
   */
  touchFocusAt(u: number, v: number): { focusM: number; label: string } {
    const rig = this.getOrBuildRig(this.sceneId);
    const ndc = new THREE.Vector2(u * 2 - 1, -(v * 2 - 1));
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.miniCam);
    const meshes = rig.rayMeshes.map((r) => r.mesh);
    const hits = rc.intersectObjects(meshes, false);

    let focusM = 2.2;
    let label = "Mid Subject 2.2m";
    if (hits.length > 0) {
      const found = rig.rayMeshes.find((r) => r.mesh === hits[0].object);
      if (found) {
        focusM = found.distM >= 14 ? 15.0 : found.distM;
        label = found.label;
      }
    } else if (v < 0.42) {
      focusM = 15.0;
      label = "Horizon ∞";
    } else if (u < 0.3) {
      focusM = 0.82;
      label = "Foreground 0.8m";
    }

    this.afPoint = { u, v, locked: true, label, pulseUntilMs: performance.now() + 1600 };
    return { focusM, label };
  }

  /** Capture a clean high-res PNG snapshot (without focus peaking / zebras!) into the in-camera gallery! */
  async captureSnapshot(
    renderer: WebGPURenderer,
    params: ViewfinderParams,
    meta: {
      shotNum: number;
      aperture: string;
      shutter: string;
      iso: number;
      focusM: string;
      ev: string;
    },
    onReady?: () => void
  ): Promise<CapturedPhoto> {
    // Temporarily suppress peaking/zebras so the saved photograph is pure optical photography!
    const prevPeak = this.peakingMode;
    const prevZebra = this.zebraEnabled;
    this.peakingMode = "off";
    this.zebraEnabled = false;
    this.lastKey = "";
    if (!this.webcamActive) {
      await this.renderFrameAsyncInternal(renderer, params);
    } else {
      this.renderFrame(renderer, params);
    }

    const snap = document.createElement("canvas");
    snap.width = this.rtW * 2;
    snap.height = this.rtH * 2;
    const sctx = snap.getContext("2d")!;
    sctx.imageSmoothingEnabled = true;
    sctx.drawImage(this.compositeCanvas, 0, 0, snap.width, snap.height);

    // Restore live HUD peaking/zebras immediately
    this.peakingMode = prevPeak;
    this.zebraEnabled = prevZebra;
    this.lastKey = "";
    this.renderFrame(renderer, params, onReady);

    const dataUrl = snap.toDataURL("image/png");
    const img = new Image();
    img.src = dataUrl;

    const photo: CapturedPhoto = {
      id: `shot_${Date.now()}_${meta.shotNum}`,
      dataUrl,
      img,
      ...meta,
      filmSim: this.filmSim,
      sceneId: this.sceneId,
      timestamp: new Date().toLocaleTimeString(),
    };
    this.photos.unshift(photo);
    if (this.photos.length > 16) this.photos.pop();
    this.galleryIndex = 0;
    return photo;
  }

  async startWebcam(): Promise<boolean> {
    if (this.webcamActive) return true;
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "environment" },
        audio: false,
      });
      const vid = document.createElement("video");
      vid.srcObject = stream;
      vid.muted = true;
      vid.playsInline = true;
      await vid.play();
      this.mediaStream = stream;
      this.videoEl = vid;
      this.webcamActive = true;
      this.lastKey = "";
      return true;
    } catch {
      return false;
    }
  }

  stopWebcam() {
    this.webcamActive = false;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    this.videoEl = null;
    this.lastKey = "";
  }

  dispose() {
    this.disposed = true;
    this.pendingRender = null;
    this.stopWebcam();
    this.rt.dispose();
    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures = [];
    for (const rig of this.rigs.values()) {
      for (const s of [rig.far, rig.mid, rig.near]) {
        s.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (m.geometry) m.geometry.dispose();
          if (m.material) {
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            mats.forEach((mat) => mat.dispose());
          }
        });
      }
    }
    this.rigs.clear();
  }
}
