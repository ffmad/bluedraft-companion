// A diagnostic from an existing geometry preview, never a production or approval record.
import { NodeIO, getBounds } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { JolteonBatchWorker } from "./jolteon-worker.mjs";
import { isDecisionEnabled } from "./decision-client.mjs";
import { runStage3ClayGate } from "./decision-gates.mjs";

const run = promisify(execFile);
const hash = b => createHash("sha256").update(b).digest("hex");
const radians = x => x * Math.PI / 180;
const size = 640;

function readImageDimsFromBuffer(b) {
  if (!b || b.length < 24) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 4 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      while (i < b.length && b[i] === 0xff) i++;
      const marker = b[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (i + 2 > b.length) break;
      const len = b.readUInt16BE(i);
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (i + 7 <= b.length) return { height: b.readUInt16BE(i + 3), width: b.readUInt16BE(i + 5) };
      }
      i += Math.max(2, len);
    }
  }
  return null;
}

function clayShotSize(dims, maxSide = size) {
  if (!dims || !dims.width || !dims.height) return [maxSide, maxSide];
  const aspect = dims.width / dims.height;
  let w, h;
  if (aspect >= 1) { w = maxSide; h = Math.max(160, Math.round(maxSide / aspect)); }
  else { h = maxSide; w = Math.max(160, Math.round(maxSide * aspect)); }
  return [w + (w % 2), h + (h % 2)];
}

async function local(dir, file, pattern) {
  if (typeof file !== "string" || path.isAbsolute(file) || file.split(/[\\/]/).includes("..") || !pattern.test(file))
    throw Error("Expected a project-relative clay model or reference");
  const abs = path.resolve(dir,file);
  if (await fs.realpath(abs) !== abs || !(await fs.stat(abs)).isFile()) throw Error("Expected a local file");
  return abs;
}

export function clayPlan(plan) {
  const {model, reference, az, el, fov=38, fill=0.94, question, eye, target} = plan?.clay ?? {};
  if (!model || !reference || typeof question !== "string" || !question.trim() ||
      ![az,el,fov,fill].every(Number.isFinite) || Math.abs(el)>=90 || fov<5 || fov>110 || fill<0.2 || fill>1.6)
    throw Error("Expected clay {model, reference, question, az, el, fov?, fill?}. Choose the reference camera explicitly.");
  const out = {model, reference, question, az, el, fov, fill};
  if (Array.isArray(eye) && eye.length === 3 && eye.every(Number.isFinite)) out.eye = eye;
  if (Array.isArray(target) && target.length === 3 && target.every(Number.isFinite)) out.target = target;
  return out;
}

export async function neutralize(bytes, dest, { preserveWorld = false } = {}) {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const doc = await io.readBinary(bytes);
  const root = doc.getRoot();
  const scene = root.getDefaultScene() || root.listScenes()[0];
  if (!scene || root.listScenes().length !== 1) throw Error("Expected a single-scene geometry GLB");
  const old = [...root.listMaterials()];
  const clay = doc.createMaterial("neutral").setBaseColorFactor([0.58,0.56,0.53,1])
    .setDoubleSided(true).setMetallicFactor(0).setRoughnessFactor(0.83);
  for (const mesh of root.listMeshes()) for (const p of mesh.listPrimitives()) {
    if (p.getMode() !== 4) throw Error("Clay review needs a triangle preview");
    p.setAttribute("COLOR_0", null).setMaterial(clay);
  }
  const cutouts = old.some(m=>m.getAlphaMode() !== "OPAQUE");
  for (const m of old) m.dispose();
  for (const t of root.listTextures()) t.dispose();
  const {min, max} = getBounds(scene);
  const span = Math.hypot(...max.map((v,i) => v-min[i]));
  if (!Number.isFinite(span) || span<=0) throw Error("Empty clay bounds");
  if (!preserveWorld) {
    // Center on the studio floor. Only the normalized overview copy changes coordinate frame.
    const children = scene.listChildren();
    const frame = doc.createNode("review").setScale([1/span,1/span,1/span])
      .setTranslation(min.map((v,i) => -(i===1 ? v : (v+max[i])/2)/span));
    for (const node of children) frame.addChild(node);
    scene.addChild(frame);
  }
  await io.write(dest,doc);
  return {height:(max[1]-min[1])/span, cutouts};
}

function camera({az,el,fov,fill}, height) {
  const target = [0,0,height/2];
  const d = 0.5 / (Math.sin(radians(fov/2))*fill);
  const xy = d*Math.cos(radians(el));
  return {fov,target,eye:[Math.sin(radians(az))*xy,-Math.cos(radians(az))*xy,target[2]+d*Math.sin(radians(el))]};
}

export async function reviewClay(dir, spec, plan, {renderer,bd,checks,renders}) {
  const start = performance.now();
  const c = clayPlan(plan);
  const glb = await local(dir,c.model,/\.glb$/i);
  const ref = await local(dir,c.reference,/\.(png|jpe?g|webp)$/i);
  const temp = await fs.mkdtemp(path.join(checks,".clay-"));
  const file = name => path.join(temp,name);
  const worker = new JolteonBatchWorker(renderer,dir);
  const opts = {cwd:temp,timeout:60000,maxBuffer:4*1024*1024};
  try {
    const bytes = await fs.readFile(glb), photo = await fs.readFile(ref);
    const reference = file("reference"+path.extname(ref));
    await fs.writeFile(reference,photo);
    const hasExplicitPose = Array.isArray(c.eye) && c.eye.length === 3 && Array.isArray(c.target) && c.target.length === 3;
    const refDims = readImageDimsFromBuffer(photo);
    const angleSize = hasExplicitPose ? clayShotSize(refDims, size) : [size, size];
    const model = file("clay.glb");
    const {height, cutouts} = await neutralize(bytes, model, { preserveWorld: false });
    const worldModel = hasExplicitPose ? file("clay_world.glb") : model;
    if (hasExplicitPose) {
      await neutralize(bytes, worldModel, { preserveWorld: true });
    }
    const views = [
      {name:"angle",az:c.az,el:c.el,fill:c.fill,explicit:hasExplicitPose},
      {name:"reverse",az:c.az+165,el:Math.abs(c.el)>45 ? 14 : 52,fill:0.94,explicit:false},
      {name:"grazing",az:c.az,el:c.el,fill:c.fill,keyElevation:15,explicit:hasExplicitPose},
    ];
    for (const v of views) {
      const targetModel = v.explicit ? worldModel : model;
      const shotSize = v.explicit ? angleSize : [size, size];
      const camOpts = v.explicit
        ? { fov: c.fov, eye: c.eye, target: c.target }
        : camera({ ...c, ...v }, height);
      const response = await worker.render(targetModel, {out:file(v.name+".png"),size:shotSize,
        ...camOpts,engine:"fast",transparent:true,auto_lights:true,env:"studio_soft",
        ...(v.keyElevation ? {ev:-2,studio:{spp:16,rotation:c.az,
          lights:[{az:c.az+77,el:v.keyElevation,dist:2,size:[0.38,0.65],power:100,temp:5600}]}} : {})});
      if (!response?.ok) throw Error("Could not render clay view "+v.name);
    }
    await run(bd,["diff",reference,file("angle.png"),"--size",String(size),"--top-k","1",
      "--worst-crops",file("residuals.png"),"--out-json",file("diff.json"),"--out",file("overlay.png")],opts);
    const diff = JSON.parse(await fs.readFile(file("diff.json"),"utf8"));
    // Keep the complete native comparison alongside the enlarged diagnostic crop.
    // Pad aspect-matched portrait/landscape angle/grazing tiles cleanly into 640x640 sheet slots.
    const row = diff.worst_crops?.length ? 640 : 110;
    const tiles = [[16,110],[1008,110],[16,row],[512,row]]
      .map(([x,y],i)=>"[s"+i+"]crop=480:480:"+x+":"+y+",scale=320:320,format=rgb24[t"+i+"];").join("");
    const fitSquare = (idx, lbl) =>
      `[${idx}]scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x16181d,format=rgb24[${lbl}];`;
    await run(process.env.FFMPEG_BIN || "ffmpeg",["-nostdin","-v","error",
      ...["angle","reverse","grazing","residuals"].flatMap(n=>["-i",file(n+".png")]),
      "-filter_complex",fitSquare(0,"a")+fitSquare(1,"b")+fitSquare(2,"c")+
      "[3]split=4[s0][s1][s2][s3];"+tiles+"[t0][t1][t2][t3]xstack=inputs=4:layout=0_0|320_0|0_320|320_320[d];"+
      "[a][b][c][d]xstack=inputs=4:layout=0_0|640_0|0_640|640_640[out]",
      "-map","[out]","-frames:v","1",file("sheet.png")],opts);
    const report = {
      schema:"bluedraft.clay-review.v1",source:spec,clay:c,modelSha256:hash(bytes),referenceSha256:hash(photo),
      backend:worker.backend,views,tiles:["angle","reverse","grazing","discrepancy"],
      sheet:"renders/clay-review.png",comparison:"renders/clay-residuals.png",
      worst:diff.worst_crops?.[0] || null,topology:diff.topology || null,
      caution:"Estimated camera. Check framing, background, occlusion and perspective before changing geometry."+
        (cutouts ? " Cutouts and transparency are shown as solid." : ""),
      visualReview:"pending", elapsedMs:Math.round(performance.now()-start),
    };
    await fs.rename(file("sheet.png"),path.join(dir,report.sheet));
    await fs.rename(file("residuals.png"),path.join(dir,report.comparison));
    if (isDecisionEnabled()) {
      const gate = await runStage3ClayGate(dir, c, {
        referencePath: ref,
        sheetPath: path.join(dir, report.sheet),
        comparisonPath: path.join(dir, report.comparison),
      });
      report.decisionGate = gate;
      if (gate.status === "passed") report.visualReview = "decision2_pass";
      else if (gate.status === "failed") report.visualReview = "decision2_fail";
    }
    await fs.writeFile(file("report.json"),JSON.stringify(report,null,2)+"\n");
    await fs.rename(file("report.json"),path.join(checks,"clay-review.json"));
    return report;
  } finally {
    await worker.close().catch(()=>{});
    await fs.rm(temp,{recursive:true,force:true});
  }
}
