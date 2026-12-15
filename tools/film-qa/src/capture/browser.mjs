import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundle, digest, here } from './bundle.mjs';
export async function launch(root, source, plan, native, options = {}) {
  const { js, receipt } = await bundle(root, native);
  const { launchChromeCdp } = await import(pathToFileURL(join(root, 'server/verify-studio.mjs')).href);
  const tab = await launchChromeCdp();
  const browser = tab.send.bind(tab),
    evalJs = tab.evalJs.bind(tab);
  const timeout = options.timeout ?? 180000;
  const errors = [],
    warnings = [];
  function deadline(job) {
    let timer;
    return Promise.race([
      job,
      new Promise((_, no) => {
        timer = setTimeout(() => no(Error('Offline frame timed out')), timeout);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  function close() {
    if (!closed) {
      closed = true;
      tab.cleanup();
    }
  }
  let closed = false;
  tab.onEvent(({ method, params: p }) => {
    if (method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(p.type)) {
      const message = p.args
        .map((q) => q.description ?? q.value ?? q.type)
        .join(' ')
        .slice(0, 1800);
      const list = p.type === 'warning' ? warnings : errors;
      if (!list.includes(message) && list.length < 24) list.push(message);
    }
    if (method === 'Runtime.exceptionThrown')
      errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
    if (method === 'Log.entryAdded' && p.entry.level === 'error') errors.push(p.entry.text);
  });
  const check = () => {
    if (errors.length) throw Error(errors.slice(0, 3).join('\n'));
  };
  async function init() {
    const { product } = await browser('Browser.getVersion');
    await browser('Runtime.enable');
    await browser('Log.enable');
    await browser('Page.enable');
    let next;
    const loaded = new Promise((done) => (next = done));
    tab.onEvent(({ method }) => {
      if (method === 'Page.loadEventFired') next();
    });
    await browser('Page.navigate', { url: pathToFileURL(join(here, 'stage.html')).href });
    await loaded;
    await evalJs(js + '\n;void 0');
    await evalJs('allocate(' + source.length + ')');
    const chunk = 1024 * 1024;
    for (let i = 0; i < source.length; i += chunk) {
      const end = Math.min(i + chunk, source.length);
      const n = await evalJs("accept('" + source.subarray(i, end).toString('base64') + "')");
      if (n !== end) throw Error('Buffer transport failed');
    }
    const setup = await evalJs('setup(' + JSON.stringify(plan) + ')');
    if (setup.board[0] !== plan.width || setup.board[1] !== plan.height)
      throw Error('Unexpected canvas dimensions');
    check();
    return { ...receipt, ...setup, product, warnings };
  }
  async function frame(i, config) {
    const { b64, ...log } = await evalJs('capture(' + i + ',' + JSON.stringify(config) + ')');
    check();
    const data = Buffer.from(b64, 'base64');
    if (
      data.length < 32 ||
      data.readUInt32BE(0) !== 0x89504e47 ||
      data.readUInt32BE(16) !== plan.width ||
      data.readUInt32BE(20) !== plan.height
    )
      throw Error('Invalid frame image');
    return { data, log: { index: i, ...log, sha256: digest(data), size: data.length } };
  }
  try {
    const info = await deadline(init());
    return {
      info,
      frame: (i, config) => deadline(frame(i, config)),
      finish: async () => {
        await deadline(evalJs('retire()'));
        check();
      },
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}
