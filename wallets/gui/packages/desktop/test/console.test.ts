/** The RPC console answers every outcome with text (never an exception the screen could fail on). */
import { describe, expect, it } from 'vitest';
import { RpcError, type RpcCall } from '@neuralblock/gui-core';
import { consoleAnswer, consoleText } from '../src/main/services/nodeTools';
import { ConsoleNeedsUnlock, evaluate, parseCommand } from '../src/main/services/console';

const node = (f: (method: string) => unknown): (() => RpcCall) => () => (async (method: string) => f(method)) as RpcCall;

describe('RPC console', () => {
  it('getinfo with no node: "node not running"', async () => {
    const a = await consoleAnswer(() => {
      throw new Error('no node is running');
    }, 'getinfo', false);
    expect(a).toEqual({ error: true, text: expect.stringContaining('node not running') });
  });

  it('getinfo against a stopped node: the transport error, as text', async () => {
    const a = await consoleAnswer(node(() => {
      throw new RpcError(-1, 'the node does not answer (fetch failed)');
    }), 'getinfo', false);
    expect(a).toEqual({ error: true, text: 'error code: -1\nerror message:\nthe node does not answer (fetch failed)' });
  });

  it('an RPC error: its code and message, as Bitcoin-Qt prints them', async () => {
    const a = await consoleAnswer(node(() => {
      throw new RpcError(-32601, 'method not found: getinfo');
    }), 'getinfo', false);
    expect(a.text).toBe('error code: -32601\nerror message:\nmethod not found: getinfo');
  });

  it('any result shape is text: objects, null, a missing result, big numbers', async () => {
    expect((await consoleAnswer(node(() => ({ blocks: 12 })), 'getinfo', false)).text).toBe('{\n  "blocks": 12\n}');
    expect((await consoleAnswer(node(() => undefined), 'getinfo', false)).text).toBe('null');
    expect(consoleText(null)).toBe('null');
    expect(consoleText(10n)).toBe('"10"');
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(consoleText(circular)).toBe('[object Object]');
  });

  it('a refused method (restricted console) is an error line, not an exception', async () => {
    const a = await consoleAnswer(node(() => 1), 'sendrawtransaction 00', true);
    expect(a).toEqual({ error: true, text: expect.stringContaining('restricted') });
  });

  it('parses Bitcoin-Qt syntax: nesting, commas, quotes, [key] picks', async () => {
    expect(parseCommand('getblock(getblockhash(12), true)')).toEqual({
      kind: 'call',
      name: 'getblock',
      index: [],
      args: [{ kind: 'call', name: 'getblockhash', args: [{ kind: 'lit', value: 12 }], index: [] }, { kind: 'lit', value: true }],
    });
    expect(parseCommand('signmessage rneu1qabc "hello, world (1)"').args.map((x) => (x as { value: unknown }).value)).toEqual(['rneu1qabc', 'hello, world (1)']);
    expect(parseCommand('getblock(getbestblockhash())[tx][0]').index).toEqual(['tx', 0]);
    expect(parseCommand('sendmany {"rneu1qa": 1.5, "rneu1qb": 2}').args[0]).toEqual({ kind: 'lit', value: { rneu1qa: 1.5, rneu1qb: 2 } });
    expect(() => parseCommand('getblock(1')).toThrow();
    expect(() => parseCommand('getblock [1')).toThrow(/unbalanced/);
    const seen: Array<[string, unknown[]]> = [];
    const ctx = {
      rpc: () => (async (m: string, p: unknown[] = []) => (seen.push([m, p]), m === 'getbestblockhash' ? 'aa' : { tx: ['t0', 't1'] })) as RpcCall,
      restricted: false,
    };
    expect(await evaluate(parseCommand('getblock(getbestblockhash(), true)[tx][1]'), ctx)).toBe('t1');
    expect(seen).toEqual([['getbestblockhash', []], ['getblock', ['aa', true]]]);
  });

  it('wallet commands go to the wallet, node methods to the node', async () => {
    const wallet = async (m: string, p: unknown[]) => ({ wallet: m, p });
    const a = await consoleAnswer(node((m) => ({ node: m })), 'getbalance', false, wallet);
    expect(JSON.parse(a.text)).toEqual({ wallet: 'getbalance', p: [] });
    const b = await consoleAnswer(node((m) => ({ node: m })), 'getblockcount', false, wallet);
    expect(JSON.parse(b.text)).toEqual({ node: 'getblockcount' });
    const c = await consoleAnswer(node(() => 1), 'walletpassphrase', false, async () => {
      throw new ConsoleNeedsUnlock('enter the password');
    });
    expect(c).toEqual({ error: true, action: 'unlock', text: 'enter the password' });
  });
});
