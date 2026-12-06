import type {
  BackupPreview, Coverage, ExpectedActive, FailCode, LocalApp, Operation, OperationInput, Profile,
  ProfileArchive, ProfileRef, ProfileWord, Progress, Ranking, Result, RuleSet, SchoolCatalog, SchoolWord,
  Session, Variant,
} from '../../docs/superpowers/specs/spelling-v1';
import { applyPracticeAction } from './practice-engine';
import { draw, generate, validateRuleSet } from './generator';
import { coverage as getCoverage, mergeSchoolWords, planImport } from './words';
import { historyForProfile, rankSessions } from './rankings';

const STORE_KEYS: Record<string, string[]> = {
  profiles: ['id'],
  words: ['profileId', 'word'],
  variants: ['profileId', 'id'],
  sessions: ['profileId', 'id'],
  attempts: ['profileId', 'sessionId', 'opId'],
  operations: ['profileId', 'opId'],
  mistakes: ['profileId', 'word', 'start', 'length'],
  leases: ['profileId', 'sessionId'],
  probe: ['id'],
};
const STORES = Object.keys(STORE_KEYS);

type Stored<T> = T & { profileId: string };
type StoredLease = { profileId: string; sessionId: string; generation: string; writerId: string; version: number };
type Tx = {
  get<T>(store: string, key: IDBValidKey): Promise<T | undefined>;
  getAll<T>(store: string, profileId?: string): Promise<T[]>;
  put(store: string, value: unknown): Promise<void>;
  add(store: string, value: unknown): Promise<void>;
  delete(store: string, key: IDBValidKey): Promise<void>;
};
type Repository = { run<T>(stores: readonly string[], mode: 'readonly' | 'readwrite', work: (tx: Tx) => Promise<T>): Promise<T>; close?(): void };

export interface LocalAppOptions {
  schoolCatalog: SchoolCatalog;
  ruleSet: RuleSet;
  indexedDB?: IDBFactory | null;
  dbName?: string;
  newId?: () => string;
  nowMs?: () => number;
}

class AppError extends Error {
  constructor(readonly code: FailCode, message: string) { super(message); }
}
function reject(code: FailCode, message: string): never { throw new AppError(code, message); }
function ok<T>(value: T): Result<T> { return { ok: true, value }; }
function failed<T>(error: unknown): Result<T> {
  if (error instanceof AppError) return { ok: false, code: error.code, message: error.message };
  return { ok: false, code: 'STORAGE_FAILED', message: '本机保存失败，原有进度仍保留。请重试或导出备份。' };
}
function clone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}
function keyArray(value: IDBValidKey): IDBValidKey[] { return Array.isArray(value) ? value : [value]; }
function keyString(value: IDBValidKey): string { return JSON.stringify(keyArray(value)); }
function getKey(store: string, value: Record<string, unknown>): IDBValidKey {
  const parts = STORE_KEYS[store].map(key => value[key]);
  return parts.length === 1 ? parts[0] as IDBValidKey : parts as IDBValidKey[];
}
function makeMemoryRepository(): Repository {
  let data = new Map<string, Map<string, Record<string, unknown>>>();
  for (const name of STORES) data.set(name, new Map());
  let pending = Promise.resolve();
  async function transact<T>(stores: readonly string[], mode: 'readonly' | 'readwrite', work: (tx: Tx) => Promise<T>) {
    const writable = mode === 'readwrite';
    const working = new Map(data);
    // Reads and puts already clone individual records. Copy only the maps this transaction may change.
    if (writable) for (const store of stores) working.set(store, new Map(data.get(store)));

    const getStore = (name: string) => {
      const store = working.get(name);
      if (!store) throw new Error(`Unknown store ${name}`);
      return store;
    };
    const tx: Tx = {
      async get(name, key) { const value = getStore(name).get(keyString(key)); return value === undefined ? undefined : clone(value) as never; },
      async getAll(name, profileId) {
        const records = [...getStore(name).values()];
        return records.filter(value => profileId === undefined || value.profileId === profileId).map(value => clone(value)) as never;
      },
      async put(name, value) {
        if (!writable) throw new Error('Readonly transaction');
        const record = clone(value) as Record<string, unknown>;
        getStore(name).set(keyString(getKey(name, record)), record);
      },
      async add(name, value) {
        if (!writable) throw new Error('Readonly transaction');
        const record = clone(value) as Record<string, unknown>;
        const key = keyString(getKey(name, record));
        if (getStore(name).has(key)) throw Object.assign(new Error('Constraint'), { name: 'ConstraintError' });
        getStore(name).set(key, record);
      },
      async delete(name, key) {
        if (!writable) throw new Error('Readonly transaction');
        getStore(name).delete(keyString(key));
      },
    };
    const result = await work(tx);
    if (writable) data = working;
    return result;
  }
  return {
    run<T>(stores: readonly string[], mode: 'readonly' | 'readwrite', work: (tx: Tx) => Promise<T>) {
      const result = pending.then(() => transact(stores, mode, work));
      pending = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}
function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, rejectRequest) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => rejectRequest(request.error ?? new Error('IndexedDB request failed'));
  });
}
function createSchema(db: IDBDatabase): void {
  const create = (name: string, options: IDBObjectStoreParameters) => db.objectStoreNames.contains(name) ? null : db.createObjectStore(name, options);
  const profiles = create('profiles', { keyPath: 'id' });
  profiles?.createIndex('byNameKey', 'nameKey', { unique: true });
  create('words', { keyPath: ['profileId', 'word'] });
  create('variants', { keyPath: ['profileId', 'id'] });
  const sessions = create('sessions', { keyPath: ['profileId', 'id'] });
  sessions?.createIndex('byProfileStartedAt', ['profileId', 'startedAt']);
  create('attempts', { keyPath: ['profileId', 'sessionId', 'opId'] });
  create('operations', { keyPath: ['profileId', 'opId'] });
  create('mistakes', { keyPath: ['profileId', 'word', 'start', 'length'] });
  create('leases', { keyPath: ['profileId', 'sessionId'] });
  create('probe', { keyPath: 'id' });
}
function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, rejectOpen) => {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => createSchema(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => rejectOpen(request.error ?? new Error('IndexedDB open failed'));
    request.onblocked = () => rejectOpen(new Error('IndexedDB upgrade is blocked'));
  });
}
function makeIndexedDbRepository(db: IDBDatabase): Repository {
  return {
    async run<T>(names: readonly string[], mode: 'readonly' | 'readwrite', work: (tx: Tx) => Promise<T>) {
      const transaction = db.transaction([...names], mode);
      const complete = new Promise<void>((resolve, rejectComplete) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => rejectComplete(transaction.error ?? new Error('IndexedDB transaction aborted'));
        transaction.onerror = () => rejectComplete(transaction.error ?? new Error('IndexedDB transaction failed'));
      });
      const tx: Tx = {
        get<TValue>(name: string, key: IDBValidKey) { return requestValue(transaction.objectStore(name).get(key)) as Promise<TValue | undefined>; },
        getAll<TValue>(name: string, profileId?: string) {
          // The first component of each compound key is the owner. The following components are strings or numbers.
          const range = profileId === undefined ? undefined : IDBKeyRange.bound([profileId], [profileId, []]);
          return requestValue(transaction.objectStore(name).getAll(range)) as Promise<TValue[]>;
        },
        async put(name, value) { await requestValue(transaction.objectStore(name).put(value)); },
        async add(name, value) { await requestValue(transaction.objectStore(name).add(value)); },
        async delete(name, key) { await requestValue(transaction.objectStore(name).delete(key)); },
      };
      try {
        const result = await work(tx);
        await complete;
        return result;
      } catch (error) {
        try { transaction.abort(); } catch { /* The transaction may already have aborted. */ }
        await complete.catch(() => undefined);
        throw error;
      }
    },
    close() { db.close(); },
  };
}

function normalizeNickname(value: unknown): { nickname: string; nameKey: string } {
  if (typeof value !== 'string') reject('INVALID_INPUT', '请输入昵称。');
  const nickname = value.normalize('NFKC').trim();
  const length = Array.from(nickname).length;
  if (length < 1 || length > 24) reject('INVALID_INPUT', '昵称需要 1 到 24 个字符。');
  return { nickname, nameKey: nickname.toLowerCase() };
}
function profileIn(tx: Tx, ref: ProfileRef): Promise<Profile> {
  return tx.get<Profile>('profiles', ref.profileId).then(profile => {
    if (!profile) reject('NOT_FOUND', '找不到这个昵称。');
    if (profile.generation !== ref.generation) reject('STALE_WRITE', '这个昵称档案已经恢复更新，请重新打开。');
    return profile;
  });
}
function profileWordsIn(tx: Tx, profileId: string): Promise<ProfileWord[]> {
  return tx.getAll<Stored<ProfileWord>>('words', profileId).then(rows => rows.map(({ profileId: _profileId, ...word }) => word));
}
function profileVariantsIn(tx: Tx, profileId: string): Promise<Variant[]> {
  return tx.getAll<Stored<Variant>>('variants', profileId).then(rows => rows.map(({ profileId: _profileId, ...variant }) => variant));
}
function profileSessionsIn(tx: Tx, profileId: string): Promise<Session[]> {
  return tx.getAll<Session>('sessions', profileId);
}
function profileAttemptsIn(tx: Tx, profileId: string): Promise<Array<Stored<Progress['attempts'][number]>>> {
  return tx.getAll<Stored<Progress['attempts'][number]>>('attempts', profileId);
}
function profileMistakesIn(tx: Tx, profileId: string): Promise<Array<Stored<Progress['mistakes'][number]>>> {
  return tx.getAll<Stored<Progress['mistakes'][number]>>('mistakes', profileId);
}
function profileOperationsIn(tx: Tx, profileId: string): Promise<Array<Stored<Operation>>> {
  return tx.getAll<Stored<Operation>>('operations', profileId);
}
function withoutProfileId<T extends { profileId: string }>(record: T): Omit<T, 'profileId'> {
  const { profileId: _profileId, ...rest } = record;
  return rest;
}
function ruleVariantsForWords(words: readonly ProfileWord[], rules: RuleSet): Variant[] {
  // Stored word variants follow the current reviewed rules; already-started sessions keep their frozen question copies.
  return words.flatMap(word => generate(word, rules).variants);
}

function operationInputFor(command: Parameters<typeof applyPracticeAction>[1]): OperationInput {
  return {
    questionId: command.questionId,
    blankIndex: command.blankIndex,
    expectedVersion: command.expectedVersion,
    elapsedDeltaMs: command.elapsedDeltaMs,
    action: command.action,
  };
}
function sameJson(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }
function progressFor(session: Session, attempts: readonly Stored<Progress['attempts'][number]>[], mistakes: readonly Stored<Progress['mistakes'][number]>[]): Progress {
  return {
    session,
    attempts: attempts.filter(item => item.sessionId === session.id).map(withoutProfileId),
    mistakes: mistakes.map(withoutProfileId),
  };
}
function validateRefSession(tx: Tx, ref: ProfileRef, sessionId: string): Promise<{ profile: Profile; session: Session }> {
  return profileIn(tx, ref).then(async profile => {
    const session = await tx.get<Session>('sessions', [ref.profileId, sessionId]);
    if (!session) reject('NOT_FOUND', '找不到这局练习。');
    return { profile, session };
  });
}

const ARCHIVE_FIELDS = ['format', 'version', 'exportedAt', 'profile', 'words', 'variants', 'sessions', 'attempts', 'operations', 'mistakes'];
const LEVELS = ['low', 'medium', 'high'];
const PHASES = ['answer', 'awaitReveal', 'review', 'finished', 'endedEarly'];
const OUTCOMES = ['firstTry', 'afterRetry', 'revealed'];
function hasOnlyKeys(value: object, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}
function badBackup(message = '备份文件格式不正确，原有资料没有更改。'): never { reject('BAD_BACKUP', message); }
function expectedPoints(level: Session['level'], blanks: readonly string[]): number {
  if (level === 'high') return blanks.reduce((total, outcome) => total + (outcome === 'firstTry' ? 5 : outcome === 'afterRetry' ? 3 : 0), 0);
  return blanks[0] === 'firstTry' ? 10 : blanks[0] === 'afterRetry' ? 6 : 0;
}
function validateOperation(operation: Operation, sessions: ReadonlyMap<string, Session>, questions: ReadonlyMap<string, { session: Session; questionIndex: number; question: Session['questions'][number] }>): void {
  const session = sessions.get(operation.sessionId);
  if (!session || !operation.input || typeof operation.input !== 'object' || Array.isArray(operation.input)) badBackup();
  const input = operation.input as unknown as Record<string, unknown>;
  if (!input.action || typeof input.action !== 'object' || Array.isArray(input.action)) badBackup();
  const action = input.action as Record<string, unknown>;
  if (action.kind === 'start') {
    if (!hasOnlyKeys(input, ['action']) || !hasOnlyKeys(action, ['kind', 'level', 'expectedActive'])
      || !LEVELS.includes(action.level as string)) badBackup();
    const expected = action.expectedActive;
    if (expected !== null && (!expected || typeof expected !== 'object' || Array.isArray(expected)
      || !hasOnlyKeys(expected as object, ['sessionId', 'writeVersion'])
      || typeof (expected as { sessionId?: unknown }).sessionId !== 'string'
      || !Number.isInteger((expected as { writeVersion?: unknown }).writeVersion))) badBackup();
    if (operation.resultingVersion !== 1) badBackup();
    return;
  }
  if (!hasOnlyKeys(input, ['questionId', 'blankIndex', 'expectedVersion', 'elapsedDeltaMs', 'action'])
    || !hasOnlyKeys(action, action.kind === 'choose' ? ['kind', 'choice'] : ['kind'])
    || !['choose', 'reveal', 'next', 'finish', 'endEarly', 'checkpoint'].includes(String(action.kind))
    || typeof input.questionId !== 'string' || !Number.isInteger(input.expectedVersion) || (input.expectedVersion as number) < 1
    || operation.resultingVersion !== (input.expectedVersion as number) + 1
    || !Number.isFinite(input.elapsedDeltaMs) || (input.elapsedDeltaMs as number) < 0
    || operation.resultingVersion > session.writeVersion) badBackup();
  if (action.kind === 'choose' && (typeof action.choice !== 'string' || !/^[a-z]+$/.test(action.choice))) badBackup();
  const info = questions.get(input.questionId as string);
  if (!info || info.session.id !== session.id) badBackup();
  if (action.kind === 'choose' || action.kind === 'reveal') {
    if (!Number.isInteger(input.blankIndex) || (input.blankIndex as number) < 0 || (input.blankIndex as number) >= info.question.blanks.length) badBackup();
  } else if (input.blankIndex !== null) badBackup();
}

function validateOutcome(
  session: Session, questionId: string, blankIndex: number, outcome: string,
  attemptsByBlank: ReadonlyMap<string, Array<Progress['attempts'][number]>>,
  operations: readonly Operation[],
): void {
  const key = `${session.id}|${questionId}|${blankIndex}`;
  const attempts = attemptsByBlank.get(key) ?? [];
  if (outcome === 'firstTry' && !(attempts.length === 1 && attempts[0].ordinal === 1 && attempts[0].correct)) badBackup();
  if (outcome === 'afterRetry' && !(attempts.length === 2 && attempts[0].ordinal === 1 && !attempts[0].correct && attempts[1].ordinal === 2 && attempts[1].correct)) badBackup();
  if (outcome === 'revealed' && !(attempts.length === 2 && !attempts[0].correct && !attempts[1].correct
    && operations.some(operation => operation.sessionId === session.id && operation.input.action.kind === 'reveal'
      && 'questionId' in operation.input && operation.input.questionId === questionId && operation.input.blankIndex === blankIndex))) badBackup();
}

function validateArchiveShape(value: unknown): ProfileArchive {
  if (!value || typeof value !== 'object' || Array.isArray(value)) badBackup();
  const archive = value as Partial<ProfileArchive>;
  if (archive.format !== 'WordSpellHelper.profile') badBackup();
  if (typeof archive.version === 'number' && archive.version > 1) reject('NEWER_FORMAT', '这个备份由较新版本创建，当前版本不能读取。');
  if (archive.version !== 1 || !hasOnlyKeys(archive, ARCHIVE_FIELDS)) badBackup();
  if (!Number.isFinite(archive.exportedAt) || !archive.profile || typeof archive.profile !== 'object' || Array.isArray(archive.profile)) badBackup();
  const profile = archive.profile as Omit<Profile, 'generation'>;
  if (!hasOnlyKeys(profile, ['id', 'nickname', 'nameKey', 'lastLevel', 'activeSession'])
    || typeof profile.id !== 'string' || !profile.id || typeof profile.nickname !== 'string'
    || !profile.nickname || typeof profile.nameKey !== 'string' || !profile.nameKey
    || !LEVELS.includes(profile.lastLevel) || (profile.activeSession !== null && typeof profile.activeSession !== 'string')) badBackup();
  const canonicalName = normalizeNickname(profile.nickname);
  if (canonicalName.nickname !== profile.nickname || canonicalName.nameKey !== profile.nameKey) badBackup();
  for (const key of ['words', 'variants', 'sessions', 'attempts', 'operations', 'mistakes'] as const) {
    if (!Array.isArray(archive[key])) badBackup();
  }

  const wordMap = new Map<string, ProfileWord>();
  for (const raw of archive.words!) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasOnlyKeys(raw, ['word', 'meaning', 'enabled', 'source'])) badBackup();
    const item = raw as ProfileWord;
    if (typeof item.word !== 'string' || !/^[a-z]+$/.test(item.word) || wordMap.has(item.word)
      || typeof item.enabled !== 'boolean' || !['school', 'personal'].includes(item.source)
      || (item.meaning !== undefined && (typeof item.meaning !== 'string' || /[\r\n]/.test(item.meaning)))) badBackup();
    wordMap.set(item.word, item);
  }
  const variantsByVersion = new Map<number, Variant[]>();
  const variantIds = new Set<string>();
  for (const raw of archive.variants!) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasOnlyKeys(raw, ['id', 'word', 'level', 'blanks', 'rulesVersion'])) badBackup();
    const variant = raw as Variant;
    if (!wordMap.has(variant.word) || variantIds.has(variant.id)) badBackup();
    variantIds.add(variant.id);
    const group = variantsByVersion.get(variant.rulesVersion) ?? [];
    group.push(variant);
    variantsByVersion.set(variant.rulesVersion, group);
  }
  // Validate persisted variants with the same checked rule boundary used for new questions.
  for (const [version, variants] of variantsByVersion) {
    try { validateRuleSet({ version, reviewed: variants }); } catch { badBackup(); }
  }

  const sessions = archive.sessions as Session[];
  const sessionMap = new Map<string, Session>();
  const questionMap = new Map<string, { session: Session; questionIndex: number; question: Session['questions'][number] }>();
  for (const session of sessions) {
    if (!session || typeof session !== 'object' || Array.isArray(session)
      || !hasOnlyKeys(session, ['id', 'profileId', 'level', 'questions', 'questionIndex', 'blankIndex', 'phase', 'currentBlanks', 'completedWords', 'elapsedMs', 'writeVersion', 'feedRevision', 'startedAt', 'endedAt'])
      || typeof session.id !== 'string' || !session.id || session.profileId !== profile.id || sessionMap.has(session.id)
      || !LEVELS.includes(session.level) || !Array.isArray(session.questions) || session.questions.length < 1 || session.questions.length > 25
      || !Number.isInteger(session.questionIndex) || session.questionIndex < 0 || session.questionIndex >= session.questions.length
      || !Number.isInteger(session.blankIndex) || session.blankIndex < 0
      || !PHASES.includes(session.phase) || !Array.isArray(session.currentBlanks) || !Array.isArray(session.completedWords)
      || !Number.isFinite(session.elapsedMs) || session.elapsedMs < 0 || !Number.isInteger(session.writeVersion) || session.writeVersion < 1
      || !Number.isInteger(session.feedRevision) || session.feedRevision < 1 || session.feedRevision > session.writeVersion
      || !Number.isFinite(session.startedAt) || (session.endedAt !== null && !Number.isFinite(session.endedAt))) badBackup();
    const terminal = session.phase === 'finished' || session.phase === 'endedEarly';
    if ((terminal && session.endedAt === null) || (!terminal && session.endedAt !== null)) badBackup();
    if (session.phase === 'finished' && (session.questionIndex !== session.questions.length - 1 || session.completedWords.length !== session.questions.length)) badBackup();
    if (session.phase === 'review' && session.completedWords.length !== session.questionIndex + 1) badBackup();
    if ((session.phase === 'answer' || session.phase === 'awaitReveal') && session.completedWords.length !== session.questionIndex) badBackup();
    if (session.phase === 'endedEarly' && session.completedWords.length > session.questionIndex + 1) badBackup();
    const qids = new Set<string>();
    session.questions.forEach((question, questionIndex) => {
      if (!question || typeof question !== 'object' || Array.isArray(question)
        || !hasOnlyKeys(question, ['questionId', 'id', 'word', 'level', 'blanks', 'rulesVersion', 'meaning'])
        || typeof question.questionId !== 'string' || !question.questionId || qids.has(question.questionId)
        || question.level !== session.level || !wordMap.has(question.word) || !Array.isArray(question.blanks)) badBackup();
      qids.add(question.questionId);
      try {
        const { questionId: _questionId, meaning: _meaning, ...variant } = question;
        validateRuleSet({ version: variant.rulesVersion, reviewed: [variant] });
      } catch { badBackup(); }
      if (question.meaning !== undefined && typeof question.meaning !== 'string') badBackup();
      questionMap.set(question.questionId, { session, questionIndex, question });
    });
    if (session.questionIndex < session.questions.length) {
      const count = session.questions[session.questionIndex].blanks.length;
      if (session.phase === 'answer' && (session.blankIndex >= count || session.currentBlanks.length !== session.blankIndex)) badBackup();
      if (session.phase === 'awaitReveal' && (session.blankIndex >= count || session.currentBlanks.length !== session.blankIndex)) badBackup();
      if (session.phase === 'review' && (session.currentBlanks.length !== count || session.completedWords.at(-1)?.questionId !== session.questions[session.questionIndex].questionId)) badBackup();
    }
    for (const outcome of session.currentBlanks) if (!OUTCOMES.includes(outcome)) badBackup();
    sessionMap.set(session.id, session);
  }
  const opMap = new Map<string, Operation>();
  const operationVersions = new Set<string>();
  const startOperationCount = new Map<string, number>();
  for (const raw of archive.operations!) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasOnlyKeys(raw, ['opId', 'sessionId', 'input', 'resultingVersion'])) badBackup();
    const operation = raw as Operation;
    if (typeof operation.opId !== 'string' || !operation.opId || !sessionMap.has(operation.sessionId)
      || !Number.isInteger(operation.resultingVersion) || operation.resultingVersion < 1 || opMap.has(operation.opId)) badBackup();
    validateOperation(operation, sessionMap, questionMap);
    const versionKey = `${operation.sessionId}|${operation.resultingVersion}`;
    if (operationVersions.has(versionKey)) badBackup();
    operationVersions.add(versionKey);
    if (operation.input.action.kind === 'start') startOperationCount.set(operation.sessionId, (startOperationCount.get(operation.sessionId) ?? 0) + 1);
    opMap.set(operation.opId, operation);
  }
  for (const session of sessions) if (startOperationCount.get(session.id) !== 1) badBackup();
  const attemptsByBlank = new Map<string, Array<Progress['attempts'][number]>>();
  const attemptOps = new Set<string>();
  for (const raw of archive.attempts!) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasOnlyKeys(raw, ['sessionId', 'opId', 'questionId', 'blankIndex', 'ordinal', 'choice', 'correct'])) badBackup();
    const attempt = raw as Progress['attempts'][number];
    const session = sessionMap.get(attempt.sessionId);
    const question = questionMap.get(attempt.questionId)?.question;
    const operation = opMap.get(attempt.opId);
    if (!session || !question || !operation || operation.sessionId !== session.id || operation.input.action.kind !== 'choose'
      || !('questionId' in operation.input) || operation.input.questionId !== attempt.questionId
      || operation.input.blankIndex !== attempt.blankIndex || operation.input.action.choice !== attempt.choice
      || !Number.isInteger(attempt.blankIndex) || attempt.blankIndex < 0 || attempt.blankIndex >= question.blanks.length
      || (attempt.ordinal !== 1 && attempt.ordinal !== 2) || typeof attempt.choice !== 'string'
      || !question.blanks[attempt.blankIndex].options.includes(attempt.choice)
      || attempt.correct !== (attempt.choice === question.blanks[attempt.blankIndex].answer)
      || attemptOps.has(attempt.opId)) badBackup();
    attemptOps.add(attempt.opId);
    const key = `${attempt.sessionId}|${attempt.questionId}|${attempt.blankIndex}`;
    const list = attemptsByBlank.get(key) ?? [];
    list.push(attempt);
    attemptsByBlank.set(key, list);
  }
  for (const list of attemptsByBlank.values()) {
    list.sort((left, right) => opMap.get(left.opId)!.resultingVersion - opMap.get(right.opId)!.resultingVersion);
    if (list.length > 2 || list[0].ordinal !== 1 || (list.length === 2 && list[1].ordinal !== 2)
      || list.some((attempt, index) => index > 0 && (attempt.choice === list[index - 1].choice || list[index - 1].correct))) badBackup();
  }
  for (const session of sessions) {
    for (const result of session.completedWords) {
      const info = questionMap.get(result.questionId);
      if (!info || info.session.id !== session.id || !Array.isArray(result.blanks)
        || result.blanks.length !== info.question.blanks.length || result.blanks.some(outcome => !OUTCOMES.includes(outcome))
        || result.points !== expectedPoints(session.level, result.blanks)) badBackup();
      result.blanks.forEach((outcome, blankIndex) => {
        validateOutcome(session, result.questionId, blankIndex, outcome, attemptsByBlank, archive.operations!);
      });
    }
    const currentQuestion = session.questions[session.questionIndex];
    for (let blankIndex = 0; blankIndex < session.currentBlanks.length; blankIndex++) {
      validateOutcome(session, currentQuestion.questionId, blankIndex, session.currentBlanks[blankIndex], attemptsByBlank, archive.operations!);
    }
    if (session.phase === 'answer' || session.phase === 'endedEarly' && session.completedWords.length === session.questionIndex) {
      const key = `${session.id}|${currentQuestion.questionId}|${session.blankIndex}`;
      const list = attemptsByBlank.get(key) ?? [];
      const maxAttempts = session.phase === 'endedEarly' ? 2 : 1;
      if (list.length > maxAttempts || list.some(attempt => attempt.correct)) badBackup();
    }
    if (session.phase === 'awaitReveal') {
      const question = currentQuestion;
      const list = attemptsByBlank.get(`${session.id}|${question.questionId}|${session.blankIndex}`) ?? [];
      if (list.length !== 2 || list.some(attempt => attempt.correct)) badBackup();
    }
  }
  const mistakeKeys = new Set<string>();
  const knownVariantIds = new Set([...variantIds, ...sessions.flatMap(session => session.questions.map(question => question.id))]);
  for (const raw of archive.mistakes!) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !hasOnlyKeys(raw, ['word', 'start', 'length', 'variantId', 'lastPracticedAt', 'pending'])) badBackup();
    const mistake = raw as Progress['mistakes'][number];
    const key = `${mistake.word}|${mistake.start}|${mistake.length}`;
    const wordValue = wordMap.get(mistake.word);
    if (!wordValue || !Number.isInteger(mistake.start) || mistake.start < 0 || !Number.isInteger(mistake.length) || mistake.length < 1
      || !knownVariantIds.has(mistake.variantId) || !Number.isFinite(mistake.lastPracticedAt) || typeof mistake.pending !== 'boolean'
      || mistake.start + mistake.length > mistake.word.length || mistakeKeys.has(key)) badBackup();
    mistakeKeys.add(key);
  }
  const activeSessions = sessions.filter(session => !['finished', 'endedEarly'].includes(session.phase));
  const active = profile.activeSession === null ? undefined : sessionMap.get(profile.activeSession);
  if (activeSessions.length > 1 || (activeSessions.length === 0 && profile.activeSession !== null)
    || (activeSessions.length === 1 && (!active || active.id !== activeSessions[0].id))) badBackup();
  return archive as ProfileArchive;
}

export function createIndexedDbApp(options: LocalAppOptions): LocalApp & { close(): void } {
  const dbName = options.dbName ?? 'WordSpellHelper';
  const schoolCatalog = options.schoolCatalog;
  const ruleSet = options.ruleSet;
  let idCounter = 0;
  const newId = options.newId ?? (() => globalThis.crypto?.randomUUID?.() ?? `id-${Date.now()}-${++idCounter}-${Math.random().toString(36).slice(2)}`);
  const nowMs = options.nowMs ?? (() => Date.now());
  const indexedDbFactory = Object.prototype.hasOwnProperty.call(options, 'indexedDB') ? options.indexedDB : globalThis.indexedDB;
  let repository: Repository | undefined;
  let mode: 'browser' | 'manual' = 'manual';
  let initializePromise: Promise<void> | undefined;

  async function initialize(): Promise<void> {
    if (!initializePromise) {
      initializePromise = (async () => {
        if (indexedDbFactory) {
          let db: IDBDatabase | undefined;
          try {
            db = await openDatabase(indexedDbFactory, dbName);
            const idb = makeIndexedDbRepository(db);
            const probeId = newId();
            await idb.run(['probe'], 'readwrite', async tx => {
              await tx.put('probe', { id: probeId, value: 'probe' });
              const saved = await tx.get<{ value: string }>('probe', probeId);
              if (saved?.value !== 'probe') throw new Error('IndexedDB readback failed');
              await tx.delete('probe', probeId);
            });
            repository = idb;
            mode = 'browser';
            return;
          } catch {
            db?.close();
          }
        }
        repository = makeMemoryRepository();
        mode = 'manual';
      })();
    }
    await initializePromise;
  }

  async function execute<T>(stores: readonly string[], modeName: 'readonly' | 'readwrite', work: (tx: Tx) => Promise<T>): Promise<Result<T>> {
    try {
      await initialize();
      return ok(await repository!.run(stores, modeName, work));
    } catch (error) { return failed(error); }
  }

  const app: LocalApp & { close(): void } = {
    async open() {
      try {
        await initialize();
        const profiles = await repository!.run(['profiles'], 'readonly', tx => tx.getAll<Profile>('profiles'));
        return ok({ mode, profiles: profiles.sort((a, b) => a.nickname.localeCompare(b.nickname)) });
      } catch (error) { return failed(error); }
    },

    async createProfile(nickname) {
      let normalized: { nickname: string; nameKey: string };
      try { normalized = normalizeNickname(nickname); } catch (error) { return failed(error); }
      return execute(['profiles', 'words', 'variants'], 'readwrite', async tx => {
        const profiles = await tx.getAll<Profile>('profiles');
        if (profiles.some(profile => profile.nameKey === normalized.nameKey)) reject('NAME_TAKEN', '这个昵称已经有人使用，请选择已有昵称。');
        const profile: Profile = {
          id: newId(), nickname: normalized.nickname, nameKey: normalized.nameKey,
          generation: newId(), lastLevel: 'low', activeSession: null,
        };
        if (profiles.some(item => item.id === profile.id)) reject('INVALID_INPUT', '无法创建唯一档案编号，请重试。');
        const words = mergeSchoolWords([], schoolCatalog);
        const variants = ruleVariantsForWords(words, ruleSet);
        await tx.add('profiles', profile);
        await Promise.all([
          ...words.map(word => tx.put('words', { ...word, profileId: profile.id })),
          ...variants.map(variant => tx.put('variants', { ...variant, profileId: profile.id })),
        ]);
        return profile;
      });
    },

    async selectProfile(id) {
      return execute(['profiles', 'words', 'variants'], 'readwrite', async tx => {
        const profile = await tx.get<Profile>('profiles', id);
        if (!profile) reject('NOT_FOUND', '找不到这个昵称。');
        const oldWords = await profileWordsIn(tx, id);
        const oldVariants = await profileVariantsIn(tx, id);
        const words = mergeSchoolWords(oldWords, schoolCatalog);
        const variants = ruleVariantsForWords(words, ruleSet);
        const oldByWord = new Map(oldWords.map(word => [word.word, word]));
        const oldById = new Map(oldVariants.map(variant => [variant.id, variant]));
        const nextIds = new Set(variants.map(variant => variant.id));
        const changes: Promise<void>[] = [];
        for (const word of words) {
          const old = oldByWord.get(word.word);
          if (!old || word.meaning !== old.meaning || word.enabled !== old.enabled || word.source !== old.source) {
            changes.push(tx.put('words', { ...word, profileId: id }));
          }
        }
        for (const old of oldVariants) {
          if (!nextIds.has(old.id)) changes.push(tx.delete('variants', [id, old.id]));
        }
        for (const variant of variants) {
          const old = oldById.get(variant.id);
          if (!old || JSON.stringify(old) !== JSON.stringify(variant)) {
            changes.push(tx.put('variants', { ...variant, profileId: id }));
          }
        }
        await Promise.all(changes);
        return profile;
      });
    },

    async listWords(ref) {
      return execute(['profiles', 'words'], 'readonly', async tx => {
        await profileIn(tx, ref);
        return profileWordsIn(tx, ref.profileId);
      });
    },

    async importWords(ref, entries) {
      return execute(['profiles', 'words', 'variants'], 'readwrite', async tx => {
        await profileIn(tx, ref);
        const existing = await profileWordsIn(tx, ref.profileId);
        const plan = planImport(existing, entries, ruleSet);
        if (!plan.ok) reject(plan.code, plan.message);
        const existingKeys = new Set(existing.map(word => word.word));
        for (const word of plan.value.words) if (!existingKeys.has(word.word)) await tx.put('words', { ...word, profileId: ref.profileId });
        for (const variant of plan.value.variants) await tx.put('variants', { ...variant, profileId: ref.profileId });
        return { added: plan.value.added, duplicates: plan.value.duplicates };
      });
    },

    async setWordEnabled(ref, word, enabled) {
      return execute(['profiles', 'words'], 'readwrite', async tx => {
        await profileIn(tx, ref);
        const key = word.trim().toLowerCase();
        const existing = await tx.get<ProfileWord & { profileId: string }>('words', [ref.profileId, key]);
        if (!existing) reject('NOT_FOUND', '找不到这个单词。');
        await tx.put('words', { ...existing, enabled });
        return undefined;
      });
    },

    async coverage(ref) {
      return execute(['profiles', 'words'], 'readonly', async tx => {
        await profileIn(tx, ref);
        return getCoverage(await profileWordsIn(tx, ref.profileId), ruleSet);
      });
    },

    async start(ref, level, expectedActive, opId, writerId) {
      return execute(['profiles', 'words', 'variants', 'sessions', 'attempts', 'operations', 'mistakes', 'leases'], 'readwrite', async tx => {
        const profile = await profileIn(tx, ref);
        if (!LEVELS.includes(level) || !opId || !writerId) reject('INVALID_INPUT', '开局信息不完整。');
        const input: OperationInput = { action: { kind: 'start', level, expectedActive } };
        const oldOperation = await tx.get<Stored<Operation>>('operations', [ref.profileId, opId]);
        if (oldOperation) {
          if (!sameJson(oldOperation.input, input)) reject('INVALID_ACTION', '这个操作编号已经用于其他请求。');
          const replayed = await tx.get<Session>('sessions', [ref.profileId, oldOperation.sessionId]);
          if (!replayed) reject('INVALID_ACTION', '找不到这次开局记录。');
          return replayed;
        }
        let activeSessionId = profile.activeSession;
        if (expectedActive === null && activeSessionId !== null) reject('ACTIVE_SESSION', '这个昵称还有一局未结束的练习。');
        if (expectedActive !== null) {
          if (!activeSessionId || activeSessionId !== expectedActive.sessionId) reject('STALE_WRITE', '当前练习已变化，请重新读取。');
          const previous = await tx.get<Session>('sessions', [ref.profileId, activeSessionId]);
          if (!previous || previous.writeVersion !== expectedActive.writeVersion) reject('STALE_WRITE', '当前练习已被更新，请重新读取。');
          if (!['finished', 'endedEarly'].includes(previous.phase)) {
            const attempts = await profileAttemptsIn(tx, ref.profileId);
            const mistakes = await profileMistakesIn(tx, ref.profileId);
            const progress = progressFor(previous, attempts, mistakes);
            const completeLastQuestion = previous.phase === 'review' && previous.questionIndex === previous.questions.length - 1;
            const archived = applyPracticeAction(progress, {
              profileId: ref.profileId, generation: ref.generation, writerId: newId(), sessionId: previous.id,
              expectedVersion: previous.writeVersion, opId: newId(), questionId: previous.questions[previous.questionIndex].questionId,
              blankIndex: null, action: { kind: completeLastQuestion ? 'finish' : 'endEarly' }, elapsedDeltaMs: 0,
            }, nowMs());
            if (!archived.ok) reject(archived.code, archived.message);
            await tx.put('sessions', archived.value.session);
          }
          await tx.delete('leases', [ref.profileId, activeSessionId]);
          activeSessionId = null;
        }
        const words = await profileWordsIn(tx, ref.profileId);
        const variants = await profileVariantsIn(tx, ref.profileId);
        const allMistakes = (await profileMistakesIn(tx, ref.profileId)).map(withoutProfileId);
        const previousSessions = await profileSessionsIn(tx, ref.profileId);
        const seen = new Set(previousSessions.flatMap(session => session.questions.map(question => question.id)));
        const questions = draw(words, variants, allMistakes, seen, level, Math.random, newId);
        if (!questions.ok) reject(questions.code, questions.message);
        const sessionId = newId();
        const session: Session = {
          id: sessionId, profileId: ref.profileId, level, questions: questions.value,
          questionIndex: 0, blankIndex: 0, phase: 'answer', currentBlanks: [], completedWords: [],
          elapsedMs: 0, writeVersion: 1, feedRevision: 1, startedAt: nowMs(), endedAt: null,
        };
        const updatedProfile = { ...profile, lastLevel: level, activeSession: sessionId };
        await tx.put('profiles', updatedProfile);
        await tx.add('sessions', session);
        await tx.put('leases', { profileId: ref.profileId, sessionId, generation: ref.generation, writerId, version: session.writeVersion } satisfies StoredLease);
        const operation: Operation = { opId, sessionId, input, resultingVersion: session.writeVersion };
        await tx.add('operations', { ...operation, profileId: ref.profileId });
        return session;
      });
    },

    async detail(ref, sessionId) {
      return execute(['profiles', 'sessions', 'attempts', 'operations'], 'readonly', async tx => {
        await profileIn(tx, ref);
        const session = await tx.get<Session>('sessions', [ref.profileId, sessionId]);
        if (!session) reject('NOT_FOUND', '找不到这局练习。');
        const [attempts, operations] = await Promise.all([profileAttemptsIn(tx, ref.profileId), profileOperationsIn(tx, ref.profileId)]);
        const operationVersions = new Map(operations.filter(item => item.sessionId === sessionId).map(item => [item.opId, item.resultingVersion]));
        const ordered = attempts.filter(item => item.sessionId === sessionId)
          .sort((left, right) => (operationVersions.get(left.opId) ?? 0) - (operationVersions.get(right.opId) ?? 0))
          .map(withoutProfileId);
        return { session, attempts: ordered };
      });
    },

    async resume(ref, sessionId, writerId) {
      return execute(['profiles', 'sessions', 'attempts', 'mistakes', 'leases'], 'readonly', async tx => {
        await profileIn(tx, ref);
        const session = await tx.get<Session>('sessions', [ref.profileId, sessionId]);
        if (!session) reject('NOT_FOUND', '找不到这局练习。');
        const [attempts, mistakes, lease] = await Promise.all([
          profileAttemptsIn(tx, ref.profileId), profileMistakesIn(tx, ref.profileId),
          tx.get<StoredLease>('leases', [ref.profileId, sessionId]),
        ]);
        return {
          progress: progressFor(session, attempts, mistakes),
          canWrite: !!lease && lease.generation === ref.generation && lease.writerId === writerId
            && session.phase !== 'finished' && session.phase !== 'endedEarly',
        };
      });
    },

    async takeOver(ref, sessionId, writerId, expectedVersion) {
      return execute(['profiles', 'sessions', 'leases'], 'readwrite', async tx => {
        const { profile, session } = await validateRefSession(tx, ref, sessionId);
        if (!writerId || profile.activeSession !== sessionId || ['finished', 'endedEarly'].includes(session.phase)) reject('INVALID_ACTION', '这局练习当前不能接手。');
        if (session.writeVersion !== expectedVersion) reject('STALE_WRITE', '练习进度已经更新，请重新读取。');
        const lease = await tx.get<StoredLease>('leases', [ref.profileId, sessionId]);
        if (lease?.writerId === writerId && lease.generation === ref.generation) return session;
        const updated = { ...session, writeVersion: session.writeVersion + 1 };
        await tx.put('sessions', updated);
        await tx.put('leases', { profileId: ref.profileId, sessionId, generation: ref.generation, writerId, version: updated.writeVersion } satisfies StoredLease);
        return updated;
      });
    },

    async commit(command) {
      return execute(['profiles', 'sessions', 'attempts', 'operations', 'mistakes', 'leases'], 'readwrite', async tx => {
        const ref = { profileId: command.profileId, generation: command.generation };
        await profileIn(tx, ref);
        const session = await tx.get<Session>('sessions', [command.profileId, command.sessionId]);
        if (!session) reject('NOT_FOUND', '找不到这局练习。');
        const input = operationInputFor(command);
        const previousOperation = await tx.get<Stored<Operation>>('operations', [command.profileId, command.opId]);
        if (previousOperation) {
          if (!sameJson(previousOperation.input, input) || previousOperation.sessionId !== command.sessionId) reject('INVALID_ACTION', '这个操作编号已经用于其他请求。');
          const current = await tx.get<Session>('sessions', [command.profileId, command.sessionId]);
          if (!current) reject('NOT_FOUND', '找不到这局练习。');
          return current;
        }
        const profile = await tx.get<Profile>('profiles', command.profileId);
        if (!profile || profile.activeSession !== command.sessionId) reject('OTHER_WRITER', '这局练习已经结束或被另一页接管。');
        const lease = await tx.get<StoredLease>('leases', [command.profileId, command.sessionId]);
        if (!lease || lease.generation !== command.generation || lease.writerId !== command.writerId) reject('OTHER_WRITER', '另一页正在负责这局练习，请重新读取。');
        if (lease.version !== session.writeVersion || session.writeVersion !== command.expectedVersion) reject('STALE_WRITE', '练习进度已经更新，请重新读取。');
        const [attempts, mistakes] = await Promise.all([profileAttemptsIn(tx, command.profileId), profileMistakesIn(tx, command.profileId)]);
        const progress = progressFor(session, attempts, mistakes);
        const changed = applyPracticeAction(progress, command, nowMs());
        if (!changed.ok) reject(changed.code, changed.message);
        const updated = changed.value.session;
        await tx.put('sessions', updated);
        if (changed.value.attempt) await tx.add('attempts', { ...changed.value.attempt, profileId: command.profileId });
        for (const mistake of changed.value.mistakes) await tx.put('mistakes', { ...mistake, profileId: command.profileId });
        const operation: Operation = { opId: command.opId, sessionId: command.sessionId, input, resultingVersion: updated.writeVersion };
        await tx.add('operations', { ...operation, profileId: command.profileId });
        if (updated.phase === 'finished' || updated.phase === 'endedEarly') {
          const updatedProfile = { ...profile, activeSession: null };
          await tx.put('profiles', updatedProfile);
          await tx.delete('leases', [command.profileId, command.sessionId]);
        } else {
          await tx.put('leases', { ...lease, version: updated.writeVersion });
        }
        return updated;
      });
    },

    async ranks(ref, level, questionCount) {
      return execute(['profiles', 'sessions'], 'readonly', async tx => {
        await profileIn(tx, ref);
        return rankSessions(ref.profileId, await profileSessionsIn(tx, ref.profileId), level, questionCount);
      });
    },

    async history(ref) {
      return execute(['profiles', 'sessions'], 'readonly', async tx => {
        await profileIn(tx, ref);
        return historyForProfile(await profileSessionsIn(tx, ref.profileId), ref.profileId);
      });
    },

    async exportProfile(ref) {
      return execute(['profiles', 'words', 'variants', 'sessions', 'attempts', 'operations', 'mistakes'], 'readonly', async tx => {
        const profile = await profileIn(tx, ref);
        const [words, variants, sessions, attempts, operations, mistakes] = await Promise.all([
          profileWordsIn(tx, ref.profileId), profileVariantsIn(tx, ref.profileId), profileSessionsIn(tx, ref.profileId),
          profileAttemptsIn(tx, ref.profileId), profileOperationsIn(tx, ref.profileId), profileMistakesIn(tx, ref.profileId),
        ]);
        const { generation: _generation, ...portableProfile } = profile;
        return {
          format: 'WordSpellHelper.profile', version: 1, exportedAt: nowMs(), profile: portableProfile,
          words, variants, sessions, attempts: attempts.map(withoutProfileId),
          operations: operations.map(withoutProfileId), mistakes: mistakes.map(withoutProfileId),
        } satisfies ProfileArchive;
      });
    },

    async inspectBackup(raw) {
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { return { ok: false, code: 'BAD_BACKUP', message: '备份文件不是有效的 JSON，原有资料没有更改。' }; }
      let archive: ProfileArchive;
      try { archive = validateArchiveShape(parsed); } catch (error) { return failed(error); }
      const exists = await execute(['profiles'], 'readonly', async tx => !!await tx.get('profiles', archive.profile.id));
      if (!exists.ok) return exists;
      return ok({ archive, wordCount: archive.words.length, sessionCount: archive.sessions.length, sameIdExists: exists.value });
    },

    async restore(backup, target, nickname) {
      const inspected = await app.inspectBackup(JSON.stringify(backup?.archive));
      if (!inspected.ok) return inspected;
      const archive = inspected.value.archive;
      let normalized: { nickname: string; nameKey: string };
      try { normalized = normalizeNickname(nickname || archive.profile.nickname); } catch (error) { return failed(error); }
      return execute(['profiles', 'words', 'variants', 'sessions', 'attempts', 'operations', 'mistakes', 'leases'], 'readwrite', async tx => {
        const allProfiles = await tx.getAll<Profile>('profiles');
        const existing = await tx.get<Profile>('profiles', archive.profile.id);
        let targetProfile: Profile | undefined;
        if (target.kind === 'new') {
          if (existing) reject('ALREADY_RESTORED', '这个备份已经在本设备恢复，请选择原有昵称或覆盖它。');
          if (allProfiles.some(profile => profile.nameKey === normalized.nameKey)) reject('NAME_TAKEN', '这个昵称已经有人使用，请换一个昵称。');
        } else {
          if (target.ref.profileId !== archive.profile.id) reject('INVALID_INPUT', '只能用同一个档案编号覆盖原昵称。');
          targetProfile = existing;
          if (!targetProfile) reject('NOT_FOUND', '找不到要覆盖的昵称。');
          if (targetProfile.generation !== target.ref.generation) reject('STALE_WRITE', '这个档案已经更新，请重新读取后再覆盖。');
          if (allProfiles.some(profile => profile.id !== targetProfile!.id && profile.nameKey === normalized.nameKey)) reject('NAME_TAKEN', '这个昵称已经被其他档案使用。');
        }
        const profile: Profile = {
          ...archive.profile, nickname: normalized.nickname, nameKey: normalized.nameKey,
          generation: newId(),
        };
        const words = mergeSchoolWords(archive.words, schoolCatalog);
        const variants = ruleVariantsForWords(words, ruleSet);
        const stores = ['words', 'variants', 'sessions', 'attempts', 'operations', 'mistakes', 'leases'] as const;
        for (const store of stores) {
          const records = await tx.getAll<Record<string, unknown>>(store, profile.id);
          await Promise.all(records.map(record => tx.delete(store, getKey(store, record))));
        }
        await tx.put('profiles', profile);
        await Promise.all([
          ...words.map(word => tx.put('words', { ...word, profileId: profile.id })),
          ...variants.map(variant => tx.put('variants', { ...variant, profileId: profile.id })),
        ]);
        for (const session of archive.sessions) await tx.put('sessions', session);
        for (const attempt of archive.attempts) await tx.put('attempts', { ...attempt, profileId: profile.id });
        for (const operation of archive.operations) await tx.put('operations', { ...operation, profileId: profile.id });
        for (const mistake of archive.mistakes) await tx.put('mistakes', { ...mistake, profileId: profile.id });
        return profile;
      });
    },

    close() { repository?.close?.(); },
  };
  return app;
}
