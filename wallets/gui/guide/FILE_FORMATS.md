# File formats, and working with `nb-wallet`

NEU GUI Wallet reads and writes the files of `nb-wallet`'s post-quantum multisig commands
(`neuralblock/node/crates/nb-wallet/src/multisig.rs`). CLI members and desktop members share one treasury and
one proposal: either tool can create, sign, combine or send.

On testnet and regtest, CLI members put `--testnet` or `--regtest` before the command (for
example `nb-wallet --testnet multisig-sign pending.neupay`): it sets the address prefix and the node's
port, and the CLI checks the node's network first.

## File names

| contents | extension | CLI default | desktop default | also opens |
| --- | --- | --- | --- | --- |
| key file, signer vault | `.neuwallet` | `wallet.neuwallet` | `neu-signer-<id>.neuwallet` | `.json` |
| multisig descriptor | `.neutreasury` | `multisig.neutreasury` | `<name>.neutreasury`; CLI form `multisig.neutreasury` | `.txt` |
| pending payment (proposal) | `.neupay` | `pending.neupay` | `pending-<id>.neupay` | `.txt` |
| public key | `.pub` | (stdout) | `neu-key-<id>.pub` | `.txt` |
| ceremony receipt | `.txt` | (none) | `neu-receipt-<treasury>-<key>.txt` | |

Only the names changed: the contents below are the same text (or JSON) as before. The app's own
files follow the same rule (`signers/<id>.neuwallet`, `treasuries/<id>.neutreasury`,
`proposals/<treasury>-<proposal>.neupay`, all JSON); files of earlier versions named `.json` are
renamed on the first start. The installers register `.neupay`, `.neutreasury` and `.neuwallet`
with the operating system, so a double click opens them in NEU GUI Wallet.

All files are UTF-8 text, one item per line. Readers trim lines, skip blank lines and lines that
start with `#`, and ignore lines they do not know.

## Public key file (ceremony input)

The hex of one ML-DSA-65 public key (1,952 bytes, 3,904 hex digits), nothing else.

| tool | writes it | reads it |
| --- | --- | --- |
| CLI | `nb-wallet public-key > alice.pub` | `nb-wallet multisig-create M alice.pub bob.pub …` |
| desktop | Signers → *Public key file* | Ceremony → Coordinate → *Add a public key file* |

## Descriptor (`.neutreasury`): the treasury's public configuration

```text
nb-multisig 1
network testnet              desktop only: the network, fixed at creation
name Foundation reserve      desktop only
member 0 Alice               desktop only: a label per key index
m 2
key <public key hex>
key <public key hex>
key <public key hex>
```

- The CLI writes the header, `m` and the `key` lines (`multisig-create`). The desktop adds
  `network`, `name` and `member` lines; the CLI's parser ignores them, so a desktop descriptor works
  with `nb-wallet multisig-address`, `-balance` and `-pay` as it is.
- **The order of the `key` lines is part of the lock**: the lock is the core's
  `multisigLock(m, keys)` (the CLI's `multisig_lock_data`), and the address `neu1p…` /
  `tneu1p…` / `rneu1p…` is that lock on the network.
- Desktop: Ceremony → *Save the descriptor* writes the desktop form; *Save for nb-wallet
  (multisig.neutreasury)* writes exactly what `multisig-create` would have written.
- A CLI descriptor carries no network: when you open one under Ceremony → Join, choose the network.

## Pending payment (`.neupay`): a proposal

```text
nb-multisig-pending 1
chain <chain id hex>
tx <unsigned transaction hex>
spent <amount> <lock type> <lock data hex>      one per input, in input order
sig <input> <key index> <signature hex>         any number, any order
m 2
key <public key hex>                             the descriptor's m and keys
```

The desktop writes this file byte for byte as the CLI's `Pending::to_text` does (signatures in
(input, key) order), so a file can go back and forth any number of times.

| step | CLI | desktop |
| --- | --- | --- |
| create | `nb-wallet multisig-pay multisig.neutreasury ADDRESS AMOUNT … --out pending.neupay` | *New payment* → *Create the proposal* (same coin selection, outputs, fee and bytes as the CLI) |
| check and sign | `nb-wallet multisig-sign pending.neupay` (prints inputs, outputs, fee; signs every input) | Proposals → *Open a payment (.neupay)* → *Review and sign* (native dialog with inputs, outputs, fee) |
| pass on | send the file | *Save the file for the other signers* |
| combine | (sign the same file in turn) | opening another copy of a known proposal merges its signatures |
| send | `nb-wallet multisig-send pending.neupay` once every input has m signatures | *Broadcast* once the proposal is *ready* |

Checks both tools make before anything is shown or signed: the `chain` line is the network's chain
id (desktop: the id pinned for the treasury), one `spent` line per input, every input spends an
output of the descriptor's type-4 lock. The desktop also requires the descriptor to be the
treasury's own (same m, same keys, same order), outputs not above inputs, known lock types, and the
signed size within 100,000 bytes. Signatures that do not verify are ignored by both.

`proposal id` in the desktop is the txid of the unsigned transaction: signatures never change it,
so every copy of one proposal has the same id.

## Ceremony receipt (desktop)

```text
nb-treasury-receipt 1
network testnet
address tneu1p…
lock <lock data hex>
descriptor <sha256 of the CLI form of the descriptor>
m 2
n 3
signer <key index>
signer-key <hex of the signer key's type-3 lock data>
confirmed <ISO time>
signature <ML-DSA-65 signature hex>
```

The signature is the member's key's signature over the SHA-256 of the lines above it. Any device
holding the descriptor checks it with the core. `signer-key` is what `nb-wallet lock` prints for
the same key, so a CLI member can recognise their key. The CLI has no receipt command: a CLI-only
member confirms the address aloud and the coordinator records it.

## Signer vault (desktop, `.neuwallet`)

JSON: `version`, `kind: "nb-treasury-signer"`, `label`, `publicKeyHash`, `publicKey`, the argon2id
parameters and salt, `createdAt`, and the AES-256-GCM `iv` and `ciphertext` of the 32-byte seed
(the header is the associated data). The paper backup of a signer is the CLI's key line
`mldsa65:<seed hex>`, which `nb-wallet import` and Signers → *Import an nb-wallet key* both read.
