import * as THREE from "three/webgpu";
import { createWebGPU, initWebGPU } from "../utils/gpu";
import { directAssembly, applyDirection, fitDetail, type Presentation } from "./direction";
import { furnish } from "./surround";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { embeddedImages } from "../utils/embeddedImages";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { DURATION, automaticScore, readCamera, smooth, shotCuts, exposure, type Score } from "./score";
import { matchesDeck, twinDeck } from "./twinDeck";
import { surfaceResolver } from "../../packages/viewer/finish.ts";
import { FinishLibrary } from "../shaders/finish.ts";
import { setFinish, stagePart, surfaceClock } from "./surface";
import { contactPass, setStudio } from "./studio";
import { motion, type OrbitPose } from "./motion";
import { carving } from "./stock";
import { survey, frameProduct, rotation, type DirectorView } from "./framing";
import { lens } from "./lens";
import {
  editList,
  performanceCamera,
  takePose,
  startAt,
  deckPeak,
  fader,
  length as setLength,
  type Take,
  type Interest,
} from "./take";

export interface FrameInfo {
  custom?: boolean;
  receipt?: import("./live").RunReceipt;
  title?: string;
  parts: number;
  joints: number;
  width: number;
  depth: number;
  height: number;
  triangles: number;
}
export type CreationScene = Awaited<ReturnType<typeof prepare>>;

function free(model: GLTF) {
  const textures = new Set<THREE.Texture>();
  model.scene.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    if ((m as THREE.SkinnedMesh).isSkinnedMesh) (m as THREE.SkinnedMesh).skeleton.dispose();
    m.geometry.dispose();
    for (const material of Array.isArray(m.material) ? m.material : [m.material]) {
      for (const s of Object.values(material)) if (s instanceof THREE.Texture) textures.add(s);
      material.dispose();
    }
  });
  for (const tex of textures) {
    tex.dispose();
    if (typeof ImageBitmap !== "undefined" && tex.image instanceof ImageBitmap) tex.image.close();
  }
}

export async function openFilm(
  canvas: HTMLCanvasElement,
  url: string | ArrayBuffer,
  signal: AbortSignal,
  compact = false,
  onLoaded?:(data:ArrayBuffer)=>void,
  hints?:Record<string,string>,
) {
  let data: ArrayBuffer;
  if (typeof url === "string") {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error("Could not open this build (" + response.status + ").");
    data = await response.arrayBuffer();
  } else data = url;
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((path) => {
    if (!/^(blob:|data:)/i.test(path)) throw Error("The creation film requires a self-contained GLB.");
    return path;
  });
  signal.throwIfAborted();
  const model = await new GLTFLoader(manager).register(embeddedImages).setMeshoptDecoder(MeshoptDecoder).parseAsync(data, "");
  try {
    signal.throwIfAborted();
    const ready=await prepare(canvas, model, compact, signal, hints);
    if (!signal.aborted) onLoaded?.(data);
    return ready;
  } catch (e) {
    free(model);
    throw e;
  }
}

async function prepare(canvas: HTMLCanvasElement, model: GLTF, compact: boolean, signal: AbortSignal, hints?: Record<string,string>) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(22, 1, 0.05, 180);
  const normalized = new THREE.Group();
  const bounds = new THREE.Box3().setFromObject(model.scene, true);
  const mid = bounds.getCenter(new THREE.Vector3());
  const box = bounds.getSize(new THREE.Vector3());
  const max = Math.max(box.x, box.z, box.y);
  if (!Number.isFinite(max) || max < 1e-8) throw Error("This build has no visible surfaces.");
  const scale = 10 / max,
    size = box.clone().multiplyScalar(scale);
  normalized.scale.setScalar(scale);
  normalized.position.set(-mid.x, -bounds.min.y, -mid.z).multiplyScalar(scale);
  normalized.add(model.scene);
  scene.add(normalized);
  scene.updateMatrixWorld(true);
  const nodes: { mesh: THREE.Mesh; pos: THREE.Vector3 }[] = [];
  let triangles = 0;
  model.scene.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    nodes.push({ mesh, pos: new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()) });
    triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
  });
  if (!nodes.length) throw Error("This build has no visible meshes.");
  const deck = matchesDeck(new Set(nodes.map(({ mesh }) => mesh.name)));
  if (deck) nodes.sort((a, b) => a.pos.y - b.pos.y || a.pos.x - b.pos.x);
  const plan = directAssembly(model.scene, nodes, model.scene.userData.creationFilm || {});
  const score = deck ? twinDeck : applyDirection(plan, automaticScore(size.y, size.z, nodes.length));
  let presentation: Presentation = deck ? "technical" : plan.presentation;
  const rig = motion(model, score);
  const envelope = survey(normalized, rig);
  const study = score === twinDeck ? null : envelope;
  const renderer = createWebGPU({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: "high-performance",
  });
  await initWebGPU(renderer);
  if (signal.aborted) {
    renderer.dispose();
    signal.throwIfAborted();
  }
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const foot = study ? contactPass(scene, renderer) : undefined;
  const clock = surfaceClock(score.center);
  const subjectClock = plan.cafe ? surfaceClock() : clock;
  const shaders = new FinishLibrary({ emitter: !!plan.emitter, aperture:plan.cafe });
  const resolveHint=surfaceResolver(hints);
  const parts = nodes.map(({ mesh }, i) =>
    stagePart(
      mesh,
      plan.feature.has(mesh) ? subjectClock : clock,
      deck ? score.cue(mesh.name, i / Math.max(1, nodes.length - 1)) : plan.cues.get(mesh)!,
      scale,
      triangles < 550000,
      shaders,
      resolveHint,
    ),
  );
  const maxLift = parts.reduce((high, p) => Math.max(high, p.cue.lift), 0);
  if (study) {
    const lo = study.moving.min,
      hi = study.moving.max;
    const y = (hi.y + lo.y) * 0.5;
    const range =
      Math.max(Math.abs(lo.x), Math.abs(hi.x)) +
      0.5 * Math.max(Math.abs(lo.z), Math.abs(hi.z)) +
      0.4 * (hi.y - y + maxLift);
    clock.bdSpan.value.set(y, Math.min(1, 7.15 / range));
  }
  scene.updateMatrixWorld(true);
  const info: FrameInfo = {
    title: score.title,
    parts: nodes.length,
    triangles: Math.floor(triangles),
    joints: rig.joints,
    width: box.x * 1000,
    height: box.y * 1000,
    depth: box.z * 1000,
  };
  const stage = setStudio(
    scene,
    renderer,
    clock,
    size,
    score.center ?? [0, 0, 0],
    score.center?.length ? scale * 0.01 : 0.25,
    compact,
    foot,
    plan.cafe ? shaders.level("daylight") : undefined,
  );
  const surround = plan.cafe || plan.emitter ? furnish(scene, plan, scale, shaders, renderer) : undefined;
  const shell = nodes.find((p) => p.mesh.name === score.stock);
  const stock = shell
    ? carving(
        scene,
        shell.mesh,
        nodes
          .filter((p) => p.mesh.name.startsWith("jog_platter_"))
          .map((p) => p.pos)
          .sort((a, b) => a.x - b.x),
        clock,
        compact,
      )
    : undefined;
  const post = lens(renderer, compact);
  const point = new THREE.Vector3();
  const rad = Math.PI / 180;
  const degrees = new THREE.Spherical();
  let w = 0,
    h = 0;
  function resize(width: number, height: number) {
    if (w === width && h === height) return;
    w = width;
    h = height;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    post.resize(w, h);
  }
  const cuts = shotCuts(score.shots);
  function direct(view: DirectorView, seconds: number, fps?: number, space?: OrbitPose["space"]) {
    const samples = fps ? exposure(seconds, [], fps) : [seconds];
    samples.forEach((t, i) => {
      render(
        t,
        samples.length === 1 ? -1 : i,
        {
          pan: view.pan + (view.turn ? rotation(t) : 0),
          elevation: view.elevation,
          zoom: view.zoom,
          step: "assembly",
          controls: {},
          seconds: t,
          space,
        },
        undefined,
        view.turn,
      );
    });
  }
  function renderForExport(seconds: number, fps: number) {
    const times = exposure(seconds, cuts, fps);
    times.forEach((t, i) => render(t, times.length === 1 ? -1 : i));
  }
  const controls = [...rig.channels];
  let take: Take | undefined;
  let edit: Interest[] = [];
  function setTake(v?: Take) {
    take = v;
    info.custom = !!v;
    edit = v ? editList(v) : [];
  }
  const hasDeck = score === twinDeck && rig.sliders.length === 5 && rig.channels.length === 7;
  const decks = hasDeck
    ? ["left", "right"].map((name) => nodes.find((p) => p.mesh.name === "jog_platter_" + name)!.pos)
    : [];
  function inspect(pose: OrbitPose) {
    const time = pose.step === "assembly" ? 9.13 : pose.step === "form" ? 15.07 : 29.54;
    render(time, -1, pose);
  }
  type Region = { x: number; y: number; width: number; height: number };
  function cover(pose: OrbitPose, chapter: number, region: Region) {
    // The cover and stage finder use the same scene and rig as the film.
    // Only the exploded cover shows the finished materials ahead of time.
    const stamp = [2.58, 4.98, 9.23, 17.92, 28.49][chapter];
    render(stamp, -1, pose, { ...region, chapter });
  }
  function render(seconds: number, sample = -1, pose?: OrbitPose, region?: Region & { chapter: number }, turn = false) {
    // WebGPU caches light colours and shadow nodes for one browser frame.
    // A seek or several offline shutter samples can share that frame. Advance
    // the node clock once per logical exposure, before its contact/lens passes.
    renderer.inspector.nodeFrame.update();
    const t = seconds >= DURATION ? (plan.cafe ? DURATION - 0.0001 : 0) : Math.max(0, seconds);
    const guiding = !!pose && pose.step === "assembly" && !region;
    const liveTake = (!pose || guiding) && take && t >= startAt ? take : undefined;
    const shot = liveTake ? performanceCamera(t, edit, score.shots) : readCamera(score.shots, t);
    const vertical = smooth(1.36, 0.74, camera.aspect);
    let frame = Math.max(shot.width / camera.aspect, shot.height);
    const diagonal = study ? 0 : vertical * smooth(9, 13, shot.width) * smooth(3.25, 5, t) * smooth(31.4, 30.5, t);
    shot.roll += diagonal * (t < 12 ? -14 : 16);
    shot.fov += vertical * 12;
    if (pose) {
      shot.pan = pose.pan;
      shot.elevation = pose.elevation;
      shot.fov = 22;
      shot.roll = 0;
      const spread = region?.chapter === 2 || pose.step === "assembly" ? 5.35 : 0;
      const sn = Math.abs(Math.sin(shot.pan * rad)),
        cs = Math.abs(Math.cos(shot.pan * rad));
      const height =
        (size.x * sn + size.z * cs) * Math.sin(shot.elevation * rad) +
        (size.y + spread) * Math.cos(shot.elevation * rad);
      const width = size.x * cs + size.z * sn;
      shot.x = 0;
      shot.y = (size.y + spread) * 0.5;
      shot.z = 0;
      const safe = 1.39 + 0.29 * smooth(660, 320, h);
      frame = Math.max((width * 1.2) / camera.aspect, height * safe, size.length() * 0.5);
      if (region) {
        shot.roll = region.chapter === 2 ? -5 : 0;
        frame = Math.max(
          (width * 1.12) / (camera.aspect * region.width),
          (height * 1.1) / region.height,
          size.length() * 0.66,
        );
      } else if (hasDeck && pose.step === "final") {
        // Focus within the existing scene. The knobs, channels and dials
        // remain accurate hit targets with any intermediate field of view.
        const crop = pose.crop || 0;
        const x = pose.focus || 0;
        shot.x =
          Math.abs(x) * decks[x < 0 ? 0 : 1].x * THREE.MathUtils.lerp(0.94, 0.6, smooth(0.82, 1.55, camera.aspect));
        shot.y = THREE.MathUtils.lerp(shot.y, decks[0].y, crop);
        shot.z = crop * size.z * 0.018;
        const frameClose = Math.max(
          (size.x * (0.43 + Math.abs(x) * 0.062)) / camera.aspect,
          (size.z + 0.48) / (pose.space?.usable || 0.72),
        );
        frame = THREE.MathUtils.lerp(frame, frameClose, crop);
      }
      frame /= pose.zoom;
    }
    let dist = frame / (2 * Math.tan(shot.fov * rad * 0.5));
    camera.fov = shot.fov;
    if (study || guiding) {
      degrees.set(1, (90 - shot.elevation) * rad, shot.pan * rad);
      camera.position.setFromSpherical(degrees);
      camera.lookAt(0, 0, 0);
      camera.rotateZ(shot.roll * rad);
      const headroom = pose?.space ? Math.min(0.81, pose.space.usable * 0.965) : 0.76;
      const manual = pose
        ? {
            width: region ? region.width * 0.91 : 0.87,
            height: region ? region.height * 0.9 : headroom,
            zoom: pose.zoom,
            turn,
          }
        : undefined;
      if (plan.cafe && !pose) dist = plan.place(camera, t);
      else {
        dist = frameProduct(camera, shot, t, envelope, maxLift, manual);
        if (!pose && !deck) dist = plan.insert(camera, t, dist);
      }
    }
    // A tall crop sees the near end of the studio floor well in front
    // of the asset. Keep it in the frustum even when orbiting off axis.
    camera.near = Math.max(0.1, Math.min(dist - 13, dist * 0.26));
    camera.far = dist + 125;
    const offset = (pose?.space?.offset ?? 0) * (pose && hasDeck && pose.step === "final" ? pose.crop || 0 : 1);
    if (region) camera.setViewOffset(w, h, region.x * w, region.y * h, w, h);
    else if (offset) camera.setViewOffset(w, h, 0, h * offset, w, h);
    else if (camera.view?.enabled) camera.clearViewOffset();
    else camera.updateProjectionMatrix();
    if (!study && !guiding) {
      point.set(shot.x, shot.y, shot.z);
      degrees.set(dist, (90 - shot.elevation) * rad, shot.pan * rad);
      camera.position.setFromSpherical(degrees).add(point);
      camera.lookAt(point);
      camera.rotateZ(shot.roll * rad);
    }
    const visiting = plan.storefront && pose?.step === "room" && !region;
    const materialTime = region?.chapter === 2 ? 29.54 : t;
    const directed = plan.cafe && (!pose || visiting);
    const paper = presentation === "paper" ? 1 : 0;
    setFinish(clock, directed ? Math.min(materialTime, 30) : materialTime, !!study);
    clock.bdPaper.value = paper;
    clock.bdContext.value = directed ? smooth(19.45, 24, t) : 0;
    if (plan.cafe) {
      setFinish(subjectClock, directed ? Math.min(materialTime, 30) : materialTime, true);
      subjectClock.bdPaper.value = paper;
      subjectClock.bdContext.value = clock.bdContext.value;
      subjectClock.bdSpan.value.copy(clock.bdSpan.value);
      if (directed) {
        // Two true spatial sweeps. Follow the small object's own bounds before
        // crossing the rest of the room, independent of its distance to origin.
        const center = plan.subject.getCenter(new THREE.Vector3());
        const span = plan.subject.getSize(new THREE.Vector3()).length() * clock.bdSpan.value.y * 0.72;
        const middle = (center.x + 0.34 * center.z + 0.25 * (center.y - clock.bdSpan.value.x)) * clock.bdSpan.value.y;
        clock.bdDraw.value = 1 - smooth(9.43, 10.34, t);
        clock.bdIris.value.z = 0;
        clock.bdBrushed.value = -8 + 16 * smooth(18.05, 20.78, t);
        clock.bdInk.value = -8 + 16 * smooth(18.15, 20.91, t);
        subjectClock.bdDraw.value = 1 - smooth(2.34, 3.5, t);
        subjectClock.bdTrace.value = -8 + 16 * smooth(2.16, 3.42, t);
        subjectClock.bdBrushed.value = middle + span * (2 * smooth(6.43, 7.88, t) - 1);
        subjectClock.bdInk.value = middle + span * (2 * smooth(6.5, 7.96, t) - 1);
        subjectClock.bdIris.value.set(center.x, center.z, (span + 0.8) * smooth(1.14, 0.54, t));
      }
    }
    if (guiding && !study) clock.bdIris.value.z *= 2;
    const performance = liveTake ? takePose(liveTake, t) : (pose?.step === "final" || visiting) ? pose?.controls : undefined;
    const tail = liveTake ? smooth(startAt + setLength + 0.36, startAt + setLength, t) : 1;
    if (pose && pose.step === "final") clock.bdKick.value = pose.pulse || 0;
    if (liveTake) clock.bdKick.value = THREE.MathUtils.lerp(clock.bdKick.value, deckPeak(liveTake, t), tail);
    if (region?.chapter === 2) clock.bdPower.value = 0.64;
    const channel = hasDeck && performance ? (2 * (performance[fader] ?? 0.5) - 1) * tail : 0;
    stage.move(materialTime, region?.chapter === 2, !!study, channel);
    if (directed) clock.bdDraw.value = 0;
    stock?.update(t);
    for (const part of parts) part.update(t);
    rig.sample(t, performance, liveTake ? smooth(31.22, 30.78, t) : 1);
    if (visiting && pose) {
      // Calculate the composition after joint evaluation. Manual zoom is
      // applied to the fitted composition, and can still inspect details.
      const close = pose.crop || 0;
      camera.clearViewOffset();
      camera.rotation.set(-pose.elevation * rad, pose.pan * rad, 0, "YXZ");
      camera.fov = camera.aspect < 1 ? 78 : 54;
      camera.position.set(-0.61, 1.19, 2.03).multiplyScalar(scale);
      dist = 2.8 * scale;
      if (close > 0) {
        const { center, distance } = fitDetail(camera, plan.subject, plan.feature, pose.space?.usable ?? 0.7);
        const eye = center.addScaledVector(camera.getWorldDirection(new THREE.Vector3()), -distance);
        camera.position.lerp(eye, close);
        dist = THREE.MathUtils.lerp(dist, distance, close);
      }
      camera.near = 0.02 * scale;
      camera.far = 28 * scale;
      camera.fov = (2 * Math.atan(Math.tan(camera.fov * rad * 0.5) / pose.zoom)) / rad;
      if (close && pose.space) camera.setViewOffset(w, h, 0, h * close * pose.space.offset, w, h);
      else camera.updateProjectionMatrix();
    }
    surround?.sample(t, clock.bdContext.value, camera, visiting ? pose?.seconds : 0);
    const macro = pose ? 0 : smooth(9.4, 4.5, shot.width);
    post.render(
      scene,
      camera,
      dist,
      visiting ? .03 : directed
        ? (1 - subjectClock.bdDraw.value) *
            smooth(1, 2.5, t) *
            (0.72 - smooth(9, 15, t) * 0.72 + smooth(22, 27, t) * 1.37)
        : (1 - clock.bdDraw.value) * macro * 1.68,
      directed
        ? 0.87 -
            0.14 * smooth(2.2, 4.6, t) +
            0.14 * smooth(9.6, 13.2, t) -
            0.19 * smooth(18.6, 24.15, t) -
            (plan.storefront ? 0.046 : 0.1) * smooth(27, 31, t) +
            (plan.storefront ? 0.084 * smooth(19, 24, t) : 0)
        : 1.05 + 0.21 * clock.bdPower.value,
      sample,
      surround ? clock.bdContext.value * shaders.level("daylight").value : 0,
      scale,
    );
  }
  function dispose(retire = false) {
    surround?.dispose();
    rig.dispose();
    parts.forEach((p) => p.dispose());
    post.dispose();
    stock?.dispose();
    stage.dispose();
    free(model);
    renderer.dispose();
    if (retire) delete canvas.dataset.backend;
  }
  // Queue shader, shadow and texture uploads while the film is covered.
  // This is real geometry drawn in a tiny framebuffer. The first audible
  // downbeat no longer pays the cost of first seeing a finished material.
  async function prime(signal: AbortSignal, studyVisible = false) {
    resize(160, 100);
    // Upload the final model's real maps in small batches. A simultaneous
    // upload on first draw can freeze the live build study for hundreds of ms.
    async function breathe() {
      if (studyVisible && !document.hidden) {
        // Paint between upload groups. A background tab may stop rAF.
        await new Promise<void>((resolve) => {
          const finish = () => {
            cancelAnimationFrame(frame);
            clearTimeout(timeout);
            resolve();
          };
          const frame = requestAnimationFrame(() => setTimeout(finish, 0));
          const timeout = setTimeout(finish, 48);
        });
      } else await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
    }
    await breathe();
    const images = new Set<THREE.Texture>();
    for (const { mesh } of nodes) {
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        for (const v of Object.values(m)) {
          if (v instanceof THREE.Texture && !v.isRenderTargetTexture) images.add(v);
        }
      }
    }
    let last = performance.now();
    for (const map of images) {
      renderer.initTexture(map);
      if (performance.now() - last > 10) {
        await breathe();
        last = performance.now();
      }
    }
    await breathe();
    if (stock) {
      render(4.7);
      await breathe();
    }
    // The first reveal compiles room-specific light and shadow variants.
    // Include them in the covered warm-up for a direct seek into the set.
    if (surround) {
      render(29.65);
      await breathe();
    }
    render(15.96);
    await breathe();
    render(8.75);
    await breathe();
  }
  return {
    render,
    direct,
    renderForExport,
    cuts,
    resize,
    dispose,
    info,
    camera,
    parts,
    prime,
    inspect,
    cover,
    setTake,
    shaders,
    backend: "WebGPU" as const,
    hasRoom: plan.storefront,
    hasVapor: !!plan.emitter,
    context: plan.cafe ? "cafe" : "studio",
    get presentation() {
      return presentation;
    },
    setPresentation(value: Presentation) {
      presentation = value;
    },
    get take() {
      return take;
    },
    controls,
    sliders: rig.sliders,
    hasDeck,
  };
}
