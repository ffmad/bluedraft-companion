/**
 * Zero-dependency Web Audio API procedural mechanical sound synthesizer.
 * Produces understated, realistic tactile audio feedback for direct 3D interaction:
 * - Micro-switch & piano-key clicks (pushers, transport keys, buttons)
 * - Mechanical ratchet ticks (crowns, column wheels, rotary reels, knurled dials)
 * - Soft magnetic detent thumps (lids, sliding covers, jack adapters, bayonets)
 * - Crisp spring flyback snap (chronograph zero-reset)
 */

class TactileAudioEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private lastTickMs = 0;
  private steamNode: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private pumpNode: { osc1: OscillatorNode; osc2: OscillatorNode; gain: GainNode } | null = null;

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(v: boolean) {
    this.enabled = v;
    if (!v) this.stopAllLoops();
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled || typeof window === "undefined") return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Crisp mechanical button / piano-key / pusher click. */
  playSwitchClick(heavy = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. Short tonal click transient
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(heavy ? 1350 : 2100, now);
    osc.frequency.exponentialRampToValueAtTime(heavy ? 240 : 420, now + 0.022);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(heavy ? 0.14 : 0.11, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.032);

    // 2. Tiny tactile release click 18ms later
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(heavy ? 1800 : 2800, now + 0.018);
    osc2.frequency.exponentialRampToValueAtTime(600, now + 0.032);
    gain2.gain.setValueAtTime(0.0001, now + 0.018);
    gain2.gain.linearRampToValueAtTime(0.05, now + 0.02);
    gain2.gain.exponentialRampToValueAtTime(0.0001, now + 0.034);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.018);
    osc2.stop(now + 0.036);
  }

  /** Fine mechanical ratchet / winding crown / rotary reel tick (rate-limited). */
  playRatchetTick(pitchScale = 1.0) {
    const nowMs = performance.now();
    if (nowMs - this.lastTickMs < 28) return;
    this.lastTickMs = nowMs;

    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(3400 * pitchScale, now);
    osc.frequency.exponentialRampToValueAtTime(950 * pitchScale, now + 0.011);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.0012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.013);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.015);
  }

  /** Soft magnetic detent thump for lids, back covers, jack adapters, and crown detents. */
  playDetentSnap(closing = true) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(closing ? 150 : 210, now);
    osc.frequency.exponentialRampToValueAtTime(closing ? 58 : 88, now + 0.055);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.062);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.068);
  }

  /** Fast horological flyback zero-reset snap. */
  playFlybackSnap() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(2600, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.04);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.13, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  /** Authentic mechanical double-curtain rangefinder camera shutter release. */
  playShutterCurtain(gainScale = 1.0) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const burst = (offset: number, freqHi: number, freqLo: number, dur: number, vol: number) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freqHi, now + offset);
      osc.frequency.exponentialRampToValueAtTime(freqLo, now + offset + dur);
      g.gain.setValueAtTime(0.0001, now + offset);
      g.gain.linearRampToValueAtTime(vol * gainScale, now + offset + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur + 0.008);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + dur + 0.012);
    };

    // First curtain metallic release + crisp second curtain close 24ms later
    burst(0.0, 2900, 380, 0.018, 0.16);
    burst(0.024, 2100, 290, 0.024, 0.12);
  }

  /** Subtle analog tape-scrub chirp proportional to platter velocity. */
  playTapeScrub(speedRatio = 1.0, gainScale = 0.6) {
    const nowMs = performance.now();
    if (nowMs - this.lastTickMs < 42) return;
    this.lastTickMs = nowMs;

    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const f = Math.max(180, Math.min(2600, 520 * Math.max(0.25, Math.abs(speedRatio))));

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(f, now);
    osc.frequency.exponentialRampToValueAtTime(f * 0.72, now + 0.022);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.045 * gainScale, now + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.03);
  }

  /** Short electronic confirmation beep (focus lock, memo start, power on). */
  playBeep(freq = 1760, gainScale = 0.5) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.06 * gainScale, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  /** Pleasant 2-note harmonic chime (Bluetooth pairing, wake ready, completion). */
  playChime(rising = true, gainScale = 0.65) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = rising ? [880, 1318.5] : [1318.5, 880];
    notes.forEach((f, idx) => {
      const t0 = now + idx * 0.085;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.055 * gainScale, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.17);
    });
  }

  /** Smoothly modulate a declarative continuous WebAudio channel (`steam_hiss` | `pump_hum`). */
  setContinuousLoop(kind: string, level: number) {
    const clamped = this.enabled ? Math.max(0, Math.min(1, level)) : 0;
    if (kind === "steam_hiss") {
      if (clamped <= 0.015) {
        if (this.steamNode && this.ctx) {
          this.steamNode.gain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
        }
        return;
      }
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (!this.steamNode) {
        const len = Math.floor(ctx.sampleRate * 2);
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 3400;
        bp.Q.value = 0.85;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 1200;
        const gain = ctx.createGain();
        gain.gain.value = 0.0001;
        src.connect(bp);
        bp.connect(hp);
        hp.connect(gain);
        gain.connect(ctx.destination);
        src.start();
        this.steamNode = { src, gain };
      }
      this.steamNode.gain.gain.setTargetAtTime(0.08 * clamped, ctx.currentTime, 0.06);
    } else if (kind === "pump_hum") {
      if (clamped <= 0.015) {
        if (this.pumpNode && this.ctx) {
          this.pumpNode.gain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
        }
        return;
      }
      const ctx = this.ensureContext();
      if (!ctx) return;
      if (!this.pumpNode) {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        osc1.type = "sawtooth";
        osc1.frequency.value = 50;
        osc2.type = "triangle";
        osc2.frequency.value = 100;
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.frequency.value = 210;
        const gain = ctx.createGain();
        gain.gain.value = 0.0001;
        osc1.connect(lp);
        osc2.connect(lp);
        lp.connect(gain);
        gain.connect(ctx.destination);
        osc1.start();
        osc2.start();
        this.pumpNode = { osc1, osc2, gain };
      }
      this.pumpNode.gain.gain.setTargetAtTime(0.055 * clamped, ctx.currentTime, 0.06);
    }
  }

  /** Silence and tear down all active continuous WebAudio channels cleanly. */
  stopAllLoops() {
    if (this.steamNode) {
      try {
        this.steamNode.src.stop();
        this.steamNode.src.disconnect();
        this.steamNode.gain.disconnect();
      } catch {}
      this.steamNode = null;
    }
    if (this.pumpNode) {
      try {
        this.pumpNode.osc1.stop();
        this.pumpNode.osc2.stop();
        this.pumpNode.osc1.disconnect();
        this.pumpNode.osc2.disconnect();
        this.pumpNode.gain.disconnect();
      } catch {}
      this.pumpNode = null;
    }
  }
}

export const tactileAudio = new TactileAudioEngine();
