import { useEffect, useState } from 'react';
import type { PaymentInput } from '../../shared/ipc';
import { call } from '../api';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { isAmountText } from '../lib/format';
import { useApp, useTreasury } from '../state';
import { tr } from '../../shared/i18n';

/** A new payment: becomes a proposal (an nb-wallet pending-spend file) for the signers. */
export function TreasuryPay() {
  const { actions } = useApp();
  const t = useTreasury()!;
  const [rows, setRows] = useState<PaymentInput[]>([{ address: '', amount: '' }]);
  const [rate, setRate] = useState('1');
  const [note, setNote] = useState('');
  const [estimates, setEstimates] = useState<Record<string, number> | null>(null);

  useEffect(() => {
    call((a) => a.wallet.feeEstimates(t.id))
      .then(setEstimates)
      .catch(() => setEstimates(null));
  }, [t.id]);

  const prefix = t.network === 'mainnet' ? 'neu1' : t.network === 'testnet' ? 'tneu1' : 'rneu1';
  const valid = rows.length > 0 && rows.every((r) => r.address.trim().startsWith(prefix) && isAmountText(r.amount)) && /^\d+$/.test(rate) && Number(rate) >= 1;

  const create = async () => {
    const p = await actions.run(() =>
      call((a) => a.proposal.create({ treasuryId: t.id, payments: rows.map((r) => ({ address: r.address.trim(), amount: r.amount.trim() })), feePerByte: rate, ...(note.trim() ? { note: note.trim() } : {}) })),
    );
    if (p) {
      setRows([{ address: '', amount: '' }]);
      setNote('');
      actions.setRoute('ms-proposals');
    }
  };

  return (
    <div>
      <h2>
        {tr('New')}{' '}<span className="hl">{tr('payment')}</span>
      </h2>
      <p>
        {tr('The payment becomes a proposal: an unsigned transaction in the same pending-payment file (')}<code>{tr('.neupay')}</code>) <code>{tr('nb-wallet multisig-pay')}</code> {tr('writes. Nothing leaves the treasury until')}{' '}{t.m} {tr('of the')}{' '}{t.n} {tr('signers have signed it on their own devices.')}</p>
      <div className="panel">
        {rows.map((r, i) => (
          <div className="grid2" key={i}>
            <Field id={`to${i}`} label={tr('Recipient {0} ({1}…)', { 0: i + 1, 1: prefix })}>
              <input id={`to${i}`} type="text" value={r.address} onChange={(e) => setRows((all) => all.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} />
            </Field>
            <Field id={`amt${i}`} label={tr('Amount (NEU, at least 0.00016023)')}>
              <div className="row" style={{ flexWrap: 'nowrap' }}>
                <input id={`amt${i}`} type="text" inputMode="decimal" value={r.amount} onChange={(e) => setRows((all) => all.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                {rows.length > 1 && (
                  <button type="button" className="btn small danger" onClick={() => setRows((all) => all.filter((_, j) => j !== i))}>
                    {tr('Remove')}</button>
                )}
              </div>
            </Field>
          </div>
        ))}
        <button type="button" className="btn small" disabled={rows.length >= 254} onClick={() => setRows((all) => [...all, { address: '', amount: '' }])}>
          {tr('Add a recipient')}</button>
        <div className="grid2" style={{ marginTop: 16 }}>
          <Field id="rate" label={tr('Fee rate (base units per byte, at least 1)')} hint={estimates ? tr('Chain API estimates: {0}', { 0: Object.entries(estimates).map(([k, v]) => `${k} blocks ${v}`).join(', ') }) : tr('The fee is the larger of 0.0001 NEU and the signed size times this rate.')}>
            <input id="rate" type="text" inputMode="numeric" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
          <Field id="note" label={tr('Note (kept on this device only)')}>
            <input id="note" type="text" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <button type="button" className="btn primary" disabled={!valid} onClick={() => void create()}>
          {tr('Create the proposal')}</button>
      </div>
      <Notice kind="info">
        {tr('Coins are chosen as nb-wallet chooses them (largest first) and the change returns to the treasury. A payment that would need more than')}{' '}{t.maxInputs} {tr('inputs is refused: the signed transaction would pass the 100,000-byte limit.')}</Notice>
    </div>
  );
}
