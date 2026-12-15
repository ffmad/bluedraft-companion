import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function writeReport(report, out) {
  const template = await readFile(new URL('./review.html', import.meta.url), 'utf8');
  const data = JSON.stringify(report)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
  await writeFile(
    join(out, 'index.html'),
    template.replace('__REPORT_PAYLOAD__', () => data),
    { flag: 'wx' },
  );
}
