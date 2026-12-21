/**
 * Domain-agnostic declarative mechatronics simulation engine for BlueDraft v0.5 `[sim]`.
 * Evaluates typed state variables, joint/tick rules, reactive LED indicators, and audio cues
 * with zero eval() and zero product-specific hardcoding.
 */
import type {
  BlueprintJoint,
  SimAudioSpec,
  SimIndicatorSpec,
  SimRuleSpec,
  SimSpec,
  SimValue,
  SimVarSpec,
} from "./types";

export interface IndicatorEvalState {
  id: string;
  targetPart: string;
  active: boolean;
  color: string;
  offColor?: string;
  intensity: number;
}

export interface SimStepResult {
  dirty: boolean;
  needsContinuousTick: boolean;
  drivenJointDeltas: Array<{ jointId: string; delta: number }>;
  audioEvents: Array<{ kind: string; gain: number; speedRatio?: number; closing?: boolean }>;
  continuousAudio: Record<string, number>;
  indicators: IndicatorEvalState[];
}

// ---------- Safe Recursive-Descent Expression Evaluator ----------
type TokKind = "num" | "str" | "ident" | "op" | "lparen" | "rparen" | "comma" | "eof";
interface Tok {
  k: TokKind;
  v: string;
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      let s = "";
      while (i < n && src[i] !== q) {
        if (src[i] === "\\" && i + 1 < n) {
          i++;
          s += src[i++];
        } else {
          s += src[i++];
        }
      }
      if (i < n) i++;
      out.push({ k: "str", v: s });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && i + 1 < n && /[0-9]/.test(src[i + 1]))) {
      let s = "";
      while (i < n && /[0-9.]/.test(src[i])) s += src[i++];
      out.push({ k: "num", v: s });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let s = "";
      while (i < n && /[A-Za-z0-9_.]/.test(src[i])) s += src[i++];
      out.push({ k: "ident", v: s });
      continue;
    }
    if (ch === "(") {
      out.push({ k: "lparen", v: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      out.push({ k: "rparen", v: ")" });
      i++;
      continue;
    }
    if (ch === ",") {
      out.push({ k: "comma", v: "," });
      i++;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["&&", "||", "==", "!=", "<=", ">="].includes(two)) {
      out.push({ k: "op", v: two });
      i += 2;
      continue;
    }
    if (["+", "-", "*", "/", "%", "<", ">", "!"].includes(ch)) {
      out.push({ k: "op", v: ch });
      i++;
      continue;
    }
    i++;
  }
  out.push({ k: "eof", v: "" });
  return out;
}

export function evalSimExpr(expr: string | undefined, env: Record<string, SimValue>): SimValue {
  if (!expr || !expr.trim()) return true;
  const toks = tokenize(expr);
  let pos = 0;
  const peek = () => toks[pos] || { k: "eof", v: "" };
  const next = () => toks[pos++] || { k: "eof", v: "" };

  const toBool = (v: SimValue): boolean => {
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return Math.abs(v) > 1e-9;
    return v.length > 0 && v !== "false" && v !== "0";
  };
  const toNum = (v: SimValue): number => {
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    if (typeof v === "boolean") return v ? 1 : 0;
    const p = Number(v);
    return Number.isFinite(p) ? p : 0;
  };

  function parseOr(): SimValue {
    let left = parseAnd();
    while (peek().k === "op" && peek().v === "||") {
      next();
      const right = parseAnd();
      left = toBool(left) || toBool(right);
    }
    return left;
  }

  function parseAnd(): SimValue {
    let left = parseEq();
    while (peek().k === "op" && peek().v === "&&") {
      next();
      const right = parseEq();
      left = toBool(left) && toBool(right);
    }
    return left;
  }

  function parseEq(): SimValue {
    let left = parseRel();
    while (peek().k === "op" && (peek().v === "==" || peek().v === "!=")) {
      const op = next().v;
      const right = parseRel();
      const eq =
        typeof left === "string" || typeof right === "string"
          ? String(left) === String(right)
          : Math.abs(toNum(left) - toNum(right)) < 1e-6;
      left = op === "==" ? eq : !eq;
    }
    return left;
  }

  function parseRel(): SimValue {
    let left = parseAdd();
    while (peek().k === "op" && ["<", "<=", ">", ">="].includes(peek().v)) {
      const op = next().v;
      const right = parseAdd();
      const a = toNum(left);
      const b = toNum(right);
      if (op === "<") left = a < b;
      else if (op === "<=") left = a <= b;
      else if (op === ">") left = a > b;
      else left = a >= b;
    }
    return left;
  }

  function parseAdd(): SimValue {
    let left = parseMul();
    while (peek().k === "op" && (peek().v === "+" || peek().v === "-")) {
      const op = next().v;
      const right = parseMul();
      left = op === "+" ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
    }
    return left;
  }

  function parseMul(): SimValue {
    let left = parseUnary();
    while (peek().k === "op" && (peek().v === "*" || peek().v === "/" || peek().v === "%")) {
      const op = next().v;
      const right = parseUnary();
      const a = toNum(left);
      const b = toNum(right);
      if (op === "*") left = a * b;
      else if (op === "/") left = Math.abs(b) > 1e-12 ? a / b : 0;
      else left = Math.abs(b) > 1e-12 ? a % b : 0;
    }
    return left;
  }

  function parseUnary(): SimValue {
    if (peek().k === "op" && peek().v === "!") {
      next();
      return !toBool(parseUnary());
    }
    if (peek().k === "op" && peek().v === "-") {
      next();
      return -toNum(parseUnary());
    }
    if (peek().k === "op" && peek().v === "+") {
      next();
      return toNum(parseUnary());
    }
    return parsePrimary();
  }

  function parsePrimary(): SimValue {
    const t = peek();
    if (t.k === "num") {
      next();
      return parseFloat(t.v);
    }
    if (t.k === "str") {
      next();
      return t.v;
    }
    if (t.k === "lparen") {
      next();
      const v = parseOr();
      if (peek().k === "rparen") next();
      return v;
    }
    if (t.k === "ident") {
      next();
      if (t.v === "true") return true;
      if (t.v === "false") return false;
      if (peek().k === "lparen") {
        next();
        const rawArgs: SimValue[] = [];
        while (peek().k !== "rparen" && peek().k !== "eof") {
          rawArgs.push(parseOr());
          if (peek().k === "comma") next();
        }
        if (peek().k === "rparen") next();
        if (t.v === "if") {
          return toBool(rawArgs[0] ?? false) ? (rawArgs[1] ?? 0) : (rawArgs[2] ?? 0);
        }
        const a = toNum(rawArgs[0] ?? 0);
        const b = toNum(rawArgs[1] ?? 0);
        const c = toNum(rawArgs[2] ?? 0);
        switch (t.v) {
          case "abs":
            return Math.abs(a);
          case "log2":
            return Math.log2(Math.max(a, 1e-9));
          case "sqrt":
            return Math.sqrt(Math.max(a, 0));
          case "min":
            return Math.min(a, b);
          case "max":
            return Math.max(a, b);
          case "clamp":
            return Math.max(b, Math.min(c, a));
          case "round":
            return Math.round(a);
          case "floor":
            return Math.floor(a);
          case "sin":
            return Math.sin(a);
          case "cos":
            return Math.cos(a);
          case "pow":
            return Math.pow(a, b);
          default:
            return 0;
        }
      }
      if (t.v in env) return env[t.v];
      return 0;
    }
    return 0;
  }

  return parseOr();
}

export function evalSimBool(expr: string | undefined, env: Record<string, SimValue>): boolean {
  if (!expr || !expr.trim()) return true;
  const v = evalSimExpr(expr, env);
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Math.abs(v) > 1e-9;
  return v.length > 0 && v !== "false" && v !== "0";
}

// ---------- Declarative Mechatronics Simulation Engine ----------
export class MechatronicsSim {
  readonly spec: SimSpec;
  private varDefs = new Map<string, SimVarSpec>();
  public vars: Record<string, SimValue> = {};
  private prevJointVal = new Map<string, number>();
  private prevPressed = new Map<string, boolean>();
  private prevRuleCond = new Map<number, boolean>();
  private prevAudioCond = new Map<number, boolean>();
  public clockSec = 0;
  private initialized = false;

  private readonly wallTime?: (elapsed: number) => Date;
  constructor(spec: SimSpec, wallTime?: (elapsed: number) => Date) {
    this.wallTime = wallTime;
    this.spec = spec;
    for (const v of spec.vars || []) {
      this.varDefs.set(v.id, v);
    }
    this.reset();
  }

  reset() {
    this.vars = {};
    for (const v of this.spec.vars || []) {
      this.vars[v.id] = v.initial;
    }
    this.prevJointVal.clear();
    this.prevPressed.clear();
    this.prevRuleCond.clear();
    this.prevAudioCond.clear();
    this.clockSec = 0;
    this.initialized = false;
  }

  getSpec(): SimSpec {
    return this.spec;
  }

  /** Build combined evaluation scope of state vars + current joint values + clock + wall time. */
  buildEnv(jointValues: Record<string, number>, jointVels?: Record<string, number>): Record<string, SimValue> {
    const now = this.wallTime?.(this.clockSec) ?? new Date();
    const wallS = now.getSeconds() + now.getMilliseconds() / 1000;
    const wallM = now.getMinutes() + wallS / 60;
    const wallH = (now.getHours() % 12) + wallM / 60;
    const env: Record<string, SimValue> = {
      ...this.vars,
      clock: this.clockSec,
      wall_h: wallH,
      wall_m: wallM,
      wall_s: wallS,
    };
    for (const [k, v] of Object.entries(jointValues)) {
      env[k] = v;
    }
    if (jointVels) {
      for (const [k, v] of Object.entries(jointVels)) {
        env[`vel_${k}`] = v;
      }
    }
    return env;
  }

  private clampVar(id: string, val: SimValue): SimValue {
    const def = this.varDefs.get(id);
    if (!def || typeof val !== "number") return val;
    let x = val;
    if (def.wrap && def.min != null && def.max != null && def.max > def.min) {
      const span = def.max - def.min;
      x = def.min + ((((x - def.min) % span) + span) % span);
    } else {
      if (def.min != null) x = Math.max(def.min, x);
      if (def.max != null) x = Math.min(def.max, x);
    }
    return x;
  }

  private setVar(id: string, val: SimValue): boolean {
    const nextVal = this.clampVar(id, val);
    const prev = this.vars[id];
    const changed =
      typeof nextVal === "number" && typeof prev === "number"
        ? Math.abs(nextVal - prev) > 1e-6
        : nextVal !== prev;
    this.vars[id] = nextVal;
    return changed;
  }

  /**
   * Step simulation by `dt` seconds against current live joint values.
   * Safe to call on every render frame or immediately after a user tap/drag.
   */
  step(
    dt: number,
    joints: BlueprintJoint[],
    jointValues: Record<string, number>,
    userDraggingJointId: string | null = null
  ): SimStepResult {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    this.clockSec += safeDt;

    const jointById = new Map<string, BlueprintJoint>();
    for (const j of joints) jointById.set(j.id, j);

    const deltas: Record<string, number> = {};
    const vels: Record<string, number> = {};
    const pressedNow = new Map<string, boolean>();
    const rising = new Set<string>();
    const falling = new Set<string>();

    for (const j of joints) {
      const lo = j.range[0] ?? 0;
      const hi = j.range[1] ?? 1;
      const val = jointValues[j.id] ?? (lo < 0 && hi > 0 ? 0 : lo);
      const prev = this.prevJointVal.get(j.id);
      let d = prev !== undefined ? val - prev : 0;
      // Handle continuous 0..360 wraparound cleanly
      if (j.motion_profile === "continuous" && Math.abs(hi - lo) >= 350) {
        const span = hi - lo;
        if (d > span * 0.5) d -= span;
        else if (d < -span * 0.5) d += span;
      }
      deltas[j.id] = d;
      vels[j.id] = safeDt > 1e-5 ? d / safeDt : 0;
      this.prevJointVal.set(j.id, val);

      const isBipolar = lo < 0 && hi > 0;
      const norm = isBipolar
        ? Math.abs(val) / Math.max(Math.abs(lo), Math.abs(hi), 1e-6)
        : (val - lo) / Math.max(hi - lo, 1e-6);
      const isP = norm >= 0.45;
      pressedNow.set(j.id, isP);
      const wasP = this.prevPressed.get(j.id) ?? false;
      if (this.initialized) {
        if (isP && !wasP) rising.add(j.id);
        if (!isP && wasP) falling.add(j.id);
      }
      this.prevPressed.set(j.id, isP);
    }

    let dirty = !this.initialized;
    const drivenJointDeltas: Array<{ jointId: string; delta: number }> = [];
    const audioEvents: Array<{ kind: string; gain: number; speedRatio?: number; closing?: boolean }> = [];
    const continuousAudio: Record<string, number> = {};

    const rules = this.spec.rules || [];
    for (let ri = 0; ri < rules.length; ri++) {
      const r = rules[ri];
      const env = this.buildEnv(jointValues, vels);
      const condNow = r.condition ? evalSimBool(r.condition, env) : true;
      const condPrev = this.prevRuleCond.get(ri) ?? false;
      this.prevRuleCond.set(ri, condNow);

      if (r.trigger === "state_change") {
        if (!this.initialized || !(condNow && !condPrev)) continue;
      } else if (!condNow) {
        continue;
      }

      const src = r.source || "";
      const srcJoint = src ? jointById.get(src) : undefined;
      const srcVal = src ? jointValues[src] ?? 0 : 0;
      const srcDelta = src ? deltas[src] ?? 0 : 0;
      let fired = false;

      if (r.trigger === "joint_press") {
        if (src && rising.has(src)) fired = true;
      } else if (r.trigger === "joint_release") {
        if (src && falling.has(src)) fired = true;
      } else if (r.trigger === "joint_hold") {
        if (src && pressedNow.get(src)) fired = true;
      } else if (r.trigger === "joint_value") {
        // Run on initial frame + whenever joint changes or condition applies
        if (!this.initialized || Math.abs(srcDelta) > 1e-6 || !src) fired = true;
      } else if (r.trigger === "joint_delta") {
        // Only apply joint_delta when user actively drags/spins or when not driven by same tick
        if (src && Math.abs(srcDelta) > 1e-5) fired = true;
      } else if (r.trigger === "state_change") {
        fired = true;
      } else if (r.trigger === "tick") {
        fired = true;
      }

      if (!fired) continue;

      if (this.applyRule(r, safeDt, srcJoint, srcVal, srcDelta, env, userDraggingJointId, drivenJointDeltas)) {
        dirty = true;
      }
    }

    // Evaluate declarative audio cues (one-shot + continuous loops)
    const audioSpecs = this.spec.audio || [];
    for (let ai = 0; ai < audioSpecs.length; ai++) {
      const a = audioSpecs[ai];
      const env = this.buildEnv(jointValues, vels);
      const condNow = a.condition ? evalSimBool(a.condition, env) : true;
      const condPrev = this.prevAudioCond.get(ai) ?? false;
      this.prevAudioCond.set(ai, condNow);

      if (a.trigger === "tick") {
        let lvl = 0;
        if (condNow) {
          if (a.level_expr) {
            const raw = evalSimExpr(a.level_expr, env);
            lvl = typeof raw === "number" ? raw : raw ? 1 : 0;
          } else {
            lvl = a.gain ?? 0.6;
          }
        }
        lvl = Math.max(0, Math.min(1, lvl * (a.level_expr ? a.gain ?? 1.0 : 1.0)));
        continuousAudio[a.kind] = Math.max(continuousAudio[a.kind] ?? 0, lvl);
        continue;
      }

      if (a.trigger === "state_change") {
        if (this.initialized && condNow && !condPrev) {
          audioEvents.push({ kind: a.kind, gain: a.gain ?? 0.65 });
        }
        continue;
      }

      if (!condNow) continue;
      const src = a.source || "";
      if (a.trigger === "joint_press" && src && rising.has(src)) {
        audioEvents.push({ kind: a.kind, gain: a.gain ?? 0.7, closing: false });
      } else if (a.trigger === "joint_release" && src && falling.has(src)) {
        audioEvents.push({ kind: a.kind, gain: a.gain ?? 0.7, closing: true });
      } else if (a.trigger === "joint_delta" && src && Math.abs(deltas[src] ?? 0) > 1.8) {
        audioEvents.push({
          kind: a.kind,
          gain: a.gain ?? 0.6,
          speedRatio: (vels[src] ?? 0) / 140,
        });
      }
    }

    // Evaluate reactive indicators
    const indicators: IndicatorEvalState[] = [];
    let anyAnimatedIndicator = false;
    const finalEnv = this.buildEnv(jointValues, vels);
    for (const ind of this.spec.indicators || []) {
      const powered = ind.power_var ? evalSimBool(ind.power_var, finalEnv) : true;
      const active = powered && evalSimBool(ind.active_if, finalEnv);
      const resolvedColor = ind.color_expr
        ? String(evalSimExpr(ind.color_expr, finalEnv) || ind.color)
        : ind.color;
      const baseInt = ind.intensity ?? 2.4;
      let effInt = 0;
      if (active) {
        const hz = ind.hz ?? 1.5;
        if (ind.behavior === "blink") {
          effInt = Math.sin(this.clockSec * Math.PI * 2 * hz) >= 0 ? baseInt : baseInt * 0.12;
          anyAnimatedIndicator = true;
        } else if (ind.behavior === "pulse") {
          const p = 0.5 + 0.5 * Math.sin(this.clockSec * Math.PI * 2 * hz);
          effInt = baseInt * (0.28 + 0.72 * p);
          anyAnimatedIndicator = true;
        } else {
          effInt = baseInt;
        }
      }
      indicators.push({
        id: ind.id,
        targetPart: ind.target_part,
        active,
        color: resolvedColor,
        offColor: ind.off_color,
        intensity: effInt,
      });
    }

    // Determine whether continuous rAF ticking is needed (idle = 0% GPU!)
    let needsContinuousTick = anyAnimatedIndicator || drivenJointDeltas.length > 0;
    for (const v of this.spec.vars || []) {
      if (v.kind === "timer" && typeof this.vars[v.id] === "number" && (this.vars[v.id] as number) > 1e-4) {
        needsContinuousTick = true;
      }
    }
    for (const r of rules) {
      if (r.trigger === "tick" && (r.op === "integrate" || r.op === "drive_joint")) {
        if (!r.condition || evalSimBool(r.condition, finalEnv)) {
          needsContinuousTick = true;
        }
      } else if (r.trigger === "tick" && r.op === "countdown" && r.target_var) {
        if (!r.condition || evalSimBool(r.condition, finalEnv)) {
          const cur = typeof this.vars[r.target_var] === "number" ? (this.vars[r.target_var] as number) : 0;
          if (cur > 1e-4) {
            needsContinuousTick = true;
          }
        }
      } else if (r.trigger === "tick" && r.op === "approach" && r.target_var) {
        if (!r.condition || evalSimBool(r.condition, finalEnv)) {
          const cur = typeof this.vars[r.target_var] === "number" ? (this.vars[r.target_var] as number) : 0;
          const rawTarget = r.expr ? evalSimExpr(r.expr, finalEnv) : r.value ?? cur;
          const target = typeof rawTarget === "number" ? rawTarget : Number(rawTarget) || 0;
          if (Math.abs(target - cur) > 1e-3) {
            needsContinuousTick = true;
          }
        }
      }
    }

    this.initialized = true;
    return {
      dirty: dirty || anyAnimatedIndicator,
      needsContinuousTick,
      drivenJointDeltas,
      audioEvents,
      continuousAudio,
      indicators,
    };
  }

  private applyRule(
    r: SimRuleSpec,
    dt: number,
    srcJoint: BlueprintJoint | undefined,
    srcVal: number,
    srcDelta: number,
    env: Record<string, SimValue>,
    userDraggingJointId: string | null,
    drivenJointDeltas: Array<{ jointId: string; delta: number }>
  ): boolean {
    const op = r.op || "set";
    if (op === "drive_joint" && r.drive_joint && r.drive_rate) {
      // Never fight the user if they are actively dragging this joint
      if (userDraggingJointId === r.drive_joint) return false;
      const d = r.drive_rate * dt;
      if (Math.abs(d) > 1e-6) {
        drivenJointDeltas.push({ jointId: r.drive_joint, delta: d });
        return true;
      }
      return false;
    }

    const tid = r.target_var;
    if (!tid) return false;

    if (op === "set" && r.value !== undefined) {
      return this.setVar(tid, r.value);
    }
    if (op === "add") {
      const cur = typeof this.vars[tid] === "number" ? (this.vars[tid] as number) : 0;
      const inc =
        r.trigger === "joint_delta"
          ? srcDelta * (r.scale ?? 1.0)
          : typeof r.value === "number"
            ? r.value
            : 1;
      return this.setVar(tid, cur + inc);
    }
    if (op === "toggle") {
      const cur = Boolean(this.vars[tid]);
      return this.setVar(tid, !cur);
    }
    if (op === "cycle") {
      const def = this.varDefs.get(tid);
      const vals = r.table && r.table.length > 0 ? r.table : def?.values || [];
      if (vals.length === 0) return false;
      const cur = String(this.vars[tid] ?? "");
      const idx = vals.findIndex((x) => String(x) === cur);
      const nextVal = vals[(idx + 1) % vals.length];
      return this.setVar(tid, nextVal);
    }
    if (op === "map_table" && srcJoint && r.table && r.table.length > 0) {
      const [lo, hi] = srcJoint.range;
      const span = hi - lo || 1;
      const u = Math.max(0, Math.min(1, (srcVal - lo) / span));
      const idx = Math.min(r.table.length - 1, Math.round(u * (r.table.length - 1)));
      return this.setVar(tid, r.table[idx]);
    }
    if (op === "map_linear" && srcJoint) {
      const [lo, hi] = srcJoint.range;
      const span = hi - lo || 1;
      const u = Math.max(0, Math.min(1, (srcVal - lo) / span));
      const o0 = r.out_min ?? 0;
      const o1 = r.out_max ?? 1;
      return this.setVar(tid, o0 + (o1 - o0) * u);
    }
    if (op === "integrate") {
      const cur = typeof this.vars[tid] === "number" ? (this.vars[tid] as number) : 0;
      const rate = r.scale ?? (typeof r.value === "number" ? r.value : 1.0);
      if (dt <= 0) return false;
      return this.setVar(tid, cur + rate * dt);
    }
    if (op === "approach") {
      const cur = typeof this.vars[tid] === "number" ? (this.vars[tid] as number) : 0;
      const rawTarget = r.expr ? evalSimExpr(r.expr, env) : r.value ?? cur;
      const target = typeof rawTarget === "number" ? rawTarget : Number(rawTarget) || 0;
      if (dt <= 0) return false;
      const diff = target - cur;
      if (Math.abs(diff) <= 1e-5) return false;
      const rate = diff > 0 ? r.rate_up ?? r.scale ?? 1.0 : r.rate_down ?? r.scale ?? 1.0;
      const step = Math.sign(diff) * Math.min(Math.abs(diff), Math.max(0, rate) * dt);
      return this.setVar(tid, cur + step);
    }
    if (op === "countdown") {
      if (r.trigger !== "tick" && typeof r.value === "number") {
        return this.setVar(tid, r.value);
      }
      const cur = typeof this.vars[tid] === "number" ? (this.vars[tid] as number) : 0;
      if (cur <= 0 || dt <= 0) return false;
      return this.setVar(tid, Math.max(0, cur - dt));
    }
    if (op === "eval_expr" && r.expr) {
      const val = evalSimExpr(r.expr, env);
      return this.setVar(tid, val);
    }
    return false;
  }
}
