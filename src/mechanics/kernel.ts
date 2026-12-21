const url = new URL("./kernel.wasm", import.meta.url);
export type Mode = "surface" | "fixed" | "attached" | "contained" | "ball" | "vehicle";
export type Definition = {
  id: string;
  parts: string[];
  mode: Mode;
  support?: string;
  joints: string[];
  demonstrations: string[];
  basis: string;
  properties?: {
    label?: string;
    friction?: number;
    mass?: number;
    elasticity?: number;
    effect?: string;
    returns?: string[];
  } | null;
};
export type Kernel = {
  memory: WebAssembly.Memory;
  reserve: (n: number) => number;
  run: (op: number, n: number) => number;
  output: () => number;
};
let api: Kernel;
let loading: Promise<Kernel> | undefined;
export async function infer(blueprint: unknown): Promise<Definition[]> {
  if (!loading)
    loading = fetch(url)
      .then((r) => r.arrayBuffer())
      .then((bytes) => WebAssembly.instantiate(bytes))
      .then((w) => w.instance.exports as unknown as Kernel)
      .catch((e) => {
        loading = undefined;
        throw e;
      });
  api = await loading;
  return inferBodies(api, blueprint);
}
// Read immediately. The next successful call invalidates the diagnostic.
export function kernelFailure(wasm: Kernel, fallback: string) {
  const size = wasm.run(4, 0);
  const detail = size && size <= 4096
    ? new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.output(), size)) : "";
  return Error(detail ? fallback + ": " + detail : fallback);
}

// The server instantiates these same bytes from disk. reserve takes doubles,
// while JSON operations consume and return byte counts.
function jsonCall(wasm: Kernel, op: 0 | 3, request: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(request, (_, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw Error("Non-finite mechanics input");
    return v;
  }));
  const ptr = wasm.reserve(Math.ceil(data.length / 8));
  if (!ptr) throw Error("Mechanics input exceeds limit");
  new Uint8Array(wasm.memory.buffer, ptr, data.length).set(data);
  const n = wasm.run(op, data.length);
  if (!n) throw kernelFailure(wasm, op ? "Wind solver unavailable" : "Check body definitions and part hierarchy");
  if (n > 16 * 1024 * 1024) throw Error("Oversized mechanics response");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
    new Uint8Array(wasm.memory.buffer, wasm.output(), n)));
}

export function inferBodies(wasm: Kernel, blueprint: unknown): Definition[] {
  return jsonCall(wasm, 0, blueprint).bodies;
}

export function solveWind(wasm: Kernel, request: unknown) {
  const result = jsonCall(wasm, 3, request);
  if (result.schema !== "bluedraft.wind-solve.v1" || result.status !== "ok")
    throw Error([result.code || "Invalid wind response", result.message].filter(Boolean).join(": "));
  return result;
}

export function solveBuffer(wasm: Kernel, op: 1 | 2, a: Float64Array) {
  if (!a.length) throw Error("Empty mechanics buffer");
  const ptr = wasm.reserve(a.length);
  if (!ptr) throw Error("Mechanics input exceeds limit");
  new Float64Array(wasm.memory.buffer, ptr, a.length).set(a);
  if (wasm.run(op, a.length) !== a.length) throw kernelFailure(wasm, "Mechanics step failed");
  a.set(new Float64Array(wasm.memory.buffer, ptr, a.length));
}
export function solve(op: 1 | 2, a: Float64Array) {
  solveBuffer(api, op, a);
}
