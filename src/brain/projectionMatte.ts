import type { Photo, Query, Selection } from "./photos";
import type { StudyMatte } from "./shapeFit";

export type Proposal = NonNullable<Query["projectionMask"]>;

// A single isolated subject is useful as a starting surface. It must
// never turn into a reviewed annotation, a search feature or a brief.
export function proposedSurface(photo: Photo, query?: Pick<Query,"projectionMask"|"selected">) {
  const p = query?.projectionMask;
  if (
    photo.selection ||
    photo.parent ||
    query?.selected ||
    !globalThis.crypto?.subtle ||
    (!photo.opaqueSource && !photo.dataUrl.startsWith("data:image/jpeg;")) ||
    p?.method !== "subject" ||
    photo.view === "context" ||
    photo.view === "detail"
  )
    return;
  return p;
}

// Precise support and its 96-square thumbnail must describe the same
// subject. Older offline helpers return only the soft thumbnail.
export function projectionMatte(s: Selection | Proposal): StudyMatte {
  const compact = Uint8Array.from(atob(s.mask), (c) => c.charCodeAt(0));
  if (compact.length !== 96 * 96) throw Error("Invalid outline.");
  const coarse = { width: 96, height: 96, alpha: compact };
  if (!("method" in s) || s.method !== "subject" || !s.support384) return coarse;
  if (s.support384.length !== 24576) throw Error("Invalid subject mask.");
  const bits = atob(s.support384);
  if (bits.length !== 18432) throw Error("Invalid subject mask.");
  const alpha = new Uint8Array(384 * 384);
  let area = 0,
    off = 0;
  for (let y = 0; y < 384; y++) {
    for (let x = 0; x < 384; x++) {
      const i = 384 * y + x;
      const filled = (bits.charCodeAt(i >>> 3) & (128 >> (x & 7))) !== 0;
      const low = compact[96 * (y >>> 2) + (x >>> 2)] >= 128;
      if (filled || low) area++;
      if (filled !== low) off++;
      if (filled) alpha[i] = 255;
    }
  }
  if (!area || off > 0.25 * area) return coarse;
  return { width: 384, height: 384, alpha };
}
