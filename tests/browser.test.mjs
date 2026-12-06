import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHtmlFixture } from './helpers/build-html-fixture.mjs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const fixtureRules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const html = await buildHtmlFixture({ schemaVersion: 1, words: [] }, fixtureRules);
const artifactDir = await mkdtemp(join(tmpdir(), 'wsh-browser-fixture-'));
const htmlPath = join(artifactDir, 'index.html');
await writeFile(htmlPath, html, 'utf8');
const htmlFileUrl = pathToFileURL(htmlPath).href;
test.after(async () => { await rm(artifactDir, { recursive: true, force: true }); });

test('file:// starts offline with no network requests and an empty bundled school catalog', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
  const context = await browser.newContext();
  let networkRequests = 0;
  await context.route(/^https?:\/\//, route => { networkRequests++; return route.abort(); });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(htmlFileUrl);
  await assert.doesNotReject(page.getByLabel('选择昵称').waitFor());
  assert.equal(await page.locator('#startup-message').isHidden(), true);
  const catalog = JSON.parse(await page.locator('#school-catalog').textContent());
  assert.match(await page.locator('#app').innerText(), new RegExp(`学校词库 ${catalog.words.length} 个`));
  assert.equal(networkRequests, 0);
  assert.deepEqual(errors, []);
  await context.close();

  const previewContext = await browser.newContext({ javaScriptEnabled: false });
  const preview = await previewContext.newPage();
  await preview.goto(htmlFileUrl);
  assert.equal(await preview.locator('#startup-message').isVisible(), true);
  assert.match(await preview.locator('#startup-message').innerText(), /请用能运行网页的浏览器打开，或打开网页版/);
  } finally { await browser.close(); }
});

test('a Pages-style nested URL survives refresh without root-relative requests', async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const requests = [];
    page.on('request', request => requests.push({ url: request.url(), navigation: request.isNavigationRequest() }));
    const url = `http://127.0.0.1:${port}/family/site/#home`;
    await page.goto(url);
    await page.getByLabel('选择昵称').waitFor();
    await page.reload();
    await page.getByLabel('选择昵称').waitFor();
    assert.match(page.url(), /\/family\/site\/#home$/);
    assert.deepEqual(requests, [{ url: url.split('#')[0], navigation: true }, { url: url.split('#')[0], navigation: true }]);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
