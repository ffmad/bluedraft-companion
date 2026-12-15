import { RATE } from "./music";
import ScoreWorker from "./music.worker.ts?worker&inline";
import { chime } from "./journal";

/** Produce the master away from the render loop. Both AudioContexts and
 * encoders consume the same stereo samples, including on a paused seek. */
export function scoreBuffer(signal: AbortSignal): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new ScoreWorker();
    const release = () => {
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      release();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = (event) => {
      release();
      reject(Error(event.message || "Audio is unavailable."));
    };
    worker.onmessage = ({ data }) => {
      release();
      try {
        const result = new AudioBuffer({ sampleRate: RATE, length: data[0].length, numberOfChannels: 2 });
        data.forEach((channel: Float32Array<ArrayBuffer>, i: number) => result.copyToChannel(channel, i));
        resolve(result);
      } catch (error) {
        reject(error);
      }
    };
    worker.postMessage("render");
  });
}

export interface LiveSlot {
  context: AudioContext;
  at: number;
  arm(): boolean;
  restore(): void;
}

export class Monitor {
  private context?: AudioContext;
  private track?: AudioBufferSourceNode;
  private level?: GainNode;
  private started = 0;
  private chimes?: GainNode;
  private notes?: GainNode;
  buffer?: AudioBuffer;

  async unlock() {
    this.context ??= new AudioContext({ latencyHint: "interactive" });
    if (this.context.state === "suspended") await this.context.resume();
    return this.context.state === "running";
  }
  // Each milestone adds a voice to the same chord as the first frame.
  // Never loop to fill time and never depend on receiving every poll.
  progress(index: number) {
    const ctx = this.context;
    if (!ctx || ctx.state !== "running") return;
    if (!this.chimes) {
      this.chimes = ctx.createGain();
      this.chimes.gain.value = 1.04;
      this.chimes.connect(ctx.destination);
      this.notes = ctx.createGain();
      this.notes.connect(this.chimes);
      const delay = ctx.createDelay(),
        echo = ctx.createGain();
      delay.delayTime.value = 0.375;
      echo.gain.value = 0.244;
      this.notes.connect(delay).connect(echo).connect(this.chimes);
    }
    const origin = ctx.currentTime;
    for (const { hz, detune, gain, duration, delay, pan } of chime(index)) {
      const at = origin + delay;
      const voice = ctx.createOscillator(),
        env = ctx.createGain();
      voice.frequency.setValueAtTime(hz * detune, at);
      voice.frequency.exponentialRampToValueAtTime(hz, at + 0.047);
      env.gain.setValueAtTime(0, at);
      env.gain.linearRampToValueAtTime(gain, at + 0.006);
      env.gain.exponentialRampToValueAtTime(0.00001, at + duration);
      const stereo = ctx.createStereoPanner();
      stereo.pan.value = pan;
      voice.connect(env).connect(stereo).connect(this.notes!);
      voice.start(at);
      voice.stop(at + duration + 0.02);
    }
  }
  stop() {
    const ctx = this.context;
    if (this.chimes && ctx) {
      const release = this.chimes;
      release.gain.setTargetAtTime(0, ctx.currentTime, 0.013);
      setTimeout(() => release.disconnect(), 160);
      this.chimes = undefined;
      this.notes = undefined;
    }
    if (this.track && ctx && this.level) {
      const end = ctx.currentTime + 0.012;
      this.level.gain.cancelScheduledValues(ctx.currentTime);
      this.level.gain.setTargetAtTime(0, ctx.currentTime, 0.0025);
      this.track.stop(end);
    }
    this.track = undefined;
  }
  sync(t: number) {
    this.stop();
    const ctx = this.context;
    if (!ctx || ctx.state !== "running" || !this.buffer || t >= this.buffer.duration) return;
    const track = (this.track = ctx.createBufferSource());
    this.level = ctx.createGain();
    this.level.gain.value = 0;
    this.level.gain.linearRampToValueAtTime(0.77, ctx.currentTime + 0.008);
    track.buffer = this.buffer;
    track.connect(this.level).connect(ctx.destination);
    this.started = ctx.currentTime - t;
    track.start(ctx.currentTime, t);
  }
  // Punch the deck into a single continuous master. Both tracks use the
  // same hardware clock, even when a paint or pointer event arrives late.
  slot(start: number, seconds: number): LiveSlot | undefined {
    const context = this.context,
      track = this.track,
      level = this.level?.gain;
    if (!context || context.state !== "running" || !track || !level) return;
    const at = this.started + start,
      end = at + seconds;
    let armed = false;
    return {
      context,
      at,
      arm: () => {
        if (track !== this.track || context.state !== "running" || context.currentTime > at - 0.04) return false;
        level.setValueAtTime(0.77, at - 0.005);
        level.linearRampToValueAtTime(0, at);
        level.setValueAtTime(0, end);
        level.linearRampToValueAtTime(0.77, end + 0.005);
        armed = true;
        return true;
      },
      restore: () => {
        if (armed && track === this.track && context.currentTime < end) {
          level.cancelAndHoldAtTime(context.currentTime);
          level.linearRampToValueAtTime(0.77, context.currentTime + 0.008);
        }
        armed = false;
      },
    };
  }
  position() {
    if (!this.track || !this.context || this.context.state !== "running") return null;
    return this.context.currentTime - this.started;
  }
  dispose() {
    this.stop();
    void this.context?.close();
    this.context = undefined;
    this.buffer = undefined;
  }
}
