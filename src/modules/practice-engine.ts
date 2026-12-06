import type {
  Action, Blank, BlankResult, Change, Command, FailCode, Mistake, Progress, Result, Session, WordResult,
} from '../../docs/superpowers/specs/spelling-v1';

function failure(code: FailCode, message: string): Result<never> {
  return { ok: false, code, message };
}

function activeQuestion(session: Session) {
  return session.questions[session.questionIndex];
}

function invalidAction(): Result<never> {
  return failure('INVALID_ACTION', '这一步已经过期，请按当前题目继续。');
}

function withAttempt(attempts: readonly Progress['attempts'][number][], sessionId: string, questionId: string, blankIndex: number) {
  return attempts.filter(item => item.sessionId === sessionId && item.questionId === questionId && item.blankIndex === blankIndex);
}

function recordMistake(mistakes: readonly Mistake[], word: string, blank: Blank, variantId: string, nowMs: number): Mistake[] {
  const next = mistakes.map(item => ({ ...item }));
  const found = next.findIndex(item => item.word === word && item.start === blank.start && item.length === blank.length);
  const update: Mistake = { word, start: blank.start, length: blank.length, variantId, lastPracticedAt: nowMs, pending: true };
  if (found < 0) next.push(update);
  else next[found] = update;
  return next;
}

function clearCoveredMistakes(mistakes: readonly Mistake[], word: string, blank: Blank, variantId: string, nowMs: number): Mistake[] {
  return mistakes.map(item => item.word === word && blank.start <= item.start
    && blank.start + blank.length >= item.start + item.length
    ? { ...item, variantId, lastPracticedAt: nowMs, pending: false }
    : { ...item });
}

function scoreFor(level: Session['level'], results: readonly BlankResult[]): number {
  if (level === 'high') return results.reduce((score, result) => score + (result === 'firstTry' ? 5 : result === 'afterRetry' ? 3 : 0), 0);
  const result = results[0];
  return result === 'firstTry' ? 10 : result === 'afterRetry' ? 6 : 0;
}

function incrementSession(session: Session, changes: Partial<Session>, outwardChange: boolean): Session {
  return {
    ...session,
    ...changes,
    writeVersion: session.writeVersion + 1,
    feedRevision: session.feedRevision + (outwardChange ? 1 : 0),
  };
}

function finishWord(session: Session, blanks: BlankResult[], mistakes: Mistake[]): Change {
  const question = activeQuestion(session);
  const result: WordResult = {
    questionId: question.questionId,
    blanks: [...blanks],
    points: scoreFor(session.level, blanks),
  };
  const nextSession = incrementSession(session, {
    phase: 'review', currentBlanks: blanks, completedWords: [...session.completedWords, result],
  }, true);
  return { session: nextSession, mistakes: [...mistakes], notifyGame: true };
}

function completeBlank(session: Session, result: BlankResult, mistakes: Mistake[]): Change {
  const question = activeQuestion(session);
  const blanks = [...session.currentBlanks, result];
  if (blanks.length === question.blanks.length) return finishWord(session, blanks, mistakes);
  return {
    session: incrementSession(session, { blankIndex: session.blankIndex + 1, currentBlanks: blanks, phase: 'answer' }, false),
    mistakes: [...mistakes],
    notifyGame: false,
  };
}

function validateBase(progress: Readonly<Progress>, command: Command): Result<never> | undefined {
  const session = progress.session;
  if (command.sessionId !== session.id || command.profileId !== session.profileId) {
    return failure('NOT_FOUND', '找不到这道练习。');
  }
  if (command.expectedVersion !== session.writeVersion) {
    return failure('STALE_WRITE', '练习进度已经更新，请重新读取后再操作。');
  }
  if (!Number.isFinite(command.elapsedDeltaMs) || command.elapsedDeltaMs < 0) {
    return failure('INVALID_INPUT', '计时数据不正确。');
  }
  if (!Number.isInteger(session.questionIndex) || session.questionIndex < 0 || session.questionIndex >= session.questions.length) {
    return failure('INVALID_ACTION', '当前题目编号不正确。');
  }
  if (!command.opId || !command.writerId || !command.generation) {
    return failure('INVALID_INPUT', '操作编号或档案信息不完整。');
  }
  return undefined;
}

function validateQuestion(progress: Readonly<Progress>, command: Command): Result<never> | undefined {
  const session = progress.session;
  const question = activeQuestion(session);
  if (!question || command.questionId !== question.questionId) return invalidAction();
  const action = command.action.kind;
  if (action === 'choose' || action === 'reveal') {
    if (command.blankIndex !== session.blankIndex || !Number.isInteger(command.blankIndex)) return invalidAction();
    if (session.blankIndex < 0 || session.blankIndex >= question.blanks.length) return invalidAction();
  } else if (command.blankIndex !== null) return invalidAction();
  if (session.phase !== 'answer' && command.elapsedDeltaMs > 0) return invalidAction();
  return undefined;
}

function resultForAction(session: Session, progress: Readonly<Progress>, command: Command, nowMs: number): Result<Change> {
  const question = activeQuestion(session);
  const action: Action = command.action;
  const withElapsed = session.phase === 'answer' && command.elapsedDeltaMs > 0
    ? session.elapsedMs + command.elapsedDeltaMs
    : session.elapsedMs;
  switch (action.kind) {
    case 'checkpoint': {
      if (session.phase !== 'answer') return invalidAction();
      return { ok: true, value: { session: incrementSession(session, { elapsedMs: withElapsed }, false), mistakes: [...progress.mistakes], notifyGame: false } };
    }
    case 'choose': {
      if (session.phase !== 'answer' || typeof action.choice !== 'string') return invalidAction();
      const blank = question.blanks[session.blankIndex];
      if (!blank.options.includes(action.choice)) return invalidAction();
      const previous = withAttempt(progress.attempts, session.id, question.questionId, session.blankIndex);
      if (previous.length >= 2 || previous.some(item => item.correct || item.choice === action.choice)) return invalidAction();
      const ordinal = (previous.length + 1) as 1 | 2;
      const correct = action.choice === blank.answer;
      const attempt = {
        sessionId: session.id, opId: command.opId, questionId: question.questionId,
        blankIndex: session.blankIndex, ordinal, choice: action.choice, correct,
      };
      let mistakes = [...progress.mistakes];
      if (!correct) mistakes = recordMistake(mistakes, question.word, blank, question.id, nowMs);
      const changed = { ...session, elapsedMs: withElapsed };
      if (correct && ordinal === 1) mistakes = clearCoveredMistakes(mistakes, question.word, blank, question.id, nowMs);
      let outcome: Change;
      if (correct) outcome = completeBlank(changed, ordinal === 1 ? 'firstTry' : 'afterRetry', mistakes);
      else if (ordinal === 2) outcome = {
        session: incrementSession(changed, { phase: 'awaitReveal' }, false), mistakes, notifyGame: false,
      };
      else outcome = { session: incrementSession(changed, {}, false), mistakes, notifyGame: false };
      return { ok: true, value: { ...outcome, attempt } };
    }
    case 'reveal': {
      if (session.phase !== 'awaitReveal') return invalidAction();
      const blank = question.blanks[session.blankIndex];
      const previous = withAttempt(progress.attempts, session.id, question.questionId, session.blankIndex);
      if (previous.length !== 2 || previous.some(item => item.correct)) return invalidAction();
      const outcome = completeBlank(session, 'revealed', [...progress.mistakes]);
      return { ok: true, value: outcome };
    }
    case 'next': {
      if (session.phase !== 'review' || session.questionIndex >= session.questions.length - 1) return invalidAction();
      const nextSession = incrementSession(session, {
        questionIndex: session.questionIndex + 1, blankIndex: 0, phase: 'answer', currentBlanks: [],
      }, true);
      return { ok: true, value: { session: nextSession, mistakes: [...progress.mistakes], notifyGame: true } };
    }
    case 'finish': {
      if (session.phase !== 'review' || session.questionIndex !== session.questions.length - 1) return invalidAction();
      return { ok: true, value: { session: incrementSession(session, { phase: 'finished', endedAt: nowMs }, true), mistakes: [...progress.mistakes], notifyGame: true } };
    }
    case 'endEarly': {
      if (session.phase === 'finished' || session.phase === 'endedEarly') return invalidAction();
      if (session.phase === 'review' && session.questionIndex === session.questions.length - 1) {
        return { ok: true, value: { session: incrementSession(session, { phase: 'finished', endedAt: nowMs }, true), mistakes: [...progress.mistakes], notifyGame: true } };
      }
      return { ok: true, value: { session: incrementSession({ ...session, elapsedMs: withElapsed }, { phase: 'endedEarly', endedAt: nowMs }, true), mistakes: [...progress.mistakes], notifyGame: true } };
    }
    default:
      return invalidAction();
  }
}

export function applyPracticeAction(progress: Readonly<Progress>, command: Command, nowMs: number): Result<Change> {
  const baseError = validateBase(progress, command);
  if (baseError) return baseError;
  const questionError = validateQuestion(progress, command);
  if (questionError) return questionError;
  if (!Number.isFinite(nowMs)) return failure('INVALID_INPUT', '操作时间不正确。');
  return resultForAction(progress.session, progress, command, nowMs);
}
