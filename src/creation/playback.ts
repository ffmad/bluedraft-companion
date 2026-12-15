import { clamp, cycle } from "./score.ts";
import type { LiveSlot } from "./audio";
import type { PoseValues } from "./motion";

import { fader, level, rate, tempo, turn, length, sliders, spool, type Take } from "./take.ts";
export { fader, level, rate, tempo, turn };
export const bars = length;
const start = [22, 6]; // Independent eight-second sections of the original score.
export function mixerLevels(state: PoseValues) {
  const fade = clamp(state[fader]) * 0.5 * Math.PI;
  return {
    gain: [Math.cos(fade) * state[level[0]], Math.sin(fade) * state[level[1]]],
    pitch: tempo.map((name) => 0.92 + 0.16 * state[name]),
  };
}
export function waveforms(song: AudioBuffer, bins = 512) {
  const left = song.getChannelData(0),
    right = song.getChannelData(1);
  return start.map((beat) => {
    const waves = new Float32Array(bins);
    const base = beat * song.sampleRate,
      size = (bars * song.sampleRate) / bins;
    for (let i = 0; i < bins; i++) {
      let power = 0;
      for (let j = Math.floor(size * i); j < size * (i + 1); j += 4) {
        const v = left[base + j] + right[base + j];
        power += v * v;
      }
      waves[i] = Math.sqrt(power / size);
    }
    return waves;
  });
}

/** One session per visit. A silent session can still drive all seven controls.
 * Network requests, device inputs and screen recording are never involved. */
export class PerformanceBus {
  private ctx?: AudioContext;
  private node?: AudioWorkletNode;
  private live = false;
  private closed = false;
  private starting?: Promise<void>;
  private serial = 0;
  private positions: number[] = [];
  private recording?: { id: number; done: (t: Take) => void };
  elapsed = -2;
  private hold = [false, false];
  private pitch = [1, 1];
  private playing = [false, false];
  private gain = [1, 0];
  pulse = 0;
  muted = false;
  position = [0, 0];
  private song: () => Promise<AudioBuffer | undefined>;
  private unavailable: () => void;
  private slot?: LiveSlot;
  constructor(song: () => Promise<AudioBuffer | undefined>, unavailable: () => void, slot?: LiveSlot) {
    this.song = song;
    this.unavailable = unavailable;
    this.slot = slot;
  }
  async start() {
    if (this.closed || this.muted) return;
    if (this.ctx?.state === "suspended") void this.ctx.resume().catch(() => {});
    if (!this.starting)
      this.starting = this.connect().catch(() => {
        if (!this.closed) {
          this.muted = true;
          this.unavailable();
        }
        this.release();
      });
    return this.starting;
  }
  private async connect() {
    if (!window.isSecureContext) throw Error("Audio requires localhost or HTTPS.");
    const ctx = (this.ctx = this.slot?.context ?? new AudioContext({ latencyHint: "interactive" }));
    const [track] = await Promise.all([
      this.song(),
      ctx.resume(),
      ctx.audioWorklet.addModule(new URL("./performance.worklet.js", import.meta.url)),
    ]);
    if (this.closed) return;
    if (!track || track.duration < 30) throw Error("Missing performance stems.");
    const stems = start.map((t) =>
      [0, 1].map((i) => track.getChannelData(i).slice(t * track.sampleRate, (t + bars) * track.sampleRate)),
    );
    const node = (this.node = new AudioWorkletNode(ctx, "bd-twin-transport", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { stems, starts: this.position, sourceRate: track.sampleRate },
    }));
    node.onprocessorerror = () => {
      if (!this.closed) {
        this.release();
        this.unavailable();
      }
    };
    node.port.onmessage = ({ data }) => {
      if (this.closed) return;
      if (data.type === "take") {
        if (this.recording && this.recording.id === data.id) {
          const { done } = this.recording;
          this.recording = undefined;
          done(data);
        }
        return;
      }
      this.live = true;
      this.position[0] = data[0];
      this.position[1] = data[1];
      this.pulse = Math.max(this.pulse, clamp((data[2] - 0.2) * 2.6));
      if (this.recording && data[3] != null) this.elapsed = data[3];
    };
    this.send();
    this.hold.forEach((h, i) => {
      if (h) this.turn(i, 0);
    });
    node.connect(ctx.destination);
  }
  async record(done: (t: Take) => void) {
    const id = ++this.serial;
    await this.start();
    const node = this.node,
      rate = this.ctx?.sampleRate;
    if (this.closed || this.muted || !node || !rate || this.ctx?.state !== "running" || id !== this.serial)
      return false;
    const data = spool(rate);
    if (this.slot && !this.slot.arm()) return false;
    this.recording = { id, done };
    this.elapsed = -2;
    this.hold = [false, false];
    node.port.postMessage({ type: "arm", id, at: this.slot?.at, ...data }, [
      data.left.buffer,
      data.right.buffer,
      data.motion.buffer,
    ]);
    return true;
  }
  cancel() {
    this.serial++;
    this.recording = undefined;
    this.node?.port.postMessage({ type: "abort" });
  }
  private send() {
    this.node?.port.postMessage({
      type: "levels",
      play: this.playing,
      gain: this.gain,
      pitch: this.pitch,
      mute: this.muted,
      sliders: this.positions,
    });
  }
  set(playing: boolean[], state: PoseValues, mute: boolean) {
    this.muted = mute;
    this.playing = [...playing];
    this.positions = sliders.map((key) => state[key]);
    const { gain, pitch } = mixerLevels(state);
    this.gain = gain;
    this.pitch = pitch;
    this.send();
  }
  turn(side: number, angle: number, phase?: number) {
    const by = angle / (2 * Math.PI * rate[side]);
    this.hold[side] = true;
    if (!this.live) this.position[side] += by;
    this.node?.port.postMessage({ type: "turn", side, by, phase });
  }
  drop(side: number) {
    this.hold[side] = false;
    this.node?.port.postMessage({ type: "drop", side });
  }
  cue(side: number, to = 0) {
    this.position[side] = to;
    this.node?.port.postMessage({ type: "cue", side, to });
  }
  sample(dt: number, pose: PoseValues) {
    this.pulse *= Math.exp(-dt * 11);
    for (let i = 0; i < 2; i++) {
      if (!this.live && this.playing[i] && !this.hold[i]) this.position[i] += dt * this.pitch[i];
      pose[turn[i]] = cycle(this.position[i] * rate[i]);
    }
  }
  private release() {
    this.live = false;
    if (this.node) {
      this.node.port.postMessage({ type: "stop" });
      this.node.port.onmessage = null;
      this.node.port.close();
      this.node.disconnect();
    }
    this.node = undefined;
    this.slot?.restore();
    if (!this.slot && this.ctx && this.ctx.state !== "closed") void this.ctx.close().catch(() => {});
    this.ctx = undefined;
  }
  dispose() {
    this.cancel();
    this.closed = true;
    this.release();
  }
}
