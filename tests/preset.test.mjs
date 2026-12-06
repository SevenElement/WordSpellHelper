import test from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { readBundledContent } from '../scripts/build.mjs';
import { loadTypeScript } from './load-ts.mjs';

test('the default library contains 2000 distinct translated words that can all be practiced', async () => {
  const { catalog, rules } = await readBundledContent();
  const { generate, draw } = await loadTypeScript('src/modules/generator.ts');
  const entries = catalog.words;
  assert.equal(new Set(entries.map(entry => entry.word)).size, entries.length);
  const starter = JSON.parse(await readFile('content/daily-words.json', 'utf8'));
  const starterKeys = new Set(starter.words.map(word => word.word));
  assert.equal(starter.words.length, 2000);
  assert.equal(starterKeys.size, 2000);
  assert.equal(entries.filter(word => starterKeys.has(word.word)).length, 2000);
  const words = entries.map(entry => ({ ...entry, enabled: true, source: 'school' }));
  for (const word of words.filter(word => starterKeys.has(word.word))) {
    assert.match(word.meaning, /[\u3400-\u9fff]/);
    assert.ok(generate(word, rules).variants.length > 0, word.word);
  }
  for (const level of ['low', 'medium', 'high']) {
    const game = draw(words, rules.reviewed, [], new Set(), level, Math.random, () => crypto.randomUUID());
    assert.equal(game.ok, true);
    assert.equal(new Set(game.value.map(question => question.word)).size, 25);
  }
});

test('the shipped offline file finishes a full 25-word round and can rotate midway', async () => {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, offline: true });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(new URL('../dist/index.html', import.meta.url).href);
    await page.getByLabel('新昵称').fill('出厂试用');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: /^高档/ }).click();
    await page.getByRole('button', { name: '开始练习 · 25 题' }).click();
    await page.locator('.choices').waitFor();
    // Read the frozen question order once as an answer key; use only the touch UI to play.
    const questions = await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const open = indexedDB.open('WordSpellHelper'); open.onsuccess = () => resolve(open.result);
      });
      const session = await new Promise(resolve => {
        const read = db.transaction('sessions').objectStore('sessions').getAll();
        read.onsuccess = () => resolve(read.result[0]);
      });
      db.close();
      return session.questions;
    });
    assert.equal(new Set(questions.map(q => q.word)).size, 25);
    for (const [index, question] of questions.entries()) {
      if (index === 4) await page.setViewportSize({width: 768, height: 1024});
      if (index === 8) await page.setViewportSize({width: 1180, height: 820});
      await page.getByText(question.meaning, { exact: true }).waitFor();
      const choices = page.locator('.choice');
      assert.equal(await choices.count(), 4);
      const bounds = await choices.evaluateAll(items => items.map(item => {
        const box = item.getBoundingClientRect();
        return {left: box.left, right: box.right, top: box.top, bottom: box.bottom, height: box.height, width: box.width};
      }));
      const {width,height} = page.viewportSize();
      for (const box of bounds) {
        assert.ok(box.height >= 44 && box.width >= 44);
        assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, JSON.stringify(box));
      }
      assert.equal(new Set(bounds.map(box => box.top)).size, width > height ? 1 : 2);
      for (const blank of question.blanks) await page.locator('.choices').getByRole('button', {name: blank.answer, exact: true}).tap();
      await page.getByRole('button', { name: index === 24 ? '查看成绩' : '下一题', exact: true }).tap();
    }
    await page.getByRole('heading', {name:/本局得分.*250 分/}).waitFor();
  } finally { await browser.close(); }
});
