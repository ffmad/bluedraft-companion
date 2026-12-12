import * as THREE from "three";

export type StudioLightingMode = "studio" | "bright" | "fixed";

/**
 * Build a 360° continuous studio light-tent PMREM environment (zero black reflection holes!).
 *
 * Unlike Three.js's default RoomEnvironment (which leaves dark floor/wall voids that turn
 * anodized black aluminum, dark rubber, and undersides pitch-black at grazing/back/bottom angles),
 * this procedural cyclorama dome wraps a continuous luminous gradient + 6 calibrated softboxes
 * + dual vertical bevel-kicker strips + luminous bottom bounce table around all 6 faces.
 */
export function createStudioLightTentEnv(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();

  // 1. Continuous 360° softbox dome gradient (zenith -> horizon -> luminous floor bounce)
  const domeCanvas = document.createElement("canvas");
  domeCanvas.width = 64;
  domeCanvas.height = 256;
  const ctx = domeCanvas.getContext("2d");
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0.0, "#eef6ff"); // zenith soft silk
    g.addColorStop(0.28, "#dbe7f5"); // upper studio canopy
    g.addColorStop(0.50, "#b8c7db"); // wrap-around horizon cyclorama
    g.addColorStop(0.68, "#8fa2ba"); // lower wall bounce
    g.addColorStop(1.0, "#7488a3"); // luminous floor/table bounce (never black!)
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 256);
  }
  const domeTex = new THREE.CanvasTexture(domeCanvas);
  domeTex.colorSpace = THREE.SRGBColorSpace;
  const domeGeo = new THREE.SphereGeometry(24, 24, 16);
  const domeMat = new THREE.MeshBasicMaterial({ map: domeTex, side: THREE.BackSide });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  // Helper to place HDR-bright studio softbox cards aimed at the origin
  const addSoftbox = (
    pos: [number, number, number],
    size: [number, number],
    colorHex: number,
    hdrGain: number
  ) => {
    const geo = new THREE.PlaneGeometry(size[0], size[1]);
    const c = new THREE.Color(colorHex).multiplyScalar(hdrGain);
    const mat = new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(0, 0, 0);
    envScene.add(mesh);
  };

  // Overhead wide diffusion canopy
  addSoftbox([0, 11, 0], [16, 16], 0xffffff, 2.0);
  // Front-right warm-neutral key softbox
  addSoftbox([9, 5.5, 9], [10, 8], 0xfff8ee, 2.8);
  // Front-left cool-neutral fill softbox
  addSoftbox([-9.5, 4.0, 8.5], [11, 8], 0xeaf4ff, 2.1);
  // Rear-right & rear-left wrap softboxes (eliminates dead dark Back / Rear-Right faces!)
  addSoftbox([8.5, 4.5, -9.5], [10, 8], 0xf0f7ff, 2.3);
  addSoftbox([-8.5, 4.0, -9.5], [10, 8], 0xe0f2fe, 2.2);
  // Dual vertical bevel-kicker strips (sweeps clean crisp specular highlights over black CNC & chamfered edges!)
  addSoftbox([12, 0.8, 1.0], [3.2, 13], 0xffffff, 3.1);
  addSoftbox([-12, 0.8, -1.0], [3.2, 13], 0xe8f4ff, 2.7);
  // Bottom studio bounce table (keeps undersides, USB-C ports, battery doors & casebacks crisp!)
  addSoftbox([0, -10.5, 0], [18, 18], 0xdbeafe, 1.45);

  const envRT = pmrem.fromScene(envScene, 0.035);

  // Clean up temporary geometry/textures immediately
  envScene.traverse((obj) => {
    const m = obj as THREE.Mesh;
    m.geometry?.dispose();
    if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose());
    else m.material?.dispose();
  });
  domeTex.dispose();
  pmrem.dispose();

  return envRT.texture;
}

export interface StudioLightRig {
  hemi: THREE.HemisphereLight;
  key: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  rim: THREE.DirectionalLight;
  under: THREE.DirectionalLight;
  updateForCamera: (
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    mode: StudioLightingMode,
    explodeRatio: number,
    isLightPaper: boolean
  ) => { exposure: number; envIntensity: number };
}

/**
 * Create a balanced 5-light studio rig that supports:
 * - `studio` (default): gentle camera-following key + opposite fill + silhouette rim + underside bounce,
 *   so EVERY face (Front, Side, Back, Top, Bottom) stays cleanly sculpted and legible as you orbit!
 * - `bright`: high-key CAD inspection rig for scrutinizing dark anodized aluminum, black rubber, and interiors.
 * - `fixed`: world-locked classic 3-point gallery lighting for stationary directional shading.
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

  const updateForCamera = (
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    mode: StudioLightingMode,
    explodeRatio: number,
    isLightPaper: boolean
  ) => {
    const ex = Math.max(0, Math.min(1, explodeRatio));

    if (mode === "fixed") {
      // Stationary world-locked 360-balanced gallery rig
      key.position.set(target.x + 2.6, target.y + 3.8, target.z + 3.0);
      fill.position.set(target.x - 2.8, target.y + 1.4, target.z + 2.4);
      rim.position.set(target.x - 2.4, target.y + 2.4, target.z - 3.0);
      under.position.set(target.x + 1.6, target.y - 2.8, target.z - 1.6);
    } else {
      // Camera-basis inspection softbox rig: follows orbit smoothly so no face ever falls into a dead black void!
      camForward.copy(camera.position).sub(target);
      if (camForward.lengthSq() < 1e-8) camForward.set(0, 0, 1);
      camForward.normalize();

      // Use camera's actual world right & up axes (works cleanly even at exact Top / Bottom zenith poles!)
      camera.updateMatrixWorld();
      camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

      const d = 4.0;
      // Key softbox: upper-right of viewer (~35° off axis for crisp 3D bevel modeling without flat flash!)
      tmpPos
        .copy(target)
        .addScaledVector(camForward, d * 1.15)
        .addScaledVector(camRight, d * 0.92)
        .addScaledVector(camUp, d * 0.98);
      key.position.copy(tmpPos);

      // Soft wrap fill: opposite left-lower of viewer (lifts dark crevices & side ports cleanly)
      tmpPos
        .copy(target)
        .addScaledVector(camForward, d * 0.95)
        .addScaledVector(camRight, -d * 1.15)
        .addScaledVector(camUp, -d * 0.28);
      fill.position.copy(tmpPos);

      // Silhouette rim kicker: behind & upper-left of model to separate dark shells from dark midnight backdrop!
      tmpPos
        .copy(target)
        .addScaledVector(camForward, -d * 1.05)
        .addScaledVector(camRight, -d * 0.78)
        .addScaledVector(camUp, d * 0.92);
      rim.position.copy(tmpPos);

      // Gentle lower bounce: opposite bottom-right so undersides & knurled adapters catch clean speculars!
      tmpPos
        .copy(target)
        .addScaledVector(camForward, d * 0.72)
        .addScaledVector(camRight, d * 0.45)
        .addScaledVector(camUp, -d * 1.15);
      under.position.copy(tmpPos);
    }

    // Keep target synced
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
      rim.intensity = 1.22 + ex * 0.30;
      under.intensity = 0.62 + ex * 0.25;
      return {
        exposure: isLightPaper ? 1.08 : 1.14,
        envIntensity: 1.12 + ex * 0.15,
      };
    }

    // Default `studio` mode: 2.5:1 sculptural key-to-fill contrast + zero dead dark angles!
    hemi.intensity = 0.56 + ex * 0.42;
    key.intensity = 1.82;
    fill.intensity = 0.72 + ex * 0.42;
    rim.intensity = 1.28 + ex * 0.28;
    under.intensity = 0.50 + ex * 0.25;
    return {
      exposure: isLightPaper ? 1.06 : 1.12,
      envIntensity: 1.18 + ex * 0.18,
    };
  };

  return { hemi, key, fill, rim, under, updateForCamera };
}
