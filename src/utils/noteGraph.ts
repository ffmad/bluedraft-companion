import type { BrainPage } from "../types";
export type Vertex = { id: string; title: string; page?: BrainPage; x: number; y: number; links: Set<string> };
// The icon conveys type. Keep the distinguishing part of a long title visible at map scale.
export function graphLabel(title: string) {
  return (
    title
      .replace(/^(?:(?:Material|Mechanism) Pattern|Defect Lesson|Product Architecture|Mechanical Standard|Workspace):\s*/i, "")
      .replace(/^BlueDraft\s+Pure-Rust\s+/i, "")
      .replaceAll("_", " ")
      .replaceAll("->", "→") || title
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
    // Group cleanly by semantic note band (Projects -> Patterns -> Lessons -> Preferences/Other)
    // ordered by link degree inside each band so clusters read clearly instead of a tangled grid.
    const bandOrder: Record<string, number> = {
      project: 0,
      pattern: 1,
      lesson: 2,
      preference: 3,
      workspace: 3,
      question: 3,
    };
    const allNodes = [...nodes.values()].sort(
      (a, b) =>
        (bandOrder[a.page?.type || ""] ?? 4) - (bandOrder[b.page?.type || ""] ?? 4) ||
        b.links.size - a.links.size ||
        a.id.localeCompare(b.id),
    );
    ordered.push(...allNodes);
  }
  // Disambiguate colliding short prefixes (e.g. multiple "NASDA 05 satellite ..." notes) by keeping tail context
  const prefixCounts = new Map<string, number>();
  for (const n of ordered) {
    const key = graphLabel(n.title).slice(0, 12).toLowerCase();
    prefixCounts.set(key, (prefixCounts.get(key) || 0) + 1);
  }
  for (const n of ordered) {
    const lbl = graphLabel(n.title);
    const key = lbl.slice(0, 12).toLowerCase();
    if ((prefixCounts.get(key) || 0) > 1 && lbl.length > 15) {
      const tail = n.id.split("/").at(-1)?.replace(/[-_]+/g, " ") || "";
      const typeTag = n.page?.type ? ` (${n.page.type.slice(0, 4)})` : "";
      const shortHead = lbl.split(/\s+/).slice(0, 2).join(" ");
      const tailWord = tail.split(/\s+/).slice(-1)[0] || "";
      n.title = tailWord && !shortHead.toLowerCase().includes(tailWord.toLowerCase())
        ? `${shortHead} · ${tailWord}`
        : `${shortHead}${typeTag}`;
    }
  }
  const shown = new Set(ordered.map((n) => n.id));
  if (center && ordered.length <= 13) {
    center.x = 315;
    center.y = 225;
    const radius = ordered.length <= 7 ? 1 : 1.24;
    ordered.slice(1).forEach((n, i) => {
      const angle = (i / (ordered.length - 1)) * Math.PI * 2;
      n.x = center.x + radius * 186 * Math.cos(angle);
      n.y = center.y + radius * 128 * Math.sin(angle);
    });
    return {
      nodes: ordered,
      edges: edges.filter((e) => shown.has(e.from.id) && shown.has(e.to.id)),
      width: 630,
      height: 450,
    };
  }
  const cols = Math.max(1, Math.min(10, Math.ceil(Math.sqrt(ordered.length) * 1.15)));
  let curY = 58;
  let lastBand = -1;
  let col = 0;
  let maxRowWidth = cols;
  const bandOf = (n: Vertex) =>
    ({ project: 0, pattern: 1, lesson: 2, preference: 3, workspace: 3, question: 3 } as Record<string, number>)[
      n.page?.type || ""
    ] ?? 4;
  for (const n of ordered) {
    const b = bandOf(n);
    if (lastBand !== -1 && b !== lastBand) {
      if (col > 0) {
        curY += 94;
        col = 0;
      }
      curY += 22; // visual breathing band gap between note types
    }
    if (col >= cols) {
      curY += 94;
      col = 0;
    }
    n.x = 114 + col * 184 + (Math.floor(curY / 94) % 2) * 22;
    n.y = curY;
    col++;
    maxRowWidth = Math.max(maxRowWidth, col);
    lastBand = b;
  }
  return {
    nodes: ordered,
    edges: edges.filter((e) => shown.has(e.from.id) && shown.has(e.to.id)),
    width: maxRowWidth * 184 + 124,
    height: curY + 62,
  };
}
