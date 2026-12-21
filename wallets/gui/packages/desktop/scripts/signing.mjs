// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
/**
 * Code-signing plan for one packaging run, derived from the environment (no I/O, so the branding
 * and signing tests can check it without packaging anything).
 *
 * Signing is OFF unless `NB_GUI_SIGN=1`. Off means: electron-builder is told not to look for a
 * certificate (`CSC_IDENTITY_AUTO_DISCOVERY=false`) and any `CSC_*` material in the environment is
 * withheld from it, so a developer machine with a Developer ID certificate in its login keychain
 * still produces the documented unsigned build.
 *
 * On with macOS as the host, the identity comes from one of
 *   - `NB_GUI_MAC_IDENTITY`: the SHA-1 fingerprint (or the name without its "Developer ID Application:"
 *     prefix) of a certificate already in a keychain on the user search list; electron-builder,
 *     `codesign` and the DMG step all use that keychain through the search list;
 *   - `CSC_LINK` + `CSC_KEY_PASSWORD`: a `.p12` (path or base64) that electron-builder imports into
 *     its own temporary keychain for the duration of the build. Common CI secret names
 *     `APPLE_CERTIFICATE_P12` / `APPLE_CERTIFICATE_PASSWORD` are accepted as aliases.
 * Notarisation (`mac.notarize: true`, app notarised and stapled by electron-builder) is on unless
 * `NB_GUI_SKIP_NOTARIZE=1` and needs `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` (alias: the CI
 * `APPLE_APP_PASSWORD`) and `APPLE_TEAM_ID`. `forceCodeSigning` is turned on so an unsigned result
 * fails the build instead of shipping.
 *
 * On with Windows as the host: electron-builder never signs here (`win.signExecutable: false`);
 * Authenticode, if used, is applied to the finished files afterwards and verified on Windows with
 * scripts/verify-authenticode.ps1. The plan therefore only records that. CI never sets NB_GUI_SIGN. Linux artifacts are not signed; SHA-256 sums are published instead.
 */

const CSC_VARS = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME', 'CSC_KEYCHAIN'];

/** Trim the trailing whitespace a secret picks up when pasted into a web form. */
export function trimSecret(v) {
  return typeof v === 'string' ? v.replace(/\s+$/u, '') : v;
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {NodeJS.Platform} platform
 * @returns {{ sign: boolean, notarize: boolean, mode: string, env: Record<string, string | undefined>, args: string[], errors: string[], notes: string[] }}
 */
export function signingPlan(env, platform = process.platform) {
  const out = { ...env };
  const args = [];
  const errors = [];
  const notes = [];
  const wanted = env.NB_GUI_SIGN === '1';

  if (!wanted) {
    for (const k of CSC_VARS) delete out[k];
    out.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    return { sign: false, notarize: false, mode: 'unsigned', env: out, args, errors, notes };
  }

  if (platform === 'win32') {
    for (const k of CSC_VARS) delete out[k];
    out.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    notes.push('Windows: electron-builder does not sign (win.signExecutable: false); the installer and the portable executable are Authenticode-signed afterwards, if at all, outside electron-builder (a signing service or the maintainer\'s own tool) and verified with scripts/verify-authenticode.ps1');
    return { sign: false, notarize: false, mode: 'windows-post-sign', env: out, args, errors, notes };
  }
  if (platform !== 'darwin') {
    for (const k of CSC_VARS) delete out[k];
    out.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    notes.push(`${platform}: artifacts are not code-signed; publish SHA-256 sums`);
    return { sign: false, notarize: false, mode: 'unsigned', env: out, args, errors, notes };
  }

  // macOS
  const identity = trimSecret(env.NB_GUI_MAC_IDENTITY);
  let cscLink = trimSecret(env.CSC_LINK) || trimSecret(env.APPLE_CERTIFICATE_P12);
  let cscPassword = trimSecret(env.CSC_KEY_PASSWORD) ?? trimSecret(env.APPLE_CERTIFICATE_PASSWORD);
  delete out.CSC_KEYCHAIN;
  if (identity) {
    // Identity in a keychain on the user search list: electron-builder must not import anything.
    for (const k of CSC_VARS) delete out[k];
    out.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
    args.push(`--config.mac.identity=${identity}`);
    notes.push(`macOS: signing with identity ${identity} from the keychain search list`);
  } else if (cscLink) {
    if (cscPassword == null) errors.push('CSC_KEY_PASSWORD (or APPLE_CERTIFICATE_PASSWORD) is required with CSC_LINK / APPLE_CERTIFICATE_P12');
    out.CSC_LINK = cscLink;
    out.CSC_KEY_PASSWORD = cscPassword;
    delete out.CSC_NAME;
    delete out.CSC_IDENTITY_AUTO_DISCOVERY; // electron-builder discovers the identity in the keychain it imports into
    notes.push('macOS: electron-builder imports the certificate from CSC_LINK into a temporary keychain');
  } else {
    errors.push('NB_GUI_SIGN=1 on macOS needs NB_GUI_MAC_IDENTITY (certificate in a keychain on the search list) or CSC_LINK + CSC_KEY_PASSWORD (aliases: APPLE_CERTIFICATE_P12 + APPLE_CERTIFICATE_PASSWORD)');
  }
  args.push('--config.forceCodeSigning=true');

  const notarize = env.NB_GUI_SKIP_NOTARIZE !== '1';
  if (notarize) {
    const appleId = trimSecret(env.APPLE_ID);
    const password = trimSecret(env.APPLE_APP_SPECIFIC_PASSWORD) || trimSecret(env.APPLE_APP_PASSWORD);
    const teamId = trimSecret(env.APPLE_TEAM_ID);
    if (!appleId) errors.push('notarisation needs APPLE_ID (set NB_GUI_SKIP_NOTARIZE=1 to sign without notarising)');
    if (!password) errors.push('notarisation needs APPLE_APP_SPECIFIC_PASSWORD (alias APPLE_APP_PASSWORD)');
    if (!teamId) errors.push('notarisation needs APPLE_TEAM_ID');
    out.APPLE_ID = appleId;
    out.APPLE_APP_SPECIFIC_PASSWORD = password;
    out.APPLE_TEAM_ID = teamId;
    delete out.APPLE_APP_PASSWORD;
    args.push('--config.mac.notarize=true');
    notes.push('macOS: the application is notarised and stapled by electron-builder; the disk image afterwards by scripts/sign-dmg.mjs');
  } else {
    args.push('--config.mac.notarize=false');
    notes.push('macOS: NB_GUI_SKIP_NOTARIZE=1, signed but NOT notarised (Gatekeeper will refuse it on another machine)');
  }
  return { sign: errors.length === 0, notarize, mode: identity ? 'mac-keychain' : 'mac-csc-link', env: out, args, errors, notes };
}

/** Human-readable summary for build logs (never prints a secret). */
export function describePlan(plan) {
  const lines = [`[sign] mode: ${plan.mode}${plan.sign ? '' : ' (electron-builder will not sign)'}`];
  for (const n of plan.notes) lines.push(`[sign] ${n}`);
  if (plan.args.length) lines.push(`[sign] electron-builder args: ${plan.args.join(' ')}`);
  for (const e of plan.errors) lines.push(`[sign] ERROR: ${e}`);
  return lines.join('\n');
}
