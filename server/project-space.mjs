import { scopeKey, validRule } from "../src/utils/visibility.ts";
import fs from "node:fs";
import { catalogFor, digest, domain } from "./project-pins.mjs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  buildSpace,
  emptySpace,
  rev,
  version,
  title,
  failed,
  resolveLink,
  problems,
} from "../src/utils/projectSpace.ts";

const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

// Evidence, never a folder name alone. Never walk above the discovery root.
export function outputHint(dir, files, hasAuthoring, parentHint, read) {
  if (hasAuthoring || files.some((f) => /^(bluedraft\.meta|iteration|review_notes)\.json$/.test(f))) return;
  const folder = path.basename(dir);
  if (files.includes("report.json") && files.includes("plan.json")) {
    const report = read(path.join(dir, "report.json"));
    if (
      Array.isArray(report?.trials) &&
      (typeof report.target_passed === "boolean" || ("selected" in report && "renderer" in report))
    ) {
      return {
        outputReason: "Optimization run",
        benchmark: {
          targetPassed: report.target_passed ?? null,
          trials: report.trials.length,
          triangles: Number(report.selected_triangles || report.trials[report.selected]?.drawn_triangles) || null,
          ms: Number(report.elapsed_ms) || null,
        },
      };
    }
  }
  if (parentHint?.benchmark && /^(reference|v\d+)$/.test(folder))
    return { outputReason: folder === "reference" ? "Reference renders" : "Optimization trial" };
  if (/^(checks|qa)$/i.test(folder) && files.some((f) => /^(browser|gltf|produce|integrity|variant)\.json$/.test(f)))
    return { outputReason: "Verification output" };
  if (parentHint?.outputReason === "Verification output" && files.includes("production.json"))
    return { outputReason: "Verification preview" };
  if (folder === "poses" && files.includes("files.json") && files.some((f) => /^view-\d+\.glb$/.test(f)))
    return { outputReason: "Sampled poses" };
  if (files.includes("metrics.json") && files.includes("compare.html"))
    return { outputReason: "Comparison study", study: true };
}

// A build fingerprint is a change detector, not a content guarantee. It binds
// a vote to one materialization, including its verification results.
export function spaceMetadata(p) {
  const root = p.historyRoot || p.dir;
  const key =
    p.hasIterations && p.iteration && !p.historyRoot && !p.iteration.originalId
      ? path.join(path.dirname(root), p.iteration.projectId)
      : root;
  const open = Array.isArray(p.reviews) ? p.reviews.filter((r) => r && !r.resolved) : [];
  return {
    assetKey: hash(key),
    buildRevision: hash(
      p.dir,
      p.iteration?.sourceRevision,
      p.primaryGlbMtimeMs,
      p.primaryGlbSizeKb,
      p.updatedAtMs,
      p.pipeline?.runId,
      p.pipeline?.status,
      p.summary,
      open.map((r) => r.id),
    ),
    openPins: open.length,
    ...p.outputHint,
  };
}
function check(ok, message, code = 400) {
  if (!ok) throw Object.assign(new Error(message), { status: code });
}
function str(value, max = 120, required = false) {
  check(
    typeof value === "string" && value.length <= max && (!required || value.trim()),
    "Check the text length and required fields.",
  );
  return value.trim();
}
function category(value) {
  const parts = str(value, 180, true)
    .split("/")
    .map((p) => p.trim());
  check(
    parts.length <= 8 && parts.every((x) => x && x !== "." && x !== ".."),
    "Choose up to eight non-empty category levels.",
  );
  return parts.join("/");
}
function apply(state, board, cmd, account, models) {
  const findGroup = (id) => {
    const project = board.projects.get(id);
    check(project, "Project no longer available.", 409);
    return project;
  };
  const findAsset = (key) => {
    const asset = board.main.find((a) => a.key === key) || board.experiments.find((a) => a.key === key);
    check(asset, "Asset no longer available.", 409);
    return asset;
  };
  const findBuild = (asset) => {
    const p = asset.versions.find((p) => rev(p) === cmd.revisionId);
    check(p, "This build changed. Reopen it before continuing.", 409);
    return p;
  };
  // Remember the destination even if its last native member subsequently moves.
  function retain(id) {
    const g = findGroup(id);
    return (state.projects[id] ??= { name: g.name });
  }
  switch (cmd.action) {
    case "create": {
      const name = str(cmd.name, 90, true);
      check(!board.groups.some((g) => g.name.toLowerCase() === name.toLowerCase()), "This project already exists.");
      const id = "project-" + randomUUID();
      state.projects[id] = { name };
      return id;
    }
    case "edit": {
      const g = retain(cmd.project);
      if ("name" in cmd) g.name = str(cmd.name, 90, true);
      if ("pinned" in cmd) g.pinned = cmd.pinned === true;
      if ("coverKey" in cmd) {
        check(
          findGroup(cmd.project).assets.some((a) => a.key === cmd.coverKey),
          "Choose a project asset.",
        );
        g.coverKey = cmd.coverKey;
      }
      if ("instructions" in cmd) g.instructions = str(cmd.instructions, 6000);
      if ("budget" in cmd) g.budget = str(cmd.budget, 500);
      if ("owner" in cmd) g.owner = str(cmd.owner);
      break;
    }
    case "sharing": {
      const group = findGroup(cmd.project);
      if (cmd.asset !== undefined) {
        const a = findAsset(cmd.asset);
        check(
          !a.experiment && a.project === group.id && a.category === cmd.folder,
          "Asset moved. Reopen its sharing settings.",
          409,
        );
      } else if (cmd.folder !== undefined) {
        check(
          typeof cmd.folder === "string" &&
            cmd.folder &&
            group.assets.some((a) => a.category === cmd.folder || a.category.startsWith(cmd.folder + "/")),
          "Folder no longer available.",
          409,
        );
      }
      const key = scopeKey(cmd);
      if (cmd.rule === null) {
        if (state.sharing) delete state.sharing[key];
      } else {
        check(validRule(cmd.rule), "Choose a valid Studio audience and publishing schedule.");
        const { visibility, mode } = cmd.rule;
        if (mode !== "manual" && cmd.expectedAccount !== undefined)
          check(cmd.expectedAccount === (account || ""), "Studio account changed. Reopen sharing.", 409);
        (state.sharing ??= {})[key] = { visibility, mode, ...(mode !== "manual" && account ? { account } : {}) };
      }
      break;
    }
    case "assign": {
      const a = findAsset(cmd.asset);
      check(!a.experiment && a.project === cmd.project, "Select a visible project asset.");
      state.assignments ??= {};
      if (cmd.clear === true) delete state.assignments[a.key];
      else
        state.assignments[a.key] = {
          project: a.project,
          owner: str(cmd.owner, 120, true),
          task: str(cmd.task, 500, true),
          done: cmd.done === true,
        };
      break;
    }
    case "file": {
      check(Array.isArray(cmd.assets) && cmd.assets.length && cmd.assets.length <= 5000, "Select assets to file.");
      if (cmd.project) retain(cmd.project);
      for (const k of cmd.assets) {
        const a = findAsset(k);
        const dest = (state.filing[k] ??= {});
        if(cmd.reset||cmd.experiment||cmd.project&&cmd.project!==a.project||
            cmd.category!==undefined&&cmd.category!==a.category){
          const grants=state.projects[a.project]?.conventionGrants;
          if(grants)for(const [key,value] of Object.entries(grants))if(value.asset===a.key)delete grants[key];
        }
        if ((cmd.project && cmd.project !== a.project) || cmd.reset || cmd.experiment) {
          check(!a.assignment || a.assignment.done, "Finish or clear this assignment before moving it.");
          if (state.assignments) delete state.assignments[k];
        }
        if (cmd.project) {
          dest.project = cmd.project;
          if (cmd.category !== undefined) dest.category = category(cmd.category);
          state.links = state.links.filter((l) => l.source !== k || l.project !== cmd.project);
        }
        if (typeof cmd.experiment === "boolean") {
          if (cmd.experiment) {
            check(
              !a.versions.some((v) => v.pipeline?.active) &&
                !a.build.pinned &&
                !a.build.published &&
                !state.links.some((l) => l.source === k),
              "Running, pinned, published or shared assets must stay visible.",
            );
          }
          dest.experiment = cmd.experiment;
        }
        if (cmd.reset === true) delete state.filing[k];
      }
      break;
    }
    case "scene-limits":
    case "convention": {
      const group=findGroup(cmd.project), asset=findAsset(cmd.asset), build=findBuild(asset);
      check(models && !asset.experiment && asset.project===group.id && build.id===cmd.model,"Select a current project version.",409);
      const info=retain(group.id);
      const key=digest([asset.key,build.id]);
      if(cmd.action==="convention" && cmd.enabled===false){
        // A broken or missing file never prevents withdrawing a valid grant.
        if(info.conventionGrants)delete info.conventionGrants[key];
        break;
      }
      const catalog=catalogFor(group,models(),{force:true});
      const scope=catalog.rows.get(build.id)?.scope;
      check(scope?.complete && !scope.invalid,"Specify a single production scope for this model.");
      const proof=catalog.proof(build.id);
      check(proof===cmd.proof,"The model, assembly or project scope changed. Refresh before confirming.",409);
      if(cmd.action==="scene-limits"){
        check(cmd.limits && typeof cmd.limits==="object" && !Array.isArray(cmd.limits),"Choose scene limits.");
        const limits={};
        for(const [field,value] of Object.entries(cmd.limits)){
          check(["tris","draws","vram","lod1","lod2"].includes(field) &&
            Number.isFinite(value) && value>0 && value<=1e10 && (field==="vram"||Number.isSafeInteger(value)),
            "Scene budgets must be positive numbers. Only texture memory allows fractions.");
          limits[field]=value;
        }
        const scopeKey=digest(domain(scope));
        if(Object.keys(limits).length)(info.sceneLimits??={})[scopeKey]=limits;
        else if(info.sceneLimits)delete info.sceneLimits[scopeKey];
        break;
      }
      const review=asset.decisions.find(d=>d.revision===rev(build));
      const pin=catalog.pin(build.id), {p}=catalog.rows.get(build.id);
      check(cmd.enabled===true && review?.verdict==="approved" && review.proof===proof &&
        !failed(build) && !build.openPins && !!build.summary && !problems(build).length &&
        p.geoReport?.passed===true && p.texReport?.passed===true && p.mechReport?.passed!==false &&
        [p.geoReport,p.texReport].every(r=>r.glb_sha256===pin.glb),
        "Approve this exact verified model and its dependencies before using it for conventions.",409);
      (info.conventionGrants??={})[key]={authority:randomUUID(),model:build.id,asset:asset.key,
        proof,scope,category:asset.category,approved:review.at,at:Date.now()};
      break;
    }
    case "review": {
      const a = findAsset(cmd.asset),
        p = findBuild(a);
      check(
        !a.experiment && !p.pipeline?.active && ["approved", "changes", "pending"].includes(cmd.verdict),
        "Select a completed or inactive asset.",
      );
      if (cmd.verdict === "approved") {
        check(
          !failed(p) && !p.openPins && !!p.primaryGlbUrl,
          "Resolve failed builds and open pins before approving a model.",
        );
      }
      const review = {
        revision: rev(p),
        verdict: cmd.verdict,
        at: Date.now(),
        note: str(cmd.note, 2000, cmd.verdict === "changes"),
        actor: str(cmd.actor, 80, true),
      };
      // Opaque view revisions remain valid for historical review and sharing.
      // Conventions require a separate, byte-bound approval and explicit grant.
      if(models && cmd.verdict==="approved"){
        try { review.proof=catalogFor(findGroup(a.project),models(),{force:true}).proof(p.id); }
        catch { /* A vote on an unverified build is never a convention source. */ }
      }
      const grants=state.projects[a.project]?.conventionGrants;
      if(grants) delete grants[digest([a.key,p.id])];
      (state.decisions[a.key] ??= []).unshift(review);
      break;
    }
    case "link": {
      const a = findAsset(cmd.asset),
        p = findBuild(a);
      check(
        !a.experiment && !p.pipeline?.active && cmd.project !== a.project,
        "Select another project and a stable source.",
      );
      retain(cmd.project);
      state.links = state.links.filter((l) => l.source !== a.key || l.project !== cmd.project);
      state.links.push({
        project: cmd.project,
        source: a.key,
        revision: rev(p),
        title: title(a.build),
        version: version(p),
      });
      break;
    }
    case "unlink":
      findGroup(cmd.project);
      state.links = state.links.filter((l) => l.source !== cmd.asset || l.project !== cmd.project);
      break;
    default:
      check(false, "Unknown project action.");
  }
}

function briefing(board, id, scope) {
  if (!id)
    return {
      projects: board.groups.flatMap(g => {
        if (!scope || scope==="all") return [{id:g.id,name:g.name,assets:g.assets.length,running:g.running}];
        const assets=g.assets.filter(a=>a.build?.workspace===scope && !a.build.archived && !a.build.iteration?.archived);
        return assets.length ? [{id:g.id,name:g.name,assets:assets.length,
          running:assets.filter(a=>a.build.pipeline?.active).length}] : [];
      }),
    };
  const p = board.projects.get(id);
  const members=scope ? board.assets.filter(a=>a.project===id) : [];
  const belongs=members.some(a=>(a.build.workspace||"local")===scope);
  // A folder can disappear when its last item is archived. Keep scoped
  // lessons manageable without returning a single archived asset.
  if(!p && belongs)return {id,assets:[],dependencies:[]};
  check(p, "Project not found.", 404);
  // A project may contain assets from several workspaces. A pinned link is
  // permission to compare a build inside the requested workspace only. It
  // must never establish membership in another workspace on its own.
  const visible = b => !scope || (b && (b.workspace || "local") === scope &&
    !b.archived && !b.iteration?.archived);
  const assets = p.assets.filter(a => visible(a.build));
  const known = !scope || scope === "live" || board.projects.has("ws-" + scope) ||
    board.assets.some(a=>a.build.workspace===scope);
  if (scope) check(belongs || id === "ws-" + scope ||
    (!members.length && known && (id.startsWith("project-") || (!id.startsWith("ws-") && scope === "live"))),
    "Unknown project in this workspace.", 404);
  return {
    id,
    name: p.name,
    owner: p.owner || "",
    instructions: p.instructions || "",
    budget: p.budget || "",
    assets: assets.map((a) => ({
      title: title(a.build),
      category: a.category,
      id: a.build.id,
      // Earlier versions can be an explicitly chosen input. They are not
      // new candidates or additional corroboration for their successor.
      ...(scope ? {versions:a.versions.filter(visible).map(v=>v.id)} : {}),
      version: version(a.build),
      revision: rev(a.build),
      assignment: a.assignment || null,
      review: a.review || null,
      needsReview: a.issue,
      checksFailed: problems(a.build),
      priorDecisions: a.decisions.filter((d) => d !== a.review).slice(0, 5),
      running: a.versions
        .filter((v) => visible(v) && v.pipeline?.active)
        .map((v) => ({ id: v.id, producer: v.pipeline.producer, stage: v.pipeline.phase, task: v.pipeline.task })),
    })),
    dependencies: p.links.flatMap((l) => {
      const { pinned, status } = resolveLink(board, l);
      return visible(pinned) ? [{ title: l.title, version: l.version, revision: l.revision, status, id: pinned?.id }] : [];
    }),
  };
}

// All edits use one local snapshot and optimistic concurrency. No generated
// project, source, archived iteration or Git folder is ever changed here.
export function projectSpace(dir, catalog, models, catalogEpoch) {
  let last;
  const file = path.join(dir, "project-space.json");
  function read() {
    if (!fs.existsSync(file)) return emptySpace();
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    check(
      data.format === 1 && data.state && Number.isSafeInteger(data.state.revision),
      "Invalid Bluedraft project state.",
      500,
    );
    return data.state;
  }
  const view = (state) => {
    const { projects, iterations, workspaces } = catalog();
    return buildSpace(projects, [...projects.filter((p) => !p.series), ...iterations], workspaces, state);
  };
  function write(command, account) {
    check(command && typeof command === "object", "Expected a project action.");
    const state = read();
    check(command.revision === state.revision, "Projects changed in another session. Refresh and retry.", 409);
    const created = apply(state, view(state), command, account, models);
    state.revision++;
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(tmp, JSON.stringify({ format: 1, state }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      fs.renameSync(tmp, file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    return { state, created };
  }
  function approved(id) {
    const project = view(read()).projects.get(id);
    check(project, "Project not found.", 404);
    return project.assets.flatMap((a) =>
      a.versions
        .filter(
          (p) =>
            !p.pipeline?.active &&
            !p.openPins &&
            a.decisions.find((d) => d.revision === rev(p))?.verdict === "approved",
        )
        .map(rev),
    );
  }
  // The discovery epoch changes on catalog refresh. External project edits
  // are visible through the atomically replaced state file's inode/ctime.
  function board(state) {
    if(state || !catalogEpoch)return view(state??read());
    const st=fs.statSync(file,{bigint:true,throwIfNoEntry:false});
    const stamp=[catalogEpoch(),st?.dev,st?.ino,st?.ctimeNs,st?.size].join("/");
    if(last?.stamp!==stamp)last={stamp,value:view(read())};
    return last.value;
  }
  return {read,write,board,approved,brief:(id,scope)=>briefing(board(),id,scope)};
}
