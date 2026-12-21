/**
 * Display units: NEU (10^8 base units), mNEU (10^5 base units) and base units. Amounts are always
 * bigint base units inside the wallet; units only change how they are shown and typed.
 */
export type Unit = 'NEU' | 'mNEU' | 'base';
export const UNITS: readonly Unit[] = ['NEU', 'mNEU', 'base'];

const DECIMALS: Record<Unit, number> = { NEU: 8, mNEU: 5, base: 0 };

export function unitDecimals(u: Unit): number {
  return DECIMALS[u];
}

/** Base units shown in `unit`, trailing zeros dropped, thousands grouped when `group`. */
export function formatUnits(units: bigint, unit: Unit, opts: { group?: boolean } = {}): string {
  const d = DECIMALS[unit];
  const neg = units < 0n;
  const a = neg ? -units : units;
  const scale = 10n ** BigInt(d);
  let whole = (a / scale).toString();
  if (opts.group) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = d === 0 ? '' : (a % scale).toString().padStart(d, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** An amount typed in `unit` as base units: digits, at most the unit's decimals, no sign. */
export function parseUnits(text: string, unit: Unit): bigint {
  const d = DECIMALS[unit];
  const t = text.trim().replace(/,/g, '');
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || t === '' || t === '.') throw new Error(`an amount in ${unit} is digits with at most ${d} decimals`);
  const frac = m[2] ?? '';
  if (frac.length > d) throw new Error(`an amount in ${unit} has at most ${d} decimals`);
  const v = BigInt(m[1] || '0') * 10n ** BigInt(d) + BigInt((frac + '0'.repeat(d)).slice(0, d) || '0');
  if (v > 0xffff_ffff_ffff_ffffn) throw new Error('the amount is too large');
  return v;
}
