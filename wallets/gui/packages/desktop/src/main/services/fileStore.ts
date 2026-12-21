// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * JSON file store under `<userData>/<network>/`. Atomic writes (tmp + fsync + rename, then an
 * fsync of the directory where the platform allows one), 0600 permissions, every read validated
 * by a guard before it is trusted.
 */
import { mkdirSync, promises as fs } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import type { Guard } from '../../shared/guards';

/** Per-process sequence for temp names: two writes of the same file in the same millisecond must not share a temp file (the first rename would take the second writer's file away). */
let writeSeq = 0;

/** Thrown by `readJson` when a file exists but cannot be trusted (not JSON, or not the expected shape); never for an absent file. */
export class CorruptFileError extends Error {
  override readonly name = 'CorruptFileError';
  constructor(
    readonly file: string,
    detail: string,
  ) {
    super(`${file}: ${detail}`);
  }
}

/**
 * Durability of a rename-replaced file: the directory entry must reach the disk too. Windows
 * cannot open a directory for fsync (EISDIR / EPERM / EINVAL), so the directory step is skipped
 * there; the file's own fsync still applies on every platform.
 */
async function fsyncDirectory(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(dir, 'r');
    await handle.sync();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EISDIR' && code !== 'EPERM' && code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EBADF') throw e;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * `rename` over a file another handle has open fails on Windows with EPERM / EBUSY / EACCES
 * (a concurrent `readJson` of the same store file, an indexer, an antivirus scan). The read is
 * over in milliseconds, so the replacement is retried briefly before the error propagates; on
 * other platforms the first attempt succeeds and the helper is a plain rename.
 */
async function renameReplacing(from: string, to: string): Promise<void> {
  const attempts = process.platform === 'win32' ? 20 : 1;
  for (let n = 1; ; n++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (n >= attempts || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, 25 * n));
    }
  }
}

export class FileStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  path(name: string): string {
    if (name !== basename(name) || name.includes('..')) throw new Error('bad file name');
    return join(this.dir, name);
  }

  async readJson<T>(name: string, guard: Guard<T>, revive?: (v: unknown) => unknown): Promise<T | null> {
    let text: string;
    try {
      text = await fs.readFile(this.path(name), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new CorruptFileError(name, 'not valid JSON');
    }
    if (revive) parsed = revive(parsed);
    if (!guard(parsed)) throw new CorruptFileError(name, 'unexpected contents');
    return parsed;
  }

  /** Write `value` as JSON: temp file, fsync, atomic rename over `name`, directory fsync (power-loss durability). */
  async writeJson(name: string, value: unknown): Promise<void> {
    const text = JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString(10) : v), 2);
    await this.writeBytes(name, text);
  }

  /** Raw bytes (or text) with the same temp + fsync + rename + directory fsync discipline as `writeJson` (profile restore). */
  async writeBytes(name: string, data: Uint8Array | string): Promise<void> {
    const target = this.path(name);
    writeSeq = (writeSeq + 1) % 1_000_000;
    const tmp = `${target}.${process.pid}.${Date.now()}.${writeSeq}.tmp`;
    const handle = await fs.open(tmp, 'w', 0o600);
    try {
      if (typeof data === 'string') await handle.writeFile(data, 'utf8');
      else await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameReplacing(tmp, target);
    await fsyncDirectory(dirname(target));
  }

  /** The raw bytes of `name`, or null when absent (profile backup). */
  async readBytes(name: string): Promise<Uint8Array | null> {
    try {
      return new Uint8Array(await fs.readFile(this.path(name)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  /**
   * Keep a copy of a damaged file beside it (`<name>.corrupt-<timestamp>`), never overwriting an
   * earlier copy and never touching the original. Returns the copy's path.
   */
  async preserveCorrupt(name: string): Promise<string> {
    const source = this.path(name);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    let copy = `${source}.corrupt-${stamp}`;
    for (let n = 1; await this.existsPath(copy); n++) copy = `${source}.corrupt-${stamp}-${n}`;
    await fs.copyFile(source, copy, fs.constants.COPYFILE_EXCL);
    await fs.chmod(copy, 0o600).catch(() => undefined);
    return copy;
  }

  async remove(name: string): Promise<void> {
    try {
      await fs.unlink(this.path(name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }

  /** Atomically replace `to` with the already written `from` (second phase of a two-phase write). */
  async renameInto(from: string, to: string): Promise<void> {
    await renameReplacing(this.path(from), this.path(to));
    await fsyncDirectory(this.dir);
  }

  async exists(name: string): Promise<boolean> {
    return this.existsPath(this.path(name));
  }

  private async existsPath(p: string): Promise<boolean> {
    try {
      await fs.access(p);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Renames every `*<from>` file of this directory to `*<to>` (first start after NeuralBlock's own
   * file extensions were adopted). A file whose new name already exists is left alone. Returns the
   * names it renamed.
   */
  async migrateSuffix(from: string, to: string): Promise<string[]> {
    const done: string[] = [];
    for (const name of await fs.readdir(this.dir)) {
      if (!name.endsWith(from) || name.endsWith('.tmp')) continue;
      const next = name.slice(0, -from.length) + to;
      if (await this.exists(next)) continue;
      await fs.rename(this.path(name), this.path(next));
      done.push(next);
    }
    if (done.length) await fsyncDirectory(this.dir);
    return done;
  }

  async list(prefix: string, suffix = '.json'): Promise<string[]> {
    const names = await fs.readdir(this.dir);
    return names.filter((n) => n.startsWith(prefix) && n.endsWith(suffix) && !n.endsWith('.tmp')).sort();
  }
}
