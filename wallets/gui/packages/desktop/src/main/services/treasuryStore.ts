// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Treasuries on disk: `treasuries/<id>.neutreasury` (JSON), where the id is the first 8 bytes of the lock. A
 * record holds the descriptor text (the public configuration, the CLI's format), the network it
 * was created on (fixed for its life), the pinned chain id, which local signer belongs to it, and
 * the ceremony receipts collected so far.
 */
import type { Core } from '@neuralblock/core';
import {
  ceremonyStatus,
  descriptorLock,
  keyIndex,
  maxInputs,
  parseDescriptor,
  serializeDescriptor,
  treasuryId,
  viewTreasury,
  witnessBytes,
  type Descriptor,
} from '@neuralblock/gui-core';
import { arr, isIsoDate, isNetworkName, isShortId, isTextFile, literal, obj, opt, hex, type Guard } from '../../shared/guards';
import type { NetworkName, TreasuryPreview, TreasurySummary } from '../../shared/ipc';
import type { FileStore } from './fileStore';

/** NeuralBlock's extension for multisig descriptors and treasury records. */
export const TREASURY_EXT = '.neutreasury';

export interface TreasuryRecord {
  version: 1;
  id: string;
  network: NetworkName;
  /** The descriptor file (desktop form: with the network, name and member lines). */
  descriptor: string;
  createdAt: string;
  chainId?: string;
  signerId?: string;
  receipts: string[];
  /** The wallet whose `.neuwallet` file carries this treasury (its payload's `multisig`), once known. */
  walletId?: string;
}

export const isTreasuryRecord: Guard<TreasuryRecord> = obj<TreasuryRecord>({
  version: literal(1),
  id: isShortId,
  network: isNetworkName,
  descriptor: isTextFile,
  createdAt: isIsoDate,
  chainId: opt(hex(64)),
  signerId: opt(isShortId),
  receipts: arr(isTextFile, { max: 100 }),
  walletId: opt(isShortId),
});

/** The preview of a descriptor on `network` (what every member compares), with this device's place in it. */
export function previewOf(core: Core, d: Descriptor, network: NetworkName, myPublicKey?: Uint8Array, confirmed: number[] = []): TreasuryPreview {
  const v = viewTreasury(core, d, network);
  const n = d.keys.length;
  const p: TreasuryPreview = {
    network,
    m: v.m,
    n: v.n,
    address: v.address,
    lock: v.lock,
    lockGrouped: v.lockGrouped,
    descriptorHash: v.descriptorHash,
    keys: v.keys.map((k) => ({ ...k, confirmed: confirmed.includes(k.index) })),
    witnessBytes: witnessBytes(d.m, n),
    maxInputs: maxInputs(d.m, n, 2),
  };
  if (d.name) p.name = d.name;
  if (myPublicKey) {
    const i = keyIndex(d, myPublicKey);
    if (i >= 0) p.myIndex = i;
  }
  return p;
}

export class TreasuryStore {
  private listeners: Array<(r: TreasuryRecord, removed: boolean) => void> = [];

  constructor(
    private readonly store: FileStore,
    private readonly core: () => Promise<Core>,
  ) {}

  /** Called after every put and remove (the wallet files carry the treasuries: services/multisigSync.ts). */
  onChange(f: (r: TreasuryRecord, removed: boolean) => void): void {
    this.listeners.push(f);
  }

  private name(id: string): string {
    if (!/^[0-9a-f]{16}$/.test(id)) throw new Error('bad treasury id');
    return `${id}${TREASURY_EXT}`;
  }

  async list(): Promise<TreasuryRecord[]> {
    const out: TreasuryRecord[] = [];
    for (const f of await this.store.list('', TREASURY_EXT)) {
      const r = await this.store.readJson(f, isTreasuryRecord).catch(() => null);
      if (r) out.push(r);
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async get(id: string): Promise<TreasuryRecord> {
    const r = await this.store.readJson(this.name(id), isTreasuryRecord);
    if (!r) throw new Error('no such treasury on this device');
    return r;
  }

  async exists(id: string): Promise<boolean> {
    return this.store.exists(this.name(id));
  }

  async put(r: TreasuryRecord): Promise<void> {
    await this.store.writeJson(this.name(r.id), r);
    for (const f of this.listeners) f(r, false);
  }

  async remove(id: string): Promise<void> {
    const r = await this.store.readJson(this.name(id), isTreasuryRecord).catch(() => null);
    await this.store.remove(this.name(id));
    if (r) for (const f of this.listeners) f(r, true);
  }

  /** A new record for `d` on `network`; the id comes from the lock. */
  async newRecord(d: Descriptor, network: NetworkName, signerId?: string): Promise<TreasuryRecord> {
    const core = await this.core();
    descriptorLock(core, d);
    const r: TreasuryRecord = { version: 1, id: treasuryId(core, d), network, descriptor: serializeDescriptor({ ...d, network }), createdAt: new Date().toISOString(), receipts: [] };
    if (signerId) r.signerId = signerId;
    return r;
  }

  /** The descriptor of a stored record (its network line must agree with the record). */
  descriptorOf(r: TreasuryRecord): Descriptor {
    const d = parseDescriptor(r.descriptor);
    if (d.network && d.network !== r.network) throw new Error('the stored descriptor names another network');
    return d;
  }

  async summary(r: TreasuryRecord, myPublicKey?: Uint8Array): Promise<TreasurySummary> {
    const core = await this.core();
    const d = this.descriptorOf(r);
    const status = ceremonyStatus(core, d, r.network, r.receipts);
    const p = previewOf(core, d, r.network, myPublicKey, status.confirmed);
    const s: TreasurySummary = { ...p, id: r.id, createdAt: r.createdAt, ceremonyComplete: status.complete, rejectedReceipts: status.rejected };
    if (r.chainId) s.chainId = r.chainId;
    if (r.signerId) s.signerId = r.signerId;
    return s;
  }
}
