import { DURATION, clamp, smooth } from "./score.ts";

import { printChimes, type Journal } from "./journal.ts";

export const FPS = 30;
export const replaySeconds = (log?: Journal) => (log ? Math.ceil(log.elapsed * FPS) / FPS : 0);

// In/out points on the 120 BPM score. Keep each excerpt at normal speed,
// including custom mixes, so a finger movement still matches the audio.
const highlights = [
  [0, 1.5],
  [2.5, 5.5], // groove, drawing, cut
  [7.5, 9.5],
  [11.5, 12.5],
  [13.5, 15], // board, layer stack, dials, platters
  [16.5, 17.5],
  [18.5, 19.5], // brushing and print
  [22, 23],
  [24, 25],
  [26, 26.5],
  [29.5, 32], // play, scratch, fader, match cut
];

export function editFilm(short: boolean, cameraCuts: readonly number[], journal?: Journal) {
  const intro = replaySeconds(journal);
  let duration = intro;
  const keys = new Set<number>([0]);
  const ranges = (short ? highlights : [[0, DURATION]]).map(([start, end]) => {
    const at = duration;
    duration += end - start;
    keys.add(at);
    for (const t of cameraCuts) if (t > start && t < end) keys.add(at + (t - start));
    return { start, end, at, until: duration };
  });
  // The last frame and first frame of a loop share the same pose.
  function source(seconds: number) {
    const t = clamp(seconds, duration);
    if (t < intro - 1e-8) return t - intro;
    const range = ranges.find((r) => t < r.until - 1e-8) ?? ranges[ranges.length - 1];
    // Keep exact cut keys exact after subtracting a sub-second intro.
    const secondsInFilm = range.start + (t - range.at);
    return intro ? Math.round(secondsInFilm * 1e8) / 1e8 : secondsInFilm;
  }
  function locate(seconds: number) {
    if (seconds < 0) return clamp(seconds + intro, intro);
    const t = clamp(seconds, DURATION);
    const range = ranges.find((r) => t < r.end);
    return range ? Math.max(0, t - range.start) + range.at : duration;
  }
  function soundtrack(master: AudioBuffer) {
    if (!short && !intro) return master;
    const { sampleRate, numberOfChannels } = master;
    const result = new AudioBuffer({ length: Math.round(duration * sampleRate), sampleRate, numberOfChannels });
    // Bring in the ambience of the next shot just before the new attack.
    // Never time stretch or shift a transient relative to its picture.
    const tail = Math.round(0.042 * sampleRate);
    for (let c = 0; c < numberOfChannels; c++) {
      const input = master.getChannelData(c),
        out = result.getChannelData(c);
      if (journal) printChimes(journal, out, sampleRate, intro, c);
      for (const { start, end, at } of ranges) {
        const offset = Math.round(at * sampleRate),
          first = Math.round(start * sampleRate);
        out.set(input.subarray(first, Math.round(end * sampleRate)), offset);
        if (!first) continue;
        for (let d = 1; d <= tail; d++) {
          const v = smooth(0, tail, d);
          out[offset - d] = out[offset - d] * v + input[first - d] * (1 - v);
        }
      }
    }
    return result;
  }
  return { duration, intro, keys: [...keys].sort((a, b) => a - b), source, locate, soundtrack };
}
