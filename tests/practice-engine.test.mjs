import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadTypeScript } from './load-ts.mjs';

const { applyPracticeAction } = await loadTypeScript('src/modules/practice-engine.ts');
const { PracticeTimer } = await loadTypeScript('src/modules/practice-timer.ts');
const rules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const { draw } = await loadTypeScript('src/modules/generator.ts');
const word = wordText => ({ word: wordText, enabled: true, source: 'school', meaning: '' });
const ids = (() => { let id = 0; return () => `id-${++id}`; })();
const sequence = (...values) => { let i = 0; return () => values[Math.min(i++, values.length - 1)]; };

function progressFor(level, selectedWords, variants) {
  const result = draw(selectedWords, variants, [], new Set(), level, () => 0.4, ids);
  assert.equal(result.ok, true);
  const questions = result.value;
  const session = {
    id: ids(), profileId: 'profile-1', level, questions, questionIndex: 0, blankIndex: 0,
    phase: 'answer', currentBlanks: [], completedWords: [], elapsedMs: 0,
    writeVersion: 1, feedRevision: 1, startedAt: 1000, endedAt: null,
  };
  return { session, attempts: [], mistakes: [] };
}

function command(progress, action, { choice, blankIndex = null, elapsedDeltaMs = 0, expectedVersion } = {}) {
  const session = progress.session;
  return {
    profileId: session.profileId, generation: 'generation-1', writerId: 'writer-1',
    sessionId: session.id, expectedVersion: expectedVersion ?? session.writeVersion,
    opId: ids(), questionId: session.questions[session.questionIndex]?.questionId ?? 'none',
    blankIndex, action: choice === undefined ? { kind: action } : { kind: action, choice }, elapsedDeltaMs,
  };
}

function apply(progress, action, options) {
  return applyPracticeAction(progress, command(progress, action, options), 2000 + progress.session.writeVersion);
}

function choose(progress, value, elapsedDeltaMs = 0) {
  const session = progress.session;
  const question = session.questions[session.questionIndex];
  const blank = question.blanks[session.blankIndex];
  const result = apply(progress, 'choose', { choice: value, blankIndex: session.blankIndex, elapsedDeltaMs });
  assert.equal(result.ok, true, result.message);
  return result.value;
}

function correct(progress) {
  const q = progress.session.questions[progress.session.questionIndex];
  return q.blanks[progress.session.blankIndex].answer;
}
function wrong(progress, exclude = []) {
  const q = progress.session.questions[progress.session.questionIndex];
  return q.blanks[progress.session.blankIndex].options.find(option => option !== q.blanks[progress.session.blankIndex].answer && !exclude.includes(option));
}
function next(progress) {
  const result = apply(progress, 'next');
  assert.equal(result.ok, true, result.message);
  return { ...progress, session: result.value.session, attempts: [...progress.attempts, ...(result.value.attempt ? [result.value.attempt] : [])], mistakes: result.value.mistakes };
}

test('first wrong answer stays in answer, a retry earns six points, and the mistake remains pending', () => {
  const progress = progressFor('low', [word('lamb')], rules.reviewed.filter(item => item.word === 'lamb'));
  const badChoice = wrong(progress);
  const first = choose(progress, badChoice, 5000);
  assert.equal(first.session.phase, 'answer');
  assert.equal(first.session.elapsedMs, 5000);
  assert.equal(first.session.feedRevision, progress.session.feedRevision);
  assert.equal(first.attempt.ordinal, 1);
  assert.equal(first.attempt.correct, false);
  assert.equal(first.mistakes[0].pending, true);
  const retryProgress = { ...progress, session: first.session, attempts: [first.attempt], mistakes: first.mistakes };
  const second = choose(retryProgress, correct(retryProgress), 700);
  assert.equal(second.session.phase, 'review');
  assert.equal(second.session.completedWords[0].points, 6);
  assert.equal(second.session.feedRevision, progress.session.feedRevision + 1);
  assert.equal(second.notifyGame, true);
  assert.equal(second.mistakes[0].pending, true);
});


test('the retry cannot repeat the same wrong option', () => {
  const progress = progressFor('low', [word('lamb')], rules.reviewed.filter(item => item.word === 'lamb'));
  const firstWrong = wrong(progress);
  const first = choose(progress, firstWrong);
  const afterFirst = { ...progress, session: first.session, attempts: [first.attempt], mistakes: first.mistakes };
  const repeated = apply(afterFirst, 'choose', { choice: firstWrong, blankIndex: 0 });
  assert.equal(repeated.ok, false);
  assert.equal(repeated.code, 'INVALID_ACTION');
});

test('endEarly saves the active answer time before ending the session', () => {
  const progress = progressFor('low', [word('lamb')], rules.reviewed.filter(item => item.word === 'lamb'));
  const result = apply(progress, 'endEarly', { elapsedDeltaMs: 2300 });
  assert.equal(result.ok, true);
  assert.equal(result.value.session.elapsedMs, 2300);
  assert.equal(result.value.session.phase, 'endedEarly');
});

test('two wrong answers pause in awaitReveal and reveal settles zero once', () => {
  const progress = progressFor('medium', [word('receive')], rules.reviewed.filter(item => item.word === 'receive'));
  const first = choose(progress, wrong(progress), 400);
  const afterFirst = { ...progress, session: first.session, attempts: [first.attempt], mistakes: first.mistakes };
  const second = choose(afterFirst, wrong(afterFirst, [first.attempt.choice]), 300);
  assert.equal(second.session.phase, 'awaitReveal');
  assert.equal(second.session.elapsedMs, 700);
  assert.equal(second.session.feedRevision, progress.session.feedRevision);
  const afterSecond = { ...afterFirst, session: second.session, attempts: [...afterFirst.attempts, second.attempt], mistakes: second.mistakes };
  const reveal = apply(afterSecond, 'reveal', { blankIndex: 0 });
  assert.equal(reveal.ok, true);
  assert.equal(reveal.value.session.phase, 'review');
  assert.deepEqual(reveal.value.session.completedWords[0], { questionId: progress.session.questions[0].questionId, blanks: ['revealed'], points: 0 });
  assert.equal(reveal.value.notifyGame, true);
  const invalid = apply({ ...afterSecond, session: reveal.value.session }, 'reveal', { blankIndex: 0 });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_ACTION');
});


test('revealing the first high-difficulty blank returns to answer for the second blank and can score five', () => {
  let progress = progressFor('high', [word('necessary')], rules.reviewed.filter(item => item.word === 'necessary'));
  let change = choose(progress, wrong(progress));
  progress = { ...progress, session: change.session, attempts: [change.attempt], mistakes: change.mistakes };
  change = choose(progress, wrong(progress, [progress.attempts[0].choice]));
  progress = { ...progress, session: change.session, attempts: [...progress.attempts, change.attempt], mistakes: change.mistakes };
  assert.equal(progress.session.phase, 'awaitReveal');
  change = apply(progress, 'reveal', { blankIndex: 0 });
  assert.equal(change.ok, true);
  progress = { ...progress, session: change.value.session, mistakes: change.value.mistakes };
  assert.equal(progress.session.phase, 'answer');
  assert.equal(progress.session.blankIndex, 1);
  change = choose(progress, correct(progress));
  assert.equal(change.session.phase, 'review');
  assert.equal(change.session.completedWords[0].points, 5);
});

test('high difficulty settles each blank separately and first-try then retry scores eight', () => {
  const progress = progressFor('high', [word('necessary')], rules.reviewed.filter(item => item.word === 'necessary'));
  const first = choose(progress, correct(progress));
  assert.equal(first.session.phase, 'answer');
  assert.equal(first.session.blankIndex, 1);
  assert.deepEqual(first.session.currentBlanks, ['firstTry']);
  const secondProgress = { ...progress, session: first.session, attempts: [first.attempt], mistakes: first.mistakes };
  const secondWrong = choose(secondProgress, wrong(secondProgress));
  const afterWrong = { ...secondProgress, session: secondWrong.session, attempts: [...secondProgress.attempts, secondWrong.attempt], mistakes: secondWrong.mistakes };
  const retry = choose(afterWrong, correct(afterWrong));
  assert.equal(retry.session.phase, 'review');
  assert.equal(retry.session.completedWords[0].points, 8);
  assert.deepEqual(retry.session.completedWords[0].blanks, ['firstTry', 'afterRetry']);
});

test('only a first-try answer covering the whole old mistake clears its priority', () => {
  const variants = rules.reviewed.filter(item => item.word === 'birthday' && item.id === 'birthday-medium-day');
  const progress = progressFor('medium', [word('birthday')], variants);
  progress.mistakes = [{ word: 'birthday', start: 5, length: 3, variantId: 'birthday-medium-day', lastPracticedAt: 10, pending: true }];
  const result = choose(progress, correct(progress));
  assert.equal(result.mistakes[0].pending, false);
});

test('invalid and stale commands do not alter the supplied progress', () => {
  const progress = progressFor('low', [word('lamb')], rules.reviewed.filter(item => item.word === 'lamb'));
  const before = structuredClone(progress);
  const invalid = apply(progress, 'choose', { choice: 'not-an-option', blankIndex: 0 });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'INVALID_ACTION');
  const stale = apply(progress, 'checkpoint', { expectedVersion: 0 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'STALE_WRITE');
  assert.deepEqual(progress, before);
});

test('next, finish, and early end enforce the last-question boundary', () => {
  const twoWords = [word('lamb'), word('knee')];
  const progress = progressFor('low', twoWords, rules.reviewed.filter(item => ['lamb', 'knee'].includes(item.word) && item.level === 'low'));
  const first = choose(progress, correct(progress));
  const review = { ...progress, session: first.session, attempts: [first.attempt], mistakes: first.mistakes };
  assert.equal(apply(review, 'finish').code, 'INVALID_ACTION');
  const afterNext = next(review);
  assert.equal(afterNext.session.questionIndex, 1);
  const second = choose(afterNext, correct(afterNext));
  const finalReview = { ...afterNext, session: second.session, attempts: [...afterNext.attempts, second.attempt], mistakes: second.mistakes };
  const finished = apply(finalReview, 'finish');
  assert.equal(finished.ok, true);
  assert.equal(finished.value.session.phase, 'finished');
  assert.equal(finished.value.session.endedAt, 2000 + finalReview.session.writeVersion);
  const earlyBase = progressFor('low', twoWords, rules.reviewed.filter(item => ['lamb', 'knee'].includes(item.word) && item.level === 'low'));
  const partial = apply(earlyBase, 'endEarly');
  assert.equal(partial.ok, true);
  assert.equal(partial.value.session.phase, 'endedEarly');
  assert.equal(partial.value.session.completedWords.length, 0);
  assert.equal(partial.value.session.questions.length, 2);
});

test('effective timer counts visible answer time, pauses for reveal and review, and excludes recovery downtime', () => {
  let monotonic = 100;
  const timer = new PracticeTimer({ nowMs: () => 500, monotonicMs: () => monotonic }, 1200);
  timer.setConditions({ phase: 'answer', visible: true, canWrite: true });
  monotonic += 5000;
  assert.equal(timer.currentElapsedMs(), 6200);
  const paused = timer.setConditions({ phase: 'awaitReveal', visible: true, canWrite: true });
  assert.equal(paused.elapsedDeltaMs, 5000);
  monotonic += 30000;
  assert.equal(timer.currentElapsedMs(), 6200);
  timer.setConditions({ phase: 'answer', visible: true, canWrite: true });
  monotonic += 5000;
  assert.equal(timer.checkpoint().elapsedDeltaMs, 5000);
  const resumed = new PracticeTimer({ nowMs: () => 0, monotonicMs: () => monotonic }, timer.currentElapsedMs());
  monotonic += 30000;
  resumed.setConditions({ phase: 'answer', visible: true, canWrite: true });
  monotonic += 5000;
  assert.equal(resumed.currentElapsedMs(), 16200);
});
