/**
 * Node-only helper: loads `@neuralblock/core` from the `nb_wasm.wasm` file on disk (tests, the mock
 * chain, Electron's main process). The renderer never loads the core.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadCore, type Core } from '@neuralblock/core';

/** The path of `nb_wasm.wasm` in the installed `@neuralblock/core` package. */
export function defaultWasmPath(): string {
  return createRequire(import.meta.url).resolve('@neuralblock/core/nb_wasm.wasm');
}

let cached: Promise<Core> | undefined;

/** The core loaded from `path` (default: the installed package's wasm, cached per process). */
export function loadCoreFromFile(path?: string): Promise<Core> {
  if (path) return loadCore(readFileSync(path));
  cached ??= loadCore(readFileSync(defaultWasmPath()));
  return cached;
}
