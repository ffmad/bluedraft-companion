import * as T from "three/webgpu";

// Rasterize the isolated route layer before GLB encoding. Use the live camera
// matrix and a single sample per pixel. This measures geometry coverage only.
export async function coverage(gfx: T.WebGPURenderer, actors: T.Scene, view: T.PerspectiveCamera) {
  const w = 1920,
    h = 1080;
  const cam = view.clone();
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  const previous = gfx.getRenderTarget(),
    bg = actors.background,
    original = actors.overrideMaterial;
  const target = new T.RenderTarget(w, h, { samples: 0, generateMipmaps: false });
  const solid = new T.MeshBasicMaterial({ color: 0xffffff, side: T.DoubleSide, toneMapped: false });
  let transfer: Promise<T.TypedArray>;
  try {
    actors.background = new T.Color(0);
    actors.overrideMaterial = solid;
    gfx.setRenderTarget(target);
    gfx.render(actors, cam);
    transfer = gfx.readRenderTargetPixelsAsync(target, 0, 0, w, h);
  } finally {
    gfx.setRenderTarget(previous);
    actors.overrideMaterial = original;
    actors.background = bg;
    target.dispose();
    solid.dispose();
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) throw Error("Could not encode route model mask.");
  const data = g.createImageData(w, h);
  const pixels = await transfer;
  if (!(pixels instanceof Uint8Array) || pixels.length !== data.data.length) throw Error("Invalid actor mask.");
  data.data.set(pixels);
  g.putImageData(data, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(Error("Could not save route model mask."))), "image/png"),
  );
  return new Uint8Array(await blob.arrayBuffer());
}
