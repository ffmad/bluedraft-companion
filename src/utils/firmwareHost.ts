/**
 * Domain-Agnostic Project Firmware Host (`bluedraft v0.7` `SimDisplaySpec.firmware`).
 *
 * Dynamically loads a project-local ES module (`/api/file/<projectId>/<firmware>`) and provides
 * only two universal hardware abstractions — zero product/game-specific code lives here:
 *   1. Canvas2D framebuffer rendering (`render(state, ctx, w, h, env)`)
 *   2. Generic 4-voice WebAudio synth bus (`host.audio.tone(...)` / `host.audio.noise(...)`)
 *      with declarative master volume scaling and speaker/headphone EQ routing.
 */
import type { SimDisplaySpec, SimValue } from "../types";

export type SynthWave = "square" | "triangle" | "sawtooth" | "sine";

export interface FirmwareAudioHost {
  tone(voice: number, wave: SynthWave, freqHz: number, gain: number, durationSec?: number): void;
  noise(freqHz: number, gain: number, durationSec?: number): void;
  silence(): void;
}

export interface FirmwareRuntimeHost {
  setVar(id: string, value: SimValue): void;
  audio: FirmwareAudioHost;
}

export interface FirmwareModuleExports {
  init?: (ctx: { width: number; height: number; displayId: string }) => unknown;
  update?: (state: unknown, dt: number, env: Record<string, SimValue>, host: FirmwareRuntimeHost) => void;
  render?: (
    state: unknown,
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    env: Record<string, SimValue>
  ) => void;
  onPowerOff?: (state: unknown) => void;
}

class GenericSynthBus implements FirmwareAudioHost {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private eqFilter: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private voices = new Map<number, { osc: OscillatorNode; gain: GainNode; stopAt: number }>();
  private enabled = true;
  private volume = 0.7;
  private eqMode: "speaker" | "headphones" = "speaker";

  private ensureAudio(): AudioContext | null {
    if (!this.enabled || this.volume <= 0.005 || typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
        this.eqFilter = this.ctx.createBiquadFilter();
        this.eqFilter.type = "highpass";
        this.eqFilter.frequency.value = this.eqMode === "speaker" ? 340 : 28;
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.volume * 0.22;
        this.eqFilter.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  setEnabled(v: boolean) {
    this.enabled = v;
    if (!v) this.silence();
  }

  setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, Number.isFinite(vol) ? vol : 0));
    if (this.masterGain && this.ctx) {
      const target = this.enabled ? this.volume * 0.22 : 0.0001;
      this.masterGain.gain.setTargetAtTime(Math.max(0.0001, target), this.ctx.currentTime, 0.025);
    }
    if (this.volume <= 0.005) this.silence();
  }

  setEqMode(mode: "speaker" | "headphones") {
    if (this.eqMode === mode) return;
    this.eqMode = mode;
    if (this.eqFilter && this.ctx) {
      this.eqFilter.frequency.setTargetAtTime(mode === "speaker" ? 340 : 28, this.ctx.currentTime, 0.04);
    }
  }

  tone(voice: number, wave: SynthWave, freqHz: number, gain: number, durationSec = 0.09) {
    const ctx = this.ensureAudio();
    if (!ctx || !this.eqFilter || freqHz <= 18 || gain <= 0.001) return;
    const now = ctx.currentTime;
    const slot = Math.max(0, Math.min(3, Math.floor(voice)));
    const clampedGain = Math.max(0.0001, Math.min(1, gain)) * 0.45;
    const dur = Math.max(0.015, Math.min(1.5, durationSec));

    const prev = this.voices.get(slot);
    if (prev) {
      try {
        prev.osc.stop(now);
        prev.osc.disconnect();
        prev.gain.disconnect();
      } catch {}
      this.voices.delete(slot);
    }

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freqHz, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(clampedGain, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(g);
    g.connect(this.eqFilter);
    osc.start(now);
    osc.stop(now + dur + 0.008);
    this.voices.set(slot, { osc, gain: g, stopAt: now + dur });
  }

  noise(freqHz: number, gain: number, durationSec = 0.07) {
    const ctx = this.ensureAudio();
    if (!ctx || !this.eqFilter || gain <= 0.001) return;
    if (!this.noiseBuf) {
      const len = Math.floor(ctx.sampleRate * 0.5);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;
    }
    const now = ctx.currentTime;
    const dur = Math.max(0.015, Math.min(0.6, durationSec));
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(Math.max(120, Math.min(9000, freqHz)), now);
    bp.Q.value = 1.2;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(Math.max(0.0001, Math.min(1, gain)) * 0.5, now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.eqFilter);
    src.start(now);
    src.stop(now + dur + 0.01);
  }

  silence() {
    for (const v of this.voices.values()) {
      try {
        v.osc.stop();
        v.osc.disconnect();
        v.gain.disconnect();
      } catch {}
    }
    this.voices.clear();
  }

  dispose() {
    this.silence();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.eqFilter = null;
    this.noiseBuf = null;
  }
}

// Only modules the user has already opened in this page can supply silent
// instances to a scene. No import occurs when a take is restored or shared.
const opened = new Map<string, FirmwareModuleExports>();
const moduleKey = (project: string, spec: SimDisplaySpec) => JSON.stringify([project, spec.firmware]);
export class FirmwareInstance {
  public readonly displayId: string;
  public readonly spec: SimDisplaySpec;
  private mod: FirmwareModuleExports | null = null;
  private state: unknown = null;
  private synth = new GenericSynthBus();
  private disposed = false;
  public loadError: string | null = null;

  constructor(spec: SimDisplaySpec) {
    this.displayId = spec.id;
    this.spec = spec;
  }

  async load(projectId: string) {
    if (!this.spec.firmware || this.disposed) return;
    const rel = this.spec.firmware.replace(/^\/+/, "");
    const url = `/api/file/${encodeURIComponent(projectId)}/${rel}?t=${Date.now()}`;
    try {
      const mod = (await import(/* @vite-ignore */ url)) as FirmwareModuleExports;
      if (this.disposed) return;
      this.mod = mod;
      this.reset();
      if (!this.loadError) opened.set(moduleKey(projectId, this.spec), mod);
    } catch (err) {
      this.loadError = err instanceof Error ? err.message : String(err);
      console.warn(`[BlueDraft FirmwareHost] Failed to load ${url}:`, err);
    }
  }

  static replay(projectId: string, spec: SimDisplaySpec) {
    const mod = opened.get(moduleKey(projectId, spec));
    if (!mod) return;
    const host = new FirmwareInstance(spec);
    host.mod = mod;
    host.setAudioState(false, 0, "speaker");
    host.reset();
    return host;
  }

  reset() {
    const mod = this.mod;
    if (!mod || this.disposed) return;
    try {
      const w = this.spec.resolution?.[0] ?? 256;
      const h = this.spec.resolution?.[1] ?? 128;
      if (typeof mod.init === "function") {
        this.state = mod.init({ width: w, height: h, displayId: this.displayId });
      } else {
        this.state = {};
      }
      this.loadError = null;
    } catch (err) {
      this.loadError = err instanceof Error ? err.message : String(err);
    }
  }

  isLoaded(): boolean {
    return this.mod !== null;
  }

  setAudioState(enabled: boolean, volume: number, eqMode: "speaker" | "headphones") {
    this.synth.setEnabled(enabled);
    this.synth.setVolume(volume);
    this.synth.setEqMode(eqMode);
  }

  update(dt: number, env: Record<string, SimValue>, setVar: (id: string, val: SimValue) => void) {
    if (!this.mod || this.disposed || typeof this.mod.update !== "function") return;
    try {
      this.mod.update(this.state, dt, env, { setVar, audio: this.synth });
    } catch (err) {
      this.loadError = err instanceof Error ? err.message : String(err);
    }
  }

  render(ctx: CanvasRenderingContext2D, w: number, h: number, env: Record<string, SimValue>): boolean {
    if (this.disposed) return false;
    if (this.loadError) {
      ctx.fillStyle = "#091529";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#fb7185";
      ctx.font = `700 ${Math.max(8, Math.floor(h * 0.08))}px ui-monospace, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("FIRMWARE ERR", w * 0.5, h * 0.5);
      return true;
    }
    if (!this.mod || typeof this.mod.render !== "function") return false;
    try {
      this.mod.render(this.state, ctx, w, h, env);
      return true;
    } catch (err) {
      this.loadError = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  onPowerOff() {
    this.synth.silence();
    if (this.mod && typeof this.mod.onPowerOff === "function") {
      try {
        this.mod.onPowerOff(this.state);
      } catch {}
    }
  }

  dispose() {
    this.disposed = true;
    this.synth.dispose();
    this.mod = null;
    this.state = null;
  }
}
