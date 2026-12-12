import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MECHANICAL_KNOWLEDGE_PACK } from "./mechanical-knowledge-pack.mjs";

export const DEFAULT_BRAIN_DIR =
  process.env.BLUEDRAFT_BRAIN_DIR || path.join(os.homedir(), ".bluedraft", "brain");

export const VALID_PAGE_TYPES = ["preference", "pattern", "lesson", "project", "question", "workspace"];
const TYPE_PLURAL = {
  preference: "preferences",
  pattern: "patterns",
  lesson: "lessons",
  project: "projects",
  question: "questions",
  workspace: "overview",
};

const SKIP_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "target",
  "__pycache__",
  ".next",
  ".cache",
  "coverage",
  ".venv",
]);

export function slugify(s) {
  return (
    String(s || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "item"
  );
}

function nowIso() {
  return new Date().toISOString();
}

function todayDate() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Parse gbrain-style Markdown page:
 *   ---
 *   <YAML frontmatter>
 *   ---
 *   ## Compiled Truth
 *   ...
 *   ---
 *   ## Timeline
 *   - YYYY-MM-DD | EVENT | detail
 */
export function parseBrainMarkdown(raw, fallbackId = "unknown") {
  let frontmatter = {};
  let body = raw;

  if (raw.startsWith("---\n") || raw.startsWith("---\r\n")) {
    const endIdx = raw.indexOf("\n---", 3);
    if (endIdx > 0) {
      const fmText = raw.slice(4, endIdx);
      body = raw.slice(endIdx + 4).replace(/^\r?\n/, "");
      frontmatter = parseSimpleYaml(fmText);
    }
  }

  // Split Compiled Truth (above the --- line) and Timeline (below the --- line)
  const hrMatch = body.match(/\r?\n---\r?\n/);
  let compiledTruth = body.trim();
  let timelineText = "";
  if (hrMatch && hrMatch.index !== undefined) {
    compiledTruth = body.slice(0, hrMatch.index).trim();
    timelineText = body.slice(hrMatch.index + hrMatch[0].length).trim();
  }

  // Strip section headings for cleaner storage while preserving markdown content
  const cleanTruth = compiledTruth.replace(/^##\s+Compiled Truth\s*\r?\n?/i, "").trim();
  const cleanTimeline = timelineText.replace(/^##\s+Timeline\s*\r?\n?/i, "").trim();

  // Zero-LLM-call wiki-link extraction: [[target/id]]
  const wikiEdges = [];
  const seenEdges = new Set();
  const edges = [];

  for (const e of Array.isArray(frontmatter.edges) ? frontmatter.edges : []) {
    if (e && e.rel && e.target) {
      const k = `${e.rel}|${e.target}`;
      if (!seenEdges.has(k)) {
        seenEdges.add(k);
        edges.push({ rel: String(e.rel), target: String(e.target) });
      }
    }
  }

  const wikiRe = /\[\[([^\]]+)\]\]/g;
  let m;
  while ((m = wikiRe.exec(cleanTruth)) !== null) {
    const target = m[1].trim();
    const k = `references|${target}`;
    if (target && !seenEdges.has(k)) {
      seenEdges.add(k);
      wikiEdges.push({ rel: "references", target });
    }
  }

  return {
    id: String(frontmatter.id || fallbackId),
    title: String(frontmatter.title || fallbackId),
    type: String(frontmatter.type || "pattern"),
    scope: String(frontmatter.scope || "global"),
    taxonomy: Array.isArray(frontmatter.taxonomy) ? frontmatter.taxonomy.map(String) : [],
    confidence: String(frontmatter.confidence || "inferred"),
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags.map(String) : [],
    updated_at: String(frontmatter.updated_at || nowIso()),
    edges: [...edges, ...wikiEdges],
    compiledTruth: cleanTruth,
    timeline: cleanTimeline,
  };
}

function parseSimpleYaml(text) {
  const out = {};
  const lines = text.split(/\r?\n/);
  let inEdges = false;
  let curEdge = null;

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) continue;

    if (inEdges) {
      const itemMatch = line.match(/^\s*-\s+rel:\s*(.+)$/);
      if (itemMatch) {
        if (curEdge) out.edges.push(curEdge);
        curEdge = { rel: unquote(itemMatch[1].trim()), target: "" };
        continue;
      }
      const targetMatch = line.match(/^\s+target:\s*(.+)$/);
      if (targetMatch && curEdge) {
        curEdge.target = unquote(targetMatch[1].trim());
        continue;
      }
      if (!line.startsWith(" ") && !line.startsWith("-")) {
        if (curEdge) {
          out.edges.push(curEdge);
          curEdge = null;
        }
        inEdges = false;
      } else {
        continue;
      }
    }

    const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();

    if (key === "edges") {
      out.edges = [];
      inEdges = true;
      continue;
    }

    if (val.startsWith("[") && val.endsWith("]")) {
      const inner = val.slice(1, -1).trim();
      out[key] = inner
        ? inner
            .split(",")
            .map((x) => unquote(x.trim()))
            .filter(Boolean)
        : [];
    } else {
      out[key] = unquote(val);
    }
  }
  if (curEdge) out.edges.push(curEdge);
  return out;
}

function unquote(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function quoteYaml(s) {
  const str = String(s ?? "");
  if (/[:#[\]{},&*?|>!%@`]|^\s|\s$/.test(str) || str === "") {
    return JSON.stringify(str);
  }
  return str;
}

export function serializeBrainMarkdown(page) {
  const lines = [
    "---",
    `id: ${quoteYaml(page.id)}`,
    `title: ${quoteYaml(page.title)}`,
    `type: ${quoteYaml(page.type)}`,
    `scope: ${quoteYaml(page.scope)}`,
    `taxonomy: [${(page.taxonomy || []).map((t) => quoteYaml(t)).join(", ")}]`,
    `confidence: ${quoteYaml(page.confidence || "inferred")}`,
    `tags: [${(page.tags || []).map((t) => quoteYaml(t)).join(", ")}]`,
    `updated_at: ${quoteYaml(page.updated_at || nowIso())}`,
  ];

  // Store explicit non-wiki edges in frontmatter (keep references too if explicitly passed)
  const edges = (page.edges || []).filter((e) => e && e.rel && e.target);
  if (edges.length > 0) {
    lines.push("edges:");
    for (const e of edges) {
      lines.push(`  - rel: ${quoteYaml(e.rel)}`);
      lines.push(`    target: ${quoteYaml(e.target)}`);
    }
  }
  lines.push("---", "", "## Compiled Truth", (page.compiledTruth || "").trim(), "", "---", "", "## Timeline");
  const tl = (page.timeline || "").trim();
  if (tl) lines.push(tl);
  lines.push("");
  return lines.join("\n");
}

function pageIdToRelativePath(id, scope, type) {
  // Normalize IDs like "global/preferences/matte-anodized" or "wz2100/patterns/recessed-hinge"
  const cleanId = String(id || "")
    .replace(/^\/+/, "")
    .replace(/\.md$/i, "");
  const parts = cleanId.split("/").filter(Boolean);

  if (parts[0] === "global" && parts.length >= 3) {
    return path.join("global", ...parts.slice(1)) + ".md";
  }
  if (parts[0] === "workspaces" && parts.length >= 4) {
    return path.join(...parts) + ".md";
  }
  if (parts.length >= 3) {
    const ws = slugify(parts[0]);
    return path.join("workspaces", ws, ...parts.slice(1).map(slugify)) + ".md";
  }

  const folder = TYPE_PLURAL[type] || "patterns";
  const leaf = slugify(parts[parts.length - 1] || "note");
  if (!scope || scope === "global") {
    return path.join("global", folder, `${leaf}.md`);
  }
  return path.join("workspaces", slugify(scope), folder, `${leaf}.md`);
}

function canonicalIdFromRelPath(relPath) {
  const noExt = relPath.replace(/\\/g, "/").replace(/\.md$/i, "");
  if (noExt.startsWith("workspaces/")) {
    return noExt.slice("workspaces/".length);
  }
  return noExt;
}

export class DesignBrain {
  constructor(brainDir = DEFAULT_BRAIN_DIR) {
    this.brainDir = path.resolve(brainDir);
    this.dbPath = path.join(this.brainDir, ".index.sqlite");
    this.catalogPath = path.join(this.brainDir, "catalog.json");
    this.ensureLayout();
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    this.reindexFromDisk();
  }

  close() {
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  ensureLayout() {
    for (const sub of [
      "global/preferences",
      "global/patterns",
      "global/lessons",
      "global/questions",
      "workspaces",
    ]) {
      fs.mkdirSync(path.join(this.brainDir, sub), { recursive: true });
    }
    if (!fs.existsSync(this.catalogPath)) {
      fs.writeFileSync(
        this.catalogPath,
        JSON.stringify({ version: 1, workspaces: {}, classifications: {} }, null, 2)
      );
    }
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pages (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        taxonomy_json TEXT NOT NULL,
        tags_json TEXT NOT NULL,
        confidence TEXT NOT NULL,
        compiled_truth TEXT NOT NULL,
        timeline TEXT NOT NULL,
        file_path TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS edges (
        src TEXT NOT NULL,
        rel TEXT NOT NULL,
        dst TEXT NOT NULL,
        PRIMARY KEY (src, rel, dst)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
        id UNINDEXED,
        title,
        tags,
        taxonomy,
        compiled_truth,
        timeline
      );
    `);
  }

  loadCatalog() {
    try {
      const data = JSON.parse(fs.readFileSync(this.catalogPath, "utf8"));
      return {
        version: 1,
        workspaces: data.workspaces || {},
        classifications: data.classifications || {},
      };
    } catch {
      return { version: 1, workspaces: {}, classifications: {} };
    }
  }

  saveCatalog(catalog) {
    fs.writeFileSync(this.catalogPath, JSON.stringify(catalog, null, 2));
  }

  listWorkspaces() {
    const cat = this.loadCatalog();
    return Object.values(cat.workspaces).sort((a, b) =>
      String(a.name || a.slug).localeCompare(String(b.name || b.slug))
    );
  }

  getClassification(projectDirOrId) {
    const cat = this.loadCatalog();
    return cat.classifications[projectDirOrId] || null;
  }

  removeWorkspace(slug) {
    const clean = slugify(slug);
    const cat = this.loadCatalog();
    if (!cat.workspaces[clean]) return false;
    delete cat.workspaces[clean];
    this.saveCatalog(cat);
    return true;
  }

  setClassification(projectKey, patch) {
    const cat = this.loadCatalog();
    const prev = cat.classifications[projectKey] || {
      workspace: "samples",
      taxonomy: [],
      order: 100,
      tags: [],
      displayName: null,
      pinned: false,
      archived: false,
      notes: "",
    };
    const next = {
      workspace: patch.workspace !== undefined ? slugify(patch.workspace) : prev.workspace,
      taxonomy:
        patch.taxonomy !== undefined
          ? (Array.isArray(patch.taxonomy)
              ? patch.taxonomy
              : String(patch.taxonomy).split("/")
            )
              .map((s) => s.trim())
              .filter(Boolean)
          : prev.taxonomy,
      order: patch.order !== undefined ? Number(patch.order) : prev.order,
      tags:
        patch.tags !== undefined
          ? (Array.isArray(patch.tags) ? patch.tags : String(patch.tags).split(","))
              .map((s) => s.trim())
              .filter(Boolean)
          : prev.tags,
      displayName:
        patch.displayName !== undefined
          ? String(patch.displayName || "").trim() || null
          : prev.displayName ?? null,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(prev.pinned),
      archived: patch.archived !== undefined ? Boolean(patch.archived) : Boolean(prev.archived),
      notes: patch.notes !== undefined ? String(patch.notes || "").trim() : prev.notes || "",
      updatedAt: nowIso(),
    };
    cat.classifications[projectKey] = next;
    this.saveCatalog(cat);
    return next;
  }

  reindexFromDisk() {
    const mdFiles = [];
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith(".md")) mdFiles.push(full);
      }
    };
    walk(this.brainDir);

    this.db.exec("DELETE FROM pages; DELETE FROM edges; DELETE FROM pages_fts;");
    const insPage = this.db.prepare(
      `INSERT OR REPLACE INTO pages
       (id, scope, type, title, taxonomy_json, tags_json, confidence, compiled_truth, timeline, file_path, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insFts = this.db.prepare(
      `INSERT INTO pages_fts (id, title, tags, taxonomy, compiled_truth, timeline)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const insEdge = this.db.prepare(`INSERT OR IGNORE INTO edges (src, rel, dst) VALUES (?, ?, ?)`);

    for (const file of mdFiles) {
      const rel = path.relative(this.brainDir, file);
      const fallbackId = canonicalIdFromRelPath(rel);
      const parsed = parseBrainMarkdown(fs.readFileSync(file, "utf8"), fallbackId);
      insPage.run(
        parsed.id,
        parsed.scope,
        parsed.type,
        parsed.title,
        JSON.stringify(parsed.taxonomy),
        JSON.stringify(parsed.tags),
        parsed.confidence,
        parsed.compiledTruth,
        parsed.timeline,
        file,
        parsed.updated_at
      );
      insFts.run(
        parsed.id,
        parsed.title,
        parsed.tags.join(" "),
        parsed.taxonomy.join(" "),
        parsed.compiledTruth,
        parsed.timeline
      );
      for (const e of parsed.edges) {
        insEdge.run(parsed.id, e.rel, e.target);
      }
    }
  }

  hydrateRow(row) {
    if (!row) return null;
    const edgeRows = this.db
      .prepare("SELECT rel, dst as target FROM edges WHERE src = ?")
      .all(row.id);
    const backlinks = this.db
      .prepare("SELECT src, rel FROM edges WHERE dst = ?")
      .all(row.id);
    return {
      id: row.id,
      scope: row.scope,
      type: row.type,
      title: row.title,
      taxonomy: JSON.parse(row.taxonomy_json || "[]"),
      tags: JSON.parse(row.tags_json || "[]"),
      confidence: row.confidence,
      compiledTruth: row.compiled_truth,
      timeline: row.timeline,
      filePath: row.file_path,
      updatedAt: row.updated_at,
      edges: edgeRows.map((e) => ({ rel: e.rel, target: e.target })),
      backlinks: backlinks.map((b) => ({ src: b.src, rel: b.rel })),
    };
  }

  getPage(id) {
    const row = this.db.prepare("SELECT * FROM pages WHERE id = ?").get(id);
    return this.hydrateRow(row);
  }

  listPages({ scope = null, type = null } = {}) {
    const clauses = [];
    const params = [];
    if (scope && scope !== "all") {
      clauses.push("(scope = ? OR scope = 'global')");
      params.push(scope);
    }
    if (type && type !== "all") {
      clauses.push("type = ?");
      params.push(type);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM pages ${where} ORDER BY updated_at DESC, id ASC`)
      .all(...params);
    return rows.map((r) => this.hydrateRow(r));
  }

  /**
   * Two-layer Compiled Truth upsert:
   * - Rewrites Compiled Truth (above the `---` line) cleanly.
   * - Preserves existing Timeline (below `---`) and appends any new timeline event(s).
   * - Immediately updates SQLite FTS5 + typed edge table.
   */
  upsertPage({
    id,
    scope = "global",
    type = "pattern",
    title,
    taxonomy = [],
    tags = [],
    confidence = undefined,
    compiledTruth = "",
    edges = [],
    appendTimeline = null,
  }) {
    const safeScope = scope ? slugify(scope) : "global";
    const safeType = VALID_PAGE_TYPES.includes(type) ? type : "pattern";
    const relPath = pageIdToRelativePath(id || `${safeScope}/${TYPE_PLURAL[safeType]}/${slugify(title)}`, safeScope, safeType);
    const fullPath = path.join(this.brainDir, relPath);
    const canonicalId = canonicalIdFromRelPath(relPath);

    let existing = null;
    if (fs.existsSync(fullPath)) {
      existing = parseBrainMarkdown(fs.readFileSync(fullPath, "utf8"), canonicalId);
    }

    const mergedTimelineLines = existing?.timeline ? existing.timeline.split(/\r?\n/).filter(Boolean) : [];
    const additions = Array.isArray(appendTimeline)
      ? appendTimeline
      : appendTimeline
        ? [appendTimeline]
        : [];
    for (const entry of additions) {
      const text = String(entry).trim();
      if (!text) continue;
      const line = text.startsWith("- ") ? text : `- ${todayDate()} | ${text}`;
      if (mergedTimelineLines[mergedTimelineLines.length - 1] !== line) {
        mergedTimelineLines.push(line);
      }
    }

    // Merge edges cleanly (dedupe by rel+target)
    const edgeMap = new Map();
    for (const e of [...(existing?.edges || []), ...(edges || [])]) {
      if (e && e.rel && e.target && e.rel !== "references") {
        edgeMap.set(`${e.rel}|${e.target}`, { rel: String(e.rel), target: String(e.target) });
      }
    }

    const mergedTags = [...new Set([...(existing?.tags || []), ...(tags || [])].map((t) => slugify(t)).filter(Boolean))];
    const finalPage = {
      id: canonicalId,
      scope: safeScope,
      type: safeType,
      title: title || existing?.title || canonicalId,
      taxonomy: taxonomy?.length ? taxonomy.map(String) : existing?.taxonomy || [],
      confidence: confidence || existing?.confidence || "inferred",
      tags: mergedTags,
      updated_at: nowIso(),
      edges: Array.from(edgeMap.values()),
      compiledTruth: compiledTruth !== undefined && compiledTruth !== "" ? compiledTruth : existing?.compiledTruth || "",
      timeline: mergedTimelineLines.join("\n"),
    };

    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, serializeBrainMarkdown(finalPage));
    this.reindexFromDisk();
    return this.getPage(canonicalId);
  }

  deletePage(id) {
    const existing = this.getPage(id);
    if (!existing) return false;
    if (existing.filePath && fs.existsSync(existing.filePath)) {
      fs.unlinkSync(existing.filePath);
    }
    this.reindexFromDisk();
    return true;
  }

  /**
   * Hybrid Search (FTS5 BM25 + 1-hop typed knowledge graph boost + scope/confidence weighting)
   */
  search({ query = "", scope = null, types = null, limit = 12 } = {}) {
    const rawTokens = String(query || "")
      .toLowerCase()
      .replace(/[^a-z0-9_ -]+/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    const scoreMap = new Map(); // id -> { score, matchReasons: Set<string> }
    const addScore = (id, delta, reason) => {
      if (!scoreMap.has(id)) scoreMap.set(id, { score: 0, reasons: new Set() });
      const entry = scoreMap.get(id);
      entry.score += delta;
      if (reason) entry.reasons.add(reason);
    };

    if (rawTokens.length > 0) {
      const ftsQuery = rawTokens.map((t) => `"${t.replace(/"/g, "")}"*`).join(" OR ");
      try {
        const ftsRows = this.db
          .prepare(
            `SELECT id, bm25(pages_fts, 3.0, 2.5, 2.0, 2.0, 0.8) as rank
             FROM pages_fts WHERE pages_fts MATCH ? LIMIT 40`
          )
          .all(ftsQuery);
        for (const r of ftsRows) {
          // SQLite bm25 returns negative values (more negative = better match)
          const bm = Math.max(0.1, 1.0 / (1.0 + Math.abs(r.rank)));
          addScore(r.id, 3.0 + bm * 4.0, "fts5");
        }
      } catch {
        // Fallback substring scan if FTS syntax rejects input
        for (const p of this.listPages({ scope })) {
          const hay = `${p.title} ${p.tags.join(" ")} ${p.compiledTruth}`.toLowerCase();
          const hits = rawTokens.filter((t) => hay.includes(t)).length;
          if (hits > 0) addScore(p.id, hits * 1.5, "substring");
        }
      }

      // 1-hop graph expansion from top direct FTS matches
      const directIds = Array.from(scoreMap.keys()).slice(0, 8);
      for (const srcId of directIds) {
        const outEdges = this.db.prepare("SELECT rel, dst FROM edges WHERE src = ?").all(srcId);
        for (const e of outEdges) {
          addScore(e.dst, 1.8, `graph:${e.rel}`);
        }
        const inEdges = this.db.prepare("SELECT rel, src FROM edges WHERE dst = ?").all(srcId);
        for (const e of inEdges) {
          addScore(e.src, 1.4, `backlink:${e.rel}`);
        }
      }
    } else {
      // No query: list by scope & confidence
      for (const p of this.listPages({ scope })) {
        addScore(p.id, 1.0, "recent");
      }
    }

    const typeSet = types && types.length ? new Set(types) : null;
    const results = [];
    for (const [id, info] of scoreMap.entries()) {
      const page = this.getPage(id);
      if (!page) continue;
      if (scope && scope !== "all" && page.scope !== scope && page.scope !== "global") continue;
      if (typeSet && !typeSet.has(page.type)) continue;

      let finalScore = info.score;
      if (scope && page.scope === scope) finalScore += 1.5; // workspace affinity
      if (page.confidence === "confirmed_by_user") finalScore += 1.2;
      else if (page.confidence === "verified") finalScore += 0.6;

      results.push({
        ...page,
        score: Math.round(finalScore * 100) / 100,
        matchReasons: Array.from(info.reasons),
      });
    }

    results.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
    return results.slice(0, limit);
  }

  getGraph({ scope = null } = {}) {
    const pages = this.listPages({ scope });
    const nodeMap = new Map();
    for (const p of pages) {
      nodeMap.set(p.id, {
        id: p.id,
        title: p.title,
        type: p.type,
        scope: p.scope,
        confidence: p.confidence,
        tags: p.tags,
        exists: true,
      });
    }
    const edges = [];
    for (const p of pages) {
      for (const e of p.edges) {
        edges.push({ src: p.id, rel: e.rel, dst: e.target });
        if (!nodeMap.has(e.target)) {
          nodeMap.set(e.target, {
            id: e.target,
            title: e.target.split("/").pop() || e.target,
            type: "concept",
            scope: e.target.split("/")[0] || "global",
            confidence: "placeholder",
            tags: [],
            exists: false,
          });
        }
      }
    }
    return {
      nodes: Array.from(nodeMap.values()),
      edges,
    };
  }

  /**
   * Deterministically ingest a solved BlueDraft project manifest (blueprint.json + diffs + geo/tex + review_notes)
   */
  projectPageId(manifest, scope = null) {
    const workspace = slugify(scope || manifest.workspace || "samples");
    const key = slugify(manifest.projectId || manifest.iteration?.projectId || manifest.id || manifest.name);
    const direct = `${workspace}/projects/${key}`;
    if (this.getPage(direct)) return direct;
    // Before stable project IDs, direct folder ingests used the folder as
    // workspace and the solved blueprint name as the page key. During a
    // revision, keep resolving the original name even if the draft is renamed.
    if (workspace === "live" && (!manifest.iteration || manifest.iteration.originalId)) {
      const oldKey = slugify(manifest.iteration?.originalName || manifest.name);
      const legacy = [workspace, key].map(ws => `${ws}/projects/${oldKey}`)
        .filter(id => this.getPage(id));
      if (legacy.length === 1) return legacy[0];
    }
    // Older live builds use [workspace, folder] as their taxonomy. Reuse a
    // uniquely tagged project dossier there. Never fuzzy-match across scopes.
    if (workspace !== "live" || !manifest.taxonomy?.[0] || !manifest.iteration) return direct;
    const owner = slugify(manifest.taxonomy[0]);
    const matches = this.listPages({ scope: owner, type: "project" })
      .filter(p => p.scope === owner && (p.id === `${owner}/projects/${key}` || p.taxonomy.at(-1) === key));
    return matches.length === 1 ? matches[0].id : direct;
  }

  ingestProject(manifest, { scope = null } = {}) {
    const pageId = this.projectPageId(manifest, scope);
    const [wsScope, , projSlug] = pageId.split("/");
    const existing = this.getPage(pageId);
    const version = manifest.iteration;
    const mark = version ? `V${version.number}` : "";
    const lessonKey = version ? `${projSlug}-v${version.number}` : projSlug;
    const bp = manifest.blueprint;
    const geo = manifest.geoReport;
    const tex = manifest.texReport;
    const diffs = manifest.diffs || [];
    const reviews = manifest.reviews || [];

    const materials = [...new Set((bp?.parts || []).map((p) => slugify(p.material_class)).filter(Boolean))];
    const jointKinds = [...new Set((bp?.joints || []).map((j) => slugify(j.kind)).filter(Boolean))];
    const tags = [...new Set([manifest.category, ...materials, ...jointKinds, ...(manifest.tags || [])].filter(Boolean))];

    const truthLines = [];
    if (bp?.envelope) {
      const env = bp.envelope;
      truthLines.push(
        `${env.width.toFixed(1)} × ${env.height.toFixed(1)} × ${env.depth.toFixed(1)} ${manifest.units} ${manifest.category} (` +
          `${bp.parts.length} parts, ${bp.joints.length} joints` +
          (bp.mass_balance ? `, ${bp.mass_balance.total_mass_g.toFixed(1)}g, CoM margin +${(bp.mass_balance.worst_open_margin ?? bp.mass_balance.closed_margin).toFixed(1)}${manifest.units}` : "") +
          `).`
      );
      const specs = [];
      if (env.wall_thickness) specs.push(`wall ${env.wall_thickness}${manifest.units}`);
      if (env.corner_radius) specs.push(`corner R${env.corner_radius}${manifest.units}`);
      if (bp.vars?.seam_gap) specs.push(`seam_gap ${bp.vars.seam_gap}${manifest.units}`);
      if (specs.length) truthLines.push(`Key dimensions: ${specs.join(", ")}.`);
    }
    if (materials.length) truthLines.push(`Materials: ${materials.join(", ")}.`);
    if (bp?.joints?.length) {
      truthLines.push(
        `Kinematics: ${bp.joints.map((j) => `${j.id} (${j.kind} ${j.range[0]}..${j.range[1]})`).join("; ")}.`
      );
    }
    const scoredDiffs = diffs.filter((d) => d.report);
    if (scoredDiffs.length) {
      truthLines.push(
        `Red/Blue Edge Diffs: ${scoredDiffs.map((d) => `${d.label} IoU ${d.report.silhouette_iou.toFixed(3)} (${d.report.chamfer_px.toFixed(1)}px)`).join(" · ")}.`
      );
    }
    if (geo || tex) {
      const geoTxt = geo ? `geo ${geo.passed ? "PASS" : `FAIL(${geo.p0_count} P0)`} (${geo.watertight_meshes}/${geo.mesh_count} watertight, ${geo.total_tris} tris)` : "";
      const texTxt = tex ? `tex ${tex.passed ? "PASS" : `FAIL(${tex.p0_count} P0)`} (${tex.texel_density_min.toFixed(1)}-${tex.texel_density_max.toFixed(1)} px/${manifest.units})` : "";
      truthLines.push(`Verification: ${[geoTxt, texTxt].filter(Boolean).join("; ")}.`);
    }

    const edges = [];
    for (const m of materials.slice(0, 6)) {
      edges.push({ rel: "uses_material", target: `global/patterns/material-${m}` });
    }
    for (const j of jointKinds) {
      edges.push({ rel: "uses_mechanism", target: `global/patterns/joint-${j}` });
    }

    const timelineEvents = [
      `INGEST | ${mark ? mark + " " : ""}${manifest.name}: ${bp?.parts?.length || 0} parts, ${diffs.length} diffs, geo=${geo?.passed ?? "n/a"}, tex=${tex?.passed ?? "n/a"}, pins=${reviews.length}.`,
    ];

    if (version) {
      const from = version.parentId ? " from " + version.parentId : "";
      const digest = version.sourceRevision ? " · source " + version.sourceRevision : "";
      const label = version.label ? " · " + version.label.replace(/[\r\n]+/g, " ") : "";
      const event = `ITERATION | ${mark}${from}${label}${digest}`;
      if (!existing?.timeline.includes(event)) {
        timelineEvents.unshift([event, ...truthLines.slice(0, 1)].join(" · "));
      }
    }

    const createdLessons = [];

    // Automatically convert P0 defects or review pins into Lesson pages!
    const allDefects = [...(geo?.defects || []), ...(tex?.defects || [])];
    for (const d of allDefects.slice(0, 6)) {
      const lid = `${wsScope}/lessons/${lessonKey}-${slugify(d.part || d.category || "defect")}`;
      const lesson = this.upsertPage({
        id: lid,
        scope: wsScope,
        type: "lesson",
        title: `Defect Lesson: ${d.part || d.category || manifest.name}`,
        taxonomy: manifest.taxonomy || [],
        tags: [d.severity, d.category, d.part, manifest.category].filter(Boolean),
        confidence: "verified",
        compiledTruth: `[${d.severity}] ${d.message}${d.suggestion ? `\nFix guidance: ${d.suggestion}` : ""}`,
        edges: [{ rel: "discovered_in", target: `${wsScope}/projects/${projSlug}` }],
        appendTimeline: `DEFECT | ${d.severity} in ${manifest.name}: ${d.message}`,
      });
      edges.push({ rel: "had_defect", target: lesson.id });
      createdLessons.push(lesson.id);
    }

    for (const pin of reviews) {
      const lid = `${wsScope}/lessons/pin-${lessonKey}-${slugify(pin.part)}`;
      const lesson = this.upsertPage({
        id: lid,
        scope: wsScope,
        type: "lesson",
        title: `Review Pin (${pin.part}): ${pin.note.slice(0, 48)}`,
        taxonomy: manifest.taxonomy || [],
        tags: ["review_pin", pin.part, pin.severity, manifest.category].filter(Boolean),
        confidence: pin.resolved ? "confirmed_by_user" : "inferred",
        compiledTruth: `Part \`${pin.part}\` @ (${pin.point.join(", ")} ${pin.units}): ${pin.note}\nStatus: ${pin.resolved ? "RESOLVED" : "OPEN"} (${pin.severity}).`,
        edges: [{ rel: "review_of", target: `${wsScope}/projects/${projSlug}` }],
        appendTimeline: `REVIEW_PIN | [${pin.severity}] ${pin.part}: ${pin.note}`,
      });
      edges.push({ rel: "has_review_lesson", target: lesson.id });
      createdLessons.push(lesson.id);
    }

    // Preserve the project's curated knowledge and validation level. A new
    // layout or a pin on an old build is evidence for that iteration only.
    const keepDossier = existing && (version || manifest.hasIterations || existing.timeline.includes("ITERATION |"));
    const projectPage = this.upsertPage({
      id: `${wsScope}/projects/${projSlug}`,
      scope: wsScope,
      type: "project",
      title: existing?.title || version?.title || manifest.name,
      taxonomy: existing?.taxonomy || manifest.taxonomy || [manifest.category || "product"],
      tags,
      confidence: keepDossier ? existing.confidence : geo?.passed && tex?.passed ? "verified" : "inferred",
      compiledTruth: keepDossier ? existing.compiledTruth : truthLines.join("\n"),
      edges,
      appendTimeline: timelineEvents,
    });

    return { projectPage, createdLessons };
  }

  /**
   * Pair with `bluedraft plan_missing`:
   * Given a project scope + keywords/category + optional `plan_missing` JSON,
   * returns learned defaults to confirm in 1 line, defect risk alerts, and upgraded sharper questions.
   */
  briefForPlan({ scope = "global", query = "", category = "", taxonomy = [], planMissing = null } = {}) {
    const terms = [
      query,
      category,
      ...(taxonomy || []),
      ...(planMissing?.decision_directions || []).map((d) => `${d.axis} ${d.trigger_evidence}`),
      ...(planMissing?.expandable_scopes || []).map((s) => s.scope_id),
    ]
      .filter(Boolean)
      .join(" ");

    const matches = this.search({ query: terms, scope, limit: 18 });
    const preferences = matches.filter((m) => m.type === "preference");
    const patterns = matches.filter((m) => m.type === "pattern");
    const lessons = matches.filter((m) => m.type === "lesson");
    const questions = matches.filter((m) => m.type === "question");
    const relatedProjects = matches.filter((m) => m.type === "project").slice(0, 4);

    const assumedDefaults = preferences
      .filter((p) => p.confidence === "confirmed_by_user" || p.confidence === "verified")
      .slice(0, 6)
      .map((p) => ({
        id: p.id,
        title: p.title,
        scope: p.scope,
        summary: p.compiledTruth.split(/\r?\n/)[0],
        confidence: p.confidence,
      }));

    const riskAlerts = lessons.slice(0, 6).map((l) => ({
      id: l.id,
      title: l.title,
      scope: l.scope,
      summary: l.compiledTruth.split(/\r?\n/)[0],
    }));

    const upgradedDirections = (planMissing?.decision_directions || []).map((dir) => {
      const axisHits = this.search({
        query: `${dir.axis} ${dir.trigger_evidence} ${category}`,
        scope,
        types: ["preference", "lesson", "question", "pattern"],
        limit: 3,
      });
      const settledPref = axisHits.find(
        (h) => h.type === "preference" && h.confidence === "confirmed_by_user" && h.score >= 4.0
      );
      const relevantLesson = axisHits.find((h) => h.type === "lesson");

      return {
        ...dir,
        recommended_action: settledPref
          ? "confirm_default"
          : relevantLesson
            ? "ask_sharp_with_risk"
            : "ask_fresh",
        brain_prior: settledPref
          ? `Learned preference (${settledPref.title}): ${settledPref.compiledTruth.split(/\r?\n/)[0]}`
          : relevantLesson
            ? `Past defect risk (${relevantLesson.title}): ${relevantLesson.compiledTruth.split(/\r?\n/)[0]}`
            : null,
        linked_pages: axisHits.map((h) => h.id),
      };
    });

    return {
      scope,
      queryTerms: terms.slice(0, 180),
      assumedDefaults,
      riskAlerts,
      reusablePatterns: patterns.slice(0, 8).map((p) => ({
        id: p.id,
        title: p.title,
        summary: p.compiledTruth.split(/\r?\n/)[0],
      })),
      relatedProjects: relatedProjects.map((p) => ({
        id: p.id,
        title: p.title,
        taxonomy: p.taxonomy,
        summary: p.compiledTruth.split(/\r?\n/)[0],
      })),
      questionHistory: questions.slice(0, 5).map((q) => ({
        id: q.id,
        title: q.title,
        summary: q.compiledTruth.split(/\r?\n/)[0],
      })),
      upgradedDirections,
    };
  }

  /**
   * Record a user's answer to a planning question to improve future questioning & optionally promote to a Preference.
   */
  recordAnswer({
    scope = "global",
    axis,
    question,
    answer,
    changedBlueprint = true,
    promoteToPreference = false,
    tags = [],
  }) {
    const safeScope = slugify(scope || "global");
    const axisSlug = slugify(axis || question?.slice(0, 32) || "decision");
    const qId = `${safeScope}/questions/${axisSlug}`;
    const existing = this.getPage(qId);

    const prevLines = existing?.timeline ? existing.timeline.split(/\r?\n/).filter(Boolean) : [];
    const askedCount = prevLines.length + 1;
    const prevChanged = prevLines.filter((l) => l.includes("changed=true")).length;
    const changedCount = prevChanged + (changedBlueprint ? 1 : 0);
    const hitRate = Math.round((changedCount / askedCount) * 100);

    const qPage = this.upsertPage({
      id: qId,
      scope: safeScope,
      type: "question",
      title: `Question Axis: ${axis || axisSlug}`,
      tags: ["question_utility", axisSlug, ...tags],
      confidence: askedCount >= 2 ? "verified" : "inferred",
      compiledTruth:
        `Utility: ${hitRate}% changed blueprint (${changedCount}/${askedCount} asked).\n` +
        `Latest question: ${question}\n` +
        `Latest user answer: ${answer}`,
      appendTimeline: `ANSWER | changed=${Boolean(changedBlueprint)} | Q="${question}" -> A="${answer}"`,
    });

    let promotedPreference = null;
    if (promoteToPreference) {
      promotedPreference = this.upsertPage({
        id: `${safeScope}/preferences/${axisSlug}`,
        scope: safeScope,
        type: "preference",
        title: `Preference: ${axis || axisSlug}`,
        tags: ["user_taste", axisSlug, ...tags],
        confidence: "confirmed_by_user",
        compiledTruth: `${answer}\n(Confirmed from user decision on "${question}")`,
        edges: [{ rel: "promoted_from", target: qPage.id }],
        appendTimeline: `PROMOTED | Confirmed by user: ${answer}`,
      });
    }

    return { questionPage: qPage, promotedPreference };
  }

  /**
   * GBrain-style Dream Consolidation Cycle:
   * - Synthesizes recurring materials/mechanisms across ingested projects into reusable patterns.
   * - Flags dangling graph references and unreviewed inferred preferences.
   * - Produces an auditable consolidation report.
   */
  dream({ scope = "all" } = {}) {
    const pages = this.listPages({ scope });
    const projects = pages.filter((p) => p.type === "project");
    const lessons = pages.filter((p) => p.type === "lesson");
    const preferences = pages.filter((p) => p.type === "preference");
    const questions = pages.filter((p) => p.type === "question");

    // Count recurring material / mechanism edges across projects
    const tagCounts = new Map();
    const edgeCounts = new Map();
    for (const p of projects) {
      for (const t of p.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      for (const e of p.edges) {
        const key = `${e.rel}|${e.target}`;
        edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
      }
    }

    // Materialize any referenced `global/patterns/*` placeholder that appears in >=1 project into a real Pattern dossier
    const promotedPatterns = [];
    for (const [key, count] of edgeCounts.entries()) {
      const [rel, target] = key.split("|");
      if ((rel === "uses_material" || rel === "uses_mechanism") && target.startsWith("global/patterns/")) {
        const existing = this.getPage(target);
        const label = target.split("/").pop().replace(/^(material|joint)-/, "").replace(/-/g, " ");
        const linkedProjects = projects
          .filter((p) => p.edges.some((e) => e.target === target))
          .map((p) => `[[${p.id}]]`);

        const pat = this.upsertPage({
          id: target,
          scope: "global",
          type: "pattern",
          title: `${rel === "uses_material" ? "Material" : "Mechanism"} Pattern: ${label}`,
          tags: [slugify(label), rel === "uses_material" ? "material" : "mechanism"],
          confidence: count >= 2 ? "verified" : "inferred",
          compiledTruth:
            `Recurring ${rel === "uses_material" ? "material class" : "kinematic mechanism"} observed across ${count} project(s): ${linkedProjects.join(", ")}.` +
            (existing?.compiledTruth && !existing.compiledTruth.startsWith("Recurring ")
              ? `\n${existing.compiledTruth}`
              : ""),
          appendTimeline: `DREAM | Consolidated across ${count} project(s).`,
        });
        promotedPatterns.push(pat.id);
      }
    }

    // Check dangling edges & low-utility questions
    const allIds = new Set(this.listPages({ scope: "all" }).map((p) => p.id));
    const danglingEdges = [];
    for (const p of pages) {
      for (const e of p.edges) {
        if (!allIds.has(e.target)) {
          danglingEdges.push({ src: p.id, rel: e.rel, dst: e.target });
        }
      }
    }

    const lowUtilityQuestions = questions
      .filter((q) => /Utility:\s*0%/.test(q.compiledTruth))
      .map((q) => q.id);

    const summary = {
      timestamp: nowIso(),
      scope,
      stats: {
        totalPages: pages.length,
        projects: projects.length,
        preferences: preferences.length,
        lessons: lessons.length,
        questions: questions.length,
      },
      promotedPatterns,
      topTags: Array.from(tagCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([tag, count]) => ({ tag, count })),
      danglingEdges: danglingEdges.slice(0, 12),
      lowUtilityQuestions,
    };

    return summary;
  }

  /**
   * "Setup Project" — Register a repo/workspace root, scan its structure & docs non-destructively,
   * propose a hierarchical taxonomy (e.g. wz2100 -> vehicles -> chassis), and return a structured
   * Agent Brain Setup Mission so the user's AI agent can populate Compiled Truth dossiers cleanly.
   */
  setupProjectWorkspace({ workspace, name, rootDir, description = "", taxonomyHints = [] }) {
    const absRoot = path.resolve(rootDir);
    if (!fs.existsSync(absRoot) || !fs.statSync(absRoot).isDirectory()) {
      throw new Error(`Workspace root directory does not exist: ${absRoot}`);
    }

    const wsSlug = slugify(workspace || name || path.basename(absRoot));
    const wsName = name || path.basename(absRoot);

    const discoveredDocs = [];
    const discoveredBlueprints = [];
    const discoveredGlbDirs = new Set();
    const suggestedTaxonomies = new Set(taxonomyHints.map(String).filter(Boolean));

    const scan = (dir, depth) => {
      if (depth > 4) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const relDir = path.relative(absRoot, dir).replace(/\\/g, "/");
      for (const e of entries) {
        if (e.isDirectory()) {
          if (SKIP_SCAN_DIRS.has(e.name) || e.name.startsWith(".")) continue;
          scan(path.join(dir, e.name), depth + 1);
        } else if (e.isFile()) {
          const relFile = relDir ? `${relDir}/${e.name}` : e.name;
          if (
            depth <= 2 &&
            /^(AGENTS|README|ARCHITECTURE|DESIGN|STYLE|LORE).*\.md$/i.test(e.name)
          ) {
            discoveredDocs.push(relFile);
          } else if (e.name === "blueprint.json" || e.name.endsWith(".bp.toml")) {
            discoveredBlueprints.push(relFile);
            if (relDir) suggestedTaxonomies.add(relDir);
          } else if (e.name.endsWith(".glb") && relDir) {
            discoveredGlbDirs.add(relDir);
          }
        }
      }
    };
    scan(absRoot, 0);

    // Derive clean top-level taxonomy candidates from discovered GLB / blueprint dirs
    for (const gd of Array.from(discoveredGlbDirs).slice(0, 20)) {
      const segs = gd
        .split("/")
        .filter((s) => !["public", "assets", "models", "remake", "src", "dist"].includes(s.toLowerCase()));
      if (segs.length > 0 && segs.length <= 3) {
        suggestedTaxonomies.add(segs.join("/"));
      }
    }

    const catalog = this.loadCatalog();
    const wsEntry = {
      slug: wsSlug,
      name: wsName,
      rootDir: absRoot,
      description: description || `Workspace registered at ${absRoot}`,
      taxonomyHints: Array.from(suggestedTaxonomies).sort().slice(0, 24),
      discoveredDocs: discoveredDocs.slice(0, 15),
      discoveredBlueprints: discoveredBlueprints.slice(0, 30),
      discoveredGlbDirCount: discoveredGlbDirs.size,
      status: "onboarding_pending",
      createdAt: catalog.workspaces[wsSlug]?.createdAt || nowIso(),
      updatedAt: nowIso(),
    };
    catalog.workspaces[wsSlug] = wsEntry;
    this.saveCatalog(catalog);

    // Write starter workspace overview page in Brain
    const wsPage = this.upsertPage({
      id: `${wsSlug}/overview/workspace`,
      scope: wsSlug,
      type: "workspace",
      title: `Workspace: ${wsName}`,
      taxonomy: [wsSlug],
      tags: ["workspace", wsSlug],
      confidence: "verified",
      compiledTruth:
        `Root: \`${absRoot}\`\n` +
        `${wsEntry.description}\n` +
        `Discovered docs (${wsEntry.discoveredDocs.length}): ${wsEntry.discoveredDocs.slice(0, 8).join(", ") || "none"}.\n` +
        `Discovered blueprints: ${wsEntry.discoveredBlueprints.length} · GLB asset folders: ${wsEntry.discoveredGlbDirCount}.\n` +
        `Taxonomy paths: ${wsEntry.taxonomyHints.slice(0, 10).join(", ") || "to be classified during agent onboarding"}.`,
      appendTimeline: `SETUP | Registered workspace '${wsSlug}' at ${absRoot}.`,
    });

    const agentPrompt = [
      `Set up the BlueDraft Design Brain for workspace "${wsName}" (scope: \`${wsSlug}\`, root: \`${absRoot}\`):`,
      `1. Read the key repo guidance/docs found here: ${wsEntry.discoveredDocs.slice(0, 8).join(", ") || "README.md / AGENTS.md"}.`,
      `2. Extract the project's core engineering & aesthetic truths (scale/silhouette rules, faction or product material rules, recurring mechanisms, interior/ergonomic rules, known asset pitfalls) and save them as clean Compiled Truth pages via \`brain_upsert\` under scope \`${wsSlug}\` (\`preference\`, \`pattern\`, \`lesson\`).`,
      `3. Ask me 2–4 concise alignment questions about anything ambiguous (e.g. default Russian-doll detail level, visual style boundaries, taxonomy tree like \`${wsSlug} -> vehicles -> chassis\`) and record my answers via \`brain_record_answer\`.`,
      `4. Classify existing BlueDraft projects into clean taxonomy paths using the Companion catalog (e.g. \`vehicles/chassis\`, \`vehicles/propulsions\`, \`buildings\`) and run \`brain_dream\` so future \`plan_missing\` calls automatically leverage this workspace brain.`,
    ].join("\n");

    return { workspace: wsEntry, workspacePage: wsPage, agentPrompt };
  }

  /**
   * Seed the verified Mechanical, Horological & Structural Engineering Reference Pack
   * into `global/patterns/` so `brain_brief` retrieves real engineering tolerances &
   * mechanism decompositions instead of guessing ("au doigt mouillé").
   */
  seedMechanicalKnowledgePack({ force = false } = {}) {
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const seededIds = [];

    for (const entry of MECHANICAL_KNOWLEDGE_PACK) {
      const existing = this.getPage(entry.id);
      if (existing && !force) {
        skipped++;
        continue;
      }
      this.upsertPage({
        ...entry,
        appendTimeline: existing
          ? "SEED | Refreshed verified mechanical engineering reference pack."
          : "SEED | Pre-filled verified mechanical engineering reference pack.",
      });
      if (existing) updated++;
      else added++;
      seededIds.push(entry.id);
    }

    if (added > 0 || updated > 0) {
      this.dream({ scope: "global" });
    }

    return {
      totalPackPages: MECHANICAL_KNOWLEDGE_PACK.length,
      added,
      updated,
      skipped,
      seededIds,
    };
  }

  /**
   * Seed minimal generic baseline + verified mechanical reference pack when brain is empty.
   */
  seedStarterIfEmpty(sampleManifest = null) {
    const existing = this.listPages({ scope: "all" });
    if (existing.length > 0) return false;

    this.upsertPage({
      id: "global/lessons/isolate-subpart-edge-diff",
      scope: "global",
      type: "lesson",
      title: "Always Diff Isolated Sub-Parts (Macro IoU Hides Sub-Part Drift)",
      tags: ["diff_edges", "subparts", "silhouette", "qa_gate"],
      confidence: "confirmed_by_user",
      compiledTruth:
        "A high full-assembly Silhouette IoU (e.g. 0.997) can completely hide severe drift on small removable or internal sub-parts. Always generate dedicated ortho references and run `bluedraft diff-edges --parts <subpart>` before sculpting finishes.",
      appendTimeline: "SEED | Distilled from BD-01 v1 -> v2 verification pass.",
    });

    this.upsertPage({
      id: "global/preferences/russian-doll-depth-first",
      scope: "global",
      type: "preference",
      title: "Confirm Russian-Doll Detail Depth Before Modeling Interiors",
      tags: ["russian_doll", "planning", "scope", "interiors"],
      confidence: "confirmed_by_user",
      compiledTruth:
        "Before sculpting internal cavities or sub-assemblies, explicitly ask the user which level of Russian-doll depth they want: outer shell only, shell + functional interior, or full sub-component teardown.",
      appendTimeline: "SEED | Core BlueDraft planning discipline.",
    });

    this.seedMechanicalKnowledgePack({ force: false });

    if (sampleManifest) {
      this.ingestProject(sampleManifest, { scope: "samples" });
    }
    this.dream({ scope: "all" });
    return true;
  }
}
