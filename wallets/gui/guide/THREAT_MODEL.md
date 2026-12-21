<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# Threat model

What NEU GUI Wallet protects, against whom, and what it leaves open. Read this before holding
meaningful funds. "The API" is the NEU chain API the wallet reads from and broadcasts through.

## Assets and goals

| asset | goal |
| --- | --- |
| Member keys (32-byte ML-DSA-65 seeds) | Never leave the member's device; never on disk in clear. Decrypted in the main process only while the signer is unlocked; the renderer never receives a seed (the key line is shown only on request, after the password and a system dialog). |
| Treasury funds | Cannot move without m valid signatures over a transaction the signers reviewed. |
| Treasury configuration | Members detect a substituted or altered descriptor before funds arrive. |
| What signers see | The inputs, outputs, amounts, change and fee shown at signing are what the signature commits to. |

Non-goals: hiding the treasury's address or balance from the API operator; resisting compromise of
m member devices; hardware-wallet isolation.

## Post-quantum

Every key is ML-DSA-65 (FIPS 204); the treasury lock (type 4) commits to the keys through a Merkle
tree, so a spend reveals only the m signing keys. There is no classical key anywhere in the
treasury. The vault's argon2id + AES-256-GCM is symmetric and unaffected by known quantum attacks at
these sizes.

## The wallet keeps no chain state

The wallet asks the API for the tip, the treasury's outputs and history, and posts signed
transactions. It does not verify blocks. Consequently:

- **Visibility is trusted.** The API can hide transactions, show false confirmations or a stale
  tip. Configure several origins (ideally your own `nb-api` next to your own node), and cross-check
  anything that matters.
- **Signing is not trusted to the API.** It never sees a key or a password and cannot produce a
  signature.
- **The API cannot redirect funds.** Every signature commits to the chain id, the whole transaction
  (its txid), the input's position and the exact output it spends (amount and lock). A lie about an
  input's amount yields an invalid signature, not a theft.
- **The chain id is pinned.** Each treasury records the chain id at the first contact; a different
  one later (another network, a hostile origin) stops refresh, proposals, signing and broadcast.
  Every origin must also report the treasury's network, and all origins must agree on the chain id.
- **Broadcast can be withheld.** A ready proposal can be sent by any member, through another API or
  with `nb-wallet multisig-send`.
- **Fees.** The relay minimum is 1 base unit per byte; the approval dialog shows the absolute fee
  and the rate and warns above 50 per byte.
- **Privacy is weak.** The API learns the treasury's address, its balance and the client's IP.

## Key handling

- The seed is generated from the operating system's random source, or imported from an
  `nb-wallet` key line, and stored only inside the vault file (argon2id, 64 MiB, 3 passes by
  default; parameters bounded on open, so an imported file cannot weaken the vault or demand
  unbounded work). The header is the AES-GCM associated data: editing it breaks decryption. On open
  the seed must give the public key the header names.
- One signer is unlocked at a time; it locks after 10 minutes without activity, after 8 hours in any
  case, and on screen lock, suspend and shutdown. Buffers are zeroed on lock.
- Signatures are hedged (fresh randomness per signature, from the operating system).

## Electron isolation

The renderer is sandboxed with context isolation, no Node, a strict CSP (`connect-src 'none'`), no
navigation, no new windows and no permissions; only `window.nbt` (one invoke per channel) is
exposed. Every IPC payload is validated in the main process before any service runs, and only the
main window's frame may call. The chain API is reached from the main process only. Signing and
revealing a key line go through native dialogs the page cannot draw over. The packaged app carries
no `node_modules`; the wallet core's SHA-256 is logged at start.

## Configuration phishing

A substituted descriptor (an attacker's key in place of a member's, or keys reordered) gives
another address. Defences: every member computes the address and lock on their own device from the
file, finds their own key in it, and all compare address, lock and key fingerprints aloud over a
channel other than the one the file came by, before confirming. Receipts are signed by each
member's key; the app refuses receipts for another treasury. Never fund a treasury before all n
receipts are in.

## Proposal tampering

A pending file is public and can be altered in transit. Before showing or signing it, the wallet
checks the chain id, that the multisig is this treasury's (same m, keys, order), that every input
spends this treasury's lock (an input spending a member's own single-key coin would otherwise be a
way to steal it), that outputs do not exceed inputs and carry known lock types, and that the signed
size fits. The transaction's fields are read back by the chain's own decoder (through the core), which refuses non-canonical bytes.
Signatures that do not verify are ignored; a valid one is never replaced by an invalid one when
copies are combined.

## Residual risks

- A compromised member device can show its owner one thing and sign another; the threshold is the
  defence (m of n).
- m colluding members can move the funds.
- Losing more than n − m keys (and their backups) loses the funds.
- The API can make the treasury look empty or full; it cannot move funds.
- A CLI member on testnet or regtest must run `nb-wallet` with `--testnet` / `--regtest`, or it
  shows mainnet addresses and talks to a mainnet node (it checks the node's network first).

## The GUI wallet and its node

- **The embedded ledger node** checks every transaction and each block's winning attempt itself, so
  the wallet does not trust a remote API for balances or history on the node's network. Its RPC and
  work ports are bound to the loopback interface and its RPC needs the cookie the node writes at
  each start into its own data folder (owner-only). The peer port is loopback-only too unless
  incoming connections are allowed under Options.
- **"Connect to my own node"** trusts that node as fully as the embedded one; plain http is
  accepted only to this computer (the cookie would otherwise cross the network in clear).
- **The lane file** comes from a pinned URL and is accepted only with its pinned SHA-256; the node
  checks it against its own pinned hash as well.
- **The wallet index** is built from the node's blocks; reorganisations of up to 12 blocks are
  undone, a deeper mismatch rescans from the wallet's birth height.
- **Recovery words** are shown once, held in memory only until they are checked (at most 10
  minutes), and never written to disk; the wallet file holds the derived master secret, encrypted.
- **The RPC console** runs read-only methods only unless Options allows all; it never runs a
  method the node does not have.
- **Payment links** (`neu:`) only fill in the Send form; nothing is signed without the system
  dialog that shows the amounts and the fee.
- **Proxy**: with a SOCKS5 proxy set, the node's outbound peer connections and the app's own downloads go
  through it, with names resolved by the proxy; the local RPC never does. Incoming connections, if
  allowed, reveal the computer's address as before.
- **Bans and disconnections** from the Peers tab ask in a system dialog first; from the console they
  need the "all methods" switch.
- **Updates**: the check is off by default, reads a manifest signed with a pinned release key, and
  never downloads or installs anything.
