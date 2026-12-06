import type {
  Coverage, Generation, Level, ProfileWord, Result, RuleSet, SchoolCatalog, SchoolWord, Variant, WordPreview,
} from '../../docs/superpowers/specs/spelling-v1';
import { generate } from './generator';

const LEVELS: readonly Level[] = ['low', 'medium', 'high'];
const ENGLISH_WORD = /^[A-Za-z]+$/;
const CHINESE = /[\u3400-\u9fff]/;

type PreviewWord = SchoolWord;
type ImportPlan = { words: ProfileWord[]; variants: Variant[]; added: number; duplicates: number };

function parseLine(raw: string): { entry?: PreviewWord; reason?: string } {
  const value = raw.trim();
  if (!value) return {};
  const match = value.match(/^([A-Za-z]+)(?:[ \t]+(.*))?$/);
  if (!match) return { reason: '请填写一个英文单词；短语或符号暂时无法确认。' };
  const word = match[1].toLowerCase();
  const meaning = match[2]?.trim();
  if (meaning && (!/^[\u3400-\u9fff]/.test(meaning) || /[\r\n]/.test(meaning))) {
    return { reason: '释义应以中文开头并保持在同一行。' };
  }
  return { entry: { word, ...(meaning ? { meaning } : {}) } };
}

export function previewText(text: string, existing: readonly ProfileWord[] = []): WordPreview[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const seen = new Set(existing.map(item => item.word.toLowerCase()));
  const previews: WordPreview[] = [];
  normalized.split('\n').forEach((raw, index) => {
    if (!raw.trim()) return;
    const parsed = parseLine(raw);
    if (!parsed.entry) {
      previews.push({ line: index + 1, raw, status: 'invalid', reason: parsed.reason });
      return;
    }
    const duplicate = seen.has(parsed.entry.word);
    seen.add(parsed.entry.word);
    previews.push({
      line: index + 1,
      raw,
      entry: parsed.entry,
      status: duplicate ? 'duplicate' : 'new',
      ...(duplicate ? { reason: '这个单词已经存在，按重复项处理。' } : {}),
    });
  });
  return previews;
}

function normalizeEntry(value: SchoolWord): SchoolWord | undefined {
  if (!value || typeof value !== 'object' || typeof value.word !== 'string' || !ENGLISH_WORD.test(value.word.trim())) return undefined;
  if (typeof value.meaning !== 'undefined' && typeof value.meaning !== 'string') return undefined;
  const word = value.word.trim().toLowerCase();
  const meaning = value.meaning?.trim() ?? '';
  if (/[\r\n]/.test(meaning) || (meaning && !CHINESE.test(meaning))) return undefined;
  return { word, ...(meaning ? { meaning } : {}) };
}

export function planImport(
  existing: readonly ProfileWord[], entries: readonly SchoolWord[], rules: RuleSet,
): Result<ImportPlan> {
  const normalized: SchoolWord[] = [];
  for (const entry of entries) {
    const item = normalizeEntry(entry);
    if (!item) return { ok: false, code: 'INVALID_INPUT', message: '有单词或释义格式不正确，未导入任何内容。' };
    normalized.push(item);
  }
  const known = new Set(existing.map(item => item.word.toLowerCase()));
  const newEntries: SchoolWord[] = [];
  let duplicates = 0;
  for (const entry of normalized) {
    if (known.has(entry.word)) duplicates++;
    else {
      known.add(entry.word);
      newEntries.push(entry);
    }
  }
  const nextWords = [...existing.map(item => ({ ...item }))];
  const nextVariants: Variant[] = [];
  for (const entry of newEntries) {
    const generated: Generation = generate(entry, rules);
    nextWords.push({ word: entry.word, meaning: entry.meaning ?? '', enabled: true, source: 'personal' });
    nextVariants.push(...generated.variants);
  }
  return {
    ok: true,
    value: { words: nextWords, variants: nextVariants, added: newEntries.length, duplicates },
  };
}

export function setWordEnabled(words: readonly ProfileWord[], word: string, enabled: boolean): ProfileWord[] {
  const key = word.trim().toLowerCase();
  const index = words.findIndex(item => item.word.toLowerCase() === key);
  if (index < 0 || words[index].enabled === enabled) return words as ProfileWord[];
  return words.map((item, current) => current === index ? { ...item, enabled } : item);
}

export function mergeSchoolWords(existing: readonly ProfileWord[], catalog: SchoolCatalog): ProfileWord[] {
  const current = new Map(existing.map((item, index) => [item.word.toLowerCase(), { index, item }]));
  const output = existing.map(item => ({ ...item }));
  for (const entry of catalog.words) {
    const key = entry.word.toLowerCase();
    const found = current.get(key);
    if (found) {
      if (found.item.source === 'personal') continue;
      output[found.index] = { ...found.item, word: key, meaning: entry.meaning ?? '' };
    } else {
      current.set(key, { index: output.length, item: { word: key, enabled: true, source: 'school' } });
      output.push({ word: key, ...(entry.meaning ? { meaning: entry.meaning } : { meaning: '' }), enabled: true, source: 'school' });
    }
  }
  return output;
}

export function coverage(words: readonly ProfileWord[], rules: RuleSet): Coverage[] {
  const unique = new Map<string, ProfileWord>();
  for (const item of words) if (item.enabled) unique.set(item.word.toLowerCase(), item);
  const counts: Coverage[] = LEVELS.map(level => ({ level, eligibleWordCount: 0, skipped: [] }));
  for (const item of unique.values()) {
    const result = generate(item, rules);
    for (const count of counts) {
      if (result.variants.some(variant => variant.level === count.level)) count.eligibleWordCount++;
      else count.skipped.push({ word: item.word, reason: result.skipped[count.level] ?? 'noVerifiedVariant' });
    }
  }
  return counts;
}
