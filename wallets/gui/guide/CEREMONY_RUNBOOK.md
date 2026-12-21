<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# Ceremony runbook: a 2-of-3 treasury

Roles: **C** coordinator (also a member), **M1** and **M2** members. One call, about 30 minutes.

## Before the call

- Everyone installs NEU GUI Wallet from a verified release (or has `nb-wallet` built from the
  repository), and creates a signer with its backups (`.neuwallet` vault file, key line on paper).
- Agree on the network (mainnet for real funds), the name, m, and the order of the members.
- Agree on a channel for reading values aloud that is not the channel the files travel on.

## Session

1. **M1, M2, C**: *Signers* → *Public key file* (CLI: `nb-wallet public-key > name.pub`); send it to C.
2. **C**: *Ceremony* → *Coordinate a new treasury*: network, name, the three files in the agreed
   order, m = 2, *Assemble*, *Save the descriptor file*; send it to M1 and M2.
3. **All**: unlock the signer; *Ceremony* → *Join / verify* → open the descriptor.
4. **All, aloud**: C reads the address; M1 and M2 confirm it character by character from their own
   screens. Then the lock, in groups of four. Then each member reads their own key fingerprint and
   checks that it sits at the agreed place. Any difference: stop, start again from step 1.
5. **All**: tick the box, *Confirm and sign my receipt*, save the receipt, send it to C.
6. **C**: *Receipts* → *Add a receipt file* for M1 and M2. The screen shows *All 3 members
   confirmed*. C sends all three receipts to M1 and M2, who add them too.

CLI members: compute the address with `nb-wallet multisig-address multisig.neutreasury` (add `--testnet`
or `--regtest` before the command on those networks; save the descriptor for them with *Save for
nb-wallet*), and confirm aloud; C records that they confirmed.

## After the call

- Each member keeps the descriptor and the receipts with their backups.
- A small test payment in and out (2 of 3 signing) before the real funds.

## What a receipt proves

That the holder of key *i* saw, on their own device, the treasury with this address, lock and
descriptor, and signed that statement with the key. It does not prove the device was not
compromised, and it does not replace reading the address aloud.
