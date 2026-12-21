import { policy, provenance } from "./compatibility.mjs";
export { policy, requireProject } from "./compatibility.mjs";
export interface ProjectPackage {
  engine?: string;
  minEngine?: string;
  root: string;
  revision: string;
  files: Array<{ path: string; data: string; sha256: string }>;
}
export interface Parameter {
  line: number;
  name: string;
  value: string;
  at: number;
}

export function decode(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}

// Edit only literal numbers and literal expressions in [vars], keeping
// comments, provenance, computed expressions and the remaining TOML intact.
export function parameters(source: string): Parameter[] {
  const out: Parameter[] = [];
  let inVars = false;
  source.split("\n").forEach((row, line) => {
    if (/^\s*\[/.test(row)) inVars = /^\s*\[vars\]\s*(#.*)?$/.test(row);
    if (!inVars) return;
    const m = row.match(
      /^(\s*([\w-]+)\s*=\s*(?:\{\s*expr\s*=\s*")?)([-+]?\d+(?:\.\d+)?)(?=\s*(?:"\s*[,}]|#|$))/,
    );
    if (m) out.push({ line, name: m[2], value: m[3], at: m[1].length });
  });
  return out;
}
export function changeParameter(source: string, key: string, value: string) {
  const p = parameters(source).find((x) => x.name === key);
  if (!p || !/^-?\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
    throw Error("Enter a finite decimal value for " + key);
  const rows = source.split("\n");
  const row = rows[p.line];
  rows[p.line] = row.slice(0, p.at) + value + row.slice(p.at + p.value.length);
  return rows.join("\n");
}

// A compact, editable four-leg table. Every position follows the dimensions.
export function starter(): Record<string, string> {
  const root = [
    "[meta]",
    'name="Worktable"',
    'units="mm"',
    "",
    "[vars]",
    "W=1200",
    "D=700",
    "H=740",
    "T=38",
    "",
    "[envelope]",
    'width="W"',
    'height="H"',
    'depth="D"',
    "",
    "[[parts]]",
    'id="top"',
    'size=["W","T","D"]',
    'pos=[0,"H-T/2",0]',
  ];
  for (const x of [-1, 1])
    for (const z of [-1, 1])
      root.push(
        "",
        "[[parts]]",
        'id="leg_' + (x > 0 ? "R" : "L") + (z > 0 ? "F" : "B") + '"',
        'size=[55,"H-T",55]',
        'pos=["' + x + '*(W/2-62)","(H-T)/2","' + z + '*(D/2-62)"]',
      );
  return { "main.bp.toml": root.join("\n") + "\n" };
}
export function saveFile(bytes: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(bytes);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

// A draft may need to be rescued after a concurrent edit or a disconnected
// worker. Saving its source locally must never depend on a network request.
export async function snapshot(current: ProjectPackage | null, edits: Record<string, string>, engine?: string) {
  const encoder = new TextEncoder();
  async function hash(bytes: Uint8Array) {
    const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const map = new Map((current?.files || []).map((f) => [f.path, f]));
  for (const [path, text] of Object.entries(edits)) {
    const bytes = encoder.encode(text);
    if (bytes.length > (path.endsWith(".md") ? 65536 : 2097152)) throw Error("Source file exceeds size limit");
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    map.set(path, { path, sha256: await hash(bytes), data: btoa(binary) });
  }
  // A finished GLB is evidence for exactly one source revision.
  if (current && Object.keys(edits || {}).some(key =>
      current.files.find(f=>f.path===key)?.sha256 !== map.get(key)?.sha256)) {
    for (const key of map.keys()) if (key.startsWith("presentation/finish-")) map.delete(key);
  }
  const files = Array.from(map.values()).sort((a, b) => (a.path < b.path ? -1 : 1));
  const root = current?.root || "main.bp.toml";
  if (
    !map.has(root) ||
    files.length > 512 ||
    new Set(files.map((f) => f.path.toLowerCase())).size !== files.length
  )
    throw Error("Check the root and file names before saving");
  if (
    files.reduce(
      (n, f) => n + (f.data.length / 4) * 3 - (f.data.endsWith("==") ? 2 : f.data.endsWith("=") ? 1 : 0),
      0,
    ) >
    32 * 1024 * 1024
  )
    throw Error("Project exceeds 32 MiB of source files");
  const revision = await hash(
    encoder.encode(
      "bluedraft.project/1\n" + root + "\n" + files.map((f) => f.path + "\t" + f.sha256 + "\n").join(""),
    ),
  );
  return {
    format: "bluedraft.project",
    version: policy.projectFormat,
    ...provenance(current, engine, revision !== current?.revision),
    root,
    revision,
    files,
  };
}
