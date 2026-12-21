// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import type { ReactNode } from 'react';

export function Notice({ kind, children, items }: { kind: 'error' | 'warn' | 'ok' | 'info'; children?: ReactNode; items?: string[] }) {
  return (
    // The web wallet's notice (the web wallet: src/App.tsx `Notice`): notice-danger, -warn, -ok, or plain for info.
    <div className={`notice notice-${kind === 'error' ? 'danger' : kind} ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      {children}
      {items && items.length > 0 && (
        <ul>
          {items.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
