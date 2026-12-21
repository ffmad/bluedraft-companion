// Offline correction tool. Data stays in a private page until an explicit
// download. Export only the cells a person marked. Never approve guesses.
import { readFileSync } from "node:fs";

import { starterLibrary } from "@bluedraft/brain/library.mjs";

// One-way transfer. The editor receives public vocabulary, never the
// reverse. No private label is sent into a library search or pack.
export function teachingVocabulary(release = starterLibrary()) {
  const { entries, withdrawn } = release.snapshot;
  return entries
    .filter(
      (e) => e.kind === "component" && e.version === 1 && e.fields?.signals && !withdrawn.includes(e.id),
    )
    .map((e) => ({
      id: e.id,
      title: e.title,
      domain: e.fields.domain,
      cue: e.fields.cue,
      reject: e.fields.reject,
      roles: [...new Set(e.fields.signals.split(/[| ]/))].filter(
        (role) => role !== "background" && /^[a-z][a-z0-9_-]{0,47}$/.test(role),
      ),
    }))
    .filter((e) => e.roles.length);
}

export function editor(data) {
  const html = readFileSync(new URL("./component-editor.html", import.meta.url), "utf8");
  return html.replace("__BD_LOCAL__", () =>
    JSON.stringify({ ...data, vocabulary: teachingVocabulary() })
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll("&", "\\u0026"),
  );
}
