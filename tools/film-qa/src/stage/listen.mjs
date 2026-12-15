import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
const load = (file) => readFile(new URL(file, import.meta.url), 'utf8');
function pack({ l, r }) {
  const frames = Buffer.alloc(l.length * 4);
  for (let i = 0; i < l.length; i++) {
    frames.writeInt16LE(Math.round(l[i] * 32767), i * 4);
    frames.writeInt16LE(Math.round(r[i] * 32767), i * 4 + 2);
  }
  return deflateSync(frames, { level: 3 }).toString('base64');
}
function envelope({ l, r }, total = 1600) {
  const result = [];
  for (let i = 0; i < total; i++) {
    const start = Math.floor((i * l.length) / total),
      end = Math.floor(((i + 1) * l.length) / total);
    let peak = 0;
    for (let j = start; j < end; j++) peak = Math.max(peak, Math.abs(l[j]), Math.abs(r[j]));
    result.push(Math.round(Math.pow(peak, 0.48) * 255));
  }
  return result;
}
export async function listenPage({ scene, segments, cues, report, music, fx }) {
  const [html, script] = await Promise.all([load('listen.html'), load('player.js')]);
  const body = {
    scene,
    segments,
    cues,
    rate: report.stage.rate,
    len: fx.l.length,
    score: !!(report.picture.audio || report.score),
    edit: report.clock,
    frameCount: report.mix.frames,
    title: report.stage.title,
    report: report.stage.events.map(({ id, arrival, at, start_pan, nearest_m, farthest_m }) => ({
      id,
      delay: (arrival - at) * 1000,
      start_pan,
      nearest_m,
      farthest_m,
    })),
    envelopes: [envelope(music), envelope(fx)],
    sound: [pack(music), pack(fx)],
  };
  const json = JSON.stringify(body)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
  return html.replace('/*PLAYER*/', () => script).replace('/*AUDIO_SCENE*/', () => json);
}
