// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Signer session: at most one unlocked signer vault at a time, auto-lock after idle time (human
 * activity only: the IPC layer touches the session for the channels in its activity allowlist,
 * never for the renderer's own refreshes), a hard ceiling on the unlocked lifetime whatever the
 * activity, locking on operating-system lock/suspend events, event fan-out.
 */
import type { SignerVault } from '@neuralblock/gui-core';
import type { AutoLockReason, NbtEvent, SessionState } from '../../shared/ipc';

export const AUTO_LOCK_MS = 10 * 60 * 1000;
/** One unlocked session never outlives this, however busy the member is. */
export const MAX_UNLOCKED_MS = 8 * 60 * 60 * 1000;
const TICK_MS = 15 * 1000;

/** What the session needs of a signer: the vault's lock state and public identity. */
export type SessionSigner = Pick<SignerVault, 'isUnlocked' | 'lock' | 'id'> & { label: string; fingerprint: string };

export class SessionService {
  private signer: SessionSigner | null = null;
  private lastActivity = Date.now();
  private unlockedAt = Date.now();
  private timer: NodeJS.Timeout | null = null;
  private listeners = new Set<(ev: NbtEvent) => void>();

  constructor(
    private readonly autoLockMs = AUTO_LOCK_MS,
    private readonly now: () => number = () => Date.now(),
    readonly maxUnlockedMs = MAX_UNLOCKED_MS,
  ) {
    if (!Number.isFinite(maxUnlockedMs) || maxUnlockedMs <= 0) throw new Error('maxUnlockedMs must be a positive number of milliseconds');
  }

  onEvent(l: (ev: NbtEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  emit(ev: NbtEvent): void {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch (e) {
        console.warn('[session] listener failed', e);
      }
    }
  }

  /** Human activity (an operation the member asked for). Background reads must not call this. */
  touch(): void {
    this.lastActivity = this.now();
  }

  state(): SessionState {
    const s = this.signer;
    if (!s || !s.isUnlocked()) return { unlocked: false };
    return {
      unlocked: true,
      signerId: s.id,
      label: s.label,
      fingerprint: s.fingerprint,
      lockAt: Math.min(this.lastActivity + this.autoLockMs, this.unlockedAt + this.maxUnlockedMs),
    };
  }

  /** The unlocked signer, or throws. */
  require<T extends SessionSigner>(): T {
    if (!this.signer || !this.signer.isUnlocked()) throw new Error('the signer is locked');
    return this.signer as T;
  }

  current<T extends SessionSigner>(): T | null {
    return this.signer && this.signer.isUnlocked() ? (this.signer as T) : null;
  }

  /** Installs an unlocked signer (locks any previous one). */
  adopt(s: SessionSigner): SessionState {
    if (this.signer && this.signer !== s) this.signer.lock();
    this.signer = s;
    this.touch();
    this.unlockedAt = this.now();
    this.startTimer();
    const st = this.state();
    this.emit({ type: 'session', state: st });
    return st;
  }

  lock(reason?: AutoLockReason): SessionState {
    if (this.signer) {
      try {
        this.signer.lock();
      } finally {
        this.signer = null;
      }
    }
    this.stopTimer();
    const s = this.state();
    this.emit(reason ? { type: 'session', state: s, reason } : { type: 'session', state: s });
    return s;
  }

  lockForSystemEvent(reason: Extract<AutoLockReason, 'lock-screen' | 'suspend' | 'shutdown'>): boolean {
    if (!this.signer) return false;
    this.lock(reason);
    return true;
  }

  /** Called by the timer; exported for tests. */
  checkIdle(): boolean {
    if (!this.signer) return false;
    const now = this.now();
    if (now - this.unlockedAt >= this.maxUnlockedMs) {
      this.lock('max-lifetime');
      return true;
    }
    if (now - this.lastActivity >= this.autoLockMs) {
      this.lock('idle');
      return true;
    }
    return false;
  }

  private startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.checkIdle(), TICK_MS);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  dispose(): void {
    this.lock();
    this.listeners.clear();
  }
}
