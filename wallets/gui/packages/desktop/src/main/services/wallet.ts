// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The treasury's money: balance and history from the NEU chain API, and proposals (the CLI's
 * pending-spend files) from creation to broadcast.
 *
 * Safety rules, the CLI's and the desktop's:
 * - the chain id is pinned per treasury at the first contact with the chain API; a different one
 *   later stops everything (a wrong or hostile API cannot make members sign for another chain);
 * - a pending file is checked before anything is shown or signed: the pinned chain id, this
 *   treasury's multisig, every input an output of its type-4 lock, outputs not above inputs, known
 *   lock types, the signed size within `MAX_TX_BYTES`;
 * - signing shows the inputs, outputs and fee in a native dialog the renderer cannot draw over;
 * - signatures that do not verify are never counted or used.
 */
import { fromHex, toHex, type Core } from '@neuralblock/core';
import {
  ChainApiError,
  balances,
  buildProposal,
  createChainClient,
  descriptorAddress,
  finishPending,
  formatAmount,
  genesisChainId,
  isMature,
  mergePending,
  parseAmount,
  parsePending,
  proposalId,
  serializePending,
  signPending,
  signedCount,
  summarizePending,
  treasuryId as treasuryIdOf,
  type ChainClient,
  type Descriptor,
  type Pending,
  type PendingSummary,
  type TreasuryUtxo,
} from '@neuralblock/gui-core';
import { fileName } from '../../shared/fileKinds';
import { IpcError, type HistoryRow, type NetworkName, type PaymentInput, type ProposalView, type WalletView } from '../../shared/ipc';
import type { ProposalRecord, ProposalStore } from './proposalStore';
import type { SessionService } from './session';
import type { SettingsService } from './settings';
import type { TreasuryRecord, TreasuryStore } from './treasuryStore';
import type { UnlockedSigner } from './vaultStore';

/** The text of the native confirmation shown before a signature: everything the signature commits to. */
export function approvalText(treasuryName: string, s: PendingSummary, network: NetworkName): { message: string; detail: string } {
  const lines = [
    `Treasury: ${treasuryName} (${s.multisig.m}-of-${s.multisig.n}, ${network})`,
    `Address: ${s.multisig.address}`,
    '',
    'Spends:',
    ...s.inputs.map((i) => `  ${formatAmount(i.amount)} NEU  (${i.txid}:${i.index})`),
    '',
    'Pays:',
    ...s.outputs.map((o) => `  ${formatAmount(o.amount)} NEU to ${o.address}${o.change ? '  (change, back to this treasury)' : ''}`),
    '',
    `Fee: ${formatAmount(s.fee)} NEU (${s.feePerByte} base units per byte, ${s.signedBytes} bytes signed)`,
    `Transaction id: ${s.txid}`,
    `Signatures so far: ${s.signed} of ${s.multisig.m}`,
  ];
  // The relay floor is 1 base unit per byte; the wallet's own proposals pay at most the flat 0.0001 NEU or a few per byte.
  if (s.feePerByte > 50n) lines.unshift(`WARNING: the fee is ${s.feePerByte} base units per byte, ${s.feePerByte} times the relay minimum. Check it before signing.`, '');
  const external = s.outputs.filter((o) => !o.change).reduce((a, o) => a + o.amount, 0n);
  return { message: `Sign a payment of ${formatAmount(external)} NEU from "${treasuryName}"?`, detail: lines.join('\n') };
}

function viewOf(r: ProposalRecord, s: PendingSummary, myIndex: number | undefined): ProposalView {
  const v: ProposalView = {
    id: r.id,
    treasuryId: r.treasuryId,
    status: r.status,
    createdAt: r.createdAt,
    txid: s.txid,
    inputs: s.inputs.map((i) => ({ txid: i.txid, index: i.index, amount: i.amount.toString(), address: i.address })),
    outputs: s.outputs.map((o) => ({ address: o.address, amount: o.amount.toString(), change: o.change })),
    fee: s.fee.toString(),
    signedBytes: s.signedBytes,
    feePerByte: s.feePerByte.toString(),
    m: s.multisig.m,
    n: s.multisig.n,
    signed: s.signed,
    signers: s.signers,
  };
  if (myIndex !== undefined) v.signedByMe = s.signers.includes(myIndex);
  if (r.broadcastTxid) v.broadcastTxid = r.broadcastTxid;
  if (r.note) v.note = r.note;
  return v;
}

export class WalletService {
  private clients = new Map<string, ChainClient>();

  constructor(
    private readonly core: () => Promise<Core>,
    private readonly settings: SettingsService,
    private readonly treasuries: TreasuryStore,
    private readonly proposals: ProposalStore,
    private readonly session: SessionService,
    /** Test hook: the fetch the chain clients use. */
    private readonly fetchImpl?: typeof fetch,
    /** The wallet's own node, when it answers on `network` (preferred over chain API URLs). */
    private readonly nodeClient?: (network: NetworkName) => Promise<ChainClient | null>,
    /**
     * A key of an unlocked `.neuwallet` wallet that is one of the treasury's keys (the CLI and the web wallet keep a
     * member key in the wallet file itself), used when no separate signer is unlocked for it.
     */
    private readonly walletMember?: (r: TreasuryRecord, d: Descriptor) => { index: number; seed: Uint8Array } | null,
  ) {}

  async client(network: NetworkName): Promise<ChainClient> {
    const viaNode = await this.nodeClient?.(network);
    if (viaNode) return viaNode;
    const urls = (await this.settings.get()).apiUrls[network];
    if (!urls.length) throw new IpcError('no-api', `the wallet's node is not on ${network} and no chain API URL is set for it: add one under Chain API`);
    const key = `${network}|${urls.join(',')}`;
    let c = this.clients.get(key);
    if (!c) {
      const core = await this.core();
      c = createChainClient(network, {
        origins: urls,
        txidOf: (h) => toHex(core.txid(fromHex(h))),
        ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}),
      });
      this.clients.set(key, c);
    }
    return c;
  }

  /** The chain id for the treasury: pinned at first contact, checked at every later one. */
  async chainId(r: TreasuryRecord): Promise<Uint8Array> {
    // A network with a fixed genesis id: a treasury pinned to anything else (on first use, before the
    // id was fixed) is stopped; the chain client already refuses APIs that report another id.
    const fixed = genesisChainId(r.network);
    if (fixed && r.chainId && r.chainId !== fixed) {
      throw new IpcError('chain-id-changed', `this treasury was pinned to chain id ${r.chainId}, but ${r.network}'s chain id is ${fixed}`);
    }
    const c = await this.client(r.network);
    const reported = await c.chainId();
    if (!r.chainId) {
      r.chainId = reported;
      await this.treasuries.put(r);
    } else if (r.chainId !== reported) {
      throw new IpcError(
        'chain-id-changed',
        `the chain API reports chain id ${reported}, but this treasury was pinned to ${r.chainId}. Check the chain API URLs in Settings; nothing will be signed or sent until they agree.`,
      );
    }
    return fromHex(r.chainId);
  }

  private async load(treasuryId: string): Promise<{ r: TreasuryRecord; d: Descriptor; core: Core; address: string }> {
    const core = await this.core();
    const r = await this.treasuries.get(treasuryId);
    const d = this.treasuries.descriptorOf(r);
    return { r, d, core, address: descriptorAddress(core, d, r.network) };
  }

  private async utxos(c: ChainClient, address: string): Promise<TreasuryUtxo[]> {
    return (await c.utxos(address)).map((u) => {
      const t: TreasuryUtxo = { txid: u.txid, vout: u.vout, amount: u.value, confirmed: u.status.confirmed, coinbase: u.coinbase };
      if (u.status.blockHeight !== undefined) t.height = u.status.blockHeight;
      return t;
    });
  }

  async refresh(treasuryId: string): Promise<WalletView> {
    const { r, address } = await this.load(treasuryId);
    const c = await this.client(r.network);
    const chainId = await this.chainId(r);
    const tip = await c.tip();
    const utxos = await this.utxos(c, address);
    const b = balances(utxos, tip.height);
    let history: HistoryRow[] = [];
    try {
      history = (await c.history(address)).map((t) => {
        const row: HistoryRow = { txid: t.txid, confirmed: t.status?.confirmed === true };
        if (t.status?.blockHeight !== undefined) row.height = t.status.blockHeight;
        let delta = 0n;
        let known = true;
        for (const vin of t.vin) {
          if (vin.prevout === undefined || vin.prevout === null) {
            if (!vin.is_coinbase) known = false;
          } else if (vin.prevout.scriptpubkey_address === address) delta -= BigInt(vin.prevout.value ?? 0);
        }
        for (const vout of t.vout) if (vout.scriptpubkey_address === address) delta += BigInt(vout.value ?? 0);
        if (known) row.delta = delta.toString();
        return row;
      });
    } catch (e) {
      if (!(e instanceof ChainApiError)) throw e;
    }
    return {
      tip: tip.height,
      spendable: b.spendable.toString(),
      pending: b.pending.toString(),
      utxos: utxos.map((u) => ({
        txid: u.txid,
        vout: u.vout,
        amount: u.amount.toString(),
        confirmed: u.confirmed,
        ...(u.height !== undefined ? { height: u.height } : {}),
        coinbase: u.coinbase,
        spendable: u.confirmed && u.height !== undefined && isMature({ coinbase: u.coinbase, height: u.height }, tip.height),
      })),
      history,
      chainId: toHex(chainId),
      refreshedAt: new Date().toISOString(),
    };
  }

  async feeEstimates(treasuryId: string): Promise<Record<string, number>> {
    const r = await this.treasuries.get(treasuryId);
    return (await this.client(r.network)).feeEstimates();
  }

  private myIndex(d: Descriptor, r?: TreasuryRecord): number | undefined {
    const me = this.session.current<UnlockedSigner>();
    if (me) {
      const pk = toHex(me.vault.publicKey);
      const i = d.keys.findIndex((k) => toHex(k) === pk);
      if (i >= 0) return i;
    }
    return r ? this.walletMember?.(r, d)?.index : undefined;
  }

  private summarize(core: Core, r: TreasuryRecord, d: Descriptor, p: Pending): PendingSummary {
    if (!r.chainId) throw new IpcError('no-chain-id', 'refresh the treasury once so its chain id is pinned');
    return summarizePending(core, p, r.network, { chainId: fromHex(r.chainId), treasury: d });
  }

  private statusOf(core: Core, p: Pending, current: ProposalRecord['status']): ProposalRecord['status'] {
    if (current === 'broadcast' || current === 'confirmed' || current === 'abandoned') return current;
    return signedCount(core, p) >= p.descriptor.m ? 'ready' : 'collecting';
  }

  async create(req: { treasuryId: string; payments: PaymentInput[]; feePerByte?: string; note?: string }): Promise<ProposalView> {
    const { r, d, core, address } = await this.load(req.treasuryId);
    const c = await this.client(r.network);
    const chainId = await this.chainId(r);
    const tip = await c.tip();
    const utxos = await this.utxos(c, address);
    let payments: Array<{ to: string; amount: bigint }>;
    try {
      payments = req.payments.map((p) => ({ to: p.address.trim(), amount: parseAmount(p.amount) }));
    } catch (e) {
      throw new IpcError('bad-amount', e instanceof Error ? e.message : String(e));
    }
    for (const p of payments) {
      if (!core.isAddress(r.network, p.to)) throw new IpcError('bad-address', `${p.to} is not a valid ${r.network} address`);
    }
    const p = buildProposal(core, {
      descriptor: d,
      network: r.network,
      chainId,
      utxos,
      payments,
      tipHeight: tip.height,
      ...(req.feePerByte ? { feePerByte: BigInt(req.feePerByte) } : {}),
    });
    const id = proposalId(core, p);
    const now = new Date().toISOString();
    const rec: ProposalRecord = { version: 1, id, treasuryId: r.id, pending: serializePending(p), status: 'collecting', createdAt: now, updatedAt: now, log: [`${now} created`] };
    if (req.note?.trim()) rec.note = req.note.trim().slice(0, 500);
    const s = this.summarize(core, r, d, p);
    await this.proposals.put(rec);
    return viewOf(rec, s, this.myIndex(d, r));
  }

  async import(treasuryId: string, text: string): Promise<ProposalView> {
    const { r, d, core } = await this.load(treasuryId);
    await this.chainId(r);
    const incoming = parsePending(core, text);
    this.summarize(core, r, d, incoming); // every check before the file is kept
    const id = proposalId(core, incoming);
    const existing = await this.proposals.get(r.id, id);
    const now = new Date().toISOString();
    let rec: ProposalRecord;
    if (existing) {
      const merged = mergePending(core, parsePending(core, existing.pending), incoming);
      const before = signedCount(core, parsePending(core, existing.pending));
      existing.pending = serializePending(merged);
      existing.status = this.statusOf(core, merged, existing.status);
      existing.log.push(`${now} imported a copy (${before} → ${signedCount(core, merged)} signatures on every input)`);
      rec = existing;
    } else {
      rec = { version: 1, id, treasuryId: r.id, pending: serializePending(incoming), status: this.statusOf(core, incoming, 'collecting'), createdAt: now, updatedAt: now, log: [`${now} imported`] };
    }
    await this.proposals.put(rec);
    return viewOf(rec, this.summarize(core, r, d, parsePending(core, rec.pending)), this.myIndex(d, r));
  }

  /**
   * A pending payment opened from a file (double click): it goes to the treasury it belongs to, found by its
   * descriptor. A payment of a treasury that is not on this computer gets a clear answer instead of another
   * treasury's error.
   */
  async importAny(text: string): Promise<{ treasuryId: string; proposal: ProposalView }> {
    const core = await this.core();
    let p: Pending;
    try {
      p = parsePending(core, text);
    } catch (e) {
      throw new IpcError('bad-file', `not a pending payment file: ${e instanceof Error ? e.message : String(e)}`);
    }
    const id = treasuryIdOf(core, p.descriptor);
    if (!(await this.treasuries.exists(id))) {
      const name = p.descriptor.name ? ` "${p.descriptor.name}"` : '';
      throw new IpcError(
        'no-treasury',
        `This payment belongs to a treasury${name} (${p.descriptor.m}-of-${p.descriptor.keys.length}) that is not on this computer. Join it first (Multisig → Ceremony, with its .neutreasury file), then open the payment again.`,
      );
    }
    return { treasuryId: id, proposal: await this.import(id, text) };
  }

  async list(treasuryId: string): Promise<ProposalView[]> {
    const { r, d, core } = await this.load(treasuryId);
    const out: ProposalView[] = [];
    for (const rec of await this.proposals.list(treasuryId)) {
      try {
        out.push(viewOf(rec, this.summarize(core, r, d, parsePending(core, rec.pending)), this.myIndex(d, r)));
      } catch {
        /* a record that no longer passes the checks is not listed */
      }
    }
    return out;
  }

  private async record(treasuryId: string, id: string): Promise<ProposalRecord> {
    const rec = await this.proposals.get(treasuryId, id);
    if (!rec) throw new IpcError('not-found', 'no such proposal');
    return rec;
  }

  async get(treasuryId: string, id: string): Promise<ProposalView> {
    const { r, d, core } = await this.load(treasuryId);
    const rec = await this.record(treasuryId, id);
    if (rec.status === 'broadcast' && rec.broadcastTxid) {
      try {
        const st = await (await this.client(r.network)).txStatus(rec.broadcastTxid);
        if (st.confirmed) {
          rec.status = 'confirmed';
          rec.log.push(`${new Date().toISOString()} confirmed at height ${st.blockHeight ?? '?'}`);
          await this.proposals.put(rec);
        }
      } catch {
        /* status stays as it is while the API is unreachable */
      }
    }
    return viewOf(rec, this.summarize(core, r, d, parsePending(core, rec.pending)), this.myIndex(d, r));
  }

  /**
   * Signs with the unlocked signer after `confirm` showed the member everything the signature
   * commits to and the member accepted.
   */
  async sign(treasuryId: string, id: string, confirm: (text: { message: string; detail: string }) => Promise<boolean>): Promise<ProposalView> {
    const { r, d, core } = await this.load(treasuryId);
    const me = this.session.current<UnlockedSigner>();
    const signerIndex = me ? this.myIndex(d) : undefined;
    const member = signerIndex === undefined ? (this.walletMember?.(r, d) ?? null) : null;
    if (signerIndex === undefined && !member) throw new IpcError(me ? 'not-a-member' : 'locked', me ? 'the unlocked signer is not one of this treasury\'s keys' : 'unlock your signer, or the wallet that holds your key of this treasury');
    const myIndex = (signerIndex ?? member?.index) as number;
    const chainId = await this.chainId(r);
    const rec = await this.record(treasuryId, id);
    if (rec.status === 'abandoned' || rec.status === 'broadcast' || rec.status === 'confirmed') throw new IpcError('closed', `the proposal is ${rec.status}`);
    const p = parsePending(core, rec.pending);
    const s = summarizePending(core, p, r.network, { chainId, treasury: d });
    if (s.signers.includes(myIndex)) return viewOf(rec, s, myIndex);
    const name = d.name ?? r.id;
    if (!(await confirm(approvalText(name, s, r.network)))) throw new IpcError('cancelled', 'not signed');
    const added = member ? signPending(core, p, member.seed, { chainId, treasury: d }) : me!.vault.withSeed((seed) => signPending(core, p, seed, { chainId, treasury: d }));
    rec.pending = serializePending(p);
    rec.status = this.statusOf(core, p, rec.status);
    rec.log.push(`${new Date().toISOString()} signed by key ${myIndex} (${added} signatures)`);
    await this.proposals.put(rec);
    return viewOf(rec, this.summarize(core, r, d, p), myIndex);
  }

  async exportText(treasuryId: string, id: string): Promise<{ name: string; text: string }> {
    const rec = await this.record(treasuryId, id);
    return { name: fileName(`pending-${rec.id.slice(0, 12)}`, 'pay'), text: rec.pending };
  }

  async broadcast(treasuryId: string, id: string): Promise<ProposalView> {
    const { r, d, core } = await this.load(treasuryId);
    const chainId = await this.chainId(r);
    const rec = await this.record(treasuryId, id);
    if (rec.status === 'abandoned') throw new IpcError('closed', 'the proposal was abandoned');
    const p = parsePending(core, rec.pending);
    summarizePending(core, p, r.network, { chainId, treasury: d });
    const tx = finishPending(core, p);
    const c = await this.client(r.network);
    let txid: string;
    try {
      txid = await c.broadcast(toHex(tx));
    } catch (e) {
      if (e instanceof ChainApiError && e.kind === 'rejected') throw new IpcError('rejected', `the chain API refused the transaction: ${e.body ?? e.message}`);
      throw e;
    }
    rec.status = 'broadcast';
    rec.broadcastTxid = txid;
    rec.log.push(`${new Date().toISOString()} broadcast ${txid}`);
    await this.proposals.put(rec);
    return viewOf(rec, this.summarize(core, r, d, p), this.myIndex(d, r));
  }

  async abandon(treasuryId: string, id: string): Promise<ProposalView> {
    const { r, d, core } = await this.load(treasuryId);
    const rec = await this.record(treasuryId, id);
    if (rec.status === 'broadcast' || rec.status === 'confirmed') throw new IpcError('closed', 'a broadcast proposal cannot be abandoned');
    rec.status = 'abandoned';
    rec.log.push(`${new Date().toISOString()} abandoned on this device`);
    await this.proposals.put(rec);
    return viewOf(rec, this.summarize(core, r, d, parsePending(core, rec.pending)), this.myIndex(d, r));
  }
}
