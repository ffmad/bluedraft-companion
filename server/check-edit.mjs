import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

async function measure(file) {
  const {NodeIO, getBounds, Logger} = await import("@gltf-transform/core");
  const doc = await new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).read(file);
  const scene = doc.getRoot().listScenes()[0];
  const {min,max} = getBounds(scene);
  const signature = createHash("sha256");
  scene.traverse(node => {
    const mesh = node.getMesh();
    if (!mesh) return;
    signature.update(JSON.stringify(node.getWorldMatrix()));
    for (const p of mesh.listPrimitives()) {
      const positions = p.getAttribute("POSITION").getArray();
      signature.update(Buffer.from(positions.buffer,positions.byteOffset,positions.byteLength));
    }
  });
  const size = max.map((x,i) => Number((x-min[i]).toFixed(6)));
  if (!size.every(Number.isFinite)) throw Error("Missing model bounds");
  return {size, signature:signature.digest("hex")};
}

// A variant exercises the source archive, never the user's working file.
export async function checkEdit({dir, file, archive, overrides, flags, command}) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(),"bd-edit-"));
  try {
    const unpacked = path.join(scratch,"project");
    const spec = path.join(unpacked,file);
    await command("unpack",["project","unpack",archive,"--out",unpacked]);
    const vars = Object.entries(overrides).map(([k,v]) => k+"="+v);
    const patch = await command("edit", ["try",spec,...vars,"--commit"]);
    if (!patch.after_passed) throw Error("Edited blueprint failed constraints");
    const variant = await command("variant", ["build",spec,...flags.slice(2)]);
    if (!variant.passed) throw Error("Edited project failed native verification");
    const geometry = async root => {
      const report = JSON.parse(await fs.readFile(path.join(root,"verify_geo.json"),"utf8"));
      const model = path.resolve(root,report.glb_path);
      if (path.dirname(await fs.realpath(model)) !== await fs.realpath(root)) throw Error("Unexpected geometry path");
      return measure(model);
    };
    const [before,after] = await Promise.all([geometry(dir),geometry(unpacked)]);
    if (before.signature === after.signature) throw Error("Variable change did not move any geometry");
    return {overrides, beforeMeters: before.size, afterMeters: after.size, changed:true,
      geometry:variant.stages.filter(s => s.stage.startsWith("sculta:")).map(s=>s.detail),
      verified:variant.stages.filter(s => s.stage.startsWith("verify_")).map(s=>s.status)};

  } finally {
    await fs.rm(scratch, {recursive:true,force:true});
  }
}
