// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import { useState } from 'react';
import { copyText } from '../api';
import { tr } from '../../shared/i18n';

export function CopyButton({ text, label = tr('Copy') }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn small"
      aria-label={label}
      onClick={async () => {
        try {
          await copyText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard may be unavailable */
        }
      }}
    >
      {done ? tr('Copied') : label}
    </button>
  );
}
