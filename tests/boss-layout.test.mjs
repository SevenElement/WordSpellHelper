import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { buildHtmlFixture } from './helpers/build-html-fixture.mjs';

for (const viewport of [{ width: 833, height: 847 }, { width: 1507, height: 819 }]) {
test(`Boss transition preserves the answer area and shows results only after the battle (${viewport.width}px)`, { timeout: 60000 }, async () => {
  const rules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
  const html = await buildHtmlFixture({ schemaVersion: 1, words: [{ word: 'lamb', meaning: '羔羊' }] }, rules);
  const server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport });
    page.setDefaultTimeout(8000);
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByLabel('新昵称').fill('Boss 回归');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: /开始练习/ }).click();
    await page.locator('.choice').first().waitFor();
    const before = await page.locator('.practice-question-host').boundingBox();
    await page.evaluate(() => { window.testCanvas = document.querySelector('canvas'); });
    await page.locator('.choice[data-choice="b"]').click();
    await page.waitForFunction(() => !document.querySelector('.choice'));
    await page.clock.runFor(500);
    await page.locator('.boss-challenge').waitFor();
    await page.clock.runFor(1600);
    await page.locator('.boss-challenge .choice').first().waitFor();
    const after = await page.locator('.practice-question-host').boundingBox();
    assert.equal(after.y, before.y);
    assert.ok(after.height <= before.height + 2);
    assert.equal(await page.evaluate(() => scrollY), 0);
    assert.equal(await page.evaluate(() => window.testCanvas === document.querySelector('canvas')), true);
    assert.equal(await page.locator('.score').count(), 0);
    assert.equal(await page.getByRole('button', { name: '查看战绩' }).count(), 0);
    for (let i = 0; i < 16; i++) await page.locator('.boss-challenge .choice[data-choice="b"]').click();
    for (let i = 0; i < 70 && !await page.locator('.score').count(); i++) await page.clock.runFor(1000);
    await page.locator('.score').waitFor();
    assert.equal(await page.locator('.boss-challenge').count(), 0);
    assert.equal(await page.getByRole('button', { name: '查看战绩' }).count(), 1);
    assert.equal(await page.locator('.battle-end-overlay').isVisible(), true);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
}
