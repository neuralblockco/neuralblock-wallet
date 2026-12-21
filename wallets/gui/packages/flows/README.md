<!-- Modified by the NeuralBlock project (2026): derived from the treasury wallet named in NOTICE, Apache-2.0. -->
# @neuralblock/gui-flows

End-to-end flow tests for NEU GUI Wallet. They drive `@neuralblock/gui-core` the way the desktop
wallet does, with the real wallet core (`nb_wasm.wasm`), and talk only to the in-process mock of the
NEU chain API (`@neuralblock/gui-mock-chain`) over HTTP on 127.0.0.1.

Run from `wallets/gui` with `npm run flows`.

| file | what it proves |
| --- | --- |
| `treasury.flow.test.ts` | 2-of-3 ceremony by files with receipts; chain id from the API with failover; funding (plain and immature coinbase); a proposal from the API's UTXOs; two signers sign separate copies of the pending file; combine, finish, broadcast (idempotent), mine, balance and history; a spend for another chain id refused by the wallet and by the API |
| `cli-files.flow.test.ts` | the CLI's descriptor and pending layouts; with `NB_MULTISIG_VECTOR_DIR` set after `cargo test -p nb-wallet files_shared_with_the_desktop_wallet`: the CLI's real files round-trip byte for byte, the desktop builds the identical transaction, co-signs, finishes, and writes `pending-desktop.neupay` (and `.txt`) for the Rust test's second run to finish |
