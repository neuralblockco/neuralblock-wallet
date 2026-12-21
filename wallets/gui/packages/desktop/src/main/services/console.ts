/**
 * The RPC console, as Bitcoin-Qt's: any method of the node's JSON-RPC, plus the wallet's own commands (the node has
 * no wallet; the GUI's open wallet answers them, as Bitcoin-Qt's wallet does), with Bitcoin-Qt's syntax:
 *
 *   getblockhash 12                      method, then arguments (JSON: numbers, true/false/null, "strings", [..], {..};
 *   getblock "abc…" true                 a bare word is a string)
 *   getblock(getblockhash(12), true)     calls nest, with commas
 *   getblock(getbestblockhash())[tx][0]  [key] / [index] picks from a result
 *
 * Every method runs by default (Bitcoin-Qt's console has no allowlist; a warning banner says not to type commands one
 * does not understand). Options → "restrict the console" limits it to the methods that read and change nothing.
 * Payments from the console show the same confirmation dialog as the Send screen; a locked wallet asks for its password
 * in a prompt of the console (never as a typed argument, so it is never in the history).
 */
import type { RpcCall } from '@neuralblock/gui-core';

export class ConsoleError extends Error {
  override readonly name = 'ConsoleError';
}

// ---------------------------------------------------------------- the node's methods (the node rules)

/** The node's methods with a short usage line (the node rules and the network tools). */
export const NODE_METHODS: Record<string, { usage: string; changes?: boolean }> = {
  getinfo: { usage: 'getinfo — version, network, height, connections, model' },
  getblockcount: { usage: 'getblockcount — the height of the tip' },
  getbestblockhash: { usage: 'getbestblockhash — the id of the tip' },
  getblockhash: { usage: 'getblockhash height — the id of the main-chain block at height' },
  getblock: { usage: 'getblock id [verbose] — a block (hex, or an object with verbose true)' },
  gettransaction: { usage: 'gettransaction txid [height] — a transaction of the chain or the mempool' },
  getrawmempool: { usage: 'getrawmempool — the txids in the mempool' },
  getutxos: { usage: 'getutxos lock [limit] [txid index] [lock_type] [min_amount] — unspent outputs of a lock (hex)' },
  getpeerinfo: { usage: 'getpeerinfo — the peers: address, height, ping, bytes' },
  getnetworkinfo: { usage: 'getnetworkinfo — version, connections, proxy' },
  getnettotals: { usage: 'getnettotals — bytes received and sent' },
  listbanned: { usage: 'listbanned — banned addresses and subnets' },
  setban: { usage: 'setban address add|remove [seconds] [absolute] — ban or unban', changes: true },
  clearbanned: { usage: 'clearbanned — lift every ban', changes: true },
  disconnectnode: { usage: 'disconnectnode "ip:port" | "" id — end a session', changes: true },
  getmodel: { usage: "getmodel — the tip's model: roots, profile, lanes, steps" },
  getmodelstats: { usage: "getmodelstats — the model's size and measured level" },
  askmodel: { usage: 'askmodel {"question": "…", "lane": 0} — ask the chain\'s model' },
  getreplaystats: { usage: 'getreplaystats — replay duty, cache, audits' },
  sendrawtransaction: { usage: 'sendrawtransaction hex — relay a signed transaction', changes: true },
  submitshares: { usage: 'submitshares parent [records] — miners', changes: true },
  submitblock: { usage: 'submitblock hex — miners', changes: true },
  getjob: { usage: 'getjob id — miners', changes: true },
  forgeblock: { usage: 'forgeblock — regtest fraud drill', changes: true },
};

// ---------------------------------------------------------------- the wallet's methods

export const WALLET_METHODS: Record<string, { usage: string; changes?: boolean }> = {
  getbalance: { usage: 'getbalance — spendable, pending and immature NEU of the open wallet' },
  getnewaddress: { usage: 'getnewaddress [label] — a new receiving address', changes: true },
  listaddresses: { usage: "listaddresses — the wallet's addresses with labels" },
  listunspent: { usage: "listunspent — the wallet's coins" },
  listtransactions: { usage: 'listtransactions [count] — the newest transactions (10)' },
  gettransaction: { usage: 'gettransaction txid — (the wallet\'s view first, else the node\'s)' },
  sendtoaddress: { usage: 'sendtoaddress address amount [feerate] — pay NEU (asks to confirm)', changes: true },
  sendmany: { usage: 'sendmany {"address": amount, …} [feerate] — pay several (asks to confirm)', changes: true },
  signmessage: { usage: 'signmessage address "message" — sign with a key of the wallet' },
  verifymessage: { usage: 'verifymessage address signature "message" — check a signed message' },
  validateaddress: { usage: 'validateaddress address — valid, network, type, whether the wallet holds it' },
  dumpaddress: { usage: 'dumpaddress address — the same as validateaddress' },
  walletlock: { usage: 'walletlock — lock the open wallet', changes: true },
  walletpassphrase: { usage: 'walletpassphrase — unlock the open wallet (asks for the password; never type it here)', changes: true },
  backupwallet: { usage: 'backupwallet — save the wallet\'s .neuwallet file', changes: true },
};

export const CONSOLE_COMMANDS = ['help', 'clear'];

/** Method names for completion: the node's, the wallet's, and help / clear. */
export function consoleMethods(): string[] {
  return [...new Set([...Object.keys(NODE_METHODS), ...Object.keys(WALLET_METHODS), ...CONSOLE_COMMANDS])].sort();
}

/** Whether a method may run: everything, or (restricted) the methods that change nothing. */
export function consoleAllowed(method: string, restricted: boolean): boolean {
  if (!restricted) return true;
  const m = WALLET_METHODS[method] ?? NODE_METHODS[method];
  return CONSOLE_COMMANDS.includes(method) || (m !== undefined && !m.changes);
}

export function completions(prefix: string, restricted = false): string[] {
  return consoleMethods().filter((m) => m.startsWith(prefix) && consoleAllowed(m, restricted));
}

export function helpText(method?: string): string {
  if (method) {
    const m = WALLET_METHODS[method] ?? NODE_METHODS[method];
    return m ? m.usage : `${method}: no help (it is passed to the node as it is)`;
  }
  const list = (o: Record<string, { usage: string }>) => Object.values(o).map((m) => `  ${m.usage}`).join('\n');
  return `== Node (nb-node JSON-RPC) ==\n${list(NODE_METHODS)}\n\n== Wallet (the open wallet of this app) ==\n${list(WALLET_METHODS)}\n\n== Console ==\n  help [method]\n  clear — or Ctrl+L\n\nSyntax: method arg arg …  or  method(arg, method(arg))[key]`;
}

// ---------------------------------------------------------------- the parser

export type Expr = { kind: 'lit'; value: unknown } | { kind: 'call'; name: string; args: Expr[]; index: Array<string | number> };

/** Parses a console line into a call (nested calls and [key] picks included). */
export function parseCommand(line: string): Expr & { kind: 'call' } {
  let i = 0;
  const s = line;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i]!)) i++;
  };
  const err = (m: string) => new ConsoleError(m);
  const name = (): string => {
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i));
    if (!m) throw err('a command starts with a method name, such as getinfo');
    i += m[0].length;
    return m[0].toLowerCase();
  };
  /** A balanced JSON block ([..] or {..}) or a "string", as text. */
  const balanced = (): string => {
    const start = i;
    let depth = 0;
    let quote = false;
    for (; i < s.length; i++) {
      const c = s[i]!;
      if (quote) {
        if (c === '\\') i++;
        else if (c === '"') {
          quote = false;
          if (depth === 0) {
            i++;
            return s.slice(start, i);
          }
        }
        continue;
      }
      if (c === '"') quote = true;
      else if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') {
        depth--;
        if (depth === 0) {
          i++;
          return s.slice(start, i);
        }
      }
    }
    throw err('unbalanced quotes or brackets');
  };
  const literal = (text: string): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      if (/^[[{"]/.test(text)) throw err(`not valid JSON: ${text.slice(0, 60)}`);
      return text;
    }
  };
  const indexes = (): Array<string | number> => {
    const out: Array<string | number> = [];
    while (s[i] === '[') {
      const close = s.indexOf(']', i);
      if (close < 0) throw err('unbalanced brackets');
      const key = s.slice(i + 1, close).trim().replace(/^"(.*)"$/, '$1');
      out.push(/^\d+$/.test(key) ? Number(key) : key);
      i = close + 1;
    }
    return out;
  };
  /** An argument in the nested form: a call, a JSON block or a bare word, up to , or ). */
  const arg = (inParens: boolean): Expr => {
    ws();
    const c = s[i];
    if (c === '"' || c === '[' || c === '{') return { kind: 'lit', value: literal(balanced()) };
    const m = (inParens ? /^[^,()\s]+/ : /^[^\s()]+/).exec(s.slice(i));
    if (!m) throw err('a missing argument');
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(m[0]) && s[i + m[0].length] === '(') return call();
    i += m[0].length;
    return { kind: 'lit', value: literal(m[0]) };
  };
  const call = (): Expr & { kind: 'call' } => {
    const n = name();
    const args: Expr[] = [];
    if (s[i] === '(') {
      i++;
      ws();
      if (s[i] === ')') i++;
      else {
        for (;;) {
          args.push(arg(true));
          ws();
          if (s[i] === ',') {
            i++;
            continue;
          }
          if (s[i] === ')') {
            i++;
            break;
          }
          throw err('expected , or ) in the arguments');
        }
      }
      return { kind: 'call', name: n, args, index: indexes() };
    }
    return { kind: 'call', name: n, args, index: [] };
  };
  ws();
  const top = call();
  // Space-separated arguments after a bare method name (Bitcoin-Qt's usual form).
  ws();
  if (top.args.length === 0 && top.index.length === 0) {
    while (i < s.length) {
      top.args.push(arg(false));
      ws();
    }
  }
  if (i < s.length) throw err(`unexpected text: ${s.slice(i, i + 40)}`);
  return top;
}

/** The old form, kept for callers that need only the method and the evaluated literal arguments. */
export function parseConsoleLine(line: string): { method: string; params: unknown[] } {
  const c = parseCommand(line);
  if (c.args.some((a) => a.kind === 'call')) throw new ConsoleError('nested calls need the console');
  return { method: c.name, params: c.args.map((a) => (a as { value: unknown }).value) };
}

// ---------------------------------------------------------------- running

export interface ConsoleContext {
  /** The node's RPC (throws when no node runs). */
  rpc(): RpcCall;
  /** A wallet command for the open wallet (throws ConsoleNeedsUnlock when it is locked and must not be). */
  wallet?(method: string, params: unknown[]): Promise<unknown>;
  restricted: boolean;
}

/** Thrown by a wallet command that needs the wallet unlocked: the console asks for the password, then retries. */
export class ConsoleNeedsUnlock extends Error {
  override readonly name = 'ConsoleNeedsUnlock';
}

export async function evaluate(e: Expr, ctx: ConsoleContext): Promise<unknown> {
  if (e.kind === 'lit') return e.value;
  const params: unknown[] = [];
  for (const a of e.args) params.push(await evaluate(a, ctx));
  if (!consoleAllowed(e.name, ctx.restricted)) {
    throw new ConsoleError(`${e.name} is not allowed: the console is restricted to methods that change nothing (Options)`);
  }
  let r: unknown;
  if (e.name === 'help') r = helpText(typeof params[0] === 'string' ? params[0] : undefined);
  else if (WALLET_METHODS[e.name] && ctx.wallet) r = await ctx.wallet(e.name, params);
  else if (WALLET_METHODS[e.name] && !NODE_METHODS[e.name]) throw new ConsoleError(`${e.name} needs an open wallet`);
  else r = await ctx.rpc()(e.name, params, e.name === 'askmodel' ? 900_000 : 60_000);
  for (const k of e.index) {
    if (r === null || typeof r !== 'object') throw new ConsoleError(`cannot pick [${k}] from ${JSON.stringify(r)}`);
    r = (r as Record<string | number, unknown>)[k];
    if (r === undefined) throw new ConsoleError(`no [${k}] in the result`);
  }
  return r;
}
