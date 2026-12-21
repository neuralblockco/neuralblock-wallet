/**
 * The multisig part of a `.neuwallet` file (the wallet rules: `multisig` descriptors in the CLI's format, `pending`
 * payments in the CLI's pending format) and the Multisig screens, kept the same both ways:
 *
 * - When a wallet is unlocked, every descriptor of its file becomes a treasury of this app (or is linked to the one
 *   already there) and every pending payment a proposal (signatures merged into one already there). Treasuries of the
 *   wallet's network that belong to no wallet yet (the app's older `treasuries/` and `proposals/` folders) are given
 *   to it, so they move into its file.
 * - Whenever a treasury or proposal of a wallet changes (made, joined, signed, imported, removed), the wallet's file
 *   gets the new `multisig` and `pending` lists: at once when the wallet is unlocked, else at its next unlock.
 *
 * So the command-line wallet and the web wallet see what was done here, and the other way round. File entries this
 * app cannot read are kept as they are.
 */
import type { Core, WalletPayload } from '@neuralblock/core';
import { mergePending, parseDescriptor, parsePending, proposalId, serializeDescriptor, serializePending, signedCount, treasuryId } from '@neuralblock/gui-core';
import type { ProposalRecord, ProposalStore } from './proposalStore';
import type { TreasuryRecord, TreasuryStore } from './treasuryStore';
import type { WalletsService } from './wallets';

type MultisigEntry = WalletPayload['multisig'][number];
type PendingEntry = WalletPayload['pending'][number];

export class MultisigSync {
  /** Entries of each wallet's file that this app could not read: written back unchanged. */
  private unread = new Map<string, { multisig: MultisigEntry[]; pending: PendingEntry[] }>();
  private importing = new Set<string>();
  private queue = new Map<string, Promise<void>>();

  constructor(
    private readonly core: () => Promise<Core>,
    private readonly wallets: WalletsService,
    private readonly treasuries: TreasuryStore,
    private readonly proposals: ProposalStore,
  ) {
    wallets.onUnlock((id) => this.importWallet(id));
    treasuries.onChange((r, removed) => {
      if (!r.walletId) return;
      const wid = r.walletId;
      this.schedule(wid, removed && !this.wallets.unlocked(wid) ? () => this.wallets.markTreasuryRemoved(wid, r.id) : undefined);
    });
    proposals.onChange((tid) => {
      void this.treasuries
        .get(tid)
        .then((r) => r.walletId && this.schedule(r.walletId))
        .catch(() => undefined);
    });
  }

  /** Writes a wallet's file after a change (one write at a time per wallet; none while it is being read). */
  private schedule(walletId: string, first?: () => Promise<void>): void {
    if (this.importing.has(walletId)) return;
    const prev = this.queue.get(walletId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        if (first) await first();
        await this.exportWallet(walletId);
      }).catch((e: unknown) => console.warn(`[multisig] ${walletId}: ${e instanceof Error ? e.message : String(e)}`));
    this.queue.set(walletId, next);
  }

  /** Waits for the pending writes (tests). */
  async settled(): Promise<void> {
    await Promise.all([...this.queue.values()]);
  }

  private statusOf(core: Core, pendingText: string, current: ProposalRecord['status'] = 'collecting'): ProposalRecord['status'] {
    if (current === 'broadcast' || current === 'confirmed' || current === 'abandoned') return current;
    const p = parsePending(core, pendingText);
    return signedCount(core, p) >= p.descriptor.m ? 'ready' : 'collecting';
  }

  /** Reads the multisig part of an unlocked wallet into the treasuries and proposals of this app. */
  async importWallet(walletId: string): Promise<void> {
    const part = this.wallets.multisigOf(walletId);
    if (!part) return;
    const core = await this.core();
    const meta = await this.wallets.meta(walletId);
    const removed = new Set(meta.removedTreasuries ?? []);
    const unread = { multisig: [] as MultisigEntry[], pending: [] as PendingEntry[] };
    this.importing.add(walletId);
    try {
      for (const e of part.multisig) {
        try {
          const d = parseDescriptor(e.descriptor);
          const id = treasuryId(core, d);
          if (removed.has(id)) continue;
          let r: TreasuryRecord;
          if (await this.treasuries.exists(id)) {
            r = await this.treasuries.get(id);
            if (r.network !== meta.network) throw new Error('a treasury of another network');
            if (r.walletId === walletId) continue;
            if (r.walletId) continue; // carried by another wallet's file too: it stays there
          } else {
            r = await this.treasuries.newRecord({ ...d, ...(e.name && !d.name ? { name: e.name } : {}) }, meta.network);
          }
          r.walletId = walletId;
          await this.treasuries.put(r);
        } catch {
          unread.multisig.push(e);
        }
      }
      for (const e of part.pending) {
        try {
          const p = parsePending(core, e.pending);
          const tid = treasuryId(core, p.descriptor);
          if (removed.has(tid)) continue;
          if (!(await this.treasuries.exists(tid))) {
            const r = await this.treasuries.newRecord(p.descriptor, meta.network);
            r.walletId = walletId;
            await this.treasuries.put(r);
          }
          const id = proposalId(core, p);
          const existing = await this.proposals.get(tid, id);
          const now = new Date().toISOString();
          if (existing) {
            const merged = serializePending(mergePending(core, parsePending(core, existing.pending), p));
            if (merged === existing.pending) continue;
            existing.pending = merged;
            existing.status = this.statusOf(core, merged, existing.status);
            existing.log.push(`${now} signatures merged from the wallet file`);
            await this.proposals.put(existing);
          } else {
            const pending = serializePending(p);
            await this.proposals.put({ version: 1, id, treasuryId: tid, pending, status: this.statusOf(core, pending), createdAt: now, updatedAt: now, log: [`${now} read from the wallet file${e.name ? ` (${e.name})` : ''}`] });
          }
        } catch {
          unread.pending.push(e);
        }
      }
      // The app's older treasuries of this network that no wallet carries yet move into this wallet's file.
      for (const r of await this.treasuries.list()) {
        if (r.network === meta.network && !r.walletId) {
          r.walletId = walletId;
          await this.treasuries.put(r);
        }
      }
    } finally {
      this.importing.delete(walletId);
    }
    this.unread.set(walletId, unread);
    await this.exportWallet(walletId);
  }

  /** The wallet's `multisig` and `pending` lists from its treasuries and their open proposals. */
  async exportWallet(walletId: string): Promise<void> {
    const unread = this.unread.get(walletId) ?? { multisig: [], pending: [] };
    const multisig: MultisigEntry[] = [];
    const pending: PendingEntry[] = [];
    for (const r of await this.treasuries.list()) {
      if (r.walletId !== walletId) continue;
      const d = this.treasuries.descriptorOf(r);
      multisig.push({ name: (d.name ?? '').slice(0, 200), descriptor: serializeDescriptor(d, { cli: true }) });
      for (const p of await this.proposals.list(r.id)) {
        if (p.status !== 'collecting' && p.status !== 'ready') continue;
        pending.push({ name: (p.note ?? p.id).slice(0, 200), pending: p.pending });
      }
    }
    await this.wallets.setMultisig(walletId, [...multisig, ...unread.multisig], [...pending, ...unread.pending]);
  }
}
