#!/usr/bin/env node
// Optional helper. Run only from a trusted Companion source checkout.
// The ordinary reviewer never executes code from a delivery or reference.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length || !destination.toLowerCase().endsWith('.wav'))
  throw Error('Usage: node --experimental-strip-types reference-score.mjs NEW.wav');
const source = new URL('../../src/creation/music.ts', import.meta.url);
const { synthesize, RATE } = await import(source.href);
const [l, r] = synthesize();
if (
  !(l instanceof Float32Array) ||
  !(r instanceof Float32Array) ||
  l.length !== r.length ||
  !Number.isInteger(RATE) ||
  !(RATE >= 8000 && RATE <= 192000) ||
  l.length > 16 * 1024 * 1024 ||
  !l.length
)
  throw Error('Expected a stereo Float32 score');
const b = Buffer.alloc(44 + l.length * 8);
b.write('RIFF');
b.writeUInt32LE(b.length - 8, 4);
b.write('WAVEfmt ', 8);
b.writeUInt32LE(16, 16);
b.writeUInt16LE(3, 20);
b.writeUInt16LE(2, 22);
b.writeUInt32LE(RATE, 24);
b.writeUInt32LE(8 * RATE, 28);
b.writeUInt16LE(8, 32);
b.writeUInt16LE(32, 34);
b.write('data', 36);
b.writeUInt32LE(b.length - 44, 40);
for (let i = 0; i < l.length; i++) {
  if (!Number.isFinite(l[i]) || !Number.isFinite(r[i])) throw Error('Invalid score samples');
  b.writeFloatLE(l[i], 44 + 8 * i);
  b.writeFloatLE(r[i], 48 + 8 * i);
}
const digest = (x) => createHash('sha256').update(x).digest('hex');
const scoreModuleSha256 = digest(await readFile(source));
await writeFile(destination, b, { flag: 'wx', mode: 0o600 });
console.log(
  JSON.stringify({
    output: resolve(destination),
    rate: RATE,
    channels: 2,
    length: l.length,
    scoreModuleSha256,
    sha256: digest(b),
  }),
);
