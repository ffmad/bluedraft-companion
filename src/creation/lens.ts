import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  Loop,
  abs,
  clamp,
  cross,
  dot,
  float,
  floor,
  fract,
  int,
  inversesqrt,
  max,
  mix,
  neutralToneMapping,
  perspectiveDepthToViewZ,
  positionLocal,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  screenUV,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";

/** One linear HDR WebGPU scene resolve. Filter and focus in scene light, then
 * tone-map and encode sRGB exactly once on the display buffer. */
export function lens(renderer: THREE.WebGPURenderer, compact: boolean) {
  const type = THREE.HalfFloatType;
  const sceneBuffer = new THREE.RenderTarget(1, 1, {
    type,
    depthBuffer: true,
    samples: compact ? 0 : 4,
  });
  sceneBuffer.depthTexture = new THREE.DepthTexture(1, 1);

  const accumulation = new THREE.RenderTarget(1, 1, { type, depthBuffer: false });
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.PlaneGeometry(2, 2);
  const clipQuad = vec4(positionLocal.xy, 0.0, 1.0);

  // Dedicated 5-tap tent downsample material + uniform per mip stage so WebGPU
  // never aliases uniform buffers or texture bind groups across chained passes.
  const makeDownsample = (srcTex: THREE.Texture) => {
    const srcNode = texture(srcTex);
    const stepPx = uniform(new THREE.Vector2(1, 1));
    const mat = new THREE.NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.vertexNode = clipQuad;
    mat.fragmentNode = Fn(() => {
      const coord = screenUV;
      const d = stepPx;
      const c = srcNode
        .sample(coord)
        .rgb.mul(4.0)
        .add(srcNode.sample(coord.add(d)).rgb)
        .add(srcNode.sample(coord.sub(d)).rgb)
        .add(srcNode.sample(coord.add(vec2(d.x, d.y.negate()))).rgb)
        .add(srcNode.sample(coord.add(vec2(d.x.negate(), d.y))).rgb);
      return vec4(c.mul(0.125), 1.0);
    })();
    const mesh = new THREE.Mesh(quad, mat);
    mesh.frustumCulled = false;
    return { srcNode, stepPx, mat, mesh };
  };

  const chain: {
    scale: number;
    fbo: THREE.RenderTarget;
    pass: ReturnType<typeof makeDownsample>;
    passAccum?: ReturnType<typeof makeDownsample>;
  }[] = [];
  for (const scale of [2, 4, 8, 16, 32]) {
    const fbo = new THREE.RenderTarget(1, 1, { type, depthBuffer: false });
    const prevTex = chain.length === 0 ? sceneBuffer.texture : chain[chain.length - 1].fbo.texture;
    const pass = makeDownsample(prevTex);
    const passAccum = chain.length === 0 ? makeDownsample(accumulation.texture) : undefined;
    chain.push({ scale, fbo, pass, passAccum });
  }

  // 3-sample linear HDR shutter accumulation pass.
  const integrateSource = texture(sceneBuffer.texture);
  const integrate = new THREE.NodeMaterial();
  integrate.depthTest = false;
  integrate.depthWrite = false;
  integrate.transparent = true;
  integrate.blending = THREE.CustomBlending;
  integrate.blendEquation = THREE.AddEquation;
  integrate.blendSrc = THREE.OneFactor;
  integrate.blendDst = THREE.OneFactor;
  integrate.vertexNode = clipQuad;
  integrate.fragmentNode = Fn(() => {
    const rgb = integrateSource.sample(screenUV).rgb.mul(1 / 3);
    return vec4(rgb, 1 / 3);
  })();
  const integrateMesh = new THREE.Mesh(quad, integrate);
  integrateMesh.frustumCulled = false;

  // Optical develop pass: horizon AO, CoC DOF, dual-band HDR bloom, vignette,
  // Neutral tone mapping, sRGB OETF, contrast lift, and 1-LSB film dither.
  const midTex = texture(chain[0].fbo.texture);
  const lowTex = texture(chain[2].fbo.texture);
  const wideTex = texture(chain[4].fbo.texture);
  const depthTex = texture(sceneBuffer.depthTexture);

  const uLens = uniform(new THREE.Vector4(0.1, 100, 10, 0));
  const uResolution = uniform(new THREE.Vector2(1, 1));
  const uGain = uniform(1);
  // The workbench normalizes every model to a 10-unit envelope. Once a
  // physical set appears, restore a bounded metre-scale radius for contacts.
  const uRoom = uniform(0);
  const uReach = uniform(.5);
  const uExposure = uniform(1);
  const uTanHalf = uniform(0.25);
  const uPrincipal = uniform(new THREE.Vector2(0, 0));
  const taps = compact ? 6 : 12;

  const eyePosition = (coord: THREE.Node<"vec2">) => {
    const z = depthTex.sample(coord).r;
    const viewZ = perspectiveDepthToViewZ(z, uLens.x, uLens.y);
    const d = viewZ.negate();
    const aspect = uResolution.x.div(uResolution.y.max(1.0));
    // screenUV has y=0 at top (+1 NDC) and y=1 at bottom (-1 NDC) on WebGPU.
    const ndc = vec2(coord.x.mul(2.0).sub(1.0), float(1.0).sub(coord.y.mul(2.0))).add(uPrincipal);
    const xy = ndc.mul(uTanHalf).mul(vec2(aspect, 1.0)).mul(d);
    return vec3(xy, viewZ);
  };

  const makeGrade = (srcTex: THREE.Texture) => {
    const sourceNode = texture(srcTex);
    const mat = new THREE.NodeMaterial();
    mat.depthTest = false;
    mat.depthWrite = false;
    mat.toneMapped = false;
    mat.vertexNode = clipQuad;
    mat.fragmentNode = Fn(() => {
      const coord = screenUV;
      const base = sourceNode.sample(coord).rgb;
      const small = midTex.sample(coord).rgb;
      const blur = lowTex.sample(coord).rgb;
      const glow = wideTex.sample(coord).rgb;

      const world = eyePosition(coord).toVar();
      const distanceToCamera = world.z.negate().max(0.0001);
      const coc = clamp(uLens.w.mul(abs(distanceToCamera.sub(uLens.z))).div(distanceToCamera), 0.0, 1.0);
      const c = mix(base, mix(small, blur, coc.mul(coc).mul(0.67)), coc).toVar();

      // Horizon ambient occlusion in eye space with one-sided boundary derivatives.
      // In WebGPU screenUV, +X is right and -Y is up (+Y view space), so cross(dx, dy) faces +Z.
      const texel = vec2(1.0).div(uResolution.max(vec2(1.0)));
      const dx = eyePosition(coord.add(vec2(texel.x, 0.0)))
        .sub(world)
        .toVar();
      const dy = eyePosition(coord.sub(vec2(0.0, texel.y)))
        .sub(world)
        .toVar();
      const leftD = world.sub(eyePosition(coord.sub(vec2(texel.x, 0.0))));
      const botD = world.sub(eyePosition(coord.add(vec2(0.0, texel.y))));
      If(abs(leftD.z).lessThan(abs(dx.z)), () => {
        dx.assign(leftD);
      });
      If(abs(botD.z).lessThan(abs(dy.z)), () => {
        dy.assign(botD);
      });
      const rawN = cross(dx, dy);
      const n = rawN.mul(inversesqrt(max(dot(rawN, rawN), float(1e-18))));

      const pxScale = uResolution.y.mul(0.5).div(distanceToCamera.mul(uTanHalf).max(0.0001));
      // In a close-up a room-sized sample can span the entire object.
      // Match attenuation to the projected support so distant layers do
      // not imprint repeated offset silhouettes in grazing highlights.
      const extent = pxScale.mul(uReach);
      const macro = smoothstep(100, 330, extent).mul(uRoom);
      const reach = mix(uReach, float(33).div(pxScale.max(.0001)), macro);
      const radius = clamp(pxScale.mul(.62).mul(reach), 5.0, 72.0);
      // Reuse the fixed screen dither as a sub-sector rotation on macro
      // shots. The pattern is independent of time and sample order.
      const pxCoord = floor(coord.mul(uResolution));
      const noise = fract(float(52.982).mul(fract(dot(pxCoord, vec2(0.06711056, 0.00583715))))).sub(0.5);
      const phase = noise.mul(macro).mul(2 * Math.PI / taps);
      const sum = float(0.0).toVar();
      const axis = vec2(float(.989).sub(phase.mul(.148)),float(.148).add(phase.mul(.989))).normalize().toVar();
      const rotCos = float(compact ? 0.5 : 0.8660254);
      const rotSin = float(compact ? 0.8660254 : 0.5);

      Loop(int(taps), ({i}) => {
        const horizon = float(0.0).toVar();
        Loop(int(3), ({ i: j }) => {
          const fj = float(j);
          const len = float(1.25).add(fj.mul(fj).mul(0.15).add(fj.mul(0.05)).add(0.052).mul(radius));
          const along = fract(float(i).mul(0.618).add(noise.mul(.37))).sub(.5);
          const support = len.mul(float(1).add(macro.mul(along).mul(.42)));
          const sampleUv = coord.add(texel.mul(floor(axis.mul(support).add(0.5))));
          const diff = eyePosition(sampleUv).sub(world);
          const mag = dot(diff, diff);
          const bump = dot(diff, n).mul(inversesqrt(mag.add(0.000001)));
          const falloff = clamp(float(1.0).sub(mag.div(reach.mul(reach))), 0.0, 1.0);
          horizon.assign(max(horizon, bump.sub(0.042).mul(falloff)));
        });
        sum.addAssign(horizon);
        const nx = axis.x.mul(rotCos).sub(axis.y.mul(rotSin));
        const ny = axis.x.mul(rotSin).add(axis.y.mul(rotCos));
        axis.assign(vec2(nx, ny));
      });

      const ao = clamp(float(1).sub(sum.mul(uRoom.mul(.72).add(1.85).sub(macro.mul(.90)).div(taps))), float(.36).sub(uRoom.mul(.07)), 1.0);
      const basePeak = max(base.r, max(base.g, base.b));
      c.mulAssign(mix(ao, float(1.0), max(coc.mul(float(.76).sub(uRoom.mul(.32))), smoothstep(1.0, 3.0, basePeak))));

      const bloom = max(blur.sub(0.29), vec3(0.0))
        .mul(0.078)
        .add(max(glow.sub(0.16), vec3(0.0)).mul(0.13));
      c.addAssign(bloom.add(glow.mul(0.04)));

      const edge = abs(coord.mul(2.0).sub(1.0));
      c.mulAssign(uGain.mul(float(1.0).sub(dot(edge, edge).mul(0.24))));

      // Single Neutral tone map + sRGB contrast lift & 1-LSB dither.
      // Grade renders with renderer.toneMapping temporarily NoToneMapping so
      // Neutral runs once and WebGPURenderer performs the single swapchain sRGB OETF.
      const mapped = neutralToneMapping(c.max(vec3(0.0)), uExposure) as unknown as THREE.Node<"vec3">;
      const srgb = sRGBTransferOETF(mapped.max(vec3(0.0))) as unknown as THREE.Node<"vec3">;
      const gradedSrgb = clamp(srgb.sub(0.24).mul(1.05).add(0.24).add(noise.mul(0.009)), 0.0, 1.0);
      const linearOut = sRGBTransferEOTF(gradedSrgb) as unknown as THREE.Node<"vec3">;
      return vec4(linearOut, 1.0);
    })();
    const mesh = new THREE.Mesh(quad, mat);
    mesh.frustumCulled = false;
    return { mat, mesh };
  };

  const gradeDirect = makeGrade(sceneBuffer.texture);
  const gradeAccum = makeGrade(accumulation.texture);
  renderer.toneMapping = THREE.NeutralToneMapping;

  return {
    resize(w: number, h: number) {
      const rw = Math.max(1, w);
      const rh = Math.max(1, h);
      sceneBuffer.setSize(rw, rh);
      uResolution.value.set(rw, rh);
      for (const { scale, fbo } of chain) {
        fbo.setSize(Math.max(1, Math.ceil(rw / scale)), Math.max(1, Math.ceil(rh / scale)));
      }
    },
    render(
      scene: THREE.Scene,
      eye: THREE.PerspectiveCamera,
      focus: number,
      aperture: number,
      gain: number,
      sample = -1,
      room = 0,
      unitsPerMetre = 1,
    ) {
      uRoom.value = room;
      uReach.value = THREE.MathUtils.lerp(.5, THREE.MathUtils.clamp(.24*unitsPerMetre,.5,3),room);
      renderer.setRenderTarget(sceneBuffer);
      renderer.render(scene, eye);
      let input = sceneBuffer;
      const useAccum = sample !== -1;
      if (useAccum) {
        // Accumulate linear scene light before lens effects and the display
        // transform. The centre sample runs last and supplies true depth.
        if (accumulation.width !== sceneBuffer.width || accumulation.height !== sceneBuffer.height) {
          accumulation.setSize(sceneBuffer.width, sceneBuffer.height);
        }
        renderer.setRenderTarget(accumulation);
        renderer.autoClear = sample === 0;
        renderer.render(integrateMesh, camera);
        renderer.autoClear = true;
        if (sample !== 2) return;
        input = accumulation;
      }
      for (let i = 0; i < chain.length; i++) {
        const stage = chain[i];
        const pass = i === 0 && useAccum && stage.passAccum ? stage.passAccum : stage.pass;
        pass.stepPx.value.set(1 / Math.max(1, input.width), 1 / Math.max(1, input.height));
        renderer.setRenderTarget(stage.fbo);
        renderer.render(pass.mesh, camera);
        input = stage.fbo;
      }
      uLens.value.set(eye.near, eye.far, focus, aperture);
      uPrincipal.value.set(eye.projectionMatrix.elements[8], eye.projectionMatrix.elements[9]);
      uGain.value = gain;
      uExposure.value = renderer.toneMappingExposure;
      uTanHalf.value = Math.tan((0.5 * eye.fov * Math.PI) / 180);
      renderer.setRenderTarget(null);
      const prevTone = renderer.toneMapping;
      renderer.toneMapping = THREE.NoToneMapping;
      try {
        renderer.render(useAccum ? gradeAccum.mesh : gradeDirect.mesh, camera);
      } finally {
        renderer.toneMapping = prevTone;
      }
    },
    dispose() {
      integrate.dispose();
      accumulation.dispose();
      sceneBuffer.dispose();
      for (const stage of chain) {
        stage.fbo.dispose();
        stage.pass.mat.dispose();
        stage.passAccum?.mat.dispose();
      }
      quad.dispose();
      gradeDirect.mat.dispose();
      gradeAccum.mat.dispose();
    },
  };
}
