// Reassemble the published example by shopping for four individual models.
// Run with "node examples/paris-explore.mjs <project-id>".
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { kitchen, session } from "./paris-loft.mjs";

const tablePart = (id) => /^(tabletop|leg_\d+|rail_\d+)$/.test(id);
export const parisModels = [
  ["Paris loft kitchen", "room", "paris-loft-kitchen"],
  ["oak table", "table", "oak-table"],
  ["espresso machine", "coffee", "espresso-bd03"],
  ["rangefinder camera", "camera", "rangefinder-m35"],
  ["ginger tabby cat", "cat", "paris-loft-cat"],
];

// A continuous parquet support spans all boards. Zero the table's feet
// at the origin and move its plan centre to (0,0) for independent use.
export function parisParts() {
  const parts = kitchen();
  return {
    room: [
      { id: "floor", baseMm: 0, sizeMm: [4800, 32, 3780], finish: "parquet", color: "#dfb288" },
      ...parts.filter(
        (i) => !i.asset && !tablePart(i.id) && !i.id.startsWith("parquet_") && !i.id.startsWith("stool"),
      ),
    ],
    table: parts
      .filter((i) => tablePart(i.id))
      .map((i) => ({ ...i, baseMm: i.baseMm - 32, positionMm: [i.positionMm[0], i.positionMm[1] - 345] })),
    scene: [
      { id: "kitchen", asset: "room", positionMm: [0, -40] },
      { id: "oak", asset: "table", support: "kitchen", positionMm: [0, 260], marginMm: 250 },
      { id: "cat", asset: "cat", support: "kitchen", positionMm: [-1360, 560], rotationDeg: 38 },
      ...parts.filter((i) => i.id.startsWith("stool")),
      ...parts.filter((i) => i.asset).map((i) => ({ ...i, support: "oak" })),
    ],
  };
}

export async function assembleParis(call, project) {
  let expectedRevision;
  for (const [query, alias, slug] of parisModels) {
    const results = await call("studio_search", { query, kind: "model", reusable: true });
    const match = results.models.find((m) => m.slug === slug);
    if (!match) throw Error("Missing catalog model " + slug);
    const { sha256, revision } = await call("studio_inspect", { slug, revision: match.revision });
    const imported = await call("studio_import", {
      project,
      slug,
      alias,
      revision,
      sha256,
      expectedRevision,
    });
    expectedRevision = imported.revision;
  }
  const placed = await call("project_place", { project, items: parisParts().scene, expectedRevision });
  if (!placed.saved) throw Error(JSON.stringify(placed.issues));
  const checked = await call("project_validate", { project, expectedRevision: placed.revision });
  if (!checked.valid) throw Error(JSON.stringify(checked.issues));
  return call("project_preview", { project, expectedRevision: checked.revision });
}

if (resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const result = await session((call) => assembleParis(call, process.argv[2] || "paris-explore"));
  console.log(JSON.stringify(result, null, 2));
}
