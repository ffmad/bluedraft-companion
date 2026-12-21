// metres, seconds. Render the hand-held assembly in a moving frame. Released
// bodies stay in the studio frame, so neither a shake nor a return can drag them.
import { Box3, Matrix4, Quaternion, Vector3 as V } from "three";
const X = new V(1, 0, 0),
  Z = new V(0, 0, 1);
export class BagMotion {
  readonly pivot: V;
  private readonly half: V;
  readonly travel: V;
  readonly front: boolean;
  readonly orientation = new Quaternion();
  readonly gravity = new V(0, -9.81, 0);
  readonly matrix = new Matrix4();
  readonly previous = new Matrix4();
  readonly translation = new V();
  readonly acceleration = new V();
  private readonly inverse = new Quaternion();
  private readonly position = new V();
  private readonly speed = new V();
  private readonly measured = new V();
  private readonly external = new V();
  private readonly baseline = new V();
  private freshness = 0;
  private timer = 0;
  angle = 0;
  target = 0;
  private rate = 0;
  constructor(box: Box3, front = false) {
    this.pivot = box.getCenter(new V());
    const s = box.getSize(new V());
    this.half = s.clone().multiplyScalar(0.5);
    this.travel = new V(0, Math.max(0.16, s.y * 0.56), s.z * 0.71 + 0.09);
    this.front = front;
  }
  get turning() {
    return this.angle !== this.target;
  }
  get moving() {
    return (
      this.turning ||
      !!this.timer ||
      this.freshness > 0 ||
      this.position.lengthSq() > 1e-10 ||
      this.speed.lengthSq() > 1e-8
    );
  }
  tip(radians: number, instant = false) {
    if (!Number.isFinite(radians)) return;
    this.target = Math.max(-Math.PI, Math.min(Math.PI, radians));
    if (instant) {
      this.angle = this.target;
      this.rate = 0;
      this.transform();
      this.previous.copy(this.matrix);
    }
  }
  shake() {
    if (this.timer) return false;
    this.timer = 1;
    return true;
  }
  // Linear acceleration in the screen frame. Samples expire automatically.
  measure(sample: V) {
    if (!Number.isFinite(sample.lengthSq())) return;
    this.measured.copy(sample).clampLength(0, 30);
    this.freshness = 0.055;
  }
  clearInput() {
    this.freshness = 0;
    this.measured.setScalar(0);
  }
  private transform() {
    const t = Math.abs(this.angle) / Math.PI;
    // Tip the front of a slit pocket toward the ground as it turns over.
    const lift = Math.sin((t * Math.PI) / 2);
    this.orientation.setFromAxisAngle(Z, this.angle);
    if (this.front) this.orientation.multiply(new Quaternion().setFromAxisAngle(X, -0.64 * lift * lift));
    this.inverse.copy(this.orientation).invert();
    this.gravity.set(0, -9.81, 0).applyQuaternion(this.inverse);
    this.matrix.makeRotationFromQuaternion(this.orientation);
    this.baseline.copy(this.pivot).applyQuaternion(this.orientation).negate().add(this.pivot);
    // Keep even a wide, shallow bag clear of the ground at quarter turn.
    const e = this.matrix.elements,
      h = this.half;
    const raise = Math.abs(e[1]) * h.x + Math.abs(e[5]) * h.y + Math.abs(e[9]) * h.z - h.y;
    const offset = this.baseline.addScaledVector(this.travel, lift).add(this.translation);
    offset.y += Math.max(0, raise - this.travel.y * lift);
    this.matrix.setPosition(offset);
  }
  // Include intermediate poses when framing a flip. Leave every live state
  // (including the previous matrix used for release velocity) untouched.
  sweep(points: V[]) {
    const probe = new BagMotion(
      new Box3().setFromCenterAndSize(this.pivot, this.half.clone().multiplyScalar(2)),
      this.front,
    );
    const result: V[] = [];
    for (let i = 0; i <= 12; i++) {
      probe.tip(((this.target < 0 ? -1 : 1) * Math.PI * i) / 12, true);
      for (const p of points) result.push(p.clone().applyMatrix4(probe.matrix));
    }
    return result;
  }
  step(dt: number) {
    this.previous.copy(this.matrix);
    if (this.turning) {
      const gap = this.target - this.angle;
      this.rate += (gap * 84 - this.rate * 16) * dt;
      this.rate = Math.max(-4.65, Math.min(4.65, this.rate));
      if (
        (Math.abs(this.rate * dt) >= Math.abs(gap) && gap * this.rate >= 0) ||
        (Math.abs(gap) < 0.0008 && Math.abs(this.rate) < 0.015)
      ) {
        this.angle = this.target;
        this.rate = 0;
      } else this.angle = Math.max(-Math.PI, Math.min(Math.PI, this.angle + this.rate * dt));
    }
    this.acceleration.setScalar(0);
    if (this.timer) {
      const t = (this.timer - 1) * dt,
        phase = t * 2 * Math.PI,
        strength = Math.sin(Math.PI * Math.min(1, t / 1.15)) ** 2;
      this.external
        .set(0.032 * Math.sin(phase * 4), 0.014 * Math.sin(phase * 5), 0.016 * Math.sin(phase * 3))
        .multiplyScalar(strength);
      this.acceleration
        .copy(this.external)
        .sub(this.translation)
        .add(this.position)
        .multiplyScalar(1 / dt);
      this.baseline.copy(this.acceleration);
      this.acceleration.sub(this.syntheticSpeed).multiplyScalar(1 / dt);
      this.syntheticSpeed.copy(this.baseline);
      if (t > 1.18) {
        this.timer = 0;
        this.external.setScalar(0);
        this.syntheticSpeed.setScalar(0);
      } else this.timer++;
    }
    // A damped hand filters sensor noise and returns to neutral without drift.
    if (this.freshness > 0) this.freshness = Math.max(0, this.freshness - dt);
    else this.measured.setScalar(0);
    this.baseline.copy(this.measured).addScaledVector(this.position, -180).addScaledVector(this.speed, -16);
    this.speed.addScaledVector(this.baseline, dt);
    this.position.addScaledVector(this.speed, dt).clampLength(0, 0.055);
    if (!this.freshness && this.position.lengthSq() < 1e-10 && this.speed.lengthSq() < 1e-8) {
      this.position.setScalar(0);
      this.speed.setScalar(0);
    }
    this.translation.copy(this.external).add(this.position);
    this.transform();
    this.acceleration
      .add(this.baseline.copy(this.measured).addScaledVector(this.position, -180).addScaledVector(this.speed, -16))
      .applyQuaternion(this.inverse);
  }
  private readonly syntheticSpeed = new V();
}
