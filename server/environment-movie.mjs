import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { readFile, rename, rm } from "node:fs/promises";

export function movieArgs(plan, pipe = false) {
  return [
    "-nostdin",
    "-v",
    "error",
    "-n",
    "-framerate",
    String(plan.fps),
    ...(pipe ? ["-f", "image2pipe", "-vcodec", "png", "-i", "pipe:0"] : ["-i", "frames/f%05d.png"]),
    "-frames:v",
    String(plan.frames),
    "-c:v",
    "libx264",
    "-crf",
    "16",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    pipe ? ".encoding.mp4" : "motion.mp4",
  ];
}

// PNGs may finish out of order during concurrent weather work or scouting.
// Keep only their names, send one image at a time, and publish only on success.
export function openMovie(out, plan, deferred = false) {
  let active = !deferred;
  const temp = join(out, ".encoding.mp4");
  const ready = new Map();
  let proc,
    ended,
    error,
    next = 0,
    chain = Promise.resolve();
  async function drain() {
    while (ready.has(next)) {
      if (error) throw error;
      if (!proc) {
        proc = spawn("ffmpeg", movieArgs(plan, true), {
          cwd: out,
          stdio: ["pipe", "ignore", "inherit"],
        });
        proc.stdin.on("error", (e) => {
          error ??= e;
        });
        ended = once(proc, "close").catch((e) => {
          error ??= e;
          return [null];
        });
        await once(proc, "spawn");
      }
      const bytes = await readFile(join(out, ready.get(next)));
      await new Promise((resolve, reject) => {
        proc.stdin.write(bytes, (err) => (err ? reject(err) : resolve()));
      });
      ready.delete(next++);
    }
  }
  return {
    // An actual cache miss can unblock encoding of a restored prefix
    // while Jolteon is still rendering the first revised frame.
    start() {
      active = true;
    },
    get active() {
      return active;
    },
    submit(frame, hit = false) {
      if (
        !Number.isSafeInteger(frame.frame) ||
        frame.frame < next ||
        ready.has(frame.frame) ||
        frame.frame >= plan.frames
      )
        throw Error("Invalid movie frame " + frame.frame);
      ready.set(frame.frame, frame.out);
      if (!active && hit) return chain;
      active = true;
      chain = chain.then(drain);
      return chain;
    },
    async finish() {
      await chain;
      if (next !== plan.frames) throw Error("Incomplete movie sequence");
      proc.stdin.end();
      const [code] = await ended;
      if (error) throw error;
      if (code !== 0) throw Error("ffmpeg encode failed");
      await rename(temp, join(out, "motion.mp4"));
    },
    async abort() {
      if (!proc) return;
      proc.stdin.destroy();
      proc.kill();
      await ended;
      await rm(temp, { force: true });
    },
  };
}
