// Each component gets its own vector. A rare assembly or surface must survive even
// when it occupies a tiny fraction of the project. All scores are advisory.
import { cosine, dimensions, loadEncoder, hash } from "./embedding.mjs";

export function prepareVectors(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS signatures (model TEXT, digest TEXT, vector BLOB NOT NULL, PRIMARY KEY(model,digest))"
  );
}

export function vectorStore(db, dir) {
  let encoder;
  try {
    encoder = loadEncoder(dir);
  } catch (error) {
    return { id: null, warning: error.message };
  }
  if (!encoder) return { id: null };
  const read = db.prepare("SELECT vector FROM signatures WHERE model=? AND digest=?");
  const write = db.prepare("INSERT OR IGNORE INTO signatures VALUES(?,?,?)");
  const recent = new Map();
  // Queries never enter the persistent index. Only content-addressed document
  // features are reusable. Authorization is applied to documents before scoring.
  function encode(text, persist = true) {
    if (!text) return null;
    if (!persist) return encoder.encode(text);
    const digest = hash(text);
    if (recent.has(digest)) return recent.get(digest);
    const bytes = read.get(encoder.id, digest)?.vector;
    let vec;
    if (bytes?.byteLength === dimensions * 4) {
      vec = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    } else {
      vec = encoder.encode(text);
      if (vec) write.run(encoder.id, digest, vec);
    }
    if (recent.size >= 16384) recent.clear();
    recent.set(digest, vec);
    return vec;
  }
  return { id: encoder.id, encode };
}

export function embedFeatures(store, features) {
  if (!store?.id) return [];
  const seen = new Set(),
    rows = [];
  for (const feature of features) {
    const text = String(feature.text || "")
      .trim()
      .slice(0, 480);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const vector = store.encode(text);
    if (vector) rows.push({ ...feature, text, vector });
  }
  return rows;
}

export function queryVectors(store, terms) {
  if (!store?.id || !terms.length) return null;
  const phrase = store.encode(terms.join(" "), false);
  if (!phrase) return null;
  const entries = terms
    .slice(0, 8)
    .map((term) => [term, terms.length === 1 ? phrase : store.encode(term, false)])
    .filter(([, v]) => v);
  return entries.length ? { phrase, tokens: entries.map((e) => e[1]), terms: entries.map((e) => e[0]) } : null;
}

// Late interaction: independently ground each significant word, also require
// a convincing match for the phrase. One shared material alone is weak evidence.
export function compareFeatures(query, features) {
  if (!query || !features.length) return null;
  const maxima = query.tokens.map(() => 0);
  let best = null,
    phrase = 0;
  for (const row of features) {
    const sim = cosine(query.phrase, row.vector);
    if (sim > phrase) {
      phrase = sim;
      best = row;
    }
    if (query.tokens[0] !== query.phrase) {
      for (let i = 0; i < maxima.length; i++) maxima[i] = Math.max(maxima[i], cosine(query.tokens[i], row.vector));
    }
  }
  if (!best) return null;
  if (query.tokens[0] === query.phrase) maxima[0] = phrase;
  const coverage = maxima.reduce((s, x) => s + x, 0) / maxima.length;
  const score = 0.5 * phrase + 0.25 * Math.min(...maxima) + 0.25 * coverage;
  return { score, phrase, coverage, weakest: Math.min(...maxima), best };
}

// A structural comparison is only meaningful for two solved, non-proxy parts.
// Compare dimensionless envelopes so rotation and units do not affect the score.
export function structuralComparison(source, candidate) {
  const proportions = (part) => {
    if (
      part?.detail_level === "proxy" ||
      !Array.isArray(part?.size) ||
      part.size.length !== 3 ||
      part.size.some((x) => !Number.isFinite(x) || x <= 0)
    )
      return null;
    const dims = [...part.size].sort((a, b) => a - b);
    return dims.slice(0, 2).map((d) => d / dims[2]);
  };
  const a = proportions(source),
    b = proportions(candidate);
  if (!a || !b) return null;
  const ratio = Math.max(...a.map((v, i) => Math.max(v / b[i], b[i] / v)));
  const shape = source.shape && candidate.shape ? source.shape === candidate.shape : null;
  return { ratio, shape, similarity: (shape === false ? 0.75 : 1) / ratio };
}

// A shared term is embedded and scored once per authorized snapshot, even if
// hundreds of components use it. Keep the winning words, including weak ones,
// so a caller can distinguish positive evidence from a missing feature.
export function buildVocabulary(store, rows, vocabulary) {
  const dictionary = new Map(),
    vectors = [];
  for (const row of rows) {
    const postings = [];
    const seen = new Set();
    for (const { words, weight, field } of vocabulary(row)) {
      for (const word of words) {
        if (seen.has(word)) continue;
        seen.add(word);
        if (!dictionary.has(word)) {
          // Individual word vectors already exist in the pinned table.
          const v = store.encode(word, false);
          dictionary.set(word, v ? vectors.push(v) - 1 : -1);
        }
        const index = dictionary.get(word);
        if (index >= 0) postings.push({ index, word, weight, field });
      }
    }
    row.postings = postings;
  }
  return vectors;
}

export function scoreVocabulary(vectors, query) {
  return query.tokens.map((token) => {
    const scores = new Float32Array(vectors.length);
    for (let i = 0; i < vectors.length; i++) scores[i] = cosine(vectors[i], token);
    return scores;
  });
}

export function explainTerms(matrix, postings) {
  const hits = [];
  let sum = 0,
    supported = 0,
    identity = false;
  for (const scores of matrix) {
    let best = 0,
      hit = null;
    for (const posting of postings) {
      const score = posting.weight * scores[posting.index];
      if (score > best) {
        best = score;
        hit = posting;
      }
    }
    sum += best;
    if (best >= 0.4) supported++;
    if (best >= 0.65 && hit.field === "identity") identity = true;
    hits.push({ score: best, word: hit?.word, field: hit?.field });
  }
  return { hits, identity, supported, coverage: sum / hits.length };
}
