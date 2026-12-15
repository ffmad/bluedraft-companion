#!/usr/bin/env node
// Optional Companion adapter. Run in a trusted checkout. Only the assembly,
// directed camera, part clocks and measured animation tracks come from the project.
// Sound selection and acoustic parameters are an editable treatment.
import { readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseScene } from './src/stage/scene.mjs';
import { hash, round } from './src/media.mjs';
const { values: v, positionals: p } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    describe: { type: 'boolean' },
    aspect: { type: 'string' },
    companion: { type: 'string' },
  },
});
const aspect = Number(v.aspect ?? 16 / 9);
if (p.length !== 1 || (!v.out && !v.describe) || !(aspect >= 0.4 && aspect <= 3))
  throw Error(
    'Usage: node --experimental-strip-types companion-cues.mjs ASSEMBLY.glb [--aspect 1.778] [--describe] [--out NEW.json]',
  );
const root = v.companion ? resolve(v.companion) : fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(join(root, 'package.json'));
const lib = (p) => import(pathToFileURL(require.resolve(p)).href);
const creation = (p) => join(root, 'src/creation', p + '.ts');
const from = (p) => import(pathToFileURL(creation(p)).href);
const { GLTFLoader } = await lib('three/examples/jsm/loaders/GLTFLoader.js');
const { MeshoptDecoder } = await lib('three/examples/jsm/libs/meshopt_decoder.module.js');
const T = await lib('three/webgpu');
const { directAssembly, applyDirection } = await from('direction'),
  { motion } = await from('motion'),
  { DURATION, automaticScore } = await from('score');
const st = await stat(p[0]);
if (!st.isFile() || st.size < 28 || st.size > 256 * 1024 ** 2)
  throw Error('Use a self-contained GLB of up to 256 MiB');
const raw = await readFile(p[0]);
if (
  raw.toString('utf8', 0, 4) !== 'glTF' ||
  raw.readUInt32LE(4) !== 2 ||
  raw.readUInt32LE(8) !== raw.length ||
  raw.toString('utf8', 16, 20) !== 'JSON'
)
  throw Error('Expected GLB 2.0');
const json = JSON.parse(raw.toString('utf8', 20, 20 + raw.readUInt32LE(12)));
if ([...(json.buffers || []), ...(json.images || [])].some((x) => x.uri !== undefined))
  throw Error('External GLB resources are not supported');
// Keep material names for the layout decision. There is no decoding of textures.
const loader = new GLTFLoader()
  .setMeshoptDecoder(MeshoptDecoder)
  .register(() => ({ name: 'BD_geometry_only', loadTexture: () => Promise.resolve(new T.Texture()) }));
const model = await loader.parseAsync(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length), '');
const normalized = new T.Group(),
  bounds = new T.Box3().setFromObject(model.scene, true);
const mid = bounds.getCenter(new T.Vector3()),
  size = bounds.getSize(new T.Vector3());
const scale = 10 / Math.max(...size.toArray());
if (!Number.isFinite(scale) || !(scale > 0)) throw Error('Empty assembly');
normalized.scale.setScalar(scale);
normalized.position.set(-mid.x, -bounds.min.y, -mid.z).multiplyScalar(scale);
normalized.add(model.scene);
normalized.updateMatrixWorld(true);
const nodes = [];
model.scene.traverseVisible((mesh) => {
  if (mesh.isMesh) nodes.push({ mesh, pos: new T.Box3().setFromObject(mesh).getCenter(new T.Vector3()) });
});
if (!nodes.length) throw Error('No visible geometry');
const plan = directAssembly(model.scene, nodes, model.scene.userData.creationFilm || {});
if (!plan.cafe)
  throw Error(
    'This adapter needs a Companion-directed table, seat and service. Use a custom soundstage for other sets.',
  );
const score = applyDirection(plan, automaticScore(size.y * scale, size.z * scale, nodes.length)),
  rig = motion(model, score);
const camera = new T.PerspectiveCamera(22, aspect, 0.05, 180);
const meter = (x) => x.toArray().map((e) => round(e / scale));
const pos = [],
  right = [],
  seat = [];
const fps = 30;
for (let frame = 0; frame <= DURATION * fps; frame++) {
  const t = frame / fps;
  plan.place(camera, t);
  rig.sample(t);
  normalized.updateMatrixWorld(true);
  pos.push([round(t), ...meter(camera.position)]);
  right.push([round(t), ...new T.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).toArray().map(round)]);
  const box = new T.Box3().setFromObject(plan.seat.obj);
  const c = box.getCenter(new T.Vector3());
  c.y = Math.max(box.min.y, 0.005 * scale);
  seat.push([round(t), ...meter(c)]);
}
rig.dispose();
const marks = nodes
  .map((n) => ({
    name: n.mesh.name,
    at: round(plan.cues.get(n.mesh).land),
    position: meter(n.pos),
    kind: plan.table.leaves.includes(n)
      ? 'support'
      : plan.seat.leaves.includes(n)
        ? 'seat'
        : plan.feature.has(n.mesh)
          ? 'feature'
          : 'other',
  }))
  .sort((a, b) => a.at - b.at);
if (v.describe) {
  console.log(
    JSON.stringify(
      {
        scale,
        storefront: plan.storefront,
        channels: rig.channels,
        marks,
        seat: seat.filter((_, i) => !(i % 30) && i > 600),
      },
      null,
      0,
    ),
  );
}

if (v.out) {
  const events = [],
    triggers = [];
  function accent(mark, id, voice, duration, gain_db, pitch_hz, brightness, lead = 0) {
    if (!mark) return;
    const at = round(mark.at - lead);
    events.push({ id, voice, at, position: mark.position, duration, gain_db, pitch_hz, brightness });
    triggers.push({ id, kind: 'editorial', part: mark.name, growth_end: mark.at, lead });
  }
  const matching = (kind, re) =>
    marks.find((m) => m.kind === kind && re.test(m.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ')));
  accent(matching('feature', /\b(bowl|body|cup)\b/), 'porcelain', 'ceramic', 0.76, -10, 1073, 0.68);
  accent(matching('feature', /\b(strap|handle)\b/), 'handle', 'ceramic', 0.46, -19, 1610, 0.34);
  accent(matching('feature', /\b(saucer|coaster)\b/), 'saucer', 'ceramic', 0.78, -12, 805, 0.23);
  accent(matching('feature', /\b(tea|infusion|liquid)\b/), 'liquid', 'pour', 0.58, -14, 1460, 0.25, 0.47);
  accent(
    matching('support', /\b(slab|tabletop|top)\b/) ?? marks.find((m) => m.kind === 'support'),
    'support',
    'wood',
    0.34,
    -6,
    182,
    0.22,
  );
  accent(matching('support', /\b(foot|base|plate)\b/), 'column', 'metal', 0.95, -12, 231, 0.12);
  accent(matching('seat', /\b(cushion|seat)\b/), 'upholstery', 'slide', 0.54, -13, 235, 0.14, 0.36);
  // Locate independent motion intervals, including the brief reset into
  // the last shot. Never manufacture a slide for a stationary seat.
  let begin,
    slides = 0;
  for (let i = 1; i <= seat.length; i++) {
    const moving =
      i < seat.length &&
      Math.hypot(...seat[i].slice(1).map((x, j) => x - seat[i - 1][j + 1])) * fps > 0.001;
    if (moving) {
      begin ??= i - 1;
      continue;
    }
    if (begin === undefined) continue;
    const position = seat.slice(begin, i),
      at = seat[begin][0],
      duration = round(seat[i - 1][0] - at);
    const distance = round(
      position
        .slice(1)
        .reduce((s, a, j) => s + Math.hypot(...a.slice(1).map((x, k) => x - position[j][k + 1])), 0),
    );
    if (duration >= 0.1 && distance > 0.003) {
      const id = 'slide-' + ++slides;
      events.push({
        id,
        voice: 'slide',
        at,
        position,
        duration,
        gain_db: slides === 1 ? -6 : -20,
        pitch_hz: 146,
        brightness: 0.17,
      });
      triggers.push({
        id,
        kind: 'motion',
        part: plan.seat.obj.name,
        distance_m: distance,
        velocity_threshold_m_s: 0.001,
      });
    }
    begin = undefined;
  }
  const room = plan.storefront
    ? {
        min: [-2.2, 0, -6.42],
        max: [2.8, 3.17, 4],
        walls: [0.34, 0.28, 0.49, 0.27, 0.39, 0.23],
        tail_db: -20,
        decay_s: 0.68,
      }
    : {
        min: [-4, 0, -5],
        max: [4, 3.5, 5],
        walls: [0.19, 0.27, 0.36, 0.21, 0.29, 0.14],
        tail_db: -21,
        decay_s: 0.52,
      };
  if (plan.storefront) {
    events.push({
      id: 'room',
      voice: 'air',
      at: 19.6,
      duration: 10.4,
      gain_db: -18,
      position: [1.42, 1.21, -1.98],
      brightness: 0.18,
    });
    triggers.push({ id: 'room', kind: 'editorial', part: 'storefront ambience' });
  }
  const modules = {};
  for (const module of ['direction', 'motion', 'score', 'scene', 'surface'])
    modules[module + '.ts'] = await hash(creation(module));
  const input = {
    schema: 'bluedraft.soundstage.v1',
    title: plan.storefront ? 'Counter service' : 'Reading room',
    duration: DURATION,
    seed: 1047,
    reference_m: 0.88,
    listener: { position: pos, right },
    room,
    events: events.sort((a, b) => a.at - b.at),
    notes:
      'Directed score clock, default camera, no recorded take. Part accents are a sound design choice at mesh growth, not simulated impacts. Seat travel uses the sampled assembly. The six acoustic boundaries approximate the set. Absorption, decay and voice tuning are artistic.',
    source: {
      assembly: basename(p[0]),
      sha256: await hash(p[0]),
      three: T.REVISION,
      modules,
      aspect,
      fps,
      center: mid.toArray(),
      ground: bounds.min.y,
      scale,
      channels: rig.channels,
      triggers,
    },
  };
  parseScene(input);
  await writeFile(resolve(v.out), JSON.stringify(input, null, 1) + '\n', { flag: 'wx' });
  console.log(
    input.title,
    events.length,
    'events',
    slides,
    'motion intervals',
    pos.length,
    'camera samples',
    v.out,
  );
}
