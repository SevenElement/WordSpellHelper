export type BattleSide = 'blue' | 'orange';
export type BattleMode = 'idle' | 'walk' | 'attack' | 'siege';

export interface BattleUnit {
  id: number;
  side: BattleSide;
  x: number;
  hp: number;
  maxHp: number;
  kind: 'soldier' | 'boss';
  mode: BattleMode;
  attackDamage: number;
  attackPeriod: number;
  speed: number;
  scale: number;
  visualIndex: number;
  cooldown: number;
  attackAt: number;
  hitAt: number;
}

export interface BattleEvent {
  kind: 'spawn' | 'defeat' | 'baseHit' | 'end';
  side?: BattleSide;
  x?: number;
  time: number;
  winner?: BattleSide | 'draw';
  reason?: 'bossDefeated' | 'baseVictory' | 'baseLost' | 'draw';
}

export const PRACTICE_BATTLE_RULES = Object.freeze({
  speed: 100 / 30,
  reach: 6,
  spacing: 4.5,
  attackPeriod: 0.85,
  unitHp: 3,
  baseHp: 5,
  wavePeriod: 8,
});

const BOSS_RULES = Object.freeze({ hp: 12, speedFactor: 0.65, attackDamage: 2, attackPeriod: 1.2, scale: 1.7 });

interface SpawnOptions {
  kind?: BattleUnit['kind'];
  attackDamage?: number;
  attackPeriod?: number;
  speed?: number;
  scale?: number;
}

export class PracticeBattle {
  readonly units: BattleUnit[] = [];
  readonly events: BattleEvent[] = [];
  readonly bases: Record<BattleSide, number> = { blue: PRACTICE_BATTLE_RULES.baseHp, orange: PRACTICE_BATTLE_RULES.baseHp };
  time = 0;
  wavePeriod: number = PRACTICE_BATTLE_RULES.wavePeriod;
  waveIn: number = PRACTICE_BATTLE_RULES.wavePeriod;
  winner: BattleSide | 'draw' | null = null;
  endReason: BattleEvent['reason'] | null = null;
  bossStage = false;
  boss: BattleUnit | null = null;
  deployed = 0;
  private sequence = 0;
  private appearanceSequence: Record<BattleSide, number> = { blue: 0, orange: 0 };
  private waves = true;

  setWavePeriod(seconds: number, resetCountdown = false): void {
    this.wavePeriod = Math.max(1, seconds);
    this.waveIn = resetCountdown ? this.wavePeriod : Math.min(this.waveIn, this.wavePeriod);
  }

  spawn(side: BattleSide, x = side === 'blue' ? 0 : 100, hp: number = PRACTICE_BATTLE_RULES.unitHp, options: SpawnOptions = {}): BattleUnit | null {
    if (this.winner) return null;
    const attackPeriod = options.attackPeriod ?? PRACTICE_BATTLE_RULES.attackPeriod;
    const unit: BattleUnit = {
      id: ++this.sequence,
      side,
      x,
      hp,
      maxHp: hp,
      kind: options.kind ?? 'soldier',
      mode: 'walk',
      attackDamage: options.attackDamage ?? 1,
      attackPeriod,
      speed: options.speed ?? PRACTICE_BATTLE_RULES.speed,
      scale: options.scale ?? 1,
      visualIndex: this.appearanceSequence[side]++,
      cooldown: attackPeriod,
      attackAt: -10,
      hitAt: -10,
    };
    this.units.push(unit);
    this.events.push({ kind: 'spawn', side, time: this.time });
    return unit;
  }

  deploy(): BattleUnit | null {
    if (this.winner) return null;
    const unit = this.spawn('blue');
    if (unit) this.deployed++;
    return unit;
  }

  enterBossStage(): void {
    this.bossStage = true;
    this.waves = false;
  }

  spawnBoss(): BattleUnit | null {
    if (this.winner || this.units.some(unit => unit.kind === 'boss')) return null;
    this.boss = this.spawn('orange', 100, BOSS_RULES.hp, {
      kind: 'boss', attackDamage: BOSS_RULES.attackDamage, attackPeriod: BOSS_RULES.attackPeriod,
      speed: PRACTICE_BATTLE_RULES.speed * BOSS_RULES.speedFactor, scale: BOSS_RULES.scale,
    });
    return this.boss;
  }

  step(delta: number): void {
    if (!Number.isFinite(delta) || delta <= 0 || this.winner) return;
    let remaining = delta;
    while (remaining > 1e-7 && !this.winner) {
      const part = Math.min(remaining, 1 / 60);
      this.advance(part);
      remaining -= part;
    }
  }

  private advance(delta: number): void {
    this.time += delta;
    if (this.waves) {
      this.waveIn -= delta;
      if (this.waveIn <= 0) {
        this.spawn('orange');
        this.waveIn += this.wavePeriod;
      }
    }

    const damage = new Map<number, number>();
    const baseDamage: Record<BattleSide, number> = { blue: 0, orange: 0 };
    const positions = new Map(this.units.map(unit => [unit.id, unit.x]));
    for (const unit of this.units) {
      const direction = unit.side === 'blue' ? 1 : -1;
      const oldX = positions.get(unit.id) ?? unit.x;
      const target = this.units
        .filter(other => other.side !== unit.side && other.hp > 0)
        .sort((left, right) => Math.abs((positions.get(left.id) ?? left.x) - oldX) - Math.abs((positions.get(right.id) ?? right.x) - oldX))[0];
      const targetX = target ? positions.get(target.id) ?? target.x : undefined;
      const inReach = targetX !== undefined && Math.abs(targetX - oldX) <= PRACTICE_BATTLE_RULES.reach + 0.02;
      const atBase = unit.side === 'blue' ? oldX >= 100 : oldX <= 0;
      unit.cooldown = Math.max(0, unit.cooldown - delta);

      if (inReach || (!target && atBase)) {
        unit.mode = atBase && !inReach ? 'siege' : 'attack';
        if (unit.cooldown <= 0) {
          unit.cooldown = unit.attackPeriod;
          unit.attackAt = this.time;
          if (inReach && target) damage.set(target.id, (damage.get(target.id) ?? 0) + unit.attackDamage);
          else baseDamage[unit.side === 'blue' ? 'orange' : 'blue'] += unit.attackDamage;
        }
      } else {
        unit.mode = 'walk';
        let next = oldX + direction * unit.speed * delta;
        if (target && targetX !== undefined) {
          next = direction > 0 ? Math.min(next, targetX - PRACTICE_BATTLE_RULES.reach) : Math.max(next, targetX + PRACTICE_BATTLE_RULES.reach);
        }
        const friendsAhead = this.units.filter(other => other.id !== unit.id && other.side === unit.side
          && ((positions.get(other.id) ?? other.x) - oldX) * direction > 0.01);
        for (const friend of friendsAhead) {
          const friendX = positions.get(friend.id) ?? friend.x;
          next = direction > 0
            ? Math.min(next, friendX - PRACTICE_BATTLE_RULES.spacing)
            : Math.max(next, friendX + PRACTICE_BATTLE_RULES.spacing);
        }
        unit.x = Math.max(0, Math.min(100, direction > 0 ? Math.max(oldX, next) : Math.min(oldX, next)));
        if (Math.abs(unit.x - oldX) < 0.0001) unit.mode = 'idle';
      }
    }

    for (const unit of this.units) {
      const hit = damage.get(unit.id) ?? 0;
      if (hit) { unit.hp = Math.max(0, unit.hp - hit); unit.hitAt = this.time; }
      if (unit.hp <= 0) this.events.push({ kind: 'defeat', side: unit.side, x: unit.x, time: this.time });
    }
    const bossDefeated = this.units.some(unit => unit.kind === 'boss' && unit.hp <= 0);
    for (let index = this.units.length - 1; index >= 0; index--) {
      if (this.units[index].hp <= 0) this.units.splice(index, 1);
    }
    for (const side of ['blue', 'orange'] as const) {
      if (!baseDamage[side]) continue;
      this.bases[side] = Math.max(0, this.bases[side] - baseDamage[side]);
      this.events.push({ kind: 'baseHit', side, time: this.time });
    }

    if (this.bossStage && bossDefeated) {
      this.winner = this.bases.blue ? 'blue' : 'draw';
      this.endReason = this.bases.blue ? 'bossDefeated' : 'draw';
    } else if (!this.bases.blue) {
      this.winner = !this.bossStage && !this.bases.orange ? 'draw' : 'orange';
      this.endReason = this.winner === 'orange' ? 'baseLost' : 'draw';
    } else if (!this.bossStage && !this.bases.orange) {
      this.enterBossStage();
    }
    if (this.winner) this.events.push({ kind: 'end', winner: this.winner, reason: this.endReason ?? undefined, time: this.time });
    for (let index = this.events.length - 1; index >= 0; index--) {
      if (this.time - this.events[index].time >= 4) this.events.splice(index, 1);
    }
  }
}
