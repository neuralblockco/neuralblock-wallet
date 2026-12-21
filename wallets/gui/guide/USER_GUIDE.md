<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# NEU GUI Wallet: user guide

NEU GUI Wallet holds NEU in an m-of-n multisig: n members each keep one key, and any m of them
together can move funds. Keys are post-quantum (ML-DSA-65). The app never sends a key anywhere;
members coordinate by exchanging files (email, a shared folder, a USB stick: the files are public
data, every signature in them is checked).

## 1. Install and first start

Install the package for your system from a release you have verified (checksum or signature).
On first start the app opens on *Home*, which lists the three steps below.

Under **Chain API**, give the address of at least one NEU chain API per network you use, in
failover order, and press *Test*. An API reports its network and the chain id; a URL that reports
another network is never used.

NeuralBlock's file types, the same in `nb-wallet` and the web wallet: `.neuwallet` (keys and
signer vaults), `.neutreasury` (treasury descriptors), `.neupay` (pending payments); public key
files are `.pub`. Double-clicking a `.neupay`, `.neutreasury` or `.neuwallet` file opens it in NEU
Treasury: a payment opens in the treasury it belongs to, a descriptor under *Ceremony → Join* for
your own check, a vault file is added to *Signers*. Older `.txt` and `.json` files still open.

## 2. Concepts

- **Signer**: your key, in a vault encrypted with your password. One signer can belong to several
  treasuries, on any network.
- **Treasury**: m, the n public keys in a fixed order, and a network. Its address starts with
  `neu1p` (mainnet), `tneu1p` (testnet) or `rneu1p` (regtest).
- **Descriptor**: the treasury's public configuration file, `.neutreasury` (also `nb-wallet`'s format).
- **Proposal**: a payment waiting for signatures; a pending-payment file, `.neupay` (also `nb-wallet`'s).
- **Receipt**: a member's signed statement that they checked the treasury.

## 3. Create your signer

*Signers* → *Create a signer*: a label (for you) and a strong password. The signer is created and
unlocked. Then, at once:

1. *Export vault file* (a `.neuwallet` file) and keep it on separate storage (it is encrypted with your password);
2. *Show key line*, and write the `mldsa65:…` line on paper. It is the key itself: anyone who
   reads it can sign as you. Never photograph it or store it in a file.

Already using `nb-wallet`? *Import an nb-wallet key* takes the `mldsa65:…` line from your CLI key
file. Moving to a new computer? *Import a vault file*.

The signer locks itself after 10 minutes without activity, after 8 hours in any case, and when the
computer locks or sleeps.

## 4. The creation ceremony

See also the [ceremony runbook](CEREMONY_RUNBOOK.md) for a call agenda.

1. **Every member**: *Signers* → *Public key file*, and send the file to the coordinator.
   (CLI members: `nb-wallet public-key > name.pub`.)
2. **Coordinator**: *Ceremony* → *Coordinate a new treasury*. Choose the **network** (it cannot be
   changed later), a name, add the key files, put them in order (the order is part of the
   address), set m, *Assemble*, and *Save the descriptor file*. Send it to every member.
3. **Every member**, on their own device with their signer unlocked: *Ceremony* → *Join / verify*
   → *Open the descriptor file*. The app computes the address and the lock itself and shows your
   place among the keys. On a call or in person, every member reads out the **address**, the
   **lock** (in groups of four) and the **key fingerprints**; all must match. Tick the box and
   *Confirm and sign my receipt*. Save the receipt and send it to the coordinator.
4. **Coordinator** (and anyone else): *Ceremony* → *Receipts* → *Add a receipt file* for each.
   When all n members confirmed, the app says so. Only then fund the treasury.

## 5. Receive

*Overview* shows the address (and a QR code), the spendable balance, outputs still unconfirmed or
maturing (mining rewards mature after 200 blocks), and the history. Each input a payment spends
carries a large post-quantum witness, so one payment can spend only a limited number of outputs
(shown on the screen, e.g. 9 for a 2-of-3): prefer a few large deposits to many small ones.

## 6. Pay

*New payment*: recipients and amounts (at least 0.00016023 NEU each), a fee rate (1 base unit per
byte is the relay minimum; the fee is never below 0.0001 NEU). *Create the proposal* picks coins as
`nb-wallet` does and returns change to the treasury. A payment that would not fit in one
transaction is refused.

## 7. Sign and send

*Proposals* lists every proposal and its signatures.

- *Review and sign* opens a system dialog with what the signature commits to: every input, every
  output (change marked), the fee and the transaction id. Read it; the app cannot draw over it.
- *Save the file for the other signers*, and send it on. Each signer opens it (*Open a
  payment (.neupay)*), signs, and sends it back or on. Opening another copy of the same proposal
  merges its signatures. CLI signers use `nb-wallet multisig-sign` on the same file.
- When m signers have signed, the proposal is *ready*: anyone presses *Broadcast* (or runs
  `nb-wallet multisig-send`). *Check confirmation* follows it into a block.

*Abandon on this device* only hides a proposal here; it is not a cancellation. To cancel a payment
for good, spend one of its inputs in another payment.

## 8. Recovery

The treasury needs the descriptor and m keys. Keep the descriptor with every member (it is public)
and each key in its vault file and on paper. To rebuild a member's device: install, import the
vault file (or the key line), open the descriptor under *Join*, confirm again.

## 9. Troubleshooting

- *"the chain API reports chain id …, but this treasury was pinned to …"*: a configured URL points
  at another chain (or a reset regtest). Fix the URLs; the app refuses to sign or send until they
  agree.
- *"input N does not spend an output of this multisig"*: the file is not this treasury's payment.
  Do not sign it.
- *"the spend needs K inputs … more than one transaction holds"*: pay less, or first consolidate
  (pay a large amount from the treasury to itself).
- *"the chain API refused the transaction: …"*: the reason comes from the node (an input already
  spent, a fee too low, an immature coinbase).
