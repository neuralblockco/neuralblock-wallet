/**
 * Recovery phrases and wallet files through the shared keystore (`nb-keystore`, reached through `@neuralblock/core`
 * interface 3; the wallet rules). The GUI does no wallet cryptography of its own: the 24 words, the derivation of keys
 * from them, and the `.neuwallet` v1 file are the module's, byte for byte the CLI's and the web wallet's.
 *
 * Wallets of the pre-release builds (a provisional derivation, keystore id `provisional-0`, files of kind
 * `nb-gui-wallet`) are converted to v1 with the same keys (pre-release.ts), never refused.
 */
import type { Core, Network, WalletPayload } from '@neuralblock/core';

export interface PhraseKeystore {
  /** Recorded in every wallet this keystore makes. */
  readonly id: string;
  /** True: the shared derivation of the wallet rules. */
  readonly final: boolean;
  /** A new random phrase (24 words, space separated). */
  newPhrase(): string;
  /** Whether a phrase is well formed (words of the list, checksum). */
  validatePhrase(phrase: string): boolean;
  /** The wallet of a phrase (a new one: one receive key; `restore`: 20 receive and 20 change keys). */
  walletFromPhrase(phrase: string, o: { network: Network; name?: string; passphrase?: string; restore?: boolean; created?: string }): WalletPayload;
  /** The 24 words of a wallet's stored entropy (to check written-down words), or null without one. */
  phraseOf(payload: WalletPayload): string | null;
}

export const PHRASE_WORDS = 24;
export const KEYSTORE_ID = 'nb-keystore-v1';
/** The pre-release builds' derivation; wallets made with it are converted (their keys kept as imported seeds). */
export const PRE_RELEASE_KEYSTORE_ID = 'provisional-0';
export const PRE_RELEASE_WALLET_KIND = 'nb-gui-wallet';
export const CONVERTED_NOTICE =
  'This wallet was made by a pre-release build and has been converted to the shared .neuwallet format. Its keys and addresses are unchanged, but its earlier recovery words no longer restore it: save a new .neuwallet backup, or create a new wallet with new words and move the funds to it.';

/** Normalised words: lower case, single spaces. */
export function normalizePhrase(phrase: string): string {
  return phrase.normalize('NFKC').trim().toLowerCase().split(/\s+/).join(' ');
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** The shared keystore, run by the wallet core module. */
export function coreKeystore(core: Core): PhraseKeystore {
  return {
    id: KEYSTORE_ID,
    final: true,
    newPhrase: () => core.newPhrase(),
    validatePhrase: (p) => core.isPhrase(normalizePhrase(p)),
    walletFromPhrase: (phrase, o) => core.walletFromPhrase(normalizePhrase(phrase), o),
    phraseOf(payload) {
      const entropy = payload.hd?.entropy;
      if (!entropy) return null;
      const bytes = hexBytes(entropy);
      try {
        return core.phraseFromEntropy(bytes);
      } finally {
        bytes.fill(0);
      }
    },
  };
}

/** Whether a stored wallet file (or a backup of one) is a pre-release build's. */
export function isPreReleaseWalletText(text: string): boolean {
  try {
    const v = JSON.parse(text) as { kind?: unknown; vault?: { kind?: unknown } };
    return v?.kind === PRE_RELEASE_WALLET_KIND || v?.vault?.kind === PRE_RELEASE_WALLET_KIND;
  } catch {
    return false;
  }
}

/** Positions to ask back when verifying a written-down phrase: `count` distinct 1-based word numbers. */
export function verificationPositions(count = 4, random: (n: number) => number = (n) => Math.floor(Math.random() * n)): number[] {
  const out = new Set<number>();
  while (out.size < count) out.add(random(PHRASE_WORDS) + 1);
  return [...out].sort((a, b) => a - b);
}
