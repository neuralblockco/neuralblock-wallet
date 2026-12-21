/** The wallet core is loaded only when its SHA-256 is the one built into the app. */
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { defaultWasmPath } from '@neuralblock/gui-core/node';
import { CoreIntegrityError, loadVerifiedCore, sha256Hex, wasmPath } from '../src/main/services/core';

const dir = mkdtempSync(join(tmpdir(), 'nbt-core-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('wallet core integrity', () => {
  const original = defaultWasmPath();
  const expected = sha256Hex(readFileSync(original));

  it('loads a core whose hash matches the build', async () => {
    const copy = join(dir, 'nb_wasm.wasm');
    copyFileSync(original, copy);
    const { core, sha256 } = await loadVerifiedCore(copy, expected);
    expect(sha256).toBe(expected);
    expect(core.newSeed()).toHaveLength(32);
  });

  it('refuses a core with one byte changed', async () => {
    const bytes = readFileSync(original);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
    const tampered = join(dir, 'tampered.wasm');
    writeFileSync(tampered, bytes);
    await expect(loadVerifiedCore(tampered, expected)).rejects.toThrow(CoreIntegrityError);
    await expect(loadVerifiedCore(tampered, expected)).rejects.toThrow(/not the one this build was made with/);
  });

  it('refuses a missing core and a build without a checksum', async () => {
    await expect(loadVerifiedCore(join(dir, 'absent.wasm'), expected)).rejects.toThrow(/missing/);
    await expect(loadVerifiedCore(original, '')).rejects.toThrow(/no valid checksum/);
  });

  it('finds the core next to the packaged app, or in wallets/core-js in development', () => {
    expect(wasmPath({ packaged: true, resourcesPath: '/r', appPath: '/a' }, {})).toBe(join('/r', 'nb_wasm.wasm'));
    expect(wasmPath({ packaged: false, resourcesPath: '/r', appPath: '/w/wallets/gui/packages/desktop' }, {})).toBe(join('/w/wallets/core-js/nb_wasm.wasm'));
    expect(wasmPath({ packaged: false, resourcesPath: '/r', appPath: '/x' }, { NB_WASM_PATH: '/y/core.wasm' })).toBe('/y/core.wasm');
  });
});
