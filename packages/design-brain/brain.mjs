import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  transaction,
  openStore,
  importMirrors,
  guardMirror,
  changed,
  writeRow,
  queueMirror,
  flushMirrors,
} from "./store.mjs";
import { vectorStore, embedFeatures, queryVectors, compareFeatures } from "./recognition.mjs";
import { shaderPlan } from "./shaders.mjs";
import { MECHANICAL_KNOWLEDGE_PACK } from "./mechanical-knowledge-pack.mjs";

export const DEFAULT_BRAIN_DIR = process.env.BLUEDRAFT_BRAIN_DIR || path.join(os.homedir(), ".bluedraft", "brain");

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
    if (/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.~-]+)+$/.test(target) && !seenEdges.has(k)) {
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
  if (parts.some((p) => p === "." || p === ".." || p.includes("\\"))) throw Error("Invalid Brain page ID");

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

function atomicWrite(file, body) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, body, { flag: "wx", mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

export class DesignBrain {
  constructor(brainDir = DEFAULT_BRAIN_DIR, { modelDir, stateDir } = {}) {
    this.brainDir = path.resolve(brainDir);
    fs.mkdirSync(this.brainDir, { recursive: true, mode: 0o700 });
    this.dbPath = path.join(this.brainDir, "brain.sqlite");
    this.db = openStore(this.brainDir);
    // Old Companion processes can still be running. Never fork their catalog
    // or release ledger into a stale copy. Fresh installations use a separate root.
    const legacy = ["catalog.json", "project-space.json", "studio-releases.json"].some((name) =>
      fs.existsSync(path.join(this.brainDir, name))
    );
    const appDir =
      this.brainDir === path.join(os.homedir(), ".bluedraft", "brain")
        ? path.join(os.homedir(), ".bluedraft", "companion")
        : path.join(this.brainDir, ".companion");
    this.stateDir = path.resolve(stateDir || (legacy ? this.brainDir : appDir));
    this.catalogPath = path.join(this.stateDir, "catalog.json");
    this.modelDir = modelDir;
    try {
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      this.reindexFromDisk();
    } catch (e) {
      this.close();
      throw e;
    }
  }

  get vectors() {
    return (this._vectors ??= vectorStore(this.db, this.modelDir));
  }
  close() {
    this.db.close();
  }

  reindexFromDisk(acceptId) {
    const pending = flushMirrors(this);
    const result = importMirrors(this, parseBrainMarkdown, canonicalIdFromRelPath, acceptId);
    this.mirrorConflicts = [...new Set([...pending, ...result.conflicts])];
    return { ...result, conflicts: this.mirrorConflicts };
  }

  write(fn) {
    if (this.db.isTransaction) return fn();
    const result = transaction(this.db, () => {
      // A different process can commit between its SQL update and mirror drain.
      // Replaying the queue is idempotent, including a crash just after rename.
      flushMirrors(this);
      this.pending = new Set();
      try {
        return fn();
      } finally {
        this.pending = null;
      }
    });
    const conflicts = flushMirrors(this);
    if (conflicts.length) this.mirrorConflicts = [...new Set([...this.mirrorConflicts, ...conflicts])];
    return result;
  }

  withCatalog(fn) {
    if (this.catalogSnapshot) return fn();
    this.catalogSnapshot = this.loadCatalog();
    try {
      return fn();
    } finally {
      this.catalogSnapshot = null;
    }
  }

  loadCatalog() {
    if (this.catalogSnapshot) return this.catalogSnapshot;
    try {
      const data = JSON.parse(fs.readFileSync(this.catalogPath, "utf8"));
      return {
        version: 1,
        workspaces: data.workspaces || {},
        classifications: data.classifications || {},
      };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return { version: 1, workspaces: {}, classifications: {} };
    }
  }

  saveCatalog(catalog) {
    atomicWrite(this.catalogPath, JSON.stringify(catalog, null, 2));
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

  removeWorkspace(...args) {
    return this.write(() => this._removeWorkspace(...args));
  }
  _removeWorkspace(slug) {
    const clean = slugify(slug);
    const cat = this.loadCatalog();
    if (!cat.workspaces[clean]) return false;
    delete cat.workspaces[clean];
    this.saveCatalog(cat);
    return true;
  }

  setClassification(...args) {
    return this.write(() => this._setClassification(...args));
  }
  _setClassification(projectKey, patch) {
    const cat = this.loadCatalog();
    // Store overrides only. An absent field inherits from the project
    // manifest or repository. A tag edit must never unarchive or refile it.
    const prev = cat.classifications[projectKey] || {};
    const next = {
      workspace: patch.workspace !== undefined ? slugify(patch.workspace) : prev.workspace,
      taxonomy:
        patch.taxonomy !== undefined
          ? (Array.isArray(patch.taxonomy) ? patch.taxonomy : String(patch.taxonomy).split("/"))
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
          : prev.displayName,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : prev.pinned,
      archived: patch.archived !== undefined ? Boolean(patch.archived) : prev.archived,
      notes: patch.notes !== undefined ? String(patch.notes || "").trim() : prev.notes,
      updatedAt: nowIso(),
    };
    cat.classifications[projectKey] = next;
    this.saveCatalog(cat);
    return next;
  }

  hydrateRow(row) {
    if (!row) return null;
    const edgeRows = this.db.prepare("SELECT rel, dst as target FROM edges WHERE src = ?").all(row.id);
    const backlinks = this.db.prepare("SELECT src, rel FROM edges WHERE dst = ?").all(row.id);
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
      filePath: path.join(this.brainDir, row.file_path),
      revision: row.revision,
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
    const rows = this.db.prepare(`SELECT * FROM pages ${where} ORDER BY updated_at DESC, id ASC`).all(...params);
    const visible = this.visibility(scope);
    return rows.map((r) => this.hydrateRow(r)).filter(visible);
  }

  /**
   * Two-layer Compiled Truth upsert:
   * - Rewrites Compiled Truth (above the `---` line) cleanly.
   * - Preserves existing Timeline (below `---`) and appends any new timeline event(s).
   * - Immediately updates SQLite FTS5 + typed edge table.
   */
  upsertPage(...args) {
    return this.write(() => this._upsertPage(...args));
  }
  _upsertPage({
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
    expectedRevision,
  }) {
    const safeScope = scope ? slugify(scope) : "global";
    const safeType = VALID_PAGE_TYPES.includes(type) ? type : "pattern";
    const relPath = pageIdToRelativePath(
      id || `${safeScope}/${TYPE_PLURAL[safeType]}/${slugify(title)}`,
      safeScope,
      safeType
    );
    const canonicalId = canonicalIdFromRelPath(relPath);
    const before = this.db.prepare("SELECT * FROM pages WHERE id=?").get(canonicalId);
    if (!canonicalId.startsWith(safeScope + "/")) throw Error("Brain page scope mismatch");
    const existing = this.hydrateRow(before);
    if (expectedRevision !== undefined && expectedRevision !== (existing?.revision ?? 0))
      throw changed(canonicalId);
    if (!this.pending.has(canonicalId)) guardMirror(this, canonicalId, relPath, before?.exported);

    const mergedTimelineLines = existing?.timeline ? existing.timeline.split("\n") : [];
    const additions = Array.isArray(appendTimeline) ? appendTimeline : appendTimeline ? [appendTimeline] : [];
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

    const mergedTags = [
      ...new Set([...(existing?.tags || []), ...(tags || [])].map((t) => slugify(t)).filter(Boolean)),
    ];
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
      compiledTruth:
        compiledTruth !== undefined && compiledTruth !== "" ? compiledTruth : existing?.compiledTruth || "",
      timeline: mergedTimelineLines.join("\n"),
    };

    const body = serializeBrainMarkdown(finalPage);
    // Re-parse to derive exactly the same wiki edges as a subsequent import.
    const parsed = parseBrainMarkdown(body, canonicalId);
    writeRow(this.db, parsed, relPath, before, before ? "edit" : "create");
    queueMirror(this.db, canonicalId, relPath, before?.exported, body);
    this.pending.add(canonicalId);
    return this.getPage(canonicalId);
  }

  deletePage(...args) {
    return this.write(() => this._deletePage(...args));
  }
  _deletePage(id, expectedRevision) {
    const before = this.db.prepare("SELECT * FROM pages WHERE id=?").get(id);
    if (!before) return false;
    if (expectedRevision !== undefined && expectedRevision !== before.revision) throw changed(id);
    guardMirror(this, id, before.file_path, before.exported);
    this.db
      .prepare("INSERT INTO page_events(id,at,action,previous) VALUES(?,?,?,?)")
      .run(id, nowIso(), "delete", JSON.stringify(this.getPage(id)));
    this.db.prepare("DELETE FROM pages WHERE id=?").run(id);
    queueMirror(this.db, id, before.file_path, before.exported, null);
    return true;
  }

  mirrorText(id) {
    const page = this.getPage(id);
    if (!page) throw Error("Unknown Brain page");
    return serializeBrainMarkdown({
      ...page,
      updated_at: page.updatedAt,
      edges: page.edges.filter((e) => e.rel !== "references"),
    });
  }

  history(id) {
    return this.db
      .prepare("SELECT revision,at,action,appended,previous FROM page_events WHERE id=? ORDER BY revision")
      .all(id);
  }

  // Apply project boundaries to all brief channels, including global text
  // derived from projects and the one-hop graph, before ranking or truncating.
  visibility(scope, projectIds, excluded) {
    if ((!scope || scope === "all") && !projectIds && !excluded) return () => true;
    const denied = new Set(Array.isArray(excluded) ? excluded : [excluded]);
    const allowed = (id) => {
      if (scope && scope !== "all" && !id.startsWith(scope + "/") && !id.startsWith("global/")) return false;
      return !id.includes("/projects/") || (!denied.has(id) && (!projectIds || projectIds.has(id)));
    };
    return (page) => {
      if (!page || !allowed(page.id)) return false;
      if (page.edges.some((e) => e.target.includes("/projects/") && !allowed(e.target))) return false;
      const text = [page.title, page.compiledTruth, page.timeline, ...page.tags, ...page.taxonomy].join("\n");
      for (const ref of text.matchAll(/\[\[([\w.~-]+\/[\w.~/\x2d]+)\]\]|\b([\w.~-]+\/projects\/[\w.~-]+)/g))
        if (!allowed(ref[1] || ref[2])) return false;
      page.edges = page.edges.filter((e) => allowed(e.target));
      page.backlinks = page.backlinks.filter((e) => allowed(e.src));
      return true;
    };
  }

  // Invalidate scoped snapshots after any committed update from any connection.
  // Derived vectors are keyed by model and feature bytes, never by project name.
  pageVectors(scope, projectIds, excluded) {
    const key = JSON.stringify([scope, projectIds ? [...projectIds].sort() : null, excluded]);
    const revision = this.db.prepare("SELECT max(revision) AS r FROM page_events").get().r;
    if (this._dense?.key === key && this._dense.revision === revision) return this._dense.rows;
    const visible = this.visibility(scope, projectIds, excluded);
    const rows = [];
    const pages = this.listPages({ scope }).filter(
      (p) => ["pattern", "lesson", "project"].includes(p.type) && visible(p)
    );
    transaction(this.db, () => {
      for (const p of pages) {
        const texts = [p.title, p.tags.join(" "), ...p.compiledTruth.split(/\n+/).slice(0, 8)];
        rows.push({
          id: p.id,
          type: p.type,
          features: embedFeatures(
            this.vectors,
            texts.map((text) => ({ text }))
          ),
        });
      }
    });
    this._dense = { key, revision, rows };
    return rows;
  }

  /**
   * Hybrid Search (FTS5 BM25 + 1-hop typed knowledge graph boost + scope/confidence weighting)
   */
  search({ query = "", scope = null, types = null, limit = 12, projectIds, excluded, semantic = true } = {}) {
    const terms = String(query || "")
      .normalize("NFKC")
      .toLowerCase()
      .trim();
    const rawTokens = [...new Set(terms.match(/[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu) || [])].slice(0, 48);
    if (terms && !rawTokens.length) return [];
    const scoped = scope && scope !== "all";
    const allowed = (id) => !scoped || id.startsWith(scope + "/") || id.startsWith("global/");
    const visible = this.visibility(scope, projectIds, excluded);
    const checked = new Map();
    const permitted = (id) => {
      if (!checked.has(id)) {
        const p = this.getPage(id);
        checked.set(id, visible(p) ? p : null);
      }
      return checked.get(id);
    };
    const scoreMap = new Map(); // id -> { score, matchReasons: Set<string> }
    const addScore = (id, delta, reason) => {
      if (!scoreMap.has(id)) scoreMap.set(id, { score: 0, reasons: new Set() });
      const entry = scoreMap.get(id);
      entry.score += delta;
      if (reason) entry.reasons.add(reason);
    };

    if (rawTokens.length > 0) {
      const ftsQuery = rawTokens.map((t) => `"${t}"${/\d/.test(t) ? "" : "*"}`).join(" OR ");
      try {
        // FTS5 returns a smaller rank for a stronger match. Filter before
        // truncation so unrelated workspaces cannot crowd out a scoped hit.
        const filters = scoped ? ["(p.scope = ? OR p.scope = 'global')"] : [];
        const bind = scoped ? [scope] : [];
        if (types?.length) {
          filters.push("p.type IN (" + types.map(() => "?").join(",") + ")");
          bind.push(...types);
        }
        const rows = this.db
          .prepare(
            `
          SELECT f.id, bm25(pages_fts, 0, 3, 2.5, 2, 2, 0.8) AS rank
          FROM pages_fts f JOIN pages p ON p.id=f.id
          WHERE pages_fts MATCH ? ${filters.map((f) => "AND " + f).join(" ")}
          ORDER BY rank, f.id
        `
          )
          .iterate(ftsQuery, ...bind);
        for (const { id, rank } of rows) {
          if (scoreMap.size >= 40) break;
          if (!permitted(id)) continue;
          const strength = Math.max(0, -rank);
          addScore(id, 4 + (4 * strength) / (1 + strength), "fts5");
        }
        // IDs are unindexed metadata. Also support exact identifier lookups
        // when an opaque part/project code never appears in the prose.
        for (const row of this.db
          .prepare(
            "SELECT id FROM pages p WHERE (p.id=? OR p.id LIKE ? ESCAPE '!') " +
              filters.map((f) => "AND " + f).join(" ") +
              " ORDER BY id"
          )
          .all(terms, "%/" + terms.replace(/[!%_]/g, "!$&"), ...bind))
          if (permitted(row.id)) addScore(row.id, 12, "exact_id");
      } catch {
        // Fallback substring scan if FTS syntax rejects input
        for (const p of this.listPages({ scope })) {
          const hay = `${p.title} ${p.tags.join(" ")} ${p.compiledTruth}`.toLowerCase();
          const hits = rawTokens.filter((t) => hay.includes(t)).length;
          if (hits > 0) addScore(p.id, hits * 1.5, "substring");
        }
      }

      // Dense comparisons are advisory only. Never expand a product code by
      // similarity or learn a user preference from a nearest neighbour.
      if (semantic && !/\d/.test(terms) && this.vectors.id) {
        const q = queryVectors(this.vectors, rawTokens);
        const dense = [];
        for (const r of this.pageVectors(scope, projectIds, excluded)) {
          if (types && !types.includes(r.type)) continue;
          const match = compareFeatures(q, r.features);
          if (match && match.score >= 0.42) dense.push({ id: r.id, score: match.score });
        }
        for (const r of dense.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 4)) {
          if (!scoreMap.has(r.id)) addScore(r.id, 3.5 * r.score, "semantic");
          else if (rawTokens.length > 1) addScore(r.id, r.score * 2, "semantic");
        }
      }

      // 1-hop graph expansion from top direct FTS matches
      const directIds = [...scoreMap.keys()]
        .filter(
          (id) =>
            permitted(id) && (scoreMap.get(id).reasons.has("fts5") || scoreMap.get(id).reasons.has("exact_id"))
        )
        .slice(0, 8);
      for (const srcId of directIds) {
        const outEdges = this.db.prepare("SELECT rel, dst FROM edges WHERE src = ?").all(srcId);
        for (const e of outEdges) {
          if (allowed(e.dst)) addScore(e.dst, 1.8, `graph:${e.rel}`);
        }
        const inEdges = this.db.prepare("SELECT rel, src FROM edges WHERE dst = ?").all(srcId);
        for (const e of inEdges) {
          if (allowed(e.src)) addScore(e.src, 1.4, `backlink:${e.rel}`);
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
      const page = permitted(id);
      if (!page) continue;
      if (scope && scope !== "all" && page.scope !== scope && page.scope !== "global") continue;
      if (typeSet && !typeSet.has(page.type)) continue;

      if (scoped) {
        page.edges = page.edges.filter((e) => allowed(e.target));
        page.backlinks = page.backlinks.filter((e) => allowed(e.src));
      }
      let finalScore = info.score;
      if (scope && page.scope === scope) finalScore += 1.5; // workspace affinity
      if (page.confidence === "confirmed_by_user") finalScore += 1.2;
      else if (page.confidence === "verified") finalScore += 0.6;

      results.push({
        ...page,
        score: finalScore,
        matchReasons: Array.from(info.reasons),
      });
    }

    results.sort(
      (a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)
    );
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
      const legacy = [workspace, key].map((ws) => `${ws}/projects/${oldKey}`).filter((id) => this.getPage(id));
      if (legacy.length === 1) return legacy[0];
    }
    // Older live builds use [workspace, folder] as their taxonomy. Reuse a
    // uniquely tagged project dossier there. Never fuzzy-match across scopes.
    if (workspace !== "live" || !manifest.taxonomy?.[0] || !manifest.iteration) return direct;
    const owner = slugify(manifest.taxonomy[0]);
    const matches = this.listPages({ scope: owner, type: "project" }).filter(
      (p) => p.scope === owner && (p.id === `${owner}/projects/${key}` || p.taxonomy.at(-1) === key)
    );
    return matches.length === 1 ? matches[0].id : direct;
  }

  ingestProject(...args) {
    return this.write(() => this._ingestProject(...args));
  }
  _ingestProject(manifest, { scope = null } = {}) {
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
    const tags = [
      ...new Set([manifest.category, ...materials, ...jointKinds, ...(manifest.tags || [])].filter(Boolean)),
    ];

    const truthLines = [];
    if (bp?.envelope) {
      const env = bp.envelope;
      truthLines.push(
        `${env.width.toFixed(1)} × ${env.height.toFixed(1)} × ${env.depth.toFixed(1)} ${manifest.units} ${manifest.category} (` +
          `${bp.parts.length} parts, ${bp.joints.length} joints` +
          (bp.mass_balance
            ? `, ${bp.mass_balance.total_mass_g.toFixed(1)}g, CoM margin +${(bp.mass_balance.worst_open_margin ?? bp.mass_balance.closed_margin).toFixed(1)}${manifest.units}`
            : "") +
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
      const geoTxt = geo
        ? `geo ${geo.passed ? "PASS" : `FAIL(${geo.p0_count} P0)`} (${geo.watertight_meshes}/${geo.mesh_count} watertight, ${geo.total_tris} tris)`
        : "";
      const texTxt = tex
        ? `tex ${tex.passed ? "PASS" : `FAIL(${tex.p0_count} P0)`} (${tex.texel_density_min.toFixed(1)}-${tex.texel_density_max.toFixed(1)} px/${manifest.units})`
        : "";
      truthLines.push(`Verification: ${[geoTxt, texTxt].filter(Boolean).join("; ")}.`);
    }

    const edges = [];
    const patternId = (leaf) => {
      const shared = "global/patterns/" + leaf;
      return this.getPage(shared) ? shared : wsScope + "/patterns/" + leaf;
    };
    for (const m of materials.slice(0, 6)) {
      edges.push({ rel: "uses_material", target: patternId("material-" + m) });
    }
    for (const j of jointKinds) {
      edges.push({ rel: "uses_mechanism", target: patternId("joint-" + j) });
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
    const keepDossier =
      existing && (version || manifest.hasIterations || existing.timeline.includes("ITERATION |"));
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
  briefForPlan({
    scope = "global",
    query = "",
    category = "",
    taxonomy = [],
    planMissing = null,
    discover = true,
    projectIds,
    excluded,
  } = {}) {
    if (scope === "all" || !scope) scope = "global";
    const access = { projectIds: discover ? projectIds : new Set(), excluded };
    const terms = [
      query,
      category,
      ...(taxonomy || []),
      ...(planMissing?.decision_directions || []).map((d) => `${d.axis} ${d.trigger_evidence}`),
      ...(planMissing?.expandable_scopes || []).map((s) => s.scope_id),
    ]
      .filter(Boolean)
      .join(" ");

    const matches = terms.trim()
      ? this.search({
          query: terms,
          scope,
          ...access,
          limit: 18,
          types: discover ? null : ["lesson", "pattern", "preference", "question"],
        })
      : [];
    // A link or a shared taxonomy alone must not manufacture a recommendation.
    const anchors = (
      String(query)
        .toLowerCase()
        .match(/[\p{L}\p{N}]{3,}/gu) || []
    ).filter((t) => !["the", "with", "from", "and", "for"].includes(t));
    const relevant = matches.filter(
      (m) =>
        !anchors.length ||
        m.matchReasons.includes("semantic") ||
        m.matchReasons.includes("exact_id") ||
        anchors.some((t) => [m.title, m.tags.join(" "), m.compiledTruth].join(" ").toLowerCase().includes(t))
    );
    const preferences = relevant.filter(
      (m) => m.type === "preference" && m.matchReasons.some((r) => r === "fts5" || r === "exact_id")
    );
    const patterns = relevant.filter((m) => m.type === "pattern");
    const lessons = relevant.filter((m) => m.type === "lesson");
    const questions = relevant.filter((m) => m.type === "question");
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
        ...access,
        semantic: false,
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
        recommended_action: settledPref ? "confirm_default" : relevantLesson ? "ask_sharp_with_risk" : "ask_fresh",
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
      shaderSuggestions: shaderPlan({ query: terms }),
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
  recordAnswer(...args) {
    return this.write(() => this._recordAnswer(...args));
  }
  _recordAnswer({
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
  dream(...args) {
    return this.write(() => this._dream(...args));
  }
  _dream({ scope = "all" } = {}) {
    const pages = this.listPages({ scope });
    const projects = pages.filter((p) => p.type === "project");
    const lessons = pages.filter((p) => p.type === "lesson");
    const preferences = pages.filter((p) => p.type === "preference");
    const questions = pages.filter((p) => p.type === "question");

    // Count recurring material / mechanism edges across projects
    const tagCounts = new Map();
    // Never promote an asset-specific label to global memory. Bind the
    // derived hypothesis to its supporting projects, including old imports
    // whose unmaterialized placeholder edges still point into global/.
    const origins = new Map();
    for (const p of projects) {
      for (const t of p.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      for (const { rel, target } of p.edges) {
        if (!["uses_material", "uses_mechanism"].includes(rel)) continue;
        if (!target.startsWith(p.scope + "/patterns/") && !target.startsWith("global/patterns/")) continue;
        if (target.startsWith("global/") && this.getPage(target)) continue;
        const id = p.scope + "/patterns/" + target.split("/").pop();
        if (!origins.has(id)) origins.set(id, { scope: p.scope, rel, sources: new Set() });
        origins.get(id).sources.add(p.id);
      }
    }
    const promotedPatterns = [];
    for (const [id, { scope: owner, rel, sources }] of origins) {
      const existing = this.getPage(id);
      if (existing && !existing.edges.some((e) => e.rel === "derived_from")) continue;
      const label = id
        .split("/")
        .pop()
        .replace(/^(material|joint)-/, "")
        .replace(/-/g, " ");
      const kind = rel === "uses_material" ? "Material" : "Mechanism";
      const edges = [...sources].map((target) => ({ rel: "derived_from", target }));
      if (existing && edges.every((x) => existing.edges.some((e) => e.rel === x.rel && e.target === x.target)))
        continue;
      const pat = this.upsertPage({
        id,
        scope: owner,
        type: "pattern",
        title: kind + " Pattern: " + label,
        tags: [slugify(label), kind.toLowerCase()],
        confidence: existing?.confidence || "inferred",
        edges,
        compiledTruth:
          existing?.compiledTruth ||
          kind + " candidate " + label + ". Inspect an authorized specimen before applying it.",
        appendTimeline: "DREAM | Derived from project relationships.",
      });
      promotedPatterns.push(pat.id);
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

    const lowUtilityQuestions = questions.filter((q) => /Utility:\s*0%/.test(q.compiledTruth)).map((q) => q.id);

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
          if (depth <= 2 && /^(AGENTS|README|ARCHITECTURE|DESIGN|STYLE|LORE).*\.md$/i.test(e.name)) {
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

    const wsEntry = this.write(() => {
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
      return wsEntry;
    });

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
  seedMechanicalKnowledgePack(...args) {
    return this.write(() => this._seedMechanicalKnowledgePack(...args));
  }
  _seedMechanicalKnowledgePack({ force = false } = {}) {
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
  seedStarterIfEmpty(...args) {
    return this.write(() => this._seedStarterIfEmpty(...args));
  }
  _seedStarterIfEmpty(sampleManifest = null) {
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
