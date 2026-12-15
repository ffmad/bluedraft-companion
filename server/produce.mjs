// Orchestration only. The native CLI owns solving, geometry, baking, motion and checks.
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { nativeOutput } from "./verified-model.mjs";
import { runStudioVerify } from "./verify-studio.mjs";
import { checkEdit } from "./check-edit.mjs";
import { renderCache } from "./render-cache.mjs";
import { rigidView } from "./rigid-views.mjs";
import { JolteonBatchWorker } from "./jolteon-worker.mjs";

const exec = promisify(execFile);
const bd = process.env.BLUEDRAFT_BIN || "bluedraft";
const renderer = process.env.JOLTEON_BIN || "jolteon";
const validator = process.env.GLTF_VALIDATOR_BIN || "gltf_validator";
const readJson = async file => JSON.parse(await fs.readFile(file, "utf8"));
const elapsed = start => Math.round(performance.now() - start);

export function validatePlan(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) throw Error("Expected a JSON plan");
  const allowed = ["poses", "views", "include"];
  const edit = plan.edit;
  if (edit !== undefined && (!edit || typeof edit !== "object" || Array.isArray(edit) ||
    !Object.keys(edit).length || Object.entries(edit).some(([k,v]) => !/^[a-zA-Z_]\w*$/.test(k) || !Number.isFinite(v)))) {
    throw Error("Edit requires named numeric blueprint variables");
  }
  for (const key of Object.keys(plan)) {
    if (key === "edit") continue;
    if (!allowed.includes(key) || !Array.isArray(plan[key]) || plan[key].length > 32) {
      throw Error("Expected up to 32 items per poses, views or include array: " + key);
    }
  }
  const { poses = [], views = [], include = [] } = plan;
  const seen = new Set(["four"]);
  function unique(name) {
    if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name) ||
        seen.has(name.toLowerCase())) throw Error("Invalid or duplicate name: " + name);
    seen.add(name.toLowerCase());
  }
  for (const p of poses) {
    unique(p?.name);
    if ("expectChange" in p && typeof p.expectChange !== "boolean") {
      throw Error("Pose expectChange must be a boolean");
    }
    if (typeof p.clip !== "string" || !p.clip || !Number.isFinite(p.time) || p.time < 0) {
      throw Error("Each pose needs a clip and a nonnegative time in seconds");
    }
  }
  if (views.length && poses.some(p => p.expectChange)) {
    throw Error("Pose comparisons need the same automatic camera for the base and sampled model");
  }
  seen.clear();
  seen.add("four");
  for (const f of views) {
    if (typeof f !== "string" || !f.endsWith(".jolt")) throw Error("Expected a local .jolt filename");
    unique(f.slice(0, -5));
  }
  for (const f of include) {
    if (typeof f !== "string" || f.split("/").some(s => !/^[a-zA-Z0-9_][a-zA-Z0-9 _.-]*$/.test(s))) {
      throw Error("Invalid project-relative include");
    }
  }
  return edit ? { poses, views, include, edit } : { poses, views, include };
}

export function comparePose(pose, proof) {
  const first = proof.hero?.png;
  const sampled = proof["pose-" + pose.name]?.png;
  if (first && sampled && first !== sampled) return null;
  const message = first && sampled
    ? "Pose " + pose.name + " is visually identical to the base view. Check clip timing or visibility."
    : "Could not compare pose " + pose.name + " with the base view.";
  if (pose.expectChange) throw Error(message);
  return message;
}

// Stage all captures in newly allocated files. A failed run cannot reuse last run's PNG.
async function atomicFile(dest, create) {
  const tmp = path.join(path.dirname(dest), "." + randomUUID() + path.extname(dest));
  try {
    await create(tmp);
    if (!(await fs.stat(tmp)).size) throw Error("Empty output: " + dest);
    await fs.rename(tmp, dest);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function produce(input, { planFile, clay = false, skipDfm = false, force = false, reuseRenders = false, incremental = false, web = false } = {}) {
  const started = performance.now();
  const spec = await fs.realpath(input);
  const dir = path.dirname(spec);
  const file = path.basename(spec);
  if (!file.endsWith(".bp.toml") || file.startsWith("-")) throw Error("Expected a .bp.toml source");
  const stem = file.slice(0, -8);
  const rawPlan = planFile ? await readJson(planFile) : {};
  const plan = clay ? rawPlan : validatePlan(rawPlan);
  const report = { schema: "bluedraft.produce.v1", source: file, passed: false,
    timingsMs: {}, blockers: [], warnings: [], captures: [], dfm: !skipDfm, visualReview: "pending" };
  const { timingsMs, blockers } = report;
  const checkedDir = async name => {
    const folder = path.join(dir, name);
    await fs.mkdir(folder, { recursive: true });
    if ((await fs.realpath(folder)) !== folder) throw Error("Output directory must be local: " + folder);
    return folder;
  };
  const checks = await checkedDir("checks");
  const renders = await checkedDir("renders");
  if (clay) {
    const { reviewClay } = await import("./clay-review.mjs");
    return reviewClay(dir, file, plan, {renderer,bd,checks,renders});
  }
  const geometryCache = incremental ? await checkedDir("checks/.geometry") : null;
  const json = (dest, value) => atomicFile(path.join(dir, dest), tmp =>
    fs.writeFile(tmp, JSON.stringify(value, null, 2) + "\n"));
  async function timed(key, task) {
    const t = performance.now();
    try { return await task(); } finally { timingsMs[key] = elapsed(t); }
  }
  async function tool(key, binary, args) {
    return timed(key, async () => {
      try {
        const { stdout, stderr } = await exec(binary, args, {
          ...(geometryCache && binary === bd
            ? {env: {...process.env, BLUEDRAFT_GEOMETRY_CACHE: geometryCache}} : {}),
          cwd: dir, maxBuffer: 32 * 1024 * 1024, timeout: 600000
        });
        return {stdout, stderr};
      } catch (err) {
        const detail = (err.stderr || err.stdout || err.message).trim();
        if (key === "build") {
          const failure = detail.match(/verify-(geo|tex) failed/);
          if (failure) {
            const data = await readJson(path.join(dir, "verify_" + failure[1] + ".json")).catch(() => null);
            report.findings = data?.defects?.filter(d => ["P0","P1"].includes(d.severity)).slice(0,5);
          }
        }
        throw Error(key + ": " + detail.slice(-1200));
      }
    });
  }
  const command = async (key, args) => JSON.parse((await tool(key, bd, args)).stdout);
  const runParallel = async tasks => {
    const results = await Promise.allSettled(tasks.map(f => f()));
    for (const r of results) if (r.status === "rejected") blockers.push(r.reason.message);
  };
  const flags = ["build", file, "--native-only", "--strict", "--json"];
  if (skipDfm) flags.push("--skip-dfm");
  if (force) flags.push("--force");
  try {
    // Never evaluate a project hook. Project geometry is bound by the Rust build itself.
    const pre = await command("preflight", [...flags.filter(flag => flag !== "--force"), "--preflight"]);
    if (!pre.passed || !pre.native_only) throw Error("Native preflight did not pass");
    await json("preflight.json", pre);
    if (plan.edit) {
      const bound = pre.geometry.find(g => g.blueprint === spec)?.bindings || [];
      for (const k of Object.keys(plan.edit)) if (!bound.includes(k)) throw Error("Expected a directly bound variable: " + k);
    }
    for (const scene of plan.views) {
      if (!(await fs.lstat(path.join(dir, scene))).isFile()) throw Error("Missing scene " + scene);
    }
    const build = await command("build", flags);
    const final = nativeOutput(build, await fs.readdir(dir));
    if (!final) throw Error("Missing successful build or final GLB");
    report.model = final;
    report.stages = build.stages;
    await json("build-report.json", build);
    for (const gate of ["verify_geo", "verify_tex", ...(!skipDfm ? ["dfm"] : [])]) {
      const stage = build.stages.find(s => s.stage === gate);
      if (!["cached", "rebuilt"].includes(stage?.status)) throw Error("Missing stage " + gate);
      const data = await readJson(path.join(dir, gate === "dfm" ? "dfm_report.json" : gate + ".json"));
      if (!data.passed || data.p0_count !== 0 || (gate !== "dfm" && data.p1_count !== 0)) {
        throw Error("Failed check " + gate);
      }
    }
    const cache = await renderCache(dir,renderer,(reuseRenders || incremental) && !force);
    report.renderProof = cache.entries;
    report.reused = [];
    const capture = async (name, args) => {
      const dest = path.join(renders, name + ".png");
      const logFile = path.join(checks, name + ".log");
      const reused = await cache.check(name,args,dest,logFile,() => atomicFile(dest, async tmp => {
        const result = await tool("render." + name, renderer, [...args, "--backend", "gpu", "--out", tmp]);
        const log = result.stdout + result.stderr;
        await atomicFile(logFile, tmpLog => fs.writeFile(tmpLog, log));
        if (!/strict=PASS\b/.test(log)) throw Error("Jolteon strict check failed for " + name);
      }));
      if (reused) report.reused.push(name);
      report.captures.push(path.relative(dir, dest));
    };
    const clips = await command("clips", ["sample", final, "--list"]);
    report.clips = clips;
    await runParallel([
      async () => {
        const result = await tool("validator", validator, ["-o", "-m", final]);
        const value = JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
        if (value?.issues?.numErrors !== 0) throw Error("Missing or failed glTF validation");
        report.validation = { errors: 0, warnings: value.issues.numWarnings };
        await json("checks/gltf.json", value);
      },
      async () => {
        const archive = path.join(checks, stem + ".bdproject");
        await atomicFile(archive, async tmp => {
          await tool("pack", bd, ["project", "pack", file, "--out", tmp,
            ...plan.include.flatMap(f => ["--include", f])]);
          await tool("inspect", bd, ["project", "inspect", tmp]);
        });
        report.archive = path.relative(dir, archive);
        if (plan.edit) {
          report.variant = await checkEdit({dir,file,archive,overrides:plan.edit,flags,command});
        }
      },
      async () => {
        const browser = await timed("companion", () => runStudioVerify({
          projectDir: dir, expectedGlb: final, roots: [dir], screenshotsDir: checks, strict: true, sourceModels: !web
        }));
        await json("checks/browser.json", browser);
        const result = browser.results[0];
        if (!browser.passed || !result?.mounted) throw Error("Companion: " + (result?.blockers || []).join(", "));
        report.mounted = result.mounted;
        report.delivery = web ? "web" : "source";
        report.browserMs = result.timingsMs;
        if (clips.some(clip => !result.mounted.clips.includes(clip.name))) {
          throw Error("Companion dropped an animation clip");
        }
      },
      async () => {
        const needsPoseFiles = Boolean(plan.views.length);
        const samplePoseFiles = async () => {
          if (!plan.poses.length) return;
          const preview = await checkedDir("preview");
          for (const {name, clip, time} of plan.poses) {
            const entry = clips.find(c => c.name === clip);
            if (!entry || time > entry.duration_s + 0.00001) throw Error("Unknown clip or out-of-range time: " + clip);
            await atomicFile(path.join(preview, name + ".glb"), tmp =>
              tool("sample." + name, bd, ["sample", final, "--clip", clip, "--time", String(time), "--out", tmp]));
          }
        };
        for (const {clip, time} of plan.poses) {
          const entry = clips.find(c => c.name === clip);
          if (!entry || time > entry.duration_s + 0.00001) throw Error("Unknown clip or out-of-range time: " + clip);
        }
        if (needsPoseFiles) await samplePoseFiles();
        // Keep the native model intact for validation, editing, web and all custom scenes.
        const bodyView = async (model, key) => {
          if (pre.geometry.find(g => g.blueprint === spec)?.kind !== "layout") return model;
          const file = path.join(checks, key + ".rigid.glb");
          const input = path.join(dir,model);
          let info;
          await timed("rigid." + key, () => atomicFile(file,async tmp => {
            info = await rigidView(input,tmp);
            if (!info) await fs.copyFile(input,tmp);
          }));
          if (!info) return model;
          (report.rigidViews ??= {})[key] = info;
          return path.relative(dir,file);
        };
        const rest = await bodyView(final, "rest");
        // Keep one warm GPU batch-worker resident across 4view, hero, rear, and all
        // in-memory rigid poses (eliminating repeated Metal init, GLB uploads, and temp pose GLBs).
        const worker = new JolteonBatchWorker(renderer, dir);
        const captureWarm = async (name, cacheArgs, modelPath, workerOpts, fallbackArgs) => {
          const dest = path.join(renders, name + ".png");
          const logFile = path.join(checks, name + ".log");
          const reused = await cache.check(name, cacheArgs, dest, logFile, () => atomicFile(dest, async tmp => {
            let log = null;
            const resp = await timed("render." + name, async () => {
              const out = await worker.render(modelPath, { ...workerOpts, out: tmp });
              if (out) return out;
              return null;
            });
            if (resp) {
              log = resp.summary || "";
              if (!resp.strict_pass || !/strict=PASS\b/.test(log)) {
                throw Error("Jolteon strict check failed for " + name + ": " + log);
              }
            } else {
              const result = await tool("render." + name, renderer, [...fallbackArgs, "--backend", "gpu", "--out", tmp]);
              log = result.stdout + result.stderr;
              if (!/strict=PASS\b/.test(log)) throw Error("Jolteon strict check failed for " + name);
            }
            await atomicFile(logFile, tmpLog => fs.writeFile(tmpLog, log + "\n"));
          }));
          if (reused) report.reused.push(name);
          report.captures.push(path.relative(dir, dest));
        };
        try {
          const fourArgs = ["render", rest, "--mode", "fast", "--sheet", "4view", "--res", "1024x1024"];
          await captureWarm(
            "four",
            fourArgs,
            rest,
            { engine: "fast", sheet: "4view", size: [1024, 1024], env: "studio_soft", auto_lights: true, strict: true },
            fourArgs,
          );
          if (plan.views.length) {
            for (const scene of plan.views) await capture(scene.slice(0, -5), ["eval", scene]);
          } else {
            const studioArgs = (model, az, extra = []) => [
              "render", model, "--mode", "pt", "--res", "1600x900",
              "--spp", "64", "--az", String(az), "--el", "20", "--env", "studio_3point", ...extra,
            ];
            await captureWarm(
              "hero",
              studioArgs(rest, 32),
              rest,
              { engine: "pt", size: [1600, 900], spp: 64, az: 32, el: 20, env: "studio_3point", auto_lights: true, strict: true, pose: null },
              studioArgs(rest, 32),
            );
            await captureWarm(
              "rear",
              studioArgs(rest, 212),
              rest,
              { engine: "pt", size: [1600, 900], spp: 64, az: 212, el: 20, env: "studio_3point", auto_lights: true, strict: true, pose: null },
              studioArgs(rest, 212),
            );
            let sampledFallback = false;
            for (const pose of plan.poses) {
              const cacheArgs = studioArgs(rest, 32, ["--pose", `${pose.clip}@${pose.time}`]);
              const dest = path.join(renders, "pose-" + pose.name + ".png");
              const logFile = path.join(checks, "pose-" + pose.name + ".log");
              const reused = await cache.check("pose-" + pose.name, cacheArgs, dest, logFile, () => atomicFile(dest, async tmp => {
                const resp = await timed("render.pose-" + pose.name, () =>
                  worker.render(rest, {
                    engine: "pt", size: [1600, 900], spp: 64, az: 32, el: 20,
                    env: "studio_3point", auto_lights: true, strict: true,
                    pose: [pose.clip, pose.time], out: tmp,
                  }));
                let log;
                if (resp) {
                  log = resp.summary || "";
                  if (!resp.strict_pass || !/strict=PASS\b/.test(log)) {
                    throw Error("Jolteon strict check failed for pose-" + pose.name + ": " + log);
                  }
                } else {
                  if (!sampledFallback) {
                    await samplePoseFiles();
                    sampledFallback = true;
                  }
                  const view = await bodyView("preview/" + pose.name + ".glb", "pose-" + pose.name);
                  const result = await tool("render.pose-" + pose.name, renderer, [...studioArgs(view, 32), "--backend", "gpu", "--out", tmp]);
                  log = result.stdout + result.stderr;
                  if (!/strict=PASS\b/.test(log)) throw Error("Jolteon strict check failed for pose-" + pose.name);
                }
                await atomicFile(logFile, tmpLog => fs.writeFile(tmpLog, log + "\n"));
              }));
              if (reused) report.reused.push("pose-" + pose.name);
              report.captures.push(path.relative(dir, dest));
              const warning = comparePose(pose, cache.entries);
              if (warning) report.warnings.push(warning);
            }
          }
          if (worker.version) report.renderWorker = { version: worker.version, backend: worker.backend };
        } finally {
          await worker.close();
        }
      },
    ]);
  } catch (err) { blockers.push(err.message); }
  report.passed = !blockers.length;
  report.elapsedMs = elapsed(started);
  await json("checks/produce.json", report);
  return report;
}
