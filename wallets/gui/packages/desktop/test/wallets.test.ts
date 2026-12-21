/**
 * Single-key wallets end to end against a fake node RPC: phrase creation and verification, restore
 * from words, the index and balances (with maturity), coin control, sending through
 * sendrawtransaction, signed messages, backups; and the RPC console allowlist.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, fromHex, toHex, type Core } from '@neuralblock/core';
import type { RpcBlock, RpcCall, RpcTx } from '@neuralblock/gui-core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { FileStore } from '../src/main/services/fileStore';
import { WalletsService } from '../src/main/services/wallets';
import { completions, consoleAllowed, parseConsoleLine, runConsole } from '../src/main/services/nodeTools';
import { walletCommand } from '../src/main/services/walletConsole';
import { sealPreReleaseWallet } from '../../core/src/__tests__/pre-release-fixture';
import { preReleaseKeySeed } from '@neuralblock/gui-core';

const core = await loadCoreFromFile();
const CHAIN_ID = '42'.repeat(32);
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A node that keeps blocks of RPC-shaped transactions and accepts spends into its mempool. */
class FakeNode {
  blocks: RpcBlock[] = [];
  mempool: RpcTx[] = [];
  sent: string[] = [];
  private n = 0;
  constructor(
    private readonly core: Core,
    height: number,
  ) {
    for (let i = 0; i <= height; i++) this.mine([]);
  }
  mine(txs: RpcTx[]): void {
    const h = this.blocks.length;
    const hash = (h + 1).toString(16).padStart(64, '0');
    this.blocks.push({ hash, height: h, mainchain: true, parent: h ? this.blocks[h - 1]!.hash : '00'.repeat(32), time: 1_800_000_000 + h * 600, tx: txs });
  }
  pay(lock: string, amount: number, coinbase = false): RpcTx {
    const tx: RpcTx = { txid: (0xabc000 + ++this.n).toString(16).padStart(64, '0'), coinbase, size: 200, inputs: [], outputs: [{ index: 0, amount, locktype: 3, lock }] };
    this.mine([tx]);
    return tx;
  }
  calls = 0;
  rpc: RpcCall = async <T>(method: string, params: unknown[] = []): Promise<T> => {
    this.calls++;
    const r = (v: unknown) => v as T;
    switch (method) {
      case 'getinfo':
        return r({ network: 'regtest', chainid: CHAIN_ID, blocks: this.blocks.length - 1, connections: 1 });
      case 'getblockcount':
        return r(this.blocks.length - 1);
      case 'getblockhash':
        return r(this.blocks[params[0] as number]!.hash);
      case 'getblock':
        return r(this.blocks.find((b) => b.hash === params[0]));
      case 'getrawmempool':
        return r(this.mempool.map((t) => t.txid));
      case 'gettransaction':
        return r(this.mempool.find((t) => t.txid === params[0]));
      case 'sendrawtransaction': {
        const bytes = fromHex(params[0] as string);
        const d = this.core.decodeTx(bytes);
        const txid = toHex(this.core.txid(bytes));
        // The chain's own check of every witness (the spent outputs are looked up in the blocks).
        d.inputs.forEach((input, i) => {
          const prevId = toHex(input.txid);
          const prev = this.blocks.flatMap((b) => b.tx).find((t) => t.txid === prevId)!.outputs[input.index]!;
          this.core.checkWitness(bytes, fromHex(CHAIN_ID), i, { amount: BigInt(prev.amount), lockType: prev.locktype, lockData: fromHex(prev.lock) });
        });
        this.mempool.push({
          txid,
          coinbase: false,
          size: bytes.length,
          inputs: d.inputs.map((i) => ({ txid: toHex(i.txid), index: i.index })),
          outputs: d.outputs.map((o, index) => ({ index, amount: Number(o.amount), locktype: o.lockType, lock: toHex(o.lockData) })),
        });
        this.sent.push(txid);
        return r(txid);
      }
      default:
        throw new Error(`method not found: ${method}`);
    }
  };
}

function service(node: FakeNode, dir?: string): WalletsService {
  const d = dir ?? mkdtempSync(join(tmpdir(), 'nbg-w-'));
  dirs.push(d);
  return new WalletsService(new FileStore(d), async () => core, () => node.rpc, { kdf: { memoryKiB: 8192, passes: 1, lanes: 1 }, allowTestKdf: true });
}

/** the wallet rules: written by the Rust reference. */
const VECTORS = JSON.parse(readFileSync(resolve(__dirname, '../../../../../vectors/wallet/wallet-vectors.json'), 'utf8')) as {
  container: { password: string; file: string; payload: string; addresses: string[] };
  derivation: Array<{ phrase: string; passphrase: string; keys: Array<{ network: string; chain: number; index: number; address: string }> }>;
};

async function syncAll(w: WalletsService, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) if ((await w.sync(id)).atTip) return;
}

describe('wallets', () => {
  it('creates a wallet with a phrase, verifies the words, receives, and sends with coin control', async () => {
    const node = new FakeNode(core, 10);
    const w = service(node);
    const { id, phrase } = await w.createWithPhrase('Main', 'pw', 'regtest');
    expect(phrase.split(' ')).toHaveLength(24);
    expect((await w.list())[0]).toMatchObject({ id, hasPhrase: true, phraseVerified: false, unlocked: true, keystoreFinal: true });
    const words = phrase.split(' ');
    expect(await w.verifyPhrase(id, { 1: words[0]!, 5: 'wrong', 9: words[8]! })).toBe(false);
    expect(await w.verifyPhrase(id, { 1: words[0]!, 5: words[4]!, 9: words[8]! })).toBe(true);
    // Later checks use the words of the entropy stored in the file (unlocked); locked, they ask for the password.
    expect(await w.verifyPhrase(id, { 1: words[0]!, 5: words[4]!, 9: words[8]! })).toBe(true);

    const a1 = await w.newAddress(id, 'Rent');
    const lock = toHex(core.lockOfAddress('regtest', a1).lockData);
    node.pay(lock, 500_000_000);
    node.pay(lock, 200_000_000);
    node.pay(lock, 900_000_000, true); // a coinbase: immature for 200 blocks
    await syncAll(w, id);
    expect(await w.balances(id)).toMatchObject({ spendable: '700000000', immature: '900000000', pending: '0', synced: true });
    const rows = await w.transactions(id);
    expect(rows).toHaveLength(3);
    expect(rows[2]!.mine[0]).toMatchObject({ address: a1, label: 'Rent' });

    const coins = await w.coins(id);
    const small = coins.find((c) => c.amount === '200000000')!;
    const to = core.address('regtest', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(new Uint8Array(32).fill(7)).lockData });
    const plan = await w.plan(id, { recipients: [{ address: to, amount: 100_000_000n }], feePerByte: 1n, selected: [`${small.txid}:${small.vout}`] });
    expect(plan.inputs.map((c) => c.txid)).toEqual([small.txid]);
    let shown = 0;
    const txid = await w.send(id, { recipients: [{ address: to, amount: 100_000_000n }], feePerByte: 1n, selected: [`${small.txid}:${small.vout}`] }, async () => (shown++, true));
    expect(shown).toBe(1);
    expect(node.sent).toEqual([txid]);
    await w.sync(id);
    const b = await w.balances(id);
    expect(BigInt(b.spendable)).toBe(500_000_000n);
    expect(BigInt(b.pending)).toBe(100_000_000n - BigInt(plan.fee));
    expect((await w.transactions(id))[0]!.height).toBeUndefined();
    // A refusal in the dialog sends nothing.
    await expect(w.send(id, { recipients: [{ address: to, amount: 1_000_000n }], feePerByte: 1n }, async () => false)).rejects.toThrow(/not sent/);
    expect(node.sent).toHaveLength(1);
  });

  it('restores the same keys from the words and finds the history', async () => {
    const node = new FakeNode(core, 3);
    const w = service(node);
    const { id, phrase } = await w.createWithPhrase('A', 'pw', 'regtest');
    const addr = await w.newAddress(id, '');
    node.pay(toHex(core.lockOfAddress('regtest', addr).lockData), 123_456_789);
    const w2 = service(node);
    const id2 = await w2.restore({ label: 'B', password: 'pw2', network: 'regtest', phrase, passphrase: '', birthHeight: 0 });
    await syncAll(w2, id2);
    expect((await w2.balances(id2)).spendable).toBe('123456789');
    // Another passphrase is another wallet.
    const id3 = await w2.restore({ label: 'C', password: 'pw', network: 'regtest', phrase, passphrase: 'other', birthHeight: 0 });
    await syncAll(w2, id3);
    expect((await w2.balances(id3)).spendable).toBe('0');
    await expect(w2.restore({ label: 'D', password: 'pw', network: 'regtest', phrase: 'not a phrase at all', passphrase: '', birthHeight: 0 })).rejects.toThrow(/24-word/);
  });

  it('locks, unlocks, changes the password, signs messages and backs up', async () => {
    const node = new FakeNode(core, 2);
    const w = service(node);
    const { id } = await w.createWithPhrase('M', 'pw', 'regtest');
    const addr = await w.newAddress(id, 'Me');
    const sig = await w.signMessage(id, addr, 'hello');
    expect(await w.verifyMessage('regtest', addr, 'hello', sig)).toBe(true);
    expect(await w.verifyMessage('regtest', addr, 'hullo', sig)).toBe(false);
    w.lock(id);
    await expect(w.signMessage(id, addr, 'x')).rejects.toThrow(/unlock/);
    await expect(w.unlock(id, 'bad')).rejects.toThrow(/wrong password/);
    await w.changePassword(id, 'pw', 'new');
    await expect(w.unlock(id, 'pw')).rejects.toThrow();
    await w.unlock(id, 'new');
    const backup = await w.backupText(id);
    expect(backup).not.toContain('"master"');
    const w2 = service(node);
    const id2 = await w2.importBackup(backup);
    await w2.unlock(id2, 'new');
    expect((await w2.addresses(id2)).find((a) => a.address === addr)?.label).toBe('Me');
    await w2.saveContact(id2, addr, 'Self');
    expect(await w2.addressBook(id2)).toEqual([{ address: addr, label: 'Self' }]);
  });

  it('refuses a node of another network', async () => {
    const node = new FakeNode(core, 2);
    const w = service(node);
    const { id } = await w.importKeyLine({ label: 'K', password: 'pw', network: 'testnet', keyLine: 'mldsa65:' + '05'.repeat(32) }).then((x) => ({ id: x }));
    await expect(w.sync(id)).rejects.toThrow(/runs regtest/);
  });
});

describe('.neuwallet v1 (the shared keystore)', () => {
  it('opens the file the Rust reference wrote, with every member and the same addresses', async () => {
    const node = new FakeNode(core, 1);
    const w = service(node);
    const c = VECTORS.container;
    const id = await w.importBackup(c.file);
    await w.unlock(id, c.password);
    const expected = JSON.parse(c.payload);
    expect(w.payloadOf(id)).toEqual(expected);
    expect((await w.addresses(id)).map((a) => a.address)).toEqual(c.addresses);
    expect((await w.list())[0]).toMatchObject({ label: expected.wallet.name, network: 'testnet' });
  });

  it('writes files that core-js reopens to the same payload, extra included', async () => {
    const node = new FakeNode(core, 1);
    const w = service(node);
    const c = VECTORS.container;
    const id = await w.importBackup(c.file);
    await w.unlock(id, c.password);
    const a = (await w.addresses(id))[0]!.address;
    await w.setLabel(id, a, 'Renamed here');
    const text = await w.backupText(id);
    const reread = core.openWallet(text, c.password, { allowTestKdf: true });
    expect(reread).toEqual(w.payloadOf(id));
    const original = JSON.parse(c.payload);
    expect(reread.extra).toEqual(original.extra);
    expect(reread.multisig).toEqual(original.multisig);
    expect(reread.pending).toEqual(original.pending);
    expect(reread.settings).toEqual(original.settings);
    expect(reread.labels[a]).toBe('Renamed here');
    // The GUI's own data goes in extra under desktop.… and comes back.
    const { id: id2, phrase } = await w.createWithPhrase('Mine', 'pw', 'regtest');
    const words = phrase.split(' ');
    await w.verifyPhrase(id2, { 2: words[1]!, 7: words[6]!, 20: words[19]! });
    const mine = core.openWallet(await w.backupText(id2), 'pw', { allowTestKdf: true });
    expect(mine.extra['desktop.phrase_verified']).toBe(true);
    expect(mine.hd?.entropy).toBe(toHex(core.checkPhrase(phrase)));
  });

  it('restores the vectors\' addresses from their words', async () => {
    const node = new FakeNode(core, 1);
    const w = service(node);
    for (const v of VECTORS.derivation) {
      for (const network of ['testnet', 'regtest'] as const) {
        const id = await w.restore({ label: 'V', password: 'pw', network, phrase: v.phrase, passphrase: v.passphrase, birthHeight: 0 });
        const mine = await w.addresses(id);
        for (const k of v.keys.filter((x) => x.network === network)) {
          expect(mine.find((a) => a.index === k.index && a.change === (k.chain === 1))?.address).toBe(k.address);
        }
      }
    }
  });

  it('imports key lines and refuses a wrong password for an encrypted file', async () => {
    const node = new FakeNode(core, 1);
    const w = service(node);
    const line = `mldsa65:${'05'.repeat(32)}`;
    const info = await w.detect(`${line}\n`);
    expect(info).toMatchObject({ format: 'key-lines', needsNewPassword: true });
    const id = await w.importBackup(`${line}\n`, { network: 'regtest', newPassword: 'pw', label: 'Lines' });
    expect((await w.addresses(id))[0]!.address).toBe(core.address('regtest', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(fromHex('05'.repeat(32))).lockData }));
    const id2 = await w.importBackup(VECTORS.container.file);
    await expect(w.unlock(id2, 'not it')).rejects.toThrow(/wrong password/);
  });
});

describe('pre-release wallets', () => {
  it('converts a pre-release wallet to v1 with the same addresses, labels and contacts, and keeps the old file', async () => {
    const node = new FakeNode(core, 1);
    const d = mkdtempSync(join(tmpdir(), 'nbg-pre-'));
    const store = new FileStore(d);
    const master = new Uint8Array(32).fill(0x2a);
    const imported = new Uint8Array(32).fill(0x07);
    const lock = (seed: Uint8Array) => toHex(core.keyFromSeed(seed).lockData);
    const address = (l: string) => core.address('regtest', { lockType: LOCK_MLDSA65, lockData: fromHex(l) });
    const keys = [0, 1, 2].map((i) => ({ index: i, lock: lock(preReleaseKeySeed(master, i)), label: i === 1 ? 'Rent' : '', ...(i === 2 ? { change: true } : {}) }));
    keys.push({ index: null as unknown as number, lock: lock(imported), label: 'Old key' });
    const id = '04524f3fba3a5ed3';
    const vault = await sealPreReleaseWallet({ master, imported: [imported] }, { network: 'regtest', password: 'pw' });
    const contact = address(lock(new Uint8Array(32).fill(9)));
    await store.writeJson(`${id}.neuwallet`, vault);
    await store.writeJson(`${id}.meta.json`, {
      version: 1, id, label: 'Old', network: 'regtest', keystore: 'provisional-0', createdAt: vault.createdAt, birthHeight: 0, hasPhrase: true, phraseVerified: true,
      keys, nextIndex: 3, imported: [lock(imported)], addressBook: [{ address: contact, label: 'Bob' }], seen: [],
    });
    const before = keys.map((k) => address(k.lock));
    const w = service(node, d);
    expect((await w.list())[0]).toMatchObject({ id, preRelease: true });
    await w.unlock(id, 'pw');
    expect((await w.addresses(id)).map((a) => a.address)).toEqual(before);
    expect((await w.addresses(id)).find((a) => a.address === before[1])?.label).toBe('Rent');
    expect(await w.addressBook(id)).toEqual([{ address: contact, label: 'Bob' }]);
    expect((await w.list())[0]).toMatchObject({ id, keystoreFinal: true, convertedNotice: true, hasPhrase: false });
    expect(existsSync(join(d, `${id}.pre-v1.neuwallet`))).toBe(true);
    expect(JSON.parse(readFileSync(join(d, `${id}.pre-v1.neuwallet`), 'utf8')).kind).toBe('nb-gui-wallet');
    // The new file is v1, opens in core-js, and the keys sign.
    const v1 = core.openWallet(await w.backupText(id), 'pw', { allowTestKdf: true });
    expect(v1.imported).toHaveLength(4);
    expect(v1.extra['desktop.converted_from']).toBe('provisional-0');
    const sig = await w.signMessage(id, before[0]!, 'still mine');
    expect(await w.verifyMessage('regtest', before[0]!, 'still mine', sig)).toBe(true);
    await w.dismissNotice(id);
    expect((await w.list())[0]!.convertedNotice).toBeUndefined();
    // A wrong password converts nothing.
    const d2 = mkdtempSync(join(tmpdir(), 'nbg-pre-'));
    await new FileStore(d2).writeJson(`${id}.neuwallet`, vault);
    await new FileStore(d2).writeJson(`${id}.meta.json`, { version: 1, id, label: 'Old', network: 'regtest', keystore: 'provisional-0', createdAt: vault.createdAt, birthHeight: 0, hasPhrase: true, phraseVerified: true, keys, nextIndex: 3, imported: [lock(imported)], addressBook: [], seen: [] });
    const w2 = service(node, d2);
    await expect(w2.unlock(id, 'nope')).rejects.toThrow(/wrong password/);
    expect(existsSync(join(d2, `${id}.pre-v1.neuwallet`))).toBe(false);
  });

  it('imports a pre-release backup and converts it at the first unlock', async () => {
    const node = new FakeNode(core, 1);
    const master = new Uint8Array(32).fill(0x31);
    const vault = await sealPreReleaseWallet({ master, imported: [] }, { network: 'regtest', password: 'pw' });
    const w = service(node);
    const id = await w.importBackup(JSON.stringify({ vault, meta: undefined }));
    await w.unlock(id, 'pw');
    const first = core.address('regtest', { lockType: LOCK_MLDSA65, lockData: core.keyFromSeed(preReleaseKeySeed(master, 0)).lockData });
    expect((await w.addresses(id))[0]!.address).toBe(first);
    expect((await w.addresses(id))).toHaveLength(20);
  });
});

describe('the chain index and keys learned later', () => {
  it('scans again when keys are learned after the index ran (an imported file synced before its first unlock)', async () => {
    const node = new FakeNode(core, 2);
    const w = service(node);
    const { id } = await w.createWithPhrase('Src', 'pw', 'regtest');
    const addr = await w.newAddress(id, '');
    node.pay(toHex(core.lockOfAddress('regtest', addr).lockData), 777_000_000, true);
    for (let i = 0; i < 5; i++) node.mine([]);
    const file = await w.backupText(id);
    const w2 = service(node);
    const id2 = await w2.importBackup(file);
    await syncAll(w2, id2); // no keys known yet: the index reaches the tip finding nothing
    expect((await w2.balances(id2)).immature).toBe('0');
    await w2.unlock(id2, 'pw');
    await syncAll(w2, id2);
    expect((await w2.balances(id2)).immature).toBe('777000000');
    // A new address does not make the next sync scan the chain again.
    const before = node.calls;
    await w2.newAddress(id2, 'fresh');
    await syncAll(w2, id2);
    expect(node.calls - before).toBeLessThan(20);
  });
});

describe('the console\'s wallet commands', () => {
  it('getbalance, getnewaddress, sendtoaddress (confirmed), signmessage / verifymessage, validateaddress, walletlock', async () => {
    const node = new FakeNode(core, 3);
    const w = service(node);
    const { id } = await w.createWithPhrase('C', 'pw', 'regtest');
    let confirmed = 0;
    const deps = { wallets: w, core: async () => core, confirmSend: async () => (confirmed++, true), backup: async () => '/x/C-regtest.neuwallet' };
    const run = (m: string, p: unknown[] = []) => walletCommand(deps, id, m, p);
    const addr = (await run('getnewaddress', ['console'])) as string;
    node.pay(toHex(core.lockOfAddress('regtest', addr).lockData), 300_000_000);
    await syncAll(w, id);
    expect(await run('getbalance')).toMatchObject({ spendable: '3', pending: '0', immature: '0' });
    const to = (await run('getnewaddress', ['self'])) as string;
    const txid = (await run('sendtoaddress', [to, 1.25, 2])) as string;
    expect(confirmed).toBe(1);
    expect(node.sent).toEqual([txid]);
    node.mine(node.mempool.splice(0));
    await syncAll(w, id);
    const t = (await run('gettransaction', [txid])) as { confirmations: number };
    expect(t.confirmations).toBe(1);
    expect((await run('listtransactions', [5])) as unknown[]).toHaveLength(2);
    expect(((await run('listunspent')) as Array<{ amount: string }>).map((c) => c.amount).sort()).toContain('1.25');
    const sig = (await run('signmessage', [addr, 'hi'])) as string;
    expect(await run('verifymessage', [addr, sig, 'hi'])).toBe(true);
    expect(await run('verifymessage', [addr, sig, 'ho'])).toBe(false);
    expect(await run('validateaddress', [addr])).toMatchObject({ isvalid: true, ismine: true, network: 'regtest', label: 'console' });
    expect(await run('validateaddress', ['nope'])).toEqual({ isvalid: false, address: 'nope' });
    await run('walletlock');
    await expect(run('sendtoaddress', [to, 1])).rejects.toThrow(/locked/);
    await expect(run('walletpassphrase', ['pw'])).rejects.toThrow(/no argument/);
    await expect(run('walletpassphrase')).rejects.toMatchObject({ name: 'ConsoleNeedsUnlock' });
    expect(await run('backupwallet')).toBe('saved C-regtest.neuwallet');
  });
});

describe('RPC console', () => {
  it('parses commands with JSON and bare arguments', () => {
    expect(parseConsoleLine('getblockhash 12')).toEqual({ method: 'getblockhash', params: [12] });
    expect(parseConsoleLine('getblock abc true')).toEqual({ method: 'getblock', params: ['abc', true] });
    expect(parseConsoleLine('askmodel {"question": "what is NEU?", "lane": 0}')).toEqual({ method: 'askmodel', params: [{ question: 'what is NEU?', lane: 0 }] });
    expect(() => parseConsoleLine('getblock "abc')).toThrow(/unbalanced/);
    expect(() => parseConsoleLine('  ')).toThrow();
  });

  it('allows every method, or (restricted) those that change nothing', async () => {
    expect(consoleAllowed('getinfo', false)).toBe(true);
    expect(consoleAllowed('sendrawtransaction', false)).toBe(true);
    expect(consoleAllowed('sendrawtransaction', true)).toBe(false);
    expect(consoleAllowed('getbalance', true)).toBe(true);
    expect(consoleAllowed('sendtoaddress', true)).toBe(false);
    expect(completions('getb', false)).toEqual(['getbalance', 'getbestblockhash', 'getblock', 'getblockcount', 'getblockhash']);
    expect(completions('send', true)).toEqual([]);
    const calls: string[] = [];
    const rpc = (async (m: string) => (calls.push(m), { ok: true })) as RpcCall;
    await expect(runConsole(rpc, 'getinfo')).resolves.toEqual({ ok: true });
    await expect(runConsole(rpc, 'submitblock 00', true)).rejects.toThrow(/restricted/);
    await expect(runConsole(rpc, 'submitblock 00')).resolves.toEqual({ ok: true });
    expect(calls).toEqual(['getinfo', 'submitblock']);
    expect(String(await runConsole(rpc, 'help'))).toMatch(/== Wallet/);
  });
});
