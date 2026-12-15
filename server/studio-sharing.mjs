import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { accessFor, assetScope } from "../src/utils/visibility.ts";
import { rev, failed, finished, recorded, reviewFor } from "../src/utils/projectSpace.ts";
import { readStudioCredentials, uploadStudioBundle, resolveProjectRelFile } from "./studio-bridge.mjs";

const accountOf = (c) => (c?.handle && c?.studioUrl ? c.studioUrl + "/@" + c.handle : "");
const requireThat = (ok, message, status = 409) => {
  if (!ok) throw Object.assign(new Error(message), { status });
};
const fingerprint = (p) => [p.dir, p.primaryGlbMtimeMs, p.primaryGlbSizeKb, p.pipeline?.runId];

// Only explicit review events and recorded run transitions can enqueue releases.
// Policy edits, catalog discovery, moving folders, reconnects and restarts never backfill.
export function studioSharing({
  dir,
  space,
  projects,
  broadcast,
  getOptimizedFile,
  credentials = readStudioCredentials,
}) {
  const file = path.join(dir, "studio-releases.json");
  const queue = new Map();
  const account = () => accountOf(credentials());
  const ledger = () =>
    fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { studio: {}, released: {} };
  function snapshot(state = space.read()) {
    const { studio } = ledger();
    for (const key of queue.keys()) studio[key] = { ...studio[key], pending: true };
    return { ...state, studio, studioAccount: account() };
  }
  function notify() {
    broadcast({ type: "space_changed", revision: space.read().revision });
  }
  function record(key, receipt, stamp) {
    const data = ledger();
    data.studio[key] = { ...data.studio[key], ...receipt };
    if (stamp) data.released[stamp] = true;
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(tmp, JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" });
      fs.renameSync(tmp, file);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
    notify();
  }
  function locate(id, state = snapshot()) {
    const a = space.board(state).main.find((a) => a.versions.some((v) => v.id === id));
    const p = a?.versions.find((v) => v.id === id);
    if (!a || !p || p.archived) return;
    return { a, p, rule: accessFor(state, assetScope(a)) };
  }
  function allowed(id) {
    try {
      const ctx = locate(id);
      return !!ctx && ctx.rule.visibility !== "local";
    } catch {
      return false;
    }
  }
  function checkModel(proj, p) {
    const g = proj.glbs?.[0];
    const src = g && resolveProjectRelFile(proj, g.url || g.file || g.name);
    requireThat(src && fs.realpathSync(src).startsWith(fs.realpathSync(proj.dir) + path.sep), "Model unavailable.");
    const st = fs.statSync(src);
    requireThat(
      Math.round(st.mtimeMs) === p.primaryGlbMtimeMs && Math.round((st.size / 1024) * 10) / 10 === p.primaryGlbSizeKb,
      "Model changed. Review the new version.",
    );
  }
  // Re-read the effective rule after potentially expensive optimization. A revocation,
  // account switch, changed approval or new materialization cancels an outstanding job.
  async function send(ctx, reason, request) {
    const { a, p, rule } = ctx,
      key = a.key,
      automatic = reason !== "manual";
    function validate() {
      const now = locate(p.id);
      requireThat(
        now && now.a.key === key && rev(now.p) === rev(p) && !now.p.pipeline?.active && !failed(now.p),
        "Build changed. Review the new version.",
      );
      requireThat(
        rule.visibility !== "local" && now.rule.visibility === rule.visibility,
        "Studio audience changed. Reopen sharing.",
        403,
      );
      if (automatic) {
        requireThat(
          now.rule.mode === reason && now.rule.account === rule.account && !now.rule.paused,
          "Automatic publishing paused. Connect Studio and save the rule again.",
        );
        if (reason === "approved")
          requireThat(reviewFor(now.a, now.p)?.verdict === "approved", "Approval withdrawn.");
        else requireThat(finished(now.p) && recorded(now.p), "Build is no longer complete.");
      }
    }
    validate();
    const creds = request?.creds || credentials(),
      destination = accountOf(creds);
    requireThat(destination && destination === account(), "Check your Studio connection.", 401);
    const stamp = createHash("sha256")
      .update(JSON.stringify([key, ...fingerprint(p), destination, rule.visibility]))
      .digest("hex");
    if (automatic && ledger().released[stamp]) return;
    const proj = projects().find((candidate) => candidate.id === p.id);
    requireThat(proj && proj.dir === p.dir, "Build no longer available.");
    checkModel(proj, p);
    // Stable remote identity for all iterations, isolated from unrelated same-name assets.
    const previous = ledger().studio[key]?.last;
    const slug =
      previous?.account === destination && previous.visibility === rule.visibility
        ? previous.slug
        : "asset-" + key.slice(0, 18) + "-" + rule.visibility;
    const body = request?.body || {
      slug,
      visibility: rule.visibility,
      allowDownload: false,
      allowFork: false,
      tagline: "Published from BlueDraft Companion",
    };
    const result = await uploadStudioBundle({
      proj,
      body,
      creds,
      getOptimizedFile,
      modelOnly: automatic,
      beforeSend() {
        validate();
        requireThat(account() === destination, "Studio account changed.");
        checkModel(proj, p);
      },
    });
    requireThat(
      result.project?.slug && result.project?.visibility === rule.visibility,
      "Studio did not confirm the requested visibility. Check the remote project.",
      502,
    );
    record(
      key,
      {
        last: {
          visibility: rule.visibility,
          at: Date.now(),
          revision: rev(p),
          version: result.versionNum,
          slug: result.project.slug,
          account: destination,
        },
        error: undefined,
      },
      stamp,
    );
    return result;
  }
  function schedule(ctx, reason, request) {
    const key = ctx.a.key;
    const pending = queue.get(key);
    const work = (pending || Promise.resolve())
      .catch(() => {})
      .then(() => send(ctx, reason, request))
      .catch((e) => {
        record(key, { error: String(e.message || "Studio upload failed").slice(0, 240) });
        if (request) throw e;
      })
      .finally(() => {
        if (queue.get(key) === work) {
          queue.delete(key);
          notify();
        }
      });
    queue.set(key, work);
    notify();
    return work;
  }
  function manual(request) {
    const ctx = locate(request.proj.id);
    requireThat(
      ctx && ctx.rule.visibility !== "local" && ctx.rule.visibility === request.body.visibility,
      "Publish must match the current Studio audience.",
      403,
    );
    return schedule(ctx, "manual", request);
  }
  function trigger(id, reason) {
    const ctx = locate(id);
    if (
      ctx?.rule.mode === reason &&
      ctx.rule.visibility !== "local" &&
      ctx.p.primaryGlbUrl &&
      !ctx.p.pipeline?.active &&
      !failed(ctx.p)
    )
      void schedule(ctx, reason).catch((e) => console.error("Cannot record Studio release:", e.message));
  }
  function review(cmd) {
    if (cmd.action !== "review" || cmd.verdict !== "approved") return;
    const state = space.read();
    if (!state.sharing) return;
    const a = space.board(state).main.find((a) => a.key === cmd.asset);
    const p = a?.versions.find((p) => rev(p) === cmd.revisionId);
    if (p) trigger(p.id, "approved");
  }
  let prior = new Map(projects().map((p) => [p.dir, p]));
  function observe() {
    const before = prior;
    prior = new Map(projects().map((p) => [p.dir, p]));
    for (const p of prior.values()) {
      const old = before.get(p.dir);
      if (!old || !p.pipeline?.reportedStatus || !finished(p) || !recorded(p) || !p.primaryGlbUrl) continue;
      const run = p.pipeline.runId;
      if (
        old.pipeline?.active ||
        old.pipeline?.reportedStatus === "queued" ||
        (run && run !== old.pipeline?.runId && p.primaryGlbMtimeMs > old.primaryGlbMtimeMs)
      ) {
        trigger(p.id, "completed");
      }
    }
  }
  return { account, snapshot, allowed, manual, review, observe };
}
