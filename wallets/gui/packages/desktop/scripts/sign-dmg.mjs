// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Sign, notarise and staple the disk images electron-builder produced. electron-builder has
 * already signed, notarised and stapled the application inside; the image itself is signed here
 * with a secure timestamp, submitted to Apple's notary service and stapled, so Gatekeeper accepts
 * the download offline (`spctl --assess --type open`).
 *
 *   node scripts/sign-dmg.mjs [--skip-notarize]
 *
 * Environment: NB_GUI_MAC_IDENTITY (SHA-1 fingerprint or name of the Developer ID Application
 * certificate in a keychain on the search list; falls back to SIGNING_IDENTITY), and for notarisation APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD (alias APPLE_APP_PASSWORD)
 * and APPLE_TEAM_ID. Each image is submitted with `--wait`; a rejected submission fails the run and
 * its id is printed so `xcrun notarytool log <id>` can be read.
 */
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { trimSecret } from './signing.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(here, '..');

function run(cmd, args, { quietArgs = false } = {}) {
  console.log(`[sign-dmg] $ ${cmd} ${quietArgs ? '…' : args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  if (r.error) throw new Error(`${cmd} could not be started: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed with exit code ${r.status}`);
}

export function signDmgs(opts = {}) {
  if (process.platform !== 'darwin') throw new Error('sign-dmg.mjs runs on macOS only');
  const env = process.env;
  const identity = trimSecret(env.NB_GUI_MAC_IDENTITY) || trimSecret(env.SIGNING_IDENTITY);
  if (!identity) throw new Error('NB_GUI_MAC_IDENTITY (or SIGNING_IDENTITY) is required');
  const notarize = !(opts.skipNotarize ?? env.NB_GUI_SKIP_NOTARIZE === '1');
  const appleId = trimSecret(env.APPLE_ID);
  const password = trimSecret(env.APPLE_APP_SPECIFIC_PASSWORD) || trimSecret(env.APPLE_APP_PASSWORD);
  const teamId = trimSecret(env.APPLE_TEAM_ID);
  if (notarize && !(appleId && password && teamId)) throw new Error('notarisation needs APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD (or APPLE_APP_PASSWORD) and APPLE_TEAM_ID; pass --skip-notarize to sign only');

  const releaseDir = join(pkgDir, 'release');
  const dmgs = existsSync(releaseDir) ? readdirSync(releaseDir).filter((f) => f.endsWith('.dmg')) : [];
  if (dmgs.length === 0) throw new Error('no .dmg under release/');
  for (const f of dmgs) {
    const dmg = join(releaseDir, f);
    // --force: electron-builder may have signed the image already (dmg.sign), but without a timestamp.
    run('codesign', ['--force', '--sign', identity, '--timestamp', dmg]);
    run('codesign', ['--verify', '--strict', '--verbose=2', dmg]);
    if (notarize) {
      run('xcrun', ['notarytool', 'submit', dmg, '--apple-id', appleId, '--password', password, '--team-id', teamId, '--wait'], { quietArgs: true });
      run('xcrun', ['stapler', 'staple', dmg]);
      run('xcrun', ['stapler', 'validate', dmg]);
    }
    console.log(`[sign-dmg] ${f}: signed${notarize ? ', notarised and stapled' : ' (not notarised)'}`);
  }
  return dmgs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  try {
    signDmgs({ skipNotarize: argv.includes('--skip-notarize') ? true : undefined });
  } catch (e) {
    console.error(`[sign-dmg] ${e.message}`);
    process.exit(1);
  }
}
