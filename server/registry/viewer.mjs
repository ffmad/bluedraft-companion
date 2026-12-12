import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

async function run() {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;

  document.body.prepend(renderer.domElement);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(34, 1, 0.001, 1000);
  const environment = new RoomEnvironment(),
    pmrem = new T.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(environment, 0.045).texture;
  scene.environmentIntensity = 0.53;
  environment.dispose();
  pmrem.dispose();
  const controls = new OrbitControls(camera, renderer.domElement);
  const raw = document.getElementById("model");
  const buf = Uint8Array.from(atob(raw.textContent), (ch) => ch.charCodeAt(0));
  raw.remove();
  const manager = new T.LoadingManager();
  manager.setURLModifier((url) => {
    if (!url.startsWith("blob:")) throw Error("External assets disabled");
    return url;
  });
  const { scene: root } = await new GLTFLoader(manager).parseAsync(buf.buffer, "");
  scene.add(root);
  root.traverse((o) => {
    if (o.isMesh) o.castShadow = o.receiveShadow = true;
  });
  const assets = root.children.filter((n) => n.userData.bluedraft);
  const room = new T.Box3().setFromObject(root, true);
  const span = room.getSize(new T.Vector3()).length();
  const center = room.getCenter(new T.Vector3());
  const sun = new T.DirectionalLight(0xffe9c6, 3.0);
  sun.target.position.copy(center);
  sun.position.set(0.85, 0.93, 0.52).multiplyScalar(span).add(center);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {
    near: span * 0.2,
    far: span * 3,
    left: -span * 0.55,
    right: span * 0.55,
    top: span * 0.55,
    bottom: -span * 0.55,
  });
  sun.shadow.normalBias = span * 0.00055;
  sun.shadow.bias = -0.00013;
  scene.add(sun, sun.target, new T.HemisphereLight(0xfffdf5, 0xfde8d5, 0.5));
  const floor = new T.Mesh(new T.PlaneGeometry(span * 8, span * 8), new T.ShadowMaterial({ opacity: 0.16 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(center.x, room.min.y - span * 0.001, center.z);
  floor.receiveShadow = true;
  scene.add(floor);
  camera.near = span / 550;
  camera.far = span * 32;
  controls.minDistance = span / 2000;
  controls.maxDistance = span * 6;
  renderer.shadowMap.needsUpdate = true;
  function draw() {
    camera.near = Math.max(span / 20000, controls.getDistance() / 120);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }
  function resize() {
    renderer.setSize(innerWidth, innerHeight);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    draw();
  }
  resize();
  addEventListener("resize", resize);
  controls.addEventListener("change", draw);
  let active;
  const nav = document.querySelector("nav");
  function view(label, nodes, direction, key) {
    const b = new T.Box3();
    for (const n of nodes) b.expandByObject(n, true);
    const button = document.createElement("button");
    button.textContent = label;
    button.addEventListener("click", () => {
      active?.setAttribute("aria-pressed", "false");
      document.body.dataset.detail = String(key !== "room");
      active = button;
      button.setAttribute("aria-pressed", "true");
      const dir = new T.Vector3(...direction).normalize();
      const target = b.getCenter(new T.Vector3());
      const size = b.getSize(new T.Vector3());
      const right = new T.Vector3().crossVectors(camera.up, dir).normalize();
      const up = new T.Vector3().crossVectors(dir, right);
      const f = Math.tan(T.MathUtils.degToRad(camera.fov / 2));
      let distance = 0;
      for (const x of [-0.5, 0.5])
        for (const y of [-0.5, 0.5])
          for (const z of [-0.5, 0.5]) {
            const v = new T.Vector3(x, y, z).multiply(size);
            distance = Math.max(
              distance,
              v.dot(dir) +
                Math.max(
                  Math.abs(v.dot(up)) / (f * 0.76),
                  Math.abs(v.dot(right)) / (f * camera.aspect * 0.87),
                ),
            );
          }
      if (key === "room") target.y -= size.y * 0.045;
      camera.position.copy(target).addScaledVector(dir, distance);
      controls.target.copy(target);
      controls.update();
      draw();
      document.getElementById("source").textContent =
        key === "room"
          ? root.children.length + " parts  /  " + assets.length + " linked models"
          : nodes
              .map((n) => "@" + n.userData.bluedraft.creator + " / " + n.userData.bluedraft.slug)
              .join("    ·    ");
    });
    nav.appendChild(button);
    if (key === "room" || location.hash === "#" + key) button.click();
  }
  view("Overview", [root], [0.68, 0.65, 1], "room");
  if (assets.length > 1) view("Collection", assets, [0.3, 0.54, 1], "collection");
  for (const n of assets.slice(0, 16)) view(n.name.replaceAll(/[-_]/g, " "), [n], [0.48, 0.33, 1], n.name);
  document.body.dataset.loaded = "yes";
}
run().catch((e) => {
  document.getElementById("source").textContent = e.message;
  console.error(e);
});
