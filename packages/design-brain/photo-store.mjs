import { packContour, unpackContour } from "./photo-contour.mjs";
import { detailRevision, packRegions, unpackRegions } from "./detail-vectors.mjs";
import { oldPhotoPrint, validParentPrint } from "./photo-print.mjs";
import { randomUUID } from "node:crypto";
import { transaction } from "./store.mjs";
import { asUnit } from "./visual.mjs";
import { hash } from "./embedding.mjs";

// A signature is disposable. A supervised comparison is authored knowledge.
// Never rebuild the latter from a match, from Markdown, or from an index.
const ddl = String.raw`
CREATE TABLE IF NOT EXISTS photo_signatures (
  space TEXT NOT NULL, digest TEXT NOT NULL, pixel_key TEXT NOT NULL,
  vector BLOB NOT NULL, last_used INTEGER NOT NULL, print BLOB,
  PRIMARY KEY (space,digest)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS photo_retention ON photo_signatures(last_used);
CREATE TABLE IF NOT EXISTS photo_regions (
  space TEXT NOT NULL, digest TEXT NOT NULL, extractor TEXT NOT NULL,
  payload BLOB NOT NULL, checksum TEXT NOT NULL, indexed INTEGER NOT NULL,
  FOREIGN KEY(space,digest) REFERENCES photo_signatures(space,digest) ON DELETE CASCADE,
  PRIMARY KEY(space,digest)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS construction_patterns (
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, project TEXT NOT NULL,
  title TEXT NOT NULL, advice TEXT NOT NULL, falsifier TEXT NOT NULL,
  mode TEXT NOT NULL, version INTEGER NOT NULL, changed INTEGER NOT NULL,
  expected_count INTEGER NOT NULL, fingerprint TEXT NOT NULL, check_view TEXT NOT NULL DEFAULT 'unknown'
);
CREATE INDEX IF NOT EXISTS pattern_visibility ON construction_patterns(workspace,project,changed);
CREATE TABLE IF NOT EXISTS construction_examples (
  pattern_id TEXT NOT NULL REFERENCES construction_patterns(id) ON DELETE CASCADE,
  id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('for','against')), view TEXT NOT NULL,
  digest TEXT NOT NULL, pixel_key TEXT NOT NULL,
  space TEXT NOT NULL, vector BLOB NOT NULL, geometry TEXT NOT NULL, preview BLOB NOT NULL, print BLOB,
  PRIMARY KEY (pattern_id,id), UNIQUE (pattern_id,pixel_key)
) WITHOUT ROWID;
`;

function fingerprint(examples) {
  return hash(
    JSON.stringify(
      examples
        .map((ex) => [
          ex.id,
          ex.role,
          ex.view,
          ex.digest,
          ex.pixelKey,
          ex.space,
          hash(ex.vector),
          hash(JSON.stringify(ex.geometry)),
          hash(ex.preview),
          ...(ex.print ? [hash(ex.print)] : []),
        ])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    ),
  );
}

function conflict() {
  return Object.assign(new Error("This pattern changed. Reload its examples before editing."), {
    code: "PATTERN_CONFLICT",
  });
}

export function photoStore(db, { space, dimensions, limit = 8192 }) {
  transaction(db, () => {
    db.exec(ddl);
    if (
      !db
        .prepare("PRAGMA table_info(construction_patterns)")
        .all()
        .some((c) => c.name === "check_view")
    )
      db.exec("ALTER TABLE construction_patterns ADD COLUMN check_view TEXT NOT NULL DEFAULT 'unknown'");
    if (
      !db
        .prepare("PRAGMA table_info(photo_signatures)")
        .all()
        .some((c) => c.name === "contour")
    )
      db.exec("ALTER TABLE photo_signatures ADD COLUMN contour BLOB");
    for (const table of ["photo_signatures", "construction_examples"]) {
      if (
        !db
          .prepare("PRAGMA table_info(" + table + ")")
          .all()
          .some((c) => c.name === "print")
      )
        db.exec("ALTER TABLE " + table + " ADD COLUMN print BLOB");
    }
  });
  const signature = db.prepare(
    "SELECT pixel_key,vector,print,contour FROM photo_signatures WHERE space=? AND digest=?",
  );
  const insertSignature = db.prepare(
    `INSERT INTO photo_signatures(space,digest,pixel_key,vector,last_used,print,contour) VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(space,digest) DO UPDATE SET pixel_key=excluded.pixel_key,vector=excluded.vector,last_used=excluded.last_used,print=excluded.print,contour=excluded.contour`,
  );
  const trim = db.prepare(
    "DELETE FROM photo_signatures WHERE (space,digest) IN (SELECT space,digest FROM photo_signatures ORDER BY last_used ASC LIMIT max(0,(SELECT count(*) FROM photo_signatures)-?))",
  );
  // Avoid a WAL write per lookup. Flush a bounded list of touched keys
  // just before this connection could evict a descriptor. Evictions never
  // affect the independent, authored construction examples.
  const touched = new Set();
  const remember = (digest) => {
    touched.delete(digest);
    if (touched.size >= limit) touched.delete(touched.values().next().value);
    touched.add(digest);
  };
  const promote = db.prepare("UPDATE photo_signatures SET last_used=? WHERE space=? AND digest=?");
  const last = db.prepare("SELECT max(last_used) AS n FROM photo_signatures");
  const detailRead = db.prepare(
    "SELECT payload,checksum FROM photo_regions WHERE space=? AND digest=? AND extractor=?",
  );
  const detailWrite = db.prepare(
    "INSERT OR REPLACE INTO photo_regions SELECT space,digest,?,?,?,? FROM photo_signatures WHERE space=? AND digest=?",
  );
  const trimDetails = db.prepare(
    "DELETE FROM photo_regions WHERE (space,digest) IN (SELECT space,digest FROM photo_regions ORDER BY indexed DESC LIMIT -1 OFFSET 512)",
  );
  const all = db.prepare(
    "SELECT * FROM construction_patterns WHERE workspace=? AND project=? ORDER BY changed DESC,id",
  );
  const byId = db.prepare("SELECT * FROM construction_patterns WHERE workspace=? AND project=? AND id=?");
  const readExamples = db.prepare(
    "SELECT * FROM construction_examples WHERE pattern_id=? ORDER BY role DESC,id",
  );
  const insert = db.prepare(
    "INSERT INTO construction_examples(pattern_id,id,role,view,digest,pixel_key,space,vector,geometry,preview,print) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  );
  const remove = db.prepare("DELETE FROM construction_patterns WHERE id=? AND workspace=? AND project=?");
  const insertPattern = db.prepare(
    "INSERT INTO construction_patterns(id,workspace,project,title,advice,falsifier,mode,version,changed,expected_count,fingerprint,check_view) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
  );

  // Compare an atomic snapshot. A lazy SQL thumbnail getter can pick up a
  // different revision after a user edits, forgets or moves a lesson.
  // Cache at most the active scope. data_version covers other writers and
  // total_changes() covers this connection, including direct SQL repairs.
  const clock = db.prepare(
    "SELECT (SELECT data_version FROM pragma_data_version) AS dv,(SELECT schema_version FROM pragma_schema_version) AS sv,total_changes() AS tc",
  );
  let snapshot;
  const epoch = () => clock.get();
  const sameVersion = (a, b) => a.dv === b.dv && a.sv === b.sv;
  const sameClock = (a, b) => sameVersion(a, b) && a.tc === b.tc;
  // Re-indexing library signatures is independent of a pattern edit.
  // Only retain a hit across our own transaction if no callbacks can
  // update construction data and no other connection committed meanwhile.
  const triggers = db.prepare(`SELECT 1 FROM (
      SELECT type,tbl_name FROM sqlite_schema UNION ALL
      SELECT type,tbl_name FROM sqlite_temp_schema
    ) WHERE type='trigger' AND tbl_name IN ('photo_signatures','photo_regions') LIMIT 1`);
  function cacheWrite(work) {
    const safe = snapshot && !db.isTransaction && sameClock(snapshot.tag, epoch()) && !triggers.get();
    transaction(db, work);
    if (!safe || !snapshot) return;
    const after = epoch();
    if (sameVersion(snapshot.tag, after)) snapshot.tag = after;
  }
  function scopedRows(workspace, project) {
    // A rollback does not rewind total_changes(). Never publish a caller's
    // uncommitted snapshot or mask its private changes with a previous hit.
    const read = () => all.all(workspace, project).map(decode);
    if (db.isTransaction) return read();
    const before = epoch();
    if (
      snapshot &&
      sameClock(snapshot.tag, before) &&
      snapshot.workspace === workspace &&
      snapshot.project === project
    )
      return snapshot.rows.slice();
    snapshot = null;
    let rows;
    db.exec("BEGIN");
    try {
      rows = read();
      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
    let size = rows.length * 1024;
    for (const row of rows)
      for (const ex of row.examples) {
        size += ex.preview.byteLength + ex.vector.byteLength + (ex.print?.byteLength || 0) + 4096;
      }
    if (size <= 48 * 1024 * 1024 && sameClock(before, epoch())) {
      // Only decoded normalized rows, never raw queries. Service DTOs copy
      // the displayed fields and never hand out the internal typed arrays.
      for (const row of rows) {
        for (const ex of row.examples) Object.freeze(ex);
        Object.freeze(row.examples);
        Object.freeze(row);
      }
      snapshot = { tag: before, workspace, project, rows };
    }
    return rows.slice();
  }

  function decode(row) {
    if (!row) return null;
    const examples = [];
    let incomplete = false;
    for (const ex of readExamples.all(row.id)) {
      const vector = asUnit(ex.vector, dimensions);
      let geometry = null;
      try {
        geometry = JSON.parse(ex.geometry);
      } catch {
        incomplete = true;
      }
      const parent = geometry?.parent;
      if (
        ex.space !== space ||
        !vector ||
        !ex.preview?.length ||
        !geometry ||
        (parent && (!/^[a-f0-9]{64}$/.test(parent.pixelKey) || !validParentPrint(parent.print)))
      ) {
        incomplete = true;
        continue;
      }
      examples.push({
        id: ex.id,
        digest: ex.digest,
        pixelKey: ex.pixel_key,
        view: ex.view,
        role: ex.role,
        space: ex.space,
        vector,
        geometry,
        preview: ex.preview,
        print: ex.print,
        ...(geometry?.parent
          ? {
              parent: {
                pixelKey: geometry.parent.pixelKey,
                print: Buffer.from(geometry.parent.print, "base64"),
              },
            }
          : {}),
      });
    }
    return {
      id: row.id,
      title: row.title,
      advice: row.advice,
      check: row.falsifier,
      mode: row.mode,
      checkView: row.check_view,
      revision: row.version,
      updatedAt: row.changed,
      examples,
      incomplete:
        incomplete || examples.length !== row.expected_count || fingerprint(examples) !== row.fingerprint,
    };
  }

  function change({ workspace, project }, value, deleting) {
    snapshot = null;
    return transaction(db, () => {
      const { id, revision } = value;
      const previous = id && byId.get(workspace, project, id);
      if (id && (!previous || previous.version !== revision)) throw conflict();
      if (id) remove.run(id, workspace, project);
      if (deleting) return;
      const currentId = id || randomUUID();
      const version = (previous?.version || 0) + 1;
      const { title, advice, check, mode, examples } = value;
      insertPattern.run(
        currentId,
        workspace,
        project,
        title,
        advice,
        check,
        mode,
        version,
        Date.now(),
        examples.length,
        fingerprint(examples),
        value.checkView ?? "unknown",
      );
      for (const ex of examples) {
        insert.run(
          currentId,
          ex.id,
          ex.role,
          ex.view,
          ex.digest,
          ex.pixelKey,
          ex.space,
          ex.vector,
          JSON.stringify(ex.geometry),
          ex.preview,
          ex.print ?? null,
        );
      }
      return decode(byId.get(workspace, project, currentId));
    });
  }

  return {
    remember,
    lookup(digest) {
      const row = signature.get(space, digest);
      // Refresh disposable rows lazily, only after a new authorized read.
      // Saved pattern examples retain their original fingerprint.
      if (oldPhotoPrint(row?.print)) return null;
      const vector = row && asUnit(row.vector, dimensions);
      if (vector) remember(digest);
      return vector
        ? {
            pixelKey: row.pixel_key,
            space,
            vector,
            print: row.print,
            contour: unpackContour(digest, row.contour),
          }
        : null;
    },
    cache(rows) {
      if (!rows.length) return;
      cacheWrite(() => {
        let tick = Math.max(Date.now(), Number(last.get().n) || 0);
        for (const digest of touched) promote.run(++tick, space, digest);
        for (const r of rows)
          insertSignature.run(
            space,
            r.digest,
            r.pixelKey,
            r.vector,
            ++tick,
            r.print ?? null,
            packContour(r.digest, r.contour),
          );
        trim.run(limit);
      });
      touched.clear();
    },
    detail(digest) {
      const row = detailRead.get(space, digest, detailRevision);
      return row && hash(row.payload) === row.checksum ? unpackRegions(row.payload, dimensions) : null;
    },
    saveDetails(entries) {
      if (!entries.length) return;
      cacheWrite(() => {
        const now = Date.now();
        for (const { digest, payload } of entries)
          detailWrite.run(detailRevision, payload, hash(payload), now, space, digest);
        trimDetails.run();
      });
    },
    packDetails(regions) {
      const payload = packRegions(regions, dimensions);
      return { payload, regions: unpackRegions(payload, dimensions) };
    },
    list({ workspace, project }) {
      return scopedRows(workspace, project);
    },
    get({ workspace, project }, id) {
      return decode(byId.get(workspace, project, id));
    },
    save(scope, value) {
      return change(scope, value, false);
    },
    remove(scope, value) {
      return change(scope, value, true);
    },
  };
}
