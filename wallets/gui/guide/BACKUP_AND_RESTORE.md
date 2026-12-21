<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# Backup and restore

A treasury is recovered from **its descriptor** (public) and **m of its keys**. Nothing else is
needed: balances and history come from the chain, proposals can be made again.

## What to keep

| item | where it comes from | secret? | keep |
| --- | --- | --- | --- |
| Key line `mldsa65:<64 hex>` | Signers → *Show key line* | **yes: it is the key** | on paper, in a safe place; never in a file, message or photo |
| Signer vault file (`.neuwallet`) | Signers → *Export vault file* | encrypted with your password | on separate storage; the password elsewhere |
| Descriptor (`.neutreasury`) | Ceremony → *Save the descriptor* | no | with every member, several copies |
| Receipts | Ceremony → *Save my receipt*, and the others' | no | with the descriptor |

The key line is the same format as `nb-wallet`'s key file, so a member can also restore into the
CLI (`nb-wallet import mldsa65:…`) and sign with `nb-wallet multisig-sign`.

## Restore a member

1. Install NEU GUI Wallet.
2. Signers → *Import a vault file* (then unlock with its password), or *Import an nb-wallet key*
   (the key line, and a new password).
3. Chain API → set the URLs for the treasury's network.
4. Ceremony → *Join / verify* → open the descriptor, check the address against your records,
   *Confirm*. Refresh the overview: the chain id is pinned again.
5. Proposals in flight: ask another member for the current pending file and open it.

## What a backup cannot do

- Bring back a key whose vault, password and key line are all lost. With fewer than m keys left the
  funds cannot move: move them to a new treasury while m keys still exist.
- Undo a key that leaked: anyone with it is a member. With m − 1 or fewer leaked keys, create a new
  treasury and move the funds.
