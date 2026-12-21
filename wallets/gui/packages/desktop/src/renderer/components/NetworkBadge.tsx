// Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0.
import type { NetworkName } from '../../shared/ipc';
import { tr } from '../../shared/i18n';

/** The treasury's network as a status pill; mainnet stands out, testnet and regtest are marked as test chains. */
export function NetworkBadge({ network }: { network: NetworkName }) {
  return (
    <span className={`pill ${network}`} role="status" aria-label={`network ${network}`}>
      {network === 'mainnet' ? tr('Mainnet') : network === 'testnet' ? tr('Testnet (no value)') : tr('Regtest (local)')}
    </span>
  );
}
