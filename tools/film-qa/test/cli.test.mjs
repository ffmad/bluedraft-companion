import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const cli = fileURLToPath(new URL('../film-qa.mjs', import.meta.url));
function setup(t) {
  const temp = mkdtempSync(join(tmpdir(), 'film-signal-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  return (name) => join(temp, name);
}
function film(file, values, filter = null) {
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-video_size',
      '160x96',
      '-r',
      '10',
      '-i',
      'pipe:0',
      ...(filter ? ['-vf', filter] : []),
      '-fps_mode',
      'passthrough',
      '-c:v',
      'ffv1',
      '-threads',
      '1',
      file,
    ],
    { input: Buffer.concat(values.map((x) => Buffer.alloc(160 * 96 * 3, x))) },
  );
}
function run(input, path, ...opts) {
  const p = spawnSync(process.execPath, [cli, input, '--out', path, ...opts], {
    encoding: 'utf8',
    timeout: 30000,
  });
  if (p.error) throw p.error;
  return p;
}
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const series = Array.from({ length: 24 }, (_, i) => 32 + i * 4);

test('decode a real container, seek a flash exactly, and compare against a clean take', (t) => {
  const p = setup(t),
    file = p('camera <unsafe>&.mkv'),
    b = p('b.mkv');
  const fixture = series.slice();
  fixture[8] = 255;
  film(file, fixture);
  film(b, series);
  const job = run(
    file,
    p('qa'),
    '--strict',
    '--against',
    b,
    '--times',
    '0.8',
    '--fps',
    '10',
    '--loop',
    '--count',
    '3',
  );
  assert.equal(job.status, 2, job.stderr);
  const data = json(p('qa/report.json'));
  assert.equal(data.frames.length, 24);
  assert.equal(data.comparison.compared, 24);
  assert(data.issues.some((i) => i.frame === 8 && i.type === 'return'));
  assert(data.issues.some((i) => i.frame === 8 && i.type === 'different'));
  assert(data.issues.some((i) => i.type === 'seam'));
  const f = data.samples.find((i) => i.frame === 8);
  const mean = (path) => {
    const bytes = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      p('qa/' + path),
      '-vf',
      'format=gray',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    return bytes.reduce((a, b) => a + b, 0) / bytes.length;
  };
  assert(mean(f.image) > 250);
  assert(Math.abs(mean(f.reference) - 64) < 4);
  assert(!readFileSync(p('qa/index.html'), 'utf8').includes('<unsafe>'));
  assert.equal(run(file, p('qa')).status, 1);
  assert.equal(json(p('qa/report.json')).video.sha256, data.video.sha256);
});
test('ordinary clean review is reproducible including JPEG samples and JSON', (t) => {
  const p = setup(t);
  film(p('film.mkv'), series);
  for (const name of ['one', 'two']) {
    const r = run(
      p('film.mkv'),
      p(name),
      '--fps',
      '10',
      '--duration',
      '2.4',
      '--count',
      '4',
      '--roi',
      '.1,.1,.8,.7',
    );
    assert.equal(r.status, 0, r.stderr);
  }
  const a = json(p('one/report.json')),
    b = json(p('two/report.json'));
  assert.equal(a.state, 'measured');
  assert.deepEqual(a, b);
  for (const s of a.samples)
    assert.deepEqual(readFileSync(p('one/' + s.image)), readFileSync(p('two/' + s.image)));
});
test('a timestamp gap is measured without duplicating the source pictures', (t) => {
  const p = setup(t);
  film(p('gap.mkv'), series, "setpts='PTS+gte(N,10)*2'");
  const r = run(p('gap.mkv'), p('qa'), '--fps', '10');
  assert.equal(r.status, 2, r.stderr);
  const a = json(p('qa/report.json'));
  assert(a.issues.some((i) => i.type === 'cadence' && i.frame === 10));
  assert.equal(a.frames.length, series.length);
  assert.equal(a.frames[10].time, 1.2);
});
test('rejects invalid inputs before creating a partial report', (t) => {
  const p = setup(t);
  writeFileSync(p('x.mp4'), 'garbage');
  for (const opts of [
    [],
    ['--grid', '2'],
    ['--roi', '0.6,0.8,0.5,0.5'],
    ['--align', 'score'],
    ['--times', '-1'],
    ['--holds', '1:0'],
  ]) {
    assert.equal(run(p('x.mp4'), p('out'), ...opts).status, 1);
    assert(!existsSync(p('out')));
  }
});

test('a real single-frame defect is recoverable at the right location under ROI and crop scaling', (t) => {
  const p = setup(t),
    file = p('small.mkv');
  film(file, series, 'drawbox=78:48:8:8:color=white:t=fill:enable=eq(n\\,9)');
  const job = run(file, p('report'), '--local', '--grid', '80', '--roi', '0.25,0.25,0.5,0.5', '--strict');
  assert.equal(job.status, 2, job.stderr);
  const data = json(p('report/report.json'));
  const item = data.issues.find((i) => i.type === 'local');
  assert.equal(item.frame, 9);
  assert.deepEqual(item.regions[0].rect, [78, 48, 8, 8]);
  for (const i of [8, 9, 10]) assert(data.samples.some((s) => s.frame === i));
  assert.equal(run(file, p('plain'), '--strict').status, 0);
  const cut = run(file, p('cut'), '--strict', '--grid', '80', '--local', '--cuts', '0.9');
  assert.equal(cut.status, 0, cut.stderr);
});

test('read back a real encoded soundtrack with a delayed signal and aligned container', (t) => {
  const f = setup(t);
  film(f('picture.mkv'), series);
  const flags = ['-loglevel', 'error', '-nostdin'];
  execFileSync('ffmpeg', [
    ...flags,
    '-f',
    'lavfi',
    '-i',
    'anoisesrc=color=pink:duration=2.4:sample_rate=48000:seed=90',
    '-c:a',
    'pcm_s16le',
    f('reference.wav'),
  ]);
  execFileSync('ffmpeg', [
    ...flags,
    '-i',
    f('picture.mkv'),
    '-i',
    f('reference.wav'),
    '-af',
    'adelay=53,atrim=duration=2.4',
    '-c:v',
    'copy',
    '-c:a',
    'pcm_s16le',
    f('movie.mkv'),
  ]);
  const p = run(f('movie.mkv'), f('report'), '--master', f('reference.wav'), '--strict');
  assert.equal(p.status, 2, p.stderr);
  const r = json(f('report/report.json'));
  assert.equal(r.sound.startMs, 0);
  assert.equal(r.sound.reference.medianLagMs, 53);
  assert.equal(r.sound.breaks.length, 0);
  assert.ok(r.issues.find((x) => x.type === 'audioShift'));
  assert.equal(r.sound.reference.name, 'reference.wav');
  assert.ok(!JSON.stringify(r).includes(f('reference.wav')));
  const q = run(f('picture.mkv'), f('other'), '--sound');
  assert.equal(q.status, 1);
  assert.match(q.stderr, /audio track/);
  assert.equal(existsSync(f('other')), false);
});
