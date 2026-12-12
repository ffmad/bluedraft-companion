/**
 * Lazy-loaded Real Web Audio Field-Recording, 3-Preset Studio Tape Deck,
 * Peak-Hold FFT Spectrum, Triggered Oscilloscope & Real Live Mic Tape Recording Engine (Digital Screens v2.5).
 * Only imported dynamically when a blueprint has audio/tape displays!
 */

export type TapePresetId = "rhodes" | "synth" | "vinyl" | "mic";

export interface LiveAudioTelemetry {
  active: boolean;
  micActive: boolean;
  micRecording: boolean;
  hasMicTake: boolean;
  preset: TapePresetId;
  speakerMode: "HP" | "SPK";
  vuL: number;
  vuR: number;
  peakDb: number;
  fft: Uint8Array;
  peakFft: Float32Array;
  wave: Uint8Array;
}

const PRESET_CYCLE: TapePresetId[] = ["rhodes", "synth", "vinyl"];

export class LiveAudioTapeEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private filterNode: BiquadFilterNode | null = null;
  private masterGain: GainNode | null = null;

  private presetBuffers = new Map<TapePresetId, AudioBuffer>();
  private activePreset: TapePresetId = "rhodes";
  private activeSource: AudioBufferSourceNode | null = null;

  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private micActive = false;
  private micRecording = false;
  private hasMicTake = false;

  private playing = false;
  private speakerMode: "HP" | "SPK" = "HP";
  private muted = false;
  private currentOffsetSec = 0;
  private startedCtxTime = 0;
  private currentRate = 1.0;

  private fftBuf = new Uint8Array(128);
  private peakFftBuf = new Float32Array(128);
  private waveBuf = new Uint8Array(256);

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
        this.filterNode = this.ctx.createBiquadFilter();
        this.filterNode.type = "allpass";
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0 : 0.24;

        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.72;
        this.fftBuf = new Uint8Array(this.analyser.frequencyBinCount);
        this.peakFftBuf = new Float32Array(this.analyser.frequencyBinCount);
        this.waveBuf = new Uint8Array(this.analyser.fftSize);

        this.filterNode.connect(this.analyser);
        this.analyser.connect(this.masterGain);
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

  private getOrSynthesizeBuffer(ctx: AudioContext, id: TapePresetId): AudioBuffer {
    const existing = this.presetBuffers.get(id);
    if (existing) return existing;
    const buf =
      id === "synth"
        ? this.synthesizeAnalogArpLoop(ctx)
        : id === "vinyl"
          ? this.synthesizeRainVinylLoop(ctx)
          : this.synthesizeWarmRhodesLoop(ctx);
    this.presetBuffers.set(id, buf);
    return buf;
  }

  /** Preset 1: Warm Lo-Fi Major-9th Fender Rhodes + brushed studio kick (12s, 0 KB download). */
  private synthesizeWarmRhodesLoop(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 12.0);
    const buf = ctx.createBuffer(2, len, sr);
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);

    const chords = [
      [174.61, 220.0, 261.63, 329.63, 392.0],
      [164.81, 196.0, 246.94, 293.66, 392.0],
      [146.83, 174.61, 220.0, 261.63, 329.63],
      [130.81, 164.81, 196.0, 246.94, 293.66],
    ];
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646 - 0.5;
    };

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const barIdx = Math.floor(t / 3.0) % chords.length;
      const barT = t % 3.0;
      const chord = chords[barIdx];
      const env = Math.min(1, barT / 0.018) * Math.exp(-barT * 0.88);
      const trem = 0.85 + 0.15 * Math.sin(2 * Math.PI * 3.8 * t);
      let sL = 0;
      let sR = 0;
      for (let k = 0; k < chord.length; k++) {
        const phase = 2 * Math.PI * chord[k] * t;
        const tine = Math.sin(phase) + 0.18 * Math.sin(phase * 2) * Math.exp(-barT * 3.2);
        const pan = k / Math.max(1, chord.length - 1);
        sL += tine * (1 - pan * 0.45);
        sR += tine * (0.55 + pan * 0.45);
      }
      const beatT = t % 0.75;
      const pulse = Math.exp(-beatT * 28) * Math.sin(2 * Math.PI * 115 * beatT) * 0.22;
      L[i] = (sL * 0.11 * env * trem + pulse + rand() * 0.01) * 0.82;
      R[i] = (sR * 0.11 * env * trem + pulse * 0.95 + rand() * 0.01) * 0.82;
    }
    return buf;
  }

  /** Preset 2: OP-1 / Prophet-style Analog Poly-Arpeggio with sub-bass & filter sweep. */
  private synthesizeAnalogArpLoop(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 12.0);
    const buf = ctx.createBuffer(2, len, sr);
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);

    const notes = [261.63, 329.63, 392.0, 493.88, 523.25, 493.88, 392.0, 329.63];
    const bass = [65.41, 73.42, 82.41, 61.74];
    const stepDur = 0.1875; // 160 BPM 16th-note pulse

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const step = Math.floor(t / stepDur);
      const stepT = t % stepDur;
      const f = notes[step % notes.length] * (Math.floor(t / 6) % 2 === 1 ? 0.8909 : 1.0);
      const bf = bass[Math.floor(t / 3.0) % bass.length];
      const env = Math.min(1, stepT / 0.008) * Math.exp(-stepT * 9.5);
      const bright = 0.55 + 0.45 * Math.sin(2 * Math.PI * 0.25 * t);
      const saw =
        Math.sin(2 * Math.PI * f * t) +
        0.5 * bright * Math.sin(4 * Math.PI * f * t) +
        0.25 * bright * Math.sin(6 * Math.PI * f * t);
      const sub = Math.sin(2 * Math.PI * bf * t) * 0.24;
      const stereoPan = 0.5 + 0.38 * Math.sin(step * 0.8);
      L[i] = (saw * env * 0.19 * (1 - stereoPan * 0.5) + sub) * 0.78;
      R[i] = (saw * env * 0.19 * (0.5 + stereoPan * 0.5) + sub) * 0.78;
    }
    return buf;
  }

  /** Preset 3: Kyoto Rain, Cozy Vinyl Crackle & Warm Tape Pad. */
  private synthesizeRainVinylLoop(ctx: AudioContext): AudioBuffer {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 12.0);
    const buf = ctx.createBuffer(2, len, sr);
    const L = buf.getChannelData(0);
    const R = buf.getChannelData(1);

    let seed = 9001;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646 - 0.5;
    };
    let lpL = 0;
    let lpR = 0;
    const padFreqs = [110.0, 164.81, 220.0, 277.18, 329.63];

    for (let i = 0; i < len; i++) {
      const t = i / sr;
      // Soft filtered pink-ish rain bed
      lpL = lpL * 0.91 + rand() * 0.09;
      lpR = lpR * 0.91 + rand() * 0.09;
      // Occasional subtle vinyl pop
      const pop = Math.abs(rand()) > 0.4992 ? rand() * 0.35 : 0;
      const swell = 0.55 + 0.45 * Math.sin((2 * Math.PI * t) / 12.0);
      let pad = 0;
      for (const pf of padFreqs) {
        pad += Math.sin(2 * Math.PI * pf * t + Math.sin(t * 0.7) * 0.3);
      }
      L[i] = lpL * 0.55 + pop + pad * 0.045 * swell;
      R[i] = lpR * 0.55 + pop * 0.6 + pad * 0.045 * (1.1 - swell * 0.25);
    }
    return buf;
  }

  public getPreset(): TapePresetId {
    return this.activePreset;
  }

  public setPreset(id: TapePresetId) {
    if (id === "mic" && !this.hasMicTake) return;
    if (this.activePreset === id) return;
    const wasPlaying = this.playing;
    const rate = this.currentRate;
    this.activePreset = id;
    if (wasPlaying) {
      this.stopPlayback();
      this.setPlayback(true, rate, 0);
    }
  }

  public cyclePreset(): TapePresetId {
    const list: TapePresetId[] = this.hasMicTake ? [...PRESET_CYCLE, "mic"] : PRESET_CYCLE;
    const next = list[(list.indexOf(this.activePreset) + 1) % list.length];
    this.setPreset(next);
    return next;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.24, this.ctx.currentTime, 0.03);
    }
  }

  /** Switch live EQ between full-range Headphones (HP) and tiny built-in mini-speaker (SPK)! */
  setSpeakerMode(mode: "HP" | "SPK") {
    if (this.speakerMode === mode) return;
    this.speakerMode = mode;
    if (!this.filterNode || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (mode === "SPK") {
      this.filterNode.type = "bandpass";
      this.filterNode.frequency.setTargetAtTime(1450, now, 0.04);
      this.filterNode.Q.setTargetAtTime(1.15, now, 0.04);
    } else {
      this.filterNode.type = "allpass";
    }
  }

  /** Start or update continuous playback at `rate` (1.0 = normal, 2.2 = FF scrub, etc.). */
  setPlayback(shouldPlay: boolean, rate = 1.0, offsetSec?: number) {
    const clampedRate = Math.max(0.18, Math.min(3.5, Math.abs(rate) || 1.0));
    if (!shouldPlay) {
      this.stopPlayback();
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx || !this.filterNode) return;
    const buffer = this.getOrSynthesizeBuffer(ctx, this.activePreset);

    if (this.playing && this.activeSource) {
      this.currentRate = clampedRate;
      this.activeSource.playbackRate.setTargetAtTime(clampedRate, ctx.currentTime, 0.035);
      return;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = clampedRate;
    src.connect(this.filterNode);
    const startOff =
      (((offsetSec ?? this.currentOffsetSec) % buffer.duration) + buffer.duration) % buffer.duration;
    src.start(0, startOff);
    this.activeSource = src;
    this.playing = true;
    this.currentRate = clampedRate;
    this.startedCtxTime = ctx.currentTime;
    this.currentOffsetSec = startOff;
  }

  stopPlayback() {
    if (this.activeSource && this.ctx) {
      const buf = this.presetBuffers.get(this.activePreset);
      if (buf) {
        const elapsed = (this.ctx.currentTime - this.startedCtxTime) * this.currentRate;
        this.currentOffsetSec = (this.currentOffsetSec + elapsed) % buf.duration;
      }
      try {
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch {}
      this.activeSource = null;
    }
    this.playing = false;
  }

  /** Physical tape-head audio scrub burst when user spins the 3D tape reel with their finger! */
  scrubPulse(angularVelDegPerSec: number, timecodeSec: number) {
    const absVel = Math.abs(angularVelDegPerSec);
    if (absVel < 18) return;
    const rate = Math.max(0.35, Math.min(3.2, absVel / 135));
    this.setPlayback(true, rate, timecodeSec);
  }

  async startMic(): Promise<boolean> {
    if (this.micActive) return true;
    const ctx = this.ensureContext();
    if (!ctx || !this.analyser || !navigator.mediaDevices?.getUserMedia) return false;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const src = ctx.createMediaStreamSource(stream);
      // Connect mic to analyser ONLY (never to destination speakers to prevent feedback!)
      src.connect(this.analyser);
      this.micStream = stream;
      this.micSource = src;
      this.micActive = true;
      return true;
    } catch {
      return false;
    }
  }

  /** Record live microphone directly onto the virtual magnetic tape reel so you can play & scrub it! */
  startMicRecording() {
    if (!this.micActive || !this.micStream || this.micRecording || typeof MediaRecorder === "undefined") return;
    try {
      this.recordedChunks = [];
      const rec = new MediaRecorder(this.micStream);
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.recordedChunks.push(ev.data);
      };
      rec.onstop = async () => {
        this.micRecording = false;
        if (this.recordedChunks.length === 0 || !this.ctx) return;
        try {
          const blob = new Blob(this.recordedChunks, { type: rec.mimeType || "audio/webm" });
          const arr = await blob.arrayBuffer();
          const decoded = await this.ctx.decodeAudioData(arr);
          if (decoded.duration > 0.15) {
            this.presetBuffers.set("mic", decoded);
            this.hasMicTake = true;
            this.activePreset = "mic";
          }
        } catch {
          // Ignore unsupported codec fallback silently
        }
      };
      rec.start();
      this.mediaRecorder = rec;
      this.micRecording = true;
    } catch {
      this.micRecording = false;
    }
  }

  stopMicRecording() {
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch {}
    }
    this.mediaRecorder = null;
    this.micRecording = false;
  }

  stopMic() {
    this.stopMicRecording();
    this.micActive = false;
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {}
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
  }

  isMicActive(): boolean {
    return this.micActive;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  /** Read live real-time FFT spectrum, peak-hold caps, waveform, and true RMS VU levels! */
  getTelemetry(playbackSec?: number): LiveAudioTelemetry {
    let vuL = 0.03;
    let vuR = 0.03;
    let peakDb = -48;
    let gotRealAnalyserSignal = false;

    if (this.analyser && this.ctx?.state === "running" && (this.playing || this.micActive)) {
      this.analyser.getByteFrequencyData(this.fftBuf);
      this.analyser.getByteTimeDomainData(this.waveBuf);
      let sumSq = 0;
      let maxAbs = 0;
      for (let i = 0; i < this.waveBuf.length; i++) {
        const s = (this.waveBuf[i] - 128) / 128;
        sumSq += s * s;
        if (Math.abs(s) > maxAbs) maxAbs = Math.abs(s);
      }
      if (maxAbs > 0.008) {
        gotRealAnalyserSignal = true;
        const rms = Math.sqrt(sumSq / this.waveBuf.length);
        vuL = Math.min(1, rms * 3.8);
        vuR = Math.min(1, rms * 3.55 + (this.fftBuf[4] || 0) / 1400);
        peakDb = Math.max(-48, Math.min(0, Math.round(20 * Math.log10(Math.max(1e-4, maxAbs)))));
      }
    }

    // When AudioContext is suspended (autoplay policy / muted / headless), decode live PCM directly from the active tape AudioBuffer!
    if (!gotRealAnalyserSignal && this.playing) {
      const ctx = this.ctx;
      const buf = ctx ? this.getOrSynthesizeBuffer(ctx, this.activePreset) : null;
      const tSec = playbackSec ?? (performance.now() * 0.001);
      if (buf) {
        const sr = buf.sampleRate;
        const L = buf.getChannelData(0);
        const R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
        const baseIdx = Math.floor(((tSec * this.currentRate) % buf.duration) * sr);
        let sumL = 0;
        let sumR = 0;
        let maxAbs = 0;
        const stride = 2;
        for (let i = 0; i < this.waveBuf.length; i++) {
          const si = (baseIdx + i * stride) % L.length;
          const vL = L[si] || 0;
          const vR = R[si] || 0;
          sumL += vL * vL;
          sumR += vR * vR;
          const a = Math.max(Math.abs(vL), Math.abs(vR));
          if (a > maxAbs) maxAbs = a;
          this.waveBuf[i] = Math.max(0, Math.min(255, Math.round(128 + vL * 220)));
        }
        vuL = Math.min(1, Math.sqrt(sumL / this.waveBuf.length) * 4.4);
        vuR = Math.min(1, Math.sqrt(sumR / this.waveBuf.length) * 4.4);
        peakDb = Math.max(-48, Math.min(0, Math.round(20 * Math.log10(Math.max(1e-4, maxAbs * 1.6)))));

        // Real 24+ band logarithmic musical spectrum (55 Hz -> 4.2 kHz) directly from the tape PCM window!
        const N = 256;
        for (let k = 0; k < 44 && k < this.fftBuf.length; k++) {
          const tBand = k / 35;
          const freqHz = 55 * Math.pow(76, Math.min(1, tBand));
          const wStep = (2 * Math.PI * freqHz) / sr;
          let re = 0;
          let im = 0;
          for (let n = 0; n < N; n++) {
            const si = (baseIdx + n) % L.length;
            const sample = L[si] || 0;
            const win = 0.5 * (1 - Math.cos((2 * Math.PI * n) / (N - 1)));
            const ang = wStep * n;
            re += sample * win * Math.cos(ang);
            im -= sample * win * Math.sin(ang);
          }
          // Pink-noise perceptual tilt + log compression so fundamentals & upper harmonics fill all 24 bands cleanly
          const rawMag = Math.sqrt(re * re + im * im) / (N * 0.055);
          const tilt = 1 + tBand * 1.85;
          const mag = Math.pow(Math.min(1.2, rawMag * tilt), 0.62);
          this.fftBuf[k] = Math.max(0, Math.min(255, Math.round(mag * 255)));
        }
        gotRealAnalyserSignal = true;
      }
    }

    if (gotRealAnalyserSignal) {
      for (let i = 0; i < this.fftBuf.length; i++) {
        const norm = this.fftBuf[i] / 255;
        this.peakFftBuf[i] = Math.max(norm, this.peakFftBuf[i] - 0.016);
      }
    } else {
      for (let i = 0; i < this.peakFftBuf.length; i++) {
        this.peakFftBuf[i] = Math.max(0, this.peakFftBuf[i] - 0.035);
      }
    }

    return {
      active: gotRealAnalyserSignal,
      micActive: this.micActive,
      micRecording: this.micRecording,
      hasMicTake: this.hasMicTake,
      preset: this.activePreset,
      speakerMode: this.speakerMode,
      vuL,
      vuR,
      peakDb,
      fft: this.fftBuf,
      peakFft: this.peakFftBuf,
      wave: this.waveBuf,
    };
  }

  dispose() {
    this.stopPlayback();
    this.stopMic();
    this.presetBuffers.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
