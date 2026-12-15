// Off-axis ray bundle. Eye translation is in the camera frame. The principal
// point correction converges all views at the chosen plane. Jitter is in pixels.
export function shear(step, p00, p11, width, height, unitsPerMetre, focus) {
  if (!(focus > 0 && width > 0 && height > 0 && unitsPerMetre > 0))
    throw Error('Invalid focus or lens dimensions');
  const x = step.ax * 0.001 * unitsPerMetre,
    y = step.ay * 0.001 * unitsPerMetre;
  return {
    x,
    y,
    sx: (-p00 * x) / focus - (2 * step.dx) / width,
    sy: (-p11 * y) / focus - (2 * step.dy) / height,
  };
}
export function renderRay(renderer, scene, eye, settings, focus, w, h, units) {
  const f = settings.step;
  if (!f || !(f.dx || f.dy || f.ax || f.ay)) {
    renderer.render(scene, eye);
    return;
  }
  const proj = eye.projectionMatrix,
    inv = eye.projectionMatrixInverse;
  const e = proj.elements;
  const k = shear(f, e[0], e[5], w, h, units, focus);
  const before = eye.position.clone(),
    p = proj.clone(),
    q = inv.clone();
  try {
    eye.translateX(k.x);
    eye.translateY(k.y);
    e[8] += k.sx;
    e[9] += k.sy;
    inv.copy(proj).invert();
    eye.updateMatrixWorld(true);
    renderer.render(scene, eye);
  } finally {
    eye.position.copy(before);
    proj.copy(p);
    inv.copy(q);
    eye.updateMatrixWorld(true);
  }
}
