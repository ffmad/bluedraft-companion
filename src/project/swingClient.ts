import { type Mesh, type Object3D, Quaternion, Vector3 } from "three";
import type { Mount, Swing, simulateSwing } from "../../packages/simulation/hanging.ts";
import { trackedMounts } from "../../packages/simulation/hanging.ts";
import { packSwing, type SwingRequest } from "./swingGeometry.ts";
export function swingClient(
  root: Object3D,
  mounts: Mount[],
  options: SwingRequest["options"],
  signal: AbortSignal,
): Promise<Swing> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const { request, transfers } = packSwing(root, mounts, options);
    const worker = new Worker(new URL("./swingWorker.ts", import.meta.url), { type: "module" });
    const finish = () => {
      worker.terminate();
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      finish();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }) => {
      finish();
      if (data.error) {
        reject(Error(data.error));
        return;
      }
      const targets = trackedMounts(mounts);
      for (let i = 0; i < targets.length; i++) {
        const sample = data.tracks[i][data.entry],
          node = targets[i].node;
        if (
          !sample ||
          new Vector3().fromArray(sample).distanceTo(node.position) > 1e-6 ||
          new Quaternion().fromArray(sample, 3).angleTo(node.quaternion) > 1e-5
        ) {
          reject(Error("The scene moved. Reset the view and try again."));
          return;
        }
      }
      resolve({
        ...data,
        tracks: data.tracks.map((track: number[][], i: number) => ({
          mount: targets[i],
          center: new Vector3().fromArray(data.centers[i]),
          samples: track.map((a) => ({
            position: new Vector3().fromArray(a),
            rotation: new Quaternion().fromArray(a, 3),
          })),
        })),
      });
    };
    worker.onerror = (e) => {
      finish();
      reject(Error(e.message || "Motion worker unavailable."));
    };
    try {
      worker.postMessage(request, transfers);
    } catch (e) {
      finish();
      reject(e);
    }
  });
}
