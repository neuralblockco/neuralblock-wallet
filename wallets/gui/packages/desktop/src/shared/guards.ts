// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Hand-written runtime guards for IPC payloads and files read from disk.
 * No dependencies; every guard returns a boolean and narrows its argument.
 */

export type Guard<T> = (v: unknown) => v is T;

export const isString: Guard<string> = (v): v is string => typeof v === 'string';
export const isBoolean: Guard<boolean> = (v): v is boolean => typeof v === 'boolean';
export const isBigInt: Guard<bigint> = (v): v is bigint => typeof v === 'bigint';
export const isInt: Guard<number> = (v): v is number => typeof v === 'number' && Number.isInteger(v);
export const isFiniteNumber: Guard<number> = (v): v is number => typeof v === 'number' && Number.isFinite(v);
export const isUnknown: Guard<unknown> = (_v): _v is unknown => true;

export function str(opts: { min?: number; max?: number; pattern?: RegExp } = {}): Guard<string> {
  const { min = 0, max = 1 << 20, pattern } = opts;
  return (v): v is string =>
    typeof v === 'string' && v.length >= min && v.length <= max && (pattern ? pattern.test(v) : true);
}

export function int(opts: { min?: number; max?: number } = {}): Guard<number> {
  const { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = opts;
  return (v): v is number => isInt(v) && v >= min && v <= max;
}

export function num(opts: { min?: number; max?: number } = {}): Guard<number> {
  const { min = -Infinity, max = Infinity } = opts;
  return (v): v is number => isFiniteNumber(v) && v >= min && v <= max;
}

export function bigint(opts: { min?: bigint; max?: bigint } = {}): Guard<bigint> {
  return (v): v is bigint =>
    typeof v === 'bigint' && (opts.min === undefined || v >= opts.min) && (opts.max === undefined || v <= opts.max);
}

export function literal<const L extends string | number | boolean>(...values: L[]): Guard<L> {
  return (v): v is L => values.includes(v as L);
}

export function opt<T>(g: Guard<T>): Guard<T | undefined> {
  return (v): v is T | undefined => v === undefined || g(v);
}

export function nullable<T>(g: Guard<T>): Guard<T | null> {
  return (v): v is T | null => v === null || g(v);
}

export function arr<T>(g: Guard<T>, opts: { min?: number; max?: number } = {}): Guard<T[]> {
  const { min = 0, max = 10_000 } = opts;
  return (v): v is T[] => Array.isArray(v) && v.length >= min && v.length <= max && v.every(g);
}

export type Shape<T> = { [K in keyof T]-?: Guard<T[K]> };

/** Object guard: all declared keys validated; unknown keys rejected (strict) unless `loose`. */
export function obj<T extends object>(shape: Shape<T>, opts: { loose?: boolean } = {}): Guard<T> {
  const keys = Object.keys(shape) as (keyof T)[];
  return (v): v is T => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    if (Object.getPrototypeOf(o) !== Object.prototype && Object.getPrototypeOf(o) !== null) return false;
    if (!opts.loose) {
      for (const k of Object.keys(o)) if (!(k in shape)) return false;
    }
    for (const k of keys) {
      if (!shape[k](o[k as string])) return false;
    }
    return true;
  };
}

export function union<A, B>(a: Guard<A>, b: Guard<B>): Guard<A | B>;
export function union<A, B, C>(a: Guard<A>, b: Guard<B>, c: Guard<C>): Guard<A | B | C>;
export function union(...gs: Guard<unknown>[]): Guard<unknown> {
  return (v): v is unknown => gs.some((g) => g(v));
}

export function record<T>(g: Guard<T>, opts: { max?: number } = {}): Guard<Record<string, T>> {
  const { max = 10_000 } = opts;
  return (v): v is Record<string, T> => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    const entries = Object.entries(v as Record<string, unknown>);
    return entries.length <= max && entries.every(([, x]) => g(x));
  };
}

// --- common domain guards ---------------------------------------------------------

export const HEX_RE = /^[0-9a-f]*$/;
export const hex = (len?: number): Guard<string> =>
  str({ pattern: HEX_RE, ...(len !== undefined ? { min: len, max: len } : {}) });
export const isTxid = hex(64);
export const isHex = hex();
/** A signer id or a treasury id: 16 hex digits (the first 8 bytes of a lock). */
export const isShortId = hex(16);
/** A proposal id: the txid of its unsigned transaction. */
export const isProposalId = hex(64);
export const isNetworkName = literal('mainnet', 'testnet', 'regtest');
export const isIsoDate = str({ min: 4, max: 40, pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/ });
export const isLabel = str({ max: 120 });
/** A NEU address (`neu1…`, `tneu1…`, `rneu1…`, bech32m, 63-64 characters); the core checks the rest. */
export const isAddress = str({ min: 8, max: 120, pattern: /^[a-z0-9]+$/ });
/** A NEU amount as typed: digits with at most 8 decimals. */
export const isNeuAmount = str({ min: 1, max: 32, pattern: /^\d*(\.\d{0,8})?$/ });
/** Base units per byte, as a decimal string. */
export const isFeeRate = str({ min: 1, max: 12, pattern: /^\d+$/ });
export const isHttpOrigin = str({ max: 512, pattern: /^https?:\/\/[^\s]+$/ });
/** Text files the wallet reads (descriptors, pending spends, receipts, vault files): at most 4 MiB. */
export const MAX_TEXT_FILE = 4 * 1024 * 1024;
export const isTextFile = str({ min: 1, max: MAX_TEXT_FILE });

export function assertGuard<T>(g: Guard<T>, v: unknown, what: string): asserts v is T {
  if (!g(v)) throw new PayloadError(`invalid ${what}`);
}

export class PayloadError extends Error {
  readonly code = 'bad-payload' as const;
  constructor(message: string) {
    super(message);
    this.name = 'PayloadError';
  }
}
