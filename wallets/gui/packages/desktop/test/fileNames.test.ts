/** NeuralBlock's file extensions: dialogs, default names, the stores' file names, and the migration of older files. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadCoreFromFile } from '@neuralblock/gui-core/node';
import { AppServices } from '../src/main/services';
import { EXT, fileName, kindOfFileName, openFilters, saveFilters } from '../src/shared/fileKinds';

const core = await loadCoreFromFile();
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function profile(): string {
  const d = mkdtempSync(join(tmpdir(), 'nbt-ext-'));
  dirs.push(d);
  return d;
}
const services = (dir: string) =>
  new AppServices({ userDataDir: dir, productName: 'NeuralBlock Wallet', version: 'test', devMode: true, core: async () => core, kdf: { memoryKiB: 8192, iterations: 1, parallelism: 1 } });

describe('file kinds', () => {
  it('save with the NeuralBlock extension, open the older names too', () => {
    expect(EXT).toMatchObject({ wallet: 'neuwallet', treasury: 'neutreasury', pay: 'neupay', pub: 'pub' });
    expect(saveFilters('pay')[0]!.extensions).toEqual(['neupay']);
    expect(openFilters('pay')[0]!.extensions).toEqual(['neupay', 'txt']);
    expect(openFilters('treasury')[0]!.extensions).toEqual(['neutreasury', 'txt']);
    expect(openFilters('wallet')[0]!.extensions).toEqual(['neuwallet', 'json']);
    expect(openFilters('pub')[0]!.extensions).toEqual(['pub', 'txt']);
    expect(fileName('multisig', 'treasury')).toBe('multisig.neutreasury');
    expect(fileName('pending', 'pay')).toBe('pending.neupay');
    expect(fileName('Foundation reserve', 'treasury')).toBe('Foundation-reserve.neutreasury');
    expect(kindOfFileName('/a/b/pending.NEUPAY')).toBe('pay');
    expect(kindOfFileName('C:\\x\\ops.neutreasury')).toBe('treasury');
    expect(kindOfFileName('wallet.neuwallet')).toBe('wallet');
    expect(kindOfFileName('pending.txt')).toBeUndefined();
  });

  it('stores signers, treasuries and proposals under the new extensions', async () => {
    const dir = profile();
    const s = services(dir);
    const { summary } = await s.vaults.create('A', 'pw');
    expect(readdirSync(join(dir, 'signers'))).toEqual([`${summary.id}.neuwallet`]);
    const pub = await s.vaults.publicKeyText(summary.id);
    const b = s.adoptNew(await s.vaults.importKeyLine('B', 'mldsa65:' + '05'.repeat(32), 'pw'));
    const { descriptor } = await s.ceremony.assemble({ network: 'regtest', name: 'x', m: 1, keys: [{ text: pub, label: 'A' }, { text: await s.vaults.publicKeyText(b.id), label: 'B' }] });
    const { record } = await s.ceremony.confirm({ text: descriptor, network: 'regtest' });
    expect(readdirSync(join(dir, 'treasuries'))).toEqual([`${record}.neutreasury`]);
  });

  it('renames the files of an earlier version on first start, and leaves settings alone', async () => {
    const dir = profile();
    const s1 = services(dir);
    const { summary } = await s1.vaults.create('A', 'pw');
    // Make the profile look like an earlier version's.
    const signers = join(dir, 'signers');
    const vaultText = await s1.vaults.fileText(summary.id);
    rmSync(join(signers, `${summary.id}.neuwallet`));
    writeFileSync(join(signers, `${summary.id}.json`), vaultText);
    mkdirSync(join(dir, 'treasuries'), { recursive: true });
    writeFileSync(join(dir, 'treasuries', '0123456789abcdef.json'), '{}');
    mkdirSync(join(dir, 'proposals'), { recursive: true });
    writeFileSync(join(dir, 'proposals', `0123456789abcdef-${'ab'.repeat(32)}.json`), '{}');
    const s2 = services(dir);
    await s2.settings.setApiUrls('regtest', ['http://127.0.0.1:3000']);
    expect(await s2.migrateFileNames()).toBe(3);
    expect(readdirSync(signers)).toEqual([`${summary.id}.neuwallet`]);
    expect((await s2.vaults.list()).map((v) => v.id)).toEqual([summary.id]);
    expect(readdirSync(join(dir, 'treasuries'))).toEqual(['0123456789abcdef.neutreasury']);
    expect(readdirSync(join(dir, 'proposals'))).toEqual([`0123456789abcdef-${'ab'.repeat(32)}.neupay`]);
    expect(existsSync(join(dir, 'settings', 'settings.json'))).toBe(true);
    // A second start renames nothing.
    expect(await s2.migrateFileNames()).toBe(0);
  });
});
