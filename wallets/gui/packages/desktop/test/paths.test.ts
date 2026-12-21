import { describe, expect, it } from 'vitest';
import { baseName, hidePaths } from '../src/shared/paths';
import { decodeError, encodeError } from '../src/shared/ipc';

describe('no full paths in the interface', () => {
  it('shortens POSIX, home and Windows paths to their last part', () => {
    expect(hidePaths('nb-node is not at /private/tmp/x/node/target/release/nb-node: missing')).toBe('nb-node is not at nb-node: missing');
    expect(hidePaths('open ~/Library/Application Support/NB/lanes/root.lane failed')).toBe('open root.lane failed');
    expect(hidePaths('C:\\Users\\me\\AppData\\nb-node.exe exited')).toBe('nb-node.exe exited');
  });
  it('leaves URLs, ratios and plain words alone', () => {
    const s = 'https://huggingface.co/datasets/a/b.zst at 3/4, and/or 1/2';
    expect(hidePaths(s)).toBe(s);
  });
  it('keeps paths out of IPC errors', () => {
    expect(decodeError(encodeError(new Error("ENOENT: no such file, open '/Users/me/x/wallet.json'"))).message).toBe("ENOENT: no such file, open 'wallet.json'");
  });
  it('names the last part', () => {
    expect(baseName('/a/b/nb-node')).toBe('nb-node');
    expect(baseName('C:\\a\\nb-node.exe')).toBe('nb-node.exe');
  });
});
