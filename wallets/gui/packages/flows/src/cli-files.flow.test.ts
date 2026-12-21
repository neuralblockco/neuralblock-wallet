/**
 * The desktop wallet and `nb-wallet` work on the same files.
 *
 * Always: the CLI's descriptor and pending layouts are reproduced from the Rust source's rules
 * (`Descriptor::to_text`, `Pending::to_text`) and the desktop builds the same transaction the
 * CLI's `Pending::pay` builds for the same inputs.
 *
 * With `NB_MULTISIG_VECTOR_DIR` set, after `cargo test -p nb-wallet files_shared_with_the_desktop_wallet`
 * wrote real CLI files there: the desktop reads the CLI's descriptor and pending spend (signed by
 * key 2 in Rust), checks they round-trip byte for byte, builds the identical transaction itself,
 * adds key 0's signature, finishes, checks the witness with the chain's check, and writes
 * `pending-desktop.neupay` (and `.txt`), which a second run of the Rust test finishes with the CLI's own code.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCK_MLDSA65, toHex } from '@neuralblock/core';
import {
  assembleTreasury,
  buildProposal,
  descriptorLock,
  finishPending,
  parseDescriptor,
  parsePending,
  serializeDescriptor,
  serializePending,
  signPending,
  signedCount,
  summarizePending,
} from '@neuralblock/gui-core';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';

const core = await loadCoreFromFile();
const seed = (b: number) => new Uint8Array(32).fill(b);
const CHAIN = new Uint8Array(32).fill(7);
const keys = [1, 2, 3].map((b) => core.keyFromSeed(seed(b)).publicKey);
const descriptor = assembleTreasury(core, { network: 'testnet', m: 2, keys });

/** The CLI's `Pending::pay` example of its own unit tests: one UTXO [4; 32]:0 of 10 NEU, 3 NEU to Lock(3, [8; 32]). */
function cliExampleProposal() {
  return buildProposal(core, {
    descriptor,
    network: 'testnet',
    chainId: CHAIN,
    utxos: [{ txid: '04'.repeat(32), vout: 0, amount: 1_000_000_000n, confirmed: true, height: 1, coinbase: false }],
    payments: [{ to: { lockType: LOCK_MLDSA65, lockData: new Uint8Array(32).fill(8) }, amount: 300_000_000n }],
    tipHeight: 100,
  });
}

describe('files shared with nb-wallet', () => {
  it('the desktop writes the CLI layouts', () => {
    const p = cliExampleProposal();
    const text = serializePending(p);
    expect(text.startsWith(`nb-multisig-pending 1\nchain ${'07'.repeat(32)}\ntx 01`)).toBe(true);
    expect(text.endsWith(serializeDescriptor(descriptor, { cli: true }).replace('nb-multisig 1\n', ''))).toBe(true);
  });

  const dir = process.env['NB_MULTISIG_VECTOR_DIR'];
  // The CLI's test writes NeuralBlock's extensions (.neutreasury, .neupay); older runs wrote .txt.
  const pick = (...names: string[]) => (dir ? names.map((n) => join(dir, n)).find((p) => existsSync(p)) : undefined);
  const descriptorFile = pick('multisig.neutreasury', 'descriptor.neutreasury', 'descriptor.txt');
  const pendingFile = pick('pending-cli.neupay', 'pending-cli.txt');
  const ready = descriptorFile !== undefined && pendingFile !== undefined;
  it.skipIf(!ready)('reads, matches, co-signs and hands back the CLI\'s own files', () => {
    const descriptorText = readFileSync(descriptorFile!, 'utf8');
    const cliDescriptor = parseDescriptor(descriptorText);
    expect(serializeDescriptor(cliDescriptor, { cli: true })).toBe(descriptorText);
    expect(toHex(descriptorLock(core, cliDescriptor).lockData)).toBe(toHex(core.multisigLock(2, keys)));

    const pendingText = readFileSync(pendingFile!, 'utf8');
    const p = parsePending(core, pendingText);
    expect(serializePending(p)).toBe(pendingText);
    // Same coin selection, outputs, fee and encoding as the CLI.
    expect(toHex(p.tx)).toBe(toHex(cliExampleProposal().tx));
    const view = summarizePending(core, p, 'testnet', { chainId: CHAIN, treasury: descriptor });
    expect(view.signers).toEqual([2]);
    expect(signedCount(core, p)).toBe(1);
    expect(signPending(core, p, seed(1), { chainId: CHAIN, treasury: descriptor })).toBe(1);
    const tx = finishPending(core, p);
    expect(() => core.checkWitness(tx, CHAIN, 0, p.spent[0]!)).not.toThrow();
    // Both names, so the CLI's test finds it whichever extension it reads.
    writeFileSync(join(dir!, 'pending-desktop.neupay'), serializePending(p));
    writeFileSync(join(dir!, 'pending-desktop.txt'), serializePending(p));
  });
});
