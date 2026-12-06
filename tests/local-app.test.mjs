import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const catalog = JSON.parse(await readFile('content/school-words.json', 'utf8'));
const ruleSet = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const harness = await build({
  entryPoints: ['tests/fixtures/local-app-browser-entry.ts'], bundle: true, write: false,
  format: 'iife', platform: 'browser', target: ['es2022'],
});
let browser;
let server;
let baseUrl;

test.before(async () => {
  browser = await chromium.launch({ headless: true });
  server = createServer(async (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(await readFile('dist/index.html', 'utf8'));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/family/site/`;
});
test.after(async () => {
  await browser?.close();
  await new Promise(resolve => server?.close(resolve));
});

async function newPage(context = undefined) {
  context ??= await browser.newContext();
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.addScriptTag({ content: harness.outputFiles[0].text });
  return page;
}
async function makeApp(page, dbName, extra = {}) {
  return page.evaluate(options => window.__makeLocalApp(options), {
    dbName, schoolCatalog: catalog, ruleSet, ...extra,
  });
}
async function call(page, method, ...args) {
  return page.evaluate(({ method, args }) => window.__callLocalApp(method, ...args), { method, args });
}
function assertOk(result) {
  assert.equal(result.ok, true, result.message);
  return result.value;
}

 test('profiles normalize names, persist across pages, and isolate words and coverage', async () => {
  const context = await browser.newContext();
  const first = await newPage(context);
  const second = await newPage(context);
  const dbName = `WordSpellHelper-test-profiles-${crypto.randomUUID()}`;
  const opened = await makeApp(first, dbName);
  assert.equal(assertOk(opened).mode, 'browser');
  const alice = assertOk(await call(first, 'createProfile', '  Ａlice  '));
  assert.equal(alice.nickname, 'Alice');
  assert.equal(alice.nameKey, 'alice');
  const duplicate = await call(first, 'createProfile', 'alice');
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'NAME_TAKEN');
  assert.equal(assertOk(await makeApp(second, dbName)).profiles.length, 1);
  const bob = assertOk(await call(second, 'createProfile', 'Bob'));
  const imported = assertOk(await call(first, 'importWords', { profileId: alice.id, generation: alice.generation }, [
    { word: 'lamb', meaning: '羔羊' }, { word: 'LAMB', meaning: '重复词' },
  ]));
  assert.deepEqual(imported, { added: 1, duplicates: 1 });
  const aliceWords = assertOk(await call(first, 'listWords', { profileId: alice.id, generation: alice.generation }));
  assert.equal(aliceWords.length, 1);
  assert.equal(aliceWords[0].meaning, '羔羊');
  const bobWords = assertOk(await call(second, 'listWords', { profileId: bob.id, generation: bob.generation }));
  assert.equal(bobWords.length, 0);
  const coverage = assertOk(await call(first, 'coverage', { profileId: alice.id, generation: alice.generation }));
  assert.deepEqual(coverage.map(row => [row.level, row.eligibleWordCount]), [['low', 1], ['medium', 0], ['high', 0]]);
  assertOk(await call(first, 'setWordEnabled', { profileId: alice.id, generation: alice.generation }, 'lamb', false));
  assert.equal(assertOk(await call(first, 'listWords', { profileId: alice.id, generation: alice.generation }))[0].enabled, false);
  assert.equal(assertOk(await call(second, 'listWords', { profileId: bob.id, generation: bob.generation })).length, 0);
  await context.close();
});

test('two pages read back, take over, reject the old writer, and replay a committed operation once', async () => {
  const context = await browser.newContext();
  const first = await newPage(context);
  const second = await newPage(context);
  const dbName = `WordSpellHelper-test-writes-${crypto.randomUUID()}`;
  await makeApp(first, dbName);
  const profile = assertOk(await call(first, 'createProfile', '小林'));
  assertOk(await call(first, 'importWords', { profileId: profile.id, generation: profile.generation }, [{ word: 'lamb' }]));
  const session = assertOk(await call(first, 'start', { profileId: profile.id, generation: profile.generation }, 'low', null, 'start-op', 'writer-one'));
  assert.equal(session.questions.length, 1);
  await makeApp(second, dbName);
  const ref = { profileId: profile.id, generation: profile.generation };
  const readBack = assertOk(await call(second, 'resume', ref, session.id, 'writer-two'));
  assert.equal(readBack.progress.session.id, session.id);
  assert.equal(readBack.canWrite, false);
  const takeover = assertOk(await call(second, 'takeOver', ref, session.id, 'writer-two', session.writeVersion));
  assert.equal(takeover.writeVersion, session.writeVersion + 1);
  const question = takeover.questions[0];
  const blank = question.blanks[0];
  const wrong = blank.options.find(option => option !== blank.answer);
  const stale = await call(first, 'commit', {
    profileId: profile.id, generation: profile.generation, writerId: 'writer-one', sessionId: session.id,
    expectedVersion: session.writeVersion, opId: 'stale-write', questionId: question.questionId,
    blankIndex: 0, action: { kind: 'choose', choice: blank.answer }, elapsedDeltaMs: 100,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'OTHER_WRITER');
  const wrongAction = {
    profileId: profile.id, generation: profile.generation, writerId: 'writer-two', sessionId: session.id,
    expectedVersion: takeover.writeVersion, opId: 'same-wrong-op', questionId: question.questionId,
    blankIndex: 0, action: { kind: 'choose', choice: wrong }, elapsedDeltaMs: 1000,
  };
  const firstCommit = assertOk(await call(second, 'commit', wrongAction));
  const replay = assertOk(await call(second, 'commit', wrongAction));
  assert.equal(replay.writeVersion, firstCommit.writeVersion);
  assert.equal((await call(second, 'detail', ref, session.id)).value.attempts.length, 1);
  const correctAction = {
    ...wrongAction, expectedVersion: firstCommit.writeVersion, opId: 'retry-op',
    action: { kind: 'choose', choice: blank.answer }, elapsedDeltaMs: 300,
  };
  const reviewed = assertOk(await call(second, 'commit', correctAction));
  assert.equal(reviewed.phase, 'review');
  assert.equal(reviewed.completedWords[0].points, 6);
  const finished = assertOk(await call(second, 'commit', {
    ...correctAction, expectedVersion: reviewed.writeVersion, opId: 'finish-op', blankIndex: null,
    action: { kind: 'finish' }, elapsedDeltaMs: 0,
  }));
  assert.equal(finished.phase, 'finished');
  assert.equal(assertOk(await call(second, 'ranks', ref, 'low', 1))[0].score, 6);
  assert.equal(assertOk(await call(second, 'history', ref))[0].id, session.id);
  assert.equal(assertOk(await call(second, 'selectProfile', profile.id)).activeSession, null);
  await context.close();
});

test('backup inspect and restore preserve active progress, replace only the matching profile, and reject damaged archives', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  const dbName = `WordSpellHelper-test-backup-${crypto.randomUUID()}`;
  await makeApp(page, dbName);
  const profile = assertOk(await call(page, 'createProfile', '恢复测试'));
  assertOk(await call(page, 'importWords', { profileId: profile.id, generation: profile.generation }, [{ word: 'lamb', meaning: '羔羊' }]));
  const ref = { profileId: profile.id, generation: profile.generation };
  const session = assertOk(await call(page, 'start', ref, 'low', null, 'start-backup', 'writer-old'));
  const q = session.questions[0];
  const badChoice = q.blanks[0].options.find(option => option !== q.blanks[0].answer);
  const attempted = assertOk(await call(page, 'commit', {
    profileId: profile.id, generation: profile.generation, writerId: 'writer-old', sessionId: session.id,
    expectedVersion: session.writeVersion, opId: 'one-wrong', questionId: q.questionId,
    blankIndex: 0, action: { kind: 'choose', choice: badChoice }, elapsedDeltaMs: 700,
  }));
  const archive = assertOk(await call(page, 'exportProfile', ref));
  assert.equal(Object.hasOwn(archive.profile, 'generation'), false);
  const inspected = assertOk(await call(page, 'inspectBackup', JSON.stringify(archive)));
  assert.equal(inspected.wordCount, 1);
  assert.equal(inspected.sessionCount, 1);
  assert.equal(inspected.sameIdExists, true);
  const tampered = structuredClone(archive);
  tampered.attempts[0].choice = q.blanks[0].answer;
  const damaged = await call(page, 'inspectBackup', JSON.stringify(tampered));
  assert.equal(damaged.ok, false);
  assert.equal(damaged.code, 'BAD_BACKUP');
  const chooseOperation = archive.operations.find(operation => operation.opId === archive.attempts[0].opId);
  const mismatchedChoice = structuredClone(archive);
  mismatchedChoice.operations.find(operation => operation.opId === archive.attempts[0].opId).input.action.choice = q.blanks[0].answer;
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(mismatchedChoice))).code, 'BAD_BACKUP');
  const injectedWriter = structuredClone(archive);
  injectedWriter.operations.find(operation => operation.opId === archive.attempts[0].opId).input.writerId = 'injected';
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(injectedWriter))).code, 'BAD_BACKUP');
  const withoutStart = structuredClone(archive);
  withoutStart.operations = withoutStart.operations.filter(operation => operation.input.action.kind !== 'start');
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(withoutStart))).code, 'BAD_BACKUP');
  const tooNewVersion = structuredClone(archive);
  tooNewVersion.operations.find(operation => operation.opId === archive.attempts[0].opId).resultingVersion = 500;
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(tooNewVersion))).code, 'BAD_BACKUP');
  const missingActivePointer = structuredClone(archive);
  missingActivePointer.profile.activeSession = null;
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(missingActivePointer))).code, 'BAD_BACKUP');
  assert.ok(chooseOperation);
  const newer = structuredClone(archive);
  newer.version = 2;
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(newer))).code, 'NEWER_FORMAT');

  const otherProfile = assertOk(await call(page, 'createProfile', '其他人'));
  assertOk(await call(page, 'setWordEnabled', ref, 'lamb', false));
  const replaced = assertOk(await call(page, 'restore', inspected, { kind: 'replace', ref }, '恢复测试'));
  assert.notEqual(replaced.generation, profile.generation);
  const stale = await call(page, 'listWords', ref);
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_WRITE');
  assert.equal(assertOk(await call(page, 'listWords', { profileId: profile.id, generation: replaced.generation }))[0].enabled, true);
  assert.equal((await call(page, 'listWords', { profileId: otherProfile.id, generation: otherProfile.generation })).value.length, 0);
  const resumed = assertOk(await call(page, 'resume', { profileId: profile.id, generation: replaced.generation }, session.id, 'writer-new'));
  assert.equal(resumed.canWrite, false, 'writer permission does not travel with the archive');
  assert.equal(resumed.progress.attempts.length, 1);
  assert.equal(resumed.progress.session.writeVersion, attempted.writeVersion);
  await context.close();
});

test('a restored archive can be moved to a new database and manual mode can export then import', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  const sourceDb = `WordSpellHelper-test-move-${crypto.randomUUID()}`;
  await makeApp(page, sourceDb);
  const profile = assertOk(await call(page, 'createProfile', '搬家'));
  assertOk(await call(page, 'importWords', { profileId: profile.id, generation: profile.generation }, [{ word: 'receive', meaning: '收到' }]));
  const archive = assertOk(await call(page, 'exportProfile', { profileId: profile.id, generation: profile.generation }));
  const targetDb = `WordSpellHelper-test-moved-${crypto.randomUUID()}`;
  assert.equal(assertOk(await makeApp(page, targetDb)).mode, 'browser');
  const preview = assertOk(await call(page, 'inspectBackup', JSON.stringify(archive)));
  assert.equal(preview.sameIdExists, false);
  const restored = assertOk(await call(page, 'restore', preview, { kind: 'new' }, archive.profile.nickname));
  assert.equal(restored.id, profile.id);
  assert.equal(assertOk(await call(page, 'listWords', { profileId: restored.id, generation: restored.generation }))[0].word, 'receive');

  assert.equal(assertOk(await makeApp(page, `WordSpellHelper-test-manual-${crypto.randomUUID()}`, { useIndexedDb: false })).mode, 'manual');
  const manual = assertOk(await call(page, 'createProfile', '手动备份'));
  assertOk(await call(page, 'importWords', { profileId: manual.id, generation: manual.generation }, [{ word: 'lamb' }]));
  const manualArchive = assertOk(await call(page, 'exportProfile', { profileId: manual.id, generation: manual.generation }));
  assert.equal(assertOk(await call(page, 'inspectBackup', JSON.stringify(manualArchive))).wordCount, 1);
  assert.equal(assertOk(await makeApp(page, `WordSpellHelper-test-manual-target-${crypto.randomUUID()}`, { useIndexedDb: false })).mode, 'manual');
  const portablePreview = assertOk(await call(page, 'inspectBackup', JSON.stringify(manualArchive)));
  assert.equal(portablePreview.sameIdExists, false);
  const portable = assertOk(await call(page, 'restore', portablePreview, { kind: 'new' }, '手动恢复'));
  assert.equal(assertOk(await call(page, 'listWords', { profileId: portable.id, generation: portable.generation }))[0].word, 'lamb');
  await context.close();
});


test('backup state outcomes must agree with actual attempts after a high first blank', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  await makeApp(page, `WordSpellHelper-test-high-backup-${crypto.randomUUID()}`);
  const profile = assertOk(await call(page, 'createProfile', '高档检查'));
  const ref = { profileId: profile.id, generation: profile.generation };
  assertOk(await call(page, 'importWords', ref, [{ word: 'necessary' }]));
  const session = assertOk(await call(page, 'start', ref, 'high', null, 'high-start', 'writer'));
  const question = session.questions[0];
  const firstAnswer = question.blanks[0].answer;
  const changed = assertOk(await call(page, 'commit', {
    profileId: profile.id, generation: profile.generation, writerId: 'writer', sessionId: session.id,
    expectedVersion: session.writeVersion, opId: 'high-first-correct', questionId: question.questionId,
    blankIndex: 0, action: { kind: 'choose', choice: firstAnswer }, elapsedDeltaMs: 0,
  }));
  const archive = assertOk(await call(page, 'exportProfile', ref));
  assert.deepEqual(changed.currentBlanks, ['firstTry']);
  const forged = structuredClone(archive);
  forged.sessions[0].currentBlanks[0] = 'revealed';
  assert.equal((await call(page, 'inspectBackup', JSON.stringify(forged))).code, 'BAD_BACKUP');
  await context.close();
});

test('profile selection refreshes newly reviewed variants for personal words without changing frozen questions', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  const dbName = `WordSpellHelper-test-rules-upgrade-${crypto.randomUUID()}`;
  await makeApp(page, dbName);
  const profile = assertOk(await call(page, 'createProfile', '规则升级'));
  const ref = { profileId: profile.id, generation: profile.generation };
  assertOk(await call(page, 'importWords', ref, [{ word: 'lamb' }]));
  const oldSession = assertOk(await call(page, 'start', ref, 'low', null, 'v1-start', 'writer-v1'));
  assert.deepEqual(oldSession.questions.map(question => question.word), ['lamb']);
  const frozenQuestions = structuredClone(oldSession.questions);
  assertOk(await call(page, 'importWords', ref, [{ word: 'novelword' }]));
  assertOk(await call(page, 'setWordEnabled', ref, 'lamb', false));
  const beforeRuleChange = assertOk(await call(page, 'exportProfile', ref));
  const newRules = structuredClone(ruleSet);
  newRules.version = 2;
  for (const variant of newRules.reviewed) variant.rulesVersion = 2;
  newRules.reviewed.push({
    id: 'novelword-low-v2', word: 'novelword', level: 'low', rulesVersion: 2,
    blanks: [{ start: 0, length: 1, answer: 'n', options: ['n', 'm', 'v', 'w'], practicePoint: '首字母 n' }],
  });
  await makeApp(page, dbName, { ruleSet: newRules });
  assertOk(await call(page, 'selectProfile', profile.id));
  const coverage = assertOk(await call(page, 'coverage', ref));
  assert.equal(coverage[0].eligibleWordCount, 1);
  const session = assertOk(await call(page, 'start', ref, 'low', { sessionId: oldSession.id, writeVersion: oldSession.writeVersion }, 'v2-start', 'writer-v2'));
  assert.deepEqual(session.questions.map(question => question.word), ['novelword']);
  const history = assertOk(await call(page, 'history', ref));
  assert.deepEqual(history.find(item => item.id === oldSession.id).questions, frozenQuestions);
  assert.equal(history.find(item => item.id === oldSession.id).phase, 'endedEarly');
  assert.deepEqual(beforeRuleChange.sessions, [oldSession]);
  await context.close();
});

test('backup accepts two wrong choices left unrevealed when the session ends early', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  await makeApp(page, `WordSpellHelper-test-early-await-reveal-${crypto.randomUUID()}`);
  const profile = assertOk(await call(page, 'createProfile', '提前结束'));
  const ref = { profileId: profile.id, generation: profile.generation };
  assertOk(await call(page, 'importWords', ref, [{ word: 'lamb' }]));
  const session = assertOk(await call(page, 'start', ref, 'low', null, 'early-start', 'writer'));
  const question = session.questions[0];
  const wrongChoices = question.blanks[0].options.filter(option => option !== question.blanks[0].answer);
  let version = session.writeVersion;
  for (let index = 0; index < 2; index++) {
    const changed = assertOk(await call(page, 'commit', {
      profileId: profile.id, generation: profile.generation, writerId: 'writer', sessionId: session.id,
      expectedVersion: version, opId: `early-wrong-${index + 1}`, questionId: question.questionId,
      blankIndex: 0, action: { kind: 'choose', choice: wrongChoices[index] }, elapsedDeltaMs: 100,
    }));
    version = changed.writeVersion;
  }
  assert.equal(assertOk(await call(page, 'detail', ref, session.id)).session.phase, 'awaitReveal');
  assert.equal(assertOk(await call(page, 'commit', {
    profileId: profile.id, generation: profile.generation, writerId: 'writer', sessionId: session.id,
    expectedVersion: version, opId: 'early-end', questionId: question.questionId,
    blankIndex: null, action: { kind: 'endEarly' }, elapsedDeltaMs: 0,
  })).phase, 'endedEarly');
  const archive = assertOk(await call(page, 'exportProfile', ref));
  assert.equal(assertOk(await call(page, 'inspectBackup', JSON.stringify(archive))).sessionCount, 1);
  await context.close();
});

test('start uses expected-active compare-and-swap and archives only the confirmed old session', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  const dbName = `WordSpellHelper-test-replace-${crypto.randomUUID()}`;
  await makeApp(page, dbName);
  const profile = assertOk(await call(page, 'createProfile', '替换'));
  const ref = { profileId: profile.id, generation: profile.generation };
  assertOk(await call(page, 'importWords', ref, [{ word: 'lamb' }]));
  const old = assertOk(await call(page, 'start', ref, 'low', null, 'start-old', 'writer-a'));
  const active = await call(page, 'start', ref, 'low', null, 'start-without-confirm', 'writer-b');
  assert.equal(active.code, 'ACTIVE_SESSION');
  const stale = await call(page, 'start', ref, 'low', { sessionId: old.id, writeVersion: old.writeVersion + 1 }, 'start-stale', 'writer-b');
  assert.equal(stale.code, 'STALE_WRITE');
  const replacement = assertOk(await call(page, 'start', ref, 'low', { sessionId: old.id, writeVersion: old.writeVersion }, 'start-new', 'writer-b'));
  assert.notEqual(replacement.id, old.id);
  const history = assertOk(await call(page, 'history', ref));
  assert.equal(history.find(session => session.id === old.id).phase, 'endedEarly');
  assert.equal(history.find(session => session.id === replacement.id).phase, 'answer');
  const replay = assertOk(await call(page, 'start', ref, 'low', { sessionId: old.id, writeVersion: old.writeVersion }, 'start-new', 'writer-b'));
  assert.equal(replay.id, replacement.id);
  await context.close();
});

test('invalid import and invalid writes abort without partial records', async () => {
  const context = await browser.newContext();
  const page = await newPage(context);
  await makeApp(page, `WordSpellHelper-test-abort-${crypto.randomUUID()}`);
  const profile = assertOk(await call(page, 'createProfile', '事务'));
  const ref = { profileId: profile.id, generation: profile.generation };
  const invalidImport = await call(page, 'importWords', ref, [{ word: 'lamb' }, { word: 23 }]);
  assert.equal(invalidImport.ok, false);
  assert.equal(assertOk(await call(page, 'listWords', ref)).length, 0);
  assertOk(await call(page, 'importWords', ref, [{ word: 'lamb' }]));
  const session = assertOk(await call(page, 'start', ref, 'low', null, 'start', 'writer'));
  const invalidChoose = await call(page, 'commit', {
    profileId: profile.id, generation: profile.generation, writerId: 'writer', sessionId: session.id,
    expectedVersion: session.writeVersion, opId: 'invalid', questionId: session.questions[0].questionId,
    blankIndex: 0, action: { kind: 'choose', choice: 'not-an-option' }, elapsedDeltaMs: 999,
  });
  assert.equal(invalidChoose.ok, false);
  assert.equal(invalidChoose.code, 'INVALID_ACTION');
  const detail = assertOk(await call(page, 'detail', ref, session.id));
  assert.equal(detail.session.elapsedMs, 0);
  assert.equal(detail.attempts.length, 0);
  await context.close();
});

test('upgrading an existing nickname adds the daily library once and preserves its backup and active round', async () => {
  const context = await browser.newContext();
  try {
    const page = await newPage(context);
    const dbName = 'daily-upgrade-' + crypto.randomUUID();
    assertOk(await makeApp(page, dbName, { schoolCatalog: { schemaVersion: 1, words: [] } }));
    const profile = assertOk(await call(page, 'createProfile', '旧昵称'));
    const ref = { profileId: profile.id, generation: profile.generation };
    assertOk(await call(page, 'importWords', ref, [{ word: 'lamb', meaning: '我的小羊' }, { word: 'knee' }]));
    assertOk(await call(page, 'setWordEnabled', ref, 'knee', false));
    const session = assertOk(await call(page, 'start', ref, 'low', null, 'old-start', 'old-writer'));
    const backup = assertOk(await call(page, 'exportProfile', ref));
    const content = await page.evaluate(() => ({
      schoolCatalog: JSON.parse(document.querySelector('#school-catalog').textContent),
      ruleSet: JSON.parse(document.querySelector('#reviewed-rules').textContent),
    }));
    assertOk(await makeApp(page, dbName, content));
    assertOk(await call(page, 'selectProfile', profile.id));
    const library = assertOk(await call(page, 'listWords', ref));
    assert.ok(library.length >= 2000);
    assert.equal(library.find(item => item.word === 'lamb').meaning, '我的小羊');
    assert.equal(library.find(item => item.word === 'knee').enabled, false);
    assert.deepEqual(assertOk(await call(page, 'resume', ref, session.id, 'old-writer')).progress.session.questions, session.questions);
    const rewrites = await page.evaluate(async id => {
      let writes = 0;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) { writes++; return put.apply(this, args); };
      try {
        const result = await window.__callLocalApp('selectProfile', id);
        if (!result.ok) throw Error(result.message);
      } finally { IDBObjectStore.prototype.put = put; }
      return writes;
    }, profile.id);
    assert.equal(rewrites, 0);
    assertOk(await makeApp(page, dbName + '-restored', content));
    const preview = assertOk(await call(page, 'inspectBackup', JSON.stringify(backup)));
    const restored = assertOk(await call(page, 'restore', preview, { kind: 'new' }));
    const restoredRef = { profileId: restored.id, generation: restored.generation };
    const recovered = assertOk(await call(page, 'exportProfile', restoredRef));
    assert.equal(recovered.words.length, library.length);
    assert.deepEqual(recovered.sessions[0].questions, session.questions);
    assert.ok(assertOk(await call(page, 'inspectBackup', JSON.stringify(recovered))).wordCount >= 2000);
  } finally { await context.close(); }
});
