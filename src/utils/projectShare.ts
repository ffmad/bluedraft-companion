import { rev, version, title, reviewFor, type Asset, type SpaceProject } from "./projectSpace";
import type { ProjectSummary } from "../types";

export function approvedModels(project: SpaceProject) {
  return project.assets.flatMap((a) => {
    const build = a.versions.find(
      (p) => reviewFor(a, p)?.verdict === "approved" && !p.pipeline?.active && !p.openPins,
    );
    return build ? [{ a, build }] : [];
  });
}

// Render only selected approved models. Exclude source paths, metadata,
// reference photos, project notes and any active content.
async function preview(p: ProjectSummary) {
  const { renderBuilds } = await import("./buildPreview");
  return (await renderBuilds([p], "Studio", new AbortController().signal))[0];
}
export async function snapshot(name: string, models: { a: Asset; build: ProjectSummary }[], projectId: string) {
  const doc = document.implementation.createHTMLDocument(name);
  const add = (parent: Element, tag: string, text = "") => {
    const node = doc.createElement(tag);
    node.textContent = text;
    parent.appendChild(node);
    return node;
  };
  add(doc.head, "meta").setAttribute("charset", "utf-8");
  const policy = add(doc.head, "meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", "default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  const viewport = add(doc.head, "meta");
  viewport.setAttribute("name", "viewport");
  viewport.setAttribute("content", "width=device-width, initial-scale=1");
  add(
    doc.head,
    "style",
    "body{margin:4%;font:16px system-ui;color:#202630}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(360px,100%),1fr));gap:24px}article{break-inside:avoid}img{width:100%;max-height:55vh;object-fit:contain;background:#15181b;border-radius:15px}p{color:#535964}",
  );
  add(doc.body, "h1", name);
  add(doc.body, "p", "Bluedraft · Approved previews · " + new Date().toLocaleString());
  const main = add(doc.body, "main");
  let missing = 0;
  for (const { a, build: p } of models) {
    const article = add(main, "article");
    const src = await preview(p).catch(() => "");
    if (src) add(article, "img").setAttribute("src", src);
    else {
      missing++;
      add(article, "p", "Preview unavailable");
    }
    add(article, "h2", title(a.build));
    add(
      article,
      "p",
      [
        a.category,
        version(p),
        p.summary.tris ? p.summary.tris.toLocaleString() + " triangles" : "",
        rev(p).slice(0, 8),
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  // Do not download stale selections if a review, rebuild or transfer
  // intervened while we were rendering this sheet.
  const response = await fetch("/api/project-space?approved=" + encodeURIComponent(projectId), { cache: "no-store" });
  if (!response.ok) throw new Error("Could not verify approvals. Refresh the project and retry.");
  const verified: string[] = await response.json();
  if (!models.every(({ build }) => verified.includes(rev(build))))
    throw new Error("Approval changed. Check the current versions before exporting.");
  const href = URL.createObjectURL(
    new Blob(["<!doctype html>", doc.documentElement.outerHTML], { type: "text/html;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = href;
  link.download = (name.replace(/[^\p{L}\d_-]+/gu, "-") || "Project") + "-approved.html";
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
  return missing;
}

export async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // LAN HTTP origins often have no Clipboard API.
    const input = document.createElement("textarea");
    input.value = value;
    (document.querySelector("dialog[open]") || document.body).append(input);
    try {
      input.focus();
      input.select();
      if (!document.execCommand("copy")) throw new Error("Clipboard unavailable. Select the text to copy it.");
    } finally {
      input.remove();
    }
  }
}
