// A static report for the local owner. No server, network, frame paths,
// database handle or exported training vectors. Library links carry only
// the public identifier, never the user's selection or private role name.
import fs from "node:fs/promises";
import path from "node:path";
import { starterLibrary, libraryPage } from "@bluedraft/brain/library.mjs";
import { editor } from "./component-editor.mjs";
import { digest } from "./component-depth.mjs";

// Only the contributing roles count. Support cannot come from background,
// a repeated region, a single teaching photo or boilerplate in a body.
// Ranking sees anonymous part labels and the data-only release. Suggestions
// are local links. They never change the capture or become new lessons.
export function candidates(receipt, release = starterLibrary()) {
  const roles = new Map();
  const normalize = (role) => role.replaceAll("-", "_");
  const visible = new Set();
  for (const { role, triangles, pixels } of receipt.groups) {
    if (
      !role ||
      receipt.roleEvidence?.[role]?.status !== "inferred" ||
      receipt.support[role] < 2 ||
      triangles < 8 ||
      pixels < receipt.width * receipt.height * 0.002
    )
      continue;
    const label = normalize(receipt.roles[role]);
    if (roles.has(label) && roles.get(label) !== role) roles.set(label, null);
    else roles.set(label, role);
    visible.add(role);
  }
  if (roles.size < 2) return [];
  const eligible = [];
  for (const e of release.snapshot.entries) {
    if (
      e.kind !== "component" ||
      e.version !== 1 ||
      !e.fields.signals ||
      release.snapshot.withdrawn.includes(e.id)
    )
      continue;
    const alternatives = e.fields.signals.split("|").map((x) => x.split(" ").map(normalize));
    for (const words of alternatives) {
      const sources = words.map((label) => roles.get(label));
      if (!sources.every(Boolean) || new Set(sources).size !== words.length) continue;
      for (const role of sources) {
        eligible.push({
          role,
          id: e.id,
          title: e.title,
          signals: words,
          check: e.fields.cue,
          avoid: e.fields.reject,
          next: e.fields.next,
        });
      }
    }
  }
  const ranked = eligible.sort(
    (a, b) => b.signals.length - a.signals.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const results = [];
  for (const slot of visible) {
    const seen = new Set();
    for (const row of ranked) {
      if (slot !== row.role || seen.has(row.id) || seen.size >= 3) continue;
      seen.add(row.id);
      results.push(row);
    }
  }
  return results;
}

export async function writeStudy(dir, receipt, page, mesh) {
  if (
    digest(mesh) !== receipt.regions ||
    page.template.source !== receipt.photo ||
    page.template.book !== receipt.revision
  )
    throw Error("Mismatched region evidence");
  const release = starterLibrary();
  const data = {
    receipt,
    photo: page.photo,
    asset: mesh.toString("base64"),
    advice: candidates(receipt, release),
    library: release.digest,
  };
  const packed = JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
  const html = await fs.readFile(new URL("./component-study.html", import.meta.url), "utf8");
  const files = [
    ["library.html", libraryPage(release.snapshot)],
    ["mark.html", editor(page)],
    ["review.html", html.replace("__STUDY__", () => packed)],
  ];
  for (const [file, text] of files)
    await fs.writeFile(path.join(dir, file), text, { mode: 0o600, flag: "wx" });
  return { review: path.join(dir, "review.html"), library: release.digest, private: true };
}
