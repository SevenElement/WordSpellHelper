import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { alphaWord, buildHtmlFixture } from './helpers/build-html-fixture.mjs';

const rules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const catalog = {
  schemaVersion: 1,
  words: [
    { word: 'lamb', meaning: '羔羊' },
    ...Array.from({ length: 1999 }, (_, index) => ({ word: alphaWord(index), meaning: `词${index + 1}` })),
  ],
};
const html = await buildHtmlFixture(catalog, rules);

test('2000-word fixture has searchable paged vocabulary and an answer card fitting landscape iPad', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('新昵称').fill('小林');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).waitFor();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).click();
    await page.getByRole('heading', { name: /lam/ }).waitFor();
    assert.equal(await page.locator('[data-choice]').count(), 4);
    const bottom = await page.getByRole('button', { name: '结束本局' }).evaluate(button => button.getBoundingClientRect().bottom);
    assert.ok(bottom <= 768, `landscape practice action should fit without scrolling; bottom=${bottom}`);

    await page.getByRole('button', { name: '返回词库', exact: true }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('查找单词').waitFor();
    assert.equal(await page.locator('.word-row').count(), 50);
    await page.getByRole('button', { name: '下一页' }).click();
    assert.match(await page.locator('.word-page-status').innerText(), /第 2 页/);
    assert.equal(await page.locator('.word-row').count(), 50);
    await page.getByLabel('查找单词').fill(alphaWord(1998));
    assert.equal(await page.locator('.word-row').count(), 1);
    assert.match(await page.locator('.word-row span').innerText(), new RegExp(alphaWord(1998)));
    assert.match(await page.locator('.word-row span').innerText(), /词1999/);
    await page.getByLabel('查找单词').fill('词1999');
    assert.equal(await page.locator('.word-row').count(), 1);

    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.setViewportSize({ width: 768, height: 1024 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', { name: '结束原局并新开 · 1 题' }).waitFor();
    await page.getByLabel('新昵称').fill('小雨');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.waitForFunction(() => { const select = document.querySelector('#nickname'); return [...select.options].some(option => option.textContent === '小雨' && option.selected); });
    await page.getByRole('button', { name: '词库', exact: true }).click();
    assert.equal(await page.getByLabel('查找单词').inputValue(), '');
    assert.equal(await page.locator('.word-row').count(), 50);
    await page.getByLabel('选择昵称').selectOption({ label: '小林' });
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByRole('button', { name: '继续上次练习' }).waitFor();
  } finally {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
