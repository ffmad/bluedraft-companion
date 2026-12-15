import { type Environment, copy, encodeDocument } from "./document.ts";

export type Edit = "terrain" | "views" | "sky" | "objects" | "site";
export type Tool = "Terrain" | "Sculpt" | "Paths" | "Scatter" | "Build" | "Models" | "Weather" | "Cameras";
export const tools: { name: Tool; icon: string; label: string; hint: string }[] = [
  { name: "Terrain", icon: "landscape", label: "Terrain", hint: "Landform and height data" },
  { name: "Sculpt", icon: "brush", label: "Brush", hint: "Sculpt elevation or paint the surface" },
  { name: "Paths", icon: "route", label: "Paths", hint: "Grade roads, tracks and streams" },
  { name: "Scatter", icon: "forest", label: "Nature", hint: "Distribute rocks, trees and grass" },
  { name: "Build", icon: "structure", label: "Build", hint: "Level ground and build linear structures" },
  { name: "Models", icon: "cube", label: "Place", hint: "Place and animate library models" },
  { name: "Weather", icon: "cloud", label: "Light", hint: "Light, weather and water" },
  { name: "Cameras", icon: "camera", label: "Views", hint: "Compose and save viewpoints" },
];
export interface Revision {
  doc: Environment;
  key: string;
}
export class EditHistory {
  states: Revision[] = [];
  index = 0;
  constructor(d: Environment) {
    this.states = [{ doc: copy(d), key: encodeDocument(d) }];
  }
  get canUndo() {
    return this.index > 0;
  }
  get canRedo() {
    return this.index < this.states.length - 1;
  }
  get current() {
    return this.states[this.index];
  }
  commit(d: Environment) {
    const key = encodeDocument(d);
    if (key === this.current.key) return false;
    this.states.splice(this.index + 1);
    this.states.push({ doc: copy(d), key });
    let cost = this.states.reduce((s, r) => s + r.key.length, 0);
    while (this.states.length > 2 && (cost > 18 * 1024 * 1024 || this.states.length > 65))
      cost -= this.states.shift()!.key.length;
    this.index = this.states.length - 1;
    return true;
  }
  undo() {
    if (this.canUndo) this.index--;
    return copy(this.current.doc);
  }
  redo() {
    if (this.canRedo) this.index++;
    return copy(this.current.doc);
  }
}
export function retitlePath(d: Environment, idx: number, value: string) {
  const id = value.trim().slice(0, 64),
    p = d.paths[idx];
  if (!p || !id || d.paths.some((v) => v !== p && v.id === id)) return false;
  for (const o of d.stage.objects) if (o.ride?.path === p.id) o.ride.path = id;
  p.id = id;
  return true;
}
export function removePath(d: Environment, i: number) {
  const [p] = d.paths.splice(i, 1);
  if (!p) return;
  for (const o of d.stage.objects)
    if (o.ride?.path === p.id) {
      delete o.ride;
      for (const v of d.stage.views) if (v.blocking?.travel?.actor === o.id) delete v.blocking.travel;
    }
}
export function smoothGrade(d: Environment, i: number) {
  const s = d.paths[i].points;
  const run = [0];
  for (let j = 1; j < s.length; j++)
    run.push(run[j - 1] + Math.hypot(s[j][0] - s[j - 1][0], s[j][2] - s[j - 1][2]));
  for (let j = 1; j < s.length - 1; j++)
    s[j][1] = s[0][1] + ((s[s.length - 1][1] - s[0][1]) * run[j]) / run[run.length - 1];
}
export function duplicateSite(d: Environment) {
  return { ...copy(d), title: d.title.slice(0, 105) + " copy" };
}
