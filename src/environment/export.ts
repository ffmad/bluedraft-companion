import { describeMotion } from "./rig.ts";
import materialNotice from "./LICENSE-hypbr.txt?raw";
import * as T from "three/webgpu";
import { select, sRGBTransferOETF, uniform, uv as texcoord, vec2, vec3, vec4 } from "three/tsl";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { strToU8, zipSync } from "three/examples/jsm/libs/fflate.module.js";
import type { Viewport } from "./viewport.ts";
import { type Environment, type V3, type View, copy, encodeDocument, rad } from "./document.ts";
import { evaluateSurface } from "./surface.ts";
import { cutCopy } from "./clipGeometry.ts";
import { bakeSky } from "./radiance.ts";
import { windowPlanes } from "./aperture.ts";
import { TextureReadback } from "./textureReadback.ts";
import { Deposits } from "./deposit.ts";
import { coverAtlas } from "./coverAtlas.ts";
import { focusAxis } from "./atlas.ts";
import { coverage } from "./coverage.ts";
import { actorCheck, lightId, renderSource, rendererPower, type Light } from "./handoff.ts";

function sampleTerrain(v: Viewport, n: number, reads: TextureReadback) {
  // Render in UV space with the actual viewport's material code. Use a
  // separate unlit pass for colour and roughness, never a screen grab.
  const g = v.ground!.geometry;
  const geom = new T.BufferGeometry();
  for (const attr of ["position", "normal", "uv"]) geom.setAttribute(attr, g.getAttribute(attr).clone());
  geom.setIndex(g.index!);
  // Increase texel density around the active camera. Use the same warped
  // coordinates for baking and export, and leave the live terrain untouched.
  const { eye: origin, target: aim } = v.current();
  const focus = focusAxis(origin, aim, v.field!.span);
  const uv = geom.getAttribute("uv"),
    p = geom.getAttribute("position");
  for (let i = 0; i < uv.count; i++) uv.setXY(i, focus.x(p.getX(i)), 1 - focus.z(p.getZ(i)));
  const chart = new T.BufferGeometry();
  chart.setIndex(g.index!);
  for (const a of ["position", "normal", "roadData", "paintData", "concavity"])
    chart.setAttribute(a, g.getAttribute(a));
  chart.setAttribute("uv", uv);
  const normal = geom.getAttribute("normal");
  for (let i = 0; i < normal.count; i++)
    if (Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) < 0.1) normal.setXYZ(i, 0, 1, 0);
  // U points east and V points north. Use the slope of the same surface
  // for the tangent frame, including vertices on the edge of a tunnel cut.
  const tangents = new Float32Array(normal.count * 4);
  for (let i = 0; i < normal.count; i++) {
    const x = normal.getY(i),
      y = -normal.getX(i),
      l = Math.hypot(x, y);
    tangents[4 * i] = l > 0.00001 ? x / l : 1;
    tangents[4 * i + 1] = l > 0.00001 ? y / l : 0;
    tangents[4 * i + 3] = 1;
  }
  geom.setAttribute("tangent", new T.BufferAttribute(tangents, 4));
  const shader = new T.NodeMaterial();
  shader.setValues({ side: T.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false });
  // First output scanline corresponds to UV v=0 for the exported glTF.
  shader.vertexNode = vec4(texcoord().mul(vec2(2, -2)).add(vec2(-1, 1)), 0, 1);
  const { surfaceColor, surfaceRough, sn, bump } = evaluateSurface(v.terrain.uniforms, true);
  const kind = uniform(0);
  const tangent = select(sn.xy.length().greaterThan(.00001),
    vec3(sn.y, sn.x.negate(), 0).normalize(), vec3(1, 0, 0));
  const bitangent = sn.cross(tangent);
  const encoded = vec3(tangent.dot(bump), bitangent.dot(bump), sn.dot(bump).max(.09)).normalize();
  shader.fragmentNode = vec4(select(kind.lessThan(.5), sRGBTransferOETF(surfaceColor) as T.Node<"vec3">,
    select(kind.lessThan(1.5), vec3(1, surfaceRough, 0), encoded.mul(.5).add(.5))), 1);
  const mesh = new T.Mesh(chart, shader);
  mesh.frustumCulled = false;
  const r = v.gfx,
    target = new T.RenderTarget(n, n, { depthBuffer: false });
  const before = r.getRenderTarget(),
    eye = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const base = r.getClearColor(new T.Color()),
    alpha = r.getClearAlpha();
  const outputs: T.DataTexture[] = [];
  try {
    r.setRenderTarget(target);
    for (const pass of [0, 1, 2]) {
      if (pass === 2) r.setClearColor(new T.Color(0.5, 0.5, 1), 1);
      kind.value = pass;
      r.render(mesh, eye);
      const pixels = new Uint8Array(n * n * 4);
      reads.read(target, pixels);
      const texture = new T.DataTexture(pixels, n, n);
      texture.colorSpace = pass === 0 ? T.SRGBColorSpace : T.NoColorSpace;
      texture.generateMipmaps = true;
      texture.magFilter = T.LinearFilter;
      texture.minFilter = T.LinearMipmapLinearFilter;
      texture.name = ["Surface albedo", "Surface roughness", "Surface normals"][pass];
      texture.needsUpdate = true;
      outputs.push(texture);
    }
  } finally {
    r.setClearColor(base, alpha);
    r.setRenderTarget(before);
    target.dispose();
    chart.dispose();
    shader.dispose();
  }
  const material = new T.MeshStandardMaterial({
    name: "Graded terrain",
    map: outputs[0],
    metalness: 0,
    roughness: 1,
    metalnessMap: outputs[1],
    roughnessMap: outputs[1],
    normalMap: outputs[2],
  });
  const terrain = new T.Mesh(geom, material);
  terrain.name = "Terrain";
  return terrain;
}

function sceneCopy(v: Viewport) {
  const copies = new Map<T.Material, T.Material>();
  const copyGeometry = new Map<T.BufferGeometry, T.BufferGeometry>();
  function mat(m: T.Material) {
    if (copies.has(m)) return copies.get(m)!;
    // Strip live node graphs from this copy. GLTFExporter and the weather
    // pass both need the original standard/physical PBR maps and factors.
    const instance = m instanceof T.MeshPhysicalNodeMaterial
      ? new T.MeshPhysicalMaterial().copy(m as unknown as T.MeshPhysicalMaterial)
      : m instanceof T.MeshStandardNodeMaterial
        ? new T.MeshStandardMaterial().copy(m as unknown as T.MeshStandardMaterial)
        : m instanceof T.MeshBasicNodeMaterial
          ? new T.MeshBasicMaterial().copy(m as unknown as T.MeshBasicMaterial)
          : m.clone();
    instance.userData = {};
    copies.set(m, instance);
    return instance;
  }
  const duplicate = (root: T.Object3D) => {
    const group = root.clone(true);
    group.traverse((o) => {
      o.userData = {};
      if (o instanceof T.SkinnedMesh)
        throw Error("The static exporter currently supports rigid local models.");
      if (!(o instanceof T.Mesh)) return;
      o.material = Array.isArray(o.material) ? o.material.map(mat) : mat(o.material);
      const g = o.geometry;
      if (
        g.attributes.uv &&
        !g.attributes.tangent &&
        g.index &&
        [o.material].flat().some((m) => m.normalMap)
      ) {
        if (!copyGeometry.has(g)) {
          const next = g.clone();
          next.computeTangents();
          copyGeometry.set(g, next);
        }
        o.geometry = copyGeometry.get(g)!;
      }
    });
    return group;
  };
  return {
    duplicate,
    dispose() {
      for (const m of copies.values()) m.dispose();
      for (const g of copyGeometry.values()) g.dispose();
    },
  };
}

function vegetation(v: Viewport) {
  const g = new T.Group();
  g.name = "Natural cover";
  const snow = v.doc.stage.climate.snow;
  const matrix = new T.Matrix4();
  for (const instance of v.cover?.group.children ?? []) {
    if (!(instance instanceof T.InstancedMesh)) continue;
    // Share accessor buffers across nodes instead of emitting
    // EXT_mesh_gpu_instancing, which offline renderers can ignore.
    const name = instance.material.name;
    const mat = new T.MeshStandardMaterial({
      name,
      color: 0xffffff,
      side: instance.material.side,
      roughness: 0.96,
    });
    // Use a shared albedo map for offline renderers that skip vertex colours.
    const geo = new T.BufferGeometry();
    for (const key of ["position", "normal"]) geo.setAttribute(key, instance.geometry.attributes[key]);
    const col = instance.geometry.getAttribute("color").clone();
    const light = name === "Fir" ? 0.72 : name === "Tuft" ? 0.42 : 1;
    const tint = new T.Color(0.59, 0.674, 0.775);
    for (let k = 0; k < col.count; k++) {
      const h = geo.attributes.position.getY(k),
        up = geo.attributes.normal.getY(k);
      const frost = T.MathUtils.smoothstep(up + 0.72 * snow - 0.365 + 0.26 * h, 0.72, 1.218);
      const rgb = new T.Color().fromBufferAttribute(col, k).lerp(tint, snow * frost * light);
      col.setXYZ(k, rgb.r, rgb.g, rgb.b);
    }
    const atlas = coverAtlas(col, instance.name);
    mat.map = atlas.map;
    geo.setAttribute("uv", atlas.uv);
    for (let i = 0; i < instance.count; i++) {
      instance.getMatrixAt(i, matrix);
      const m = new T.Mesh(geo, mat);
      m.name = instance.name + " " + i;
      matrix.decompose(m.position, m.quaternion, m.scale);
      g.add(m);
    }
  }
  return g;
}
function viewpoints(views: View[]) {
  const g = new T.Group();
  g.name = "Viewpoints";
  for (const p of views) {
    const cam = new T.PerspectiveCamera(p.fov, 16 / 9, 0.06, 6000);
    cam.name = p.label;
    cam.position.set(...p.eye);
    cam.lookAt(...p.target);
    g.add(cam);
  }
  return g;
}
export async function exportScene(
  v: Viewport,
  recipe: Environment,
  pack: boolean,
  progress: (s: string) => void,
  split = false,
) {
  if (!v.stats().ready) throw Error("Load all the models before exporting.");
  await Promise.all(v.materials.jobs);
  const reads = new TextureReadback(v.gfx, v.small);
  try {
    return await assemble(v, recipe, pack, progress, split, reads);
  } finally {
    await reads.dispose();
  }
}
async function assemble(
  v: Viewport,
  recipe: Environment,
  pack: boolean,
  progress: (s: string) => void,
  split: boolean,
  reads: TextureReadback,
) {
  const doc = copy(recipe);
  const clock = v.time;
  const sky = pack ? bakeSky(v.gfx, v.sky, v.cam.position, reads, v.small ? 1024 : 2048) : null;
  const pose = v.current("Current", true);
  const liveCamera = v.cam.clone();
  const root = new T.Scene();
  root.name = doc.title;
  const clean = sceneCopy(v);
  const n = v.small ? 1536 : 3072;
  const terrain = sampleTerrain(v, n, reads);
  const horizon = new T.Mesh(v.distant!.geometry, new T.MeshStandardMaterial({
    name: "Range",
    color: new T.Color(0x716860).lerp(new T.Color(0xaebec7), doc.stage.climate.snow),
    roughness: 1,
    side: T.DoubleSide,
  }));
  horizon.name = "Surrounding range";
  const plants = vegetation(v);
  const objects = new T.Group();
  objects.name = "Placed objects";
  const riders = new Set(pack && split ? doc.stage.objects.filter((p) => p.ride).map((p) => p.id) : []);
  const separate = riders.size > 0;
  const actors = new T.Scene();
  actors.name = "Route models";
  const activeCut =
    v.journey.driving && v.journey.seat === "cab" && v.journey.who?.cfg.ride?.aperture
      ? v.journey.who.cfg.id
      : undefined;
  const clipped = new Set<T.BufferGeometry>();
  const deposits = new Deposits(v.gfx, v.small, reads);
  const poses = doc.stage.objects.map((p) => {
    const model = v.models.active.get(p.id)!;
    const group = clean.duplicate(model.group);
    deposits.finish(group, doc.stage.climate, model.finish.weight);
    if (p.id === activeCut && p.ride?.aperture) {
      cutCopy(group, windowPlanes(p.ride), clipped);
      if (p.ride.aperture.lining && v.aperture.mount.children[0]) {
        // This proxy is a tiny five-sided light trap. Store the live sky's
        // diffuse bounce as a lightmap term on the lining alone. A point
        // source centimetres from the eye produced noisy specular hits.
        const lining = clean.duplicate(v.aperture.mount.children[0]);
        const hemi = v.sky.hemi;
        const bounce = hemi.color
          .clone()
          .lerp(hemi.groundColor, 0.5)
          .multiplyScalar(hemi.intensity / Math.PI);
        lining.traverse((o) => {
          if (o instanceof T.Mesh)
            for (const m of [o.material].flat())
              if (m instanceof T.MeshStandardMaterial) m.emissive.copy(m.color).multiply(bounce);
        });
        group.add(lining);
      }
    }
    group.userData = { blueDraftPlacementId: p.id };
    const movable = riders.has(p.id);
    if (movable) actors.add(group);
    else objects.add(group);
    p.revision = model.revision;
    // The offset and axle transforms are needed for exact replacement
    // with the local animated master, even for centre-fitted sources.
    return {
      id: p.id,
      name: p.label,
      file: movable ? "actors.glb" : "site.glb",
      motion: describeMotion(model),
      sourceOffset: model.mesh.position.toArray(),
      pivots: model.axles.map((a) => ({
        name: a.pivot.name,
        translation: a.pivot.position.toArray(),
        rotation: a.pivot.quaternion.toArray(),
      })),
      translation: model.position,
      rotation: model.group.quaternion.toArray(),
      scale: model.cfg.scale,
      station: model.cfg.ride ? model.rideAt : undefined,
      pose: model.active ? model.progress : undefined,
    };
  });
  const activeLights: Light[] = v.lamps.sources
    .filter((l) => l.power > 0)
    .map((s) => ({
      slot: s.slot,
      mount: s.mount,
      at: s.at.toArray() as V3,
      power: s.power,
      radius: s.custom ? 0.13 : 0.19,
      temp: s.custom ? ((s.colour & 255) < 98 ? 1930 : s.colour >> 16 > 220 ? 4120 : 7340) : 7430,
      color: s.colour,
      reach: s.distance,
    }));
  if (v.lamps.enabled && v.journey.who)
    for (const [i, a] of v.lamps.moving.entries()) {
      if (a.intensity > 0)
        activeLights.unshift({
          slot: v.lamps.moving.length - i,
          mount: v.journey.who.cfg.id,
          at: a.position.toArray() as V3,
          power: a.intensity,
          radius: 0.14,
          temp: 4380,
          color: a.color.getHex(),
          reach: a.distance,
          aim: a.target.position.toArray() as V3,
          angle: a.angle,
          penumbra: a.penumbra,
        });
    }

  const lights = new T.Group();
  lights.name = "Practical lighting";
  for (const l of activeLights) {
    const color = l.color ?? (l.temp > 6000 ? 0xd5eaff : 0xffdfb3),
      range = l.reach ?? (l.radius > 0.15 ? 11 : 26);
    const point = l.aim
      ? new T.SpotLight(color, l.power, range, l.angle, l.penumbra, 2)
      : new T.PointLight(color, l.power, range, 2);
    point.name = "Practical " + l.slot;
    point.position.set(...l.at);
    // Keep standard SI intensities and local -Z for glTF viewers. The
    // optional renderer fields convert point power and physical radius.
    point.userData = {
      blueDraftLightId: lightId(l.slot),
      jolteon_light_radius: l.radius,
      jolteon_light_power: rendererPower(l.power),
    };
    if (point instanceof T.SpotLight && l.aim) {
      point.quaternion.setFromUnitVectors(
        new T.Vector3(0, 0, -1),
        new T.Vector3(...l.aim).sub(point.position).normalize(),
      );
      point.target.position.set(0, 0, -1);
      point.add(point.target);
    }
    if (l.mount) point.userData.blueDraftMount = l.mount;
    if (l.mount && riders.has(l.mount)) actors.add(point);
    else lights.add(point);
  }
  objects.userData = { blueDraftLayer: "placements" };
  terrain.userData = { blueDraftLayer: "ground" };
  plants.userData = { blueDraftLayer: "cover" };
  root.add(
    terrain,
    horizon,
    plants,
    clean.duplicate(v.sections),
    clean.duplicate(v.extras),
    objects,
    lights,
    viewpoints([pose, ...doc.stage.views]),
  );
  if (v.sky.water.visible) root.add(clean.duplicate(v.sky.water));
  root.updateMatrixWorld(true);
  progress("Packing scene geometry");
  const routeCheck = v.journey.inspect();
  const routes = v.field!.routes.map((r, i) => ({
    id: doc.paths[i].id,
    length: r.length,
    samples: Array.from({ length: r.line.length / 7 }, (_, j) => Array.from(r.line.slice(j * 7, j * 7 + 7))),
  }));
  async function encode(scene: T.Scene) {
    const data = await new GLTFExporter().parseAsync(scene, {
      binary: true,
      trs: true,
      onlyVisible: true,
      includeCustomExtensions: false,
      maxTextureSize: 8192,
    });
    if (!(data instanceof ArrayBuffer) || new DataView(data).getUint32(0, true) !== 0x46546c67)
      throw Error("GLB creation failed.");
    return data;
  }
  try {
    await deposits.bakeAll();
    await reads.finish();
    const dome = sky?.();
    const data = await encode(root);
    if (!pack) return new Blob([data], { type: "model/gltf-binary" });
    const extras: Record<string, Uint8Array> = {};
    if (separate) {
      actors.updateMatrixWorld(true);
      progress("Packing route models");
      extras["actors-mask.png"] = await coverage(v.gfx, actors, liveCamera);
      extras["check-actors.ndjson"] = strToU8(actorCheck(pose));
      extras["actors.glb"] = new Uint8Array(await encode(actors));
      const fixed = activeLights.filter((l) => !l.mount || !riders.has(l.mount));
      extras["empty.jolt"] = strToU8(renderSource(doc, pose, fixed, !!dome));
      extras["empty-preview.jolt"] = strToU8(renderSource(doc, pose, fixed, !!dome, true));
    }
    progress("Writing render package");
    const manifest = {
      version: 1,
      units: "m",
      weatherSeconds: clock,
      surfaceBake: deposits.report,
      sky: dome ? "sky.hdr" : undefined,
      routeCheck,
      motionVersion: 1,
      viewingCut: activeCut,
      up: "+Y",
      north: "-Z",
      title: doc.title,
      poses,
      camera: pose,
      lights: activeLights.map((l) => ({
        ...l,
        id: lightId(l.slot),
        file: l.mount && riders.has(l.mount) ? "actors.glb" : "site.glb",
      })),
      routes,
      layers: separate ? ["site.glb", "actors.glb"] : ["site.glb"],
    };
    const out = zipSync(
      {
        ...extras,
        "site.glb": new Uint8Array(data),
        ...(dome ? { "sky.hdr": dome } : {}),
        "view.jolt": strToU8(renderSource(doc, pose, activeLights, !!dome, false, separate)),
        "preview.jolt": strToU8(renderSource(doc, pose, activeLights, !!dome, true, separate)),
        "environment.bdenv.json": strToU8(encodeDocument(doc)),
        "placement.json": strToU8(JSON.stringify(manifest, null, 2)),
        "LICENSE-hypbr.txt": strToU8(materialNotice),
        "README.md": strToU8(
          [
            "# " + doc.title,
            "",
            separate
              ? "Open site.glb for the location alone. Add actors.glb at the same origin for the route models and their lights at the exported pose. The two layers are static. Use empty-preview.jolt or empty.jolt for the clean location. The usual scripts include both layers. The 1080p actors-mask.png records isolated mesh coverage before encoding, ignoring transparency and the location. Run `jolteon batch-worker --backend gpu < check-actors.ndjson` here to produce actors-jolteon.png for a pixel comparison. The studio preview isolates geometry, so use view.jolt for scene lighting."
              : "Open site.glb for the self-contained, static set at the exported pose.",
            "Coordinates are right-handed metres with Y up and north along −Z. The first camera matches the viewport in 16:9. Each pose names its GLB and any local source offset and current axle transforms. Lights with extras.blueDraftMount are in world space and refer to a model by ID. Match each light by extras.blueDraftLightId to lights[].id and the Jolteon pass ID. Order can differ between the two layers.",
            ...(activeCut
              ? [
                  "Exported from a mounted view. This copy includes the selected viewing aperture. Export in Orbit to keep all exterior surfaces.",
                ]
              : []),
            "The routeCheck entry in placement.json samples the current doors, model bounds and corridor clearances in metres along the road. Foliage is decorative. Use these results for staging only.",
            "Run `jolteon eval preview.jolt --backend gpu --out preview.png` to check framing, then `jolteon eval view.jolt --backend gpu --out frame.png` for the 1080p path trace.",
            "Each placed model has a root node with extras.blueDraftPlacementId. Match it to an id in placement.json and environment.bdenv.json. Transforms use metres and glTF quaternions in XYZW order.",
            "Use view.jolt from this directory for a separate Jolteon lighting pass. The renderer uses Z up. sky.hdr contains the scene sky at export time. Wetness and deposits are baked to compatible UV maps. placement.json lists surfaceBake totals. Other materials use a wet finish approximation. The window lining uses baked hemisphere light. Local mist, animated glass, precipitation and plant motion remain in Bluedraft.",
            "Open environment.bdenv.json from the Environments page in the original local library to edit the scene. It uses project references. The current travel station and preview poses are recorded separately in placement.json.",
            "Route samples are [x, y, z, horizontal distance, tangent x, tangent z, grade].",
            "Terrain and site textures use materials from hypbr by wrong-nebula. See LICENSE-hypbr.txt. The notice covers those textures. Each referenced project keeps its own rights and licence.",
          ].join("\n\n"),
        ),
      },
      { level: 0 },
    );
    return new Blob([out.buffer as ArrayBuffer], { type: "application/zip" });
  } finally {
    for (const g of clipped) g.dispose();
    deposits.dispose();
    clean.dispose();
    horizon.material.dispose();
    terrain.material.normalMap?.dispose();
    terrain.material.map?.dispose();
    terrain.material.metalnessMap?.dispose();
    terrain.material.dispose();
    terrain.geometry.dispose();
    const resources = new Set<T.MeshStandardMaterial>();
    const prototypes = new Set<T.BufferGeometry>();
    for (const o of plants.children)
      if (o instanceof T.Mesh) {
        resources.add(o.material);
        prototypes.add(o.geometry);
      }
    for (const m of resources) {
      m.map?.dispose();
      m.dispose();
    }
    for (const g of prototypes) g.dispose();
  }
}
