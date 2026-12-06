import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypeScript } from './load-ts.mjs';
import { createProgress, earlyEnd, finishCurrent, solveCurrent, commit } from './practice-session-fixture.mjs';

const { rankSessions, historyForProfile } = await loadTypeScript('src/modules/rankings.ts');

function finished({ sessionId, profileId = 'profile-1', elapsedMs = 1200, retry = false, startedAt = 1000 } = {}) {
  let progress = createProgress({ sessionId, profileId, level: 'low', words: ['lamb'], startedAt });
  progress = solveCurrent(progress, { retry, elapsedMs });
  return finishCurrent(progress).session;
}

test('rankSessions groups by profile, difficulty, actual question count, and finished status', () => {
  const result = finished({ sessionId: 'finished-target' });
  const otherProfile = finished({ sessionId: 'other-profile', profileId: 'profile-2' });
  const otherDifficulty = (() => {
    let p = createProgress({ sessionId: 'high-level', level: 'high', words: ['necessary'] });
    const q = p.session.questions[0];
    for (const blank of q.blanks) {
      const action = commit(p, 'choose', { choice: q.blanks[p.session.blankIndex].answer });
      p = action.progress;
    }
    p = finishCurrent(p);
    return p.session;
  })();
  const active = createProgress({ sessionId: 'active' }).session;
  const early = earlyEnd(createProgress({ sessionId: 'early' })).session;
  const twoQuestion = (() => {
    let p = createProgress({ sessionId: 'two-q', words: ['lamb', 'knee'] });
    p = solveCurrent(p);
    p = commit(p, 'next').progress;
    p = solveCurrent(p);
    return finishCurrent(p).session;
  })();
  const rows = rankSessions('profile-1', [result, otherProfile, otherDifficulty, active, early, twoQuestion], 'low', 1);
  assert.deepEqual(rows.map(item => item.sessionId), ['finished-target']);
  assert.equal(rows[0].score, 10);
  assert.equal(rows[0].seconds, 1);
});

test('ties share competition ranks and use end time then session id for display order', () => {
  const a = finished({ sessionId: 'session-b', elapsedMs: 1400, startedAt: 1 });
  const b = finished({ sessionId: 'session-a', elapsedMs: 1200, startedAt: 2 });
  const c = finished({ sessionId: 'session-c', elapsedMs: 1600, startedAt: 3 });
  const d = finished({ sessionId: 'session-d', elapsedMs: 1000, retry: true, startedAt: 4 });
  const rows = rankSessions('profile-1', [a, b, c, d], 'low', 1);
  assert.deepEqual(rows.map(row => [row.sessionId, row.rank]), [
    ['session-a', 1], ['session-b', 1], ['session-c', 1], ['session-d', 4],
  ]);
});

test('top ten includes every tie at rank ten', () => {
  const durations = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 10000];
  const sessions = durations.map((elapsedMs, index) => finished({ sessionId: `top-${index}`, elapsedMs }));
  const rows = rankSessions('profile-1', sessions, 'low', 1);
  assert.equal(rows.length, 11);
  assert.equal(rows.at(-1).rank, 10);
  assert.equal(rows.at(-2).rank, 10);
});

test('history contains active, early-ended, and finished sessions for one profile in newest-first order', () => {
  const recentFinished = finished({ sessionId: 'recent', startedAt: 300 });
  const early = earlyEnd(createProgress({ sessionId: 'early-history', startedAt: 200 })).session;
  const active = createProgress({ sessionId: 'active-history', startedAt: 400 }).session;
  const foreign = finished({ sessionId: 'foreign', profileId: 'someone-else', startedAt: 500 });
  const history = historyForProfile([recentFinished, early, active, foreign], 'profile-1');
  assert.deepEqual(history.map(session => [session.id, session.phase]), [
    ['active-history', 'answer'], ['recent', 'finished'], ['early-history', 'endedEarly'],
  ]);
});
