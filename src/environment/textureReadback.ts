import type { WebGPURenderer, RenderTarget } from "three/webgpu";

type Packet = { done: Promise<void>; bytes: number };

// Submit each full RGBA8 copy in the draw's own turn, before rebinding or
// disposing its target. Three maps the staging buffer and strips WebGPU row
// padding asynchronously. Keep the FIFO bounded even on a large library set.
export class TextureReadback {
  private renderer: WebGPURenderer;
  private pending: Packet[] = [];
  private bytes = 0;
  private limit: number;
  private failed?: Error;

  constructor(renderer: WebGPURenderer, compact: boolean) {
    this.renderer = renderer;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    this.limit = (compact || (memory && memory <= 4) ? 32 : 128) * 1024 ** 2;
  }

  // Wait only between material batches. No renderer state is borrowed here.
  async reserve(bytes: number, count = 1) {
    while (this.pending.length && (this.bytes + bytes > this.limit || this.pending.length + count > 8))
      await this.take();
    if (this.failed) throw this.failed;
  }

  read(target: RenderTarget, pixels: Uint8Array) {
    const { width, height } = target;
    if (this.renderer.getRenderTarget() !== target || pixels.byteLength !== width * height * 4)
      throw Error("Expected a bound RGBA surface.");
    const done = this.renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height)
      .then((data) => {
        if (!(data instanceof Uint8Array) || data.byteLength !== pixels.byteLength)
          throw Error("Unexpected surface texture format.");
        pixels.set(data);
      })
      .catch((cause) => {
        // Observe rejection immediately, then fail the export at its next barrier.
        this.failed ??= new Error("Failed to read surface textures.", { cause });
      });
    this.pending.push({ done, bytes: pixels.byteLength });
    this.bytes += pixels.byteLength;
  }

  private async take() {
    const first = this.pending.shift()!;
    await first.done;
    this.bytes -= first.bytes;
  }

  async finish() {
    while (this.pending.length) await this.take();
    if (this.failed) throw this.failed;
  }

  async dispose() {
    while (this.pending.length) await this.take();
  }
}
