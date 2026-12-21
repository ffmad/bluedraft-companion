// One computation per edit. Only numeric geometry and transform data cross
// this boundary. Never transfer the live renderer's own buffers.
import R from "@dimforge/rapier3d-compat";
import { simulateSwing } from "../../packages/simulation/hanging.ts";
import { unpackSwing, type SwingRequest } from "./swingGeometry.ts";

self.onmessage = async ({ data }: MessageEvent<SwingRequest>) => {
  try {
    await R.init();
    const { root, mounts } = unpackSwing(data);
    const result = simulateSwing(R, root, mounts, data.options);
    self.postMessage({
      ...result,
      centers: result.tracks.map((t) => t.center.toArray()),
      tracks: result.tracks.map((t) => t.samples.map((s) => [...s.position.toArray(), ...s.rotation.toArray()])),
    });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : "Could not compute motion." });
  }
};
