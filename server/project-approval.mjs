import { failed, problems, reviewFor, rev } from "../src/utils/projectSpace.ts";
import { catalogFor } from "./project-pins.mjs";

// Only the local project owner can attest to this exact reviewed version.
// This receipt establishes approval. It conveys no grant to reuse a design.
export function trustedApproval(space, models, id) {
  if (typeof id !== "string" || !id) return null;
  try {
    // Resolve current discovery before taking the board, so a classification
    // refresh cannot pair yesterday's project assignment with today's files.
    const live = typeof models === "function" ? models() : models;
    const board = space.board();
    let owner;
    for (const group of board.projects.values()) {
      for (const asset of group.assets) {
        if (!asset.versions.some(v => v.id === id)) continue;
        if (owner || asset.experiment || asset.build.archived) return null;
        owner = group;
      }
    }
    if (!owner) return null;
    // Never use a cached graph, a project-wide list of opaque revisions,
    // or a convention grant as evidence for an individual approval.
    const catalog = catalogFor(owner, live, { force: true });
    const row = catalog.rows.get(id);
    if (!row?.scope.complete || row.scope.invalid) return null;
    const { a, v, p } = row;
    const review = reviewFor(a, v);
    if (review?.verdict !== "approved" || !review.proof || !Number.isSafeInteger(review.at) ||
        v.pipeline?.active || v.openPins || failed(v) || !v.summary || problems(v).length ||
        p.geoReport?.passed !== true || p.texReport?.passed !== true || p.mechReport?.passed === false)
      return null;
    const pin = catalog.pin(id);
    if (p.geoReport.glb_sha256 !== pin.glb || p.texReport.glb_sha256 !== pin.glb) return null;
    const proof = catalog.proof(id);
    if (review.proof !== proof) return null;
    return { proof, at: review.at, assetKey: a.key, revision: rev(v) };
  } catch {
    // Missing, ambiguous, stale and partially written models have no receipt.
    return null;
  }
}
