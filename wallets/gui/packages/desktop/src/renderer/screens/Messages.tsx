import { useEffect, useState } from 'react';
import { NETWORK_LIST, type NetworkName } from '../../shared/ipc';
import type { AddressRow } from '../../shared/walletTypes';
import { call } from '../api';
import { CopyButton } from '../components/CopyButton';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { useApp, useWallet } from '../state';
import { tr } from '../../shared/i18n';

/**
 * Sign and verify messages with an address's ML-DSA-65 key. The signature text carries the public
 * key (an address holds only its hash): 7,016 base64 characters.
 */
export function Messages() {
  const { state, actions } = useApp();
  const w = useWallet();
  const [addresses, setAddresses] = useState<AddressRow[]>([]);
  const [address, setAddress] = useState('');
  const [message, setMessage] = useState('');
  const [signature, setSignature] = useState('');
  const [vNet, setVNet] = useState<NetworkName>(state.options?.network ?? 'testnet');
  const [vAddress, setVAddress] = useState('');
  const [vMessage, setVMessage] = useState('');
  const [vSig, setVSig] = useState('');
  const [verdict, setVerdict] = useState<boolean | null>(null);

  useEffect(() => {
    if (w) void call((a) => a.wallets.addresses(w.id)).then((l) => setAddresses(l.filter((x) => !x.change)), () => setAddresses([]));
  }, [w?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <h2>
        {tr('Sign and')}{' '}<span className="hl">{tr('verify')}</span> {tr('messages')}</h2>
      <p>
        {tr('A signed message proves that you hold the key of an address, without spending anything. The hash is domain-separated (tag')}{' '}<code>{tr('NeuralBlock signed message v1')}</code> {tr('and the network\'s prefix), so a message signature can never be a transaction signature.')}</p>
      <div className="grid2">
        <div className="panel">
          <h3>{tr('Sign')}</h3>
          {!w ? (
            <Notice kind="info">{tr('Open a wallet first.')}</Notice>
          ) : (
            <>
              <Field id="s-a" label={tr('Address')}>
                <select id="s-a" value={address} onChange={(e) => setAddress(e.target.value)}>
                  <option value="">{tr('choose…')}</option>
                  {addresses.map((a) => (
                    <option key={a.address} value={a.address}>
                      {a.label ? `${a.label}: ` : ''}
                      {a.address}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="s-m" label={tr('Message')}>
                <textarea id="s-m" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
              </Field>
              <button
                type="button"
                className="btn primary"
                disabled={!address || !w.unlocked}
                onClick={async () => setSignature((await actions.run(() => call((a) => a.wallets.signMessage({ id: w.id, address, message })))) ?? '')}
              >
                {tr('Sign')}</button>
              {!w.unlocked && <Notice kind="warn">{tr('Unlock the wallet to sign.')}</Notice>}
              {signature && (
                <>
                  <textarea readOnly rows={3} value={signature} />
                  <CopyButton text={signature} label={tr('Copy signature')} />
                </>
              )}
            </>
          )}
        </div>
        <div className="panel">
          <h3>{tr('Verify')}</h3>
          <Field id="v-n" label={tr('Network')}>
            <select id="v-n" value={vNet} onChange={(e) => setVNet(e.target.value as NetworkName)}>
              {NETWORK_LIST.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </Field>
          <Field id="v-a" label={tr('Address')}>
            <input id="v-a" type="text" value={vAddress} onChange={(e) => setVAddress(e.target.value)} />
          </Field>
          <Field id="v-m" label={tr('Message')}>
            <textarea id="v-m" rows={3} value={vMessage} onChange={(e) => setVMessage(e.target.value)} />
          </Field>
          <Field id="v-s" label={tr('Signature')}>
            <textarea id="v-s" rows={3} value={vSig} onChange={(e) => setVSig(e.target.value)} />
          </Field>
          <button
            type="button"
            className="btn primary"
            disabled={!vAddress || !vSig}
            onClick={async () => setVerdict((await actions.run(() => call((a) => a.wallets.verifyMessage({ network: vNet, address: vAddress.trim(), message: vMessage, signature: vSig.trim() })))) ?? null)}
          >
            {tr('Verify')}</button>
          {verdict === true && <Notice kind="ok">{tr('The signature is valid: the holder of this address\'s key signed exactly this message.')}</Notice>}
          {verdict === false && <Notice kind="error">{tr('The signature does not match this address and message.')}</Notice>}
        </div>
      </div>
    </div>
  );
}
