import type { Question } from '../../docs/superpowers/specs/spelling-v1';
import { deployBossReinforcement, getBossBattleSnapshot } from './practice-game';
import { announceQuestion, cancelWordSpeech, speakEnglishWord } from './speech-voice';

interface ChallengeItem { questionIndex: number; blankIndex: number }
interface ChallengeState {
  sessionId: string;
  items: ChallengeItem[];
  queue: number[];
  current: number;
  turn: number;
  wrong: string[];
  remainingMs: number;
  revealed: boolean;
  revealRemainingMs: number;
}

let savedChallenge: ChallengeState | undefined;
const QUESTION_TIME_MS = 20_000;

function shuffle(length: number): number[] {
  const result = Array.from({ length }, (_, index) => index);
  for (let index = result.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function createChallenge(sessionId: string, questions: readonly Question[]): ChallengeState {
  const items = questions.flatMap((question, questionIndex) => question.blanks.map((_, blankIndex) => ({ questionIndex, blankIndex })));
  return { sessionId, items, queue: shuffle(items.length), current: 0, turn: 0, wrong: [], remainingMs: QUESTION_TIME_MS, revealed: false, revealRemainingMs: 0 };
}

function currentItem(state: ChallengeState): ChallengeItem {
  return state.items[state.queue[state.current]];
}

function advance(state: ChallengeState): void {
  state.turn++;
  state.current++;
  if (state.current >= state.queue.length) {
    const previous = state.queue.at(-1);
    state.queue = shuffle(state.items.length);
    if (state.queue.length > 1 && state.queue[0] === previous) [state.queue[0], state.queue[1]] = [state.queue[1], state.queue[0]];
    state.current = 0;
  }
  state.wrong = [];
  state.remainingMs = QUESTION_TIME_MS;
  state.revealed = false;
  state.revealRemainingMs = 0;
}

export function mountBossChallenge(host: HTMLElement, sessionId: string, questions: readonly Question[]): () => void {
  let state = savedChallenge;
  if (!state || state.sessionId !== sessionId || state.items.length === 0) {
    state = createChallenge(sessionId, questions);
    savedChallenge = state;
  }

  const panel = document.createElement('section'); panel.className = 'boss-challenge';
  panel.setAttribute('aria-label', 'Boss 答题增援');
  const clock = document.createElement('span'); clock.className = 'boss-challenge-clock';
  const bar = document.createElement('i'); const meter = document.createElement('span'); meter.append(bar);
  clock.append(meter);
  const seconds = document.createElement('b'); clock.prepend(seconds);
  const meaningCard = document.createElement('section'); meaningCard.className = 'meaning-card';
  meaningCard.setAttribute('aria-label', '中文提示');
  const meaning = document.createElement('p'); meaning.className = 'meaning-card-text';
  const meaningContent = document.createElement('div'); meaningContent.className = 'meaning-card-content';
  const speech = document.createElement('button'); speech.type = 'button'; speech.className = 'secondary-button speech-button'; speech.textContent = '🔊 听发音';
  speech.addEventListener('click', () => {
    const voice = speakEnglishWord(questions[currentItem(state!).questionIndex].word);
    if (voice) speech.title = `当前音色：${voice.name}（${voice.lang}）`;
  });
  meaningContent.append(meaning, speech, clock); meaningCard.append(meaningContent);
  const word = document.createElement('div'); word.className = 'word-display boss-question-word';
  const choices = document.createElement('div'); choices.className = 'choices';
  const status = document.createElement('p'); status.className = 'question-feedback'; status.setAttribute('aria-live', 'polite');
  panel.append(meaningCard, word, status, choices); host.replaceChildren(panel);
  let renderedWinner: ReturnType<typeof getBossBattleSnapshot>['winner'] = null;
  let disposed = false;

  function announceCurrentQuestion(): void {
    const turn = state!.turn;
    const question = questions[currentItem(state!).questionIndex];
    announceQuestion(`boss:${sessionId}:${turn}`, question.word, () => {
      const game = getBossBattleSnapshot();
      return !disposed && host.isConnected && state!.turn === turn && !state!.revealed
        && document.visibilityState === 'visible' && game.sessionId === sessionId
        && game.ready && !game.paused && !game.winner;
    });
  }

  function drawWord(question: Question, blankIndex: number): void {
    const blank = question.blanks[blankIndex];
    const display = Array.from(question.word);
    word.replaceChildren();
    for (let index = 0; index < display.length;) {
      if (index !== blank.start) { word.append(document.createTextNode(display[index])); index++; continue; }
      const answer = state!.revealed ? blank.answer : state!.wrong.at(-1) ?? '_'.repeat(blank.length);
      const slot = document.createElement('span');
      slot.className = `blank-slot${state!.revealed ? ' correct' : state!.wrong.length ? ' wrong' : ''}`;
      slot.textContent = answer;
      word.append(slot);
      index += blank.length;
    }
    word.classList.toggle('wrong-flash', state!.wrong.length > 0 && !state!.revealed);
  }

  function renderQuestion(): void {
    const game = getBossBattleSnapshot();
    if (game.winner) {
      if (renderedWinner === game.winner) return;
      renderedWinner = game.winner;
      cancelWordSpeech();
      meaningCard.hidden = true; word.hidden = true; word.replaceChildren(); choices.replaceChildren();
      seconds.textContent = '结束'; bar.style.width = '0%';
      status.textContent = game.winner === 'blue' ? 'Boss 被击败了！答题小队获胜。' : '蓝队基地失守，本局结束。';
      queueMicrotask(() => { if (!disposed) host.dispatchEvent(new CustomEvent('wordspell:bosscomplete', { bubbles: true, detail: { sessionId } })); });
      return;
    }
    renderedWinner = null;
    if (!game.ready) {
      meaningCard.hidden = true; word.hidden = true; word.replaceChildren(); choices.replaceChildren();
      seconds.textContent = '准备'; bar.style.width = '100%'; status.textContent = 'Boss 出现后，答对单词就能派出增援。';
      return;
    }
    const item = currentItem(state!);
    const question = questions[item.questionIndex];
    const blank = question.blanks[item.blankIndex];
    meaning.textContent = question.meaning ?? '';
    meaningCard.hidden = false;
    word.hidden = false;
    drawWord(question, item.blankIndex);
    choices.replaceChildren();
    blank.options.forEach(option => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'choice'; button.dataset.choice = option;
      button.disabled = state!.wrong.includes(option) || state!.revealed || game.paused;
      button.textContent = option;
      button.addEventListener('click', () => {
        if (getBossBattleSnapshot().winner || getBossBattleSnapshot().paused || state!.revealed) return;
        cancelWordSpeech();
        if (option === blank.answer) {
          const sent = state!.remainingMs > 0 && deployBossReinforcement();
          status.textContent = sent ? '' : state!.remainingMs > 0 ? '战场已暂停。' : '答对了，但出兵时间已过。';
          advance(state!); renderQuestion();
          return;
        }
        state!.wrong.push(option);
        if (state!.wrong.length >= 2) {
          state!.revealed = true;
          state!.revealRemainingMs = 1100;
          status.textContent = '正确组合已显示在单词里，马上继续。';
          drawWord(question, item.blankIndex);
          choices.querySelectorAll('button').forEach(button => { (button as HTMLButtonElement).disabled = true; });
        } else {
          status.textContent = '再试一次，还有一次机会';
          renderQuestion();
        }
      });
      choices.append(button);
    });
    seconds.textContent = state!.remainingMs > 0 ? `${Math.ceil(state!.remainingMs / 1000)} 秒出兵` : '出兵时间已过';
    bar.style.width = `${Math.max(0, state!.remainingMs / QUESTION_TIME_MS * 100)}%`;
    status.textContent = state!.revealed ? '正确组合已显示，马上继续。' : state!.wrong.length ? '再试一次，还有一次机会' : '';
    announceCurrentQuestion();
  }

  renderQuestion();
  let previous = performance.now();
  let wasReady = false;
  let timer: number;
  timer = window.setInterval(() => {
    const now = performance.now();
    const game = getBossBattleSnapshot();
    if (game.winner) {
      if (renderedWinner !== game.winner) renderQuestion();
      clearInterval(timer);
      return;
    }
    if (document.visibilityState === 'visible' && game.ready) {
      if (!wasReady) renderQuestion();
      if (!game.paused) {
        const delta = Math.min(140, Math.max(0, now - previous));
        if (state!.revealed) {
          state!.revealRemainingMs = Math.max(0, state!.revealRemainingMs - delta);
          if (state!.revealRemainingMs === 0) {
            status.textContent = '';
            advance(state!); renderQuestion();
          }
        } else state!.remainingMs = Math.max(0, state!.remainingMs - delta);
      }
      if (!state!.revealed) {
        seconds.textContent = state!.remainingMs > 0 ? `${Math.ceil(state!.remainingMs / 1000)} 秒出兵` : '出兵时间已过';
        bar.style.width = `${Math.max(0, state!.remainingMs / QUESTION_TIME_MS * 100)}%`;
      }
      const active = currentItem(state!);
      const activeBlank = questions[active.questionIndex].blanks[active.blankIndex];
      choices.querySelectorAll('button').forEach((button, index) => {
        (button as HTMLButtonElement).disabled = state!.wrong.includes(activeBlank.options[index]) || state!.revealed || game.paused;
      });
      announceCurrentQuestion();
    }
    wasReady = game.ready;
    previous = now;
  }, 120);

  return () => { disposed = true; cancelWordSpeech(); clearInterval(timer); host.replaceChildren(); };
}
