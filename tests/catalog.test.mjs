import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadTypeScript } from './load-ts.mjs';

const { previewText, planImport, setWordEnabled, mergeSchoolWords, coverage } = await loadTypeScript('src/modules/words.ts');

const existing = [
  { word: 'apple', meaning: '苹果', enabled: true, source: 'school' },
  { word: 'birthday', meaning: '', enabled: false, source: 'school' },
];

test('previewText handles BOM, line endings, line numbers, meanings, and case-insensitive duplicates', () => {
  const rows = previewText('\uFEFF\r\n Apple 苹果 \r\nNEWWORD 新词\nnewword 第二个释义\n ice cream\nhello\t世界\n!bad', existing);
  assert.deepEqual(rows.map(row => [row.line, row.status, row.entry?.word, row.entry?.meaning]), [
    [2, 'duplicate', 'apple', '苹果'],
    [3, 'new', 'newword', '新词'],
    [4, 'duplicate', 'newword', '第二个释义'],
    [5, 'invalid', undefined, undefined],
    [6, 'new', 'hello', '世界'],
    [7, 'invalid', undefined, undefined],
  ]);
  assert.match(rows[2].reason, /已经存在/);
  assert.equal(rows[0].raw, ' Apple 苹果 ');
});

test('previewText leaves ambiguous lines invalid and ignores empty lines', () => {
  const rows = previewText('\n ice cream 冰淇淋\nword-with-dash\nword\tEnglish\nword 中文');
  assert.equal(rows.length, 4);
  assert.ok(rows.slice(0, 3).every(row => row.status === 'invalid'));
  assert.equal(rows[0].entry, undefined, 'a phrase with a meaning must not be truncated to its first word');
  assert.match(rows[2].reason, /释义/);
  assert.equal(rows[3].entry.word, 'word');
});

test('planImport is atomic, deduplicates twice, and keeps generated practice variants', () => {
  const rules = { version: 1, reviewed: [{
    id: 'fixture-banana-low', word: 'banana', level: 'low', rulesVersion: 1,
    blanks: [{ start: 0, length: 1, answer: 'b', options: ['b', 'a', 'c', 'd'], practicePoint: '开头字母' }],
  }] };
  const plan = planImport(existing, [{ word: 'Apple', meaning: '别的释义' }, { word: 'banana', meaning: '香蕉' }, { word: 'Banana' }], rules);
  assert.equal(plan.ok, true);
  assert.equal(plan.value.added, 1);
  assert.equal(plan.value.duplicates, 2);
  assert.equal(plan.value.words.at(-1).word, 'banana');
  assert.equal(plan.value.words.at(-1).source, 'personal');
  assert.equal(plan.value.words.at(-1).enabled, true);
  assert.deepEqual(plan.value.variants.map(item => item.id), ['fixture-banana-low']);
  assert.equal(planImport(existing, [{ word: 'banana' }, { word: 'not a word' }], rules).ok, false);
  assert.equal(planImport(existing, [{ word: 33 }], rules).ok, false);
  assert.equal(existing.length, 2);
});

test('enabling and disabling a word returns a copy and only changes the selected list', () => {
  const one = setWordEnabled(existing, 'birthday', true);
  assert.equal(one[1].enabled, true);
  assert.equal(existing[1].enabled, false);
  assert.equal(setWordEnabled(existing, 'missing', false), existing);
});

test('school catalog upgrades add new shared words while preserving disabled state and personal meanings', async () => {
  const current = [
    { word: 'birthday', meaning: '', enabled: false, source: 'school' },
    { word: 'apple', meaning: '家庭自定义', enabled: false, source: 'personal' },
  ];
  const merged = mergeSchoolWords(current, { schemaVersion: 1, words: [
    { word: 'birthday', meaning: '生日' }, { word: 'apple', meaning: '苹果' }, { word: 'newword' },
  ] });
  assert.deepEqual(merged, [
    { word: 'birthday', meaning: '生日', enabled: false, source: 'school' },
    { word: 'apple', meaning: '家庭自定义', enabled: false, source: 'personal' },
    { word: 'newword', meaning: '', enabled: true, source: 'school' },
  ]);
  assert.notEqual(merged, current);
});

test('coverage reports all levels, counts unique eligible words, and explains missing coverage', async () => {
  const rules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
  const result = coverage([
    { word: 'lamb', meaning: '', enabled: true, source: 'school' },
    { word: 'uncovered', meaning: '', enabled: true, source: 'personal' },
    { word: 'lamb', meaning: '', enabled: false, source: 'school' },
  ], rules);
  assert.deepEqual(result.map(row => [row.level, row.eligibleWordCount]), [['low', 1], ['medium', 0], ['high', 0]]);
  assert.ok(result.every(row => row.skipped.some(item => item.word === 'uncovered')));
});
