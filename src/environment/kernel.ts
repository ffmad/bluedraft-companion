export interface Kernel {
  memory: WebAssembly.Memory;
  reserve_input: (len: number) => number;
  output: () => number;
  generate: () => number;
}
export function generate(kernel: Kernel, doc: string) {
  const input = new TextEncoder().encode(doc);
  if (input.byteLength > 8 * 1024 * 1024) throw Error("Environment exceeds 8 MiB.");
  const p = kernel.reserve_input(input.length);
  new Uint8Array(kernel.memory.buffer, p, input.length).set(input);
  const n = kernel.generate(),
    start = kernel.output();
  // Rust can grow linear memory during either call.
  const bytes = kernel.memory.buffer.slice(start, start + Math.abs(n));
  if (n <= 0) throw Error(new TextDecoder().decode(bytes) || "Terrain generation failed.");
  return bytes;
}
