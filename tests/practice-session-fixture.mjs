import { readFile } from 'node:fs/promises';
import { loadTypeScript } from './load-ts.mjs';

const rules = JSON.parse(await readFile('content/reviewed-rules.json', 'utf8'));
const [{ applyPracticeAction }, { draw }] = await Promise.all([
  loadTypeScript('src/modules/practice-engine.ts'),
  loadTypeScript('src/modules/generator.ts'),
]);
let nextId = 0;
const id = () => `fixture-${++nextId}`;
const word = (wordText, meaning = '') => ({ word: wordText, meaning, enabled: true, source: 'school' });

export function createProgress({
  sessionId = id(), profileId = 'profile-1', level = 'low', words = ['lamb'], startedAt = 1000,
} = {}) {
  const pool = rules.reviewed.filter(variant => variant.level === level && words.includes(variant.word));
  const result = draw(words.map(name => word(name)), pool, [], new Set(), level, () => 0.37, id);
  if (!result.ok) throw new Error(result.message);
  const session = {
    id: sessionId, profileId, level, questions: result.value, questionIndex: 0, blankIndex: 0,
    phase: 'answer', currentBlanks: [], completedWords: [], elapsedMs: 0,
    writeVersion: 1, feedRevision: 1, startedAt, endedAt: null,
  };
  return { session, attempts: [], mistakes: [] };
}

export function commit(progress, kind, { choice, elapsedDeltaMs = 0, nowMs } = {}) {
  const session = progress.session;
  const question = session.questions[session.questionIndex];
  const blankIndex = ['choose', 'reveal'].includes(kind) ? session.blankIndex : null;
  const action = choice === undefined ? { kind } : { kind, choice };
  const result = applyPracticeAction(progress, {
    profileId: session.profileId, generation: 'generation-1', writerId: 'writer-1',
    sessionId: session.id, expectedVersion: session.writeVersion,
    opId: id(), questionId: question.questionId, blankIndex, action, elapsedDeltaMs,
  }, nowMs ?? 20000 + session.writeVersion);
  if (!result.ok) return { result, progress };
  const change = result.value;
  return {
    result,
    progress: {
      ...progress, session: change.session,
      attempts: change.attempt ? [...progress.attempts, change.attempt] : progress.attempts,
      mistakes: change.mistakes,
    },
  };
}

export function solveCurrent(progress, { retry = false, elapsedMs = 0 } = {}) {
  let current = progress;
  const question = current.session.questions[current.session.questionIndex];
  const blank = question.blanks[current.session.blankIndex];
  if (retry) {
    const wrong = blank.options.find(option => option !== blank.answer);
    const first = commit(current, 'choose', { choice: wrong, elapsedDeltaMs: elapsedMs / 2 });
    if (!first.result.ok) throw new Error(first.result.message);
    current = first.progress;
  }
  const answer = current.session.questions[current.session.questionIndex].blanks[current.session.blankIndex].answer;
  const solved = commit(current, 'choose', { choice: answer, elapsedDeltaMs: elapsedMs / (retry ? 2 : 1) });
  if (!solved.result.ok) throw new Error(solved.result.message);
  return solved.progress;
}

export function finishCurrent(progress) {
  const result = commit(progress, 'finish');
  if (!result.result.ok) throw new Error(result.result.message);
  return result.progress;
}

export function earlyEnd(progress) {
  const result = commit(progress, 'endEarly');
  if (!result.result.ok) throw new Error(result.result.message);
  return result.progress;
}
