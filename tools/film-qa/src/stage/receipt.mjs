// Capture validation is independent of scene synthesis. A receipt describes the
// assembly, frame numbers and physical listener, including a partial score cut.
import { readFile, lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { round } from '../media.mjs';
const finite = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
function fail(msg) {
  throw Error('Capture check failed · ' + msg);
}

export function alignCapture(media, scene, r) {
  const { info, pts } = media;
  if (r?.schema !== 'bluedraft.capture.v1' || r?.output !== 'clip')
    fail('expected a capture.mjs clip receipt');
  if (!/^[0-9a-f]{64}$/.test(info.sha256) || r.movie?.sha256 !== info.sha256) fail('movie SHA-256 differs');
  const src = scene.source,
    fps = r.config?.fps;
  if (!src?.assembly || !/^[0-9a-f]{64}$/.test(src.sha256) || r.input?.sha256 !== src.sha256)
    fail('assembly SHA-256 differs or scene omits a source');
  if (src.three !== r.renderer?.three || !src.three || r.renderer?.backend !== 'WebGPU')
    fail('engine revisions differ or backend unavailable');
  if (
    !Number.isFinite(src.scale) ||
    src.scale <= 0 ||
    !Number.isFinite(src.aspect) ||
    Math.abs(info.width / info.height - src.aspect) > 0.002
  )
    fail('scale or aspect differs');
  if (
    !Number.isSafeInteger(fps) ||
    fps <= 0 ||
    fps !== src.fps ||
    Math.abs(info.fps - fps) > 1e-5 ||
    Math.abs(info.start) > 1e-5
  )
    fail('expected identical frame rates and a zero-based movie');
  if (
    !Array.isArray(r.frames) ||
    r.frames.length !== pts.length ||
    !r.frames.length ||
    Math.abs(pts.length / fps - info.duration) > 1e-5
  )
    fail('length mismatch');
  const first = r.frames[0]?.index;
  if (!Number.isSafeInteger(first) || first < 0 || first + pts.length > Math.round(scene.duration * fps))
    fail('clip lies outside the source');
  let drift = 0,
    axis = 0;
  for (const [i, f] of r.frames.entries()) {
    const n = first + i,
      key = scene.listener?.position?.[n],
      right = scene.listener?.right?.[n];
    if (
      f?.index !== n ||
      !Number.isFinite(f.seconds) ||
      Math.abs(f.seconds - n / fps) > 1e-6 ||
      Math.abs(pts[i] - i / fps) > 1e-5
    )
      fail('wrong frame or time at ' + n);
    if (
      !finite(key, 4) ||
      !finite(right, 4) ||
      Math.abs(key[0] - f.seconds) > 1e-6 ||
      Math.abs(right[0] - f.seconds) > 1e-6
    )
      fail('missing listener key at ' + n);
    if (
      !finite(f.position, 3) ||
      !finite(f.quaternion, 4) ||
      Math.abs(Math.hypot(...f.quaternion) - 1) > 1e-5
    )
      fail('bad camera transform at ' + n);
    const [x, y, z, w] = f.quaternion;
    // Rotate (1,0,0) by the exposure's central quaternion.
    const lateral = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
    drift = Math.max(
      drift,
      distance(
        f.position.map((x) => x / src.scale),
        key.slice(1),
      ),
    );
    axis = Math.max(axis, distance(lateral, right.slice(1)));
    if (drift > 0.00002 || axis > 0.00002) fail('listener differs from camera at frame ' + n);
  }
  const start = first / fps,
    end = (first + pts.length) / fps;
  return {
    segments: [{ start: 0, end: pts.length / fps, sourceStart: start, sourceEnd: end }],
    model: src.sha256,
    frames: pts.length,
    first,
    last: first + pts.length - 1,
    max_position_um: round(drift * 1e6),
    max_right_vector_error: axis,
  };
}

export async function verifyCapture(receipt, media, scene) {
  const s = await lstat(receipt);
  if (!s.isFile() || s.size > 8 * 1024 ** 2) fail('use a regular capture.json up to 8 MiB');
  const raw = await readFile(receipt);
  return {
    file: basename(receipt),
    sha256: createHash('sha256').update(raw).digest('hex'),
    ...alignCapture(media, scene, JSON.parse(raw.toString('utf8'))),
  };
}
