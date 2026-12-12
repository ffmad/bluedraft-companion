import type { BrainPage } from "../types";
export type Vertex = { id: string; title: string; page?: BrainPage; x: number; y: number; links: Set<string> };
// The icon conveys type. Keep the distinguishing part of a long title visible at map scale.
export function graphLabel(title: string) {
  return (
    title
      .replace(/^(?:(?:Material|Mechanism) Pattern|Defect Lesson|Product Architecture|Mechanical Standard):\s*/i, "")
      .replaceAll("_", " ") || title
  );
}
export function noteGraph(pages: BrainPage[], focus?: string) {
  const nodes = new Map<string, Vertex>();
  function ensure(id: string, page?: BrainPage) {
    if (!nodes.has(id))
      nodes.set(id, { id, page, title: page?.title || id.split("/").at(-1) || id, x: 0, y: 0, links: new Set() });
    return nodes.get(id)!;
  }
  for (const p of pages) ensure(p.id, p);
  const edges: { from: Vertex; to: Vertex; rel: string }[] = [];
  for (const p of pages) {
    const from = nodes.get(p.id)!;
    for (const edge of p.edges) {
      const to = ensure(edge.target);
      from.links.add(to.id);
      to.links.add(from.id);
      edges.push({ from, to, rel: edge.rel });
    }
  }
  const center = focus ? nodes.get(focus) : null;
  const ordered: Vertex[] = [];
  if (center) {
    ordered.push(
      center,
      ...Array.from(center.links)
        .filter((id) => id !== center.id)
        .map((id) => nodes.get(id)!),
    );
  } else {
    // Keep connected notes together. Separate components have no invented links.
    const seen = new Set<string>();
    for (const node of [...nodes.values()].sort((a, b) => b.links.size - a.links.size || a.id.localeCompare(b.id))) {
      if (seen.has(node.id)) continue;
      const queue = [node];
      seen.add(node.id);
      for (const v of queue) {
        ordered.push(v);
        for (const next of v.links)
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(nodes.get(next)!);
          }
      }
    }
  }
  const shown = new Set(ordered.map((n) => n.id));
  const cols = Math.max(1, Math.ceil(Math.sqrt(ordered.length)));
  const rows = Math.ceil(ordered.length / cols);
  if (center && ordered.length <= 13) {
    center.x = 315;
    center.y = 225;
    const radius = ordered.length <= 7 ? 1 : 1.24;
    ordered.slice(1).forEach((n, i) => {
      const angle = (i / (ordered.length - 1)) * Math.PI * 2;
      n.x = center.x + radius * 186 * Math.cos(angle);
      n.y = center.y + radius * 128 * Math.sin(angle);
    });
  } else {
    ordered.forEach((n, i) => {
      const row = Math.floor(i / cols);
      n.x = 85 + (row % 2 ? cols - 1 - (i % cols) : i % cols) * 166 + (row % 2) * 40;
      n.y = 56 + row * 108;
    });
  }
  return {
    nodes: ordered,
    edges: edges.filter((e) => shown.has(e.from.id) && shown.has(e.to.id)),
    width: center && ordered.length <= 13 ? 630 : cols * 166 + 44,
    height: center && ordered.length <= 13 ? 450 : rows * 108 + 18,
  };
}
