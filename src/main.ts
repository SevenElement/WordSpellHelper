import type {
  Action, Command, Coverage, Level, MountGame, PracticeSnapshot, Profile, ProfileRef, ProfileWord, Question, Result, RuleSet, Session,
} from '../docs/superpowers/specs/spelling-v1';
import { previewText } from './modules/words';
import { createIndexedDbApp } from './modules/local-app';
import { PracticeTimer } from './modules/practice-timer';
import { createPracticeFeed, type PracticeFeedController } from './modules/practice-feed';
import { mountGameExtension } from './modules/practice-feed';
import { getBossBattleSnapshot, mountPracticeGame, recordPracticeAnswerSubmission, setPracticeBattleEnabled } from './modules/practice-game';
import { mountBossChallenge } from './modules/boss-challenge';
import { chooseEnglishVoice, speakEnglishWord, announceQuestion, cancelWordSpeech } from './modules/speech-voice';
type Release = () => void;

interface SchoolCatalog { schemaVersion: 1; words: Array<{ word: string; meaning?: string }> }
const catalogNode = document.querySelector<HTMLScriptElement>('#school-catalog');
const rulesNode = document.querySelector<HTMLScriptElement>('#reviewed-rules');
const startupNode = document.querySelector<HTMLElement>('#startup-message');
const appNode = document.querySelector<HTMLElement>('#app');
if (!catalogNode || !rulesNode || !startupNode || !appNode) throw new Error('启动页面结构不完整');

function parsed<T>(node: HTMLScriptElement, label: string): T {
  try { return JSON.parse(node.textContent || '') as T; }
  catch { throw new Error(`${label}读取失败。请重新下载完整的练习文件。`); }
}
const catalog = parsed<SchoolCatalog>(catalogNode, '学校词库');
const rules = parsed<RuleSet>(rulesNode, '题目资料');
if (catalog.schemaVersion !== 1 || !Array.isArray(catalog.words) || !rules || !Array.isArray(rules.reviewed)) {
  throw new Error('随包资料格式不正确');
}
const app = createIndexedDbApp({ schoolCatalog: catalog, ruleSet: rules });
const writerId = crypto.randomUUID();
const LAST_PROFILE_STORAGE_KEY = 'wordspellhelper:last-profile-id:v1';
const clock = { nowMs: () => Date.now(), monotonicMs: () => performance.now() };
let timer = new PracticeTimer(clock);
let profiles: Profile[] = [];
let profile: Profile | undefined;
let session: Session | undefined;
let attempts: Array<{ questionId: string; blankIndex: number; ordinal: number; choice: string; correct: boolean }> = [];
let canWrite = false;
let battlePaused = false;
let words: ProfileWord[] = [];
let coverageRows: Coverage[] = [];
let wordSearch = '';
let wordPage = 0;
const WORDS_PER_PAGE = 50;
let pending = false;
let pendingElapsedMs = 0;
let autoCheckpoint: ReturnType<typeof setInterval> | undefined;
let battleEndPolling: ReturnType<typeof setInterval> | undefined;
let phaseProgressionPolling: ReturnType<typeof setInterval> | undefined;
let phaseProgressionKey = '';
let phaseProgressionRemaining = 0;
let preview: ReturnType<typeof previewText> = [];
let backupText = '';
let restoreNickname = '';
let restoreTargetId = '';
let gameRelease: Release | undefined;
let bossChallengeRelease: Release | undefined;
let importText = '';
let selectedLevel: Level = 'low';
let screen: 'home' | 'practice' = 'home';
let homeTab: 'start' | 'words' | 'rank' | 'backup' = 'start';
let switchUserOpen = false;
let practiceQuestionHost: HTMLElement | undefined;
let practiceQuestionSessionId: string | undefined;
let practiceMeta: HTMLElement | undefined;
let practiceQuestionMinHeight = 0;
let practiceFeed: PracticeFeedController | undefined;
let releaseFeed: (() => void) | undefined;
let latestFeedSnapshot: PracticeSnapshot | undefined;
declare global { interface Window { __wordSpellMountGame?: MountGame } }
let failedCommand: Command | undefined;
let backupPreview: Awaited<ReturnType<typeof app.inspectBackup>> extends Result<infer T> ? T | undefined : never;
let message = '';
let errorMessage = '';
let storageError = false;
let appMode = 'browser';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}
function button(label: string, action: () => void | Promise<void>, className = ''): HTMLButtonElement {
  const item = node('button', label, className);
  item.type = 'button';
  item.addEventListener('click', () => { void action(); });
  return item;
}
function showError(error: unknown): void { errorMessage = error instanceof Error ? error.message : String(error); render(); }
function showResultError(result: { ok: false; code?: string; message: string }): void { errorMessage = result.message; storageError = result.code === 'STORAGE_FAILED'; render(); }
function ref(): ProfileRef { return { profileId: profile!.id, generation: profile!.generation }; }
function rememberProfile(id: string): void {
  try {
    if (id) window.localStorage.setItem(LAST_PROFILE_STORAGE_KEY, id);
    else window.localStorage.removeItem(LAST_PROFILE_STORAGE_KEY);
  } catch { /* The app still works when browser storage is unavailable. */ }
}
function rememberedProfileId(): string {
  try { return window.localStorage.getItem(LAST_PROFILE_STORAGE_KEY) ?? ''; }
  catch { return ''; }
}
function clearActiveSession(sessionId: string): void {
  if (profile?.activeSession === sessionId) profile = { ...profile, activeSession: null };
}
function resultValue<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.message);
  return result.value;
}
async function refreshProfiles(): Promise<void> {
  const opened = resultValue(await app.open());
  profiles = opened.profiles;
  appMode = opened.mode;
}
async function selectProfile(id: string): Promise<void> {
  cancelWordSpeech();
  battlePaused = false;
  pendingElapsedMs = 0;
  if (!id) {
    rememberProfile('');
    switchUserOpen = true;
    profile = undefined; session = undefined; words = []; coverageRows = []; preview = [];
    wordSearch = ''; wordPage = 0; screen = 'home'; homeTab = 'start'; render(); return;
  }
  gameRelease?.(); gameRelease = undefined;
  releaseFeed?.(); releaseFeed = undefined; practiceFeed = undefined; latestFeedSnapshot = undefined;
  session = undefined; attempts = []; canWrite = false; preview = []; backupText = ''; backupPreview = undefined;
  restoreNickname = ''; restoreTargetId = ''; importText = ''; wordSearch = ''; wordPage = 0; coverageRows = [];
  screen = 'home'; homeTab = 'start';
  profile = resultValue(await app.selectProfile(id));
  switchUserOpen = false;
  rememberProfile(id);
  words = resultValue(await app.listWords(ref()));
  coverageRows = resultValue(await app.coverage(ref()));
  selectedLevel = profile.lastLevel;
  if (profile.activeSession) await loadSession(profile.activeSession);
  errorMessage = ''; message = '';
  render();
}
async function loadSession(id: string, takeOver = false): Promise<void> {
  const resumed = resultValue(await app.resume(ref(), id, writerId));
  session = resumed.progress.session;
  const battle = getBossBattleSnapshot();
  battlePaused = battle.sessionId === session.id && battle.paused;
  attempts = resumed.progress.attempts;
  initializePracticeFeed(session);
  canWrite = resumed.canWrite;
  if (takeOver && !canWrite && session.phase !== 'finished' && session.phase !== 'endedEarly') {
    session = resultValue(await app.takeOver(ref(), id, writerId, session.writeVersion));
    canWrite = true;
  }
  timer = new PracticeTimer(clock, session.elapsedMs);
  pendingElapsedMs = 0;
  if (canWrite) timer.setConditions({ phase: session.phase, visible: document.visibilityState === 'visible' && screen === 'practice' && !battlePaused, canWrite });
}

function initializePracticeFeed(value: Session): void {
  if (practiceFeed && latestFeedSnapshot?.sessionId === value.id && latestFeedSnapshot.revision === value.feedRevision) return;
  releaseFeed?.();
  practiceFeed = createPracticeFeed(value);
  latestFeedSnapshot = undefined;
  releaseFeed = practiceFeed.feed.subscribe(snapshot => { latestFeedSnapshot = snapshot; });
}

function recordForQuestion(question: Question, blankIndex: number) {
  return attempts.filter(item => item.questionId === question.questionId && item.blankIndex === blankIndex).sort((a, b) => a.ordinal - b.ordinal);
}
function activeQuestion(): Question | undefined { return session?.questions[session.questionIndex]; }
function formatQuestion(question: Question): HTMLElement {
  const display = node('h1', undefined, 'word-display');
  if (session?.phase === 'answer' && recordForQuestion(question, session.blankIndex).some(item => !item.correct)) display.classList.add('wrong-flash');
  const values = Array.from(question.word);
  const blankByStart = new Map(question.blanks.map((blank, index) => [blank.start, { blank, index }]));
  for (let i = 0; i < values.length;) {
    const current = blankByStart.get(i);
    if (!current) { display.append(node('span', values[i])); i++; continue; }
    const { blank, index } = current;
    let value = blank.answer;
    if (session?.phase === 'answer' || session?.phase === 'awaitReveal') {
      if (index < session.blankIndex) value = blank.answer;
      else if (index === session.blankIndex) {
        const tried = recordForQuestion(question, index);
        if (session.phase === 'awaitReveal') value = blank.answer;
        else if (tried.length) value = tried.at(-1)?.choice ?? '_'.repeat(blank.length);
        else value = '_'.repeat(blank.length);
      } else value = '_'.repeat(blank.length);
    }
    const slot = node('span', value, 'blank-slot');
    slot.dataset.blank = String(index);
    if (index < session!.currentBlanks.length || (session!.phase === 'awaitReveal' && index === session!.blankIndex)) slot.classList.add('correct');
    const currentAttempts = recordForQuestion(question, index);
    if (currentAttempts.length && !currentAttempts.at(-1)?.correct && index === session?.blankIndex
      && session?.phase === 'answer') slot.classList.add('wrong');
    display.append(slot);
    i += blank.length;
  }
  return display;
}
function mountNotice(target: HTMLElement): void {
  if (errorMessage) target.append(node('p', errorMessage, 'notice error'));
  else if (message) target.append(node('p', message, 'notice'));
  if (storageError && profile) target.append(button('下载最近一次成功保存的备份', async () => downloadLatestBackup(), 'secondary-button'));
}
function renderHome(root: HTMLElement): void {
  const header = node('header', undefined, 'app-header');
  header.append(node('div', 'Aa', 'brand-icon'), node('strong', '拼写练习簿'));
  const nav = node('nav', undefined, 'main-nav');
  const tabs: Array<[typeof homeTab, string]> = [['start', '练习'], ['words', '词库'], ['rank', '战绩'], ['backup', '备份']];
  for (const [key, label] of tabs) {
    const tab = button(label, () => { homeTab = key; message = ''; errorMessage = ''; render(); }, key === homeTab ? 'nav-active' : 'nav-button');
    nav.append(tab);
  }
  header.append(nav); root.append(header);
  root.append(node('p', `学校词库 ${catalog.words.length} 个 · ${appMode === 'browser' ? '本机自动保存' : '请定期下载备份'}`, 'muted'));
  storageModeNotice(root);
  const profileBox = node('section', undefined, profile && !switchUserOpen ? 'profile-bar profile-bar-compact' : 'profile-bar');
  if (profile && !switchUserOpen) {
    profileBox.append(node('span', `当前用户：${profile.nickname}`, 'profile-current'));
    profileBox.append(button('切换用户', () => { switchUserOpen = true; render(); }, 'secondary-button'));
  } else {
    if (profile) profileBox.append(node('span', `当前用户：${profile.nickname}`, 'profile-current'));
    const picker = node('select'); picker.id = 'nickname'; picker.setAttribute('aria-label', '选择昵称');
    const empty = node('option', '选择昵称'); empty.value = ''; picker.append(empty);
    for (const item of profiles) { const option = node('option', item.nickname); option.value = item.id; option.selected = item.id === profile?.id; picker.append(option); }
    picker.addEventListener('change', () => { void selectProfile(picker.value).catch(showError); });
    const pickerLabel = node('label', '选择昵称'); pickerLabel.htmlFor = picker.id;
    profileBox.append(pickerLabel, picker);
    const createLabel = node('label', '新昵称'); createLabel.htmlFor = 'new-nickname';
    const createInput = node('input'); createInput.id = 'new-nickname'; createInput.setAttribute('aria-label', '新昵称'); createInput.maxLength = 24; createInput.placeholder = '第一次使用时填写';
    profileBox.append(createLabel, createInput, button('创建昵称', async () => {
      const created = await app.createProfile(createInput.value);
      if (!created.ok) return showResultError(created);
      await refreshProfiles(); await selectProfile(created.value.id);
    }, 'secondary-button'));
    if (profile) profileBox.append(button('收起', () => { switchUserOpen = false; render(); }, 'secondary-button'));
  }
  root.append(profileBox);
  mountNotice(root);
  if (!profile) {
    root.append(node('p', '创建或选择昵称并开始练习后，会进入答题出兵的方块小队战场。', 'muted'));
    if (homeTab === 'backup') renderBackupPanel(root);
    return;
  }
  if (homeTab === 'start') renderPracticeSetup(root);
  else if (homeTab === 'words') renderWordLibrary(root);
  else if (homeTab === 'backup') renderBackupPanel(root);
  else void renderRanksPage(root);
}
function renderPracticeSetup(root: HTMLElement): void {
  root.append(node('h1', '选好难度，开始补全单词'));
  const levels = node('div', undefined, 'level-picks');
  for (const [value, label, hint] of [
    ['low', '低档', '补 1 个字母'], ['medium', '中档', '补一组字母'], ['high', '高档', '依次补 2 处'],
  ] as const) {
    levels.append(button(`${label}\n${hint}`, () => { selectedLevel = value; render(); }, value === selectedLevel ? 'level-card selected' : 'level-card'));
  }
  root.append(levels);
  const count = Math.min(25, coverageCount(selectedLevel));
  const activeAtRender = profile!.activeSession && session ? { sessionId: session.id, writeVersion: session.writeVersion } : null;
  const startLabel = activeAtRender ? `结束原局并新开 · ${count} 题` : `开始练习 · ${count} 题`;
  const startButton = button(startLabel, async () => {
    const currentProfile = profile!;
    const expected = activeAtRender;
    if (expected && !window.confirm('结束原局并新开吗？原局会保留在历史中。')) return;
    const result = await app.start(ref(), selectedLevel, expected, crypto.randomUUID(), writerId);
    if (!result.ok) return showResultError(result);
    profile = { ...currentProfile, lastLevel: selectedLevel, activeSession: result.value.id };
    session = result.value; screen = 'practice'; battlePaused = false; attempts = []; canWrite = true; initializePracticeFeed(session); timer = new PracticeTimer(clock);
    await loadSession(session.id); canWrite = true; render();
  }, 'primary-button start-button');
  root.append(startButton);
  startButton.disabled = count === 0 || Boolean(profile!.activeSession && !session);
  if (profile!.activeSession && session && !['finished', 'endedEarly'].includes(session.phase)) {
    root.append(node('p', `你上次还在第 ${session.questionIndex + 1} 题。`, 'notice'));
    root.append(button('继续上次练习', async () => {
      screen = 'practice';
      if (!canWrite) {
        if (!window.confirm('另一页可能正在练习。接手后那一页将不能再保存。确定接手吗？')) return;
        await loadSession(session!.id, true);
      } else timer.setConditions({ phase: session!.phase, visible: document.visibilityState === 'visible' && screen === 'practice' && !battlePaused, canWrite });
      initializePracticeFeed(session!);
      render();
    }, 'secondary-button'));
  }
  const coverageList = node('div', undefined, 'coverage-cards');
  for (const item of coverageRows) coverageList.append(node('span', `${item.level === 'low' ? '低' : item.level === 'medium' ? '中' : '高'}档 · ${item.eligibleWordCount} 词`, 'coverage-pill'));
  root.append(coverageList);
}
function renderWordLibrary(root: HTMLElement): void {
  root.append(node('h1', '词库'), node('p', '每行一个英文词，可以在后面加上中文释义。先预览，再确认加入。', 'muted'));
  const text = node('textarea'); text.setAttribute('aria-label', '导入单词'); text.rows = 5; text.placeholder = 'apple 苹果\nbirthday 生日'; text.value = importText;
  text.addEventListener('input', () => { importText = text.value; preview = []; });
  const file = node('input'); file.type = 'file'; file.accept = '.txt,text/plain'; file.setAttribute('aria-label', '选择单词文件');
  file.addEventListener('change', () => { void file.files?.[0]?.text().then(value => { importText = value; preview = []; render(); }); });
  root.append(node('label', '粘贴词表'), text, node('label', '或选择 UTF-8 文本文件'), file,
    button('预览导入', async () => {
      const existing = resultValue(await app.listWords(ref()));
      preview = previewText(importText, existing);
      message = `识别 ${preview.filter(item => item.status === 'new').length} 个新词，${preview.filter(item => item.status === 'duplicate').length} 个重复，${preview.filter(item => item.status === 'invalid').length} 行待修正。`;
      errorMessage = ''; render();
    }, 'secondary-button'));
  if (preview.length) {
    const list = node('ul', undefined, 'preview-list');
    for (const item of preview) {
      const detail = item.entry ? `${item.entry.word}${item.entry.meaning ? ` · ${item.entry.meaning}` : ''}` : item.reason ?? '空行';
      list.append(node('li', `第 ${item.line} 行：${detail}（${item.status === 'new' ? '新词' : item.status === 'duplicate' ? '重复' : '待修正'}）`));
    }
    root.append(list, button('确认导入', async () => {
      const entries = preview.filter(item => item.status === 'new' && item.entry).map(item => item.entry!);
      if (!entries.length) { message = '没有可新增的单词。'; render(); return; }
      const outcome = resultValue(await app.importWords(ref(), entries));
      message = `已加入 ${outcome.added} 个词。`; preview = []; importText = '';
      words = resultValue(await app.listWords(ref())); coverageRows = resultValue(await app.coverage(ref())); render();
    }, 'primary-button'));
  }
  root.append(node('h2', `已加入 ${words.length} 个词`));
  const search = node('input'); search.type = 'search'; search.setAttribute('aria-label', '查找单词');
  search.placeholder = '按英文或中文释义查找'; search.value = wordSearch;
  search.addEventListener('input', () => {
    const cursor = search.selectionStart ?? search.value.length;
    wordSearch = search.value; wordPage = 0; render();
    const replacement = document.querySelector<HTMLInputElement>('[aria-label="查找单词"]');
    replacement?.focus(); replacement?.setSelectionRange(cursor, cursor);
  });
  root.append(node('label', '查找单词或释义'), search);
  const normalizedSearch = wordSearch.trim().toLocaleLowerCase();
  const filteredWords = normalizedSearch
    ? words.filter(word => word.word.toLocaleLowerCase().includes(normalizedSearch)
      || (word.meaning ?? '').toLocaleLowerCase().includes(normalizedSearch))
    : words;
  const pageCount = Math.max(1, Math.ceil(filteredWords.length / WORDS_PER_PAGE));
  wordPage = Math.min(wordPage, pageCount - 1);
  const from = wordPage * WORDS_PER_PAGE;
  const pageWords = filteredWords.slice(from, from + WORDS_PER_PAGE);
  const status = node('p', filteredWords.length
    ? `第 ${wordPage + 1} 页，共 ${pageCount} 页 · 显示 ${from + 1}–${from + pageWords.length}，匹配 ${filteredWords.length} 个词`
    : '没有找到符合条件的单词。', 'word-page-status muted');
  root.append(status);
  const levelNames = { low: '低', medium: '中', high: '高' };
  const coveredByLevel = new Map<Level, Set<string>>();
  const skippedByLevel = new Map<Level, Map<string, string>>();
  for (const level of ['low', 'medium', 'high'] as const) {
    coveredByLevel.set(level, new Set(rules.reviewed.filter(variant => variant.level === level).map(variant => variant.word)));
  }
  for (const group of coverageRows) skippedByLevel.set(group.level, new Map(group.skipped.map(item => [item.word, item.reason])));
  const reasonLabels = { noVerifiedVariant: '无核对题', ambiguous: '拼法有歧义', insufficientOptions: '选项不足' };
  const list = node('ul', undefined, 'word-list');
  for (const word of pageWords) {
    const row = node('li', undefined, 'word-row');
    const enabled = node('input'); enabled.type = 'checkbox'; enabled.checked = word.enabled; enabled.setAttribute('aria-label', `练习 ${word.word}`);
    enabled.addEventListener('change', () => { void app.setWordEnabled(ref(), word.word, enabled.checked).then(async result => {
      if (!result.ok) return showResultError(result);
      words = resultValue(await app.listWords(ref())); coverageRows = resultValue(await app.coverage(ref())); render();
    }); });
    const wordText = node('span', `${word.word}${word.meaning ? ` · ${word.meaning}` : ''}`, 'word-row-label');
    const statuses = node('small', word.enabled
      ? (['low', 'medium', 'high'] as const).map(level => {
        if (coveredByLevel.get(level)?.has(word.word)) return `${levelNames[level]}档可练`;
        const reason = skippedByLevel.get(level)?.get(word.word);
        return `${levelNames[level]}档${reason ? reasonLabels[reason as keyof typeof reasonLabels] : '暂无题型'}`;
      }).join(' · ')
      : '已停用', 'word-coverage-status');
    row.append(enabled, node('div', undefined, 'word-row-content'));
    row.lastElementChild!.append(wordText, statuses);
    list.append(row);
  }
  root.append(list);
  const pager = node('div', undefined, 'word-pager');
  const previous = button('上一页', () => { wordPage = Math.max(0, wordPage - 1); render(); }, 'secondary-button');
  previous.disabled = wordPage === 0;
  const next = button('下一页', () => { wordPage = Math.min(pageCount - 1, wordPage + 1); render(); }, 'secondary-button');
  next.disabled = wordPage >= pageCount - 1;
  pager.append(previous, next); root.append(pager);
  const coverageBox = node('section', undefined, 'coverage-details');
  coverageBox.append(node('h2', '各档可练数量与待补题'));
  const names = { low: '低档', medium: '中档', high: '高档' };
  const reasons = { noVerifiedVariant: '还没有核对过的题型', ambiguous: '可能有不止一种拼法', insufficientOptions: '凑不出四个可靠选项' };
  for (const group of coverageRows) {
    const details = node('details'); details.append(node('summary', `${names[group.level]}：${group.eligibleWordCount} 个可练，${group.skipped.length} 个待补`));
    if (group.skipped.length) {
      const previewSkipped = group.skipped.slice(0, 50);
      for (const item of previewSkipped) details.append(node('p', `${item.word}：${reasons[item.reason as keyof typeof reasons]}`));
      if (group.skipped.length > previewSkipped.length) details.append(node('p', `另有 ${group.skipped.length - previewSkipped.length} 个未显示；在上方查找该词，会同时显示缺题原因。`));
    } else details.append(node('p', '当前单词都能练。'));
    coverageBox.append(details);
  }
  root.append(coverageBox);
}
function localDateStamp(value = new Date()): string {
  const part = (number: number) => String(number).padStart(2, '0');
  return `${value.getFullYear()}-${part(value.getMonth() + 1)}-${part(value.getDate())}`;
}
async function downloadArchive(archive: Awaited<ReturnType<typeof app.exportProfile>> extends Result<infer T> ? T : never): Promise<void> {
  const blob = new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const safeName = (profile?.nickname ?? archive.profile.nickname).replace(/[<>:"/\\|?*]/g, '_');
  const link = node('a', '下载备份'); link.href = url; link.download = `WordSpellHelper-${safeName}-${localDateStamp()}.json`;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function downloadLatestBackup(): Promise<void> {
  if (!profile) return;
  const exported = await app.exportProfile(ref());
  if (!exported.ok) { errorMessage = exported.message; render(); return; }
  await downloadArchive(exported.value);
  if (!failedCommand) { errorMessage = ''; storageError = false; message = '已下载最近一次成功保存的资料。'; }
  render();
}
function storageModeNotice(target: HTMLElement): void {
  if (appMode === 'manual') target.append(node('p', '手动备份模式：关闭或刷新页面会清除本机临时资料。请先下载备份，再操作。', 'notice warning'));
}
function renderBackupPanel(root: HTMLElement): void {
  root.append(node('h1', '备份与恢复'), node('p', '下载的 JSON 文件可以搬到另一台设备或另一种打开方式。恢复前会先检查文件。', 'muted'));
  if (profile) root.append(button('导出并下载备份', async () => {
    const archive = resultValue(await app.exportProfile(ref())); backupText = JSON.stringify(archive, null, 2);
    await downloadArchive(archive); render();
  }, 'secondary-button'));
  else root.append(node('p', '选择备份文件即可在这台设备恢复昵称和练习记录。', 'muted'));
  root.append(node('label', '选择备份 JSON 文件'), backupFileInput());
  if (backupText) {
    const backup = node('textarea'); backup.setAttribute('aria-label', '备份 JSON'); backup.rows = 6; backup.value = backupText;
    root.append(node('label', '备份内容（也可粘贴 JSON 后检查）'), backup,
      button('检查备份', async () => {
        backupText = backup.value;
        const inspected = await app.inspectBackup(backupText);
        if (!inspected.ok) return showResultError(inspected);
        backupPreview = inspected.value; restoreNickname = backupPreview.archive.profile.nickname; restoreTargetId = '';
        message = `备份包含 ${backupPreview.wordCount} 个词、${backupPreview.sessionCount} 局。`;
        errorMessage = ''; render();
      }, 'secondary-button'));
  } else {
    root.append(button('检查备份', async () => { errorMessage = '请选择备份文件。'; render(); }, 'secondary-button'));
  }
  if (backupPreview) {
    const archive = backupPreview.archive;
    const previewBox = node('section', undefined, 'backup-preview');
    previewBox.append(node('h2', '检查结果'));
    previewBox.append(node('p', `昵称：${archive.profile.nickname} · ${archive.words.length} 个词 · ${archive.sessions.length} 局`));
    previewBox.append(node('p', `导出时间：${new Date(archive.exportedAt).toLocaleString()}`));
    const nameLabel = node('label', '恢复后的昵称'); nameLabel.htmlFor = 'restore-nickname';
    const nameInput = node('input'); nameInput.id = 'restore-nickname'; nameInput.setAttribute('aria-label', '恢复后的昵称');
    nameInput.value = restoreNickname || archive.profile.nickname;
    let restoreButton: HTMLButtonElement | undefined;
    nameInput.addEventListener('input', () => {
      restoreNickname = nameInput.value;
      if (!backupPreview!.sameIdExists) allowed = !profiles.some(person => person.nameKey === restoreNickname.normalize('NFKC').trim().toLowerCase());
      if (restoreButton) restoreButton.disabled = !allowed;
    });
    previewBox.append(nameLabel, nameInput);
    let replaceRef: ProfileRef | undefined;
    let allowed = !backupPreview.sameIdExists;
    if (backupPreview.sameIdExists) {
      const targetPicker = node('select'); targetPicker.setAttribute('aria-label', '覆盖哪个昵称');
      const prompt = node('option', '先选择与备份编号匹配的昵称'); prompt.value = ''; targetPicker.append(prompt);
      for (const person of profiles) { const option = node('option', person.nickname); option.value = person.id; targetPicker.append(option); }
      targetPicker.value = restoreTargetId;
      targetPicker.addEventListener('change', () => { restoreTargetId = targetPicker.value; render(); });
      previewBox.append(node('label', '覆盖档案'), targetPicker);
      const targetProfile = profiles.find(person => person.id === restoreTargetId && person.id === archive.profile.id);
      if (targetProfile) { replaceRef = { profileId: targetProfile.id, generation: targetProfile.generation }; allowed = true; }
      else previewBox.append(node('p', '请选择列表中与备份编号一致的档案，再覆盖。其他昵称会保留。', 'notice warning'));
    } else if (profiles.some(person => person.nameKey === (restoreNickname || archive.profile.nickname).normalize('NFKC').trim().toLowerCase())) {
      allowed = false;
      previewBox.append(node('p', '设备上已有同名但编号不同的昵称。请改一个新名字再恢复。', 'notice warning'));
    }
    restoreButton = button('恢复备份', async () => {
      if (!allowed) return;
      if (backupPreview!.sameIdExists && !window.confirm('覆盖这个编号对应的昵称资料？其他昵称不受影响。')) return;
      const target = replaceRef ? { kind: 'replace' as const, ref: replaceRef } : { kind: 'new' as const };
      const restored = await app.restore(backupPreview!, target, restoreNickname || archive.profile.nickname);
      if (!restored.ok) return showResultError(restored);
      await refreshProfiles(); await selectProfile(restored.value.id);
      homeTab = 'backup'; message = '备份已恢复。'; render();
    }, 'primary-button');
    restoreButton.disabled = !allowed;
    previewBox.append(restoreButton);
    root.append(previewBox);
  }

}
function backupFileInput(): HTMLInputElement {
  const input = node('input'); input.type = 'file'; input.accept = '.json,application/json'; input.setAttribute('aria-label', '导入备份文件');
  input.addEventListener('change', () => { void input.files?.[0]?.text().then(value => { backupText = value; backupPreview = undefined; render(); }); });
  return input;
}
function coverageCount(level: Level): number {
  return coverageRows.find(item => item.level === level)?.eligibleWordCount ?? 0;
}
async function renderRanksPage(root: HTMLElement): Promise<void> {
  root.append(node('h1', '战绩'), node('p', `${profile!.nickname} 的练习历史`, 'muted'));
  const historyResult = await app.history(ref());
  if (!historyResult.ok) { root.append(node('p', historyResult.message, 'notice error')); return; }
  const sessions = historyResult.value;
  if (!sessions.length) { root.append(node('p', '完成一局后，这里会显示成绩和每个词的作答情况。')); return; }
  const levels = node('select'); levels.setAttribute('aria-label', '战绩难度');
  for (const [value, label] of [['low', '低档'], ['medium', '中档'], ['high', '高档']] as const) {
    const option = node('option', label); option.value = value; levels.append(option);
  }
  levels.value = profile!.lastLevel;
  const countSelect = node('select'); countSelect.setAttribute('aria-label', '每局题数');
  const refreshCount = () => {
    const counts = [...new Set(sessions.filter(item => item.level === levels.value).map(item => item.questions.length))].sort((a,b) => a-b);
    countSelect.replaceChildren(...counts.map(count => { const option = node('option', `${count} 题`); option.value = String(count); return option; }));
  };
  refreshCount(); levels.addEventListener('change', refreshCount);
  root.append(node('label', '难度'), levels, node('label', '题数'), countSelect,
    button('查看前十名', async () => {
      if (!countSelect.value) return;
      const ranked = await app.ranks(ref(), levels.value as Level, Number(countSelect.value));
      if (!ranked.ok) return showResultError(ranked);
      const panel = node('section', undefined, 'history-panel'); panel.append(node('h2', '前十名'));
      for (const entry of ranked.value) panel.append(node('p', `第 ${entry.rank} 名 · ${entry.score} 分 · ${entry.seconds} 秒`));
      root.append(panel);
    }, 'secondary-button'), node('h2', '练习历史'));
  for (const item of sessions) {
    const score = item.completedWords.reduce((sum, word) => sum + word.points, 0);
    const details = node('details', undefined, 'history-entry');
    details.append(node('summary', `${item.level === 'low' ? '低' : item.level === 'medium' ? '中' : '高'}档 · ${item.questions.length} 题 · ${score} 分 · ${new Date(item.startedAt).toLocaleString()}${item.phase === 'endedEarly' ? ` · 提前结束，完成 ${item.completedWords.length} 题` : ''}`));
    details.addEventListener('toggle', () => {
      if (details.open && !details.dataset.loaded) {
        details.dataset.loaded = '1';
        void app.detail(ref(), item.id).then(result => {
          if (!result.ok) { details.append(node('p', result.message)); return; }
          const active = !['finished', 'endedEarly'].includes(item.phase);
          const lastVisible = active || item.phase === 'endedEarly' ? item.questionIndex + 1 : item.questions.length;
          for (let questionIndex = 0; questionIndex < lastVisible; questionIndex++) {
            const question = item.questions[questionIndex];
            const complete = item.completedWords.find(word => word.questionId === question.questionId);
            const currentPartial = questionIndex === item.questionIndex && !complete;
            const questionAttempts = result.value.attempts.filter(attempt => attempt.questionId === question.questionId);
            if (active && currentPartial && questionAttempts.length === 0 && item.currentBlanks.length === 0) continue;
            if (active && currentPartial) {
              details.append(node('strong', '当前未完成的题'));
              for (let index = 0; index < question.blanks.length; index++) {
                if (index < item.currentBlanks.length) {
                  const label = item.currentBlanks[index] === 'firstTry' ? '首答正确' : item.currentBlanks[index] === 'afterRetry' ? '重试答对' : '看了答案';
                  details.append(node('p', `空 ${index + 1}：${label}`));
                } else if (index === item.blankIndex) {
                  const choices = questionAttempts.filter(attempt => attempt.blankIndex === index)
                    .sort((left, right) => left.ordinal - right.ordinal).map(attempt => `${attempt.choice}${attempt.correct ? '（对）' : '（错）'}`).join(' → ') || '尚未作答';
                  details.append(node('p', `空 ${index + 1}：你的选择 ${choices}`));
                }
              }
              continue;
            }
            details.append(node('strong', `${question.word}${complete ? '' : ' · 部分完成'}`));
            const outcomes = complete?.blanks ?? (currentPartial ? item.currentBlanks : []);
            for (let index = 0; index < question.blanks.length; index++) {
              const attemptsForBlank = questionAttempts.filter(attempt => attempt.blankIndex === index)
                .sort((left, right) => left.ordinal - right.ordinal);
              const choices = attemptsForBlank.map(attempt => `${attempt.choice}${attempt.correct ? '（对）' : '（错）'}`).join(' → ') || '无作答';
              const outcome = outcomes[index];
              const label = outcome === 'firstTry' ? '首答正确' : outcome === 'afterRetry' ? '重试答对' : outcome === 'revealed' ? '看了答案' : '未完成';
              details.append(node('p', `空 ${index + 1}：${choices}；正确拼法 ${question.blanks[index].answer}；${label}`));
            }
          }
        });
      }
    });
    root.append(details);
  }
}

async function pausePracticeAndGoHome(): Promise<void> {
  if (!session || !profile || failedCommand) return;
  while (pending || visibilityWrite) await new Promise(resolve => window.setTimeout(resolve, 40));
  if (!session || !profile || failedCommand) return;
  if (session.phase === 'answer' && canWrite) {
    await doCommit({ kind: 'checkpoint' }, null);
    if (failedCommand || pending || visibilityWrite) return;
  }
  const selectedId = profile.id;
  screen = 'home';
  await selectProfile(selectedId);
  screen = 'home';
  releaseFeed?.(); releaseFeed = undefined; render();
}

async function doCommit(action: Action, blankIndex: number | null): Promise<void> {
  if (!session || !profile || !canWrite || pending || visibilityWrite) return;
  if (battlePaused && action.kind !== 'endEarly' && action.kind !== 'checkpoint') return;
  pending = true;
  if (action.kind !== 'checkpoint') cancelWordSpeech();
  const question = activeQuestion()!;
  let elapsedDeltaMs = 0;
  if (session.phase === 'answer') {
    elapsedDeltaMs = timer.checkpoint().elapsedDeltaMs + pendingElapsedMs;
    pendingElapsedMs = 0;
  }
  const command: Command = failedCommand ?? {
    ...ref(), writerId, sessionId: session.id, expectedVersion: session.writeVersion,
    opId: crypto.randomUUID(), questionId: question.questionId, blankIndex, action, elapsedDeltaMs,
  };
  const result = await app.commit(command);
  if (!result.ok) {
    if (result.code === 'STORAGE_FAILED') { failedCommand = command; storageError = true; timer.pause(); }
    if (result.code === 'OTHER_WRITER' || result.code === 'STALE_WRITE') {
      canWrite = false; timer.pause();
      await loadSession(session.id);
      canWrite = false;
    }
    pending = false;
    errorMessage = result.message; render(); return;
  }
  failedCommand = undefined; storageError = false;
  session = result.value;
  if (session.phase === 'finished' || session.phase === 'endedEarly') clearActiveSession(session.id);
  practiceFeed?.publishCommitted(session);
  try {
    const detail = await app.detail(ref(), session.id);
    if (detail.ok) attempts = detail.value.attempts;
  } finally {
    pending = false;
  }
  if (['finished', 'endedEarly'].includes(session.phase)) canWrite = false;
  timer.setConditions({ phase: session.phase, visible: document.visibilityState === 'visible' && screen === 'practice' && !battlePaused, canWrite });
  errorMessage = '';
  if (action.kind === 'checkpoint') return;
  if (!updatePracticeQuestionInPlace()) render();
  else { syncPracticeTimers(); syncPhaseProgression(); }
}
function renderSession(root: HTMLElement): void {
  if (!session) return;
  const practiceHeader = node('header', undefined, 'app-header');
  const headerActions = node('div', undefined, 'header-actions');
  const returnButton = button(failedCommand ? '保存失败，请先重试' : '返回词库', async () => { await pausePracticeAndGoHome(); }, 'secondary-button');
  const switchAccountButton = button('切换账号', async () => {
    await pausePracticeAndGoHome();
    switchUserOpen = true;
    render();
    document.querySelector<HTMLSelectElement>('#nickname')?.focus();
  }, 'secondary-button');
  returnButton.disabled = switchAccountButton.disabled = Boolean(failedCommand);
  headerActions.append(returnButton, switchAccountButton);
  practiceHeader.append(node('div', 'Aa', 'brand-icon'), node('strong', '拼写练习簿'), headerActions);
  practiceHeader.append(node('span', appMode === 'browser' ? '本机保存' : '手动备份', 'mode-pill'));
  practiceMeta = node('p', '', 'muted');
  updatePracticeMeta();
  root.append(practiceHeader, practiceMeta);
  storageModeNotice(root);
  if (practiceFeed) {
    const battleSection = node('section', undefined, 'game-slot');
    battleSection.setAttribute('aria-label', '战场');
    const host = node('div', undefined, 'game-host'); battleSection.append(host); root.append(battleSection);
    gameRelease?.();
    gameRelease = mountGameExtension(host, practiceFeed.feed, window.__wordSpellMountGame ?? mountPracticeGame);
  }
  practiceQuestionHost = node('section', undefined, 'practice-question-host');
  practiceQuestionSessionId = session.id;
  root.append(practiceQuestionHost);
  renderPracticeQuestion(practiceQuestionHost);
}

function updatePracticeMeta(): void {
  if (!practiceMeta || !session || !profile) return;
  practiceMeta.textContent = `${profile.nickname} · ${session.questionIndex + 1}/${session.questions.length} · ${session.level === 'low' ? '低档' : session.level === 'medium' ? '中档' : '高档'}`;
}

function renderPracticeQuestion(root: HTMLElement): void {
  if (!session) return;
  bossChallengeRelease?.(); bossChallengeRelease = undefined;
  root.replaceChildren();
  const question = activeQuestion();
  mountNotice(root);
  if (failedCommand && errorMessage) {
    root.append(node('p', '为了避免丢失这一步，请先重试保存。', 'notice error'), button('重试保存', async () => { await retryFailedCommand(); }, 'primary-button'));
    if (question) root.append(formatQuestion(question));
    return;
  }
  if (session.phase === 'finished') {
    const score = session.completedWords.reduce((sum, item) => sum + item.points, 0);
    const battle = getBossBattleSnapshot();
    const canStartBossChallenge = !window.__wordSpellMountGame
      && battle.sessionId === session.id
      && battle.available
      && !battle.winner;
    if (canStartBossChallenge) {
      const bossHost = node('div', undefined, 'boss-challenge-host'); root.append(bossHost);
      bossChallengeRelease = mountBossChallenge(bossHost, session.id, session.questions);
      return;
    }
    root.append(node('p', `本局得分：${score} 分`, 'score'));
    root.append(button('查看战绩', async () => { screen = 'home'; homeTab = 'rank'; await selectProfile(profile!.id); homeTab = 'rank'; render(); }));
    return;
  }
  if (!canWrite && !['finished', 'endedEarly'].includes(session.phase)) {
    root.append(node('p', '当前页只读。主动接手后才会继续计时和作答。'), button('主动接手', async () => { await loadSession(session!.id, true); render(); }));
  }
  if (!question) return;
  const speech = button('🔊 听发音', () => {
    const localVoice = speakEnglishWord(question.word);
    if (!window.speechSynthesis || !localVoice) { message = '当前设备没有可用的普通英语音色，仍可继续练习。'; render(); return; }
    speech.title = `当前音色：${localVoice.name}（${localVoice.lang}）`;
    speech.dataset.voice = localVoice.name;
  }, 'secondary-button speech-button');
  const currentVoice = chooseEnglishVoice(window.speechSynthesis?.getVoices() ?? []);
  speech.title = currentVoice ? `当前音色：${currentVoice.name}（${currentVoice.lang}）` : '默认优先使用 Samantha 英语音色';
  if (question.meaning) {
    const meaningCard = node('section', undefined, 'meaning-card');
    meaningCard.setAttribute('aria-label', '中文提示');
    const meaningContent = node('div', undefined, 'meaning-card-content');
    meaningContent.append(node('p', question.meaning, 'meaning-card-text'), speech);
    meaningCard.append(meaningContent);
    root.append(meaningCard);
  }
  root.append(formatQuestion(question));
  if (session.phase === 'answer' && canWrite) {
    const prior = recordForQuestion(question, session.blankIndex);
    const feedback = node('p', prior.length === 1 && !prior[0].correct ? '再试一次，还有一次机会' : '', 'question-feedback');
    feedback.setAttribute('role', 'status');
    root.append(feedback);
  }
  if (!question.meaning) root.append(speech);
  if (session.phase === 'answer' && canWrite) {
    const blank = question.blanks[session.blankIndex];
    const prior = recordForQuestion(question, session.blankIndex);
    const choices = node('div', undefined, 'choices');
    for (const choice of blank.options) {
      const option = button(choice, () => {
        if (battlePaused) return;
        if (choice === blank.answer && session!.blankIndex === question.blanks.length - 1) {
          recordPracticeAnswerSubmission(session!.id, question.questionId);
        }
        void doCommit({ kind: 'choose', choice }, session!.blankIndex);
      }, 'choice');
      option.dataset.choice = choice;
      option.disabled = pending || battlePaused || prior.some(item => item.choice === choice);
      choices.append(option);
    }
    root.append(choices);
  } else if (session.phase === 'review') {
    root.append(node('p', '答题完成，战场正在推进。', 'muted'));
  }
  const questionKey = `${session.id}:${question.questionId}`;
  announceQuestion(questionKey, question.word, () => screen === 'practice' && canWrite && !battlePaused
    && document.visibilityState === 'visible' && session?.phase === 'answer'
    && `${session.id}:${activeQuestion()?.questionId}` === questionKey);
}

function updatePracticeQuestionInPlace(): boolean {
  if (screen !== 'practice' || !session || !practiceQuestionHost?.isConnected || practiceQuestionSessionId !== session.id) return false;
  updatePracticeMeta();
  setPracticeBattleEnabled(session.id, !failedCommand && (canWrite || session.phase === 'finished'));
  practiceQuestionMinHeight = Math.max(practiceQuestionMinHeight, practiceQuestionHost.offsetHeight);
  practiceQuestionHost.style.minHeight = `${practiceQuestionMinHeight}px`;
  renderPracticeQuestion(practiceQuestionHost);
  return true;
}

function syncPhaseProgression(): void {
  const shouldAdvance = Boolean(screen === 'practice' && session && canWrite && !pending && !failedCommand
    && !visibilityWrite && (session.phase === 'awaitReveal' || session.phase === 'review'));
  if (!shouldAdvance) {
    if (phaseProgressionPolling) clearInterval(phaseProgressionPolling);
    phaseProgressionPolling = undefined; phaseProgressionKey = ''; phaseProgressionRemaining = 0;
    return;
  }
  const key = `${session!.id}:${session!.writeVersion}:${session!.phase}`;
  if (phaseProgressionKey !== key) {
    if (phaseProgressionPolling) clearInterval(phaseProgressionPolling);
    phaseProgressionKey = key;
    phaseProgressionRemaining = session!.phase === 'awaitReveal' ? 1100 : 180;
    phaseProgressionPolling = setInterval(() => {
      if (screen !== 'practice' || !session || !canWrite || pending || visibilityWrite || failedCommand || document.visibilityState !== 'visible'
        || session.id !== key.split(':')[0] || `${session.id}:${session.writeVersion}:${session.phase}` !== phaseProgressionKey) return;
      const battle = getBossBattleSnapshot();
      if (battle.sessionId === session!.id && battle.paused) return;
      phaseProgressionRemaining -= 60;
      if (phaseProgressionRemaining > 0) return;
      const current = session;
      clearInterval(phaseProgressionPolling!); phaseProgressionPolling = undefined; phaseProgressionKey = '';
      if (current.phase === 'awaitReveal') void doCommit({ kind: 'reveal' }, current.blankIndex);
      else {
        const final = current.questionIndex === current.questions.length - 1;
        void doCommit({ kind: final ? 'finish' : 'next' }, null);
      }
    }, 60);
  }
}

function syncPracticeTimers(): void {
  const shouldCheckpoint = Boolean(screen === 'practice' && canWrite && session?.phase === 'answer' && document.visibilityState === 'visible' && !failedCommand);
  if (shouldCheckpoint && !autoCheckpoint) autoCheckpoint = setInterval(() => { void doCommit({ kind: 'checkpoint' }, null); }, 5000);
  if (!shouldCheckpoint && autoCheckpoint) { clearInterval(autoCheckpoint); autoCheckpoint = undefined; }
  const shouldWatchBattle = Boolean(screen === 'practice' && canWrite && session && !['finished', 'endedEarly'].includes(session.phase));
  if (shouldWatchBattle && !battleEndPolling) battleEndPolling = setInterval(() => {
    if (!session || screen !== 'practice' || !canWrite || pending || visibilityWrite || failedCommand || ['finished', 'endedEarly'].includes(session.phase)) return;
    const outcome = getBossBattleSnapshot();
    if (outcome.sessionId !== session.id || !outcome.winner) return;
    clearInterval(battleEndPolling); battleEndPolling = undefined;
    void doCommit({ kind: 'endEarly' }, null);
  }, 100);
  if (!shouldWatchBattle && battleEndPolling) { clearInterval(battleEndPolling); battleEndPolling = undefined; }
}

function render(): void {
  if (!appNode) return;
  if (screen !== 'practice' || session?.phase === 'endedEarly') cancelWordSpeech();
  appNode.classList.toggle('practice-layout', screen === 'practice' && Boolean(session));
  practiceQuestionHost = undefined;
  practiceQuestionSessionId = undefined;
  practiceMeta = undefined;
  practiceQuestionMinHeight = 0;
  gameRelease?.(); gameRelease = undefined;
  bossChallengeRelease?.(); bossChallengeRelease = undefined;
  appNode.replaceChildren();
  if (session) setPracticeBattleEnabled(session.id, screen === 'practice' && !failedCommand
    && (canWrite || session.phase === 'finished'));
  syncPracticeTimers();
  if (screen === 'practice' && session) renderSession(appNode);
  else renderHome(appNode);
  syncPhaseProgression();
}

async function retryFailedCommand(): Promise<void> {
  if (!failedCommand || pending || visibilityWrite) return;
  pending = true;
  const result = await app.commit(failedCommand);
  if (!result.ok) {
    if (result.code === 'OTHER_WRITER' || result.code === 'STALE_WRITE') { canWrite = false; await loadSession(session!.id); canWrite = false; }
    pending = false;
    errorMessage = result.message; timer.pause(); render(); return;
  }
  failedCommand = undefined; storageError = false; session = result.value;
  if (session.phase === 'finished' || session.phase === 'endedEarly') clearActiveSession(session.id);
  practiceFeed?.publishCommitted(session);
  try {
    const detail = await app.detail(ref(), session.id);
    if (detail.ok) attempts = detail.value.attempts;
  } finally {
    pending = false;
  }
  canWrite = !['finished', 'endedEarly'].includes(session.phase);
  timer = new PracticeTimer(clock, session.elapsedMs);
  pendingElapsedMs = 0;
  if (canWrite) timer.setConditions({ phase: session.phase, visible: document.visibilityState === 'visible' && screen === 'practice' && !battlePaused, canWrite });
  errorMessage = ''; render();
}

let visibilityWrite = false;
document.addEventListener('wordspell:bosscomplete', event => {
  const id = (event as CustomEvent<{ sessionId: string }>).detail?.sessionId;
  if (screen === 'practice' && session?.id === id && session.phase === 'finished') updatePracticeQuestionInPlace();
});
document.addEventListener('wordspell:battlepause', event => {
  battlePaused = Boolean((event as CustomEvent<{ paused: boolean }>).detail?.paused);
  if (session) {
    const checkpoint = timer.setConditions({
      phase: session.phase,
      visible: document.visibilityState === 'visible' && screen === 'practice' && !battlePaused,
      canWrite,
    });
    pendingElapsedMs += checkpoint.elapsedDeltaMs;
  }
  render();
});
document.addEventListener('wordspell:restartpractice', () => {
  const profileId = profile?.id;
  if (!profileId || failedCommand) return;
  void (async () => {
    while (pending || visibilityWrite) await new Promise(resolve => window.setTimeout(resolve, 40));
    const outcome = getBossBattleSnapshot();
    if (session && canWrite && outcome.sessionId === session.id && outcome.winner
      && !['finished', 'endedEarly'].includes(session.phase)) await doCommit({ kind: 'endEarly' }, null);
    if (failedCommand) return;
    await selectProfile(profileId);
    screen = 'home'; homeTab = 'start'; render();
  })();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (session && canWrite && session.phase === 'answer' && screen === 'practice' && !pending && !visibilityWrite) {
      timer.setConditions({ phase: session.phase, visible: !battlePaused, canWrite });
      render();
    }
    return;
  }
  if (!session || !profile || !canWrite || screen !== 'practice' || session.phase !== 'answer') return;
  cancelWordSpeech();
  const elapsedDeltaMs = timer.pause().elapsedDeltaMs + pendingElapsedMs;
  pendingElapsedMs = 0;
  if (pending || visibilityWrite || elapsedDeltaMs <= 0) {
    pendingElapsedMs += elapsedDeltaMs;
    return;
  }
  visibilityWrite = true;
  const command: Command = {
    ...ref(), writerId, sessionId: session.id, expectedVersion: session.writeVersion,
    opId: crypto.randomUUID(), questionId: activeQuestion()!.questionId, blankIndex: null,
    action: { kind: 'checkpoint' }, elapsedDeltaMs,
  };
  void (async () => {
    try {
      const result = await app.commit(command);
      if (result.ok) {
        session = result.value;
        const detail = await app.detail(ref(), session.id);
        if (detail.ok) attempts = detail.value.attempts;
        practiceFeed?.publishCommitted(session);
        timer = new PracticeTimer(clock, session.elapsedMs);
        if (document.visibilityState === 'visible' && screen === 'practice') timer.setConditions({ phase: session.phase, visible: !battlePaused, canWrite });
      } else {
        if (result.code === 'STORAGE_FAILED') { failedCommand = command; storageError = true; timer.pause(); }
        if (result.code === 'OTHER_WRITER' || result.code === 'STALE_WRITE') { canWrite = false; await loadSession(session!.id); canWrite = false; timer.pause(); }
        errorMessage = result.message;
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      visibilityWrite = false;
      if (screen === 'practice') render();
    }
  })();
});

void (async () => {
  const opened = await app.open();
  if (!opened.ok) throw new Error(opened.message);
  appMode = opened.value.mode; profiles = opened.value.profiles;
  startupNode.hidden = true; appNode.hidden = false;
  const rememberedId = rememberedProfileId();
  if (rememberedId && profiles.some(person => person.id === rememberedId)) await selectProfile(rememberedId);
  else {
    if (rememberedId) rememberProfile('');
    render();
  }
})().catch(error => {
  const status = document.querySelector<HTMLElement>('[data-testid="startup-error"]') ?? node('p');
  status.dataset.testid = 'startup-error'; status.setAttribute('role', 'alert'); status.textContent = error instanceof Error ? error.message : '应用启动失败。';
  startupNode.hidden = false; startupNode.append(status);
});
