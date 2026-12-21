// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * The creation ceremony on this device (see the treasury core's ceremony module):
 * - coordinator: `assemble` the descriptor from the members' public key files, in order;
 * - every member: `preview` the descriptor (lock, address and key fingerprints computed here, by
 *   the core), compare them aloud with every other member, then `confirm`, which stores the
 *   treasury with its network fixed and writes this member's signed receipt;
 * - anyone: `addReceipt` from the other members until all n confirmed.
 */
import type { Core } from '@neuralblock/core';
import { assembleTreasury, makeReceipt, parseDescriptor, parsePublicKeyFile, serializeDescriptor, verifyAsMember, verifyReceipt } from '@neuralblock/gui-core';
import { IpcError, type NetworkName, type TreasuryPreview, type TreasurySummary } from '../../shared/ipc';
import type { SessionService } from './session';
import { previewOf, type TreasuryStore } from './treasuryStore';
import type { UnlockedSigner } from './vaultStore';

export class CeremonyService {
  constructor(
    private readonly core: () => Promise<Core>,
    private readonly session: SessionService,
    private readonly treasuries: TreasuryStore,
  ) {}

  async assemble(req: { network: NetworkName; name: string; m: number; keys: Array<{ text: string; label: string }> }): Promise<{ descriptor: string; preview: TreasuryPreview }> {
    const core = await this.core();
    const keys = req.keys.map((k, i) => {
      try {
        return parsePublicKeyFile(k.text);
      } catch (e) {
        throw new IpcError('bad-key', `key ${i + 1} (${k.label || 'unnamed'}): ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    const members: Record<number, string> = {};
    req.keys.forEach((k, i) => {
      if (k.label.trim()) members[i] = k.label.trim();
    });
    const d = assembleTreasury(core, { network: req.network, m: req.m, keys, name: req.name.trim() || undefined, members });
    const me = this.session.current<UnlockedSigner>();
    return { descriptor: serializeDescriptor(d), preview: previewOf(core, d, req.network, me?.vault.publicKey) };
  }

  async preview(req: { text: string; network: NetworkName }): Promise<TreasuryPreview> {
    const core = await this.core();
    const d = parseDescriptor(req.text);
    if (d.network && d.network !== req.network) throw new IpcError('wrong-network', `this descriptor is for ${d.network}, not ${req.network}`);
    const me = this.session.current<UnlockedSigner>();
    return previewOf(core, d, req.network, me?.vault.publicKey);
  }

  async confirm(req: { text: string; network: NetworkName; expectedAddress?: string }): Promise<{ record: string; receipt: string }> {
    const core = await this.core();
    const me = this.session.current<UnlockedSigner>();
    if (!me) throw new IpcError('locked', 'unlock the signer that belongs to this treasury first');
    const d = parseDescriptor(req.text);
    const view = verifyAsMember(core, d, { network: req.network, publicKey: me.vault.publicKey, ...(req.expectedAddress ? { expectedAddress: req.expectedAddress } : {}) });
    const receipt = me.vault.withSeed((seed) => makeReceipt(core, d, req.network, seed));
    const record = await this.treasuries.newRecord(d, req.network, me.id);
    if (await this.treasuries.exists(record.id)) {
      const existing = await this.treasuries.get(record.id);
      if (existing.network !== req.network) throw new IpcError('wrong-network', `this treasury is already on this device for ${existing.network}`);
      existing.signerId = me.id;
      // This member's newer receipt replaces an older one.
      existing.receipts = existing.receipts.filter((t) => {
        try {
          return verifyReceipt(core, d, req.network, t).signer !== view.myIndex;
        } catch {
          return false;
        }
      });
      existing.receipts.push(receipt);
      await this.treasuries.put(existing);
    } else {
      record.receipts.push(receipt);
      await this.treasuries.put(record);
    }
    return { record: record.id, receipt };
  }

  async addReceipt(treasuryId: string, text: string): Promise<TreasurySummary> {
    const core = await this.core();
    const r = await this.treasuries.get(treasuryId);
    const d = this.treasuries.descriptorOf(r);
    const receipt = verifyReceipt(core, d, r.network, text);
    // One receipt per member: a newer one replaces an older one of the same signer.
    r.receipts = r.receipts.filter((t) => {
      try {
        return verifyReceipt(core, d, r.network, t).signer !== receipt.signer;
      } catch {
        return false;
      }
    });
    r.receipts.push(text.trim() + '\n');
    await this.treasuries.put(r);
    const me = this.session.current<UnlockedSigner>();
    return this.treasuries.summary(r, me?.vault.publicKey);
  }
}
