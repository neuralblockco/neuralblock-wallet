// Copied from the web wallet: the web wallet: src/lib/password.ts ( MIT, neuralblockco);
// MIN_PASSWORD is defined here instead of imported from the web wallet's vault module; `?? 'Too short'` satisfies
// this package's noUncheckedIndexedAccess.
/** The smallest wallet password, as the web wallet's (the web wallet: src/lib/vault.ts MIN_PASSWORD). */
export const MIN_PASSWORD = 6;

/**
 * A rough strength hint for the wallet password (not a security guarantee). The vault accepts any password of at
 * least MIN_PASSWORD characters; Argon2id (64 MiB, 3 passes) slows guessing, but a longer password is always safer.
 */
export interface PasswordStrength {
  /** 0 too short, 1 weak, 2 fair, 3 good, 4 strong. */
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  hint: string;
}

const COMMON = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890', 'password', 'password1', 'qwerty', 'qwerty123',
  'abc123', '111111', '000000', 'letmein', 'iloveyou', 'admin', 'welcome', 'monkey', 'dragon', 'neuralblock', 'wallet',
]);

export function passwordStrength(password: string): PasswordStrength {
  const text = password.normalize('NFKC');
  if (text.length < MIN_PASSWORD) {
    return { score: 0, label: 'Too short', hint: `Use at least ${MIN_PASSWORD} characters.` };
  }
  if (COMMON.has(text.toLowerCase()) || /^(.)\1*$/.test(text)) {
    return { score: 1, label: 'Weak', hint: 'A common or repeated password is guessed first. Choose another.' };
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(text)).length;
  let score = text.length >= 16 ? 3 : text.length >= 12 ? 2 : 1;
  if (classes >= 3 || (text.length >= 20 && /\s/.test(text))) score += 1;
  const s = Math.min(4, score) as PasswordStrength['score'];
  const label = ['Too short', 'Weak', 'Fair', 'Good', 'Strong'][s] ?? 'Too short';
  const hint = s >= 4
    ? 'Strong. Keep it separate from the backup file.'
    : 'Longer is safer: a phrase of several words is easy to remember and hard to guess.';
  return { score: s, label, hint };
}
