// Only explicit assembly separators convey hierarchy. Similar names are
// searchable together but never turn into an invented parent or joint.
export const partLabel = (value: string) =>
  value
    .split("__")
    .at(-1)!
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/^./, (s) => s.toUpperCase());
export const under = (path: string, parent: string) => !parent || path === parent || path.startsWith(parent + "__");
export function branches(paths: string[]) {
  const out = new Map<string, number>();
  for (const path of paths) {
    const bits = path.split("__");
    for (let i = 1; i <= bits.length; i++) {
      const key = bits.slice(0, i).join("__");
      if (key) out.set(key, (out.get(key) || 0) + 1);
    }
  }
  return Array.from(out, ([path, count]) => ({
    path,
    count,
    label: partLabel(path),
    parent: path.split("__").slice(0, -1).join("__"),
  })).sort(
    (a, b) =>
      Number(b.count > 1) - Number(a.count > 1) || a.path.localeCompare(b.path, undefined, { numeric: true }),
  );
}
export function nextBranch(value: string, scope: string) {
  if (!under(value, scope)) return "";
  const level = scope ? scope.split("__").length : 0;
  return value
    .split("__")
    .slice(0, level + 1)
    .join("__");
}
export function filterBranches(nodes: ReturnType<typeof branches>, scope: string, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return nodes.filter((b) => {
    if (!under(b.path, scope) || b.path === scope) return false;
    if (!terms.length) return b.parent === scope;
    const words = b.path.toLowerCase().replace(/[_-]+/g, " ");
    return terms.every((w) => words.includes(w));
  });
}
