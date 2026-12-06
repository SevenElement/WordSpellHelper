import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// Exercise the delivered file, including its real inline background image.
// Run npm run build before this test.
test('battle artwork stays complete and proportional across viewport sizes', { timeout: 60000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1507, height: 819 }, deviceScaleFactor: 2 });
    await page.addInitScript(() => {
      const draw = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (...args) {
        if (args[0] instanceof HTMLImageElement && args[0].naturalWidth === 1672) {
          window.backgroundDraw = { args: args.slice(1), sourceHeight: args[0].naturalHeight };
        }
        return draw.apply(this, args);
      };
    });
    await page.goto(pathToFileURL(resolve('dist/index.html')).href);
    await page.getByLabel('新昵称').fill('屏幕回归');
    await page.getByRole('button', { name: '创建昵称' }).click();
    await page.getByRole('button', { name: /高档/ }).click();
    await page.getByRole('button', { name: /开始练习/ }).click();
    await page.locator('.choice').first().waitFor();
    await page.evaluate(() => { window.originalCanvas = document.querySelector('canvas'); });
    const sizes = [[1507, 819], [2560, 1080], [1920, 1080], [1280, 720], [1100, 700], [1099, 819], [1100, 1000], [833, 847], [768, 1024], [650, 800], [390, 844], [320, 640], [900, 500]];
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      // Wait for a freshly drawn frame at the resized dimensions.
      await page.evaluate(() => { window.backgroundDraw = null; window.scrollTo(0, 0); });
      await page.waitForFunction(() => window.backgroundDraw);
      const layout = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
        return {
          scene: rect('.battle-scene'), canvas: rect('canvas'), game: rect('.game-slot'),
          question: rect('.practice-question-host'), choices: rect('.choices'),
          draw: window.backgroundDraw, scrollWidth: document.documentElement.scrollWidth,
          sameCanvas: window.originalCanvas === document.querySelector('canvas'),
        };
      });
      const label = `${width} × ${height}`;
      assert.ok(Math.abs(layout.scene.width / layout.scene.height - 1672 / 941) < .001, `${label}: native aspect ratio`);
      assert.equal(layout.draw.sourceHeight, 941);
      assert.equal(layout.draw.args.length, 4, `${label}: draw the full source image, without a source crop`);
      assert.deepEqual(layout.draw.args.slice(0, 2), [0, 0], `${label}: no letterbox offsets`);
      assert.ok(Math.abs(layout.draw.args[2] - layout.scene.width) < 1);
      assert.ok(Math.abs(layout.draw.args[3] - layout.scene.height) < 1);
      assert.equal(layout.canvas.width, layout.scene.width);
      assert.equal(layout.canvas.height, layout.scene.height);
      if (width >= 1100 && width / height >= 4 / 3) {
        assert.ok(layout.question.x >= layout.game.right, `${label}: quiz beside battle`);
        assert.ok(layout.question.y < layout.game.bottom, `${label}: shared content row`);
        assert.ok(layout.game.bottom <= height, `${label}: battle fits the window`);
        assert.ok(layout.game.height > height * .65, `${label}: battle uses most of the height`);
      } else {
        assert.equal(layout.question.x, layout.game.x, `${label}: aligned quiz`);
        assert.equal(layout.question.width, layout.game.width);
        assert.ok(layout.question.y >= layout.game.bottom, `${label}: quiz below battle`);
      }
      assert.ok(layout.scrollWidth <= width, `${label}: no horizontal overflow`);
      assert.equal(layout.sameCanvas, true, `${label}: resizing preserves the running canvas`);
      if (width >= 700 && height >= 700) {
        assert.ok(layout.choices.bottom <= height - 8, `${label}: answer buttons remain visible (${layout.choices.bottom})`);
      }
    }
  } finally {
    await browser.close();
  }
});
