/**
 * `neu:` payment-request URIs, in the shape of BIP 21:
 *
 *   neu:<address>?amount=<NEU decimal>&label=<text>&message=<text>
 *
 * The address is a NEU address of any network (`neu1…`, `tneu1…`, `rneu1…`); `amount` is in NEU
 * with at most 8 decimals; `label` and `message` are percent-encoded UTF-8. Unknown parameters are
 * kept; an unknown parameter whose name starts with `req-` makes the URI unusable (it asks for
 * something this wallet does not understand), as in BIP 21.
 */
import { formatAmount, parseAmount } from './rules.js';
import { networkOfAddress, type Network } from './network.js';

export const URI_SCHEME = 'neu';

export interface PaymentRequest {
  address: string;
  network?: Network;
  amount?: bigint;
  label?: string;
  message?: string;
  /** Other parameters, as given. */
  extra: Record<string, string>;
}

export class UriError extends Error {
  override readonly name = 'UriError';
}

export function parsePaymentUri(text: string): PaymentRequest {
  const t = text.trim();
  const m = /^neu:(?:\/\/)?([^?#]+)(?:\?([^#]*))?$/i.exec(t);
  if (!m) throw new UriError('not a neu: payment URI');
  const address = decodeURIComponent(m[1]!).trim();
  if (!/^[a-z]+1[a-z0-9]+$/i.test(address)) throw new UriError('the URI carries no address');
  const req: PaymentRequest = { address: address.toLowerCase(), extra: {} };
  const network = networkOfAddress(address);
  if (network) req.network = network;
  for (const part of (m[2] ?? '').split('&').filter(Boolean)) {
    const i = part.indexOf('=');
    const key = decodeURIComponent(i < 0 ? part : part.slice(0, i)).toLowerCase();
    const value = decodeURIComponent((i < 0 ? '' : part.slice(i + 1)).replace(/\+/g, ' '));
    if (key === 'amount') {
      try {
        req.amount = parseAmount(value);
      } catch {
        throw new UriError(`bad amount ${value}`);
      }
    } else if (key === 'label') req.label = value;
    else if (key === 'message') req.message = value;
    else if (key.startsWith('req-')) throw new UriError(`the URI requires ${key}, which this wallet does not support`);
    else req.extra[key] = value;
  }
  return req;
}

/** A `neu:` URI for receiving (the address as it is; amount in NEU). */
export function formatPaymentUri(r: { address: string; amount?: bigint; label?: string; message?: string }): string {
  const q: string[] = [];
  if (r.amount !== undefined && r.amount > 0n) q.push(`amount=${formatAmount(r.amount)}`);
  if (r.label) q.push(`label=${encodeURIComponent(r.label)}`);
  if (r.message) q.push(`message=${encodeURIComponent(r.message)}`);
  return `${URI_SCHEME}:${r.address}${q.length ? '?' + q.join('&') : ''}`;
}
