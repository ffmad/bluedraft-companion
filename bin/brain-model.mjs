// Deliberate, one-time install. There is no network path in the search code.
import fs from "node:fs";
import path from "node:path";
import { hash, modelId, modelRevision, modelFiles, modelPath } from "../packages/design-brain/embedding.mjs";

export async function installBrainModel(from) {
  const dest = modelPath();
  if (!dest || dest === "off") throw Error("Enable BLUEDRAFT_BRAIN_MODEL before installing");
  if (fs.existsSync(dest)) {
    for (const [name, expected] of Object.entries(modelFiles)) {
      if (hash(fs.readFileSync(path.join(dest, name))) !== expected)
        throw Error("Existing model differs. Choose a fresh model directory.");
    }
    return { id: modelId, revision: modelRevision, dest, installed: false };
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = fs.mkdtempSync(dest + ".install-");
  try {
    for (const [name, expected] of Object.entries(modelFiles)) {
      let bytes;
      if (from) {
        bytes = fs.readFileSync(path.join(from, name));
      } else {
        const url = "https://huggingface.co/" + modelId + "/resolve/" + modelRevision + "/" + name;
        const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
        if (!response.ok) throw Error("Model download failed (" + response.status + ")");
        bytes = new Uint8Array(await response.arrayBuffer());
      }
      if (hash(bytes) !== expected) throw Error("Unexpected model checksum for " + name);
      fs.writeFileSync(path.join(tmp, name), bytes, { flag: "wx", mode: 0o600 });
    }
    fs.renameSync(tmp, dest);
    return { id: modelId, revision: modelRevision, dest, installed: true };
  } finally {
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { recursive: true, force: true });
  }
}
