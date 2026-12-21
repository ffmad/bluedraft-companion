// Pure, per-view filter. No sensors are opened until the user chooses Phone motion.
import { Vector3 as V } from "three";
type Axis = { x: number | null; y: number | null; z: number | null };
type Reading = { acceleration?: Axis | null; accelerationIncludingGravity?: Axis | null };
function valid(a: Axis | null | undefined) {
  if (!a || ![a.x, a.y, a.z].every(Number.isFinite)) return;
  const v = new V(a.x!, a.y!, a.z!);
  if (v.length() <= 120) return v;
}
export class PhoneGrip {
  private gravity = new V();
  private first = true;
  private reference = 0;
  private polarity = 1;
  private last = 0;
  private orientation = false;
  private candidateSince = -1;
  private previousDirection = 1;
  private axis = 0;
  private stable = 0;
  sample(event: Reading, now: number, screenAngle = 0) {
    const total = valid(event.accelerationIncludingGravity),
      linear = valid(event.acceleration);
    if (!total && !linear) return;
    const dt = Math.min(100, Math.max(1, now - this.last));
    this.last = now;
    if (this.first) {
      this.axis = (screenAngle * Math.PI) / 180;
      this.first = false;
    }
    const rotate = (p: V) => p.applyAxisAngle(new V(0, 0, 1), this.axis);
    if (total) rotate(total);
    if (linear) rotate(linear);
    let turn: number | undefined;
    if (total) {
      const g = linear ? total.clone().sub(linear) : total.clone();
      const length = g.length();
      if (length >= 6.4 && length <= 13.4) {
        const alpha = this.gravity.lengthSq() ? 1 - Math.exp(-dt / 140) : 1;
        this.gravity.lerp(g, alpha);
        if (!this.reference && Math.abs(this.gravity.y) > 5.6 && (!linear || linear.length() < 2)) {
          // Gravity signs differ between browser implementations. Capture the
          // upright sign once. Keep the initial screen axes through an auto-rotate.
          this.stable += dt;
          if (this.stable >= 120) {
            this.polarity = this.gravity.y < 0 ? -1 : 1;
            this.reference = this.polarity;
          }
        } else if (!this.reference) this.stable = 0;
        const vertical = this.gravity.y * this.reference;
        if (this.reference && (!linear || linear.length() < 3.8)) {
          const side = this.gravity.x * this.reference;
          if (Math.abs(side) > 3 && !this.orientation) this.previousDirection = side > 0 ? 1 : -1;
          const changed = this.orientation ? vertical > 5.7 : vertical < -5.7;
          if (changed) {
            if (this.candidateSince < 0) this.candidateSince = now;
            if (now - this.candidateSince > 185) {
              this.orientation = !this.orientation;
              turn = this.orientation ? this.previousDirection * Math.PI : 0;
              this.candidateSince = -1;
            }
          } else this.candidateSince = -1;
        } else this.candidateSince = -1;
      } else this.candidateSince = -1;
    }
    // Some phones expose only accelerationIncludingGravity. Subtract the
    // slow orientation estimate to avoid treating a stationary tilt as a shake.
    const a = linear ?? total!.sub(this.gravity);
    const strength = a.length();
    if (!linear && !this.gravity.lengthSq()) a.setScalar(0);
    else if (strength < 1.25) a.setScalar(0);
    else a.multiplyScalar((this.polarity * (strength - 1.25)) / strength).clampLength(0, 30);
    return { force: a, turn, canTip: !!this.reference };
  }
}

export type MotionState = "off" | "request" | "listening" | "ready" | "shakeOnly" | "denied" | "unavailable" | "silent";
type PermissionAPI = { requestPermission?: () => Promise<string> };
export type SensorHost = {
  isSecureContext: boolean;
  DeviceMotionEvent?: PermissionAPI;
  addEventListener: (key: "devicemotion", fn: (e: DeviceMotionEvent) => void) => void;
  removeEventListener: (key: "devicemotion", fn: (e: DeviceMotionEvent) => void) => void;
  screen?: { orientation?: { angle?: number } };
  orientation?: number;
};
// Request in the click stack. An AbortSignal also covers a permission sheet
// that closes after the viewer was dismissed. No polling or background data.
export async function listenForMotion(
  host: SensorHost,
  signal: AbortSignal,
  status: (s: MotionState) => void,
  consume: (a: V, turn?: number) => void,
  timeout = 4000,
) {
  const api = host.DeviceMotionEvent;
  if (signal.aborted) return;
  if (!host.isSecureContext || !api) {
    status("unavailable");
    return;
  }
  status("request");
  try {
    if (typeof api.requestPermission === "function" && (await api.requestPermission()) !== "granted") {
      if (!signal.aborted) status("denied");
      return;
    }
  } catch {
    if (!signal.aborted) status("denied");
    return;
  }
  if (signal.aborted) return;
  const filter = new PhoneGrip();
  let timer: ReturnType<typeof setTimeout>,
    last = 0,
    stopped = false,
    state: MotionState = "listening";
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    host.removeEventListener("devicemotion", event);
    signal.removeEventListener("abort", stop);
  }
  function check() {
    if (stopped) return;
    const remaining = last + timeout - performance.now();
    if (remaining > 1) {
      timer = setTimeout(check, remaining);
      return;
    }
    stop();
    status("silent");
  }
  function event(e: DeviceMotionEvent) {
    if (stopped) return;
    const time = performance.now();
    const result = filter.sample(e, time, host.screen?.orientation?.angle ?? host.orientation ?? 0);
    if (!result) return;
    last = time;
    const next = result.canTip ? "ready" : "shakeOnly";
    if (next !== state) status((state = next));
    if (result.force.lengthSq() || result.turn !== undefined) consume(result.force, result.turn);
  }
  signal.addEventListener("abort", stop, { once: true });
  last = performance.now();
  timer = setTimeout(check, timeout);
  status("listening");
  host.addEventListener("devicemotion", event);
}
