/**
 * The user-data folder moved when the app was renamed (NEU GUI Wallet → NeuralBlock Wallet). At start, before
 * anything reads it, the data of the first earlier folder that has any is COPIED into the new one, once (a marker
 * file records it): wallets, signer vaults, treasuries, proposals and settings (options included). A file already in
 * the new folder is never overwritten, and the earlier folder is left exactly as it was, as a backup. The node's chain and lane files are not copied (gigabytes): when the copied options keep
 * the default data folder, they are pointed at the earlier folder's `node/` so nothing is downloaded again.
 * Plain Node.js (no Electron) so it is tested directly.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Folder names earlier builds used under the OS's application-data folder, most likely first. */
export const EARLIER_FOLDERS = ['NEU GUI Wallet', 'NEU Treasury', '@neuralblock/gui-desktop', 'Electron'];
/** What is copied (folders of the app's own files). */
export const MIGRATED = ['wallets', 'signers', 'treasuries', 'proposals', 'settings'];
/** Written in the new folder after a copy (or when there was nothing to copy), so it runs once. */
export const MARKER = 'migrated-from.json';

function hasFiles(dir: string): boolean {
  try {
    return readdirSync(dir).some((f) => !f.startsWith('.') && statSync(join(dir, f)).isFile());
  } catch {
    return false;
  }
}

/** Whether a folder holds this app's data (a wallet, a signer vault or a treasury). */
export function holdsAppData(dir: string): boolean {
  return ['wallets', 'signers', 'treasuries'].some((d) => hasFiles(join(dir, d)));
}

export interface MigrationResult {
  from: string;
  copied: string[];
  nodeDataDir?: string;
}

/**
 * Copies the first earlier folder with app data into `target`, once. Never overwrites a file in `target` and never
 * changes the earlier folder. Returns what it did, or null.
 */
export function migrateUserData(appData: string, target: string, earlier: string[] = EARLIER_FOLDERS, log: (line: string) => void = () => undefined): MigrationResult | null {
  if (existsSync(join(target, MARKER))) return null;
  for (const name of earlier) {
    const from = join(appData, name);
    if (from === target || !holdsAppData(from)) continue;
    mkdirSync(target, { recursive: true });
    const copied: string[] = [];
    for (const d of MIGRATED) {
      const src = join(from, d);
      if (!existsSync(src)) continue;
      cpSync(src, join(target, d), { recursive: true, force: false, errorOnExist: false, preserveTimestamps: true });
      copied.push(d);
    }
    const result: MigrationResult = { from, copied };
    // Keep the chain and the lane file where they are: the copied options point at the earlier node folder.
    const optionsFile = join(target, 'settings', 'options.json');
    const oldNode = join(from, 'node');
    if (existsSync(oldNode) && !existsSync(join(target, 'node')) && existsSync(optionsFile)) {
      try {
        const o = JSON.parse(readFileSync(optionsFile, 'utf8')) as { dataDir?: string };
        if (!o.dataDir) {
          o.dataDir = oldNode;
          writeFileSync(optionsFile, JSON.stringify(o, null, 2), { mode: 0o600 });
          result.nodeDataDir = oldNode;
        }
      } catch {
        /* options unreadable: the defaults apply */
      }
    }
    writeFileSync(join(target, MARKER), `${JSON.stringify({ from, copied, at: new Date().toISOString() })}\n`, { mode: 0o600 });
    log(`[migrate] copied ${copied.join(', ') || 'nothing'} from ${from} to ${target}; the earlier folder is left as it was`);
    return result;
  }
  // Nothing to copy: a first install. Recorded only once the new folder holds data of its own, so a later run still
  // finds an earlier folder that appears (e.g. restored from a backup) before any wallet was made here.
  if (holdsAppData(target)) writeFileSync(join(target, MARKER), `${JSON.stringify({ from: null, at: new Date().toISOString() })}\n`, { mode: 0o600 });
  return null;
}
