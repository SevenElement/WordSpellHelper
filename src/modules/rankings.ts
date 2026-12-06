import type { Level, Ranking, Session } from '../../docs/superpowers/specs/spelling-v1';

function score(session: Session): number {
  return session.completedWords.reduce((total, result) => total + result.points, 0);
}

function seconds(session: Session): number {
  return Math.floor(session.elapsedMs / 1000);
}

function sameStanding(left: Ranking, right: Ranking): boolean {
  return left.score === right.score && left.seconds === right.seconds;
}

export function rankSessions(
  profileId: string, sessions: readonly Session[], level: Level, questionCount: number,
): Ranking[] {
  const candidates = sessions.filter(session => session.profileId === profileId && session.level === level
    && session.questions.length === questionCount && session.phase === 'finished' && session.endedAt !== null)
    .map(session => ({
      rank: 0, sessionId: session.id, score: score(session), seconds: seconds(session), endedAt: session.endedAt!,
    }))
    .sort((left, right) => right.score - left.score || left.seconds - right.seconds
      || left.endedAt - right.endedAt || left.sessionId.localeCompare(right.sessionId));

  let rank = 0;
  for (let index = 0; index < candidates.length; index++) {
    if (index === 0 || !sameStanding(candidates[index - 1], candidates[index])) rank = index + 1;
    candidates[index].rank = rank;
  }
  return candidates.filter(row => row.rank <= 10);
}

export function historyForProfile(sessions: readonly Session[], profileId: string): Session[] {
  return sessions.filter(session => session.profileId === profileId)
    .sort((left, right) => right.startedAt - left.startedAt || left.id.localeCompare(right.id));
}
