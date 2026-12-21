/**
 * Loads the wallet core (`nb_wasm.wasm`, the node's own transaction code) in the main process.
 * Every signature, sighash, witness, lock and address the app produces comes from it.
 *
 * Where the module comes from:
 * - a packaged build: `<resources>/nb_wasm.wasm` (electron-builder `extraResources`, staged from
 *   wallets/core-js by scripts/dist.mjs);
 * - development: `NB_WASM_PATH`, else wallets/core-js/nb_wasm.wasm next to this workspace.
 *
 * Its SHA-256 is fixed at build time (electron.vite.config.ts hashes wallets/core-js/nb_wasm.wasm
 * and embeds the hash as `__NB_WASM_SHA256__`). At start the file is hashed again and the app
 * refuses to run when the two differ: a replaced or damaged core never signs anything.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadCore, type Core } from '@neuralblock/core';

export interface CoreLocation {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
}

export class CoreIntegrityError extends Error {
  override readonly name = 'CoreIntegrityError';
}

export function wasmPath(loc: CoreLocation, env: NodeJS.ProcessEnv = process.env): string {
  if (loc.packaged) return join(loc.resourcesPath, 'nb_wasm.wasm');
  if (env['NB_WASM_PATH']) return resolve(env['NB_WASM_PATH']);
  // packages/desktop → wallets/gui → wallets → wallets/core-js
  return resolve(loc.appPath, '..', '..', '..', 'core-js', 'nb_wasm.wasm');
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Reads the module at `path`, checks its SHA-256 against `expectedSha256` (the build's), and
 * instantiates it. Throws `CoreIntegrityError` on a missing file or a different hash.
 */
export async function loadVerifiedCore(path: string, expectedSha256: string): Promise<{ core: Core; sha256: string; path: string }> {
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) throw new CoreIntegrityError('this build carries no valid checksum of the wallet core');
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (e) {
    throw new CoreIntegrityError(`the wallet core is missing (${path}): ${e instanceof Error ? e.message : String(e)}`);
  }
  const sha256 = sha256Hex(bytes);
  if (sha256 !== expectedSha256) {
    throw new CoreIntegrityError(`the wallet core ${path} is not the one this build was made with (SHA-256 ${sha256}, expected ${expectedSha256})`);
  }
  return { core: await loadCore(new Uint8Array(bytes)), sha256, path };
}

let loaded: Promise<{ core: Core; sha256: string; path: string }> | undefined;

/** The core of this process, loaded and verified once. */
export function getCore(loc: CoreLocation, expectedSha256: string): Promise<{ core: Core; sha256: string; path: string }> {
  loaded ??= loadVerifiedCore(wasmPath(loc), expectedSha256);
  return loaded;
}
