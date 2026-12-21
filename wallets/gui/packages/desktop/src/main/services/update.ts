/**
 * Update check (off by default; Options → "check for updates"). It reads a release manifest and
 * tells the user when a newer version exists; it never downloads or installs anything.
 *
 * The manifest is JSON `{ "version", "date", "notes", "downloads": { name: { url, sha256 } },
 * "signature" }`, signed with the release key (ML-DSA-65): `signature` is hex over
 * SHA-256(canonical JSON of the manifest without `signature`), checked with `@neuralblock/core`
 * `verify` against `RELEASE_PUBLIC_KEY`. Neither the key nor the manifest URL is pinned before the first signed release
 * (they wait for it), so until then the check fetches nothing and says why; the tests use a test key.
 */
import { fromHex, type Core } from '@neuralblock/core';
import { canonicalJson, sha256Bytes } from '@neuralblock/gui-core';

/** Set with the first signed release; empty: no check. */
export const MANIFEST_URL = '';
/** The release key's ML-DSA-65 public key, hex; empty until the first signed release. */
export const RELEASE_PUBLIC_KEY = '';

export interface Manifest {
  version: string;
  date?: string;
  notes?: string;
  downloads?: Record<string, { url: string; sha256: string }>;
  signature: string;
}

export interface UpdateResult {
  checked: boolean;
  newer: boolean;
  current: string;
  latest?: string;
  notes?: string;
  reason?: string;
}

/** Whether `a` is a newer semantic version than `b` (numeric dot parts). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

export function verifyManifest(core: Core, m: Manifest, publicKeyHex: string): boolean {
  if (!/^[0-9a-f]{3904}$/.test(publicKeyHex) || !/^[0-9a-f]{6618}$/.test(m.signature)) return false;
  const { signature, ...body } = m;
  return core.verify(fromHex(publicKeyHex), sha256Bytes(canonicalJson(body)), fromHex(signature));
}

export async function checkForUpdate(core: Core, current: string, o: { fetch?: typeof fetch; url?: string; publicKey?: string } = {}): Promise<UpdateResult> {
  const key = o.publicKey ?? RELEASE_PUBLIC_KEY;
  const url = o.url ?? MANIFEST_URL;
  // Inert until both are pinned in a release build: nothing is fetched.
  if (!key) return { checked: false, newer: false, current, reason: 'no release key is pinned in this build yet' };
  if (!url) return { checked: false, newer: false, current, reason: 'no release manifest URL is pinned in this build yet' };
  if (!/^https:\/\//.test(url)) return { checked: false, newer: false, current, reason: 'the release manifest URL must be https' };
  const f = o.fetch ?? globalThis.fetch;
  let m: Manifest;
  try {
    const r = await f(url, { headers: { accept: 'application/json' } });
    if (!r.ok) return { checked: false, newer: false, current, reason: `HTTP ${r.status}` };
    m = (await r.json()) as Manifest;
  } catch (e) {
    return { checked: false, newer: false, current, reason: e instanceof Error ? e.message : String(e) };
  }
  if (!verifyManifest(core, m, key)) return { checked: false, newer: false, current, reason: 'the release manifest is not signed by the release key' };
  return { checked: true, newer: isNewer(m.version, current), current, latest: m.version, ...(m.notes ? { notes: m.notes } : {}) };
}
