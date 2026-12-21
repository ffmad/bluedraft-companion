// Scene-independent mesh creation. Hosts own the camera, interaction and cache.
import * as THREE from "three";

type XYZ = readonly [number, number, number];
interface BlockoutPart {
  parent?: string | null;
  detail_level?: string;
  id: string;
  role?: string;
  shape?: string;
  size: XYZ;
  pos: XYZ;
  color?: string;
  rot_deg?: XYZ;
  explode_vec?: XYZ;
}

export function isShellLike(role: string, partId: string): boolean {
  const r = role.toLowerCase();
  const id = partId.toLowerCase();
  return (
    r.includes("shell") ||
    r.includes("enclosure") ||
    r.includes("housing") ||
    r.includes("liner") ||
    r.includes("cradle") ||
    r.includes("trim") ||
    id.includes("shell") ||
    id.includes("lid") ||
    id.includes("liner") ||
    id.includes("cradle") ||
    id.includes("trim") ||
    id.includes("bezel") ||
    id.includes("case_body") ||
    id.includes("caseback")
  );
}

export function disposeMaterialAndTextures(mat: THREE.Material, disposedTex: Set<THREE.Texture>) {
  const std = mat as THREE.MeshStandardMaterial;
  for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"] as const) {
    const tex = std[key];
    if (tex && !disposedTex.has(tex)) {
      disposedTex.add(tex);
      tex.dispose();
    }
  }
  mat.dispose();
}

export function createBlockout(bp: { units: string; parts: readonly BlockoutPart[] }) {
  const bpToWorld = bp.units === "mm" ? 0.001 : bp.units === "cm" ? 0.01 : 1.0;

  const root = new THREE.Group();
  root.name = "blueprint_parametric_blockout";
  let totalTris = 0;
  const managedMeshes = [];

  const containers = new Set(bp.parts.map(p=>p.parent).filter(Boolean));
  for (const p of bp.parts) {
    if (containers.has(p.id)) continue;
    const sx = Math.max((p.size[0] || 4) * bpToWorld, 0.0005);
    const sy = Math.max((p.size[1] || 4) * bpToWorld, 0.0005);
    const sz = Math.max((p.size[2] || 4) * bpToWorld, 0.0005);
    let geom: THREE.BufferGeometry;
    const sh = (p.shape || "box").toLowerCase();
    if (sh.includes("cylinder") || sh.includes("disc") || sh.includes("tube")) {
      const xyClose = Math.abs(sx - sy) <= Math.max(sx, sy) * 0.12 && sz < sx * 0.72;
      const yzClose = Math.abs(sy - sz) <= Math.max(sy, sz) * 0.12 && sx < sy * 0.72;
      if (xyClose) {
        const radius = (sx + sy) * 0.25;
        geom = new THREE.CylinderGeometry(radius, radius, sz, 28);
        geom.rotateX(Math.PI / 2);
      } else if (yzClose) {
        const radius = (sy + sz) * 0.25;
        geom = new THREE.CylinderGeometry(radius, radius, sx, 28);
        geom.rotateZ(Math.PI / 2);
      } else {
        const radius = Math.max(sx, sz) * 0.5;
        geom = new THREE.CylinderGeometry(radius, radius, sy, 28);
      }
    } else if (sh.includes("sphere")) {
      geom = new THREE.SphereGeometry(Math.max(sx, sy, sz) * 0.5, 20, 16);
    } else {
      geom = new THREE.BoxGeometry(sx, sy, sz);
    }

    const shellLike = isShellLike(p.role || "", p.id);
    const baseMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(p.color || (shellLike ? "#7dd3fc" : "#fbbf24")),
      roughness: 0.45,
      metalness: 0.25,
      transparent: shellLike,
      opacity: shellLike ? 0.44 : 0.94,
      depthWrite: !shellLike,
    });
    const cloned = baseMat.clone();
    const mesh = new THREE.Mesh(geom, cloned);
    mesh.name = p.id;
    mesh.position.set(p.pos[0] * bpToWorld, p.pos[1] * bpToWorld, p.pos[2] * bpToWorld);
    if (p.rot_deg) {
      mesh.rotation.set(
        THREE.MathUtils.degToRad(p.rot_deg[0] || 0),
        THREE.MathUtils.degToRad(p.rot_deg[1] || 0),
        THREE.MathUtils.degToRad(p.rot_deg[2] || 0)
      );
    }

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geom, 24),
      new THREE.LineBasicMaterial({ color: shellLike ? 0x38bdf8 : 0x94a3b8, transparent: true, opacity: 0.55 })
    );
    mesh.add(edges);

    root.add(mesh);
    if (geom.index) totalTris += geom.index.count / 3;
    else if (geom.attributes.position) totalTris += geom.attributes.position.count / 3;

    const ev = p.explode_vec || [0, 0, 0];
    managedMeshes.push({
      mesh,
      partId: p.id,
      role: p.role || "interior_component",
      originalMaterials: [baseMat],
      clonedMaterials: [cloned],
      baseLocalPos: mesh.position.clone(),
      explodeVec: new THREE.Vector3(ev[0], ev[1], ev[2]),
      texelDensity: null,
    });
  }

  return { root, bpToWorld, totalTris, meshes: managedMeshes };
}
