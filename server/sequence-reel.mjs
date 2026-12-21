// Photoreal Metal 3 sequence reel generator for BlueDraft Companion, powered by `jolteon sequence`.
// Keeps the Metal device, specialized pipelines, HDR alias tables, and dynamic TLAS resident across
// full turntables and articulated glTF rig reveals (`seq_*` / `joint_*`) in 2-4 seconds.
import { Matrix4, Quaternion, Vector3, Box3 } from "three";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const DEFAULT_JOLTEON = process.env.JOLTEON_BIN || "jolteon";

/**
 * Parse a glTF 2.0 `.glb` header in pure Node to extract exact Y-up bounds and animation clip metadata.
 */
export async function inspectGlbMetadata(glbPath) {
  const buf = await fs.readFile(glbPath);
  if (buf.length < 20 || buf.toString("ascii", 0, 4) !== "glTF") {
    throw Error("Not a valid glTF 2.0 GLB: " + glbPath);
  }
  const jsonLen = buf.readUInt32LE(12);
  const g = JSON.parse(buf.toString("utf8", 20, 20 + jsonLen));

  for(const m of g.materials??[]){
    const p=m.pbrMetallicRoughness??{};
    const valid=(x,n)=>Array.isArray(x)&&x.length===n&&x.every(y=>Number.isFinite(y)&&y>=0&&y<=1);
    if((m.emissiveFactor!==undefined&&!valid(m.emissiveFactor,3))||
       (p.baseColorFactor!==undefined&&!valid(p.baseColorFactor,4))||
       !valid([p.metallicFactor??1,p.roughnessFactor??1],2))
      throw Error("GLB material outside glTF range. Use KHR_materials_emissive_strength for brighter lights.");
  }
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  // Bind only the active scene, including nested transforms and mesh instances.
  const roots = g.scenes?.[g.scene ?? 0]?.nodes;
  const instances = [];
  const seen = new Set();
  const visit = (index, parent) => {
    const node = g.nodes?.[index];
    if (!node || seen.has(index)) throw Error("Invalid glTF node hierarchy");
    seen.add(index);
    const local = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(
      new Vector3().fromArray(node.translation ?? [0,0,0]),
      new Quaternion().fromArray(node.rotation ?? [0,0,0,1]),
      new Vector3().fromArray(node.scale ?? [1,1,1]));
    const world = parent.clone().multiply(local);
    if (node.mesh != null) instances.push([g.meshes[node.mesh],world]);
    for (const child of node.children ?? []) visit(child,world);
  };
  if (roots) for (const index of roots) visit(index,new Matrix4());
  else for (const mesh of g.meshes ?? []) instances.push([mesh,new Matrix4()]);
  for (const [mesh,world] of instances) {
    for (const prim of mesh.primitives || []) {
      const posIdx = prim.attributes?.POSITION;
      if (posIdx === undefined) continue;
      const acc = g.accessors?.[posIdx];
      if (Array.isArray(acc?.min) && Array.isArray(acc?.max)) {
        const box = new Box3(new Vector3(...acc.min), new Vector3(...acc.max)).applyMatrix4(world);
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], box.min.getComponent(k));
          hi[k] = Math.max(hi[k], box.max.getComponent(k));
        }
      }
    }
  }
  if (!Number.isFinite(lo[0])) {
    lo.splice(0, 3, -0.05, 0, -0.05);
    hi.splice(0, 3, 0.05, 0.1, 0.05);
  }
  const center = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5, (lo[2] + hi[2]) * 0.5];
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const radius = Math.max(Math.hypot(size[0], size[1], size[2]) * 0.5, 0.01);

  const clips = (g.animations || []).map((anim, i) => {
    let duration = 0;
    for (const sampler of anim.samplers || []) {
      const acc = g.accessors?.[sampler.input];
      if (Array.isArray(acc?.max) && Number.isFinite(acc.max[0])) {
        duration = Math.max(duration, Number(acc.max[0]));
      }
    }
    return { name: anim.name || `anim_${i}`, duration_s: duration || 2.0 };
  });

  return { lo, hi, center, size, radius, clips };
}

/**
 * Find the best production GLB in a BlueDraft project folder (`*_animated.glb` > `*_baked.glb` > `*.glb`).
 */
export async function resolveProjectGlb(projectDir, explicitModel = null) {
  if (explicitModel) {
    const p = path.isAbsolute(explicitModel) ? explicitModel : path.resolve(projectDir, explicitModel);
    await fs.access(p);
    return p;
  }
  const entries = await fs.readdir(projectDir);
  const glbs = entries.filter(f => f.toLowerCase().endsWith(".glb")).sort();
  const pick =
    glbs.find(f => /_animated\.glb$/i.test(f)) ||
    glbs.find(f => /_baked\.glb$/i.test(f)) ||
    glbs.find(f => !/_raw\.glb$/i.test(f) && !/_root\.glb$/i.test(f)) ||
    glbs[0];
  if (!pick) throw Error("No .glb asset found in " + projectDir);
  return path.join(projectDir, pick);
}

function orbitPoint(center, dist, azDeg, elDeg) {
  // glTF Y-up convention: az=0 sits on +Z looking at center, +az orbits CCW around +Y
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  const ce = Math.cos(el);
  return [
    Number((center[0] + dist * Math.sin(az) * ce).toFixed(6)),
    Number((center[1] + dist * Math.sin(el)).toFixed(6)),
    Number((center[2] + dist * Math.cos(az) * ce).toFixed(6)),
  ];
}

/**
 * Plan a deterministic `jolteon sequence` camera & rig job purely from a `.glb` header (~2ms, zero GPU).
 * Shared by `renderSequenceReel` and editorial preflight/audio-marker extraction so evaluated rig timing
 * is exact across cold renders, cache hits, and remixes.
 */
export async function planSequenceReelJob(glbPath, options = {}) {
  const {
    mode = "auto",
    env = "auto",
    res = "960x540",
    fps = 24,
    frames = null,
    clip = null,
  } = options;

  const meta = await inspectGlbMetadata(glbPath);
  const [wStr, hStr] = String(res).toLowerCase().split("x");
  const width = Math.max(64, Number(wStr) || 960);
  const height = Math.max(64, Number(hStr) || 540);
  const aspect = width / height;

  const span = Math.max(meta.size[0], meta.size[2]);
  const fovDeg = span >= 2.5 ? 45.0 : 38.0;
  const halfV = ((fovDeg * 0.5) * Math.PI) / 180;
  const halfH = Math.atan(Math.tan(halfV) * aspect);
  const minHalf = Math.min(halfV, halfH);

  // Validate explicit clip requests loudly; never silently substitute another clip or emit a clip for static turntables.
  if (clip !== null && clip !== undefined) {
    if (typeof clip !== "string" || !clip.trim()) {
      throw Error("Reel `clip` must be a non-empty string or null");
    }
    if (!meta.clips.some(c => c.name === clip)) {
      const avail = meta.clips.map(c => c.name).join(", ") || "none";
      throw Error(`Unknown animation clip ${JSON.stringify(clip)} in ${path.basename(glbPath)} (available: ${avail})`);
    }
  }
  const defaultClipObj =
    (clip ? meta.clips.find(c => c.name === clip) : null) ||
    meta.clips.find(c => c.name.startsWith("seq_")) ||
    meta.clips[0] ||
    null;
  const effectiveMode =
    mode === "auto" ? (defaultClipObj ? "reel" : "turntable") : mode;
  if (effectiveMode === "turntable" && clip) {
    throw Error(`Static turntable mode cannot bind animation clip ${JSON.stringify(clip)}`);
  }
  const chosenClipObj = effectiveMode === "turntable" ? null : defaultClipObj;
  const hasRig = (effectiveMode === "rig" || effectiveMode === "reel") && Boolean(chosenClipObj);
  const fill = hasRig ? 0.88 : 1.02;
  const dist = Math.max(meta.radius / (Math.sin(minHalf) * fill), 0.05);
  const target = meta.center.map(v => Number(v.toFixed(6)));
  const rigTarget = [
    target[0],
    Number((meta.center[1] + meta.size[1] * 0.14).toFixed(6)),
    target[2],
  ];

  const cameraKeys = [];
  if (effectiveMode === "turntable" || !chosenClipObj) {
    const n = Math.max(8, Number(frames) || 48);
    for (let f = 0; f < n; f++) {
      const az = 32 + (360 * f) / n;
      cameraKeys.push({
        frame: f,
        pos: orbitPoint(target, dist, az, 20),
        target,
        fov_deg: fovDeg,
        roll_deg: 0,
      });
    }
  } else if (effectiveMode === "rig") {
    const n = Math.max(12, Number(frames) || 48);
    const dur = chosenClipObj.duration_s || 2.0;
    for (let f = 0; f < n; f++) {
      const u = f / Math.max(n - 1, 1);
      cameraKeys.push({
        frame: f,
        pos: orbitPoint(target, dist, 22 + 36 * u, 22),
        target,
        fov_deg: fovDeg,
        roll_deg: 0,
        rig_clip: chosenClipObj.name,
        rig_time: Number((u * dur).toFixed(5)),
      });
    }
  } else {
    // Combined hero reel: 12f establishing hold + 24f 360° orbit + 36f articulated rig reveal
    const total = Number(frames) || 72;
    const nHold = Math.min(12, Math.max(4, Math.round(total * 0.16)));
    const nOrbit = Math.max(12, Math.round(total * 0.34));
    const nRig = Math.max(12, total - nHold - nOrbit);
    const dur = chosenClipObj.duration_s || 2.0;
    let cursor = 0;
    for (let i = 0; i < nHold; i++) {
      cameraKeys.push({
        frame: cursor++,
        pos: orbitPoint(target, dist, 32, 20),
        target,
        fov_deg: fovDeg,
        roll_deg: 0,
        rig_clip: chosenClipObj.name,
        rig_time: 0.0,
      });
    }
    for (let i = 0; i < nOrbit; i++) {
      const u = (i + 1) / nOrbit;
      cameraKeys.push({
        frame: cursor++,
        pos: orbitPoint(target, dist, 32 + 360 * u, 20),
        target,
        fov_deg: fovDeg,
        roll_deg: 0,
        rig_clip: chosenClipObj.name,
        rig_time: 0.0,
      });
    }
    for (let i = 0; i < nRig; i++) {
      const u = i / Math.max(nRig - 1, 1);
      const ease = u * u * (3 - 2 * u);
      const tCur = [
        target[0],
        Number((target[1] + (rigTarget[1] - target[1]) * ease).toFixed(6)),
        target[2],
      ];
      cameraKeys.push({
        frame: cursor++,
        pos: orbitPoint(tCur, dist, 32 + 28 * u, 22),
        target: tCur,
        fov_deg: fovDeg,
        roll_deg: 0,
        rig_clip: chosenClipObj.name,
        rig_time: Number((u * dur).toFixed(5)),
      });
    }
  }

  const job = {
    model: glbPath,
    coord_space: "gltf_y_up",
    width,
    height,
    fps,
    frames: cameraKeys.length,
    engine: "pt",
    tone: "agx",
    env,
    ev: 0.0,
    bloom: 0.0,
    auto_lights: span < 2.5,
    camera_keys: cameraKeys,
  };
  return { meta, span, effectiveMode, chosenClipObj, job };
}

/**
 * Render a photoreal Metal 3 sequence MP4 (turntable, articulated rig reveal, or combined hero reel)
 * from a BlueDraft project directory using `jolteon sequence`.
 */
export async function renderSequenceReel(projectDir, options = {}) {
  const dir = path.resolve(projectDir);
  const {
    model = null,
    mode = "auto",        // "auto" | "turntable" | "rig" | "reel"
    prefer = null,        // "speed" | "quality" | null
    denoise = null,       // "atrous" | "fast" | "oidn" | "off" | null
    guide = false,
    env = "auto",
    res = "960x540",
    spp = null,
    fps = 24,
    frames = null,
    clip = null,
    frameCache = null,
    outVideo = null,
    dryRun = false,
    renderer = DEFAULT_JOLTEON,
  } = options;

  const glbPath = await resolveProjectGlb(dir, model);
  const { span, effectiveMode, chosenClipObj, job } = await planSequenceReelJob(glbPath, {
    mode,
    env,
    res,
    fps,
    frames,
    clip,
  });

  const outDir = path.join(dir, "renders", "reel");
  const videoDest = outVideo
    ? (path.isAbsolute(outVideo) ? outVideo : path.resolve(dir, outVideo))
    : path.join(dir, "renders", "reel.mp4");
  const jobPath = path.join(dir, "checks", "reel_job.json");
  await fs.mkdir(path.dirname(jobPath), { recursive: true });
  if (!dryRun) await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(jobPath, JSON.stringify(job, null, 2));

  const cliArgs = ["sequence", jobPath, "--out", outDir, "--backend", "gpu", "--video", videoDest];
  if (prefer) cliArgs.push("--prefer", prefer);
  if (denoise) cliArgs.push("--denoise", denoise);
  if (guide) cliArgs.push("--guide");
  if (spp != null) cliArgs.push("--spp", String(spp));
  if (frameCache) {
    const cdir = path.isAbsolute(frameCache) ? frameCache : path.resolve(dir, frameCache);
    cliArgs.push("--frame-cache", cdir);
  }
  if (dryRun) cliArgs.push("--dry-run");

  const effectiveRenderSettings = {
    cliBackend: "gpu",
    prefer: prefer || null,
    denoise: denoise || null,
    guide: Boolean(guide),
    spp: spp != null ? Number(spp) : null,
    mode: effectiveMode,
  };

  const { stdout } = await exec(renderer, cliArgs, { maxBuffer: 32 * 1024 * 1024 });
  if (dryRun) {
    const plan = JSON.parse(stdout);
    return {
      schema: "bluedraft.reel.v1",
      dryRun: true,
      mode: effectiveMode,
      clip: chosenClipObj?.name || null,
      model: path.relative(dir, glbPath),
      video: path.relative(dir, videoDest),
      job: path.relative(dir, jobPath),
      jobSpec: job,
      effectiveRenderSettings,
      plan,
    };
  }

  const timelog = JSON.parse(await fs.readFile(path.join(outDir, "timelog.json"), "utf8"));
  const qaWarnings = [];
  if (timelog.qa?.empty_count > 0) {
    qaWarnings.push(`${timelog.qa.empty_count} frame(s) have 0 visible hero pixels`);
  }
  if (span < 2.5 && timelog.qa?.clipped_count > 0) {
    qaWarnings.push(`${timelog.qa.clipped_count} product frame(s) clipped the frame border`);
  }

  return {
    schema: "bluedraft.reel.v1",
    dryRun: false,
    mode: effectiveMode,
    clip: chosenClipObj?.name || null,
    backend: timelog.backend || "metal",
    model: path.relative(dir, glbPath),
    video: path.relative(dir, videoDest),
    job: path.relative(dir, jobPath),
    jobSpec: job,
    effectiveRenderSettings: {
      ...effectiveRenderSettings,
      resolvedJolteonBackend: timelog.backend || "metal",
    },
    timelog,
    qa: timelog.qa || null,
    qaWarnings,
  };
}
