// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { describe, expect, it } from 'vitest';
import { SessionService, type SessionSigner } from '../src/main/services/session';
import { decodeError, encodeError, IpcError } from '../src/shared/ipc';
import { assertGuard, isAddress, isNeuAmount, isShortId, obj, str } from '../src/shared/guards';

function fakeSigner(id = '0123456789abcdef'): SessionSigner & { locked: number } {
  let unlocked = true;
  const s = {
    id,
    label: 'Alice',
    fingerprint: '0123 4567 89ab cdef',
    locked: 0,
    isUnlocked: () => unlocked,
    lock() {
      unlocked = false;
      s.locked++;
    },
  };
  return s;
}

describe('SessionService auto-lock', () => {
  it('locks after the idle period', () => {
    let now = 1_000_000;
    const s = new SessionService(10 * 60_000, () => now);
    const events: string[] = [];
    s.onEvent((e) => { if (e.type === 'session') events.push(String(e.state.unlocked)); });
    const signer = fakeSigner();
    const st = s.adopt(signer);
    expect(st).toMatchObject({ unlocked: true, signerId: signer.id, label: 'Alice', lockAt: now + 10 * 60_000 });
    now += 9 * 60_000;
    expect(s.checkIdle()).toBe(false);
    s.touch();
    now += 9 * 60_000;
    expect(s.checkIdle()).toBe(false);
    now += 2 * 60_000;
    expect(s.checkIdle()).toBe(true);
    expect(signer.locked).toBe(1);
    expect(s.state()).toEqual({ unlocked: false });
    expect(() => s.require()).toThrow(/locked/);
    expect(events).toEqual(['true', 'false']);
    s.dispose();
  });

  it('locks at the maximum unlocked lifetime however busy the member is', () => {
    let now = 0;
    const s = new SessionService(10 * 60_000, () => now, 60 * 60_000);
    const reasons: string[] = [];
    s.onEvent((e) => {
      if (e.type === 'session' && !e.state.unlocked) reasons.push(e.reason ?? 'none');
    });
    const signer = fakeSigner();
    s.adopt(signer);
    for (let minute = 1; minute <= 59; minute++) {
      now = minute * 60_000;
      s.touch();
      expect(s.checkIdle()).toBe(false);
    }
    now = 60 * 60_000;
    s.touch();
    expect(s.checkIdle()).toBe(true);
    expect(reasons).toEqual(['max-lifetime']);
    expect(() => new SessionService(10 * 60_000, () => now, 0)).toThrow(/maxUnlockedMs/);
    s.dispose();
  });

  it('locks on operating-system events and when another signer is adopted', () => {
    const s = new SessionService();
    const first = fakeSigner('1111111111111111');
    s.adopt(first);
    const second = fakeSigner('2222222222222222');
    s.adopt(second);
    expect(first.locked).toBe(1);
    expect(s.lockForSystemEvent('suspend')).toBe(true);
    expect(second.locked).toBe(1);
    expect(s.lockForSystemEvent('lock-screen')).toBe(false);
    s.dispose();
  });
});

describe('IPC errors and guards', () => {
  it('encodes and decodes error codes', () => {
    expect(decodeError(`Error invoking remote method: Error: ${encodeError(new IpcError('locked', 'unlock first'))}`)).toEqual({ code: 'locked', message: 'unlock first' });
    expect(decodeError('plain')).toEqual({ code: 'internal', message: 'plain' });
  });

  it('refuses payloads before any service runs', () => {
    expect(isShortId('0123456789abcdef')).toBe(true);
    expect(isShortId('0123456789ABCDEF')).toBe(false);
    expect(isNeuAmount('12.5')).toBe(true);
    expect(isNeuAmount('1.123456789')).toBe(false);
    expect(isAddress('rneu1pabc')).toBe(true);
    expect(isAddress('rneu1p abc')).toBe(false);
    expect(() => assertGuard(obj<{ a: string }>({ a: str() }), { a: 'x', extra: 1 }, 'payload')).toThrow(/invalid payload/);
  });
});
