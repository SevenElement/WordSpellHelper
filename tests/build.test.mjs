import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildHtmlFixture } from './helpers/build-html-fixture.mjs';
import { safeJsonForHtml, validateCatalog, renderHtml } from '../scripts/build.mjs';

const fixtureCatalog = { schemaVersion: 1, words: [{ word: 'lamb', meaning: '羔羊' }] };
const fixtureRules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const fixtureHtml = await buildHtmlFixture(fixtureCatalog, fixtureRules);

function embeddedCatalog(html) {
  const match = html.match(/<script id="school-catalog" type="application\/json">([^]*?)<\/script>/);
  assert.ok(match, 'must include the inline school catalog');
  return JSON.parse(match[1]);
}

test('the compiled offline fixture embeds its small test catalog and reviewed rules', () => {
  const html = fixtureHtml;
  assert.match(html, /<script>[^]*__wordSpellMountGame/);
  assert.match(html, /<main id="app" hidden>/);
  assert.deepEqual(embeddedCatalog(html), fixtureCatalog);
  const inlineRules = html.match(/<script id="reviewed-rules" type="application\/json">([^]*?)<\/script>/);
  assert.ok(inlineRules);
  assert.deepEqual(JSON.parse(inlineRules[1]), fixtureRules);
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\//i);
  assert.doesNotMatch(html, /\bfetch\s*\(/);
});

test('the fixture keeps a static startup message if the script cannot run', () => {
  const html = fixtureHtml;
  assert.match(html, /请用能运行网页的浏览器打开，或打开网页版/);
  assert.match(html, /<main id="startup-message">/);
  assert.match(html, /<main id="app" hidden>/);
});

test('the builder escapes hostile JSON and reports malformed catalog locations', () => {
  const hostile = safeJsonForHtml({ word: '</script><script>alert(1)</script>&\u2028' });
  assert.ok(hostile.includes('\\u003c/script\\u003e'));
  assert.ok(!hostile.includes('</script>'));
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[{"word":"ok"},{"word":"bad word"}]}'), /content\/school-words\.json: words\[1\]\.word/);
  assert.throws(() => validateCatalog('{nope'), /content\/school-words\.json: JSON 格式错误/);
});

test('catalog fields follow the import format and reject embedded unrelated data', () => {
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[],"profiles":[]}'), /不支持的字段 profiles/);
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[],"":"unexpected","notes":"private"}'), /不支持的字段/);
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[{"word":"Word"}]}'), /words\[0\]\.word/);
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[{"word":"word","nickname":"child"}]}'), /words\[0\] 不支持的字段 nickname/);
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[{"word":"word","":"unexpected","notes":"private"}]}'), /words\[0\] 不支持的字段/);
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[{"word":"word","meaning":"line1\\nline2"}]}'), /words\[0\]\.meaning/);
  assert.throws(() => validateCatalog('{"schemaVersion":1,"words":[{"word":"word","meaning":"plain English"}]}'), /words\[0\]\.meaning/);
  assert.deepEqual(validateCatalog('{"schemaVersion":1,"words":[{"word":"word","meaning":"单词"},{"word":"other"}]}').words.length, 2);
});

test('replacement markers preserve literal replacement tokens in app, style, and meaning data', () => {
  const fixture = { schemaVersion: 1, words: [{ word: 'test', meaning: '中文 /* INLINE_APP */ $& $` $\' $1' }] };
  const html = renderHtml({
    template: '<style><!-- INLINE_CSS --></style><script type="application/json"><!-- INLINE_CATALOG --></script><script type="application/json"><!-- INLINE_RULES --></script><script>/* INLINE_APP */</script>',
    css: '/* $& $` $\' */',
    app: 'window.literal = "$& $` $\'";',
    catalog: fixture,
    rules: { version: 1, reviewed: [] },
  });
  assert.ok(html.includes('/* $& $` $\' */'));
  assert.ok(html.includes('window.literal = "$& $` $\'";'));
  assert.deepEqual(embeddedCatalog(html.replace('<script type=', '<script id="school-catalog" type=')), fixture);
  assert.equal((html.match(/window\.literal =/g) || []).length, 1);
});
