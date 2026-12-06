import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypeScript } from './load-ts.mjs';
import { commit, createProgress, finishCurrent } from './practice-session-fixture.mjs';

const { createPracticeFeed } = await loadTypeScript('src/modules/practice-feed.ts');

function choice(progress, kind = 'wrong') {
  const question = progress.session.questions[progress.session.questionIndex];
  const blank = question.blanks[progress.session.blankIndex];
  const answer = kind === 'correct' ? blank.answer : blank.options.find(option => option !== blank.answer);
  return commit(progress, 'choose', { choice: answer });
}

function otherWrong(progress, excluded) {
  const question = progress.session.questions[progress.session.questionIndex];
  const blank = question.blanks[progress.session.blankIndex];
  const answer = blank.options.find(option => option !== blank.answer && option !== excluded);
  return commit(progress, 'choose', { choice: answer });
}

test('feed publishes only D committed word results and keeps answers out of snapshots', () => {
  let progress = createProgress({ sessionId: 'real-d-session', level: 'high', words: ['necessary'] });
  const handle = createPracticeFeed(progress.session);
  const feed = handle.feed;
  const snapshots = [];
  feed.subscribe(snapshot => snapshots.push(snapshot));
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].phase, 'answer');
  assert.equal(snapshots[0].questionNumber, 1);

  let change = choice(progress);
  progress = change.progress;
  handle.publishCommitted(progress.session);
  change = otherWrong(progress, progress.attempts[0].choice);
  progress = change.progress;
  handle.publishCommitted(progress.session);
  assert.equal(progress.session.phase, 'awaitReveal');
  assert.equal(snapshots.length, 1, 'first and second wrong answers are internal');

  change = commit(progress, 'reveal');
  progress = change.progress;
  handle.publishCommitted(progress.session);
  assert.equal(progress.session.phase, 'answer');
  assert.equal(snapshots.length, 1, 'resolving the first blank is not a complete word');
  change = choice(progress, 'correct');
  progress = change.progress;
  handle.publishCommitted(progress.session);
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[1].phase, 'review');
  assert.deepEqual(snapshots[1].completedWords[0].blanks, ['revealed', 'firstTry']);
  assert.equal(snapshots[1].completedWords[0].points, 5);
  assert.deepEqual(Object.keys(snapshots[1]).sort(), ['completedWords', 'difficulty', 'phase', 'questionCount', 'questionNumber', 'revision', 'sessionId', 'version'].sort());
  assert.ok(!JSON.stringify(snapshots[1]).includes('necessary'));
  const finished = finishCurrent(progress);
  handle.publishCommitted(finished.session);
  assert.equal(snapshots.at(-1).phase, 'finished');
  assert.equal(snapshots.at(-1).questionNumber, null);
});

test('each subscriber receives an isolated copy; a throwing observer is removed without stopping others', () => {
  let progress = createProgress({ sessionId: 'feed-isolation', level: 'low', words: ['lamb'] });
  const handle = createPracticeFeed(progress.session);
  const feed = handle.feed;
  const received = [];
  feed.subscribe(snapshot => { snapshot.completedWords.push({ questionId: 'tamper', blanks: [], points: 999 }); });
  let threw = 0;
  const releaseThrower = feed.subscribe(() => { threw++; throw new Error('observer crashed'); });
  const release = feed.subscribe(snapshot => received.push(snapshot));
  assert.equal(threw, 1);
  assert.equal(received.length, 1);
  let change = choice(progress, 'correct');
  progress = change.progress;
  handle.publishCommitted(progress.session);
  change = commit(progress, 'finish');
  progress = change.progress;
  handle.publishCommitted(progress.session);
  assert.equal(threw, 1);
  assert.equal(received.at(-1).completedWords.length, 1);
  assert.equal(received.at(-1).completedWords[0].questionId, progress.session.completedWords[0].questionId);
  releaseThrower();
  release();
  release();
  const count = received.length;
  handle.publishCommitted(progress.session);
  assert.equal(received.length, count);
});

test('old feed ignores another session and endedEarly preserves a null question number', () => {
  const progress = createProgress({ sessionId: 'old-feed', level: 'low', words: ['lamb'] });
  const handle = createPracticeFeed(progress.session);
  const feed = handle.feed;
  const states = [];
  feed.subscribe(state => states.push(state));
  const early = commit(progress, 'endEarly').progress;
  handle.publishCommitted(early.session);
  assert.equal(states.at(-1).phase, 'endedEarly');
  assert.equal(states.at(-1).questionNumber, null);
  assert.equal(handle.publishCommitted({ ...early.session, id: 'different-session', feedRevision: 99 }), false);
  assert.equal(states.length, 2);
});

test('public game feed exposes only subscribe, and unsubscribing B during A notification skips B', () => {
  const progress = createProgress({ sessionId: 'cancel-during-notify', level: 'low', words: ['lamb'] });
  const handle = createPracticeFeed(progress.session);
  const feed = handle.feed;
  assert.deepEqual(Object.keys(feed), ['subscribe']);
  const calls = [];
  let releaseB = () => {};
  feed.subscribe(() => { calls.push('A'); releaseB(); });
  releaseB = feed.subscribe(() => calls.push('B'));
  calls.length = 0;
  const solved = commit(progress, 'choose', {
    choice: progress.session.questions[0].blanks[0].answer,
  }).progress;
  handle.publishCommitted(solved.session);
  assert.deepEqual(calls, ['A']);
});

test('mount wrapper isolates missing and throwing extensions and clears only their listeners', async () => {
  const { mountGameExtension } = await loadTypeScript('src/modules/practice-feed.ts');
  const progress = createProgress({ sessionId: 'mount-wrapper', level: 'low', words: ['lamb'] });
  const handle = createPracticeFeed(progress.session);
  const makeHost = () => ({ cleared: 0, replaceChildren() { this.cleared++; } });
  const hostWithoutExtension = makeHost();
  const noExtensionRelease = mountGameExtension(hostWithoutExtension, handle.feed);
  assert.equal(hostWithoutExtension.cleared, 1);
  noExtensionRelease();

  let otherCalls = 0;
  handle.feed.subscribe(() => { otherCalls++; });
  const throwingMountHost = makeHost();
  const disposeMountError = mountGameExtension(throwingMountHost, handle.feed, (host, feed) => {
    assert.deepEqual(Object.keys(feed), ['subscribe']);
    feed.subscribe(() => {});
    host.children = ['game'];
    throw new Error('mount failed');
  });
  assert.equal(throwingMountHost.cleared, 1);
  disposeMountError();

  const callbackHost = makeHost();
  const disposeCallbackError = mountGameExtension(callbackHost, handle.feed, (_host, feed) => {
    feed.subscribe(() => { throw new Error('render failed'); });
    return () => {};
  });
  assert.equal(callbackHost.cleared, 1, 'an initial callback error unloads the extension');
  disposeCallbackError();

  const releaseHost = makeHost();
  let released = 0;
  const disposeReleaseError = mountGameExtension(releaseHost, handle.feed, (_host, feed) => {
    feed.subscribe(() => {});
    return () => { released++; throw new Error('release failed'); };
  });
  disposeReleaseError();
  disposeReleaseError();
  assert.equal(released, 1);
  assert.equal(releaseHost.cleared, 1);

  const solved = commit(progress, 'choose', { choice: progress.session.questions[0].blanks[0].answer }).progress;
  handle.publishCommitted(solved.session);
  assert.equal(otherCalls, 2, 'unrelated subscribers still receive committed updates');
});

test('released extensions cannot subscribe during disposal or after disposal', async () => {
  const { mountGameExtension } = await loadTypeScript('src/modules/practice-feed.ts');
  const progress = createProgress({ sessionId: 'released-feed', level: 'low', words: ['lamb'] });
  const handle = createPracticeFeed(progress.session);
  const host = { replaceChildren() {} };
  let isolatedFeed;
  let called = 0;
  const release = mountGameExtension(host, handle.feed, (_host, feed) => {
    isolatedFeed = feed;
    return () => { isolatedFeed.subscribe(() => { called++; }); };
  });
  release();
  isolatedFeed.subscribe(() => { called++; });
  const solved = commit(progress, 'choose', { choice: progress.session.questions[0].blanks[0].answer }).progress;
  handle.publishCommitted(solved.session);
  assert.equal(called, 0);
});

test('a subscription released during its synchronous first notification is immediately detached', async () => {
  const { mountGameExtension } = await loadTypeScript('src/modules/practice-feed.ts');
  const progress = createProgress({ sessionId: 'sync-unsubscribe', level: 'low', words: ['lamb'] });
  const handle = createPracticeFeed(progress.session);
  const host = { replaceChildren() {} };
  let isolatedFeed;
  let releaseExtension;
  let calls = 0;
  releaseExtension = mountGameExtension(host, handle.feed, (_host, feed) => {
    isolatedFeed = feed;
    return () => {};
  });
  isolatedFeed.subscribe(() => { calls++; releaseExtension(); });
  const solved = commit(progress, 'choose', { choice: progress.session.questions[0].blanks[0].answer }).progress;
  handle.publishCommitted(solved.session);
  assert.equal(calls, 1);
});
