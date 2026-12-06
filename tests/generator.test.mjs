import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadTypeScript } from './load-ts.mjs';

const { generate, draw, validateRuleSet } = await loadTypeScript('src/modules/generator.ts');
const rules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const word = (word, meaning = '') => ({ word, meaning, enabled: true, source: 'school' });
const idFactory = () => { let i = 0; return () => `q-${++i}`; };

test('reviewed samples cover the prototype words and required three-level examples', () => {
  const apple = rules.reviewed.find(item => item.id === 'apple-medium-pp');
  assert.ok(!apple.blanks[0].options.includes('b'), 'b would make able from a___le');
  for (const item of [
    ['lamb', 'low', 1, 'b'], ['knee', 'low', 1, 'k'], ['write', 'low', 1, 'w'],
    ['receive', 'medium', 1, 'ei'], ['apple', 'medium', 1, 'pp'], ['birthday', 'medium', 1, 'ay'],
    ['necessary', 'high', 2, 'c'], ['tomorrow', 'high', 2, 'm'], ['different', 'high', 2, 'ff'],
  ]) {
    const result = generate({ word: item[0] }, rules);
    const variant = result.variants.find(candidate => candidate.level === item[1] && candidate.blanks.length === item[2] && candidate.blanks[0].answer === item[3]);
    assert.ok(variant, `missing reviewed sample ${item.join('/')}`);
    for (const blank of variant.blanks) {
      assert.equal(blank.options.filter(option => option === blank.answer).length, 1);
    }
  }
  assert.equal(generate({ word: 'birthday' }, rules).variants.filter(variant => variant.level === 'medium').length, 3);
});

test('generate rejects ambiguous complete words and malformed blank option sets', () => {
  const ambiguous = {
    version: 1,
    reviewed: [
      { id: 'beat', word: 'beat', level: 'medium', rulesVersion: 1, blanks: [{ start: 1, length: 2, answer: 'ea', options: ['ea', 'ee', 'ai', 'oa'], practicePoint: 'ea/ee' }] },
      { id: 'beet', word: 'beet', level: 'medium', rulesVersion: 1, blanks: [{ start: 1, length: 2, answer: 'ee', options: ['ea', 'ee', 'ai', 'oa'], practicePoint: 'ea/ee' }] },
    ],
  };
  const result = generate({ word: 'beat' }, ambiguous);
  assert.deepEqual(result.variants, []);
  assert.equal(result.skipped.medium, 'ambiguous');
  const bad = { version: 1, reviewed: [{
    id: 'lamb-bad', word: 'lamb', level: 'low', rulesVersion: 1,
    blanks: [{ start: 3, length: 1, answer: 'b', options: ['b', 'b', 'v', 'z'], practicePoint: '词尾' }],
  }] };
  assert.deepEqual(generate({ word: 'lamb' }, bad).variants, []);
  assert.equal(generate({ word: 'lamb' }, bad).skipped.low, 'insufficientOptions');
});

test('multi-blank assembly detects creating versus chaining when the first wrong option changes length', () => {
  const fixture = { version: 1, reviewed: [
    { id: 'creating', word: 'creating', level: 'high', rulesVersion: 1, blanks: [
      { start: 1, length: 2, answer: 're', options: ['re', 'h', 'ha', 'ch'], practicePoint: '词中 re' },
      { start: 4, length: 1, answer: 't', options: ['t', 'in', 'n', 'i'], practicePoint: '词中 t' },
    ] },
    { id: 'chaining', word: 'chaining', level: 'high', rulesVersion: 1, blanks: [
      { start: 1, length: 1, answer: 'h', options: ['h', 're', 'ha', 'ch'], practicePoint: '词中 h' },
      { start: 3, length: 2, answer: 'in', options: ['in', 't', 'n', 'i'], practicePoint: '词中 in' },
    ] },
  ] };
  assert.equal(generate({ word: 'creating' }, fixture).skipped.high, 'ambiguous');
});

test('rule-set fields and distractor text are whitelisted at all levels', () => {
  const base = rules.reviewed.find(item => item.word === 'lamb');
  assert.throws(() => validateRuleSet({ ...rules, notes: 'private' }), /不支持的字段 notes/);
  assert.throws(() => validateRuleSet({ version: 1, reviewed: [{ ...base, nickname: 'private' }] }), /不支持的字段 nickname/);
  assert.throws(() => validateRuleSet({ version: 1, reviewed: [{ ...base, blanks: [{ ...base.blanks[0], notes: 'private' }] }] }), /不支持的字段 notes/);
  assert.throws(() => validateRuleSet({ version: 1, reviewed: [{ ...base, blanks: [{ ...base.blanks[0], options: ['b', '<script>', 'v', 'z'] }] }] }), /选项/);
  assert.throws(() => validateRuleSet({ version: 1, reviewed: [{ ...base, blanks: [{ ...base.blanks[0], practicePoint: '<img>' }] }] }), /practicePoint/);
});

test('draw returns EMPTY_POOL for no eligible reviewed words and uses only enabled words', () => {
  const empty = draw([word('lamb')], [], [], new Set(), 'low', () => 0, idFactory());
  assert.deepEqual(empty, { ok: false, code: 'EMPTY_POOL', message: '这档暂无可练的词。' });
  const disabled = draw([{ ...word('lamb'), enabled: false }], rules.reviewed, [], new Set(), 'low', () => 0, idFactory());
  assert.equal(disabled.ok, false);
});

test('draw returns eight or twenty-five unique words and no structural option bias', () => {
  const fixture = Array.from({ length: 26 }, (_, index) => ({
    id: `fixture-${index}`, word: `a${String.fromCharCode(97 + index)}word`, level: 'low', rulesVersion: 1,
    blanks: [{ start: 0, length: 1, answer: 'a', options: ['a', 'b', 'c', 'd'], practicePoint: '首字母' }],
  }));
  const eight = draw(fixture.slice(0, 8).map(item => word(item.word)), fixture.slice(0, 8), [], new Set(), 'low', () => 0.39, idFactory());
  assert.equal(eight.ok, true);
  assert.equal(eight.value.length, 8);
  assert.equal(new Set(eight.value.map(item => item.word)).size, 8);
  const result = draw(fixture.map(item => word(item.word)), fixture, [], new Set(), 'low', seeded(9), idFactory());
  assert.equal(result.value.length, 25);
  assert.equal(new Set(result.value.map(item => item.word)).size, 25);
  const counts = new Map();
  for (const question of result.value) counts.set(question.blanks[0].options[0], (counts.get(question.blanks[0].options[0]) || 0) + 1);
  assert.ok(counts.size > 1);
});

test('draw reserves up to two oldest pending mistakes and chooses a variant that covers the full missed range', () => {
  const variants = [
    ...rules.reviewed.filter(item => item.word === 'birthday' && item.level === 'medium'),
    ...rules.reviewed.filter(item => item.word === 'receive' && item.level === 'medium'),
    { id: 'birthday-y-only', word: 'birthday', level: 'medium', rulesVersion: 1, blanks: [{ start: 7, length: 1, answer: 'y', options: ['y', 'i', 'e', 'a'], practicePoint: 'y' }] },
  ];
  const mistakes = [
    { word: 'birthday', start: 5, length: 3, variantId: 'old', lastPracticedAt: 1, pending: true },
    { word: 'receive', start: 3, length: 2, variantId: 'old', lastPracticedAt: 2, pending: true },
  ];
  const result = draw([word('birthday'), word('receive')], variants, mistakes, new Set(), 'medium', () => 0, idFactory());
  assert.equal(result.value.length, 2);
  const birthday = result.value.find(item => item.word === 'birthday');
  assert.ok(birthday.blanks.some(blank => blank.start <= 5 && blank.start + blank.length >= 8));
});


test('non-reserved pending mistakes still prefer the exact previous variant before unseen variants', () => {
  const mk = (id, name) => ({ id, word: name, level: 'low', rulesVersion: 1, blanks: [{ start: 0, length: 1, answer: 'a', options: ['a', 'b', 'c', 'd'], practicePoint: '首字母' }] });
  const variants = [mk('one-old', 'aone'), mk('two-old', 'atwo'), mk('three-old', 'athree'), mk('three-new', 'athree')];
  const misses = ['aone', 'atwo', 'athree'].map((name, index) => ({ word: name, start: 0, length: 1, variantId: `${index < 2 ? 'one' : 'three'}-old`, lastPracticedAt: index + 1, pending: true }));
  const result = draw(variants.map(item => word(item.word)), variants, misses, new Set(['three-old']), 'low', () => 0, idFactory());
  assert.equal(result.ok, true);
  assert.equal(result.value.find(item => item.word === 'athree').id, 'three-old');
});

function seeded(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
