import type { MountGame, PracticeFeed, PracticeSnapshot, Session, WordResult } from '../../docs/superpowers/specs/spelling-v1';

type Listener = (snapshot: PracticeSnapshot) => void;
type Release = () => void;

function copyResult(result: WordResult): WordResult {
  return { questionId: result.questionId, blanks: [...result.blanks], points: result.points };
}

function snapshotFrom(session: Session): PracticeSnapshot {
  const ended = session.phase === 'finished' || session.phase === 'endedEarly';
  return {
    version: 1,
    sessionId: session.id,
    revision: session.feedRevision,
    difficulty: session.level,
    questionCount: session.questions.length,
    phase: session.phase === 'awaitReveal' ? 'answer' : session.phase,
    questionNumber: ended ? null : session.questionIndex + 1,
    completedWords: session.completedWords.map(copyResult),
  };
}

function copySnapshot(snapshot: PracticeSnapshot): PracticeSnapshot {
  return {
    version: snapshot.version,
    sessionId: snapshot.sessionId,
    revision: snapshot.revision,
    difficulty: snapshot.difficulty,
    questionCount: snapshot.questionCount,
    phase: snapshot.phase,
    questionNumber: snapshot.questionNumber,
    completedWords: snapshot.completedWords.map(copyResult),
  };
}

export interface PracticeFeedController {
  feed: PracticeFeed;
  publishCommitted(session: Session): boolean;
}

export function createPracticeFeed(initial: Session): PracticeFeedController {
  let current = snapshotFrom(initial);
  const listeners = new Set<Listener>();
  const send = (listener: Listener): void => {
    if (!listeners.has(listener)) return;
    try {
      listener(copySnapshot(current));
    } catch {
      listeners.delete(listener);
    }
  };
  const feed: PracticeFeed = {
    subscribe(listener) {
      listeners.add(listener);
      send(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
      };
    },
  };
  return {
    feed,
    publishCommitted(session) {
      if (session.id !== current.sessionId) return false;
      if (session.feedRevision <= current.revision) return true;
      current = snapshotFrom(session);
      for (const listener of [...listeners]) send(listener);
      return true;
    },
  };
}

function clearHost(host: HTMLElement): void {
  try { host.replaceChildren(); } catch { /* Extension cleanup must not affect practice. */ }
}

export function mountGameExtension(host: HTMLElement, feed: PracticeFeed, mount?: MountGame): Release {
  const ownedReleases = new Set<Release>();
  let extensionRelease: Release | undefined;
  let disposed = false;
  let mountReturned = false;
  let callbackFailed = false;
  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    for (const release of [...ownedReleases]) {
      try { release(); } catch { /* One listener cannot prevent cleanup of the rest. */ }
      ownedReleases.delete(release);
    }
    try { extensionRelease?.(); } catch { /* A broken extension cannot interrupt practice. */ }
    clearHost(host);
  };

  if (!mount) {
    clearHost(host);
    return cleanup;
  }

  const isolatedFeed: PracticeFeed = {
    subscribe(listener) {
      if (disposed) return () => {};
      const guarded: Listener = snapshot => {
        if (disposed) return;
        try {
          listener(snapshot);
        } catch (error) {
          callbackFailed = true;
          if (mountReturned) cleanup();
          throw error;
        }
      };
      const underlying = feed.subscribe(guarded);
      if (disposed) {
        try { underlying(); } catch { /* Already released during the synchronous first callback. */ }
        return () => {};
      }
      let active = true;
      const release = (): void => {
        if (!active) return;
        active = false;
        ownedReleases.delete(release);
        underlying();
      };
      ownedReleases.add(release);
      if (callbackFailed && mountReturned) cleanup();
      return release;
    },
  };

  try {
    extensionRelease = mount(host, isolatedFeed);
    if (typeof extensionRelease !== 'function') throw new Error('扩展必须返回清理函数');
  } catch {
    extensionRelease = undefined;
    mountReturned = true;
    cleanup();
    return cleanup;
  }
  mountReturned = true;
  if (callbackFailed) cleanup();
  return cleanup;
}
