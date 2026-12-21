import { type Mesh, type Object3D } from "three";
import type { Mount, simulateSwing } from "../../packages/simulation/hanging.ts";
type NodeData = { parent: number; matrix: number[]; port: boolean; vertices?: Float32Array; indices?: Uint32Array };
export interface SwingRequest {
  nodes: NodeData[];
  mounts: { index: number; id: string; anchor: number[]; hardware?: number[]; swivel?: boolean }[];
  options: Parameters<typeof simulateSwing>[3];
}

import { Group, BufferAttribute, BufferGeometry, Mesh as MeshObject, Vector3 } from "three";
export function packSwing(root: Object3D, mounts: Mount[], options: SwingRequest["options"]) {
  const indices = new Map<Object3D, number>();
  const nodes: NodeData[] = [],
    transfers: ArrayBuffer[] = [];
  root.updateWorldMatrix(true, true);
  root.traverse((n) => {
    const part: NodeData = {
      parent: n === root ? -1 : indices.get(n.parent!)!,
      matrix: n.matrix.toArray(),
      port: !!n.userData.port,
    };
    if ((n as Mesh).isMesh) {
      const geo = (n as Mesh).geometry,
        p = geo.getAttribute("position");
      const xyz = new Float32Array(3 * p.count);
      for (let i = 0; i < p.count; i++) {
        xyz[i * 3] = p.getX(i);
        xyz[i * 3 + 1] = p.getY(i);
        xyz[i * 3 + 2] = p.getZ(i);
      }
      part.vertices = xyz;
      transfers.push(xyz.buffer);
      if (geo.index) {
        const ix = new Uint32Array(geo.index.array);
        part.indices = ix;
        transfers.push(ix.buffer);
      }
    }
    indices.set(n, nodes.length);
    nodes.push(part);
  });
  const request: SwingRequest = {
    nodes,
    mounts: mounts.map((m) => ({
      index: indices.get(m.node)!,
      hardware: m.hardware?.map((n) => indices.get(n)!),
      id: m.id,
      swivel: m.swivel,
      anchor: m.anchor.toArray(),
    })),
    options,
  };
  return { request, transfers };
}

export function unpackSwing(data: SwingRequest) {
  const nodes: Object3D[] = [];
  for (const part of data.nodes) {
    let n: Object3D = new Group();
    if (part.vertices) {
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(part.vertices, 3));
      if (part.indices) geometry.setIndex(new BufferAttribute(part.indices, 1));
      n = new MeshObject(geometry);
    }
    if (part.port) n.userData.port = true;
    n.matrixAutoUpdate = false;
    n.matrix.fromArray(part.matrix);
    // Three skips unchanged matrices on nodes with matrixAutoUpdate off.
    // Invalidate the world matrix even when the parent is at identity.
    n.matrixWorldNeedsUpdate = true;
    if (part.parent >= 0) nodes[part.parent].add(n);
    nodes.push(n);
  }
  const mounts = data.mounts.map((m) => ({
    node: nodes[m.index],
    hardware: m.hardware?.map((i) => nodes[i]),
    id: m.id,
    swivel: m.swivel,
    anchor: new Vector3().fromArray(m.anchor),
  }));
  nodes[0].updateMatrixWorld(true);
  return { root: nodes[0], mounts };
}
