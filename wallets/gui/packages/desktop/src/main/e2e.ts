/**
 * The end-to-end test's stand-in for the native dialogs, which no test driver can click. Active only when the
 * environment names a control folder (`NB_GUI_E2E_DIR`, set by e2e/run.mjs); a normal start never sets it.
 *
 * - Confirmations are answered from `<dir>/confirm` ("yes" by default, "no" to refuse) and logged in `dialogs.log`.
 * - "Open" takes the path written in `<dir>/next-open` (consumed), or cancels when there is none.
 * - "Save" writes into `<dir>/saved/` under the dialog's default name and logs it.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

export const E2E_DIR = process.env['NB_GUI_E2E_DIR'] || '';

function log(line: string): void {
  appendFileSync(join(E2E_DIR, 'dialogs.log'), `${line.replace(/\n/g, ' | ')}\n`);
}

export function e2eConfirm(text: { message: string; detail: string }): boolean {
  const file = join(E2E_DIR, 'confirm');
  const answer = existsSync(file) ? readFileSync(file, 'utf8').trim() : 'yes';
  log(`confirm ${answer}: ${text.message} -- ${text.detail}`);
  return answer !== 'no';
}

export function e2eOpenPath(): string | null {
  const file = join(E2E_DIR, 'next-open');
  if (!existsSync(file)) return null;
  const path = readFileSync(file, 'utf8').trim();
  rmSync(file);
  log(`open ${path}`);
  return path || null;
}

export function e2eSavePath(defaultName: string): string {
  const dir = join(E2E_DIR, 'saved');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, basename(defaultName));
  log(`save ${path}`);
  return path;
}
