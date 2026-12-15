// Authoritative local database. The old .index.sqlite is never opened here.
// Each transaction records a durable mirror intent before the Markdown export.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { hash } from "./embedding.mjs";
import { prepareVectors } from "./recognition.mjs";

const schema = `
CREATE TABLE IF NOT EXISTS pages (
  docid INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, scope TEXT NOT NULL, type TEXT NOT NULL,
  title TEXT NOT NULL, taxonomy_json TEXT NOT NULL, tags_json TEXT NOT NULL, confidence TEXT NOT NULL,
  compiled_truth TEXT NOT NULL, timeline TEXT NOT NULL, file_path TEXT UNIQUE NOT NULL,
  updated_at TEXT NOT NULL, revision INTEGER NOT NULL, exported TEXT
);
CREATE INDEX IF NOT EXISTS page_scope ON pages(scope,type);
CREATE TABLE IF NOT EXISTS edges (
  src TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  rel TEXT NOT NULL, dst TEXT NOT NULL, PRIMARY KEY(src,rel,dst)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS edge_dst ON edges(dst);
CREATE TABLE IF NOT EXISTS page_events (
  revision INTEGER PRIMARY KEY, id TEXT NOT NULL, at TEXT NOT NULL, action TEXT NOT NULL,
  appended TEXT, previous TEXT
);
CREATE INDEX IF NOT EXISTS events_by_page ON page_events(id,revision);
CREATE TABLE IF NOT EXISTS pending_export (
  id TEXT PRIMARY KEY, file_path TEXT UNIQUE NOT NULL, expected TEXT, body TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
  id UNINDEXED, title, tags_json, taxonomy_json, compiled_truth, timeline,
  content='pages', content_rowid='docid'
);
CREATE TRIGGER IF NOT EXISTS page_removed BEFORE DELETE ON pages BEGIN
  INSERT INTO pages_fts(pages_fts,rowid,id,title,tags_json,taxonomy_json,compiled_truth,timeline)
    VALUES('delete',old.docid,old.id,old.title,old.tags_json,old.taxonomy_json,old.compiled_truth,old.timeline);
END;
CREATE TRIGGER IF NOT EXISTS page_inserted AFTER INSERT ON pages BEGIN
  INSERT INTO pages_fts(rowid,id,title,tags_json,taxonomy_json,compiled_truth,timeline)
    VALUES(new.docid,new.id,new.title,new.tags_json,new.taxonomy_json,new.compiled_truth,new.timeline);
END;
CREATE TRIGGER IF NOT EXISTS page_changing BEFORE UPDATE OF revision ON pages BEGIN
  INSERT INTO pages_fts(pages_fts,rowid,id,title,tags_json,taxonomy_json,compiled_truth,timeline)
    VALUES('delete',old.docid,old.id,old.title,old.tags_json,old.taxonomy_json,old.compiled_truth,old.timeline);
END;
CREATE TRIGGER IF NOT EXISTS page_changed AFTER UPDATE OF revision ON pages BEGIN
  INSERT INTO pages_fts(rowid,id,title,tags_json,taxonomy_json,compiled_truth,timeline)
    VALUES(new.docid,new.id,new.title,new.tags_json,new.taxonomy_json,new.compiled_truth,new.timeline);
END;
`;

export function transaction(db, fn) {
  if (db.isTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
}

export function openStore(root) {
  const file = path.join(root, "brain.sqlite");
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error("Unsafe Brain database path");
  fs.closeSync(fs.openSync(file, "a", 0o600));
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL");
    // WAL must be selected outside a transaction. Concurrent first starts may race.
    for (let attempt = 0; ; attempt++) {
      try {
        db.exec("PRAGMA journal_mode=WAL");
        break;
      } catch (error) {
        if (error.errcode !== 5 || attempt >= 5) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (attempt + 1));
      }
    }
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version > 1) throw Error("Newer Brain schema requires a newer client");
    if (!version)
      transaction(db, () => {
        db.exec(schema);
        prepareVectors(db);
        db.exec("PRAGMA user_version=1");
      });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function safeFile(root, rel) {
  if (path.isAbsolute(rel) || rel.split(/[\\/]/).some((s) => !s || s.startsWith(".")) || !rel.endsWith(".md"))
    throw Error("Invalid Brain mirror path");
  let current = root;
  for (const name of rel.split(path.sep)) {
    current = path.join(current, name);
    if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Linked Brain mirror refused");
  }
  return current;
}

function fingerprint(file) {
  try {
    return hash(fs.readFileSync(file));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

export function changed(id) {
  const e = Error(
    "Brain conflict for " + id + ". Preserve manual changes and reconcile the page before retrying."
  );
  e.code = "BRAIN_CONFLICT";
  return e;
}

export function guardMirror(brain, id, rel, saved) {
  const file = safeFile(brain.brainDir, rel);
  if (brain.db.prepare("SELECT 1 FROM pending_export WHERE id=?").get(id) || fingerprint(file) !== (saved ?? null))
    throw changed(id);
}

export function writeRow(db, page, rel, before, action, raw = null) {
  if (
    !page.id.startsWith(page.scope + "/") ||
    (before && (before.scope !== page.scope || rel !== before.file_path))
  )
    throw Error("Brain page scope or path mismatch for " + page.id);
  const prior = before?.timeline || "";
  const appended = page.timeline.startsWith(prior)
    ? page.timeline.slice(prior.length).replace(/^\n/, "")
    : page.timeline;
  const previous =
    before && (before.compiled_truth !== page.compiledTruth || !page.timeline.startsWith(prior))
      ? JSON.stringify({
          title: before.title,
          truth: before.compiled_truth,
          timeline: page.timeline.startsWith(prior) ? undefined : prior,
        })
      : null;
  const rev = db
    .prepare("INSERT INTO page_events(id,at,action,appended,previous) VALUES(?,?,?,?,?)")
    .run(page.id, page.updated_at, action, appended, previous).lastInsertRowid;
  db.prepare(
    "INSERT INTO pages(id,scope,type,title,taxonomy_json,tags_json,confidence,compiled_truth,timeline,file_path,updated_at,revision,exported) " +
      "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET type=excluded.type,title=excluded.title," +
      "taxonomy_json=excluded.taxonomy_json,tags_json=excluded.tags_json,confidence=excluded.confidence,compiled_truth=excluded.compiled_truth," +
      "timeline=excluded.timeline,updated_at=excluded.updated_at,revision=excluded.revision,exported=excluded.exported"
  ).run(
    page.id,
    page.scope,
    page.type,
    page.title,
    JSON.stringify(page.taxonomy),
    JSON.stringify(page.tags),
    page.confidence,
    page.compiledTruth,
    page.timeline,
    rel,
    page.updated_at,
    rev,
    raw === null ? (before?.exported ?? null) : hash(raw)
  );
  db.prepare("DELETE FROM edges WHERE src=?").run(page.id);
  const edge = db.prepare("INSERT OR IGNORE INTO edges(src,rel,dst) VALUES(?,?,?)");
  for (const e of page.edges) edge.run(page.id, e.rel, e.target);
}

// Only new Markdown is adopted automatically. Changed documents require an
// explicit import. A deletion on disk must never erase authoritative SQL.
export function importMirrors(brain, parse, fromPath, acceptId) {
  const { db, brainDir: root } = brain;
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path.relative(root, file));
    }
  }
  return transaction(db, () => {
    walk(root);
    const pending = new Set(
      db
        .prepare("SELECT file_path FROM pending_export")
        .all()
        .map((r) => r.file_path)
    );
    const rows = new Map(
      db
        .prepare("SELECT id,file_path,exported FROM pages")
        .all()
        .map((r) => [r.file_path, r])
    );
    let imported = 0;
    const conflicts = [];
    for (const rel of files) {
      const prev = rows.get(rel);
      rows.delete(rel);
      if (pending.has(rel)) continue;
      if (acceptId && !prev) continue;
      const file = safeFile(root, rel);
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, "utf8");
      if (prev && prev.exported === hash(raw)) continue;
      const p = parse(raw, fromPath(rel));
      if (
        (prev && prev.id !== acceptId) ||
        p.id !== (prev?.id ?? fromPath(rel)) ||
        !p.id.startsWith(p.scope + "/")
      ) {
        conflicts.push(prev?.id ?? rel);
        continue;
      }
      const full = prev ? db.prepare("SELECT * FROM pages WHERE id=?").get(prev.id) : null;
      if (full?.timeline && !(p.timeline === full.timeline || p.timeline.startsWith(full.timeline + "\n")))
        throw changed(p.id);
      writeRow(db, p, rel, full, "import", raw);
      imported++;
    }
    for (const r of rows.values()) if (!pending.has(r.file_path)) conflicts.push(r.id);
    return { imported, conflicts };
  });
}

export function queueMirror(db, id, rel, expected, body) {
  db.prepare("INSERT INTO pending_export VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").run(
    id,
    rel,
    expected ?? null,
    body
  );
}

export function flushMirrors(brain) {
  const { db, brainDir: root } = brain;
  if (!db.prepare("SELECT 1 FROM pending_export LIMIT 1").get()) return [];
  return transaction(db, () => {
    const conflicts = [];
    for (const { id, file_path: rel, expected, body } of db.prepare("SELECT * FROM pending_export").all()) {
      const file = safeFile(root, rel),
        target = body === null ? null : hash(body),
        disk = fingerprint(file);
      if (disk !== target) {
        if (disk !== expected) {
          conflicts.push(id);
          continue;
        }
        if (body === null) fs.unlinkSync(file);
        else {
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
          const temp = file + "." + randomUUID() + ".tmp";
          try {
            // SQL is durable before export. The mirror uses atomic replacement
            // but does not need another device flush. Missing files on restart
            // are reported as conflicts, never treated as page deletions.
            fs.writeFileSync(temp, body, { flag: "wx", mode: 0o600 });
            if (fingerprint(file) !== expected) {
              conflicts.push(id);
              continue;
            }
            fs.renameSync(temp, file);
          } finally {
            if (fs.existsSync(temp)) fs.unlinkSync(temp);
          }
        }
      }
      db.prepare("UPDATE pages SET exported=? WHERE id=?").run(target, id);
      db.prepare("DELETE FROM pending_export WHERE id=?").run(id);
    }
    return conflicts;
  });
}
