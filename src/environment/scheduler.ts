import { Field } from "./field.ts";
export class Builder {
  private worker = new Worker(new URL("./terrain.worker.ts", import.meta.url), { type: "module" });
  private serial = 0;
  private queued: string | null = null;
  private busy = false;
  constructor(
    private deliver: (f: Field, ms: number) => void,
    private error: (msg: string) => void,
  ) {
    this.worker.onerror = (e) => {
      this.busy = false;
      this.error(e.message || "Terrain worker unavailable.");
    };
    this.worker.onmessage = ({ data }) => {
      this.busy = false;
      if (this.queued !== null) {
        this.request(this.queued);
        return;
      }
      if (data.serial !== this.serial) return;
      try {
        if (data.error) throw Error(data.error);
        this.deliver(new Field(data.bytes), data.ms);
      } catch (e) {
        this.error(e instanceof Error ? e.message : String(e));
      }
    };
  }
  request(json: string) {
    if (this.busy) {
      this.queued = json;
      return;
    }
    this.busy = true;
    this.queued = null;
    this.worker.postMessage({ serial: ++this.serial, json });
  }
  dispose() {
    this.worker.terminate();
  }
}
