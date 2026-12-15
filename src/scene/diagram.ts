import * as T from "three/webgpu";
import type { SceneStage } from "./stage";
import type { Plane } from "./pathMap";

/** Orthographic map using the actual scene, including linked models and
 * their current poses. Lights and meshes share layer 2 for the map. */
export function makeDiagram() {
  const ortho = new T.OrthographicCamera(-1, 1, 1, -1);
  ortho.layers.set(2);
  const targets = new Map<HTMLCanvasElement, T.CanvasTarget>();
  return {
    draw(s: SceneStage, canvas: HTMLCanvasElement, p: Plane) {
      const { renderer: r, scene } = s;
      const w = Math.min(1200, Math.round(1.6 * p.width)),
        h = Math.min(940, Math.round(1.6 * p.height));
      if (w < 4 || h < 4) return;
      // The static background and moving model each own a transparent
      // surface. Render both on the stage device without a CPU readback.
      let target = targets.get(canvas);
      if (!target) {
        target = new T.CanvasTarget(canvas);
        targets.set(canvas, target);
      }
      const hw = (0.5 * p.width) / p.scale,
        hh = (0.5 * p.height) / p.scale;
      const { min, max } = s.bounds;
      ortho.left = -hw;
      ortho.right = hw;
      ortho.top = hh;
      ortho.bottom = -hh;
      const top = p.section === "top";
      const thickness = Math.max(1e-6, top ? max.y - min.y : max.z - min.z, hw);
      ortho.up.set(0, top ? 0 : 1, top ? -1 : 0);
      if (top) ortho.position.set(p.cx, max.y + thickness, p.cy);
      else ortho.position.set(p.cx, -p.cy, max.z + thickness);
      ortho.lookAt(top ? new T.Vector3(p.cx, min.y, p.cy) : new T.Vector3(p.cx, -p.cy, min.z));
      ortho.near = thickness * 0.05;
      ortho.far = thickness * 3;
      ortho.updateProjectionMatrix();
      const prev = r.getCanvasTarget(),
        bg = scene.background,
        lamps = scene.children.filter((x) => (x as T.Light).isLight && !x.layers.isEnabled(2)),
        alpha = r.getClearAlpha(),
        key = r.getClearColor(new T.Color());
      try {
        for (const l of lamps) l.layers.enable(2);
        scene.background = null;
        r.setCanvasTarget(target);
        // Bind before resizing to update the device's depth and MSAA buffers.
        if (canvas.width !== w || canvas.height !== h) target.setSize(w, h, false);
        r.setClearColor(0, 0);
        r.render(scene, ortho);
      } finally {
        r.setCanvasTarget(prev);
        r.setClearColor(key, alpha);
        scene.background = bg;
        for (const l of lamps) l.layers.disable(2);
      }
    },
    dispose() {
      for (const target of targets.values()) target.dispose();
      targets.clear();
    },
  };
}
