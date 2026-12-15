import type { ViewFace } from "./cameraPath.ts";

export type Side = Exclude<ViewFace, "hero">;
interface Surface {
  n: number;
  u: number;
  v: number;
  label: string;
  id: Side;
  other: Side;
  name: string;
}
const planes: Surface[] = [
  { n: 3, u: 1, v: 2, label: "Front", id: "front", other: "back", name: "Z" },
  { n: -3, u: -1, v: 2, label: "Rear", id: "back", other: "front", name: "−Z" },
  { n: 1, u: -3, v: 2, label: "Right", id: "side", other: "left", name: "X" },
  { n: -1, u: 3, v: 2, label: "Left", id: "left", other: "side", name: "−X" },
  { n: 2, u: 1, v: -3, label: "Top", id: "top", other: "bottom", name: "Y" },
  { n: -2, u: 1, v: 3, label: "Bottom", id: "bottom", other: "top", name: "−Y" },
];
// Align the miniature's visible faces with world axes in the model's actual
// camera. A face square to the viewer flips to its reverse on the next tap.
export function surfaces(view: ArrayLike<number>) {
  const basis = (n: number, i: number) => view[(Math.abs(n) - 1) * 4 + i] * Math.sign(n);
  return planes
    .filter((p) => basis(p.n, 2) > 0.018)
    .map((p) => {
      const x = basis(p.n, 0),
        y = -basis(p.n, 1),
        z = basis(p.n, 2);
      const u = basis(p.u, 0),
        v = -basis(p.u, 1),
        w = -basis(p.v, 0),
        h = basis(p.v, 1);
      const cx = 60 + 31 * x,
        cy = 60 + 31 * y;
      const polygon = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ]
        .map(([a, b]) => [cx + 31 * (a * u + b * w), cy + 31 * (a * v + b * h)].join(","))
        .join(" ");
      const next = z > 0.998 ? p.other : p.id;
      const nextLabel = planes.find((q) => q.id === next)!.label;
      return {
        ...p,
        next,
        nextLabel,
        polygon,
        x: cx,
        y: cy,
        depth: z,
        transform: "matrix(" + [u, v, w, h, cx, cy].join(" ") + ")",
      };
    })
    .sort((a, b) => a.depth - b.depth);
}
