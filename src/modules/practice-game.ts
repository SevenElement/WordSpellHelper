import type { MountGame, PracticeFeed, PracticeSnapshot } from '../../docs/superpowers/specs/spelling-v1';
import { PracticeBattle, type BattleSide, type BattleUnit } from './practice-battle-engine';

const ASSET_SOURCES = {
  background: '__GAME_ASSET_BATTLE_BACKGROUND__',
  blue: ['__GAME_ASSET_BLUE_GUARD__', '__GAME_ASSET_BLUE_ARCHER__', '__GAME_ASSET_BLUE_SPEARMAN__', '__GAME_ASSET_BLUE_MINER__'],
  orange: ['__GAME_ASSET_ORANGE_RAIDER__', '__GAME_ASSET_ORANGE_HEAVY__', '__GAME_ASSET_ORANGE_CROSSBOW__', '__GAME_ASSET_ORANGE_MAGMA__'],
  boss: '__GAME_ASSET_BOSS__',
} as const;

interface BattleViewState {
  sessionId: string;
  battle: PracticeBattle;
  seenQuestions: Set<string>;
  warningUntil: number;
  bossSpawnAt: number;
  lastSnapshot?: PracticeSnapshot;
  bossStarted: boolean;
  currentQuestionNumber: number | null;
  questionDeadline: number;
  notice: string;
  noticeUntil: number;
  lastEventTime: number;
  hydrated: boolean;
  paused: boolean;
  enabled: boolean;
  endedEarly: boolean;
  sceneTime: number;
  onTimeSubmissions: Map<string, boolean>;
  available: boolean;
}

let savedState: BattleViewState | undefined;
let desiredActiveSession: { sessionId: string; enabled: boolean } | undefined;

export interface BossBattleSnapshot {
  sessionId: string | null;
  available: boolean;
  ready: boolean;
  winner: BattleSide | 'draw' | null;
  endReason: string | null;
  bossHp: number | null;
  bossMaxHp: number | null;
  paused: boolean;
}

export function getBossBattleSnapshot(): BossBattleSnapshot {
  const battle = savedState?.battle;
  return {
    sessionId: savedState?.sessionId ?? null,
    available: savedState?.available ?? false,
    ready: Boolean(savedState?.bossStarted && battle?.boss),
    winner: battle?.winner ?? null,
    endReason: battle?.endReason ?? null,
    bossHp: battle?.boss?.hp ?? null,
    bossMaxHp: battle?.boss?.maxHp ?? null,
    paused: savedState?.paused ?? false,
  };
}

export function recordPracticeAnswerSubmission(sessionId: string, questionId: string): void {
  if (!savedState || savedState.sessionId !== sessionId) return;
  savedState.onTimeSubmissions.set(questionId, savedState.enabled && savedState.sceneTime <= savedState.questionDeadline);
}

export function setPracticeBattleEnabled(sessionId: string, enabled: boolean): void {
  desiredActiveSession = { sessionId, enabled };
  if (savedState?.sessionId === sessionId) savedState.enabled = enabled;
}

export function deployBossReinforcement(): boolean {
  const battle = savedState?.battle;
  if (!battle?.bossStage || !battle.boss || battle.winner) return false;
  const unit = battle.deploy();
  if (!unit) return false;
  if (savedState) {
    savedState.notice = '答对了！蓝队增援已出发！';
    savedState.noticeUntil = battle.time + 2.5;
  }
  return true;
}

export function setPracticeBattlePaused(paused: boolean): void {
  if (savedState) savedState.paused = paused;
}

function newState(sessionId: string): BattleViewState {
  const battle = new PracticeBattle();
  battle.spawn('orange');
  return {
    sessionId, battle, seenQuestions: new Set(), warningUntil: 0, bossSpawnAt: 0,
    bossStarted: false, currentQuestionNumber: null, questionDeadline: 0, notice: '', noticeUntil: 0, lastEventTime: -1,
    hydrated: false, paused: false, enabled: desiredActiveSession?.sessionId === sessionId && desiredActiveSession.enabled,
    endedEarly: false, sceneTime: 0, onTimeSubmissions: new Map(), available: false,
  };
}

function wavePeriodForQuestion(completed: number, difficulty: PracticeSnapshot['difficulty']): number {
  const timing = {
    low: { start: 10, fastest: 7 },
    medium: { start: 8, fastest: 5 },
    high: { start: 6, fastest: 4 },
  }[difficulty];
  return Math.max(timing.fastest, timing.start - Math.floor(completed / 2));
}

function beginBossWarning(state: BattleViewState): void {
  if (state.bossStarted || state.battle.winner) return;
  state.bossStarted = true;
  state.battle.enterBossStage();
  state.warningUntil = state.sceneTime + 1.4;
  state.bossSpawnAt = state.warningUntil;
}

function loadImages(): Record<string, HTMLImageElement> {
  const sources: Record<string, string> = {
    background: ASSET_SOURCES.background,
    blue0: ASSET_SOURCES.blue[0], blue1: ASSET_SOURCES.blue[1], blue2: ASSET_SOURCES.blue[2], blue3: ASSET_SOURCES.blue[3],
    orange0: ASSET_SOURCES.orange[0], orange1: ASSET_SOURCES.orange[1], orange2: ASSET_SOURCES.orange[2], orange3: ASSET_SOURCES.orange[3],
    boss: ASSET_SOURCES.boss,
  };
  const images: Record<string, HTMLImageElement> = {};
  for (const [name, src] of Object.entries(sources)) {
    // Test builds deliberately keep these markers. The production build replaces them with inline PNGs.
    if (!src.startsWith('data:image/')) continue;
    const image = new Image();
    image.src = src;
    images[name] = image;
  }
  return images;
}
const BATTLE_ASSETS = loadImages();

function hearts(container: HTMLElement, side: BattleSide, count: number): void {
  if (container.dataset.count === String(count)) return;
  container.dataset.count = String(count);
  if (!container.childElementCount) {
    for (let index = 0; index < 5; index++) {
      const heart = document.createElement('span');
      heart.className = `battle-heart ${side}`;
      heart.textContent = '♥';
      container.append(heart);
    }
  }
  [...container.children].forEach((heart, index) => heart.classList.toggle('alive', index < count));
}

function setText(target: HTMLElement, value: string): void {
  if (target.dataset.value === value) return;
  target.dataset.value = value;
  target.textContent = value;
}

function drawImageFit(context: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number, frame: number, row: number, flip = false): void {
  if (!image.complete || image.naturalWidth === 0) return;
  const cellWidth = image.naturalWidth / 4;
  const cellHeight = image.naturalHeight / 4;
  const sourceX = (frame % 4) * cellWidth;
  const sourceY = (row % 4) * cellHeight;
  context.save();
  context.translate(x, y);
  if (flip) context.scale(-1, 1);
  context.drawImage(image, sourceX, sourceY, cellWidth, cellHeight, -width * .5, -height * .92, width, height);
  context.restore();
}

function drawBattle(context: CanvasRenderingContext2D, canvas: HTMLCanvasElement, state: BattleViewState, images: Record<string, HTMLImageElement>, now: number): void {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
  const battle = state.battle;
  const background = images.background;
  // CSS gives the scene the artwork's native aspect ratio; no cover crop is needed.
  const edge = width * .065;
  const span = width * .87;
  const ground = height * .63;
  context.clearRect(0, 0, width, height);
  context.fillStyle = '#e4e1d2'; context.fillRect(0, 0, width, height);
  if (background?.complete && background.naturalWidth) {
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(background, 0, 0, width, height);
  }

  for (const event of battle.events) {
    const age = battle.time - event.time;
    if (event.kind === 'defeat' && age < .5) {
      const x = edge + ((event.x ?? 0) / 100) * span;
      const y = ground - 15;
      context.globalAlpha = 1 - age / .5;
      context.fillStyle = event.side === 'blue' ? '#c4d9d0' : '#ded2a1';
      for (let index = 0; index < 5; index++) context.fillRect(x + (index - 2) * (4 + age * 20), y - (index % 3) * 7 - age * 20, 5, 5);
      context.globalAlpha = 1;
    }
    if (event.kind === 'baseHit' && age < .18) {
      context.fillStyle = '#f6ce6755';
      context.fillRect(event.side === 'blue' ? 0 : width - edge, 0, edge, height);
    }
  }

  const orderedUnits = [...battle.units].sort((left, right) => left.kind === 'boss' ? -1 : right.kind === 'boss' ? 1 : left.x - right.x);
  for (const unit of orderedUnits) {
    const isBoss = unit.kind === 'boss';
    const centerX = edge + (unit.x / 100) * span;
    const size = Math.min(height * .72, span * .105) * (unit.scale || 1);
    const variant = unit.visualIndex % 4;
    const key = isBoss ? 'boss' : `${unit.side}${variant}`;
    const image = images[key];
    let row = unit.mode === 'walk' ? 1 : unit.mode === 'attack' || unit.mode === 'siege' ? 2 : 0;
    if (battle.time - unit.hitAt < .18 && unit.mode === 'attack') row = 3;
    const frame = row === 2
      ? Math.floor(((battle.time - unit.attackAt + unit.attackPeriod) % unit.attackPeriod) / unit.attackPeriod * 4)
      : Math.floor((battle.time * 5 + unit.id * .3) % 4);
    if (image) {
      context.save(); context.translate(centerX, ground);
      if (unit.side === 'orange' && !isBoss) context.scale(-1, 1);
      if (battle.time - unit.hitAt < .12) context.globalAlpha = .62;
      drawImageFit(context, image, 0, 0, size, size, frame, row, false);
      context.restore();
    }
    else {
      context.fillStyle = unit.side === 'blue' ? '#3575b5' : isBoss ? '#733b32' : '#bc6938';
      context.fillRect(centerX - size * .25, ground - size * .8, size * .5, size * .8);
    }
    const barWidth = isBoss ? Math.min(112, size * .85) : Math.max(12, size * .34);
    const barY = ground - size * (isBoss ? 1.06 : .81);
    const barHeight = isBoss ? 7 : 3;
    context.fillStyle = isBoss ? '#3f261e' : '#344a31';
    context.fillRect(centerX - barWidth / 2 - 1, barY - 1, barWidth + 2, barHeight + 2);
    context.fillStyle = isBoss ? '#d94432' : unit.side === 'blue' ? '#72b2e3' : '#e3a45a';
    context.fillRect(centerX - barWidth / 2, barY, barWidth * Math.max(0, unit.hp / unit.maxHp), barHeight);
  }

  if (state.sceneTime < state.warningUntil) {
    context.fillStyle = `rgba(163,24,20,${.34 + .16 * Math.sin(state.sceneTime * 7)})`; context.fillRect(0, 0, width, height);
    context.fillStyle = '#fff2db'; context.textAlign = 'center'; context.textBaseline = 'middle';
    context.font = `900 ${Math.max(36, Math.min(78, width * .09))}px system-ui`;
    context.fillText('WARNING', width / 2, height / 2);
    context.font = `850 ${Math.max(16, Math.min(32, width * .04))}px system-ui`;
    context.fillText('BOSS 来袭', width / 2, height / 2 + Math.max(38, width * .07));
  }
}

export const mountPracticeGame: MountGame = (host: HTMLElement, feed: PracticeFeed): (() => void) => {
  let state = savedState;
  let releaseFeed: (() => void) | undefined;
  let frame = 0;
  let disposed = false;
  let previousFrame = 0;
  const assets = BATTLE_ASSETS;

  const panel = document.createElement('section'); panel.className = 'battle-panel'; panel.setAttribute('aria-label', '方块小队单线攻防');
  const hud = document.createElement('div'); hud.className = 'battle-hud';
  const blueTeam = document.createElement('div'); blueTeam.className = 'battle-team blue-team'; blueTeam.append(document.createTextNode('蓝队基地'));
  const blueHearts = document.createElement('span'); blueHearts.className = 'battle-hearts'; blueTeam.append(blueHearts);
  const waveLabel = document.createElement('strong'); waveLabel.className = 'battle-wave'; waveLabel.textContent = '等待题目';
  const orangeTeam = document.createElement('div'); orangeTeam.className = 'battle-team orange-team';
  const orangeLabel = document.createElement('b'); orangeLabel.textContent = '敌方基地'; orangeTeam.append(orangeLabel);
  const orangeHearts = document.createElement('span'); orangeHearts.className = 'battle-hearts'; orangeTeam.append(orangeHearts);
  const bossHealth = document.createElement('span'); bossHealth.className = 'battle-boss-hud'; bossHealth.hidden = true;
  const bossTitle = document.createElement('b'); bossTitle.textContent = 'Boss';
  const bossTrack = document.createElement('span'); bossTrack.className = 'battle-boss-track';
  const bossFill = document.createElement('i'); bossTrack.append(bossFill);
  const bossHpText = document.createElement('small'); bossHpText.textContent = '12 / 12';
  bossHealth.append(bossTitle, bossTrack, bossHpText); orangeTeam.append(bossHealth);
  hud.append(blueTeam, waveLabel, orangeTeam);
  const canvas = document.createElement('canvas'); canvas.className = 'battle-canvas'; canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '蓝队小兵自动对抗敌人');
  const scene = document.createElement('div'); scene.className = 'battle-scene'; scene.append(canvas);
  const overlay = document.createElement('div'); overlay.className = 'battle-end-overlay'; overlay.hidden = true;
  const endTitle = document.createElement('strong'); const endMessage = document.createElement('span'); overlay.append(endTitle, endMessage); scene.append(overlay);
  const replay = document.createElement('button'); replay.type = 'button'; replay.textContent = '回到练习页再来一局';
  replay.addEventListener('click', () => panel.dispatchEvent(new CustomEvent('wordspell:restartpractice', { bubbles: true })));
  overlay.append(replay);
  const status = document.createElement('p'); status.className = 'battle-status'; status.setAttribute('aria-live', 'polite');
  const controls = document.createElement('div'); controls.className = 'battle-controls';
  const pauseButton = document.createElement('button'); pauseButton.type = 'button'; pauseButton.textContent = state?.paused ? '继续战场' : '暂停战场';
  pauseButton.addEventListener('click', () => {
    if (!state) return;
    setPracticeBattlePaused(!state.paused);
    pauseButton.textContent = state.paused ? '继续战场' : '暂停战场';
    panel.dispatchEvent(new CustomEvent('wordspell:battlepause', { bubbles: true, detail: { paused: state.paused } }));
  });
  controls.append(pauseButton);
  panel.append(hud, scene, status, controls); host.replaceChildren(panel);
  const context = canvas.getContext('2d');
  if (!context) {
    status.textContent = '当前设备暂不支持战场画面。';
    releaseFeed = feed.subscribe(snapshot => {
      if (!state || state.sessionId !== snapshot.sessionId) state = newState(snapshot.sessionId);
      state.available = false; state.lastSnapshot = snapshot; savedState = state;
    });
    return () => { releaseFeed?.(); host.replaceChildren(); };
  }

  function updateHud(now: number): void {
    if (!state) return;
    pauseButton.textContent = state.paused ? '继续战场' : '暂停战场';
    pauseButton.hidden = Boolean(state.battle.winner || state.endedEarly);
    hearts(blueHearts, 'blue', state.battle.bases.blue);
    hearts(orangeHearts, 'orange', state.battle.bases.orange);
    orangeLabel.hidden = state.battle.bossStage;
    orangeHearts.hidden = state.battle.bossStage;
    bossHealth.hidden = !state.battle.bossStage;
    if (state.battle.bossStage) {
      const boss = state.battle.boss;
      bossFill.style.width = `${boss ? Math.max(0, boss.hp / boss.maxHp * 100) : 100}%`;
      bossHpText.textContent = boss ? `${boss.hp} / ${boss.maxHp}` : '12 / 12';
    }
    let waveText: string;
    if (state.battle.bossStage && state.battle.boss) {
      waveText = `BOSS ${state.battle.boss.hp}/${state.battle.boss.maxHp}`;
    } else if (state.battle.winner) {
      waveText = state.battle.winner === 'blue' ? '蓝队获胜' : '战场结束';
    } else if (state.battle.bossStage) {
      waveText = state.sceneTime < state.warningUntil ? 'BOSS 即将登场' : 'BOSS 登场';
    } else {
      waveText = state.lastSnapshot
        ? `敌军 ${Math.ceil(state.battle.waveIn)} 秒后到 · ${Math.ceil(Math.max(0, state.questionDeadline - state.sceneTime))} 秒出兵`
        : '等待题目';
    }
    setText(waveLabel, waveText);
    let statusText: string;
    if (state.paused) statusText = '战场已暂停。';
    else if (state.endedEarly) statusText = '本局练习已提前结束，战场已暂停。';
    else if (state.notice && state.battle.time < state.noticeUntil) statusText = state.notice;
    else if (state.battle.winner) statusText = state.battle.winner === 'blue' ? '小兵们击败了 Boss！练习成绩保持不变。' : '敌人突破了蓝队基地，本局结束。';
    else if (state.battle.bossStage) statusText = 'Boss 战 · 继续答题，派出增援！';
    else if (state.lastSnapshot) statusText = `已完成 ${state.lastSnapshot.completedWords.length}/${state.lastSnapshot.questionCount} 题 · 答对自动派兵 · 敌军每 ${state.battle.wavePeriod} 秒来一波`;
    else statusText = '答对并完成一个单词，就会自动派出蓝队小兵。';
    setText(status, statusText);
    if (state.battle.winner) {
      pauseButton.hidden = true;
      overlay.hidden = false;
      endTitle.textContent = state.battle.endReason === 'bossDefeated' ? 'Boss 被击败了！'
        : state.battle.endReason === 'baseVictory' ? '蓝队攻下了敌方基地'
          : state.battle.endReason === 'draw' ? '双方目标同时失守' : '基地失守了';
      endMessage.textContent = state.battle.endReason === 'bossDefeated' ? '答题小队击败了 Boss，本局胜利！'
        : state.battle.endReason === 'baseVictory' ? '蓝队攻下敌方基地，本局胜利！'
          : state.battle.endReason === 'draw' ? '双方基地血量归零，本局平局。' : '我方基地血量归零，本局结束。';
    }
  }

  function animate(now: number): void {
    if (disposed) return;
    if (document.visibilityState === 'visible') {
      const delta = previousFrame ? Math.min((now - previousFrame) / 1000, .1) : 0;
      previousFrame = now;
      if (state) {
        if (state.enabled && !state.paused && !state.endedEarly) {
          state.sceneTime += delta;
          const warning = state.bossStarted && !state.battle.boss && state.sceneTime < state.warningUntil;
          if (state.bossSpawnAt && state.sceneTime >= state.bossSpawnAt) {
            state.battle.spawnBoss(); state.bossSpawnAt = 0;
          }
          if (!warning) state.battle.step(delta);
          if (state.battle.bossStage) beginBossWarning(state);
        }
        const freshEvent = [...state.battle.events].reverse().find(event => event.time > state!.lastEventTime && (event.kind === 'baseHit' || event.kind === 'defeat'));
        if (freshEvent) {
          state.lastEventTime = freshEvent.time;
          state.notice = freshEvent.kind === 'baseHit'
            ? freshEvent.side === 'blue' ? '警报！敌兵正在攻击我方基地！' : '漂亮！蓝队正在攻击敌方基地！'
            : freshEvent.side === 'blue' ? '一名蓝队小兵倒下了，其他人继续前进。' : '一名敌兵倒下了，前线继续推进。';
          state.noticeUntil = state.battle.time + 1.3;
        }
        drawBattle(context!, canvas, state, assets, now);
      }
      updateHud(now);
    } else previousFrame = 0;
    if (state && (state.paused || !state.enabled || state.endedEarly)) previousFrame = now;
    frame = requestAnimationFrame(animate);
  }

  releaseFeed = feed.subscribe(snapshot => {
    if (!state || state.sessionId !== snapshot.sessionId) state = newState(snapshot.sessionId);
    state.available = true;
    savedState = state;
    const initialSnapshot = !state.hydrated;
    if (initialSnapshot) {
      for (const word of snapshot.completedWords) state.seenQuestions.add(word.questionId);
      state.battle.setWavePeriod(wavePeriodForQuestion(snapshot.completedWords.length, snapshot.difficulty), true);
      state.currentQuestionNumber = snapshot.questionNumber;
      if (snapshot.phase === 'answer') state.questionDeadline = state.sceneTime + 20;
    } else {
      const startsAnswer = snapshot.phase === 'answer' && snapshot.questionNumber !== state.currentQuestionNumber;
      if (startsAnswer) {
        state.currentQuestionNumber = snapshot.questionNumber;
        state.questionDeadline = state.sceneTime + 20;
      }
    }
    state.lastSnapshot = snapshot;
    if (!initialSnapshot) {
      for (const word of snapshot.completedWords) {
        if (state.seenQuestions.has(word.questionId)) continue;
        state.seenQuestions.add(word.questionId);
        const submittedOnTime = state.onTimeSubmissions.get(word.questionId) ?? false;
        state.onTimeSubmissions.delete(word.questionId);
        const allBlanksSolved = word.points > 0 && word.blanks.length > 0 && word.blanks.every(blank => blank !== 'revealed');
        const deployed = allBlanksSolved && submittedOnTime && !state.battle.winner ? state.battle.deploy() : null;
        state.notice = deployed
          ? '答对了！蓝队小兵已出发，加入前线！'
          : word.points > 0 && !submittedOnTime ? '答对了，但出兵时间已过。' : '本题未派兵。';
        state.noticeUntil = state.battle.time + 3;
        state.battle.setWavePeriod(wavePeriodForQuestion(state.seenQuestions.size, snapshot.difficulty));
      }
    }
    if (snapshot.phase === 'endedEarly') { state.endedEarly = true; state.enabled = false; }
    const finalPhase = snapshot.phase === 'finished';
    if (finalPhase) beginBossWarning(state);
    state.hydrated = true;
    updateHud(performance.now());
  });
  frame = requestAnimationFrame(animate);
  return () => {
    if (disposed) return;
    disposed = true;
    releaseFeed?.();
    cancelAnimationFrame(frame);
    host.replaceChildren();
  };
};
