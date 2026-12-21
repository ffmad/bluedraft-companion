import { generate, type Kernel } from "./kernel.ts";
import url from "./kernel.wasm?url";
async function start() {
  const file = await fetch(url);
  if (!file.ok) throw Error("Missing terrain kernel. Rebuild Bluedraft with pnpm build:environment.");
  const module = await WebAssembly.instantiate(await file.arrayBuffer(), {});
  return module.instance.exports as unknown as Kernel;
}
let instance: Promise<Kernel> | undefined;
self.onmessage = async ({ data }: { data: { serial: number; json: string } }) => {
  const serial = data.serial;
  try {
    const kernel = await (instance ??= start());
    const t = performance.now(),
      bytes = generate(kernel, data.json);
    self.postMessage({ serial, bytes, ms: performance.now() - t }, { transfer: [bytes] });
  } catch (e) {
    if (e instanceof WebAssembly.RuntimeError) instance = undefined;
    self.postMessage({ serial, error: e instanceof Error ? e.message : String(e) });
  }
};
