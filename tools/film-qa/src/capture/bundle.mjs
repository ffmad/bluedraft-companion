import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
export const pinnedLens = 'af9992b446827514eb5980156fd5f5973955b181af5b4163225ad7e41297c39c';
export const digest = (x) => createHash('sha256').update(x).digest('hex');
export const here = fileURLToPath(new URL('.', import.meta.url));
export function adapt(source) {
  if (digest(source) !== pinnedLens)
    throw Error(
      'Companion lens changed. Review its exposure pipeline before using the offline adapter. Use --native to run the unmodified path.',
    );
  const edits = [
    [
      'const integrate = new THREE.NodeMaterial();',
      'const bdOptical = globalThis.__optical; bdOptical.device=renderer.backend.device; const amount=uniform(1/3); const precise=accurate(renderer,sceneBuffer,accumulation,quad,clipQuad,camera,amount); const integrate = new THREE.NodeMaterial();',
    ],
    ['integrateSource.sample(screenUV).rgb.mul(1 / 3)', 'integrateSource.sample(screenUV).rgb.mul(amount)'],
    ['return vec4(rgb, 1 / 3);', 'return vec4(rgb, amount);'],
    [
      'renderer.render(scene, eye);',
      'amount.value=bdOptical.weight;renderRay(renderer,scene,eye,bdOptical,focus,sceneBuffer.width,sceneBuffer.height,unitsPerMetre);',
    ],
    [
      'renderer.setRenderTarget(accumulation);',
      'if(bdOptical.samples>3){precise.render(sample);}else{renderer.setRenderTarget(accumulation);',
    ],
    ['if (sample !== 2) return;', '} if (sample !== 2) return;'],
    ['integrate.dispose();', 'precise.dispose();integrate.dispose();'],
    ['eye.far, focus, aperture);', 'eye.far, focus, bdOptical.iris > 0 ? 0 : aperture);'],
  ];
  for (const [a, b] of edits) {
    if (source.split(a).length !== 2) throw Error('Ambiguous offline substitution in lens');
    source = source.replace(a, () => b);
  }
  return 'import {renderRay} from "bd-optics";import {accurate} from "bd-accurate";\n' + source;
}
export async function bundle(root, native) {
  const require = createRequire(join(root, 'package.json'));
  const esbuild = require('esbuild');
  const lens = join(root, 'src/creation/lens.ts');
  const original = await readFile(lens, 'utf8');
  const adapted = native ? original : adapt(original);
  let used = 0;
  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [join(here, 'bridge.mjs')],
    bundle: true,
    platform: 'browser',
    write: false,
    format: 'iife',
    metafile: true,
    logLevel: 'silent',
    target: 'chrome125',
    minify: false,
    legalComments: 'none',
    nodePaths: [join(root, 'node_modules')],
    alias: {
      'bd-titles': join(root, 'src/creation/titles.ts'),
      'bd-accurate': join(here, 'precision.mjs'),
      'bd-optics': join(here, 'optics.mjs'),
      'bd-scene': join(root, 'src/creation/scene.ts'),
      'bd-score': join(root, 'src/creation/score.ts'),
      'bd-look': join(root, 'packages/design-brain/shaders.mjs'),
    },
    plugins: native
      ? []
      : [
          {
            name: 'private-optics',
            setup(b) {
              b.onLoad({ filter: /[\\/]creation[\\/]lens\.ts$/ }, ({ path }) => {
                if (resolve(path) !== lens) throw Error('Unexpected lens source');
                used++;
                return { contents: adapted, loader: 'ts', resolveDir: join(root, 'src/creation') };
              });
            },
          },
        ],
  });
  if (!native && used !== 1) throw Error('The optical adapter needs exactly one live lens module');
  const js = result.outputFiles[0].text;
  return {
    js,
    receipt: {
      esbuild: esbuild.version,
      original_lens_sha256: digest(original),
      bundled_lens_sha256: digest(adapted),
      bundle_sha256: digest(js),
      modules: Object.keys(result.metafile.inputs).length,
      warnings: result.warnings.map((w) => w.text),
    },
  };
}
