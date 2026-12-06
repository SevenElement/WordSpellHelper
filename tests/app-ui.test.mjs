import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { buildHtmlFixture } from './helpers/build-html-fixture.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const fixtureRules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const fixtureHtml = await buildHtmlFixture({ schemaVersion: 1, words: [] }, fixtureRules);

test('built app supports profile, import preview, a full answer, results, and backup round-trip', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const artifactDir = await mkdtemp(join(tmpdir(), 'wsh-ui-backup-'));
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('选择昵称').waitFor();
    await page.getByLabel('新昵称').fill('小林');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('导入单词').fill('lamb 羔羊\nice cream 冰淇淋');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByText('释义应以中文开头并保持在同一行。').waitFor();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByRole('button', { name: /开始练习/ }).click();
    await page.getByRole('heading', { name: /lam/ }).waitFor();
    assert.notEqual(await page.locator('.word-display').innerText(), 'lamb', '答案拼写不能在作答时完整展示');
    assert.equal(await page.locator('details').count(), 0, '未挂载游戏扩展时不显示空面板');
    const answers = await page.locator('[data-choice]').evaluateAll(nodes => nodes.map(node => node.dataset.choice));
    assert.deepEqual(await page.locator('[data-answer]').count(), 0, '答案不能通过 DOM 属性泄露');
    await page.getByRole('button', { name: 'k', exact: true }).click();
    await page.getByText(/错误.*还有一次机会/).waitFor();
    await page.getByRole('button', { name: 'b', exact: true }).click();
    await page.getByRole('button', { name: /查看成绩/ }).click();
    await page.getByText(/6 分/).waitFor();
    await page.getByRole('button', { name: '返回词库', exact: true }).click();
    await page.getByRole('button', { name: '备份', exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: '导出并下载备份' }).click(),
    ]);
    assert.match(download.suggestedFilename(), /WordSpellHelper-小林-\d{4}-\d{2}-\d{2}\.json/);
    const downloadedPath = join(artifactDir, download.suggestedFilename());
    await download.saveAs(downloadedPath);
    const backup = await page.locator('textarea[aria-label="备份 JSON"]').inputValue();
    const before = JSON.parse(backup);
    assert.equal(before.words.some(word => word.word === 'lamb'), true);
    await context.close();
    const newDevice = await browser.newContext();
    const receivingPage = await newDevice.newPage();
    await receivingPage.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await receivingPage.getByLabel('选择昵称').waitFor();
    await receivingPage.getByLabel('新昵称').fill('小林');
    await receivingPage.getByRole('button', { name: '创建昵称' }).click();
    await receivingPage.getByRole('button', { name: '备份', exact: true }).click();
    await receivingPage.getByLabel('导入备份文件').setInputFiles(downloadedPath);
    await receivingPage.getByRole('button', { name: '检查备份' }).click();
    await receivingPage.getByText(/备份包含/).first().waitFor();
    assert.equal(await receivingPage.getByRole('button', { name: '恢复备份' }).isDisabled(), true);
    await receivingPage.getByLabel('恢复后的昵称').fill('小林恢复');
    await receivingPage.getByRole('button', { name: '恢复备份' }).click();
    await receivingPage.getByText('备份已恢复。').waitFor();
    await receivingPage.getByRole('button', { name: '词库', exact: true }).click();
    await receivingPage.getByText('lamb · 羔羊').waitFor();
    await receivingPage.getByRole('button', { name: '备份', exact: true }).click();
    await receivingPage.getByLabel('导入备份文件').setInputFiles(downloadedPath);
    await receivingPage.getByRole('button', { name: '检查备份' }).click();
    await receivingPage.getByLabel('恢复后的昵称').fill('小林恢复');
    const replaceButton = receivingPage.getByRole('button', { name: '恢复备份' });
    assert.equal(await replaceButton.isDisabled(), true, 'same ID restore must require an explicit target profile');
    await receivingPage.getByLabel('覆盖哪个昵称').selectOption({ label: '小林恢复' });
    assert.equal(await replaceButton.isDisabled(), false);
    receivingPage.once('dialog', dialog => dialog.accept());
    await replaceButton.click();
    await receivingPage.getByText('备份已恢复。').waitFor();
    assert.equal(await receivingPage.getByLabel('选择昵称').locator('option').count(), 3);
    assert.equal(await receivingPage.locator('[data-testid="startup-error"]').count(), 0);
    await newDevice.close();
  } finally {
    await context.close();
    await browser.close();
    await rm(artifactDir, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
});

test('a saved first mistake survives reload, takeover, and the 489px practice layout', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 489, height: 847 } });
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('新昵称').fill('续练');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('导入单词').fill('lamb');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    const start = page.getByRole('button', { name: '开始练习 · 1 题' });
    const startBox = await start.boundingBox();
    assert.ok(startBox && startBox.width <= 489 && startBox.x >= 0);
    await start.click();
    await page.getByRole('heading', { name: /lam/ }).waitFor();
    await page.getByRole('button', { name: 'k', exact: true }).click();
    await page.getByText(/错误.*还有一次机会/).waitFor();
    assert.equal(await page.locator('.blank-slot.wrong').innerText(), 'k');
    await page.getByRole('button', { name: '返回词库', exact: true }).click();
    await page.reload();
    const profileSelect = page.getByLabel('选择昵称');
    await profileSelect.selectOption({ label: '续练' });
    const replace = page.getByRole('button', { name: '结束原局并新开 · 1 题' });
    await replace.waitFor();
    page.once('dialog', dialog => dialog.dismiss());
    await replace.click();
    await page.getByRole('button', { name: '继续上次练习' }).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '继续上次练习' }).click();
    await page.getByRole('heading', { name: /lam/ }).waitFor();
    assert.equal(await page.locator('.blank-slot.wrong').innerText(), 'k');
    assert.equal(await page.getByRole('button', { name: 'k', exact: true }).isDisabled(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.setViewportSize({ width: 1024, height: 768 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.getByRole('button', { name: 'b', exact: true }).click();
    await page.getByText('6 分').waitFor();
  } finally {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('five-second checkpoint pauses off practice and a takeover makes the old page read-only', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  try {
    const url = `http://127.0.0.1:${server.address().port}/family/site/`;
    const first = await context.newPage();
    first.setDefaultTimeout(8000);
    await first.goto(url);
    await first.getByLabel('新昵称').fill('甲');
    await first.getByRole('button', { name: '创建昵称' }).click();
    await first.getByRole('button', { name: '词库', exact: true }).click();
    await first.getByLabel('导入单词').fill('lamb');
    await first.getByRole('button', { name: '预览导入' }).click();
    await first.getByRole('button', { name: '确认导入' }).click();
    await first.getByRole('button', { name: '练习', exact: true }).click();
    await first.getByRole('button', { name: '开始练习 · 1 题' }).click();
    await first.getByRole('heading', { name: /lam/ }).waitFor();
    await first.waitForTimeout(5500);
    const readStoredSession = (page, nickname) => page.evaluate(async nickname => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('WordSpellHelper');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const value = await new Promise((resolve, reject) => {
        const transaction = db.transaction(['profiles', 'sessions'], 'readonly');
        const profiles = transaction.objectStore('profiles').getAll();
        profiles.onsuccess = () => {
          const profile = profiles.result.find(item => item.nickname === nickname);
          if (!profile?.activeSession) { resolve(undefined); return; }
          const session = transaction.objectStore('sessions').get([profile.id, profile.activeSession]);
          session.onsuccess = () => resolve(session.result);
          session.onerror = () => reject(session.error);
        };
        profiles.onerror = () => reject(profiles.error);
      });
      db.close(); return value;
    }, nickname);
    const saved = await readStoredSession(first, '甲');
    assert.ok(saved.elapsedMs >= 4500, `five-second checkpoint should persist active time; got ${saved.elapsedMs}ms`);
    await first.getByRole('button', { name: '返回词库', exact: true }).click();
    const paused = await readStoredSession(first, '甲');
    assert.ok(paused.elapsedMs >= saved.elapsedMs, 'leaving the question should save the last active interval');
    await first.waitForTimeout(800);
    const stopped = await readStoredSession(first, '甲');
    assert.equal(stopped.elapsedMs, paused.elapsedMs, 'time must stop while the family is on the library screen');

    const second = await context.newPage();
    await second.goto(url);
    await second.getByLabel('选择昵称').selectOption({ label: '甲' });
    await second.getByRole('button', { name: '继续上次练习' }).waitFor();
    second.once('dialog', dialog => dialog.accept());
    await second.getByRole('button', { name: '继续上次练习' }).click();
    await second.getByRole('heading', { name: /lam/ }).waitFor();
    await first.bringToFront();
    await first.getByRole('button', { name: '继续上次练习' }).click();
    await first.getByRole('button', { name: 'k', exact: true }).click();
    await first.getByText(/另一页正在负责这局练习/).waitFor();
    assert.equal(await first.locator('[data-choice]').count(), 0, 'the old page must stop offering answers after its write is rejected');
    assert.match(await first.locator('#app').innerText(), /主动接手/);
  } finally {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('manual mode warns on every screen and still downloads a dated backup', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  try {
    await context.addInitScript(() => Object.defineProperty(window, 'indexedDB', { configurable: true, value: null }));
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByText(/手动备份模式/).waitFor();
    await page.getByLabel('新昵称').fill('手动档案');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByText(/手动备份模式/).waitFor();
    await page.getByLabel('导入单词').fill('lamb');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByText(/手动备份模式/).waitFor();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).click();
    await page.getByText(/手动备份模式/).waitFor();
    await page.getByRole('button', { name: '返回词库', exact: true }).click();
    await page.getByRole('button', { name: '战绩', exact: true }).click();
    await page.getByText(/手动备份模式/).waitFor();
    await page.getByRole('button', { name: '备份', exact: true }).click();
    await page.getByText(/手动备份模式/).waitFor();
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: '导出并下载备份' }).click(),
    ]);
    assert.match(download.suggestedFilename(), /手动档案-\d{4}-\d{2}-\d{2}\.json/);
  } finally {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('history expands incomplete questions with wrong choices and the verified spelling', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('新昵称').fill('历史');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('导入单词').fill('lamb');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).click();
    await page.getByRole('button', { name: 'k', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '结束本局' }).click();
    await page.getByRole('heading', { name: /本局已结束/ }).waitFor();
    await page.getByRole('button', { name: '返回词库', exact: true }).click();
    await page.getByRole('button', { name: '战绩', exact: true }).click();
    const entry = page.locator('details.history-entry').first();
    await entry.locator('summary').click();
    await entry.getByText(/未完成/).first().waitFor();
    await entry.getByText(/k（错）/).waitFor();
    await entry.getByText(/正确拼法 b/).waitFor();
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('an injected game extension receives only committed feed snapshots and has a hidden default slot', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  try {
    await context.addInitScript(() => {
      window.__wordSpellMountGame = (host, feed) => {
        const release = feed.subscribe(snapshot => { host.dataset.snapshot = JSON.stringify(snapshot); });
        return () => { release(); host.replaceChildren(); };
      };
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('新昵称').fill('扩展');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('导入单词').fill('lamb');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).click();
    const panel = page.locator('details.game-slot');
    assert.equal(await panel.evaluate(element => element.open), false);
    const host = panel.locator('.game-host');
    assert.equal(await host.count(), 1);
    const before = JSON.parse(await host.getAttribute('data-snapshot'));
    assert.equal(before.questionNumber, 1);
    assert.equal(before.completedWords.length, 0);
    assert.equal(JSON.stringify(before).includes('lamb'), false);
    await page.getByRole('button', { name: 'b', exact: true }).click();
    await page.getByText('10 分').waitFor();
    const after = JSON.parse(await host.getAttribute('data-snapshot'));
    assert.equal(after.completedWords.length, 1);
    assert.equal(after.completedWords[0].points, 10);
    assert.equal(JSON.stringify(after).includes('lamb'), false);
  } finally {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test('a write failure offers only the latest successful backup and retries the same operation', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const artifactDir = await mkdtemp(join(tmpdir(), 'wsh-failed-backup-'));
  try {
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('新昵称').fill('保存失败');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('导入单词').fill('lamb');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).click();
    await page.evaluate(() => {
      const original = IDBDatabase.prototype.transaction;
      window.__restoreTransaction = () => { IDBDatabase.prototype.transaction = original; };
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        const names = Array.isArray(stores) ? stores : [stores];
        if (mode === 'readwrite' && names.includes('sessions')) throw new DOMException('simulated storage failure', 'QuotaExceededError');
        return original.call(this, stores, mode, options);
      };
    });
    await page.getByRole('button', { name: 'k', exact: true }).click();
    await page.getByText('本机保存失败，原有进度仍保留。请重试或导出备份。').waitFor();
    assert.equal(await page.getByRole('button', { name: '重试保存' }).isVisible(), true);
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.getByRole('button', { name: '下载最近一次成功保存的备份' }).click(),
    ]);
    const downloadedPath = join(artifactDir, download.suggestedFilename());
    await download.saveAs(downloadedPath);
    const lastGood = JSON.parse(await readFile(downloadedPath, 'utf8'));
    assert.equal(lastGood.attempts.length, 0, 'the failed answer must not be represented as saved');
    assert.equal(lastGood.sessions[0].writeVersion, 1);
    assert.match(download.suggestedFilename(), /\d{4}-\d{2}-\d{2}\.json/);
    await page.evaluate(() => window.__restoreTransaction());
    await page.getByRole('button', { name: '重试保存' }).click();
    await page.getByText(/错误.*还有一次机会/).waitFor();
    assert.equal(await page.locator('.blank-slot.wrong').innerText(), 'k');
  } finally {
    await context.close();
    await browser.close();
    await rm(artifactDir, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
});

test('history during an active question hides the word, answer, and all unvisited questions', async () => {
  const html = fixtureHtml;
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/family/site/`);
    await page.getByLabel('新昵称').fill('进行中');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: '词库', exact: true }).click();
    await page.getByLabel('导入单词').fill('lamb');
    await page.getByRole('button', { name: '预览导入' }).click();
    await page.getByRole('button', { name: '确认导入' }).click();
    await page.getByRole('button', { name: '练习', exact: true }).click();
    await page.getByRole('button', { name: '开始练习 · 1 题' }).click();
    await page.getByRole('button', { name: 'k', exact: true }).click();
    await page.getByRole('button', { name: '返回词库', exact: true }).click();
    await page.getByRole('button', { name: '战绩', exact: true }).click();
    const entry = page.locator('details.history-entry').first();
    await entry.locator('summary').click();
    await entry.getByText(/你的选择 k（错）/).waitFor();
    assert.doesNotMatch(await entry.innerText(), /lamb|正确拼法|未到题/);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
