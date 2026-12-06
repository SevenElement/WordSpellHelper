import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const modules = new Map();
export async function loadTypeScript(relativePath) {
  if (!modules.has(relativePath)) {
    const entryPoint = resolve(relativePath);
    const result = await build({
      entryPoints: [entryPoint], bundle: true, write: false,
      format: 'esm', platform: 'node', target: ['node24'],
    });
    const code = result.outputFiles[0].text;
    modules.set(relativePath, import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`));
  }
  return modules.get(relativePath);
}
