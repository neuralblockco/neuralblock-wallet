// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Proposals on disk: `proposals/<treasury id>-<proposal id>.neupay` (JSON). The proposal itself is the
 * pending-spend file text, exactly what `nb-wallet multisig-sign` reads and writes; the record
 * adds only local bookkeeping (status, dates, the broadcast txid, a note).
 */
import { arr, isIsoDate, isProposalId, isShortId, isTextFile, isTxid, literal, obj, opt, str, type Guard } from '../../shared/guards';
import type { ProposalStatus } from '../../shared/ipc';
import type { FileStore } from './fileStore';

/** NeuralBlock's extension for pending payments (proposals). */
export const PROPOSAL_EXT = '.neupay';

export interface ProposalRecord {
  version: 1;
  id: string;
  treasuryId: string;
  /** The pending file (CLI format). */
  pending: string;
  status: ProposalStatus;
  createdAt: string;
  updatedAt: string;
  broadcastTxid?: string;
  note?: string;
  /** Local history of what happened, for the member's own record. */
  log: string[];
}

export const isProposalRecord: Guard<ProposalRecord> = obj<ProposalRecord>({
  version: literal(1),
  id: isProposalId,
  treasuryId: isShortId,
  pending: isTextFile,
  status: literal('collecting', 'ready', 'broadcast', 'confirmed', 'abandoned'),
  createdAt: isIsoDate,
  updatedAt: isIsoDate,
  broadcastTxid: opt(isTxid),
  note: opt(str({ max: 500 })),
  log: arr(str({ max: 500 }), { max: 200 }),
});

export class ProposalStore {
  private listeners: Array<(treasuryId: string) => void> = [];

  constructor(private readonly store: FileStore) {}

  /** Called after every change (the wallet files carry the pending payments: services/multisigSync.ts). */
  onChange(f: (treasuryId: string) => void): void {
    this.listeners.push(f);
  }

  private name(treasuryId: string, id: string): string {
    if (!isShortId(treasuryId) || !isProposalId(id)) throw new Error('bad proposal id');
    return `${treasuryId}-${id}${PROPOSAL_EXT}`;
  }

  async list(treasuryId: string): Promise<ProposalRecord[]> {
    if (!isShortId(treasuryId)) throw new Error('bad treasury id');
    const out: ProposalRecord[] = [];
    for (const f of await this.store.list(`${treasuryId}-`, PROPOSAL_EXT)) {
      const r = await this.store.readJson(f, isProposalRecord).catch(() => null);
      if (r && r.treasuryId === treasuryId) out.push(r);
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async get(treasuryId: string, id: string): Promise<ProposalRecord | null> {
    return this.store.readJson(this.name(treasuryId, id), isProposalRecord);
  }

  async put(r: ProposalRecord): Promise<void> {
    r.updatedAt = new Date().toISOString();
    if (r.log.length > 200) r.log = r.log.slice(-200);
    await this.store.writeJson(this.name(r.treasuryId, r.id), r);
    for (const f of this.listeners) f(r.treasuryId);
  }

  async removeAll(treasuryId: string): Promise<void> {
    for (const r of await this.list(treasuryId)) await this.store.remove(this.name(treasuryId, r.id));
    for (const f of this.listeners) f(treasuryId);
  }
}
