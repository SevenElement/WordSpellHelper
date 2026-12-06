import type {
  Blank, Coverage, Four, Generation, Level, Mistake, ProfileWord, Question, Result, RuleSet, SchoolWord, Variant,
} from '../../docs/superpowers/specs/spelling-v1';

const LEVELS: readonly Level[] = ['low', 'medium', 'high'];
type SkipReason = 'noVerifiedVariant' | 'ambiguous' | 'insufficientOptions';

function validFour(blank: Blank): boolean {
  return !!blank && typeof blank.practicePoint === 'string' && !!blank.practicePoint.trim()
    && Array.isArray(blank.options) && blank.options.length === 4
    && blank.options.every(option => typeof option === 'string' && /^[a-z]+$/.test(option))
    && /^[a-z]+$/.test(blank.answer)
    && new Set(blank.options).size === 4
    && blank.options.filter(option => option === blank.answer).length === 1;
}

function structuralReason(variant: Variant): SkipReason | undefined {
  const blanks = variant.blanks;
  const expectedCount = variant.level === 'high' ? 2 : 1;
  if (!Array.isArray(blanks) || blanks.length !== expectedCount) return 'noVerifiedVariant';
  if (!blanks.every(validFour)) return 'insufficientOptions';
  let previousEnd = -1;
  for (const blank of blanks) {
    if (!Number.isInteger(blank.start) || !Number.isInteger(blank.length) || blank.start < 0 || blank.length < 1) return 'noVerifiedVariant';
    if (blank.start < previousEnd || blank.start + blank.length > variant.word.length) return 'noVerifiedVariant';
    if (variant.word.slice(blank.start, blank.start + blank.length) !== blank.answer) return 'noVerifiedVariant';
    if (variant.level === 'low' && blank.length !== 1) return 'noVerifiedVariant';
    if (variant.level === 'medium' && (blank.length < 1 || blank.length > 3)) return 'noVerifiedVariant';
    previousEnd = blank.start + blank.length;
  }
  if (variant.level === 'high' && blanks[1].start - (blanks[0].start + blanks[0].length) < 1) return 'noVerifiedVariant';
  return undefined;
}

function ambiguityReason(variant: Variant, knownWords: ReadonlySet<string>): boolean {
  const blanks = variant.blanks;
  let found = false;
  const check = (choices: readonly string[]): void => {
    let output = '';
    let cursor = 0;
    blanks.forEach((blank, index) => {
      output += variant.word.slice(cursor, blank.start) + choices[index];
      cursor = blank.start + blank.length;
    });
    output += variant.word.slice(cursor);
    if (output !== variant.word && knownWords.has(output)) found = true;
  };
  const visit = (index: number, choices: string[]): void => {
    if (index === blanks.length) {
      check(choices);
      return;
    }
    for (const option of blanks[index].options) visit(index + 1, [...choices, option]);
  };
  visit(0, []);
  return found;
}

function unsupportedField(value: object, allowed: readonly string[]): string | undefined {
  return Object.keys(value).find(key => !allowed.includes(key));
}

// A published rule set is immutable for the lifetime of the open application.
const ruleIndexes = new WeakMap<RuleSet, { known: Set<string>; byWord: Map<string, Variant[]> }>();

function indexRules(rules: RuleSet) {
  let index = ruleIndexes.get(rules);
  if (index) return index;
  const byWord = new Map<string, Variant[]>();
  for (const variant of rules.reviewed) {
    const existing = byWord.get(variant.word);
    if (existing) existing.push(variant);
    else byWord.set(variant.word, [variant]);
  }
  index = { known: new Set(byWord.keys()), byWord };
  ruleIndexes.set(rules, index);
  return index;
}

function getVariants(entry: SchoolWord, rules: RuleSet): { variants: Variant[]; skipped: Partial<Record<Level, SkipReason>> } {
  const { known: knownWords, byWord } = indexRules(rules);
  const wordVariants = byWord.get(entry.word) ?? [];
  const variants: Variant[] = [];
  const skipped: Partial<Record<Level, SkipReason>> = {};
  for (const level of LEVELS) {
    const candidates = wordVariants.filter(variant => variant.level === level);
    let failure: SkipReason = 'noVerifiedVariant';
    for (const variant of candidates) {
      const structural = structuralReason(variant);
      if (structural) {
        if (structural === 'insufficientOptions' || failure === 'noVerifiedVariant') failure = structural;
        continue;
      }
      if (ambiguityReason(variant, knownWords)) {
        failure = 'ambiguous';
        continue;
      }
      variants.push(variant);
    }
    if (!variants.some(variant => variant.word === entry.word && variant.level === level)) skipped[level] = failure;
  }
  return { variants, skipped };
}

export function validateRuleSet(rules: RuleSet): void {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('出题资料格式不正确');
  const rootExtra = unsupportedField(rules, ['version', 'reviewed']);
  if (rootExtra !== undefined) throw new Error(`出题资料不支持的字段 ${rootExtra}`);
  if (!Number.isInteger(rules.version) || rules.version < 1 || !Array.isArray(rules.reviewed)) throw new Error('出题资料格式不正确');
  const ids = new Set<string>();
  for (const variant of rules.reviewed) {
    if (!variant || typeof variant !== 'object' || Array.isArray(variant)) throw new Error('出题资料条目格式不正确');
    const variantExtra = unsupportedField(variant, ['id', 'word', 'level', 'rulesVersion', 'blanks']);
    if (variantExtra !== undefined) throw new Error(`出题资料条目不支持的字段 ${variantExtra}`);
    if (typeof variant.id !== 'string' || !variant.id || typeof variant.word !== 'string' || !/^[a-z]+$/.test(variant.word)
      || !LEVELS.includes(variant.level) || variant.rulesVersion !== rules.version || !Array.isArray(variant.blanks)) {
      throw new Error('出题资料条目格式不正确');
    }
    for (const blank of variant.blanks) {
      if (!blank || typeof blank !== 'object' || Array.isArray(blank)) throw new Error(`出题资料 ${variant.id} 的空位格式不正确`);
      const blankExtra = unsupportedField(blank, ['start', 'length', 'answer', 'options', 'practicePoint']);
      if (blankExtra !== undefined) throw new Error(`出题资料 ${variant.id} 的空位不支持的字段 ${blankExtra}`);
      if (typeof blank.practicePoint !== 'string' || !blank.practicePoint.trim() || blank.practicePoint.trim() !== blank.practicePoint
        || /[\r\n<>]/.test(blank.practicePoint) || !/[\u3400-\u9fff]/.test(blank.practicePoint)) {
        throw new Error(`出题资料 ${variant.id} 的 practicePoint 必须是单行文字`);
      }
      if (!Array.isArray(blank.options) || blank.options.some((option: unknown) => typeof option !== 'string' || !/^[a-z]+$/.test(option))) {
        throw new Error(`出题资料 ${variant.id} 的空位选项只能使用小写英文字母`);
      }
    }
    if (ids.has(variant.id)) throw new Error(`出题资料编号重复：${variant.id}`);
    ids.add(variant.id);
    const reason = structuralReason(variant);
    if (reason) throw new Error(`出题资料 ${variant.id} 不合格：${reason}`);
  }
  const knownWords = new Set(rules.reviewed.map(variant => variant.word));
  for (const variant of rules.reviewed) {
    if (ambiguityReason(variant, knownWords)) throw new Error(`出题资料 ${variant.id} 有可组成的其他已知单词`);
  }
}

export function generate(entry: SchoolWord, rules: RuleSet): Generation {
  const generated = getVariants(entry, rules);
  return { variants: generated.variants, skipped: generated.skipped };
}

function randomIndex(random: () => number, length: number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0;
  return Math.min(length - 1, Math.max(0, Math.floor(value * length)));
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const output = [...items];
  for (let index = output.length - 1; index > 0; index--) {
    const target = randomIndex(random, index + 1);
    [output[index], output[target]] = [output[target], output[index]];
  }
  return output;
}

function mistakeCovers(variant: Variant, mistake: Mistake): boolean {
  return variant.blanks.some(blank => blank.start <= mistake.start
    && blank.start + blank.length >= mistake.start + mistake.length);
}

export function draw(
  words: readonly ProfileWord[], variants: readonly Variant[], mistakes: readonly Mistake[],
  seenVariantIds: ReadonlySet<string>, level: Level, random: () => number, newId: () => string,
): Result<Question[]> {
  const enabledWords = new Map<string, ProfileWord>();
  for (const item of words) if (item.enabled) enabledWords.set(item.word.toLowerCase(), item);
  const variantsByWord = new Map<string, Variant[]>();
  const known = new Set(variants.map(item => item.word));
  for (const variant of variants) {
    if (variant.level !== level || !enabledWords.has(variant.word.toLowerCase()) || structuralReason(variant)) continue;
    if (ambiguityReason(variant, known)) continue;
    const key = variant.word.toLowerCase();
    const list = variantsByWord.get(key) ?? [];
    list.push(variant);
    variantsByWord.set(key, list);
  }
  const enabled = new Map<string, ProfileWord>();
  for (const [word] of variantsByWord) {
    const item = enabledWords.get(word);
    if (item) enabled.set(word, item);
  }
  if (enabled.size === 0) return { ok: false, code: 'EMPTY_POOL', message: '这档暂无可练的词。' };

  const oldestMistakes = [...mistakes].filter(mistake => mistake.pending)
    .sort((left, right) => left.lastPracticedAt - right.lastPracticedAt);
  const reserved: Array<{ word: string; mistake: Mistake }> = [];
  const reservedWords = new Set<string>();
  for (const mistake of oldestMistakes) {
    const key = mistake.word.toLowerCase();
    const available = variantsByWord.get(key);
    if (!available?.some(variant => mistakeCovers(variant, mistake)) || reservedWords.has(key)) continue;
    reserved.push({ word: key, mistake });
    reservedWords.add(key);
    if (reserved.length === 2) break;
  }
  const targetCount = Math.min(25, enabled.size);
  const selectedKeys = [...reserved.map(item => item.word)];
  const remaining = shuffled([...enabled.keys()].filter(key => !reservedWords.has(key)), random);
  selectedKeys.push(...remaining.slice(0, targetCount - selectedKeys.length));

  const questions: Question[] = [];
  for (const key of selectedKeys) {
    const candidates = variantsByWord.get(key)!;
    const wordMistakes = oldestMistakes.filter(item => item.word.toLowerCase() === key);
    let preferred = wordMistakes.flatMap(mistake => candidates.filter(item => item.id === mistake.variantId));
    if (preferred.length === 0) preferred = candidates.filter(item => wordMistakes.some(mistake => mistakeCovers(item, mistake)));
    if (preferred.length === 0) preferred = candidates.filter(item => !seenVariantIds.has(item.id));
    if (preferred.length === 0) preferred = candidates;
    const variant = preferred[randomIndex(random, preferred.length)];
    const questionBlanks = variant.blanks.map(blank => ({ ...blank, options: shuffled(blank.options, random) as unknown as Four<string> }));
    const profileWord = enabled.get(key)!;
    questions.push({ ...variant, questionId: newId(), ...(profileWord.meaning ? { meaning: profileWord.meaning } : {}), blanks: questionBlanks });
  }
  return { ok: true, value: questions };
}
