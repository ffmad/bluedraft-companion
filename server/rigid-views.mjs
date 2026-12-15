// Jolteon's visibility unit is a mesh. A layout's front and back fittings
// belong to one rigid body, but stay individually named in the actual GLB.
// Only coalesce compatible siblings for the automatic studio captures.
import fs from "node:fs/promises";

export async function rigidView(input, output) {
  const bytes = await fs.readFile(input);
  const json = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
  if (json.extensionsUsed?.length || json.skins?.length ||
      [...json.images || [], ...json.buffers || []].some(x => x.uri)) return null;
  const {NodeIO, getBounds, Logger} = await import("@gltf-transform/core");
  const {joinPrimitives, prune} = await import("@gltf-transform/functions");
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR));
  const doc = await io.readBinary(bytes);
  const root = doc.getRoot();
  const scene = root.listScenes()[0];
  if (!scene || root.listScenes().length !== 1) return null;

  const animated = new Set(root.listAnimations().flatMap(anim =>
    anim.listChannels().map(channel => channel.getTargetNode())));
  const stats = sc => {
    let triangles = 0;
    sc.traverse(node => {
      for (const p of node.getMesh()?.listPrimitives() || []) {
        triangles += (p.getIndices() || p.getAttribute("POSITION")).getCount() / 3;
      }
    });
    return {triangles, ...getBounds(sc)};
  };
  const before = stats(scene);
  const batches = [];
  for (const parent of root.listNodes()) {
    const sets = new Map();
    for (const node of parent.listChildren()) {
      const prims = node.getMesh()?.listPrimitives();
      if (animated.has(node) || node.listChildren().length || prims?.length !== 1) continue;
      const [p] = prims;
      if (p.getMode() !== 4 || p.listTargets().length) continue;
      const key = JSON.stringify([node.getMatrix(), root.listMaterials().indexOf(p.getMaterial()),
        p.listSemantics().sort().map(s => [s, p.getAttribute(s).getType(),
          p.getAttribute(s).getComponentType(), p.getAttribute(s).getNormalized()])]);
      if (!sets.has(key)) sets.set(key, []);
      sets.get(key).push({node, p});
    }
    for (const set of sets.values()) {
      if (set.length < 2) continue;
      const name = parent.getName() || "assembly";
      const combined = joinPrimitives(set.map(({p}) => p));
      const members = set.map(({node}) => node.getName());
      batches.push({name, members});
      for (const {node} of set) node.setMesh(null);
      set[0].node.setName(name + "_geometry").setMesh(doc.createMesh(name).addPrimitive(combined));
    }
  }
  if (!batches.length) return null;
  await doc.transform(prune({keepLeaves:true, keepAttributes:true}));
  const encoded = await io.writeBinary(doc);
  const check = await io.readBinary(encoded);
  const after = stats(check.getRoot().listScenes()[0]);
  if (after.triangles !== before.triangles || ["min", "max"].some(k =>
    after[k].some((n,i) => !Number.isFinite(n) || Math.abs(n-before[k][i]) > 1e-6))) {
    throw Error("Rigid preview changed model dimensions or triangle count");
  }
  await fs.writeFile(output,encoded,{flag:"wx"});
  return {triangles:after.triangles,batches};
}
