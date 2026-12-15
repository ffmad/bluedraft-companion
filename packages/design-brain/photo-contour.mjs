import { createHash } from "node:crypto";
import { observeOutline } from "./outline.mjs";

// Cache the projected measurements only. A learned example or a reviewed
// mask never enters this cross-file content cache. Integers below encode the
// four-decimal precision of observeOutline. Unmeasurable photos also get a
// marker so they aren't decoded at every lookup.
const version = 1;
const check = (digest, payload) =>
  createHash("sha256").update(digest).update(payload).digest().subarray(0, 12);
export function photoContour(f) {
  const { width, height, rgb } = f;
  return { width, height, shape: observeOutline(rgb, width, height) };
}
export function packContour(digest, data) {
  if (!data) return null;
  const { width, height, shape: g } = data;
  const gap = g.usable && g.openings?.count > 0 ? g.openings : null;
  const p = Buffer.alloc(g.usable ? (gap ? 86 : 70) : 10);
  p[0] = version;
  p[1] = (g.usable ? 1 : 0) | (g.touchesEdge ? 2 : 0);
  p.writeUInt32LE(width, 2);
  p.writeUInt32LE(height, 6);
  if (g.usable) {
    p.writeDoubleLE(g.aspect, 10);
    let at = 18;
    const emit = (n) => {
      p.writeUInt16LE(Math.round(10000 * n), at);
      at += 2;
    };
    for (const v of [g.fill, ...g.rows, ...g.columns, ...g.box]) emit(v);
    p.writeUInt16LE(g.openings ? g.openings.count : 65535, at);
    at += 2;
    if (gap)
      for (const v of [...gap.box, gap.area, gap.fromCenter, gap.fromTop, gap.backdropFraction ?? 2]) emit(v);
  }
  return Buffer.concat([p, check(digest, p)]);
}
export function unpackContour(digest, bytes) {
  if (!bytes || bytes[0] !== version || ![22, 82, 98].includes(bytes.length)) return;
  const p = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength - 12);
  if (!check(digest, p).equals(bytes.subarray(p.length))) return;
  const width = p.readUInt32LE(2),
    height = p.readUInt32LE(6);
  const g = { version: 1, usable: !!(p[1] & 1) };
  if (g.usable) {
    if (p.length < 70) return;
    let at = 18;
    const take = () => {
      const n = p.readUInt16LE(at) / 10000;
      at += 2;
      return n;
    };
    const group = (n) => Array.from({ length: n }, take);
    Object.assign(g, {
      aspect: p.readDoubleLE(10),
      touchesEdge: !!(p[1] & 2),
      fill: take(),
      rows: group(10),
      columns: group(10),
      box: group(4),
    });
    const count = p.readUInt16LE(at);
    at += 2;
    if (count !== 65535) {
      if (count && p.length !== 86) return;
      g.openings = count
        ? {
            count,
            box: group(4),
            area: take(),
            fromCenter: take(),
            fromTop: take(),
            backdropFraction: take(),
          }
        : { count };
      if (g.openings.backdropFraction === 2) g.openings.backdropFraction = null;
    }
  }
  return { width, height, shape: g };
}
