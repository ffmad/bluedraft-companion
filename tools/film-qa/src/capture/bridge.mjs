import { titleFrame } from 'bd-titles';
import { openFilm } from 'bd-scene';
import { REVISION } from 'three/webgpu';
import { DURATION, exposure } from 'bd-score';
import { projectLook } from 'bd-look';
import { exposureAt } from './schedule.mjs';

const canvas = document.getElementById('target');
const controller = new AbortController();
let film;
let type, labels, screen;
const optical = { step: null, weight: 1 / 3, iris: 0, samples: 3 };
globalThis.__optical = optical;
let buffer,
  index = 0;
globalThis.allocate = (size) => {
  buffer = new Uint8Array(size);
  index = 0;
};
globalThis.accept = (b64) => {
  const s = atob(b64);
  for (let i = 0; i < s.length; i++) buffer[index++] = s.charCodeAt(i);
  return index;
};
const errors = [];
const check = () => {
  if (errors.length) throw Error(errors.slice(0, 3).join(' | '));
};
globalThis.setup = async ({ width, height, look, graphics = 'clean', presentation }) => {
  if (index !== buffer?.length) throw Error('Truncated upload');
  if (!isSecureContext || !navigator.gpu) throw Error('Launch on WebGPU-capable Chrome');
  const stamp = performance.now();
  film = await openFilm(canvas, buffer.buffer, controller.signal);
  buffer = null;
  if (presentation) film.setPresentation(presentation);
  type = graphics;
  if (type !== 'clean') {
    screen = document.createElement('canvas');
    labels = document.createElement('canvas');
    screen.width = labels.width = width;
    screen.height = labels.height = height;
  }
  if (look) {
    const parsed = projectLook(look);
    if (!parsed) throw Error('Use a valid version 1 look.bdlook.json');
    film.shaders.apply(parsed);
  }
  const loaded = performance.now();
  const device = optical.device;
  if (device) {
    device.addEventListener('uncapturederror', (ev) => {
      errors.push(ev.error.message);
    });
    device.lost.then((cause) => errors.push('Device lost ' + cause.message));
    if (width > device.limits.maxTextureDimension2D || height > device.limits.maxTextureDimension2D)
      throw Error('Texture limit exceeded');
  }
  await film.prime(controller.signal);
  if (device) await device.queue.onSubmittedWorkDone();
  film.resize(width, height);
  if (canvas.dataset.backend !== 'WebGPU' || film.backend !== 'WebGPU')
    throw Error('No active WebGPU renderer');
  check();
  const gpu = device?.adapterInfo;
  return {
    three: REVISION,
    backend: film.backend,
    adapter: gpu
      ? {
          vendor: gpu.vendor,
          architecture: gpu.architecture,
          device: gpu.device,
          description: gpu.description,
          fallback: gpu.isFallbackAdapter,
        }
      : undefined,
    ready: loaded - stamp,
    prime: performance.now() - loaded,
    presentation: film.presentation,
    graphics: type,
    context: film.context,
    storefront: film.hasRoom,
    emitter: film.hasVapor,
    info: film.info,
    cuts: film.cuts,
    board: [canvas.width, canvas.height],
  };
};
globalThis.capture = async (index, config) => {
  check();
  const start = performance.now();
  const t = index / config.fps;
  const steps = config.native
    ? exposure(t, film.cuts, config.fps).map((at) => ({ at }))
    : exposureAt(t, film.cuts, config, DURATION);
  if (config.native) film.renderForExport(t, config.fps);
  else {
    try {
      optical.weight = 1 / steps.length;
      optical.samples = steps.length;
      optical.iris = config.iris;
      for (let i = 0; i < steps.length; i++) {
        optical.step = steps[i];
        const which = steps.length === 1 ? -1 : i === 0 ? 0 : i === steps.length - 1 ? 2 : 1;
        film.render(steps[i].at, which);
        if (i % 4 === 3 && i < steps.length - 1) {
          await optical.device.queue.onSubmittedWorkDone();
          check();
        }
      }
    } finally {
      optical.step = null;
      optical.weight = 1 / 3;
      optical.iris = 0;
      optical.samples = 3;
    }
  }
  const submitted = performance.now();
  // Make a synchronous copy in the current frame before the swapchain retires.
  if (screen) {
    const painter = screen.getContext('2d', { alpha: false });
    titleFrame(labels, film, t, type);
    painter.drawImage(canvas, 0, 0);
    painter.drawImage(labels, 0, 0);
  }
  const b64 = (screen || canvas).toDataURL('image/png').split(',')[1];
  if (!b64) throw Error('No PNG was captured');
  if (optical.device) await optical.device.queue.onSubmittedWorkDone();
  check();
  const cam = film.camera;
  return {
    b64,
    seconds: t,
    samples: steps.length,
    first: Math.min(...steps.map((s) => s.at)),
    last: Math.max(...steps.map((s) => s.at)),
    cutProtected: config.samples > 1 && config.shutter > 0 && steps.every((s) => s.at === t),
    submit_ms: submitted - start,
    read_ms: performance.now() - submitted,
    position: cam.position.toArray(),
    quaternion: cam.quaternion.toArray(),
    fov: cam.fov,
  };
};
globalThis.retire = () => {
  check();
  film?.dispose(true);
  controller.abort();
};
