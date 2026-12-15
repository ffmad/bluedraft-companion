// Runs on the audio rendering thread. No allocations inside either sample
// loop. A grabbed disc chases its angular target on the source PCM clock.
class TwinTransport extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { starts, sourceRate, stems } = options.processorOptions;
    this.rate = sourceRate;
    this.stopped = false;
    this.frame = 0;
    this.tape = null;
    this.sliders = [0.5, 0.82, 0.82, 0.5, 0.5];
    this.peak = 0;
    this.h = stems.map(([left, right], i) => ({
      left,
      right,
      length: left.length,
      pos: starts[i] * sourceRate,
      goal: 0,
      holding: false,
      phase: 0,
      play: false,
      pitch: 1,
      level: 0,
      velocity: 0,
      smooth: 0,
      amount: 0,
      loL: 0,
      loR: 0,
      subL: 0,
      subR: 0,
      toneL: 0,
      toneR: 0,
    }));
    this.port.onmessage = ({ data: d }) => {
      if (d.type === "stop") {
        this.stopped = true;
        return;
      }
      if (d.type === "abort") {
        this.tape = null;
        return;
      }
      if (d.type === "arm") {
        this.tape = d;
        d.cursor = d.at == null ? -2 * sampleRate : null;
        d.frame = 0;
        for (const h of this.h) {
          h.pos = h.velocity = h.goal = h.smooth = 0;
          h.holding = false;
        }
        return;
      }
      if (d.type === "levels") {
        if (d.sliders) this.sliders = d.sliders;
        for (let k = 0; k < 2; k++) {
          const h = this.h[k];
          h.play = d.play[k];
          h.pitch = d.pitch[k];
          h.level = d.mute ? 0 : d.gain[k];
        }
        return;
      }
      const h = this.h[d.side];
      if (d.type === "drop") {
        h.holding = false;
        return;
      }
      if (d.type === "turn") {
        if (!h.holding) h.goal = h.pos;
        h.goal += d.by * this.rate;
        if (d.phase != null) h.phase = d.phase;
        h.holding = true;
        return;
      }
      if (d.type === "cue") {
        h.pos = h.goal = d.to * this.rate;
        h.smooth = 0;
        h.holding = false;
      }
    };
  }
  process(inputs, outputs) {
    if (this.stopped) return false;
    const [l, r] = outputs[0];
    if (!l || !r) return true;
    const step = this.rate / sampleRate;
    const response = 48000 / sampleRate;
    const tape = this.tape;
    // Both positions and the two outputs live on this clock. Wall time,
    // animation stalls and the screen refresh rate have no part in a take.
    if (tape && tape.cursor == null) tape.cursor = Math.min(0, currentFrame - Math.round(tape.at * sampleRate));
    const head = tape ? tape.cursor : 0;
    const first = head < 0 ? Math.min(l.length, -head) : 0;
    if (tape && first) {
      // One bar at 120 BPM. The clicks never enter the take.
      for (let i = 0; i < first; i++) {
        const seconds = (head + i + 2 * sampleRate) / sampleRate;
        if (seconds < 0) continue;
        const tick = seconds % 0.5;
        l[i] = r[i] = 0.23 * Math.exp(-60 * tick) * Math.sin(2 * Math.PI * tick * (seconds < 0.5 ? 1250 : 890));
      }
    }
    for (let k = 0; k < 2; k++) {
      const h = this.h[k],
        len = h.length;
      const target = h.play ? h.pitch : 0;
      let n = tape ? tape.frame : 0;
      let next = tape ? Math.round((n * sampleRate) / tape.hz) - head : Infinity;
      for (let i = first; i < l.length; i++) {
        if (tape && i === next && head + i < tape.left.length) {
          const p = n * tape.stride;
          tape.motion[p + k] = h.pos / this.rate;
          tape.motion[p + 7 + k] = h.holding ? 1 : 0;
          tape.motion[p + 9 + k] = h.phase;
          if (k === 1) {
            for (let j = 0; j < 5; j++) tape.motion[p + 2 + j] = this.sliders[j];
            tape.frame = n + 1;
          }
          next = Math.round((++n * sampleRate) / tape.hz) - head;
        }
        // A critically damped follower tracks both forward and reverse motion
        // through the wrap point. Source position itself is never quantized.
        const v = h.holding ? Math.max(-4, Math.min(4, (h.goal - h.pos) / (this.rate * 0.022))) : target;
        h.velocity += (v - h.velocity) * (h.holding ? 0.0042 : 0.0055) * response;
        const volume = h.level * Math.min(1, Math.abs(h.velocity) * 12);
        h.smooth += (volume - h.smooth) * 0.005;
        const x = h.pos - len * Math.floor(h.pos / len),
          a = Math.floor(x),
          b = a === len - 1 ? 0 : a + 1,
          t = x - a;
        const g = h.smooth * Math.min(1, x / 64, (len - x) / 148);
        const vl = h.left[a] + (h.left[b] - h.left[a]) * t;
        const vr = h.right[a] + (h.right[b] - h.right[a]) * t;
        // Rapid changes of direction transpose a kick into a bass thump.
        // Band-limit the dragged disc, leaving the other channel on the beat.
        // Ease back to unfiltered audio on release.
        h.amount += ((h.holding ? 1 : 0) - h.amount) * 0.0032 * response;
        if (h.amount > 0.0001) {
          const cut = Math.min(0.26, 0.034 * response * Math.max(0.92, Math.abs(h.velocity)));
          h.loL += cut * (vl - h.loL);
          h.loR += cut * (vr - h.loR);
          h.subL += cut * (vl - h.loL - h.subL);
          h.subR += cut * (vr - h.loR - h.subR);
          const high = Math.min(0.92, 0.59 * response);
          h.toneL += high * (vl - h.loL - h.subL - h.toneL);
          h.toneR += high * (vr - h.loR - h.subR - h.toneR);
          l[i] += (vl + h.amount * (h.toneL * 1.83 - vl)) * g;
          r[i] += (vr + h.amount * (h.toneR * 1.83 - vr)) * g;
        } else {
          l[i] += vl * g;
          r[i] += vr * g;
        }
        h.pos += h.velocity * step;
      }
    }
    for (let i = first; i < l.length; i++) {
      l[i] = 0.88 * Math.tanh(l[i]);
      r[i] = 0.88 * Math.tanh(r[i]);
      this.peak = Math.max(this.peak, Math.abs(l[i]), Math.abs(r[i]));
      if (tape && head + i < tape.left.length) {
        tape.left[head + i] = l[i];
        tape.right[head + i] = r[i];
      }
      if (tape && tape.at != null) {
        const fade = Math.max(
          0,
          Math.min(1, (head + i) / (0.004 * sampleRate), (tape.left.length - head - i - 1) / (0.004 * sampleRate)),
        );
        l[i] *= fade;
        r[i] *= fade;
      }
    }
    if (tape) {
      tape.cursor += l.length;
      if (tape.cursor >= tape.left.length) {
        this.tape = null;
        this.port.postMessage(
          { type: "take", id: tape.id, rate: sampleRate, left: tape.left, right: tape.right, motion: tape.motion },
          [tape.left.buffer, tape.right.buffer, tape.motion.buffer],
        );
        for (const h of this.h) h.play = false;
      }
    }
    this.frame += l.length;
    if (this.frame >= sampleRate / 60) {
      this.frame %= sampleRate / 60;
      this.port.postMessage([
        this.h[0].pos / this.rate,
        this.h[1].pos / this.rate,
        this.peak,
        this.tape ? this.tape.cursor / sampleRate : null,
      ]);
      this.peak = 0;
    }
    return true;
  }
}
registerProcessor("bd-twin-transport", TwinTransport);
