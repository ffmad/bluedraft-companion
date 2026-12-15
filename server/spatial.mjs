// Spatial review is local to one registered project. Clients cannot supply
// arbitrary paths, decoder options, executables, decisions files or endpoints.
import { validMark } from "../src/utils/spatialMarks.ts";
import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const media = /\.(png|webp|jpe?g|mp4|mov|m4v|mkv|webm|ply|obj|glb)$/i;
const plainDir = (dir) => fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory();

export function spatialSources(dir) {
  const root = path.join(dir, "refs");
  return plainDir(root) ? fs.readdirSync(root, { withFileTypes: true })
    .filter(e => e.isFile() && media.test(e.name)).map(e => e.name).sort() : [];
}

export function hasSpatialReview(dir) {
  const location = path.join(dir, "spatial");
  return !!(plainDir(location) && fs.lstatSync(path.join(location,"interpretation.json"),{throwIfNoEntry:false})?.isFile());
}

function localImage(dir, source) {
  if (typeof source !== "string" || !/\.(png|webp|jpe?g)$/i.test(source) || !spatialSources(dir).includes(source))
    throw Error("Select a still image from the project references");
  return path.join(dir, "refs", source);
}

async function attachEvidence(root, review) {
  if (!review || (!review.survey && !review.image_size)) return review;
  const file = path.join(root, "observations.json");
  const meta = fs.lstatSync(file);
  if (!meta.isFile() || meta.size > 16 * 1024 * 1024) throw Error("Invalid observations");
  const bytes = await fs.promises.readFile(file);
  if (createHash("sha256").update(bytes).digest("hex") !== review.evidence_id)
    throw Error("Review changed. Reload the spatial evidence.");
  const { depth, frames } = JSON.parse(bytes);
  if (!review.survey) {
    const lines = frames?.[0]?.structural?.lines || [];
    review.suggestions = lines.slice(0, 64)
      .map(({ start_px, end_px }) => [start_px, end_px])
      .filter(points_px => validMark({ kind: "edge", points_px }, review.image_size));
    return review;
  }
  review.surfaces = [];
  for (const [key, kind] of [["patches", "surface"], ["openings", "opening"], ["unknown", "unknown"]]) {
    const items = depth?.[key] || [];
    if (items.length !== review.survey[key] || items.length > 1024) throw Error("Invalid surface count");
    for (const { center_m, u, v, size_m, views } of items) review.surfaces.push({ kind, center_m, u, v, size_m, views });
  }
  const objs = depth?.objects || [];
  if (objs.length !== (review.survey.objects || 0) || objs.length > 128) throw Error("Invalid object proxy count");
  if (objs.length) {
    review.objects = objs.map(({ min_m, max_m, cylindrical_score, views }) => ({
      center_m: [0, 1, 2].map(i => 0.5 * (min_m[i] + max_m[i])),
      size_m: [0, 1, 2].map(i => Math.max(0.01, max_m[i] - min_m[i])),
      cylindrical_score,
      views,
    }));
  }
  return review;
}

const busy = new Set();
export async function spatialRequest(bin,dir,body,verifySource = null, options = {}) {
  const root=path.join(dir,"spatial");
  const report=path.join(root,"interpretation.json");
  if (fs.lstatSync(root,{throwIfNoEntry:false}) && !plainDir(root)) throw Error("Invalid spatial directory");
  if (busy.has(dir)) throw Error("Capture analysis already in progress");
  let args;
  if (!body) {
    if (!hasSpatialReview(dir)) return null;
    args=["spatial","inspect",report];
    if (verifySource !== null) args.push("--image", localImage(dir, verifySource));
  } else if (body.action==="analyze") {
    if (!spatialSources(dir).includes(body.source)) throw Error("Select a project reference");
    const subject = path.basename(dir).replace(/[^a-zA-Z0-9_.-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "").slice(0, 64) || "subject";
    args=["interpret",path.join(dir,"refs",body.source),"--out",root,"--subject",subject];
  } else if (body.action==="propose" || body.action==="choose") {
    if (!hasSpatialReview(dir)) throw Error("Missing review");
    const allowed=body.action==="propose"
      ? ["action","source","side","side_facing","top"]
      : ["action","source","side","side_facing","top","proposal","answers"];
    if (Object.keys(body).some(key=>!allowed.includes(key))) throw Error("Unexpected proposal input");
    args=["spatial",body.action,report,"--image",localImage(dir,body.source)];
    if (body.side !== undefined && body.side !== null && body.side !== "") {
      args.push("--side", localImage(dir, body.side));
      const facing = body.side_facing ?? "left";
      if (facing !== "left" && facing !== "right") throw Error("Invalid side_facing");
      args.push("--side-facing", facing);
    }
    if (body.top !== undefined && body.top !== null && body.top !== "") {
      args.push("--top", localImage(dir, body.top));
    }
    if (body.action==="choose") {
      const {proposal,answers}=body;
      if (typeof proposal!=="string" || !/^[0-9a-f]{64}$/.test(proposal) ||
        !answers || typeof answers!=="object" || Array.isArray(answers) || Object.keys(answers).length>5 ||
        Object.entries(answers).some(([id,v])=>!/^[a-z_]{1,32}$/.test(id) || !["yes","no","unknown"].includes(v)))
        throw Error("Invalid decision set");
      args.push("--proposal",proposal,"--answers",JSON.stringify(answers));
    }
  } else if (body.action === "instant_twin") {
    if (!hasSpatialReview(dir)) throw Error("Missing review");
    const allowed = ["action", "source", "side", "side_facing", "top", "project_photos", "openable_doors"];
    if (Object.keys(body).some(key => !allowed.includes(key))) throw Error("Unexpected instant_twin input");
    const frontImg = body.source ? localImage(dir, body.source) : null;
    const sideImg = body.side ? localImage(dir, body.side) : null;
    const topImg = body.top ? localImage(dir, body.top) : null;
    const facing = body.side_facing ?? "left";
    if (facing !== "left" && facing !== "right") throw Error("Invalid side_facing");
    const projectPhotos = body.project_photos !== false && Boolean(frontImg);
    const openableDoors = body.openable_doors === true;
    busy.add(dir);
    const t0 = Date.now();
    try {
      const bpPath = path.join(dir, "spatial_twin.bp.toml");
      if (fs.lstatSync(bpPath, { throwIfNoEntry: false })?.isFile()) {
        fs.unlinkSync(bpPath);
      }
      const emitArgs = ["spatial", "emit-layout", report, "--out", bpPath];
      if (openableDoors) emitArgs.push("--openable-doors");
      await run(bin, emitArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });

      const tb0 = Date.now();
      const { stdout: buildOut } = await run(
        bin,
        ["build", bpPath, "--native-only", "--strict", "--skip-dfm", "--json"],
        { cwd: dir, timeout: 120000, maxBuffer: 4 * 1024 * 1024 }
      );
      const buildMs = Date.now() - tb0;
      const buildRep = JSON.parse(buildOut);
      const relGlb = buildRep.final_glb || "spatial_twin_baked.glb";
      const glbPath = path.isAbsolute(relGlb) ? relGlb : path.join(dir, relGlb);

      let projected = false;
      let projectMs = 0;
      if (projectPhotos && frontImg && fs.existsSync(glbPath)) {
        const tp0 = Date.now();
        const tmpProj = path.join(dir, "spatial_twin_projected.glb");
        const pArgs = [
          "spatial", "project-pbr", glbPath, "--out", tmpProj,
          "--front", frontImg, "--size", "1024",
        ];
        if (sideImg) pArgs.push("--side", sideImg, "--side-facing", facing);
        if (topImg) pArgs.push("--top", topImg);
        await run(bin, pArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
        fs.copyFileSync(tmpProj, glbPath);
        const bakedTwin = path.join(dir, "spatial_twin_baked.glb");
        if (path.resolve(bakedTwin) !== path.resolve(glbPath) && fs.existsSync(bakedTwin)) {
          fs.copyFileSync(tmpProj, bakedTwin);
        }
        try { fs.unlinkSync(tmpProj); } catch {}
        projectMs = Date.now() - tp0;
        projected = true;
      }

      const mechPath = path.join(dir, "verify_mech.json");
      let mech = null;
      if (fs.existsSync(mechPath)) {
        try {
          const m = JSON.parse(fs.readFileSync(mechPath, "utf8"));
          mech = {
            total_mass_g: m.total_mass_g,
            min_tip_margin_mm: m.min_tip_margin_mm,
            worst_pose: m.worst_pose,
            passed: m.passed,
          };
        } catch {}
      }
      const { stdout: inspectOut } = await run(bin, ["spatial", "inspect", report], {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      const review = await attachEvidence(root, JSON.parse(inspectOut));
      review.twin = {
        blueprint: path.basename(bpPath),
        glb: path.basename(glbPath),
        projected,
        build_ms: buildMs,
        project_ms: projectMs,
        elapsed_ms: Date.now() - t0,
        mech,
      };
      return review;
    } catch (e) {
      throw Error(e.stderr?.trim()?.slice(0, 350) || e.message || "Unable to build instant 3D twin");
    } finally {
      busy.delete(dir);
    }
  } else if (body.action === "match_proxies") {
    if (!hasSpatialReview(dir)) throw Error("Run spatial analysis before matching objects");
    const catalogs = (Array.isArray(options?.catalogDirs) ? options.catalogDirs : [])
      .filter(d => typeof d === "string" && d.length > 0 && plainDir(d));
    if (!catalogs.length) throw Error("No local catalog directories available to match against");
    const topN = Number.isInteger(body.top) && body.top >= 1 && body.top <= 5 ? body.top : 3;
    busy.add(dir);
    try {
      const mArgs = ["spatial", "match-proxies", report, "--top-k", String(topN)];
      for (const c of catalogs.slice(0, 12)) mArgs.push("--catalog", c);
      const { stdout: matchOut } = await run(bin, mArgs, { timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
      const raw = JSON.parse(matchOut);
      const { stdout: inspectOut } = await run(bin, ["spatial", "inspect", report], {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      });
      const review = await attachEvidence(root, JSON.parse(inspectOut));
      review.proxy_matches = {
        catalog_blueprints_indexed: raw.catalog_blueprints_indexed ?? 0,
        proxies_evaluated: raw.proxies_evaluated ?? 0,
        results: (raw.results || []).map(row => ({
          proxy_id: row.proxy_id,
          proxy_size_m: row.proxy_size_m,
          cylindrical_score: row.cylindrical_score,
          matches: (row.matches || []).map(m => ({
            name: m.name,
            score: m.score,
            uniform_scale: m.uniform_scale,
            yaw_deg: m.yaw_deg,
            catalog_size_m: m.catalog_size_m,
          })),
        })),
      };
      return review;
    } catch (e) {
      throw Error(e.stderr?.trim()?.slice(0, 350) || e.message || "Unable to match scanned objects");
    } finally {
      busy.delete(dir);
    }
  } else if (body.action === "mark") {
    const { revision, source, marks } = body;
    const image = localImage(dir, source);
    if (!hasSpatialReview(dir) || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))
      throw Error("Invalid spatial review revision");
    if (!Array.isArray(marks) || marks.length > 64 || !marks.every(mark => validMark(mark)))
      throw Error("Invalid spatial marks");
    const encoded = JSON.stringify(marks);
    if (Buffer.byteLength(encoded) > 120 * 1024) throw Error("Spatial marks exceed the local command size limit");
    args = ["spatial", "mark", report, "--revision", revision, "--image", image, "--marks-json", encoded];
  } else if (body.action==="decide") {
    const {revision,claim,choice,width_mm}=body;
    if (!hasSpatialReview(dir) || !/^[a-f0-9]{64}$/.test(revision) ||
        ![revision,claim,choice].every(s => typeof s==="string" && /^[a-zA-Z0-9_.]{1,128}$/.test(s)))
      throw Error("Invalid review decision");
    args=["spatial","decide",report,"--revision",revision,"--claim",claim,"--choice",choice];
    if (choice==="set_width") {
      if (!Number.isFinite(width_mm) || width_mm<=0) throw Error("Enter a positive width in millimetres");
      args.push("--width-mm",String(width_mm));
    }
  } else throw Error("Unknown review action");
  busy.add(dir);
  try {
    const {stdout}=await run(bin,args,{timeout:60000,maxBuffer:1024*1024});
    const review = await attachEvidence(root, JSON.parse(stdout));
    return review;
  } catch(e) {
    throw Error(e.stderr?.trim()?.slice(0,350) || "Unable to run the local BlueDraft spatial command");
  } finally {
    busy.delete(dir);
  }
}
