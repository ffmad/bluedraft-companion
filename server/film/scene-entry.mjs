// Restore a Studio camera without exposing the project's design, reference
// images or prompt in the library. Ordinary model projects have no such view.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function localData(dir, file, cap) {
  const fd = openSync(join(dir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (st.isFile() && st.size > 0 && st.size <= cap) return JSON.parse(readFileSync(fd, 'utf8'))
  } finally { closeSync(fd) }
}

// First key of the local shot. The film compiler uses millimetres and Z up.
// The viewer and exported GLB use metres and Y up.
function initialPoint(track) {
  const p = Array.isArray(track?.[0]) ? track[0][1] : track
  if (!Array.isArray(p) || p.length !== 3 || !p.every(c => Number.isFinite(c) && Math.abs(c) <= 1e6)) return
  return [p[0] / 1000, p[2] / 1000, -p[1] / 1000]
}

export function studioOpeningShot(dir, file) {
  if (file !== 'scene.glb') return
  try {
    const doc = localData(dir, 'components.json', 4 * 1024 * 1024)
    if (doc?.producer !== 'studio_scene' || doc.units !== 'mm' || doc.modality !== 'design') return
    const shot = localData(dir, 'design.json', 4 * 1024 * 1024)?.shots?.[0]
    if (!shot) return
    const eye = initialPoint(shot.eye), target = initialPoint(shot.target), fov = shot.fov ?? 42
    if (!eye || !target || !Number.isFinite(fov) || fov < 2 || fov > 145) return
    if (Math.hypot(...eye.map((c,i) => c-target[i])) <= 0.001) return
    return { eye, target, fov }
  } catch { return undefined }
}
