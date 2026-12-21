import { type Environment, type View, type V3, clamp, rad } from "./document.ts";
// Companion + glTF are Y-up and look north towards -Z. Jolteon uses Z-up.
export const zUp = ([x, y, z]: V3): V3 => [x, -z, y];
const xyz = (v: V3) =>
  "(" +
  zUp(v)
    .map((n) => String(+n.toFixed(5)))
    .join(",") +
  ")";
export function lightId(slot: number) {
  if (!Number.isSafeInteger(slot) || slot < 1) throw Error("Invalid light slot");
  return "practical_" + slot;
}

export function actorCheck(view: View) {
  // Only fixed names and the saved camera are used. No recipe text or paths.
  return [
    JSON.stringify({ cmd: "load", model: "actors.glb" }),
    JSON.stringify({
      cmd: "render",
      out: "actors-preview.png",
      mask_out: "actors-jolteon.png",
      size: [1920, 1080],
      env: "studio_soft",
      engine: "fast",
      transparent: true,
      ssilvb: false,
      fov: view.fov,
      eye: zUp(view.eye),
      target: zUp(view.target),
    }),
    "",
  ].join("\n");
}

export interface Light {
  slot: number;
  mount?: string;
  at: V3;
  power: number;
  radius: number;
  temp: number;
  color?: number;
  reach?: number;
  aim?: V3;
  angle?: number;
  penumbra?: number;
}
// Jolteon normalizes both point and spot peak radiance by 4π before
// applying its cone falloff. glTF light intensity is candela on-axis.
export function rendererPower(cd: number) {
  return cd * (4 * Math.PI);
}
function color(l: Light) {
  if (l.color == null) return "temp=" + Number(l.temp);
  const rgb = [16, 8, 0].map((b) => {
    const x = ((l.color! >> b) & 255) / 255;
    return Number((x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).toFixed(5));
  });
  return "color=(" + rgb.join(",") + ")";
}
// The editor measures bearings from north, the renderer measures them
// from south. Both rotate positive azimuth towards east.
export const sunAzimuth = (northDegrees: number) => (540 - northDegrees) % 360;
// Both the still DSL and motion worker consume this same light model.
export function environmentLight(d: Environment, withSky = true) {
  const c = d.stage.climate;
  const day = clamp((Math.cos(((c.hour - 12) * Math.PI) / 12) + 0.28) * 3.6);
  const height =
    Math.asin(Math.max(0.06, Math.abs(Math.cos(((c.hour - 12) * Math.PI) / 12)) * 0.877, (1 - day) * 0.62)) /
    rad;
  const ev = (withSky ? 1.51 - day * 1.74 : -1.47 + day * 1.05) + Math.log2(c.exposure);
  const back = withSky ? Math.log2(c.exposure) - ev - 0.05 : ev + 0.98;
  const fog = +(0.00021 + c.fog * 0.00165 + (c.mist ?? 0) * 0.00381).toFixed(6);

  const sun = {
    id: "sky_key",
    az: +sunAzimuth(c.azimuth).toFixed(2),
    el: +height.toFixed(3),
    power: +((3.14 + day * 1.75) * (1 - 0.78 * c.clouds ** 1.54)).toFixed(3),
    temp: Math.round(9180 - 3200 * day),
    angle: 3.4,
  };
  const haze =
    c.fog > 0.05 || (c.mist ?? 0) > 0.02
      ? {
          density: fog,
          color: [0.63, 0.73, 0.91],
          aniso: 0.14,
          height: 52,
          base: +d.terrain.datum.toFixed(3),
          dist: 320,
        }
      : undefined;
  return { ev: +ev.toFixed(3), back: +back.toFixed(3), sun, haze };
}
export function renderSource(
  d: Environment,
  view: View,
  lights: Light[],
  withSky = true,
  preview = false,
  actors = false,
) {
  const { sun, haze, ev, back } = environmentLight(d, withSky);
  // No strings from a recipe or a project ID are interpolated into the DSL.
  return [
    "# Bluedraft environment. Coordinates in metres, Z up.",
    "# Each GLB carries its point and spot lights with their scene transforms.",
    "clear_lights()",
    'site = import("site.glb", as="site")',
    ...(actors ? ['actors = import("actors.glb", as="actors")'] : []),
    'env("' +
      (withSky ? "sky.hdr" : "arch_overcast") +
      '", ev=' +
      ev.toFixed(3) +
      ", bg_ev=" +
      back.toFixed(3) +
      ")",
    `sun_light("${sun.id}", az=${sun.az}, el=${sun.el.toFixed(3)}, power=${sun.power.toFixed(3)}, temp=${sun.temp}, angle=${sun.angle})`,
    "# Optional point equivalents for renderers that discard imported lights.",
    ...lights.map(
      (l) =>
        '# point_light("' +
        lightId(l.slot) +
        '", pos=' +
        xyz(l.at) +
        ", power=" +
        Number(rendererPower(l.power).toFixed(3)) +
        ", " +
        color(l) +
        ", radius=" +
        Number(l.radius) +
        ")",
    ),
    ...(haze
      ? [
          `fog(density=${haze.density},color=(${haze.color.join(",")}),aniso=${haze.aniso},height=${haze.height},base=${haze.base},dist=${haze.dist})`,
        ]
      : []),
    "camera(fov=" +
      Number(view.fov.toFixed(4)) +
      ", pos=" +
      xyz(view.eye) +
      ", target=" +
      xyz(view.target) +
      ")",
    preview
      ? 'render(engine="realtime", res=(1280,720), taa=16, shadow_samples=16, tone="agx", auto_ev=false, ssilvb=true, ssr=false, bloom=0.071)'
      : 'render(engine="pt", res=(1920,1080), spp=1536, tone="agx", denoise="atrous", auto_ev=false, bloom=0.071)',
    "",
  ].join("\n");
}
