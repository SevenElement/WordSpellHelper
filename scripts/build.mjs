import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = resolve(root, 'content/school-words.json');
const rulesPath = resolve(root, 'content/reviewed-rules.json');
const generatorPath = resolve(root, 'src/modules/generator.ts');
const templatePath = resolve(root, 'src/index.template.html');
const stylesheetPath = resolve(root, 'src/app.css');
const outputPath = resolve(root, 'dist/index.html');
const gameAssetFiles = new Map([
  ['__GAME_ASSET_BATTLE_BACKGROUND__', 'battle-background.webp'],
  ['__GAME_ASSET_BLUE_GUARD__', 'blue-guard.webp'],
  ['__GAME_ASSET_BLUE_ARCHER__', 'blue-archer.webp'],
  ['__GAME_ASSET_BLUE_SPEARMAN__', 'blue-spearman.webp'],
  ['__GAME_ASSET_BLUE_MINER__', 'blue-miner.webp'],
  ['__GAME_ASSET_ORANGE_RAIDER__', 'orange-raider.webp'],
  ['__GAME_ASSET_ORANGE_HEAVY__', 'orange-heavy.webp'],
  ['__GAME_ASSET_ORANGE_CROSSBOW__', 'orange-crossbow.webp'],
  ['__GAME_ASSET_ORANGE_MAGMA__', 'orange-magma.webp'],
  ['__GAME_ASSET_BOSS__', 'boss.webp'],
]);

async function inlineGameAssets(bundle) {
  let output = bundle;
  for (const [marker, fileName] of gameAssetFiles) {
    const bytes = await readFile(resolve(root, 'src/assets/game', fileName));
    const mime = fileName.endsWith('.webp') ? 'image/webp' : 'image/png';
    output = output.replaceAll(marker, `data:${mime};base64,${bytes.toString('base64')}`);
  }
  if (output.includes('__GAME_ASSET_')) throw new Error('游戏图片没有全部嵌入离线页面');
  return output;
}

export function validateCatalog(raw, sourceName = 'content/school-words.json') {
  let catalog;
  try {
    catalog = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${sourceName}: JSON 格式错误：${message}`);
  }
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
    throw new Error(`${sourceName}: 根节点必须是对象`);
  }
  const catalogKeys = Object.keys(catalog);
  const extraCatalogKey = catalogKeys.find(key => !['schemaVersion', 'words'].includes(key));
  if (extraCatalogKey !== undefined) throw new Error(`${sourceName}: 不支持的字段 ${extraCatalogKey}`);
  if (catalog.schemaVersion !== 1) {
    throw new Error(`${sourceName}: schemaVersion 必须为 1`);
  }
  if (!Array.isArray(catalog.words)) {
    throw new Error(`${sourceName}: words 必须是数组`);
  }
  const seen = new Set();
  catalog.words.forEach((entry, index) => {
    const location = `${sourceName}: words[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${location} 必须是对象`);
    }
    const extraEntryKey = Object.keys(entry).find(key => !['word', 'meaning'].includes(key));
    if (extraEntryKey !== undefined) throw new Error(`${location} 不支持的字段 ${extraEntryKey}`);
    if (typeof entry.word !== 'string' || !/^[a-z]+$/.test(entry.word)) {
      throw new Error(`${location}.word 必须是规范小写英文字母`);
    }
    if (entry.meaning !== undefined && (typeof entry.meaning !== 'string' || entry.meaning.trim() !== entry.meaning || /[\r\n]/.test(entry.meaning) || (entry.meaning && !/[\u3400-\u9fff]/.test(entry.meaning)))) {
      throw new Error(`${location}.meaning 必须是单行中文释义，可留空`);
    }
    const key = entry.word.toLowerCase();
    if (seen.has(key)) throw new Error(`${location}.word 与前面的词重复：${entry.word}`);
    seen.add(key);
  });
  return catalog;
}

export function safeJsonForHtml(value) {
  return JSON.stringify(value)
    .replaceAll('&', '\\u0026')
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

export function renderHtml({ template, css, app, catalog, rules }) {
  if (!rules || typeof rules !== 'object') throw new Error('必须提供核对过的出题资料');
  const replacements = new Map([
    ['<!-- INLINE_CSS -->', css],
    ['<!-- INLINE_CATALOG -->', safeJsonForHtml(catalog)],
    ['<!-- INLINE_RULES -->', safeJsonForHtml(rules)],
    ['/* INLINE_APP */', app],
  ]);
  for (const marker of replacements.keys()) {
    const first = template.indexOf(marker);
    if (first < 0 || template.indexOf(marker, first + marker.length) >= 0) {
      throw new Error(`模板标记必须且只能出现一次：${marker}`);
    }
  }
  const markerPattern = /<!-- INLINE_CSS -->|<!-- INLINE_CATALOG -->|<!-- INLINE_RULES -->|\/\* INLINE_APP \*\//g;
  return template.replace(markerPattern, marker => replacements.get(marker));
}

async function validateReviewedRules(raw, source) {
  let rules;
  try {
    rules = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${source}: JSON 格式错误：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)
    || Object.keys(rules).some(key => !['version', 'reviewed'].includes(key))) {
    throw new Error(`${source}: 出题资料只允许 version 和 reviewed 字段`);
  }
  if (!Array.isArray(rules.reviewed)) throw new Error(`${source}: reviewed 必须是数组`);
  const compiled = await build({ entryPoints: [generatorPath], bundle: true, write: false, format: 'cjs', platform: 'node', target: ['node24'] });
  const module = { exports: {} };
  new Function('module', 'exports', compiled.outputFiles[0].text)(module, module.exports);
  try {
    module.exports.validateRuleSet(rules);
  } catch (error) {
    throw new Error(`${source}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return rules;
}

export async function readBundledContent() {
  const dailyPath = resolve(root, 'content/daily-words.json');
  const dailyRulesPath = resolve(root, 'content/daily-rules.json');
  const [dailyText, schoolText, dailyRulesText, schoolRulesText] = await Promise.all(
    [dailyPath, catalogPath, dailyRulesPath, rulesPath].map(path => readFile(path, 'utf8')),
  );
  const daily = validateCatalog(dailyText, dailyPath);
  const school = validateCatalog(schoolText, catalogPath);
  const byWord = new Map(daily.words.map(item => [item.word, item]));
  for (const item of school.words) {
    if (item.meaning || !byWord.has(item.word)) byWord.set(item.word, item);
  }
  const starterRules = await validateReviewedRules(dailyRulesText, dailyRulesPath);
  const schoolRules = await validateReviewedRules(schoolRulesText, rulesPath);
  const version = Math.max(starterRules.version, schoolRules.version);
  const combined = [...schoolRules.reviewed, ...starterRules.reviewed].map(rule => ({ ...rule, rulesVersion: version }));
  const rules = await validateReviewedRules(JSON.stringify({ version, reviewed: combined }), '合并出题资料');
  return { catalog: { schemaVersion: 1, words: [...byWord.values()] }, rules };
}

async function main() {
  const { catalog, rules } = await readBundledContent();
  const bundled = await build({
    entryPoints: [resolve(root, 'src/main.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: ['es2022'],
    charset: 'utf8',
    minify: true,
  });
  const appBundle = await inlineGameAssets(bundled.outputFiles[0].text);
  const [template, css] = await Promise.all([
    readFile(templatePath, 'utf8'),
    readFile(stylesheetPath, 'utf8'),
  ]);
  const html = renderHtml({ template, css, app: appBundle, catalog, rules });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, html, 'utf8');
  console.log(`已生成 ${outputPath}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
