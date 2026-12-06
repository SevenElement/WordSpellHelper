import type { Clock, Phase } from '../../docs/superpowers/specs/spelling-v1';

export interface TimerConditions {
  phase: Phase;
  visible: boolean;
  canWrite: boolean;
}

export interface TimerCheckpoint {
  elapsedDeltaMs: number;
  elapsedMs: number;
}

export class PracticeTimer {
  private savedMs: number;
  private startedAt: number | null = null;
  private conditions: TimerConditions = { phase: 'answer', visible: false, canWrite: false };

  constructor(private readonly clock: Clock, initialElapsedMs = 0) {
    if (!Number.isFinite(initialElapsedMs) || initialElapsedMs < 0) throw new Error('已保存用时不正确');
    this.savedMs = initialElapsedMs;
  }

  setConditions(conditions: TimerConditions): TimerCheckpoint {
    const checkpoint = this.flush();
    this.conditions = { ...conditions };
    if (this.isRunning()) this.startedAt = this.clock.monotonicMs();
    return checkpoint;
  }

  checkpoint(): TimerCheckpoint {
    const result = this.flush();
    if (this.isRunning()) this.startedAt = this.clock.monotonicMs();
    return result;
  }

  pause(): TimerCheckpoint {
    const result = this.flush();
    this.conditions = { ...this.conditions, visible: false, canWrite: false };
    this.startedAt = null;
    return result;
  }

  currentElapsedMs(): number {
    if (!this.isRunning() || this.startedAt === null) return this.savedMs;
    return this.savedMs + Math.max(0, this.clock.monotonicMs() - this.startedAt);
  }

  private isRunning(): boolean {
    return this.conditions.phase === 'answer' && this.conditions.visible && this.conditions.canWrite;
  }

  private flush(): TimerCheckpoint {
    let elapsedDeltaMs = 0;
    if (this.startedAt !== null) {
      const current = this.clock.monotonicMs();
      elapsedDeltaMs = Math.max(0, current - this.startedAt);
      this.savedMs += elapsedDeltaMs;
      this.startedAt = null;
    }
    return { elapsedDeltaMs, elapsedMs: this.savedMs };
  }
}
