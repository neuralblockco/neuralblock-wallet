/**
 * NeuralBlock's own file extensions, the same in nb-wallet, the web wallet and this app. The
 * contents are unchanged (text or JSON); opening still accepts the older `.txt` and `.json` names.
 *
 * - `.neuwallet`: key files and signer vault files;
 * - `.neutreasury`: multisig descriptors (the CLI form is `multisig.neutreasury`);
 * - `.neupay`: pending payments, i.e. proposals (the CLI form is `pending.neupay`);
 * - public key files keep `.pub`; ceremony receipts are `.txt`.
 */
import type { FileFilter } from './ipc';

export const EXT = { wallet: 'neuwallet', treasury: 'neutreasury', pay: 'neupay', pub: 'pub', receipt: 'txt' } as const;
export type FileKind = keyof typeof EXT;

const NAMES: Record<FileKind, string> = {
  wallet: 'NeuralBlock key or signer vault',
  treasury: 'NeuralBlock treasury descriptor',
  pay: 'NeuralBlock pending payment',
  pub: 'Public key',
  receipt: 'Ceremony receipt',
};

/** Older names still accepted when opening. */
const LEGACY: Record<FileKind, string[]> = { wallet: ['json'], treasury: ['txt'], pay: ['txt'], pub: ['txt'], receipt: [] };

/** Filters of an open dialog: the NeuralBlock extension first, then the older names. */
export function openFilters(kind: FileKind): FileFilter[] {
  return [{ name: NAMES[kind], extensions: [EXT[kind], ...LEGACY[kind]] }];
}

/** Filters of a save dialog: the NeuralBlock extension only. */
export function saveFilters(kind: FileKind): FileFilter[] {
  return [{ name: NAMES[kind], extensions: [EXT[kind]] }];
}

/** A default file name with the kind's extension. */
export function fileName(base: string, kind: FileKind): string {
  const clean = base.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'neu';
  return `${clean}.${EXT[kind]}`;
}

/** The kind of a file opened from the operating system (double click, "open with"), by its extension. */
export function kindOfFileName(name: string): 'wallet' | 'treasury' | 'pay' | undefined {
  const lower = name.toLowerCase();
  if (lower.endsWith('.neuwallet')) return 'wallet';
  if (lower.endsWith('.neutreasury')) return 'treasury';
  if (lower.endsWith('.neupay')) return 'pay';
  return undefined;
}
