/**
 * The multisig part of a `.neuwallet` file and the Multisig screens: descriptors of the file become treasuries,
 * the app's older treasuries move into the file, and changes made here are written back for the CLI and the web wallet.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { parseDescriptor, serializeDescriptor, treasuryId } from '@neuralblock/gui-core';
import { AppServices } from '../src/main/services';

const core = await loadCoreFromFile();
const VECTORS = JSON.parse(readFileSync(resolve(__dirname, '../../../../../vectors/wallet/wallet-vectors.json'), 'utf8')) as {
  container: { password: string; file: string; payload: string };
};
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function machine(): AppServices {
  const dir = mkdtempSync(join(tmpdir(), 'nbg-ms-'));
  dirs.push(dir);
  return new AppServices({ userDataDir: dir, productName: 'NeuralBlock Wallet', version: 'test', devMode: true, core: async () => core, kdf: { memoryKiB: 8192, iterations: 1, parallelism: 1 } });
}

describe('multisig in the wallet file', () => {
  it('shows the file\'s descriptors as treasuries, moves older treasuries in, and writes changes back', async () => {
    const s = machine();
    const original = JSON.parse(VECTORS.container.payload) as { multisig: Array<{ name: string; descriptor: string }>; pending: Array<{ name: string; pending: string }> };
    const council = parseDescriptor(original.multisig[0]!.descriptor);
    const councilId = treasuryId(core, council);
    // A treasury of the app's older treasuries/ folder (no wallet yet): the council with its first two keys only.
    const older = await s.treasuries.newRecord({ m: 1, keys: council.keys.slice(0, 2), name: 'older' }, 'testnet');
    await s.treasuries.put(older);

    const id = await s.wallets.importBackup(VECTORS.container.file);
    await s.wallets.unlock(id, VECTORS.container.password);
    await s.multisigSync.settled();

    const records = await s.treasuries.list();
    expect(records.map((r) => [r.id, r.walletId]).sort()).toEqual([[councilId, id], [older.id, id]].sort());
    expect((await s.treasuries.get(councilId)).descriptor).toContain('name council');

    // The file now carries both treasuries; entries the app cannot read (here the vector's synthetic pending payment)
    // are kept as they were.
    let file = core.openWallet(await s.wallets.backupText(id), VECTORS.container.password, { allowTestKdf: true });
    expect(file.multisig.map((m) => treasuryId(core, parseDescriptor(m.descriptor))).sort()).toEqual([councilId, older.id].sort());
    expect(file.multisig.find((m) => m.name === 'council')?.descriptor).toBe(serializeDescriptor(council, { cli: true }));
    expect(file.pending).toEqual(original.pending);

    // Removed here: removed from the file.
    await s.treasuries.remove(older.id);
    await s.multisigSync.settled();
    file = core.openWallet(await s.wallets.backupText(id), VECTORS.container.password, { allowTestKdf: true });
    expect(file.multisig.map((m) => m.name)).toEqual(['council']);

    // Removed while the wallet is locked: not brought back from the file at the next unlock.
    s.wallets.lock(id);
    await s.treasuries.remove(councilId);
    await s.multisigSync.settled();
    await s.wallets.unlock(id, VECTORS.container.password);
    await s.multisigSync.settled();
    expect(await s.treasuries.list()).toEqual([]);
    file = core.openWallet(await s.wallets.backupText(id), VECTORS.container.password, { allowTestKdf: true });
    expect(file.multisig).toEqual([]);
  });
});
