// Offline Model2Vec inference. No dynamic code, package installation or network on a query.
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir, endianness } from "node:os";

export const modelId = "minishlab/potion-base-8M";
export const modelRevision = "bf8b056651a2c21b8d2565580b8569da283cab23";
export const modelFiles = {
  "model.safetensors": "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2",
  "tokenizer.json": "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50",
};
export const modelPath = () =>
  process.env.BLUEDRAFT_BRAIN_MODEL ?? join(homedir(), ".bluedraft", "models", "potion-base-8M");
export const hash = (data) => createHash("sha256").update(data).digest("hex");
export const dimensions = 256;
const cache = new Map();

export function loadEncoder(dir = modelPath()) {
  if (!dir || dir === "off" || !existsSync(dir)) return null;
  if (cache.has(dir)) return cache.get(dir);
  function checked(name) {
    const bytes = readFileSync(join(dir, name));
    if (hash(bytes) !== modelFiles[name]) throw Error("Unexpected model checksum for " + name);
    return bytes;
  }
  const data = checked("model.safetensors");
  const headerEnd = 8 + Number(data.readBigUInt64LE());
  const { embeddings } = JSON.parse(data.toString("utf8", 8, headerEnd));
  if (embeddings.dtype !== "F32" || embeddings.shape[1] !== dimensions) throw Error("Unexpected vector format");
  const table = data.subarray(headerEnd);
  if (endianness() !== "LE") table.swap32();
  const vectors = new Float32Array(table.buffer, table.byteOffset, table.byteLength / 4);
  const { vocab, max_input_chars_per_word: maxLen } = JSON.parse(checked("tokenizer.json")).model;
  // Greedy WordPiece for the pinned English tokenizer. Unknown words have no vote.
  function tokenize(text) {
    const pieces = [];
    const words =
      String(text)
        .slice(0, 8192)
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{Mn}/gu, "")
        .match(/[\p{L}\p{N}]+/gu) || [];
    for (const word of words) {
      if (word.length > maxLen) continue;
      const initial = pieces.length;
      let i = 0;
      while (i < word.length) {
        let j = word.length;
        for (; j > i; --j) {
          const key = (i ? "##" : "") + word.slice(i, j);
          if (Object.hasOwn(vocab, key)) {
            pieces.push(vocab[key]);
            break;
          }
        }
        if (i === j) {
          pieces.length = initial;
          break;
        }
        i = j;
      }
    }
    return pieces;
  }
  const encoder = {
    id: modelId + "@" + modelRevision + "/words-v1",
    encode(text) {
      const ids = tokenize(text);
      if (!ids.length) return null;
      const out = new Float32Array(dimensions);
      for (const id of ids) {
        const p = id * dimensions;
        for (let i = 0; i < dimensions; i++) out[i] += vectors[p + i];
      }
      let length = 0;
      for (let i = 0; i < dimensions; ++i) length += out[i] * out[i];
      if (!length) return null;
      const k = 1 / Math.sqrt(length);
      for (let i = 0; i < dimensions; ++i) out[i] *= k;
      return out;
    },
  };
  cache.set(dir, encoder);
  return encoder;
}

export function cosine(a, b) {
  let dot = 0;
  for (let i = 0; i < dimensions; i += 4)
    dot += a[i] * b[i] + a[i + 1] * b[i + 1] + a[i + 2] * b[i + 2] + a[i + 3] * b[i + 3];
  return dot;
}
