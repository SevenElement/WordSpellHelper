import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypeScript } from './load-ts.mjs';

const { PracticeBattle } = await loadTypeScript('src/modules/practice-battle-engine.ts');

function breachedBase() {
  const battle = new PracticeBattle();
  battle.bases.orange = 1;
  battle.spawn('blue', 100).cooldown = 0;
  battle.step(1 / 60);
  return battle;
}

test('攻破敌方基地进入 Boss 阶段，不提前判胜，也不再出普通敌兵', () => {
  const battle = breachedBase();
  assert.equal(battle.bossStage, true);
  assert.equal(battle.winner, null);
  assert.equal(battle.events.some(event => event.kind === 'end'), false);
  battle.step(20);
  assert.equal(battle.units.filter(unit => unit.side === 'orange').length, 0);
  assert.ok(battle.spawnBoss());
  assert.equal(battle.spawnBoss(), null);
});

test('提前出场的 Boss 被击败后才获胜', () => {
  const battle = breachedBase();
  battle.spawnBoss().hp = 0;
  battle.step(1 / 60);
  assert.equal(battle.winner, 'blue');
  assert.equal(battle.endReason, 'bossDefeated');
});

test('敌方基地已空时，我方基地失守仍然判负', () => {
  const battle = breachedBase();
  battle.units.length = 0;
  battle.bases.blue = 1;
  battle.spawnBoss();
  battle.spawn('orange', 0).cooldown = 0;
  battle.step(1 / 60);
  assert.equal(battle.winner, 'orange');
  assert.equal(battle.endReason, 'baseLost');
});

test('普通阶段双方基地同时失守判平，不召唤 Boss', () => {
  const battle = new PracticeBattle();
  battle.bases.blue = battle.bases.orange = 0;
  battle.step(1 / 60);
  assert.equal(battle.winner, 'draw');
  assert.equal(battle.bossStage, false);
});
