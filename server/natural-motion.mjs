import { readNativeRig, animatedMotionCopy } from "./motion-copy.mjs";
import fs from "node:fs";
import { projectSnapshot, digest } from "./brain-authority.mjs";
import { localFile } from "./agent-source.mjs";
import { observeMotion } from "../packages/simulation/videoMotion.ts";
import { passiveMechanism, normalExample } from "../packages/simulation/naturalMotion.ts";
import { standards } from "../packages/simulation/response.ts";

function requireState(ok, reason = "Reopen Motion to review the current model.") {
  if (!ok) throw Object.assign(Error(reason), { status: 409 });
}
const match = (a, b) => ["workspace", "projectId", "assetId", "edition", "branch"].every((k) => a[k] === b[k]);
const identityFor = (owner) => ({
  workspace: owner.scope,
  projectId: owner.spaceProject,
  assetId: owner.assetId,
  edition: owner.edition || "default",
  branch: owner.branch || "main",
});
const refFile = /^ref_(hero|[2-9]|1[0-6])\.(jpe?g|png|webp)$/i;
function referenceKey(dir) {
  try {
    const file = localFile(dir, "reference-intent.json");
    if (!fs.existsSync(file) || fs.statSync(file).size > 128 * 1024) return null;
    const intent = JSON.parse(fs.readFileSync(file, "utf8"));
    if (intent.designScope?.motion === "fixed" || intent.designScope?.photoTarget === "style") return null;
    const views = intent.references;
    if (!Array.isArray(views) || !views.length || views.length > 4) return null;
    let bytes = 0;
    return digest(
      views.map((v) => {
        requireState(typeof v.file === "string" && refFile.test(v.file));
        const ref = localFile(dir, "refs/" + v.file);
        bytes += fs.statSync(ref).size;
        requireState(bytes <= 16 * 1024 * 1024);
        return [v.file, digest(fs.readFileSync(ref))];
      }),
    );
  } catch {
    return null;
  }
}
function snapshot(p) {
  const s = projectSnapshot(p);
  requireState(
    s.glb.length >= 20 &&
      s.glb.toString("ascii", 0, 4) === "glTF" &&
      s.glb.readUInt32LE(4) === 2 &&
      s.glb.readUInt32LE(8) === s.glb.length,
  );
  const refHash = referenceKey(p.dir);
  return { glb: s.glb, revision: digest([s.revision, refHash]), blueprint: s.blueprint, refHash };
}

// Only the local studio can bind an observation to files, select examples and
// commit feedback. The client never supplies a material, rate, match or score.
export function createNaturalMotion({ brain, ownerFor, find, assetFor }) {
  function context(id) {
    const owner = ownerFor(id);
    if (!owner?.spaceProject || !owner.assetId || !brain.partMemory?.isEnabled(owner)) return null;
    return { identity: identityFor(owner), generation: owner.generation };
  }
  function observe(p, raw) {
    const ctx = context(p.id);
    if (!ctx) return null;
    const refHash = referenceKey(p.dir);
    if (!refHash) return null;
    const observation = observeMotion(raw);
    if (!observation) return null;
    brain.physical.examples.observe({ ...ctx, refHash, observation });
    return observation.domain === "slide" ? { seconds: observation.seconds } : { cycles: observation.cycles };
  }
  function hint(id) {
    const ctx = context(id);
    if (!ctx) return null;
    const refHash = referenceKey(find(id).dir);
    const item = refHash && brain.physical.examples.reference({ ...ctx, refHash });
    if (!item) return null;
    // A coarse, explicitly shared cue from this clip only. Never disclose
    // historical choices, owner metadata, images or the private path samples.
    if (item.domain === "slide")
      return (
        "One item moves horizontally in about " +
        item.seconds.toFixed(2) +
        " seconds. If the reference actually shows a sliding part, use a horizontal slide joint with an end stop at rest and a safe travel limit. Do not infer scale or invent a mechanism."
      );
    return (
      "The reference shows a repeated swing about every " +
      item.period.toFixed(2) +
      " seconds. If the object actually hangs freely, give its moving pieces one horizontal hinge with a real high pivot, rest at 0 and safe travel to both sides. Preserve fixed parts. Do not invent motion or infer exact dimensions from the video."
    );
  }
  function resolve(id) {
    const ctx = context(id),
      p = find(id);
    if (!ctx || !p || p.pipeline?.active) return null;
    const { blueprint, revision, refHash, glb } = snapshot(p);
    const mechanism = passiveMechanism(blueprint);
    if (!mechanism) return null;
    const { identity, generation } = ctx;
    const memory = brain.physical;
    const { domain, sizeMm, construction } = mechanism;
    let remaining = 8;
    const state = memory.examples.recall({
      identity,
      mechanism,
      revision,
      refHash,
      canReadOrigin(origin, stamp) {
        // Fail closed on missing/archived, moved, changed or paused sources.
        if (--remaining < 0) return false;
        // The project board contains summaries. Reopen the actual asset before
        // checking its primary GLB, current blueprint and reference bindings.
        const asset = assetFor(origin.assetId);
        const source = asset && find(asset.id);
        if (!source || source.archived || source.pipeline?.active) return false;
        const scope = context(source.id);
        if (!scope || !match(scope.identity, origin)) return false;
        try {
          return snapshot(source).revision === stamp;
        } catch {
          return false;
        }
      },
    });
    const { choice, ignored, localId } = state;
    const video = state.video ?? choice?.video;
    const features =
      domain === "swing" ? { mount: "pivot", lengthMm: sizeMm } : { contact: construction, travelMm: sizeMm };
    const measured = ignored || video ? null : memory.recall({ identity, domain, features, limit: 1, requireDiagnosis: true }).matched[0];
    const clipParams =
      video?.domain === "slide"
        ? { seconds: video.seconds, curve: video.curve }
        : video
          ? { damping: video.damping }
          : null;
    const params = { ...standards[domain], ...(clipParams ?? measured?.params) };
    const basis = ignored ? "ignored" : (choice?.scope ?? (video ? "video" : measured ? "measured" : "standard"));
    const example = choice
      ? { fraction: choice.fraction, correction: choice.correction, gesture: choice.gesture }
      : video?.domain === "slide"
        ? { ...normalExample, fraction: 1 }
        : normalExample;
    const version = digest([identity, generation, revision, mechanism, state, measured?.id, params]);
    let rig = null;
    try {
      rig = readNativeRig(glb, blueprint, mechanism);
    } catch {
      /* Still allow preview for other GLB layouts. */
    }
    const view = {
      projectBound: choice?.linkScope === "project",
      canExport: !!rig,
      mechanism,
      version,
      basis,
      params,
      example,
      fromVideo: !!video,
      cycles: video?.cycles,
      owned: !!choice?.own,
      sourceGesture: !!choice?.gesture,
      canForget: !!localId,
      canRemoveVideo: !!state.video,
      canDismiss: !localId && basis !== "standard",
    };
    return { view, refHash, ctx, state, revision, rig };
  }
  function act(action, b) {
    requireState(
      b &&
        typeof b.projectId === "string" &&
        b.projectId.length <= 180 &&
        Object.keys(b).every((k) =>
          ["projectId", "version", "scope", "gesture", "correction", "consent"].includes(k),
        ),
    );
    const current = resolve(b.projectId);
    if (action === "read") return { motion: current?.view ?? null };
    requireState(current && current.view.version === b.version && b.consent === true);
    const { view, ctx, state, revision, refHash } = current;
    const { mechanism } = view;
    const memory = brain.physical.examples;
    if (action === "download") {
      requireState(
        current.rig &&
          Number.isInteger(b.correction) &&
          Math.abs(b.correction) <= 3 &&
          Number.isFinite(b.gesture) &&
          Math.abs(b.gesture) >= 0.04 &&
          Math.abs(b.gesture) <= 1 &&
          (mechanism.domain === "swing" || b.gesture > 0),
      );
      return animatedMotionCopy(current.rig, view, { correction: b.correction, fraction: b.gesture, gesture: true });
    }
    if (action === "forget" || action === "remove-video") {
      const clip = action === "remove-video";
      memory.forget({ ...ctx, kind: clip ? "video" : "choice", id: clip ? state.video?.id : state.localId });
    } else {
      requireState(action === "remember" || action === "dismiss");
      if (action === "dismiss") requireState(view.canDismiss);
      else requireState(["personal", "project", "local"].includes(b.scope));
      const gesture = b.gesture;
      if (gesture !== undefined)
        requireState(
          Number.isFinite(gesture) &&
            Math.abs(gesture) >= 0.04 &&
            Math.abs(gesture) <= 1 &&
            (mechanism.domain === "swing" || gesture > 0),
          "Move the part within its travel.",
        );
      const prior = state.choice?.own ? state.choice : null;
      const example = {
        fraction: gesture ?? prior?.fraction ?? view.example.fraction,
        gesture: gesture !== undefined || !!prior?.gesture,
        correction: b.correction ?? prior?.correction ?? 0,
        recordingId: state.video?.id,
        parentId: !state.video && state.choice?.video ? (state.choice.parentId ?? state.choice.id) : undefined,
      };
      memory.remember({
        ...ctx,
        revision,
        mechanism,
        expectedId: state.localId,
        refHash,
        example,
        scope: action === "dismiss" ? "ignore" : b.scope,
        consent: true,
      });
    }
    return { motion: resolve(b.projectId)?.view ?? null };
  }
  return {
    observe,
    hint,
    act,
    clear(owner, whole = false) {
      if (owner?.spaceProject)
        brain.physical.examples.clear(identityFor({ ...owner, assetId: owner.assetId || "project" }), whole);
    },
  };
}
