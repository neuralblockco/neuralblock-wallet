/**
 * The app's own web requests (lane file download, update check) through the same SOCKS5 proxy as
 * the node's peers (Options → Proxy). A `fetch`-shaped function over node:http(s) with
 * `socks-proxy-agent`: the proxy resolves names (`socks5h`), so DNS goes through it too.
 *
 * Only what the app needs: GET and HEAD, request headers, a streamed body, redirects followed up to
 * five times, with `Authorization` dropped when a redirect leaves the origin (as `fetch` does).
 */
import * as http from 'node:http';
import * as https from 'node:https';
import { Readable } from 'node:stream';
import { SocksProxyAgent } from 'socks-proxy-agent';

export class ProxyError extends Error {
  override readonly name = 'ProxyError';
}

/** `socks5://host:port` or `socks5h://host:port` → `socks5h://host:port` (names resolved by the proxy). */
export function socksUrl(proxy: string): string {
  const m = /^socks5h?:\/\/([A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(proxy.trim());
  if (!m) throw new ProxyError('the proxy is socks5://host:port');
  return `socks5h://${m[1]}:${m[2]}`;
}

/** The `--proxy` value of nb-node (`host:port`) for a proxy option. */
export function nodeProxyArg(proxy: string): string {
  const u = socksUrl(proxy);
  return u.slice('socks5h://'.length);
}

type Agentish = http.Agent;

export function proxiedFetch(proxy: string, o: { agent?: Agentish } = {}): typeof fetch {
  const agent = o.agent ?? (new SocksProxyAgent(socksUrl(proxy)) as unknown as Agentish);
  const one = (url: URL, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }): Promise<http.IncomingMessage> =>
    new Promise((resolve, reject) => {
      const lib = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
      if (!lib) return reject(new ProxyError(`unsupported URL ${url.protocol}`));
      const req = lib.request(url, { method: init.method, headers: init.headers, agent, ...(init.signal ? { signal: init.signal } : {}) }, resolve);
      req.on('error', reject);
      req.end();
    });
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    let url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') throw new ProxyError('only GET and HEAD go through the proxy');
    let headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const origin = url.origin;
    for (let hop = 0; hop <= 5; hop++) {
      const res = await one(url, { method, headers, ...(init?.signal ? { signal: init.signal } : {}) });
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location && init?.redirect !== 'manual') {
        res.resume();
        url = new URL(location, url);
        if (url.origin !== origin) {
          const { authorization: _drop, ...rest } = headers;
          headers = rest;
        }
        continue;
      }
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : v);
      const body = method === 'HEAD' || status === 204 || status === 304 ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
      return new Response(body, { status, statusText: res.statusMessage ?? '', headers: h });
    }
    throw new ProxyError('too many redirects');
  }) as typeof fetch;
}
