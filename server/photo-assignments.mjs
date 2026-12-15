// Only explicit author choices travel with an asset. There is no lookup
// result, thumbnail, address, automatic prediction or copy of an input file.
// These fields can narrow discovery or describe what to check, never add
// a project to the permitted set or act as a measurement.
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { hash } from "../packages/design-brain/embedding.mjs";
import { validParentPrint } from "../packages/design-brain/photo-print.mjs";
import { RecognitionError } from "./visual-encoder.mjs";

// Unforgeable over JSON and never serialized into prompts or responses.
export const excludedOrigins = Symbol("local photo sources");
export function exclusionsFor(groups) {
  const exclude = new Set();
  for (const g of groups) for (const id of g.result?.[excludedOrigins] || []) exclude.add(id);
  return exclude.size ? { [excludedOrigins]: exclude } : {};
}
const digest = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
export const originHash = (id) =>
  typeof id === "string" && id ? hash(JSON.stringify(["project", id])) : undefined;

function ensure(value) {
  if (!value)
    throw new RecognitionError("The saved photo or its outline has changed. Review the source again.", 409);
}
function parentOf(parent) {
  ensure(digest(parent?.pixelKey) && validParentPrint(parent.print));
  return { pixelKey: parent.pixelKey, print: parent.print };
}
const pixels = 96 * 96;
function gapCount(value) {
  if (value === undefined) return {};
  ensure(Number.isSafeInteger(value) && value >= 0 && value <= pixels);
  return { reviewedGaps: value };
}
function maskKey(source, bytes) {
  return hash(Buffer.concat([Buffer.from(source), bytes]));
}

// Called only for the chosen comparison, following validation of the
// actual pixels, view and manual review by the recognition service.
export function saveAssignment(ref, item) {
  const origin = originHash(item.libraryOrigin);
  if (!origin && !item.parent && !item.selection) return ref;
  const review = { version: 1, source: ref.sha256 };
  if (origin) review.exclude = origin;
  if (item.parent) review.parent = parentOf(item.parent);
  if (item.selection) {
    const { source, mask, reviewedGaps } = item.selection;
    ensure(source === ref.sha256 && typeof mask === "string" && mask.length === 12288);
    const data = Buffer.from(mask, "base64");
    ensure(data.length === pixels);
    review.outline = {
      mask: deflateRawSync(data).toString("base64"),
      digest: maskKey(source, data),
      ...gapCount(reviewedGaps),
    };
  }
  return { ...ref, review };
}

export function readAssignment(ref, sha256) {
  const review = ref?.review;
  if (!review) return {};
  ensure(review.version === 1 && digest(sha256) && review.source === sha256 && sha256 === ref.sha256);
  const result = {};
  if (review.exclude !== undefined) {
    ensure(digest(review.exclude));
    result.excludeOriginHash = review.exclude;
  }
  if (review.parent) result.parent = parentOf(review.parent);
  if (review.outline) {
    const { mask, digest, reviewedGaps } = review.outline;
    ensure(typeof mask === "string" && mask.length <= 12400);
    let data;
    try {
      data = inflateRawSync(Buffer.from(mask, "base64"), { maxOutputLength: pixels });
    } catch {
      ensure(false);
    }
    ensure(data?.length === pixels && maskKey(sha256, data) === digest);
    result.selection = { source: sha256, mask: data.toString("base64"), ...gapCount(reviewedGaps) };
  }
  return result;
}
export function assignmentFor(intent, name, sha256) {
  const refs = Array.isArray(intent?.references) ? intent.references.filter((r) => r?.file === name) : [];
  ensure(refs.length <= 1);
  const [ref] = refs;
  if (ref?.sha256) ensure(ref.sha256 === sha256);
  return readAssignment(ref, sha256);
}
