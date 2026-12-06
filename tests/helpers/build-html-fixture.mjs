import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { renderHtml } from '../../scripts/build.mjs';

export async function buildHtmlFixture(catalog, rules) {
  const [template, css] = await Promise.all([
    readFile('src/index.template.html', 'utf8'),
    readFile('src/app.css', 'utf8'),
  ]);
  const bundled = await build({
    entryPoints: ['src/main.ts'], bundle: true, write: false,
    format: 'iife', target: ['es2022'], charset: 'utf8', minify: true,
  });
  return renderHtml({ template, css, app: bundled.outputFiles[0].text, catalog, rules });
}

export function alphaWord(index) {
  let value = index;
  let suffix = '';
  do {
    suffix = String.fromCharCode(97 + value % 26) + suffix;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return `word${suffix}`;
}
