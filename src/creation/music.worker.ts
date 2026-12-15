import { synthesize } from "./music";

self.onmessage = () => {
  const [a, b] = synthesize();
  self.postMessage([a, b], { transfer: [a.buffer, b.buffer] });
};
