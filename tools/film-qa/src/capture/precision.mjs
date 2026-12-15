import * as THREE from 'three/webgpu';
import { Fn, vec4, textureLoad, screenCoordinate } from 'three/tsl';

// Long runs of additive blending into rgba16float gradually lose small
// contributions. Store unweighted sums in two nonblended rgba32float targets.
// Local integer reads work without linear float filtering. Only the final
// average enters the built-in lens' original half-float target.
export function accurate(renderer, source, dest, quad, clip, camera, amount) {
  const buffers = [0, 1].map(
    () =>
      new THREE.RenderTarget(1, 1, {
        type: THREE.FloatType,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        generateMipmaps: false,
      }),
  );
  function quadPass(prev, final = false) {
    const mat = new THREE.NodeMaterial();
    mat.depthWrite = false;
    mat.depthTest = false;
    mat.toneMapped = false;
    mat.blending = THREE.NoBlending;
    mat.vertexNode = clip;
    mat.fragmentNode = Fn(() => {
      const rgb = textureLoad(source.texture, screenCoordinate).rgb;
      const sum = prev ? rgb.add(textureLoad(prev.texture, screenCoordinate).rgb) : rgb;
      return vec4(final ? sum.mul(amount) : sum, 1);
    })();
    const mesh = new THREE.Mesh(quad, mat);
    mesh.frustumCulled = false;
    return mesh;
  }
  const initial = quadPass(null),
    between = buffers.map((b) => quadPass(b)),
    finish = buffers.map((b) => quadPass(b, true));
  let sourceIndex = -1;
  return {
    render(sample) {
      if (sample === 0) {
        for (const b of buffers) b.setSize(source.width, source.height);
        sourceIndex = -1;
      } else if (sourceIndex < 0) throw Error('Missing first HDR sample');
      const last = sample === 2,
        next = sourceIndex === 0 ? 1 : 0;
      const mesh = sourceIndex < 0 ? initial : (last ? finish : between)[sourceIndex];
      renderer.setRenderTarget(last ? dest : buffers[next]);
      renderer.render(mesh, camera);
      sourceIndex = last ? -1 : next;
    },
    dispose() {
      for (const m of [initial, ...between, ...finish]) m.material.dispose();
      for (const b of buffers) b.dispose();
    },
  };
}
