<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# NEU GUI Wallet

The NeuralBlock (NEU) desktop wallet, with its own node (in the manner of Bitcoin-Qt): single-key
wallets with post-quantum ML-DSA-65 keys, and m-of-n multisig treasuries for teams.

- **An embedded ledger node.** The app runs `nb-node --run --ledger` on the chosen network, with its
  own data folder, a cookie for its JSON-RPC and loopback-only ports; it downloads the network's
  lane file (pinned URL and SHA-256, resumable), shows sync progress (blocks against peers, ledger
  sync points), restarts the node after a crash and stops it cleanly on quit. A ledger node checks
  every transaction and each block's winning attempt and keeps the model; it does not mine.
  **It needs about 3.4 GB of memory** at the S6 model. "Connect to my own node" (URL and cookie
  file) is the alternative. No full-node mode and no mining in the GUI.
- **Wallets at Bitcoin-Qt parity:** balances (spendable, pending, immature for 200 blocks), send
  (several recipients, coin control, a fee rate of at least 1 base unit per byte, a review, signing
  by the core), receive (labelled addresses, `neu:` payment requests with QR codes; `neu:` links
  open the app), activity (filters, details, CSV), an address book, signed messages
  ([format](guide/SIGNED_MESSAGES.md)), several wallets, lock and unlock, password change, backups,
  and recovery from **24 words** (shown once, then checked) or from `.neuwallet` files and
  `nb-wallet` key lines. History comes from a **local index** the app keeps by scanning the node's
  blocks for the wallet's keys (12-block reorganisations undone).
- **Node window:** chain and network information, peers (full or ledger, ping, bytes; disconnect, ban
  for an hour to a year, copy), banned peers (unban, clear all), a network traffic graph
  (`getnettotals`, bytes per second over 10 minutes), the node's log, an
  **RPC console** (read-only methods unless allowed under Options), and the chain's **model** with
  an "Ask the model" chat. Options: network and data folder, ports, peers, a SOCKS5 proxy (the node's
  `--proxy` and the app's own downloads), start on login,
  close to the tray, notifications of incoming payments, units (NEU, mNEU, base units), an update
  check against a signed manifest (off by default; never installs anything).
- **The look of the web wallet** (`wallets/web`): its stylesheet and QR component are copied
  unchanged into `packages/desktop/src/renderer` (`styles/web-wallet.css`, `components/QrCode.tsx`).

The **Multisig** section keeps everything NEU Treasury did:

- **Keys stay on each member's device**, in an encrypted signer vault (argon2id + AES-256-GCM over
  the key's 32-byte seed). Only public keys and signatures travel.
- **Members coordinate by exchanging files**, and the files are `nb-wallet`'s own: the treasury
  configuration is the CLI's multisig descriptor, a payment proposal is the CLI's pending-payment
  file. NeuralBlock's extensions: `.neuwallet` (keys, vaults), `.neutreasury` (descriptors),
  `.neupay` (payments); double-clicking one opens it in the app. A member can use this app or `nb-wallet multisig-*` on the same treasury and the same
  proposal.
- **Every signature, hash, address and witness comes from the node's own transaction code**,
  built for WebAssembly (`wallets/core-js`, `@neuralblock/core`). The wallet re-implements none of it.
- **The chain is read through the NEU chain API** (Esplora-style JSON under `/api`), with several
  URLs per network in failover order. Each treasury pins the chain id it first saw.
- **One app for mainnet, testnet and regtest.** The network is chosen when a treasury is created,
  stored in its configuration, and fixed.

Guides: [wallet guide](guide/WALLET_GUIDE.md), [signed messages](guide/SIGNED_MESSAGES.md), multisig [user guide](guide/USER_GUIDE.md), [ceremony runbook](guide/CEREMONY_RUNBOOK.md),
[file formats and the CLI](guide/FILE_FORMATS.md), [threat model](guide/THREAT_MODEL.md),
[backup and restore](guide/BACKUP_AND_RESTORE.md).

## Layout

| path | contents |
| --- | --- |
| `packages/core` | `@neuralblock/gui-core`: units, `neu:` URIs, signed messages, single-key payments with coin control, the nb-node RPC client, the wallet index, the recovery phrase and `.neuwallet` v1 file through the shared keystore of `@neuralblock/core` (the wallet rules), the conversion of pre-release wallets; and rules (`MIN_OUTPUT`, dust, fees, witness sizes, `MAX_TX_BYTES`, maturity), the descriptor and pending-spend formats, coin selection and proposals (the CLI's algorithm), m-of-n signing, combining and finishing, the ceremony and its receipts, the signer vault, the chain API client |
| `packages/mock-chain` | an in-memory mock of the NEU chain API whose spends pass the chain's own witness check (tests, and `nb-gui-mock-chain` for trying the app without a node) |
| `packages/flows` | end-to-end tests against the mock over HTTP, and the round trip with `nb-wallet`'s real files |
| `packages/desktop` | the Electron app: the node manager and lane download (`src/main/node`), services (wallets, node, options, multisig), IPC, preload bridge, React renderer, packaging (with `nb-node` per platform) |
| `guide/` | the user documentation |

## Build, test and package (on the build machine)

Nothing here is built on a developer laptop; these are the commands for the build machine
(Node 22.12 or newer, npm 10; Rust with the `wasm32-unknown-unknown` target for the core). Run
them from the repository root. `package-lock.json` files are produced by the first `npm install`
and committed from the build machine.

```sh
# 1. The wallet core (WebAssembly build of the node's transaction code) and its wrapper.
cd wallets/core-js
npm install
npm run wasm          # builds nb_wasm.wasm from ../../node
npm run build
npm test
cd ../gui

# 2. Install the workspaces, build the treasury core and the mock chain, typecheck everything.
npm install
npm run build -w packages/core
npm run build -w packages/mock-chain
npm run typecheck

# 3. Tests: core (formats, signing, proposals, vault, chain client), mock chain, desktop services,
#    then the end-to-end flows.
npm test -w packages/core
npm test -w packages/mock-chain
npm test -w packages/desktop
npm run flows

# 4. The round trip with nb-wallet's own files (CLI writes, desktop co-signs, CLI finishes).
export NB_MULTISIG_VECTOR_DIR=$PWD/vectors-out
(cd ../../node && cargo test -p nb-wallet files_shared_with_the_desktop_wallet)
npm run flows
(cd ../../node && cargo test -p nb-wallet files_shared_with_the_desktop_wallet)
unset NB_MULTISIG_VECTOR_DIR

# 5. The embedded node for this platform (a ledger node needs no GPU), staged into the package by dist.
(cd ../../node && cargo build --release -p nb-node)          # or set NB_NODE_BIN=/path/to/nb-node

# 6. The desktop bundles, a headless smoke test through the real preload bridge, and packages.
npm run build -w packages/desktop
(cd packages/desktop && NB_GUI_SMOKE=1 npx electron .)   # Linux CI: prefix with xvfb-run -a
npm run dist -w packages/desktop        # release/: .dmg (macOS), .exe installer + portable (Windows), AppImage + .deb (Linux)
```

Development run: `npm run dev -w packages/desktop` starts the app with the embedded node from
`node/target/release/nb-node` (or `NB_NODE_BIN`). For the multisig part without a node, the mock
chain API: `node packages/mock-chain/dist/cli.js --port 3000 --network regtest`, then Multisig →
Chain API → regtest → `http://127.0.0.1:3000`.

Environment variables: `NB_NODE_BIN` (the nb-node to run or to package), `NB_GUI_ALLOW_NO_NODE=1`
(package without the embedded node), `NB_GUI_LANES_URL` and `NB_GUI_LANES_SHA256` (a lane file for
a network without a pinned one, such as regtest), `NB_GUI_API_MAINNET` / `_TESTNET` / `_REGTEST` (default chain API
URLs, comma separated), `NB_GUI_USER_DATA` (a separate profile directory), `NB_WASM_PATH`
(the wallet core in development), `NB_GUI_SMOKE=1`, `NB_GUI_SHOT=<png>` (CI checks),
`NB_GUI_SIGN=1` with `NB_GUI_MAC_IDENTITY` or `CSC_LINK`/`CSC_KEY_PASSWORD`, and
`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` (signed and notarised macOS builds; see
`packages/desktop/scripts/signing.mjs`; `node scripts/sign-dmg.mjs` then signs the disk images).

The packaged app carries no `node_modules`: the main process bundles the treasury core,
`@neuralblock/core` and `@noble/hashes`; `nb_wasm.wasm` ships beside it as a resource. The
wasm's SHA-256 is computed when the bundles are built (`electron.vite.config.ts`) and embedded in
the main process; at every start the app hashes the shipped file again and refuses to run if it
differs. Rebuild the desktop bundles after rebuilding the wasm. The Inter typeface (SIL OFL 1.1,
licence in the root `NOTICE` and under About) is bundled from `@fontsource/inter`; nothing is
fetched at runtime.

## NEU rules the wallet applies

| rule | value |
| --- | --- |
| unit | 1 NEU = 100,000,000 base units |
| smallest output relayed (`MIN_OUTPUT`) | 16,023 base units |
| change folded into the fee below (wallet dust) | 20,000 base units |
| fee | at least 1 base unit per byte of the signed transaction; the wallet pays max(0.0001 NEU, size × rate) |
| transaction size (`MAX_TX_BYTES`) | 100,000 bytes, witnesses included |
| witness of one treasury input | 2 + m × (1 + 1,952 + 3,309 + 32 × depth) bytes, depth = ⌈log2 n⌉; a proposal that would not fit is refused |
| multisig | 1 ≤ m ≤ n ≤ 100, m ≤ 16; the order of the keys is part of the lock |
| coinbase maturity | 200 blocks |

## Licence

Apache-2.0 (`LICENSE`). The attribution the licence requires is in the repository's root `NOTICE`.
