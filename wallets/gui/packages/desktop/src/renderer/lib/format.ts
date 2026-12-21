/** Display helpers for amounts that cross IPC as decimal strings of base units. */
import type { DisplayUnit } from '../../shared/options';

export const COIN = 100_000_000n;
const DECIMALS: Record<DisplayUnit, number> = { NEU: 8, mNEU: 5, base: 0 };

/** Base units (decimal string or bigint) as NEU without trailing zeros, with thousands grouped. */
export function neu(units: string | bigint): string {
  return fmt(units, 'NEU');
}

/** Base units in the chosen display unit, thousands grouped, trailing zeros dropped. */
export function fmt(units: string | bigint, unit: DisplayUnit): string {
  const v = typeof units === 'bigint' ? units : BigInt(units);
  const d = DECIMALS[unit];
  const neg = v < 0n;
  const a = neg ? -v : v;
  const scale = 10n ** BigInt(d);
  const whole = (a / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = d === 0 ? '' : (a % scale).toString().padStart(d, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** An amount typed in `unit` as base units (decimal string), or null when it is not a valid amount. */
export function parseIn(text: string, unit: DisplayUnit): string | null {
  const d = DECIMALS[unit];
  const t = text.trim().replace(/,/g, '');
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || t === '' || t === '.') return null;
  const frac = m[2] ?? '';
  if (frac.length > d) return null;
  const v = BigInt(m[1] || '0') * 10n ** BigInt(d) + BigInt((frac + '0'.repeat(d)).slice(0, d) || '0');
  return v > 0n ? v.toString() : null;
}

export function unitLabel(unit: DisplayUnit): string {
  return unit === 'base' ? 'base units' : unit;
}

/** A long hex or address shortened for tables (the full value stays in the title). */
export function short(s: string, head = 10, tail = 6): string {
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/** Whether `text` is a NEU amount as the wallet accepts it (digits, at most 8 decimals, above zero). */
export function isAmountText(text: string): boolean {
  return /^\d*(\.\d{0,8})?$/.test(text.trim()) && /[1-9]/.test(text);
}

/** CSV of rows (RFC 4180 quoting). */
export function toCsv(header: string[], rows: Array<Array<string | number>>): string {
  const q = (v: string | number) => {
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
}

/** `neu:` payment URI (BIP 21 shape), built in the renderer for the QR code; amount in NEU. */
export function paymentUri(address: string, amountBase?: string, label?: string, message?: string): string {
  const q: string[] = [];
  if (amountBase && amountBase !== '0') q.push(`amount=${fmt(amountBase, 'NEU').replace(/,/g, '')}`);
  if (label) q.push(`label=${encodeURIComponent(label)}`);
  if (message) q.push(`message=${encodeURIComponent(message)}`);
  return `neu:${address}${q.length ? '?' + q.join('&') : ''}`;
}

/** Reads a `neu:` URI in the renderer (the main process checks the address and amount again). */
export function readPaymentUri(uri: string): { address: string; amountBase?: string; label?: string; message?: string } | null {
  const m = /^neu:(?:\/\/)?([^?#]+)(?:\?([^#]*))?$/i.exec(uri.trim());
  if (!m) return null;
  const out: { address: string; amountBase?: string; label?: string; message?: string } = { address: decodeURIComponent(m[1]!).toLowerCase() };
  for (const part of (m[2] ?? '').split('&').filter(Boolean)) {
    const i = part.indexOf('=');
    const k = decodeURIComponent(i < 0 ? part : part.slice(0, i)).toLowerCase();
    const v = decodeURIComponent((i < 0 ? '' : part.slice(i + 1)).replace(/\+/g, ' '));
    if (k === 'amount') {
      const b = parseIn(v, 'NEU');
      if (b === null) return null;
      out.amountBase = b;
    } else if (k === 'label') out.label = v;
    else if (k === 'message') out.message = v;
    else if (k.startsWith('req-')) return null;
  }
  return out;
}
