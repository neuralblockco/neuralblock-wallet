/**
 * Where the bundled `nb-node` is.
 * - Packaged: `<resources>/bin/nb-node[.exe]` (electron-builder `extraResources`, staged by
 *   scripts/dist.mjs from `NB_NODE_BIN` or node/target/release, built by `cargo build --release -p nb-node`).
 * - Development: `NB_NODE_BIN`, else node/target/release/nb-node[.exe] of this repository.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function nodeBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'nb-node.exe' : 'nb-node';
}

export function nodeBinaryPath(o: { packaged: boolean; resourcesPath: string; appPath: string }, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const name = nodeBinaryName(platform);
  if (o.packaged) return join(o.resourcesPath, 'bin', name);
  if (env['NB_NODE_BIN']) return resolve(env['NB_NODE_BIN']);
  // packages/desktop → wallets/gui → wallets → repository root
  return resolve(o.appPath, '..', '..', '..', '..', 'node', 'target', 'release', name);
}

export function nodeBinaryExists(path: string): boolean {
  return existsSync(path);
}
