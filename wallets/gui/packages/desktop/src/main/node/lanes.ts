/**
 * The network's lane file, which a ledger node needs (`nb-node --lanes DIR`). It is downloaded once
 * from a pinned URL and checked against a pinned SHA-256, as docker/entrypoint.sh does:
 *
 * - the download goes to `<name>.zst.part` and resumes an interrupted one (HTTP Range);
 * - the hash is of the downloaded file (the compressed `.zst`); a mismatch deletes it and stops;
 * - a `.zst` file is then decompressed (zstd, pure JavaScript) to `<name>`, through `<name>.part`;
 * - a bearer token (`NB_LANES_TOKEN`, while the dataset repository is private) is sent to the
 *   pinned host only; `fetch` drops it on a redirect to another origin.
 * The node checks the lane file against its own pinned hash as well.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { Decompress } from 'fzstd';

export interface LaneSpec {
  url: string;
  /** SHA-256 of the file at `url`, hex. */
  sha256: string;
}

/**
 * Pinned lane files per network. Testnet: TESTNET.md (the pinned commit of the testnet-lanes
 * dataset). Mainnet: not published yet. Regtest: the operator's own (`NB_GUI_LANES_URL`).
 */
export const LANES: Record<'mainnet' | 'testnet' | 'regtest', LaneSpec[] | undefined> = {
  mainnet: undefined,
  testnet: [
    {
      url: 'https://huggingface.co/datasets/neuralblockco/testnet-lanes/resolve/820e1b66f1b6cc3a9ea217f722a9d40f2545a85b/testnet-root-a.lane.zst',
      sha256: '6bc6cff4838ec0aa460deb01db858d6e7cdc703bdb1d87b39f7239fae9660b18',
    },
    {
      url: 'https://huggingface.co/datasets/neuralblockco/testnet-lanes/resolve/d4e6d88f085aa8ec82e3414ae54a56c99e1e55bc/testnet-warmup.lane.zst',
      sha256: '7bf843936fbdbf90a272f8665962f763bcfe13c027615a46798f48e9fd4e48ec',
    },
  ],
  regtest: undefined,
};

export type LanePhase = 'download' | 'verify' | 'decompress' | 'ready';

export interface LaneProgress {
  phase: LanePhase;
  done: number;
  total?: number;
}

export class LaneError extends Error {
  override readonly name = 'LaneError';
}

export interface EnsureOptions {
  token?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (p: LaneProgress) => void;
}

/** The lane file's name in the lanes directory (the URL's last part, without `.zst`). */
export function laneFileName(url: string): string {
  return basename(new URL(url).pathname).replace(/\.zst$/, '');
}

async function size(path: string): Promise<number> {
  try {
    return (await fs.stat(path)).size;
  } catch {
    return 0;
  }
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Downloads `url` into `part`, resuming from its current size. */
async function download(spec: LaneSpec, part: string, o: EnsureOptions): Promise<void> {
  const f = o.fetch ?? globalThis.fetch;
  const have = await size(part);
  const headers: Record<string, string> = {};
  if (have > 0) headers['range'] = `bytes=${have}-`;
  if (o.token) headers['authorization'] = `Bearer ${o.token}`;
  const r = await f(spec.url, { headers, redirect: 'follow', ...(o.signal ? { signal: o.signal } : {}) });
  if (r.status === 416 && have > 0) return; // already complete
  if (r.status !== 200 && r.status !== 206) throw new LaneError(`the lane file server answered HTTP ${r.status}`);
  const append = r.status === 206 && have > 0;
  const length = Number(r.headers.get('content-length') ?? NaN);
  const total = Number.isFinite(length) ? (append ? have : 0) + length : undefined;
  let done = append ? have : 0;
  const out = createWriteStream(part, { flags: append ? 'a' : 'w' });
  try {
    if (!r.body) throw new LaneError('empty answer from the lane file server');
    const reader = r.body.getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      if (!out.write(value)) await new Promise<void>((res) => out.once('drain', () => res()));
      done += value.byteLength;
      o.onProgress?.({ phase: 'download', done, ...(total !== undefined ? { total } : {}) });
    }
  } finally {
    await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())));
  }
  if (total !== undefined && done !== total) throw new LaneError(`the download stopped at ${done} of ${total} bytes; it resumes from there next time`);
}

async function decompressZstd(src: string, dst: string, o: EnsureOptions): Promise<void> {
  const total = await size(src);
  const out = createWriteStream(dst, { flags: 'w' });
  let failure: Error | undefined;
  const pending: Uint8Array[] = [];
  const d = new Decompress((chunk) => {
    pending.push(chunk);
  });
  let done = 0;
  try {
    for await (const chunk of createReadStream(src, { highWaterMark: 1 << 20 })) {
      const buf = chunk as Buffer;
      done += buf.length;
      d.push(new Uint8Array(buf.buffer, buf.byteOffset, buf.length), done === total);
      for (const p of pending.splice(0)) if (!out.write(p)) await new Promise<void>((res) => out.once('drain', () => res()));
      o.onProgress?.({ phase: 'decompress', done, total });
    }
  } catch (e) {
    failure = e instanceof Error ? e : new Error(String(e));
  } finally {
    await new Promise<void>((res) => out.end(() => res()));
  }
  if (failure) throw new LaneError(`the lane file does not decompress: ${failure.message}`);
}

/**
 * Makes sure the lane file of `spec` is in `dir`; returns its path. Downloads (resuming), checks the
 * hash, decompresses. Safe to call at every start: an existing lane file is used as it is.
 */
export async function ensureLanes(spec: LaneSpec, dir: string, o: EnsureOptions = {}): Promise<string> {
  if (!/^[0-9a-f]{64}$/.test(spec.sha256)) throw new LaneError('the pinned lane hash is not 64 hex digits');
  await fs.mkdir(dir, { recursive: true });
  const name = laneFileName(spec.url);
  const final = join(dir, name);
  if ((await size(final)) > 0) {
    o.onProgress?.({ phase: 'ready', done: 1, total: 1 });
    return final;
  }
  const compressed = spec.url.endsWith('.zst');
  const part = join(dir, `${basename(new URL(spec.url).pathname)}.part`);
  await download(spec, part, o);
  o.onProgress?.({ phase: 'verify', done: 0 });
  const got = await sha256File(part);
  if (got !== spec.sha256.toLowerCase()) {
    await fs.rm(part, { force: true });
    throw new LaneError(`the lane file's SHA-256 is ${got}, not the pinned ${spec.sha256}; the download was removed`);
  }
  if (compressed) {
    const tmp = join(dir, `${name}.part`);
    await decompressZstd(part, tmp, o);
    await fs.rename(tmp, final);
    await fs.rm(part, { force: true });
  } else {
    await fs.rename(part, final);
  }
  o.onProgress?.({ phase: 'ready', done: 1, total: 1 });
  return final;
}
