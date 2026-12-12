export type JointKind =
  | "hinge"
  | "slide"
  | "pop_pivot"
  | "spin"
  | "screw"
  | "oscillate"
  | "bayonet"
  | string;

export type MotionProfile =
  | "ping_pong"
  | "momentary"
  | "continuous"
  | "ratchet_step"
  | "flyback";

export interface JointDrivenLink {
  driver: string;
  ratio: number;
  mode?: "gear" | "trigger_start" | "trigger_reset" | "step";
  gate_joint?: string | null;
  gate_min?: number | null;
}

export interface BlueprintJoint {
  id: string;
  kind: JointKind;
  part_ids: string[];
  pivot: [number, number, number];
  axis: [number, number, number];
  range: [number, number];
  initial?: number | null;
  lift?: number;
  pitch_per_rev?: number | null;
  freq_hz?: number | null;
  step_deg?: number | null;
  motion_profile?: MotionProfile | null;
  parent_joint?: string | null;
  driven_by?: JointDrivenLink | null;
  obstacles?: string[];
  min_clearance?: number;
  animation_clip?: string;
  duration_s?: number;
}

export type SimValue = boolean | number | string;

export interface SimVarSpec {
  id: string;
  kind?: "number" | "enum" | "bool" | "timer";
  initial: SimValue;
  min?: number;
  max?: number;
  wrap?: boolean;
  values?: string[];
  unit?: string;
}

export interface SimRuleSpec {
  trigger:
    | "joint_press"
    | "joint_release"
    | "joint_hold"
    | "joint_value"
    | "joint_delta"
    | "state_change"
    | "tick";
  source?: string;
  condition?: string;
  target_var?: string;
  op?:
    | "set"
    | "add"
    | "toggle"
    | "cycle"
    | "map_table"
    | "map_linear"
    | "integrate"
    | "approach"
    | "countdown"
    | "eval_expr"
    | "drive_joint";
  value?: SimValue;
  expr?: string;
  scale?: number;
  rate_up?: number;
  rate_down?: number;
  table?: SimValue[];
  out_min?: number;
  out_max?: number;
  drive_joint?: string;
  drive_rate?: number;
  threshold?: number;
}

export interface SimTouchAction {
  action: "set_var" | "toggle_var" | "step_var" | "cycle_page" | "touch_focus" | "capture_photo" | "gallery_prev" | "gallery_next";
  target?: string;
  value?: SimValue;
  step?: number;
  min?: number;
  max?: number;
}

export interface SimWidgetSpec {
  kind: string;
  rect: [number, number, number, number];
  bind?: string;
  label?: string;
  format?: string;
  min?: number;
  max?: number;
  color?: string;
  bg_color?: string;
  align?: "left" | "center" | "right" | string;
  font_scale?: number;
  visible_if?: string;
  blink_if?: string;
  active_if?: string;
  page?: string;
  on_tap?: SimTouchAction;
  extra?: Record<string, SimValue>;
}

export interface SimDisplaySpec {
  id: string;
  target_part: string;
  size_mm: [number, number];
  resolution?: [number, number];
  shape?: "rect" | "circle" | string;
  pos?: [number, number, number] | null;
  normal?: [number, number, number];
  up?: [number, number, number];
  offset_mm?: number;
  corner_radius_px?: number;
  theme?: string;
  power_var?: string;
  emissive_intensity?: number;
  bg_color?: string;
  fg_color?: string;
  accent_color?: string;
  pixelated?: boolean;
  glass_finish?: "gloss" | "matte" | "eink" | "crt" | string;
  touch_enabled?: boolean;
  boot_logo?: string;
  page_var?: string;
  pages?: string[];
  firmware?: string;
  audio_gain_var?: string;
  widgets: SimWidgetSpec[];
}

export interface SimIndicatorSpec {
  id: string;
  target_part: string;
  color: string;
  color_expr?: string;
  off_color?: string;
  intensity?: number;
  behavior?: "solid" | "blink" | "pulse" | "level" | string;
  hz?: number;
  active_if: string;
  power_var?: string;
}

export interface SimAudioSpec {
  trigger:
    | "joint_press"
    | "joint_release"
    | "joint_hold"
    | "joint_value"
    | "joint_delta"
    | "state_change"
    | "tick";
  source?: string;
  condition?: string;
  kind: string;
  gain?: number;
  level_expr?: string;
}

export interface SimInputSpec {
  id: string;
  joint: string;
  keys?: string[];
  target_value?: number;
  rest_value?: number;
  mode?: "hold" | "toggle" | "step" | string;
  step?: number;
  gamepad_button?: number;
  gamepad_axis?: number;
  axis_dir?: number;
  label?: string;
}

export interface SimVariantSpec {
  id: string;
  target_part: string;
  when: string;
  color?: string;
  emissive?: string;
  emissive_intensity?: number;
  opacity?: number;
}

export interface SimSpec {
  vars?: SimVarSpec[];
  rules?: SimRuleSpec[];
  displays?: SimDisplaySpec[];
  indicators?: SimIndicatorSpec[];
  audio?: SimAudioSpec[];
  inputs?: SimInputSpec[];
  variants?: SimVariantSpec[];
}
